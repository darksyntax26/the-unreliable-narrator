import crypto from 'node:crypto';
import type { AuthIdentityProvider } from '../auth/authVerifier.js';
import {
  mergeGuestProfileIntoAccount,
  type GuestMigrationSummary,
} from '../auth/guestMigration.js';
import { deriveAccountOwnerTokenHash, normalizeEmail } from '../auth/password.js';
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
import {
  getPgErrorCode,
  getPgErrorConstraint,
  withPostgresTransaction,
  type PgClientLike,
  type PgPoolLike,
} from './postgresClient.js';
import type { PostgresProfileRepository } from './postgresProfileRepository.js';

interface PgAccountRow {
  id: string;
  owner_token_hash: string;
  email: string;
  username: string | null;
  display_name: string;
  photo_url: string | null;
  password_hash: string | null;
  role: string;
  status: string;
  email_verified: boolean | number;
  failed_login_attempts: number;
  locked_until: string | Date | null;
  last_login_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface PgAuthSessionRow {
  auth_token_hash: string;
  account_id: string;
  user_agent_hash: string | null;
  created_at: string | Date;
  last_seen_at: string | Date;
  expires_at: string | Date;
  revoked_at: string | Date | null;
}

interface PgAuditRow {
  id: string;
  actor_account_id: string | null;
  action: string;
  target_account_id: string | null;
  metadata_json: unknown;
  created_at: string | Date;
}

function toIsoOrNull(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapAccountRow(row: PgAccountRow): AccountRecord {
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
    emailVerified: row.email_verified === true || row.email_verified === 1,
    failedLoginAttempts: Number(row.failed_login_attempts),
    lockedUntil: toIsoOrNull(row.locked_until),
    lastLoginAt: toIsoOrNull(row.last_login_at),
    createdAt: toIsoOrNull(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIsoOrNull(row.updated_at) ?? new Date().toISOString(),
  };
}

function mapAuthSessionRow(row: PgAuthSessionRow): AuthSessionRecord {
  return {
    authTokenHash: row.auth_token_hash,
    accountId: row.account_id,
    userAgentHash: row.user_agent_hash,
    createdAt: toIsoOrNull(row.created_at) ?? new Date().toISOString(),
    lastSeenAt: toIsoOrNull(row.last_seen_at) ?? new Date().toISOString(),
    expiresAt: toIsoOrNull(row.expires_at) ?? new Date().toISOString(),
    revokedAt: toIsoOrNull(row.revoked_at),
  };
}

function parseJsonObject(raw: unknown): Record<string, string | number | boolean | null> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, string | number | boolean | null>;
    } catch {
      return {};
    }
  }
  return raw as Record<string, string | number | boolean | null>;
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
    unlockedTools: [...DEFAULT_TOOLS],
    achievements: [],
    firstClearCaseIds: [],
    firstPerfectCaseIds: [],
    claimedSessionIds: [],
    caseProgress: {},
  };
}

function mapUniqueViolation(err: unknown): Error | null {
  if (getPgErrorCode(err) !== '23505') return null;
  const constraint = (getPgErrorConstraint(err) ?? '').toLowerCase();
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  if (constraint.includes('username') || msg.includes('username')) {
    return new DuplicateUsernameError();
  }
  if (constraint.includes('email') || msg.includes('email')) {
    return new DuplicateEmailError();
  }
  if (constraint.includes('identities') || msg.includes('auth_identities')) {
    return new DuplicateIdentityError();
  }
  if (constraint.includes('linked_guests') || msg.includes('guest_token_hash')) {
    return new GuestAlreadyLinkedError();
  }
  return null;
}

/**
 * ACID PostgreSQL implementation of AccountRepository sharing a single PgPoolLike
 * with PostgresProfileRepository so registration, admin provisioning, and
 * guest-to-account migration execute atomically in a single transaction.
 */
