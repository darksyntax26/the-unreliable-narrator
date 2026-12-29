import { Router, type Request, type Response } from 'express';
import { getAccountRepository } from '../auth/accountStore.js';
import {
  appendSetCookie,
  buildAuthCookieHeader,
  buildClearAuthCookieHeader,
  extractRawAuthCookieToken,
  extractRawGuestToken,
  isSecureRequest,
  isValidOpaqueHexToken,
  requireSameOriginOnUnsafe,
} from '../auth/cookies.js';
import {
  GoogleAuthError,
  defaultGoogleIdTokenVerifier,
  type GoogleIdTokenVerifier,
} from '../auth/googleAuth.js';
import type { GuestMigrationSummary } from '../auth/guestMigration.js';
import {
  MAX_PASSWORD_LENGTH,
  createOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  isValidEmailFormat,
  normalizeEmail,
  validatePasswordPolicy,
  verifyPassword,
} from '../auth/password.js';
import {
  validateDisplayName,
  validatePhotoUrl,
  validateUsername,
} from '../auth/profileFields.js';
import { config } from '../config.js';
import { getOrCreateProfile, hashPlayerToken, toPublicProfile } from '../game/profileStore.js';
import { getAuthContext, requireAuth } from '../middleware/authMiddleware.js';
import { createIpRateLimiter } from '../middleware/rateLimit.js';
import {
  AccountNotFoundError,
  DuplicateEmailError,
  DuplicateIdentityError,
  DuplicateUsernameError,
  GuestAlreadyLinkedError,
  toPublicAccount,
  type UpdateProfileInput,
} from '../repositories/accountRepository.js';

interface MigrationResponseState {
  attempted: boolean;
  status: 'skipped' | 'migrated' | 'already_linked' | 'no_guest_data' | 'failed';
  migrated: boolean;
  alreadyLinked: boolean;
  reboundSessionsCount: number;
  summary: GuestMigrationSummary | null;
  errorCode: 'GUEST_ALREADY_LINKED' | 'MIGRATION_FAILED' | null;
  message: string | null;
}

const SKIPPED_MIGRATION: MigrationResponseState = {
  attempted: false,
  status: 'skipped',
  migrated: false,
  alreadyLinked: false,
  reboundSessionsCount: 0,
  summary: null,
  errorCode: null,
  message: null,
};

const FORBIDDEN_MIGRATION_BODY_KEYS = [
  'guestTokenHash',
  'accountId',
  'ownerTokenHash',
  'role',
  'status',
] as const;

