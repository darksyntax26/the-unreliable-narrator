import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthIdentityProvider } from '../auth/authVerifier.js';
import {
  mergeGuestProfileIntoAccount,
  type GuestMigrationSummary,
} from '../auth/guestMigration.js';
import {
  deriveAccountOwnerTokenHash,
  normalizeEmail,
} from '../auth/password.js';
import { config } from '../config.js';
import { DEFAULT_CASE_ID } from '../game/caseLoader.js';
import { DEFAULT_TOOLS } from '../game/investigationEngine.js';
import type { PlayerProfile } from '../types.js';
import {
  AccountNotFoundError,
  DuplicateEmailError,
  DuplicateIdentityError,
  DuplicateUsernameError,
  GuestAlreadyLinkedError,
  LastAdminProtectionError,
  type AccountRecord,
  type AccountRepository,
  type AccountRole,
  type AccountStatus,
  type AuditLogEntry,
  type AuthSessionRecord,
  type CreateExternalAccountInput,
  type CreateLocalAccountInput,
  type GuestLinkResult,
  type LinkExternalIdentityInput,
  type ProvisionAdminInput,
  type UpdateProfileInput,
  type ValidAuthSessionContext,
} from './accountRepository.js';
import type { SqliteProfileRepository } from './sqliteProfileRepository.js';