export class PostgresAccountRepository implements AccountRepository {
  public readonly provider = 'postgres' as const;
  private readonly pool: PgPoolLike;
  private readonly profileRepo: PostgresProfileRepository;

  constructor(pool: PgPoolLike, profileRepo: PostgresProfileRepository) {
    this.pool = pool;
    this.profileRepo = profileRepo;
  }

  private async insertAuditInClient(
    client: PgClientLike,
    entry: {
      actorAccountId: string | null;
      action: string;
      targetAccountId: string | null;
      metadata?: Record<string, string | number | boolean | null>;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_logs (id, actor_account_id, action, target_account_id, metadata_json, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [
        crypto.randomUUID(),
        entry.actorAccountId,
        entry.action,
        entry.targetAccountId,
        JSON.stringify(entry.metadata ?? {}),
        new Date().toISOString(),
      ],
    );
  }

  async createLocalAccount(input: CreateLocalAccountInput): Promise<AccountRecord> {
    const nowIso = new Date().toISOString();
    const accountId = crypto.randomUUID();
    const ownerTokenHash = deriveAccountOwnerTokenHash(accountId);
    const email = normalizeEmail(input.email);
    const username = input.username ? input.username.trim().toLowerCase() : null;

    try {
      return await withPostgresTransaction(this.pool, async (client) => {
        await this.profileRepo.writeProfileInClient(
          client,
          createEmptyPlayerProfile(ownerTokenHash, nowIso),
        );
        const inserted = await client.query<PgAccountRow>(
          `INSERT INTO accounts (
            id, owner_token_hash, email, username, display_name, photo_url,
            password_hash, role, status, email_verified, failed_login_attempts,
            locked_until, last_login_at, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, 'player', 'active', FALSE, 0,
            NULL, NULL, $8, $8
          )
          RETURNING *`,
          [
            accountId,
            ownerTokenHash,
            email,
            username,
            input.displayName.trim(),
            input.photoUrl ?? null,
            input.passwordHash,
            nowIso,
          ],
        );

        await client.query(
          `INSERT INTO auth_identities (provider, provider_subject, account_id, created_at)
           VALUES ('local', $1, $2, $3)`,
          [accountId, accountId, nowIso],
        );

        await this.insertAuditInClient(client, {
          actorAccountId: accountId,
          action: 'account.registered',
          targetAccountId: accountId,
          metadata: { provider: 'local', role: 'player' },
        });

        return mapAccountRow(inserted.rows[0]);
      });
    } catch (err) {
      const mapped = mapUniqueViolation(err);
      if (mapped) throw mapped;
      throw err;
    }
  }

  async createExternalAccount(input: CreateExternalAccountInput): Promise<AccountRecord> {
    const nowIso = new Date().toISOString();
    const accountId = crypto.randomUUID();
    const ownerTokenHash = deriveAccountOwnerTokenHash(accountId);
    const email = normalizeEmail(input.email);

    try {
      return await withPostgresTransaction(this.pool, async (client) => {
        const existingId = await client.query<{ account_id: string }>(
          'SELECT account_id FROM auth_identities WHERE provider = $1 AND provider_subject = $2',
          [input.provider, input.providerSubject],
        );
        if (existingId.rows.length > 0) throw new DuplicateIdentityError();

        const existingEmail = await client.query<{ id: string }>(
          'SELECT id FROM accounts WHERE email = $1',
          [email],
        );
        if (existingEmail.rows.length > 0) throw new DuplicateEmailError();

        await this.profileRepo.writeProfileInClient(
          client,
          createEmptyPlayerProfile(ownerTokenHash, nowIso),
        );
        const inserted = await client.query<PgAccountRow>(
          `INSERT INTO accounts (
            id, owner_token_hash, email, username, display_name, photo_url,
            password_hash, role, status, email_verified, failed_login_attempts,
            locked_until, last_login_at, created_at, updated_at
          ) VALUES (
            $1, $2, $3, NULL, $4, $5,
            NULL, 'player', 'active', $6, 0,
            NULL, NULL, $7, $7
          )
          RETURNING *`,
          [
            accountId,
            ownerTokenHash,
            email,
            input.displayName.trim().slice(0, 80) || 'Investigator',
            input.photoUrl ?? null,
            input.emailVerified,
            nowIso,
          ],
        );

        await client.query(
          `INSERT INTO auth_identities (provider, provider_subject, account_id, created_at)
           VALUES ($1, $2, $3, $4)`,
          [input.provider, input.providerSubject, accountId, nowIso],
        );

        await this.insertAuditInClient(client, {
          actorAccountId: accountId,
          action: 'account.registered',
          targetAccountId: accountId,
          metadata: { provider: input.provider, role: 'player' },
        });

        return mapAccountRow(inserted.rows[0]);
      });
    } catch (err) {
      const mapped = mapUniqueViolation(err);
      if (mapped) throw mapped;
      throw err;
    }
  }

  async linkExternalIdentity(input: LinkExternalIdentityInput): Promise<AccountRecord> {
    const nowIso = new Date().toISOString();
    try {
      return await withPostgresTransaction(this.pool, async (client) => {
        const currentRes = await client.query<PgAccountRow>(
          'SELECT * FROM accounts WHERE id = $1 FOR UPDATE',
          [input.accountId],
        );
        const current = currentRes.rows[0];
        if (!current) throw new AccountNotFoundError();

        const existingRes = await client.query<{ account_id: string }>(
          'SELECT account_id FROM auth_identities WHERE provider = $1 AND provider_subject = $2',
          [input.provider, input.providerSubject],
        );
        if (existingRes.rows[0]) {
          if (existingRes.rows[0].account_id !== input.accountId) {
            throw new DuplicateIdentityError();
          }
          return mapAccountRow(current);
        }

        await client.query(
          `INSERT INTO auth_identities (provider, provider_subject, account_id, created_at)
           VALUES ($1, $2, $3, $4)`,
          [input.provider, input.providerSubject, input.accountId, nowIso],
        );

        const nextPhoto = current.photo_url || input.photoUrl || null;
        const nextVerified = input.markEmailVerified ? true : current.email_verified;
        const updRes = await client.query<PgAccountRow>(
          `UPDATE accounts SET photo_url = $2, email_verified = $3, updated_at = $4 WHERE id = $1 RETURNING *`,
          [input.accountId, nextPhoto, nextVerified, nowIso],
        );

        await this.insertAuditInClient(client, {
          actorAccountId: input.accountId,
          action: 'identity.linked',
          targetAccountId: input.accountId,
          metadata: { provider: input.provider },
        });

        return mapAccountRow(updRes.rows[0]);
      });
    } catch (err) {
      const mapped = mapUniqueViolation(err);
      if (mapped) throw mapped;
      throw err;
    }
  }

  async provisionAdminAccount(input: ProvisionAdminInput): Promise<AccountRecord> {
    const nowIso = new Date().toISOString();
    const accountId = crypto.randomUUID();
    const ownerTokenHash = deriveAccountOwnerTokenHash(accountId);
    const email = normalizeEmail(input.email);

    try {
      return await withPostgresTransaction(this.pool, async (client) => {
        await this.profileRepo.writeProfileInClient(
          client,
          createEmptyPlayerProfile(ownerTokenHash, nowIso),
        );
        const inserted = await client.query<PgAccountRow>(
          `INSERT INTO accounts (
            id, owner_token_hash, email, username, display_name, photo_url,
            password_hash, role, status, email_verified, failed_login_attempts,
            locked_until, last_login_at, created_at, updated_at
          ) VALUES (
            $1, $2, $3, NULL, $4, NULL,
            $5, 'admin', 'active', TRUE, 0,
            NULL, NULL, $6, $6
          )
          RETURNING *`,
          [accountId, ownerTokenHash, email, input.displayName.trim(), input.passwordHash, nowIso],
        );

        await client.query(
          `INSERT INTO auth_identities (provider, provider_subject, account_id, created_at)
           VALUES ('local', $1, $2, $3)`,
          [accountId, accountId, nowIso],
        );

        await this.insertAuditInClient(client, {
          actorAccountId: input.actorAccountId ?? null,
          action: 'admin.provisioned',
          targetAccountId: accountId,
          metadata: { provider: 'local', role: 'admin' },
        });

        return mapAccountRow(inserted.rows[0]);
      });
    } catch (err) {
      const mapped = mapUniqueViolation(err);
      if (mapped) throw mapped;
      throw err;
    }
  }

  async findById(accountId: string): Promise<AccountRecord | undefined> {
    const res = await this.pool.query<PgAccountRow>('SELECT * FROM accounts WHERE id = $1', [
      accountId,
    ]);
    return res.rows[0] ? mapAccountRow(res.rows[0]) : undefined;
  }

  async findByEmail(email: string): Promise<AccountRecord | undefined> {
    const res = await this.pool.query<PgAccountRow>('SELECT * FROM accounts WHERE email = $1', [
      normalizeEmail(email),
    ]);
    return res.rows[0] ? mapAccountRow(res.rows[0]) : undefined;
  }

  async findByIdentity(
    provider: AuthIdentityProvider,
    providerSubject: string,
  ): Promise<AccountRecord | undefined> {
    const res = await this.pool.query<PgAccountRow>(
      `SELECT a.*
       FROM accounts a
       INNER JOIN auth_identities i ON i.account_id = a.id
       WHERE i.provider = $1 AND i.provider_subject = $2`,
      [provider, providerSubject],
    );
    return res.rows[0] ? mapAccountRow(res.rows[0]) : undefined;
  }

  async getProvidersForAccount(accountId: string): Promise<AuthIdentityProvider[]> {
    const res = await this.pool.query<{ provider: string }>(
      'SELECT provider FROM auth_identities WHERE account_id = $1 ORDER BY created_at ASC',
      [accountId],
    );
    return res.rows.map((r) => r.provider as AuthIdentityProvider);
  }

  async updateDisplayName(accountId: string, displayName: string): Promise<AccountRecord> {
    return this.updateProfile(accountId, { displayName });
  }

  async updateProfile(accountId: string, input: UpdateProfileInput): Promise<AccountRecord> {
    const nowIso = new Date().toISOString();
    try {
      return await withPostgresTransaction(this.pool, async (client) => {
        const currentRes = await client.query<PgAccountRow>(
          'SELECT * FROM accounts WHERE id = $1 FOR UPDATE',
          [accountId],
        );
        const current = currentRes.rows[0];
        if (!current) throw new AccountNotFoundError();

        const nextDisplayName =
          input.displayName !== undefined ? input.displayName.trim() : current.display_name;
        const nextUsername =
          input.username !== undefined
            ? input.username
              ? input.username.trim().toLowerCase()
              : null
            : current.username;
        const nextPhotoUrl = input.photoUrl !== undefined ? input.photoUrl : current.photo_url;

        const updatedRes = await client.query<PgAccountRow>(
          `UPDATE accounts
           SET display_name = $2, username = $3, photo_url = $4, updated_at = $5
           WHERE id = $1
           RETURNING *`,
          [accountId, nextDisplayName, nextUsername, nextPhotoUrl, nowIso],
        );
        return mapAccountRow(updatedRes.rows[0]);
      });
    } catch (err) {
      const mapped = mapUniqueViolation(err);
      if (mapped) throw mapped;
      throw err;
    }
  }

  async updatePasswordHash(
    accountId: string,
    passwordHash: string,
    options?: { exceptAuthTokenHash?: string },
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await withPostgresTransaction(this.pool, async (client) => {
      const upd = await client.query(
        'UPDATE accounts SET password_hash = $2, updated_at = $3 WHERE id = $1',
        [accountId, passwordHash, nowIso],
      );
      if ((upd.rowCount ?? 0) === 0) throw new AccountNotFoundError();

      if (options?.exceptAuthTokenHash) {
        await client.query(
          'UPDATE auth_sessions SET revoked_at = $3 WHERE account_id = $1 AND auth_token_hash <> $2 AND revoked_at IS NULL',
          [accountId, options.exceptAuthTokenHash, nowIso],
        );
      } else {
        await client.query(
          'UPDATE auth_sessions SET revoked_at = $2 WHERE account_id = $1 AND revoked_at IS NULL',
          [accountId, nowIso],
        );
      }
    });
  }

  async recordFailedLogin(
    accountId: string,
    maxAttempts: number,
    lockoutMs: number,
  ): Promise<{ failedLoginAttempts: number; lockedUntil: string | null }> {
    const nowIso = new Date().toISOString();
    return withPostgresTransaction(this.pool, async (client) => {
      const curRes = await client.query<{ failed_login_attempts: number }>(
        'SELECT failed_login_attempts FROM accounts WHERE id = $1 FOR UPDATE',
        [accountId],
      );
      if (!curRes.rows[0]) throw new AccountNotFoundError();
      const nextCount = Number(curRes.rows[0].failed_login_attempts) + 1;
      const lockedUntil =
        nextCount >= maxAttempts ? new Date(Date.now() + lockoutMs).toISOString() : null;
      await client.query(
        'UPDATE accounts SET failed_login_attempts = $2, locked_until = $3, updated_at = $4 WHERE id = $1',
        [accountId, nextCount, lockedUntil, nowIso],
      );
      return { failedLoginAttempts: nextCount, lockedUntil };
    });
  }

  async clearFailedLoginsAndTouchLogin(accountId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.pool.query(
      `UPDATE accounts
       SET failed_login_attempts = 0, locked_until = NULL, last_login_at = $2, updated_at = $2
       WHERE id = $1`,
      [accountId, nowIso],
    );
  }

  async updateRole(
    accountId: string,
    nextRole: AccountRole,
    actorAccountId: string | null,
  ): Promise<AccountRecord> {
    const nowIso = new Date().toISOString();
    return withPostgresTransaction(this.pool, async (client) => {
      const rowRes = await client.query<PgAccountRow>(
        'SELECT * FROM accounts WHERE id = $1 FOR UPDATE',
        [accountId],
      );
      const target = rowRes.rows[0];
      if (!target) throw new AccountNotFoundError();

      if (target.role === 'admin' && target.status === 'active' && nextRole !== 'admin') {
        const cntRes = await client.query<{ cnt: string | number }>(
          "SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'admin' AND status = 'active'",
        );
        if (Number(cntRes.rows[0]?.cnt ?? 0) <= 1) {
          throw new LastAdminProtectionError();
        }
      }

      const updRes = await client.query<PgAccountRow>(
        'UPDATE accounts SET role = $2, updated_at = $3 WHERE id = $1 RETURNING *',
        [accountId, nextRole, nowIso],
      );
      await this.insertAuditInClient(client, {
        actorAccountId,
        action: 'account.role_changed',
        targetAccountId: accountId,
        metadata: { from: target.role, to: nextRole },
      });
      return mapAccountRow(updRes.rows[0]);
    });
  }

  async updateStatus(
    accountId: string,
    nextStatus: AccountStatus,
    actorAccountId: string | null,
  ): Promise<AccountRecord> {
    const nowIso = new Date().toISOString();
    return withPostgresTransaction(this.pool, async (client) => {
      const rowRes = await client.query<PgAccountRow>(
        'SELECT * FROM accounts WHERE id = $1 FOR UPDATE',
        [accountId],
      );
      const target = rowRes.rows[0];
      if (!target) throw new AccountNotFoundError();

      if (target.role === 'admin' && target.status === 'active' && nextStatus !== 'active') {
        const cntRes = await client.query<{ cnt: string | number }>(
          "SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'admin' AND status = 'active'",
        );
        if (Number(cntRes.rows[0]?.cnt ?? 0) <= 1) {
          throw new LastAdminProtectionError();
        }
      }

      const updRes = await client.query<PgAccountRow>(
        'UPDATE accounts SET status = $2, updated_at = $3 WHERE id = $1 RETURNING *',
        [accountId, nextStatus, nowIso],
      );
      if (nextStatus === 'disabled') {
        await client.query(
          'UPDATE auth_sessions SET revoked_at = $2 WHERE account_id = $1 AND revoked_at IS NULL',
          [accountId, nowIso],
        );
      }
      await this.insertAuditInClient(client, {
        actorAccountId,
        action: 'account.status_changed',
        targetAccountId: accountId,
        metadata: { from: target.status, to: nextStatus },
      });
      return mapAccountRow(updRes.rows[0]);
    });
  }

  async createAuthSession(params: {
    authTokenHash: string;
    accountId: string;
    ttlMs: number;
    userAgentHash?: string | null;
  }): Promise<AuthSessionRecord> {
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + params.ttlMs).toISOString();
    const res = await this.pool.query<PgAuthSessionRow>(
      `INSERT INTO auth_sessions (
        auth_token_hash, account_id, user_agent_hash, created_at, last_seen_at, expires_at, revoked_at
      ) VALUES ($1, $2, $3, $4, $4, $5, NULL)
      RETURNING *`,
      [params.authTokenHash, params.accountId, params.userAgentHash ?? null, nowIso, expiresIso],
    );
    return mapAuthSessionRow(res.rows[0]);
  }