const ALLOWED_PROFILE_UPDATE_KEYS = new Set<string>(['displayName', 'username', 'photoUrl']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hashUserAgent(req: Request): string | null {
  const ua = req.headers['user-agent'];
  if (typeof ua !== 'string' || !ua.trim()) return null;
  return hashOpaqueToken(ua.trim().slice(0, 256));
}

async function runOptionalGuestMigration(
  req: Request,
  accountId: string,
  optIn: boolean,
): Promise<MigrationResponseState> {
  if (!optIn) return SKIPPED_MIGRATION;

  const rawGuest = extractRawGuestToken(req);
  if (!rawGuest) {
    return {
      attempted: true,
      status: 'no_guest_data',
      migrated: false,
      alreadyLinked: false,
      reboundSessionsCount: 0,
      summary: null,
      errorCode: null,
      message: 'No active guest progress was found to migrate.',
    };
  }

  try {
    const result = await getAccountRepository().linkAndMigrateGuest({
      accountId,
      guestTokenHash: hashPlayerToken(rawGuest),
    });
    if (result.alreadyLinked) {
      return {
        attempted: true,
        status: 'already_linked',
        migrated: false,
        alreadyLinked: true,
        reboundSessionsCount: 0,
        summary: result.summary,
        errorCode: null,
        message: 'Guest progress was already linked to this account.',
      };
    }
    if (!result.migrated) {
      return {
        attempted: true,
        status: 'no_guest_data',
        migrated: false,
        alreadyLinked: false,
        reboundSessionsCount: 0,
        summary: null,
        errorCode: null,
        message: 'No active guest progress was found to migrate.',
      };
    }
    return {
      attempted: true,
      status: 'migrated',
      migrated: true,
      alreadyLinked: false,
      reboundSessionsCount: result.reboundSessionsCount,
      summary: result.summary,
      errorCode: null,
      message: 'Guest progress has been merged into your account.',
    };
  } catch (err) {
    if (err instanceof GuestAlreadyLinkedError) {
      return {
        attempted: true,
        status: 'failed',
        migrated: false,
        alreadyLinked: false,
        reboundSessionsCount: 0,
        summary: null,
        errorCode: 'GUEST_ALREADY_LINKED',
        message: 'This guest progress is already linked to another account.',
      };
    }
    console.error(
      '[auth] optional guest migration failed:',
      err instanceof Error ? err.message : 'unknown error',
    );
    return {
      attempted: true,
      status: 'failed',
      migrated: false,
      alreadyLinked: false,
      reboundSessionsCount: 0,
      summary: null,
      errorCode: 'MIGRATION_FAILED',
      message: 'Unable to migrate guest progress right now. You can retry later from your account.',
    };
  }
}

async function safeAppendAudit(entry: {
  actorAccountId: string | null;
  action: string;
  targetAccountId: string | null;
  metadata?: Record<string, string | number | boolean | null>;
}): Promise<void> {
  try {
    await getAccountRepository().appendAuditLog?.(entry);
  } catch (err) {
    console.error(
      '[auth audit] failed:',
      err instanceof Error ? err.message : 'unknown error',
    );
  }
}

export interface AuthRouterOptions {
  /** Optional injected Google ID-token verifier for isolated unit/integration tests. */
  googleVerifier?: GoogleIdTokenVerifier;
}

/**
 * Factory creating isolated Express auth routes with fresh per-instance rate-limit buckets.
 * Public registration unconditionally assigns `role: 'player'`.
 * Guest migration is strictly opt-in (`migrateGuest: true`) or via POST /api/auth/migrate-guest.
 */
export function createAuthRouter(options?: AuthRouterOptions): Router {
  const router = Router();
  const googleVerifier = options?.googleVerifier ?? defaultGoogleIdTokenVerifier;
  const window15m = 15 * 60_000;

  const registerLimiter = createIpRateLimiter({
    windowMs: window15m,
    maxRequests: 10,
    label: 'account registration',
  });
  const loginLimiter = createIpRateLimiter({
    windowMs: window15m,
    maxRequests: 15,
    label: 'sign-in',
  });
  const logoutLimiter = createIpRateLimiter({
    windowMs: window15m,
    maxRequests: 30,
    label: 'sign-out',
  });
  const meLimiter = createIpRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    label: 'account lookup',
  });
  const migrateLimiter = createIpRateLimiter({
    windowMs: window15m,
    maxRequests: 15,
    label: 'guest migration',
  });
  const profileUpdateLimiter = createIpRateLimiter({
    windowMs: window15m,
    maxRequests: 20,
    label: 'profile update',
  });

  /**
   * GET /api/auth/providers
   * Reports which authentication providers are genuinely configured server-side.
   * Never fabricates Google Sign-In when `GOOGLE_CLIENT_ID` is absent.
   */
  router.get('/providers', meLimiter, (_req: Request, res: Response) => {
    const clientId = googleVerifier.getClientId();
    const configured = Boolean(clientId);
    res.json({
      local: { enabled: true },
      google: {
        enabled: configured,
        configured,
        clientId: clientId || null,
        provider: 'google_oauth_gis',
        reason: configured ? null : 'google_client_id_not_configured',
      },
    });
  });

  /**
   * POST /api/auth/google
   * Verifies a Google Identity Services RS256 ID token against Google's public JWKS.
   * Security invariant: NEVER silently links a Google identity onto an existing local
   * email account (prevents account takeover) — returns 409 ACCOUNT_LINK_REQUIRED instead.
   */
  router.post(
    '/google',
    loginLimiter,
    requireSameOriginOnUnsafe,
    async (req: Request, res: Response) => {
      if (!isPlainObject(req.body) || typeof req.body.credential !== 'string') {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'A Google sign-in credential token is required.',
        });
        return;
      }

      const migrateGuest = req.body.migrateGuest === true;

      try {
        const identity = await googleVerifier.verifyIdToken(req.body.credential);
        const accountRepo = getAccountRepository();

        const existingByIdentity = await accountRepo.findByIdentity(
          'google',
          identity.providerSubject,
        );

        let account = existingByIdentity;
        let isNewAccount = false;

        if (account) {
          if (account.status !== 'active') {
            await safeAppendAudit({
              actorAccountId: null,
              action: 'login_failed',
              targetAccountId: account.id,
              metadata: { reason: 'disabled', provider: 'google' },
            });
            res.status(401).json({
              error: 'INVALID_CREDENTIALS',
              message: 'This account is currently disabled.',
            });
            return;
          }
        } else {
          const existingByEmail = await accountRepo.findByEmail(identity.email);
          if (existingByEmail) {
            await safeAppendAudit({
              actorAccountId: null,
              action: 'google_link_required',
              targetAccountId: existingByEmail.id,
              metadata: { reason: 'email_exists_unlinked' },
            });
            res.status(409).json({
              error: 'ACCOUNT_LINK_REQUIRED',
              message:
                'An account already exists for this email. Sign in with your email and password first, then link Google in Account Settings.',
            });
            return;
          }

          account = await accountRepo.createExternalAccount({
            provider: 'google',
            providerSubject: identity.providerSubject,
            email: identity.email,
            emailVerified: identity.emailVerified,
            displayName: identity.displayName || identity.email.split('@')[0],
            photoUrl: identity.photoUrl ?? null,
          });
          isNewAccount = true;
        }

        await accountRepo.clearFailedLoginsAndTouchLogin(account.id);
        const rawAuthToken = createOpaqueToken();
        await accountRepo.createAuthSession({
          authTokenHash: hashOpaqueToken(rawAuthToken),
          accountId: account.id,
          ttlMs: config.authSessionTtlMs,
          userAgentHash: hashUserAgent(req),
        });
        appendSetCookie(res, buildAuthCookieHeader(rawAuthToken, isSecureRequest(req)));

        await safeAppendAudit({
          actorAccountId: account.id,
          action: isNewAccount ? 'google_signup_succeeded' : 'login_succeeded',
          targetAccountId: account.id,
          metadata: { provider: 'google' },
        });

        const migration = await runOptionalGuestMigration(req, account.id, migrateGuest);
        const refreshedAccount = (await accountRepo.findById(account.id)) ?? account;
        const providers = await accountRepo.getProvidersForAccount(account.id);
        const profile = await getOrCreateProfile(account.ownerTokenHash);

        res.status(isNewAccount ? 201 : 200).json({
          account: toPublicAccount(refreshedAccount, providers),
          profile: toPublicProfile(profile),
          migration,
          isNewAccount,
        });
      } catch (err) {
        if (err instanceof GoogleAuthError) {
          res.status(err.status).json({
            error: err.code,
            message: err.message,
          });
          return;
        }
        if (err instanceof DuplicateEmailError) {
          res.status(409).json({
            error: 'ACCOUNT_LINK_REQUIRED',
            message:
              'An account already exists for this email. Sign in with your password first, then link Google from your dossier.',
          });
          return;
        }
        if (err instanceof DuplicateIdentityError) {
          res.status(409).json({
            error: 'IDENTITY_EXISTS',
            message: 'This Google account is already linked to another investigator dossier.',
          });
          return;
        }
        console.error(
          '[POST /api/auth/google] failed:',
          err instanceof Error ? err.message : 'unknown error',
        );
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: 'Unable to complete Google sign-in right now.',
        });
      }
    },
  );

  /**
   * POST /api/auth/google/link
   * Explicit authenticated linking of a verified Google identity onto the signed-in account.
   */
  router.post(
    '/google/link',
    loginLimiter,
    requireSameOriginOnUnsafe,
    requireAuth,
    async (req: Request, res: Response) => {
      const ctx = getAuthContext(req);
      if (ctx.kind !== 'account') {
        res.status(401).json({
          error: 'AUTH_REQUIRED',
          message: 'Sign in first before linking a Google account.',
        });
        return;
      }

      if (!isPlainObject(req.body) || typeof req.body.credential !== 'string') {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'A Google sign-in credential token is required.',
        });
        return;
      }

      try {
        const identity = await googleVerifier.verifyIdToken(req.body.credential);
        const accountRepo = getAccountRepository();
        const updated = await accountRepo.linkExternalIdentity({
          accountId: ctx.account.id,
          provider: 'google',
          providerSubject: identity.providerSubject,
          photoUrl: identity.photoUrl ?? null,
          markEmailVerified: identity.email === ctx.account.email && identity.emailVerified,
        });
        const providers = await accountRepo.getProvidersForAccount(updated.id);
        res.status(200).json({
          account: toPublicAccount(updated, providers),
        });
      } catch (err) {
        if (err instanceof GoogleAuthError) {
          res.status(err.status).json({
            error: err.code,
            message: err.message,
          });
          return;
        }
        if (err instanceof DuplicateIdentityError) {
          res.status(409).json({
            error: 'IDENTITY_EXISTS',
            message: 'This Google account is already linked to a different investigator account.',
          });
          return;
        }
        console.error(
          '[POST /api/auth/google/link] failed:',
          err instanceof Error ? err.message : 'unknown error',
        );
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: 'Unable to link Google account right now.',
        });
      }
    },
  );

  router.post(
    '/register',
    registerLimiter,
    requireSameOriginOnUnsafe,
    async (req: Request, res: Response) => {
      if (!isPlainObject(req.body)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Registration payload must be a JSON object.',
        });
        return;
      }

      const email = normalizeEmail(req.body.email);
      if (!isValidEmailFormat(email)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Please provide a valid email address.',
        });
        return;
      }

      const passwordCheck = validatePasswordPolicy(req.body.password, { isAdmin: false });
      if (!passwordCheck.valid) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: passwordCheck.reason ?? 'Password does not meet requirements.',
        });
        return;
      }

      const displayCheck = validateDisplayName(req.body.displayName);
      if (!displayCheck.valid) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: displayCheck.reason,
        });
        return;
      }

      const usernameCheck = validateUsername(req.body.username);
      if (!usernameCheck.valid) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: usernameCheck.reason,
        });
        return;
      }

      const migrateGuest = req.body.migrateGuest === true;

      try {
        const accountRepo = getAccountRepository();
        const passwordHash = await hashPassword(req.body.password as string);
        const created = await accountRepo.createLocalAccount({
          email,
          username: usernameCheck.value,
          displayName: displayCheck.value,
          passwordHash,
        });

        await accountRepo.clearFailedLoginsAndTouchLogin(created.id);
        const rawAuthToken = createOpaqueToken();
        await accountRepo.createAuthSession({
          authTokenHash: hashOpaqueToken(rawAuthToken),
          accountId: created.id,
          ttlMs: config.authSessionTtlMs,
          userAgentHash: hashUserAgent(req),
        });
        appendSetCookie(res, buildAuthCookieHeader(rawAuthToken, isSecureRequest(req)));

        // Optional migration runs strictly AFTER account creation and cookie issuance
        // so a migration conflict never misrepresents a successful signup as failed.
        const migration = await runOptionalGuestMigration(req, created.id, migrateGuest);
        const refreshedAccount = (await accountRepo.findById(created.id)) ?? created;
        const providers = await accountRepo.getProvidersForAccount(created.id);
        const profile = await getOrCreateProfile(created.ownerTokenHash);

        res.status(201).json({
          account: toPublicAccount(refreshedAccount, providers),
          profile: toPublicProfile(profile),
          migration,
        });
      } catch (err) {
        if (err instanceof DuplicateEmailError) {
          res.status(409).json({
            error: 'EMAIL_EXISTS',
            message: 'An account with this email already exists.',
          });
          return;
        }
        if (err instanceof DuplicateUsernameError) {
          res.status(409).json({
            error: 'USERNAME_EXISTS',
            message: 'That username is already taken.',
          });
          return;
        }
        console.error(
          '[POST /api/auth/register] failed:',
          err instanceof Error ? err.message : 'unknown error',
        );
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: 'Unable to create account right now.',
        });
      }
    },
  );

  router.post(
    '/login',
    loginLimiter,
    requireSameOriginOnUnsafe,
    async (req: Request, res: Response) => {
      if (!isPlainObject(req.body)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Sign-in payload must be a JSON object.',
        });
        return;
      }

      const email = normalizeEmail(req.body.email);
      const rawPassword = req.body.password;
      if (
        !isValidEmailFormat(email) ||
        typeof rawPassword !== 'string' ||
        rawPassword.length === 0 ||
        rawPassword.length > MAX_PASSWORD_LENGTH ||
        rawPassword.includes('\u0000')
      ) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Please provide a valid email and password.',
        });
        return;
      }

      const migrateGuest = req.body.migrateGuest === true;

      try {
        const accountRepo = getAccountRepository();
        const account = await accountRepo.findByEmail(email);

        if (account && account.status !== 'active') {
          await verifyPassword(rawPassword, null);
          await safeAppendAudit({
            actorAccountId: null,
            action: 'login_failed',
            targetAccountId: account.id,
            metadata: { reason: 'disabled' },
          });
          res.status(401).json({
            error: 'INVALID_CREDENTIALS',
            message: 'Invalid email or password.',
          });
          return;
        }

        if (account?.lockedUntil && Date.parse(account.lockedUntil) > Date.now()) {
          await verifyPassword(rawPassword, null);
          await safeAppendAudit({
            actorAccountId: null,
            action: 'login_failed',
            targetAccountId: account.id,
            metadata: { reason: 'locked' },
          });
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((Date.parse(account.lockedUntil) - Date.now()) / 1000),
          );
          res.setHeader('Retry-After', String(retryAfterSeconds));
          res.status(429).json({
            error: 'ACCOUNT_LOCKED',
            message: `Too many failed sign-in attempts. Please wait ${retryAfterSeconds}s and try again.`,
            retryAfterSeconds,
          });
          return;
        }

        // Always execute scrypt (dummy derivation on missing/null hash) to avoid timing leaks.
        const passwordMatches = await verifyPassword(rawPassword, account?.passwordHash ?? null);

        if (!account || account.status !== 'active' || !account.passwordHash || !passwordMatches) {
          if (account) {
            if (account.status !== 'active') {
              await safeAppendAudit({
                actorAccountId: null,
                action: 'login_failed',
                targetAccountId: account.id,
                metadata: { reason: 'disabled' },
              });
            } else if (!account.passwordHash) {
              await safeAppendAudit({
                actorAccountId: null,
                action: 'login_failed',
                targetAccountId: account.id,
                metadata: { reason: 'no_local_password' },
              });
            } else {
              const lockResult = await accountRepo.recordFailedLogin(
                account.id,
                config.maxFailedLoginAttempts,
                config.accountLockoutMs,
              );
              await safeAppendAudit({
                actorAccountId: null,
                action: 'login_failed',
                targetAccountId: account.id,
                metadata: {
                  reason: 'bad_password',
                  failedAttempts: lockResult.failedLoginAttempts,
                },
              });
              if (lockResult.lockedUntil) {
                const retryAfterSeconds = Math.max(
                  1,
                  Math.ceil((Date.parse(lockResult.lockedUntil) - Date.now()) / 1000),
                );
                res.setHeader('Retry-After', String(retryAfterSeconds));
                res.status(429).json({
                  error: 'ACCOUNT_LOCKED',
                  message: `Too many failed sign-in attempts. Please wait ${retryAfterSeconds}s and try again.`,
                  retryAfterSeconds,
                });
                return;
              }
            }
          }

          res.status(401).json({
            error: 'INVALID_CREDENTIALS',
            message: 'Invalid email or password.',
          });
          return;
        }

        await accountRepo.clearFailedLoginsAndTouchLogin(account.id);
        const rawAuthToken = createOpaqueToken();
        await accountRepo.createAuthSession({
          authTokenHash: hashOpaqueToken(rawAuthToken),
          accountId: account.id,
          ttlMs: config.authSessionTtlMs,
          userAgentHash: hashUserAgent(req),
        });
        appendSetCookie(res, buildAuthCookieHeader(rawAuthToken, isSecureRequest(req)));

        await safeAppendAudit({
          actorAccountId: account.id,
          action: 'login_succeeded',
          targetAccountId: account.id,
          metadata: { provider: 'local' },
        });

        const migration = await runOptionalGuestMigration(req, account.id, migrateGuest);
        const refreshedAccount = (await accountRepo.findById(account.id)) ?? account;
        const providers = await accountRepo.getProvidersForAccount(account.id);
        const profile = await getOrCreateProfile(account.ownerTokenHash);

        res.status(200).json({
          account: toPublicAccount(refreshedAccount, providers),
          profile: toPublicProfile(profile),
          migration,
        });
      } catch (err) {
        console.error(
          '[POST /api/auth/login] failed:',
          err instanceof Error ? err.message : 'unknown error',
        );
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: 'Unable to sign in right now.',
        });
      }
    },
  );

  router.post(
    '/logout',
    logoutLimiter,
    requireSameOriginOnUnsafe,
    async (req: Request, res: Response) => {
      try {
        const ctx = getAuthContext(req);
        const accountRepo = getAccountRepository();
        if (ctx.kind === 'account') {
          await accountRepo.revokeAuthSessionByTokenHash(ctx.authTokenHash);
          await safeAppendAudit({
            actorAccountId: ctx.account.id,
            action: 'logout',
            targetAccountId: ctx.account.id,
          });
        } else {
          const rawCookie = extractRawAuthCookieToken(req);
          if (isValidOpaqueHexToken(rawCookie)) {
            await accountRepo.revokeAuthSessionByTokenHash(hashOpaqueToken(rawCookie));
          }
        }
      } catch (err) {
        console.error(
          '[POST /api/auth/logout] failed:',
          err instanceof Error ? err.message : 'unknown error',
        );
      }

      // Clear only the auth session cookie; preserve guest mode cookie untouched.
      appendSetCookie(res, buildClearAuthCookieHeader(isSecureRequest(req)));
      res.status(200).json({ ok: true });
    },
  );

  router.get('/me', meLimiter, requireAuth, async (req: Request, res: Response) => {
    const ctx = getAuthContext(req);
    if (ctx.kind !== 'account') {
      res.status(401).json({
        error: 'AUTH_REQUIRED',
        message: 'Authentication is required to access this resource.',
      });
      return;
    }

    try {
      const profile = await getOrCreateProfile(ctx.ownerTokenHash);
      res.status(200).json({
        authenticated: true,
        account: toPublicAccount(ctx.account, ctx.providers),
        profile: toPublicProfile(profile),
      });
    } catch (err) {
      console.error(
        '[GET /api/auth/me] failed:',
        err instanceof Error ? err.message : 'unknown error',
      );
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: 'Unable to load account details right now.',
      });
    }
  });

  router.patch(
    '/profile',
    profileUpdateLimiter,
    requireSameOriginOnUnsafe,
    requireAuth,
    async (req: Request, res: Response) => {
      const ctx = getAuthContext(req);
      if (ctx.kind !== 'account') {
        res.status(401).json({
          error: 'AUTH_REQUIRED',
          message: 'Authentication is required to update your profile.',
        });
        return;
      }

      if (!isPlainObject(req.body)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Profile update payload must be a JSON object.',
        });
        return;
      }

      const keys = Object.keys(req.body);
      if (keys.length === 0) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Provide at least one profile field to update.',
        });
        return;
      }

      for (const key of keys) {
        if (!ALLOWED_PROFILE_UPDATE_KEYS.has(key)) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: 'Only displayName, username, and photoUrl can be updated.',
          });
          return;
        }
      }

      const updates: UpdateProfileInput = {};

      if ('displayName' in req.body) {
        const displayCheck = validateDisplayName(req.body.displayName);
        if (!displayCheck.valid) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: displayCheck.reason,
          });
          return;
        }
        updates.displayName = displayCheck.value;
      }

      if ('username' in req.body) {
        const usernameCheck = validateUsername(req.body.username);
        if (!usernameCheck.valid) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: usernameCheck.reason,
          });
          return;
        }
        updates.username = usernameCheck.value;
      }

      if ('photoUrl' in req.body) {
        const photoCheck = validatePhotoUrl(req.body.photoUrl);
        if (!photoCheck.valid) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: photoCheck.reason,
          });
          return;
        }
        updates.photoUrl = photoCheck.value;
      }

      try {
        const updated = await getAccountRepository().updateProfile(ctx.account.id, updates);
        res.status(200).json({
          account: toPublicAccount(updated, ctx.providers),
        });
      } catch (err) {
        if (err instanceof DuplicateUsernameError) {
          res.status(409).json({
            error: 'USERNAME_EXISTS',
            message: 'That username is already taken.',
          });
          return;
        }
        if (err instanceof AccountNotFoundError) {
          res.status(401).json({
            error: 'AUTH_REQUIRED',
            message: 'Authentication is required to update your profile.',
          });
          return;
        }
        console.error(
          '[PATCH /api/auth/profile] failed:',
          err instanceof Error ? err.message : 'unknown error',
        );
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: 'Unable to update profile right now.',
        });
      }
    },
  );

  router.post(
    '/migrate-guest',
    migrateLimiter,
    requireSameOriginOnUnsafe,
    requireAuth,
    async (req: Request, res: Response) => {
      const ctx = getAuthContext(req);
      if (ctx.kind !== 'account') {
        res.status(401).json({
          error: 'AUTH_REQUIRED',
          message: 'Authentication is required to migrate guest progress.',
        });
        return;
      }

      if (req.body !== undefined && req.body !== null) {
        if (!isPlainObject(req.body)) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: 'Request body must be a JSON object.',
          });
          return;
        }
        for (const forbiddenKey of FORBIDDEN_MIGRATION_BODY_KEYS) {
          if (forbiddenKey in req.body) {
            res.status(400).json({
              error: 'VALIDATION_ERROR',
              message: 'Guest migration uses your active browser guest token only.',
            });
            return;
          }
        }
      }

      const rawGuest = extractRawGuestToken(req);
      if (!rawGuest) {
        const profile = await getOrCreateProfile(ctx.ownerTokenHash);
        res.status(200).json({
          attempted: false,
          status: 'no_guest_data',
          migrated: false,
          alreadyLinked: false,
          reboundSessionsCount: 0,
          summary: null,
          profile: toPublicProfile(profile),
        });
        return;
      }

      try {
        const result = await getAccountRepository().linkAndMigrateGuest({
          accountId: ctx.account.id,
          guestTokenHash: hashPlayerToken(rawGuest),
        });
        const profile = await getOrCreateProfile(ctx.ownerTokenHash);
        const status = result.alreadyLinked
          ? 'already_linked'
          : result.migrated
            ? 'migrated'
            : 'no_guest_data';
        res.status(200).json({
          attempted: true,
          status,
          ...result,
          profile: toPublicProfile(profile),
        });
      } catch (err) {
        if (err instanceof GuestAlreadyLinkedError) {
          res.status(409).json({
            error: 'GUEST_ALREADY_LINKED',
            message: 'This guest progress is already linked to another account.',
          });
          return;
        }
        console.error(
          '[POST /api/auth/migrate-guest] failed:',
          err instanceof Error ? err.message : 'unknown error',
        );
        res.status(500).json({
          error: 'MIGRATION_FAILED',
          message: 'Unable to migrate guest progress right now.',
        });
      }
    },
  );

  return router;
}