interface AccountRow {
  id: string;
  owner_token_hash: string;
  email: string;
  username: string | null;
  display_name: string;
  photo_url: string | null;
  password_hash: string | null;
  role: string;
  status: string;
  email_verified: number;
  failed_login_attempts: number;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AuthSessionRow {
  auth_token_hash: string;
  account_id: string;
  user_agent_hash: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
}

interface LinkedGuestRow {
  guest_token_hash: string;
  account_id: string;
  linked_at: string;
  summary_json: string;
}

interface AuditLogRow {
  id: string;
  actor_account_id: string | null;
  action: string;
  target_account_id: string | null;
  metadata_json: string;
  created_at: string;
}

function mapAccountRow(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    ownerTokenHash: row.owner_token_hash,
    email: row.email,
    username: row.username ?? null,
    displayName: row.display_name,
    photoUrl: row.photo_url,
    passwordHash: row.password_hash,
    role: row.role === 'admin' ? 'admin' : 'player',
    status: row.status === 'disabled' ? 'disabled' : 'active',
    emailVerified: row.email_verified === 1,
    failedLoginAttempts: Number(row.failed_login_attempts),
    lockedUntil: row.locked_until,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuthSessionRow(row: AuthSessionRow): AuthSessionRecord {
  return {
    authTokenHash: row.auth_token_hash,
    accountId: row.account_id,
    userAgentHash: row.user_agent_hash,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

function createEmptyPlayerProfile(ownerTokenHash: string, nowIso: string): PlayerProfile {
  return {
    tokenHash: ownerTokenHash,
    createdAt: nowIso,
    updatedAt: nowIso,
    xp: 0,
    inventory: {
      hintTokens: config.startingHintTokens,
      scannerCharges: config.startingScannerCharges,
      retryTokens: config.startingRetryTokens,
    },
    unlockedCaseIds: [DEFAULT_CASE_ID],
    caseProgress: {},
    firstClearCaseIds: [],
    firstPerfectCaseIds: [],
    claimedSessionIds: [],
    achievements: [],
    unlockedTools: [...DEFAULT_TOOLS],
    discoveredCluesByCase: {},
    inspectedHotspotsByCase: {},
    visitedLocationsByCase: {},
    unlockedLocationsByCase: {},
    solvedPuzzlesByCase: {},
    completedCombinationsByCase: {},
    rewardedClueIdsByCase: {},
    rewardedPuzzleIdsByCase: {},
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /UNIQUE constraint failed/i.test(msg);
}

function isUsernameUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /UNIQUE constraint failed.*username/i.test(msg);
}

/**
 * ACID SQLite implementation of AccountRepository sharing one DatabaseSync handle
 * and serialization queue with SqliteProfileRepository.
 *
 * Security invariants:
 * - `auth_identities.provider_subject` for `'local'` stores immutable `account.id` UUID,
 *   never mutable email.
 * - `createLocalAccount` strictly hardcodes `role = 'player'`.
 * - `linkAndMigrateGuest` executes profile merge, session rebinding, linked_guests insert,
 *   and audit logging inside a single `BEGIN IMMEDIATE ... COMMIT` transaction.
 * - Admin demotion/disabling refuses to eliminate the last active admin account.
 */
export class SqliteAccountRepository implements AccountRepository {
  public readonly provider = 'sqlite' as const;
  private readonly db: DatabaseSync;
  private readonly profileRepo: SqliteProfileRepository;

  constructor(db: DatabaseSync, profileRepo: SqliteProfileRepository) {
    this.db = db;
    this.profileRepo = profileRepo;
  }

  private runInTransactionSync<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const value = fn();
      this.db.exec('COMMIT;');
      return value;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  private insertAuditSync(params: {
    actorAccountId: string | null;
    action: string;
    targetAccountId: string | null;
    metadata?: Record<string, string | number | boolean | null>;
    createdAt?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, actor_account_id, action, target_account_id, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.actorAccountId,
        params.action,
        params.targetAccountId,
        JSON.stringify(params.metadata ?? {}),
        params.createdAt ?? new Date().toISOString(),
      );
  }

  private countActiveAdminsSync(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'admin' AND status = 'active'")
      .get() as { cnt: number };
    return Number(row.cnt);
  }

  private getProvidersSync(accountId: string): AuthIdentityProvider[] {
    const rows = this.db
      .prepare('SELECT provider FROM auth_identities WHERE account_id = ? ORDER BY created_at ASC')
      .all(accountId) as Array<{ provider: string }>;
    return rows.map((r) =>
      r.provider === 'firebase_google'
        ? 'firebase_google'
        : r.provider === 'google'
          ? 'google'
          : 'local',
    );
  }

  private createAccountInternalSync(params: {
    email: string;
    username: string | null;
    displayName: string;
    passwordHash: string;
    photoUrl: string | null;
    role: AccountRole;
    actorAccountId: string | null;
    auditAction: string;
  }): AccountRecord {
    const normalizedEmail = normalizeEmail(params.email);
    if (!normalizedEmail) {
      throw new Error('Normalized email is required.');
    }

    const existing = this.db
      .prepare('SELECT id FROM accounts WHERE email = ?')
      .get(normalizedEmail);
    if (existing) {
      throw new DuplicateEmailError();
    }

    if (params.username !== null) {
      const existingUsername = this.db
        .prepare('SELECT id FROM accounts WHERE username = ?')
        .get(params.username);
      if (existingUsername) {
        throw new DuplicateUsernameError();
      }
    }

    const accountId = crypto.randomUUID();
    const ownerTokenHash = deriveAccountOwnerTokenHash(accountId);
    const nowIso = new Date().toISOString();
    const cleanName = params.displayName.trim().slice(0, 80) || 'Investigator';

    // Ensure canonical players row exists before accounts FK insert.
    this.profileRepo.writeProfileInActiveTx(createEmptyPlayerProfile(ownerTokenHash, nowIso));

    try {
      this.db
        .prepare(
          `INSERT INTO accounts (
            id, owner_token_hash, email, username, display_name, photo_url, password_hash,
            role, status, email_verified, failed_login_attempts, locked_until,
            last_login_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, 0, NULL, NULL, ?, ?)`,
        )
        .run(
          accountId,
          ownerTokenHash,
          normalizedEmail,
          params.username,
          cleanName,
          params.photoUrl,
          params.passwordHash,
          params.role,
          nowIso,
          nowIso,
        );
    } catch (err) {
      if (isUsernameUniqueConstraintError(err)) {
        throw new DuplicateUsernameError();
      }
      if (isUniqueConstraintError(err)) {
        throw new DuplicateEmailError();
      }
      throw err;
    }

    try {
      // Stable immutable accountId used as provider_subject (NOT mutable email).
      this.db
        .prepare(
          `INSERT INTO auth_identities (provider, provider_subject, account_id, created_at)
           VALUES ('local', ?, ?, ?)`,
        )
        .run(accountId, accountId, nowIso);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new DuplicateIdentityError();
      }
      throw err;
    }

    this.insertAuditSync({
      actorAccountId: params.actorAccountId,
      action: params.auditAction,
      targetAccountId: accountId,
      metadata: { role: params.role, provider: 'local' },
      createdAt: nowIso,
    });

    const created = this.db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .get(accountId) as unknown as AccountRow;
    return mapAccountRow(created);
  }

  async createLocalAccount(input: CreateLocalAccountInput): Promise<AccountRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() =>
        this.createAccountInternalSync({
          email: input.email,
          username: input.username ?? null,
          displayName: input.displayName,
          passwordHash: input.passwordHash,
          photoUrl: input.photoUrl ?? null,
          // Strictly hardcoded: public registration can NEVER grant admin privileges.
          role: 'player',
          actorAccountId: null,
          auditAction: 'account_registered',
        }),
      ),
    );
  }

