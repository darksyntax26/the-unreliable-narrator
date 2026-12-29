import type { NextFunction, Request, Response } from 'express';
import { getAccountRepository } from '../auth/accountStore.js';
import type { AuthIdentityProvider } from '../auth/authVerifier.js';
import {
  appendSetCookie,
  buildClearAuthCookieHeader,
  extractRawAuthCookieToken,
  isSecureRequest,
  isValidOpaqueHexToken,
} from '../auth/cookies.js';
import { hashOpaqueToken } from '../auth/password.js';
import type { AccountRecord } from '../repositories/accountRepository.js';

export type RequestAuthContext =
  | {
      kind: 'account';
      account: AccountRecord;
      providers: AuthIdentityProvider[];
      authTokenHash: string;
      ownerTokenHash: string;
    }
  | {
      kind: 'invalid_auth';
    }
  | {
      kind: 'none';
    };

const authContextMap = new WeakMap<Request, RequestAuthContext>();

export function getAuthContext(req: Request): RequestAuthContext {
  return authContextMap.get(req) ?? { kind: 'none' };
}

/**
 * Resolves an active authenticated account from the HttpOnly `un_auth_session` cookie.
 *
 * Precedence & fail-closed behavior:
 * - No cookie -> `kind: 'none'` (existing guest mode continues untouched).
 * - Valid cookie -> `kind: 'account'` (never overridden by X-Player-Token or guest cookie).
 * - Malformed/expired/revoked/disabled cookie -> `kind: 'invalid_auth'` (callers clear
 *   cookie and return 401 on protected/gameplay routes instead of silently falling back
 *   to a leftover guest identity; login/register/logout may still replace/clear it).
 */
export async function attachAuthContext(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawCookie = extractRawAuthCookieToken(req);
    if (!rawCookie) {
      authContextMap.set(req, { kind: 'none' });
      next();
      return;
    }

    if (!isValidOpaqueHexToken(rawCookie)) {
      authContextMap.set(req, { kind: 'invalid_auth' });
      next();
      return;
    }

    const authTokenHash = hashOpaqueToken(rawCookie);
    const valid = await getAccountRepository().findValidAuthSessionByTokenHash(authTokenHash);
    if (!valid) {
      authContextMap.set(req, { kind: 'invalid_auth' });
      next();
      return;
    }

    authContextMap.set(req, {
      kind: 'account',
      account: valid.account,
      providers: valid.providers,
      authTokenHash,
      ownerTokenHash: valid.account.ownerTokenHash,
    });
    next();
  } catch (err) {
    console.error(
      '[attachAuthContext] failed:',
      err instanceof Error ? err.message : 'unknown error',
    );
    authContextMap.set(req, { kind: 'invalid_auth' });
    next();
  }
}

export function rejectInvalidAuthCookie(req: Request, res: Response, next: NextFunction): void {
  const ctx = getAuthContext(req);
  if (ctx.kind === 'invalid_auth') {
    appendSetCookie(res, buildClearAuthCookieHeader(isSecureRequest(req)));
    res.status(401).json({
      error: 'AUTH_REQUIRED',
      message: 'Your session has expired or is no longer valid. Please sign in again.',
    });
    return;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const ctx = getAuthContext(req);
  if (ctx.kind === 'account') {
    next();
    return;
  }
  if (ctx.kind === 'invalid_auth') {
    appendSetCookie(res, buildClearAuthCookieHeader(isSecureRequest(req)));
  }
  res.status(401).json({
    error: 'AUTH_REQUIRED',
    message: 'Authentication is required to access this resource.',
  });
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const ctx = getAuthContext(req);
  if (ctx.kind !== 'account') {
    if (ctx.kind === 'invalid_auth') {
      appendSetCookie(res, buildClearAuthCookieHeader(isSecureRequest(req)));
    }
    res.status(401).json({
      error: 'AUTH_REQUIRED',
      message: 'Authentication is required to access this resource.',
    });
    return;
  }
  if (ctx.account.role !== 'admin' || ctx.account.status !== 'active') {
    res.status(403).json({
      error: 'ADMIN_REQUIRED',
      message: 'Administrator privileges are required to access this resource.',
    });
    return;
  }
  next();
}