  async findValidAuthSessionByTokenHash(
    authTokenHash: string,
  ): Promise<ValidAuthSessionContext | undefined> {
    const nowIso = new Date().toISOString();
    const sRes = await this.pool.query<PgAuthSessionRow>(
      `SELECT * FROM auth_sessions
       WHERE auth_token_hash = $1 AND revoked_at IS NULL AND expires_at > $2`,
      [authTokenHash, nowIso],
    );
    const sessionRow = sRes.rows[0];
    if (!sessionRow) return undefined;

    const aRes = await this.pool.query<PgAccountRow>(
      'SELECT * FROM accounts WHERE id = $1',
      [sessionRow.account_id],
    );
    const accountRow = aRes.rows[0];
    if (!accountRow || accountRow.status !== 'active') return undefined;

    await this.pool.query(
      'UPDATE auth_sessions SET last_seen_at = $2 WHERE auth_token_hash = $1',
      [authTokenHash, nowIso],
    );

    const providers = await this.getProvidersForAccount(accountRow.id);
    return {
      session: { ...mapAuthSessionRow(sessionRow), lastSeenAt: nowIso },
      account: mapAccountRow(accountRow),
      providers,
    };
  }

  async revokeAuthSessionByTokenHash(authTokenHash: string): Promise<boolean> {
    const res = await this.pool.query(
      'UPDATE auth_sessions SET revoked_at = $2 WHERE auth_token_hash = $1 AND revoked_at IS NULL',
      [authTokenHash, new Date().toISOString()],
    );
    return Number(res.rowCount ?? 0) > 0;
  }