  async createExternalAccount(input: CreateExternalAccountInput): Promise<AccountRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const normalizedEmail = normalizeEmail(input.email);
        if (!normalizedEmail) {
          throw new Error('Normalized email is required.');
        }
        const existingIdentity = this.db
          .prepare('SELECT account_id FROM auth_identities WHERE provider = ? AND provider_subject = ?')
          .get(input.provider, input.providerSubject);
        if (existingIdentity) {
          throw new DuplicateIdentityError();
        }
        const existingEmail = this.db
          .prepare('SELECT id FROM accounts WHERE email = ?')
          .get(normalizedEmail);
        if (existingEmail) {
          throw new DuplicateEmailError();
        }

        const accountId = crypto.randomUUID();
        const ownerTokenHash = deriveAccountOwnerTokenHash(accountId);
        const nowIso = new Date().toISOString();
        const cleanName = input.displayName.trim().slice(0, 80) || 'Investigator';

        this.profileRepo.writeProfileInActiveTx(createEmptyPlayerProfile(ownerTokenHash, nowIso));

        try {
          this.db
            .prepare(
              `INSERT INTO accounts (
                id, owner_token_hash, email, username, display_name, photo_url, password_hash,
                role, status, email_verified, failed_login_attempts, locked_until,
                last_login_at, created_at, updated_at
              ) VALUES (?, ?, ?, NULL, ?, ?, NULL, 'player', 'active', ?, 0, NULL, NULL, ?, ?)`,
            )
            .run(
              accountId,
              ownerTokenHash,
              normalizedEmail,
              cleanName,
              input.photoUrl ?? null,
              input.emailVerified ? 1 : 0,
              nowIso,
              nowIso,
            );
        } catch (err) {
          if (isUniqueConstraintError(err)) throw new DuplicateEmailError();
          throw err;
        }

        try {
          this.db
            .prepare(
              `INSERT INTO auth_identities (provider, provider_subject, account_id, created_at)
               VALUES (?, ?, ?, ?)`,
            )
            .run(input.provider, input.providerSubject, accountId, nowIso);
        } catch (err) {
          if (isUniqueConstraintError(err)) throw new DuplicateIdentityError();
          throw err;
        }

        this.insertAuditSync({
          actorAccountId: accountId,
          action: 'account_registered',
          targetAccountId: accountId,
          metadata: { role: 'player', provider: input.provider },
          createdAt: nowIso,
        });

