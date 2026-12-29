import type { AuthIdentityProvider } from '../auth/authVerifier.js';
import type { GuestMigrationSummary } from '../auth/guestMigration.js';

export type AccountRole = 'player' | 'admin';
export type AccountStatus = 'active' | 'disabled';

export interface AccountRecord {
  id: string;
  ownerTokenHash: string;
  email: string;
  username: string | null;
  displayName: string;
  photoUrl: string | null;
  passwordHash: string | null;
  role: AccountRole;
  status: AccountStatus;
  emailVerified: boolean;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Strictly whitelisted account projection safe to return to clients.
 * Never includes passwordHash, ownerTokenHash, authTokenHash, lockout counters, or secrets.
 */
export interface PublicAccount {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  photoUrl: string | null;
  role: AccountRole;
  status: AccountStatus;
  emailVerified: boolean;
  providers: AuthIdentityProvider[];
  lastLoginAt: string | null;
  createdAt: string;
}

export function toPublicAccount(
  record: AccountRecord,
  providers: AuthIdentityProvider[],
): PublicAccount {
  return {
    id: record.id,
    email: record.email,
    username: record.username,
    displayName: record.displayName,
    photoUrl: record.photoUrl,
    role: record.role,
    status: record.status,
    emailVerified: record.emailVerified,
    providers: [...providers],
    lastLoginAt: record.lastLoginAt,
    createdAt: record.createdAt,
  };
}

export interface AuthSessionRecord {
  authTokenHash: string;
  accountId: string;
  userAgentHash: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface ValidAuthSessionContext {
  session: AuthSessionRecord;
  account: AccountRecord;
  providers: AuthIdentityProvider[];
}

export interface AuditLogEntry {
  id: string;
  actorAccountId: string | null;
  action: string;
  targetAccountId: string | null;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface CreateLocalAccountInput {
  email: string;
  displayName: string;
  passwordHash: string;
  username?: string | null;
  photoUrl?: string | null;
}

export interface CreateExternalAccountInput {
  provider: Exclude<AuthIdentityProvider, 'local'>;
  providerSubject: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoUrl?: string | null;
}

export interface LinkExternalIdentityInput {
  accountId: string;
  provider: Exclude<AuthIdentityProvider, 'local'>;
  providerSubject: string;
  photoUrl?: string | null;
  markEmailVerified?: boolean;
}

export interface UpdateProfileInput {
  displayName?: string;
  username?: string | null;
  photoUrl?: string | null;
}

export interface ProvisionAdminInput {
  email: string;
  displayName: string;
  passwordHash: string;
  actorAccountId?: string | null;
}

export interface GuestLinkResult {
  alreadyLinked: boolean;
  migrated: boolean;
  reboundSessionsCount: number;
  summary: GuestMigrationSummary | null;
}

export class DuplicateEmailError extends Error {
  public readonly code = 'EMAIL_EXISTS';
  constructor(message = 'An account with this email already exists.') {
    super(message);
    this.name = 'DuplicateEmailError';
  }
}

export class DuplicateUsernameError extends Error {
  public readonly code = 'USERNAME_EXISTS';
  constructor(message = 'That username is already taken.') {
    super(message);
    this.name = 'DuplicateUsernameError';
  }
}

export class DuplicateIdentityError extends Error {
  public readonly code = 'IDENTITY_EXISTS';
  constructor(message = 'This identity is already linked to another account.') {
    super(message);
    this.name = 'DuplicateIdentityError';
  }
}

export class GuestAlreadyLinkedError extends Error {
  public readonly code = 'GUEST_ALREADY_LINKED';
  constructor(message = 'This guest progress has already been linked to another account.') {
    super(message);
    this.name = 'GuestAlreadyLinkedError';
  }
}

export class AccountNotFoundError extends Error {
  public readonly code = 'ACCOUNT_NOT_FOUND';
  constructor(message = 'Account not found.') {
    super(message);
    this.name = 'AccountNotFoundError';
  }
}

export class LastAdminProtectionError extends Error {
  public readonly code = 'LAST_ADMIN_REQUIRED';
  constructor(message = 'Cannot remove or disable the last active admin account.') {
    super(message);
    this.name = 'LastAdminProtectionError';
  }
}

export interface AccountRepository {
  readonly provider: 'sqlite' | 'memory' | 'postgres';

  /**
   * Public registration path: unconditionally assigns `role: 'player'` and binds
   * `auth_identities.provider_subject` to the immutable `account.id` (never email).
   */
  createLocalAccount(input: CreateLocalAccountInput): Promise<AccountRecord>;

  /**
   * External OAuth account creation (e.g. Google Sign-In): unconditionally assigns
   * `role: 'player'` and binds immutable external `providerSubject` (never email).
   */
  createExternalAccount(input: CreateExternalAccountInput): Promise<AccountRecord>;

  /**
   * Explicitly binds an external identity (e.g. Google `sub`) to an existing
   * authenticated account. Rejects if already bound to a different account.
   */
  linkExternalIdentity(input: LinkExternalIdentityInput): Promise<AccountRecord>;

  /**
   * Privileged provisioning path strictly for offline CLI tooling (never public HTTP).
   */
  provisionAdminAccount(input: ProvisionAdminInput): Promise<AccountRecord>;

  findById(accountId: string): Promise<AccountRecord | undefined>;
  findByEmail(email: string): Promise<AccountRecord | undefined>;
  findByIdentity(
    provider: AuthIdentityProvider,
    providerSubject: string,
  ): Promise<AccountRecord | undefined>;
  getProvidersForAccount(accountId: string): Promise<AuthIdentityProvider[]>;

  updateDisplayName(accountId: string, displayName: string): Promise<AccountRecord>;
  updateProfile(accountId: string, input: UpdateProfileInput): Promise<AccountRecord>;
  updatePasswordHash(
    accountId: string,
    passwordHash: string,
    options?: { exceptAuthTokenHash?: string },
  ): Promise<void>;

  recordFailedLogin(
    accountId: string,
    maxAttempts: number,
    lockoutMs: number,
  ): Promise<{ failedLoginAttempts: number; lockedUntil: string | null }>;
  clearFailedLoginsAndTouchLogin(accountId: string): Promise<void>;

  updateRole(
    accountId: string,
    nextRole: AccountRole,
    actorAccountId: string | null,
  ): Promise<AccountRecord>;
  updateStatus(
    accountId: string,
    nextStatus: AccountStatus,
    actorAccountId: string | null,
  ): Promise<AccountRecord>;

  createAuthSession(params: {
    authTokenHash: string;
    accountId: string;
    ttlMs: number;
    userAgentHash?: string | null;
  }): Promise<AuthSessionRecord>;
  findValidAuthSessionByTokenHash(
    authTokenHash: string,
  ): Promise<ValidAuthSessionContext | undefined>;
  revokeAuthSessionByTokenHash(authTokenHash: string): Promise<boolean>;
  revokeAllAuthSessionsForAccount(
    accountId: string,
    exceptAuthTokenHash?: string,
  ): Promise<number>;
  countActiveAuthSessions(accountId: string): Promise<number>;

  linkAndMigrateGuest(params: {
    accountId: string;
    guestTokenHash: string;
  }): Promise<GuestLinkResult>;

  listAuditLogs(limit?: number): Promise<AuditLogEntry[]>;
  appendAuditLog?(entry: {
    actorAccountId: string | null;
    action: string;
    targetAccountId: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<void>;
  count(): Promise<number>;
  clear?(): void;
}
