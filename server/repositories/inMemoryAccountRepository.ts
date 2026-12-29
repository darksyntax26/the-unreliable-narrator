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
import type { ProfileRepository } from '../game/profileRepository.js';
import type { InMemorySessionRepository } from './inMemorySessionRepository.js';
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

function emptyProfile(ownerTokenHash: string, nowIso: string): PlayerProfile {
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

/**
 * In-memory AccountRepository providing exact interface parity for JSON-mode
 * fallback and isolated unit tests.
 */
export class InMemoryAccountRepository implements AccountRepository {
  public readonly provider = 'memory' as const;
  private readonly profileRepo: ProfileRepository;
  private readonly sessionRepo?: InMemorySessionRepository;
  private readonly accounts = new Map<string, AccountRecord>();
  private readonly emailToId = new Map<string, string>();
  private readonly usernameToId = new Map<string, string>();
  private readonly identities = new Map<string, string>(); // `${provider}::${subject}` -> accountId
  private readonly sessions = new Map<string, AuthSessionRecord>();
  private readonly linkedGuests = new Map<
    string,
    { accountId: string; linkedAt: string; summary: GuestMigrationSummary }
  >();
  private readonly auditLogs: AuditLogEntry[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(profileRepo: ProfileRepository, sessionRepo?: InMemorySessionRepository) {
    this.profileRepo = profileRepo;
    this.sessionRepo = sessionRepo;
  }

  private runSerialized<T>(operation: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(
      () => operation(),
      () => operation(),
    );
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private identityKey(provider: AuthIdentityProvider, subject: string): string {
    return `${provider}::${subject}`;
  }

  private countActiveAdmins(): number {
    let cnt = 0;
    for (const acc of this.accounts.values()) {
      if (acc.role === 'admin' && acc.status === 'active') cnt += 1;
    }
    return cnt;
  }

  private providersFor(accountId: string): AuthIdentityProvider[] {
    const out: AuthIdentityProvider[] = [];
    for (const [key, id] of this.identities.entries()) {
      if (id === accountId) {
        out.push(key.split('::')[0] as AuthIdentityProvider);
      }
    }
    return out;
  }

  private pushAudit(params: {
    actorAccountId: string | null;
    action: string;
    targetAccountId: string | null;
    metadata?: Record<string, string | number | boolean | null>;
    createdAt?: string;
  }): string {
    const id = crypto.randomUUID();
    this.auditLogs.unshift({
      id,
      actorAccountId: params.actorAccountId,
      action: params.action,
      targetAccountId: params.targetAccountId,
      metadata: params.metadata ?? {},
      createdAt: params.createdAt ?? new Date().toISOString(),
    });
    return id;
  }

  private revokeAllAuthSessionsSync(accountId: string, exceptAuthTokenHash?: string): number {
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const rec of this.sessions.values()) {
      if (rec.accountId !== accountId) continue;
      if (exceptAuthTokenHash && rec.authTokenHash === exceptAuthTokenHash) continue;
      if (!rec.revokedAt) {
        rec.revokedAt = nowIso;
        count += 1;
      }
    }
    return count;
  }

  private async createInternal(params: {
    email: string;
    username: string | null;
    displayName: string;
    passwordHash: string;
    photoUrl: string | null;
    role: AccountRole;
    actorAccountId: string | null;
    auditAction: string;
  }): Promise<AccountRecord> {
    const email = normalizeEmail(params.email);
    if (this.emailToId.has(email)) {
      throw new DuplicateEmailError();
    }
    if (params.username !== null && this.usernameToId.has(params.username)) {
      throw new DuplicateUsernameError();
    }
    const id = crypto.randomUUID();
    const ownerTokenHash = deriveAccountOwnerTokenHash(id);
    const nowIso = new Date().toISOString();

    await this.profileRepo.getOrCreateByTokenHash(ownerTokenHash, () =>
      emptyProfile(ownerTokenHash, nowIso),
    );

    const record: AccountRecord = {
      id,
      ownerTokenHash,
      email,
      username: params.username,
      displayName: params.displayName.trim().slice(0, 80) || 'Investigator',
      photoUrl: params.photoUrl,
      passwordHash: params.passwordHash,
      role: params.role,
      status: 'active',
      emailVerified: false,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.accounts.set(id, record);
    this.emailToId.set(email, id);
    if (params.username !== null) {
      this.usernameToId.set(params.username, id);
    }
    // Stable immutable accountId used as provider_subject (NOT mutable email).
    this.identities.set(this.identityKey('local', id), id);
    this.pushAudit({
      actorAccountId: params.actorAccountId,
      action: params.auditAction,
      targetAccountId: id,
      metadata: { role: params.role, provider: 'local' },
    });
    return structuredClone(record);
  }

  async createLocalAccount(input: CreateLocalAccountInput): Promise<AccountRecord> {
    return this.runSerialized(() =>
      this.createInternal({
        email: input.email,
        username: input.username ?? null,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        photoUrl: input.photoUrl ?? null,
        role: 'player',
        actorAccountId: null,
        auditAction: 'account_registered',
      }),
    );
  }

  async createExternalAccount(input: CreateExternalAccountInput): Promise<AccountRecord> {
    return this.runSerialized(async () => {
      const email = normalizeEmail(input.email);
      const idKey = this.identityKey(input.provider, input.providerSubject);
      if (this.identities.has(idKey)) throw new DuplicateIdentityError();
      if (this.emailToId.has(email)) throw new DuplicateEmailError();

      const id = crypto.randomUUID();
      const ownerTokenHash = deriveAccountOwnerTokenHash(id);
      const nowIso = new Date().toISOString();

      await this.profileRepo.getOrCreateByTokenHash(ownerTokenHash, () =>
        emptyProfile(ownerTokenHash, nowIso),
      );

      const record: AccountRecord = {
        id,
        ownerTokenHash,
        email,
        username: null,
        displayName: input.displayName.trim().slice(0, 80) || 'Investigator',
        photoUrl: input.photoUrl ?? null,
        passwordHash: null,
        role: 'player',
        status: 'active',
        emailVerified: input.emailVerified,
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      this.accounts.set(id, record);
      this.emailToId.set(email, id);
      this.identities.set(idKey, id);
      this.pushAudit({
        actorAccountId: id,
        action: 'account_registered',
        targetAccountId: id,
        metadata: { role: 'player', provider: input.provider },
      });
      return structuredClone(record);
    });
  }

  async linkExternalIdentity(input: LinkExternalIdentityInput): Promise<AccountRecord> {
    return this.runSerialized(() => {
      const acc = this.accounts.get(input.accountId);
      if (!acc) throw new AccountNotFoundError();
      const idKey = this.identityKey(input.provider, input.providerSubject);
      const existingOwner = this.identities.get(idKey);
      if (existingOwner) {
        if (existingOwner !== input.accountId) throw new DuplicateIdentityError();
        return structuredClone(acc);
      }
      this.identities.set(idKey, input.accountId);
      if (!acc.photoUrl && input.photoUrl) acc.photoUrl = input.photoUrl;
      if (input.markEmailVerified) acc.emailVerified = true;
      acc.updatedAt = new Date().toISOString();
      this.pushAudit({
        actorAccountId: input.accountId,
        action: 'identity_linked',
        targetAccountId: input.accountId,
        metadata: { provider: input.provider },
      });
      return structuredClone(acc);
    });
  }

  async provisionAdminAccount(input: ProvisionAdminInput): Promise<AccountRecord> {
    return this.runSerialized(() =>
      this.createInternal({
        email: input.email,
        username: null,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        photoUrl: null,
        role: 'admin',
        actorAccountId: input.actorAccountId ?? null,
        auditAction: 'admin_provisioned',
      }),
    );
  }

  async findById(accountId: string): Promise<AccountRecord | undefined> {
    const acc = this.accounts.get(accountId);
    return acc ? structuredClone(acc) : undefined;
  }

  async findByEmail(email: string): Promise<AccountRecord | undefined> {
    const id = this.emailToId.get(normalizeEmail(email));
    if (!id) return undefined;
    const acc = this.accounts.get(id);
    return acc ? structuredClone(acc) : undefined;
  }

  async findByIdentity(
    provider: AuthIdentityProvider,
    providerSubject: string,
  ): Promise<AccountRecord | undefined> {
    const id = this.identities.get(this.identityKey(provider, providerSubject));
    if (!id) return undefined;
    const acc = this.accounts.get(id);
    return acc ? structuredClone(acc) : undefined;
  }

  async getProvidersForAccount(accountId: string): Promise<AuthIdentityProvider[]> {
    return this.providersFor(accountId);
  }

  async updateDisplayName(accountId: string, displayName: string): Promise<AccountRecord> {
    return this.runSerialized(() => {
      const acc = this.accounts.get(accountId);
      if (!acc) throw new AccountNotFoundError();
      acc.displayName = displayName.trim().slice(0, 80);
      acc.updatedAt = new Date().toISOString();
      return structuredClone(acc);
    });
  }

  async updateProfile(accountId: string, input: UpdateProfileInput): Promise<AccountRecord> {
    return this.runSerialized(() => {
      const acc = this.accounts.get(accountId);
      if (!acc) throw new AccountNotFoundError();

      const updatedFields: string[] = [];
      if (input.username !== undefined) {
        const nextUsername = input.username;
        if (nextUsername !== null) {
          const existingOwner = this.usernameToId.get(nextUsername);
          if (existingOwner && existingOwner !== accountId) {
            throw new DuplicateUsernameError();
          }
        }
        if (acc.username && acc.username !== nextUsername) {
          this.usernameToId.delete(acc.username);
        }
        if (nextUsername !== null) {
          this.usernameToId.set(nextUsername, accountId);
        }
        acc.username = nextUsername;
        updatedFields.push('username');
      }

      if (input.displayName !== undefined) {
        acc.displayName = input.displayName.trim().slice(0, 80);
        updatedFields.push('displayName');
      }

      if (input.photoUrl !== undefined) {
        acc.photoUrl = input.photoUrl;
        updatedFields.push('photoUrl');
      }

      const nowIso = new Date().toISOString();
      acc.updatedAt = nowIso;
      this.pushAudit({
        actorAccountId: accountId,
        action: 'profile_updated',
        targetAccountId: accountId,
        metadata: { updatedFields: updatedFields.join(',') },
        createdAt: nowIso,
      });
      return structuredClone(acc);
    });
  }

  async updatePasswordHash(
    accountId: string,
    passwordHash: string,
    options?: { exceptAuthTokenHash?: string },
  ): Promise<void> {
    await this.runSerialized(() => {
      const acc = this.accounts.get(accountId);
      if (!acc) throw new AccountNotFoundError();
      const nowIso = new Date().toISOString();
      acc.passwordHash = passwordHash;
      acc.failedLoginAttempts = 0;
      acc.lockedUntil = null;
      acc.updatedAt = nowIso;
      this.revokeAllAuthSessionsSync(accountId, options?.exceptAuthTokenHash);
      this.pushAudit({
        actorAccountId: accountId,
        action: 'password_changed',
        targetAccountId: accountId,
        createdAt: nowIso,
      });
    });
  }

  async recordFailedLogin(
    accountId: string,
    maxAttempts: number,
    lockoutMs: number,
  ): Promise<{ failedLoginAttempts: number; lockedUntil: string | null }> {
    const acc = this.accounts.get(accountId);
    if (!acc) return { failedLoginAttempts: 0, lockedUntil: null };
    acc.failedLoginAttempts += 1;
    const nowMs = Date.now();
    acc.lockedUntil =
      acc.failedLoginAttempts >= maxAttempts ? new Date(nowMs + lockoutMs).toISOString() : null;
    acc.updatedAt = new Date(nowMs).toISOString();
    if (acc.lockedUntil) {
      this.pushAudit({
        actorAccountId: null,
        action: 'account_locked',
        targetAccountId: accountId,
        metadata: { failedAttempts: acc.failedLoginAttempts },
      });
    }
    return { failedLoginAttempts: acc.failedLoginAttempts, lockedUntil: acc.lockedUntil };
  }

  async clearFailedLoginsAndTouchLogin(accountId: string): Promise<void> {
    const acc = this.accounts.get(accountId);
    if (!acc) return;
    const nowIso = new Date().toISOString();
    acc.failedLoginAttempts = 0;
    acc.lockedUntil = null;
    acc.lastLoginAt = nowIso;
    acc.updatedAt = nowIso;
  }

  async updateRole(
    accountId: string,
    nextRole: AccountRole,
    actorAccountId: string | null,
  ): Promise<AccountRecord> {
    return this.runSerialized(() => {
      const acc = this.accounts.get(accountId);
      if (!acc) throw new AccountNotFoundError();
      if (acc.role === 'admin' && acc.status === 'active' && nextRole !== 'admin') {
        if (this.countActiveAdmins() <= 1) throw new LastAdminProtectionError();
      }
      const prev = acc.role;
      acc.role = nextRole;
      acc.updatedAt = new Date().toISOString();
      this.pushAudit({
        actorAccountId,
        action: 'role_changed',
        targetAccountId: accountId,
        metadata: { from: prev, to: nextRole },
      });
      return structuredClone(acc);
    });
  }

  async updateStatus(
    accountId: string,
    nextStatus: AccountStatus,
    actorAccountId: string | null,
  ): Promise<AccountRecord> {
    return this.runSerialized(() => {
      const acc = this.accounts.get(accountId);
      if (!acc) throw new AccountNotFoundError();
      if (acc.role === 'admin' && acc.status === 'active' && nextStatus !== 'active') {
        if (this.countActiveAdmins() <= 1) throw new LastAdminProtectionError();
      }
      acc.status = nextStatus;
      acc.updatedAt = new Date().toISOString();
      if (nextStatus === 'disabled') {
        this.revokeAllAuthSessionsSync(accountId);
      }
      this.pushAudit({
        actorAccountId,
        action: nextStatus === 'disabled' ? 'account_disabled' : 'account_enabled',
        targetAccountId: accountId,
      });
      return structuredClone(acc);
    });
  }

  async createAuthSession(params: {
    authTokenHash: string;
    accountId: string;
    ttlMs: number;
    userAgentHash?: string | null;
  }): Promise<AuthSessionRecord> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const rec: AuthSessionRecord = {
      authTokenHash: params.authTokenHash,
      accountId: params.accountId,
      userAgentHash: params.userAgentHash ?? null,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      expiresAt: new Date(nowMs + params.ttlMs).toISOString(),
      revokedAt: null,
    };
    this.sessions.set(params.authTokenHash, rec);
    return structuredClone(rec);
  }

  async findValidAuthSessionByTokenHash(
    authTokenHash: string,
  ): Promise<ValidAuthSessionContext | undefined> {
    const rec = this.sessions.get(authTokenHash);
    if (!rec || rec.revokedAt) return undefined;
    if (Date.now() >= Date.parse(rec.expiresAt)) return undefined;
    const acc = this.accounts.get(rec.accountId);
    if (!acc || acc.status !== 'active') return undefined;
    rec.lastSeenAt = new Date().toISOString();
    return {
      session: structuredClone(rec),
      account: structuredClone(acc),
      providers: this.providersFor(acc.id),
    };
  }

  async revokeAuthSessionByTokenHash(authTokenHash: string): Promise<boolean> {
    const rec = this.sessions.get(authTokenHash);
    if (!rec || rec.revokedAt) return false;
    rec.revokedAt = new Date().toISOString();
    return true;
  }

  async revokeAllAuthSessionsForAccount(
    accountId: string,
    exceptAuthTokenHash?: string,
  ): Promise<number> {
    return this.revokeAllAuthSessionsSync(accountId, exceptAuthTokenHash);
  }

  async countActiveAuthSessions(accountId: string): Promise<number> {
    const nowMs = Date.now();
    let count = 0;
    for (const rec of this.sessions.values()) {
      if (rec.accountId === accountId && !rec.revokedAt && Date.parse(rec.expiresAt) > nowMs) {
        count += 1;
      }
    }
    return count;
  }

  async linkAndMigrateGuest(params: {
    accountId: string;
    guestTokenHash: string;
  }): Promise<GuestLinkResult> {
    const { accountId, guestTokenHash } = params;
    if (!guestTokenHash) {
      return { alreadyLinked: false, migrated: false, reboundSessionsCount: 0, summary: null };
    }

    return this.runSerialized(async () => {
      const acc = this.accounts.get(accountId);
      if (!acc) throw new AccountNotFoundError();
      if (guestTokenHash === acc.ownerTokenHash) {
        return { alreadyLinked: true, migrated: false, reboundSessionsCount: 0, summary: null };
      }

      const existing = this.linkedGuests.get(guestTokenHash);
      if (existing) {
        if (existing.accountId === acc.id) {
          return {
            alreadyLinked: true,
            migrated: false,
            reboundSessionsCount: 0,
            summary: structuredClone(existing.summary),
          };
        }
        throw new GuestAlreadyLinkedError();
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const guestProfile = await this.profileRepo.findByTokenHash(guestTokenHash);
      const activeGuestSessions = this.sessionRepo
        ? this.sessionRepo.countActiveByOwner(guestTokenHash, nowMs)
        : 0;

      if (!guestProfile && activeGuestSessions === 0) {
        return { alreadyLinked: false, migrated: false, reboundSessionsCount: 0, summary: null };
      }

      const previousAccountProfile = await this.profileRepo.findByTokenHash(acc.ownerTokenHash);
      const baseAccountProfile = previousAccountProfile ?? emptyProfile(acc.ownerTokenHash, nowIso);
      const summary: GuestMigrationSummary = {
        xpBefore: baseAccountProfile.xp,
        xpAfter: baseAccountProfile.xp,
        casesMerged: 0,
        achievementsAdded: 0,
        cluesAdvanced: 0,
        puzzlesMerged: 0,
        reboundSessionsCount: 0,
      };
      let mergedProfile: PlayerProfile | null = null;
      if (guestProfile) {
        const res = mergeGuestProfileIntoAccount(baseAccountProfile, guestProfile);
        mergedProfile = res.merged;
        Object.assign(summary, res.summary);
      }

      let profileWritten = false;
      let reboundUndo: { reboundHashes: string[]; previousUpdatedAtMs: Map<string, number> } | null =
        null;
      let linkedGuestInserted = false;
      let auditId: string | null = null;

      try {
        if (mergedProfile) {
          const nextProfile = mergedProfile;
          await this.profileRepo.withProfileLock(
            acc.ownerTokenHash,
            () => emptyProfile(acc.ownerTokenHash, nowIso),
            (current) => {
              for (const key of Object.keys(current)) {
                delete (current as unknown as Record<string, unknown>)[key];
              }
              Object.assign(current, structuredClone(nextProfile));
              return { result: undefined, persist: true };
            },
          );
          profileWritten = true;
        }

        if (this.sessionRepo) {
          reboundUndo = this.sessionRepo.rebindUnexpiredOwner(
            guestTokenHash,
            acc.ownerTokenHash,
            nowMs,
          );
          summary.reboundSessionsCount = reboundUndo.reboundHashes.length;
        }

        this.linkedGuests.set(guestTokenHash, {
          accountId: acc.id,
          linkedAt: nowIso,
          summary: structuredClone(summary),
        });
        linkedGuestInserted = true;

        auditId = this.pushAudit({
          actorAccountId: acc.id,
          action: 'guest_migrated',
          targetAccountId: acc.id,
          metadata: {
            xpBefore: summary.xpBefore,
            xpAfter: summary.xpAfter,
            casesMerged: summary.casesMerged,
            achievementsAdded: summary.achievementsAdded,
            cluesAdvanced: summary.cluesAdvanced,
            puzzlesMerged: summary.puzzlesMerged,
            reboundSessionsCount: summary.reboundSessionsCount,
          },
          createdAt: nowIso,
        });

        return {
          alreadyLinked: false,
          migrated: true,
          reboundSessionsCount: summary.reboundSessionsCount,
          summary: structuredClone(summary),
        };
      } catch (err) {
        if (auditId) {
          const idx = this.auditLogs.findIndex((entry) => entry.id === auditId);
          if (idx >= 0) this.auditLogs.splice(idx, 1);
        }
        if (linkedGuestInserted) {
          this.linkedGuests.delete(guestTokenHash);
        }
        if (reboundUndo && reboundUndo.reboundHashes.length > 0 && this.sessionRepo) {
          this.sessionRepo.restoreReboundOwner(reboundUndo, guestTokenHash);
        }
        if (profileWritten && previousAccountProfile) {
          await this.profileRepo.withProfileLock(
            acc.ownerTokenHash,
            () => structuredClone(previousAccountProfile),
            (current) => {
              for (const key of Object.keys(current)) {
                delete (current as unknown as Record<string, unknown>)[key];
              }
              Object.assign(current, structuredClone(previousAccountProfile));
              return { result: undefined, persist: true };
            },
          );
        }
        throw err;
      }
    });
  }

  async listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
    return structuredClone(this.auditLogs.slice(0, Math.max(1, Math.min(200, Math.floor(limit)))));
  }

  async appendAuditLog(entry: {
    actorAccountId: string | null;
    action: string;
    targetAccountId: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<void> {
    this.pushAudit(entry);
  }

  async count(): Promise<number> {
    return this.accounts.size;
  }

  getProtectedOwnerTokenHashes(): ReadonlySet<string> {
    const protectedHashes = new Set<string>();
    for (const acc of this.accounts.values()) {
      protectedHashes.add(acc.ownerTokenHash);
    }
    return protectedHashes;
  }

  clear(): void {
    this.accounts.clear();
    this.emailToId.clear();
    this.usernameToId.clear();
    this.identities.clear();
    this.sessions.clear();
    this.linkedGuests.clear();
    this.auditLogs.length = 0;
  }
}