        const created = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as unknown as AccountRow;
        return mapAccountRow(created);
      }),
    );
  }

  async linkExternalIdentity(input: LinkExternalIdentityInput): Promise<AccountRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const account = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(input.accountId) as AccountRow | undefined;
        if (!account) {
          throw new AccountNotFoundError();
        }
        const existing = this.db
          .prepare('SELECT account_id FROM auth_identities WHERE provider = ? AND provider_subject = ?')
          .get(input.provider, input.providerSubject) as { account_id: string } | undefined;
        if (existing) {
          if (existing.account_id !== input.accountId) {
            throw new DuplicateIdentityError();
          }
          return mapAccountRow(account);
        }
        const nowIso = new Date().toISOString();
        this.db
          .prepare(
            `INSERT INTO auth_identities (provider, provider_subject, account_id, created_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run(input.provider, input.providerSubject, input.accountId, nowIso);

        const nextPhoto = account.photo_url || input.photoUrl || null;
        const nextVerified = input.markEmailVerified ? 1 : account.email_verified;
        this.db
          .prepare('UPDATE accounts SET photo_url = ?, email_verified = ?, updated_at = ? WHERE id = ?')
          .run(nextPhoto, nextVerified, nowIso, input.accountId);

        this.insertAuditSync({
          actorAccountId: input.accountId,
          action: 'identity_linked',
          targetAccountId: input.accountId,
          metadata: { provider: input.provider },
          createdAt: nowIso,
        });

        const updated = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(input.accountId) as unknown as AccountRow;
        return mapAccountRow(updated);
      }),
    );
  }

  async provisionAdminAccount(input: ProvisionAdminInput): Promise<AccountRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() =>
        this.createAccountInternalSync({
          email: input.email,
          username: null,
          displayName: input.displayName,
          passwordHash: input.passwordHash,
          photoUrl: null,
          role: 'admin',
          actorAccountId: input.actorAccountId ?? null,
          auditAction: 'admin_provisioned',
        }),
      ),
    );
  }

  async findById(accountId: string): Promise<AccountRecord | undefined> {
    return this.profileRepo.runSerializedShared(() => {
      const row = this.db
        .prepare('SELECT * FROM accounts WHERE id = ?')
        .get(accountId) as AccountRow | undefined;
      return row ? mapAccountRow(row) : undefined;
    });
  }

  async findByEmail(email: string): Promise<AccountRecord | undefined> {
    const normalized = normalizeEmail(email);
    if (!normalized) return undefined;
    return this.profileRepo.runSerializedShared(() => {
      const row = this.db
        .prepare('SELECT * FROM accounts WHERE email = ?')
        .get(normalized) as AccountRow | undefined;
      return row ? mapAccountRow(row) : undefined;
    });
  }

  async findByIdentity(
    provider: AuthIdentityProvider,
    providerSubject: string,
  ): Promise<AccountRecord | undefined> {
    if (!providerSubject) return undefined;
    return this.profileRepo.runSerializedShared(() => {
      const row = this.db
        .prepare(
          `SELECT a.* FROM accounts a
           INNER JOIN auth_identities i ON i.account_id = a.id
           WHERE i.provider = ? AND i.provider_subject = ?`,
        )
        .get(provider, providerSubject) as AccountRow | undefined;
      return row ? mapAccountRow(row) : undefined;
    });
  }

  async getProvidersForAccount(accountId: string): Promise<AuthIdentityProvider[]> {
    return this.profileRepo.runSerializedShared(() => this.getProvidersSync(accountId));
  }

  async updateDisplayName(accountId: string, displayName: string): Promise<AccountRecord> {
    const clean = displayName.trim().slice(0, 80);
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const nowIso = new Date().toISOString();
        const res = this.db
          .prepare('UPDATE accounts SET display_name = ?, updated_at = ? WHERE id = ?')
          .run(clean, nowIso, accountId);
        if (Number(res.changes ?? 0) === 0) {
          throw new AccountNotFoundError();
        }
        const row = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as unknown as AccountRow;
        return mapAccountRow(row);
      }),
    );
  }

  async updateProfile(accountId: string, input: UpdateProfileInput): Promise<AccountRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const current = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as AccountRow | undefined;
        if (!current) {
          throw new AccountNotFoundError();
        }

        const updatedFields: string[] = [];
        const nextDisplayName =
          input.displayName !== undefined
            ? input.displayName.trim().slice(0, 80)
            : current.display_name;
        if (input.displayName !== undefined) {
          updatedFields.push('displayName');
        }

        const nextUsername =
          input.username !== undefined ? input.username : (current.username ?? null);
        if (input.username !== undefined) {
          if (nextUsername !== null && nextUsername !== current.username) {
            const collision = this.db
              .prepare('SELECT id FROM accounts WHERE username = ? AND id != ?')
              .get(nextUsername, accountId);
            if (collision) {
              throw new DuplicateUsernameError();
            }
          }
          updatedFields.push('username');
        }

        const nextPhotoUrl = input.photoUrl !== undefined ? input.photoUrl : current.photo_url;
        if (input.photoUrl !== undefined) {
          updatedFields.push('photoUrl');
        }

        const nowIso = new Date().toISOString();
        try {
          this.db
            .prepare(
              'UPDATE accounts SET display_name = ?, username = ?, photo_url = ?, updated_at = ? WHERE id = ?',
            )
            .run(nextDisplayName, nextUsername, nextPhotoUrl, nowIso, accountId);
        } catch (err) {
          if (isUsernameUniqueConstraintError(err)) {
            throw new DuplicateUsernameError();
          }
          throw err;
        }

        this.insertAuditSync({
          actorAccountId: accountId,
          action: 'profile_updated',
          targetAccountId: accountId,
          metadata: { updatedFields: updatedFields.join(',') },
          createdAt: nowIso,
        });

        const updated = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as unknown as AccountRow;
        return mapAccountRow(updated);
      }),
    );
  }

  async updatePasswordHash(
    accountId: string,
    passwordHash: string,
    options?: { exceptAuthTokenHash?: string },
  ): Promise<void> {
    await this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const nowIso = new Date().toISOString();
        const res = this.db
          .prepare(
            'UPDATE accounts SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
          )
          .run(passwordHash, nowIso, accountId);
        if (Number(res.changes ?? 0) === 0) {
          throw new AccountNotFoundError();
        }

        if (options?.exceptAuthTokenHash) {
          this.db
            .prepare(
              'UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND auth_token_hash != ? AND revoked_at IS NULL',
            )
            .run(nowIso, accountId, options.exceptAuthTokenHash);
        } else {
          this.db
            .prepare(
              'UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL',
            )
            .run(nowIso, accountId);
        }

        this.insertAuditSync({
          actorAccountId: accountId,
          action: 'password_changed',
          targetAccountId: accountId,
          createdAt: nowIso,
        });
      }),
    );
  }

  async recordFailedLogin(
    accountId: string,
    maxAttempts: number,
    lockoutMs: number,
  ): Promise<{ failedLoginAttempts: number; lockedUntil: string | null }> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const row = this.db
          .prepare('SELECT failed_login_attempts FROM accounts WHERE id = ?')
          .get(accountId) as { failed_login_attempts: number } | undefined;
        if (!row) {
          return { failedLoginAttempts: 0, lockedUntil: null };
        }
        const nextAttempts = Number(row.failed_login_attempts) + 1;
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const lockedUntil =
          nextAttempts >= maxAttempts ? new Date(nowMs + lockoutMs).toISOString() : null;
        this.db
          .prepare(
            'UPDATE accounts SET failed_login_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?',
          )
          .run(nextAttempts, lockedUntil, nowIso, accountId);
        if (lockedUntil) {
          this.insertAuditSync({
            actorAccountId: null,
            action: 'account_locked',
            targetAccountId: accountId,
            metadata: { failedAttempts: nextAttempts },
            createdAt: nowIso,
          });
        }
        return { failedLoginAttempts: nextAttempts, lockedUntil };
      }),
    );
  }

  async clearFailedLoginsAndTouchLogin(accountId: string): Promise<void> {
    await this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const nowIso = new Date().toISOString();
        this.db
          .prepare(
            'UPDATE accounts SET failed_login_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?',
          )
          .run(nowIso, nowIso, accountId);
      }),
    );
  }

  async updateRole(
    accountId: string,
    nextRole: AccountRole,
    actorAccountId: string | null,
  ): Promise<AccountRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const row = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as AccountRow | undefined;
        if (!row) throw new AccountNotFoundError();
        if (row.role === 'admin' && row.status === 'active' && nextRole !== 'admin') {
          if (this.countActiveAdminsSync() <= 1) {
            throw new LastAdminProtectionError();
          }
        }
        const nowIso = new Date().toISOString();
        this.db
          .prepare('UPDATE accounts SET role = ?, updated_at = ? WHERE id = ?')
          .run(nextRole, nowIso, accountId);
        this.insertAuditSync({
          actorAccountId,
          action: 'role_changed',
          targetAccountId: accountId,
          metadata: { from: row.role, to: nextRole },
          createdAt: nowIso,
        });
        const updated = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as unknown as AccountRow;
        return mapAccountRow(updated);
      }),
    );
  }

  async updateStatus(
    accountId: string,
    nextStatus: AccountStatus,
    actorAccountId: string | null,
  ): Promise<AccountRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const row = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as AccountRow | undefined;
        if (!row) throw new AccountNotFoundError();
        if (row.role === 'admin' && row.status === 'active' && nextStatus !== 'active') {
          if (this.countActiveAdminsSync() <= 1) {
            throw new LastAdminProtectionError();
          }
        }
        const nowIso = new Date().toISOString();
        this.db
          .prepare('UPDATE accounts SET status = ?, updated_at = ? WHERE id = ?')
          .run(nextStatus, nowIso, accountId);
        if (nextStatus === 'disabled') {
          this.db
            .prepare(
              'UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL',
            )
            .run(nowIso, accountId);
        }
        this.insertAuditSync({
          actorAccountId,
          action: nextStatus === 'disabled' ? 'account_disabled' : 'account_enabled',
          targetAccountId: accountId,
          createdAt: nowIso,
        });
        const updated = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as unknown as AccountRow;
        return mapAccountRow(updated);
      }),
    );
  }

  async createAuthSession(params: {
    authTokenHash: string;
    accountId: string;
    ttlMs: number;
    userAgentHash?: string | null;
  }): Promise<AuthSessionRecord> {
    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + params.ttlMs).toISOString();
        this.db
          .prepare('DELETE FROM auth_sessions WHERE expires_at <= ?')
          .run(nowIso);
        this.db
          .prepare(
            `INSERT INTO auth_sessions (
              auth_token_hash, account_id, user_agent_hash, created_at, last_seen_at, expires_at, revoked_at
            ) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            params.authTokenHash,
            params.accountId,
            params.userAgentHash ?? null,
            nowIso,
            nowIso,
            expiresAt,
          );
        const row = this.db
          .prepare('SELECT * FROM auth_sessions WHERE auth_token_hash = ?')
          .get(params.authTokenHash) as unknown as AuthSessionRow;
        return mapAuthSessionRow(row);
      }),
    );
  }

  async findValidAuthSessionByTokenHash(
    authTokenHash: string,
  ): Promise<ValidAuthSessionContext | undefined> {
    if (!authTokenHash) return undefined;
    return this.profileRepo.runSerializedShared(() => {
      const row = this.db
        .prepare('SELECT * FROM auth_sessions WHERE auth_token_hash = ?')
        .get(authTokenHash) as AuthSessionRow | undefined;
      if (!row || row.revoked_at) return undefined;
      if (Date.now() >= Date.parse(row.expires_at)) return undefined;

      const accRow = this.db
        .prepare('SELECT * FROM accounts WHERE id = ?')
        .get(row.account_id) as AccountRow | undefined;
      if (!accRow || accRow.status !== 'active') return undefined;

      const nowIso = new Date().toISOString();
      this.db
        .prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE auth_token_hash = ?')
        .run(nowIso, authTokenHash);

      return {
        session: { ...mapAuthSessionRow(row), lastSeenAt: nowIso },
        account: mapAccountRow(accRow),
        providers: this.getProvidersSync(accRow.id),
      };
    });
  }

  async revokeAuthSessionByTokenHash(authTokenHash: string): Promise<boolean> {
    if (!authTokenHash) return false;
    return this.profileRepo.runSerializedShared(() => {
      const nowIso = new Date().toISOString();
      const res = this.db
        .prepare(
          'UPDATE auth_sessions SET revoked_at = ? WHERE auth_token_hash = ? AND revoked_at IS NULL',
        )
        .run(nowIso, authTokenHash);
      return Number(res.changes ?? 0) > 0;
    });
  }

  async revokeAllAuthSessionsForAccount(
    accountId: string,
    exceptAuthTokenHash?: string,
  ): Promise<number> {
    return this.profileRepo.runSerializedShared(() => {
      const nowIso = new Date().toISOString();
      const res = exceptAuthTokenHash
        ? this.db
            .prepare(
              'UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND auth_token_hash != ? AND revoked_at IS NULL',
            )
            .run(nowIso, accountId, exceptAuthTokenHash)
        : this.db
            .prepare(
              'UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL',
            )
            .run(nowIso, accountId);
      return Number(res.changes ?? 0);
    });
  }

  async countActiveAuthSessions(accountId: string): Promise<number> {
    return this.profileRepo.runSerializedShared(() => {
      const nowIso = new Date().toISOString();
      const row = this.db
        .prepare(
          'SELECT COUNT(*) AS cnt FROM auth_sessions WHERE account_id = ? AND revoked_at IS NULL AND expires_at > ?',
        )
        .get(accountId, nowIso) as { cnt: number };
      return Number(row.cnt);
    });
  }

  async linkAndMigrateGuest(params: {
    accountId: string;
    guestTokenHash: string;
  }): Promise<GuestLinkResult> {
    const { accountId, guestTokenHash } = params;
    if (!guestTokenHash) {
      return { alreadyLinked: false, migrated: false, reboundSessionsCount: 0, summary: null };
    }

    return this.profileRepo.runSerializedShared(() =>
      this.runInTransactionSync(() => {
        const accRow = this.db
          .prepare('SELECT * FROM accounts WHERE id = ?')
          .get(accountId) as AccountRow | undefined;
        if (!accRow) {
          throw new AccountNotFoundError();
        }
        if (guestTokenHash === accRow.owner_token_hash) {
          return { alreadyLinked: true, migrated: false, reboundSessionsCount: 0, summary: null };
        }

        const existingLink = this.db
          .prepare('SELECT * FROM linked_guests WHERE guest_token_hash = ?')
          .get(guestTokenHash) as LinkedGuestRow | undefined;
        if (existingLink) {
          if (existingLink.account_id === accountId) {
            let parsedSummary: GuestMigrationSummary | null = null;
            try {
              parsedSummary = JSON.parse(existingLink.summary_json) as GuestMigrationSummary;
            } catch {
              parsedSummary = null;
            }
            return {
              alreadyLinked: true,
              migrated: false,
              reboundSessionsCount: 0,
              summary: parsedSummary,
            };
          }
          throw new GuestAlreadyLinkedError();
        }

        const nowIso = new Date().toISOString();
        const guestProfile = this.profileRepo.readProfileInActiveTx(guestTokenHash);
        const activeGuestSessions = this.db
          .prepare(
            'SELECT COUNT(*) AS cnt FROM sessions WHERE owner_token_hash = ? AND expires_at > ?',
          )
          .get(guestTokenHash, nowIso) as { cnt: number };

        if (!guestProfile && Number(activeGuestSessions.cnt) === 0) {
          return { alreadyLinked: false, migrated: false, reboundSessionsCount: 0, summary: null };
        }

        const accountProfile =
          this.profileRepo.readProfileInActiveTx(accRow.owner_token_hash) ??
          createEmptyPlayerProfile(accRow.owner_token_hash, nowIso);

        let summary: GuestMigrationSummary = {
          xpBefore: accountProfile.xp,
          xpAfter: accountProfile.xp,
          casesMerged: 0,
          achievementsAdded: 0,
          cluesAdvanced: 0,
          puzzlesMerged: 0,
          reboundSessionsCount: 0,
        };

        if (guestProfile) {
          const result = mergeGuestProfileIntoAccount(accountProfile, guestProfile);
          this.profileRepo.writeProfileInActiveTx(result.merged);
          summary = result.summary;
        }

        const rebindRes = this.db
          .prepare(
            'UPDATE sessions SET owner_token_hash = ?, updated_at = ? WHERE owner_token_hash = ? AND expires_at > ?',
          )
          .run(accRow.owner_token_hash, nowIso, guestTokenHash, nowIso);
        const reboundSessionsCount = Number(rebindRes.changes ?? 0);
        summary.reboundSessionsCount = reboundSessionsCount;

        this.db
          .prepare(
            `INSERT INTO linked_guests (guest_token_hash, account_id, linked_at, summary_json)
             VALUES (?, ?, ?, ?)`,
          )
          .run(guestTokenHash, accountId, nowIso, JSON.stringify(summary));

        this.insertAuditSync({
          actorAccountId: accountId,
          action: 'guest_migrated',
          targetAccountId: accountId,
          metadata: {
            xpBefore: summary.xpBefore,
            xpAfter: summary.xpAfter,
            casesMerged: summary.casesMerged,
            achievementsAdded: summary.achievementsAdded,
            cluesAdvanced: summary.cluesAdvanced,
            puzzlesMerged: summary.puzzlesMerged,
            reboundSessionsCount,
          },
          createdAt: nowIso,
        });

        return {
          alreadyLinked: false,
          migrated: true,
          reboundSessionsCount,
          summary,
        };
      }),
    );
  }

  async listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.profileRepo.runSerializedShared(() => {
      const rows = this.db
        .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
        .all(safeLimit) as unknown as AuditLogRow[];
      return rows.map((row) => {
        let metadata: AuditLogEntry['metadata'] = {};
        try {
          metadata = JSON.parse(row.metadata_json) as AuditLogEntry['metadata'];
        } catch {
          metadata = {};
        }
        return {
          id: row.id,
          actorAccountId: row.actor_account_id,
          action: row.action,
          targetAccountId: row.target_account_id,
          metadata,
          createdAt: row.created_at,
        };
      });
    });
  }

  async appendAuditLog(entry: {
    actorAccountId: string | null;
    action: string;
    targetAccountId: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<void> {
    await this.profileRepo.runSerializedShared(() => {
      this.insertAuditSync(entry);
    });
  }

  async count(): Promise<number> {
    return this.profileRepo.runSerializedShared(() => {
      const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as { cnt: number };
      return Number(row.cnt);
    });
  }

  clear(): void {
    this.db.exec(`
      DELETE FROM audit_logs;
      DELETE FROM linked_guests;
      DELETE FROM auth_sessions;
      DELETE FROM auth_identities;
      DELETE FROM accounts;
    `);
  }
}