  async revokeAllAuthSessionsForAccount(
    accountId: string,
    exceptAuthTokenHash?: string,
  ): Promise<number> {
    const nowIso = new Date().toISOString();
    const res = exceptAuthTokenHash
      ? await this.pool.query(
          'UPDATE auth_sessions SET revoked_at = $3 WHERE account_id = $1 AND auth_token_hash <> $2 AND revoked_at IS NULL',
          [accountId, exceptAuthTokenHash, nowIso],
        )
      : await this.pool.query(
          'UPDATE auth_sessions SET revoked_at = $2 WHERE account_id = $1 AND revoked_at IS NULL',
          [accountId, nowIso],
        );
    return Number(res.rowCount ?? 0);
  }

  async countActiveAuthSessions(accountId: string): Promise<number> {
    const res = await this.pool.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM auth_sessions
       WHERE account_id = $1 AND revoked_at IS NULL AND expires_at > $2`,
      [accountId, new Date().toISOString()],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async linkAndMigrateGuest(params: {
    accountId: string;
    guestTokenHash: string;
  }): Promise<GuestLinkResult> {
    const nowIso = new Date().toISOString();

    return withPostgresTransaction(this.pool, async (client) => {
      const accountRes = await client.query<PgAccountRow>(
        'SELECT * FROM accounts WHERE id = $1 FOR UPDATE',
        [params.accountId],
      );
      const account = accountRes.rows[0];
      if (!account) throw new AccountNotFoundError();

      if (params.guestTokenHash === account.owner_token_hash) {
        return {
          alreadyLinked: true,
          migrated: false,
          reboundSessionsCount: 0,
          summary: null,
        };
      }

      const existingLinkRes = await client.query<{ account_id: string }>(
        'SELECT account_id FROM linked_guests WHERE guest_token_hash = $1 FOR UPDATE',
        [params.guestTokenHash],
      );
      const existingLink = existingLinkRes.rows[0];
      if (existingLink) {
        if (existingLink.account_id === params.accountId) {
          return {
            alreadyLinked: true,
            migrated: false,
            reboundSessionsCount: 0,
            summary: null,
          };
        }
        throw new GuestAlreadyLinkedError();
      }

      const guestProfile = await this.profileRepo.readProfileInClient(
        client,
        params.guestTokenHash,
        true,
      );
      const accountProfile =
        (await this.profileRepo.readProfileInClient(client, account.owner_token_hash, true)) ??
        createEmptyPlayerProfile(account.owner_token_hash, nowIso);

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
        const merged = mergeGuestProfileIntoAccount(accountProfile, guestProfile);
        merged.merged.updatedAt = nowIso;
        await this.profileRepo.writeProfileInClient(client, merged.merged);
        summary = merged.summary;
      }

      const rebindRes = await client.query(
        'UPDATE sessions SET owner_token_hash = $2, updated_at = $3 WHERE owner_token_hash = $1',
        [params.guestTokenHash, account.owner_token_hash, nowIso],
      );
      const reboundSessionsCount = Number(rebindRes.rowCount ?? 0);
      summary.reboundSessionsCount = reboundSessionsCount;

      await client.query(
        `INSERT INTO linked_guests (guest_token_hash, account_id, linked_at, summary_json)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [params.guestTokenHash, params.accountId, nowIso, JSON.stringify(summary)],
      );

      await this.insertAuditInClient(client, {
        actorAccountId: params.accountId,
        action: 'guest.migrated',
        targetAccountId: params.accountId,
        metadata: {
          xpBefore: summary.xpBefore,
          xpAfter: summary.xpAfter,
          reboundSessionsCount,
        },
      });

      return {
        alreadyLinked: false,
        migrated: Boolean(guestProfile) || reboundSessionsCount > 0,
        reboundSessionsCount,
        summary,
      };
    });
  }

  async listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const res = await this.pool.query<PgAuditRow>(
      'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1',
      [safeLimit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      actorAccountId: r.actor_account_id,
      action: r.action,
      targetAccountId: r.target_account_id,
      metadata: parseJsonObject(r.metadata_json),
      createdAt: toIsoOrNull(r.created_at) ?? new Date().toISOString(),
    }));
  }

  async appendAuditLog(entry: {
    actorAccountId: string | null;
    action: string;
    targetAccountId: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<void> {
    const client = await this.pool.connect();
    try {
      await this.insertAuditInClient(client, entry);
    } finally {
      client.release();
    }
  }

  async count(): Promise<number> {
    const res = await this.pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM accounts',
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }
}
