import type { Request, Response } from 'express';
import { config } from '../config.js';
import { parseCookieValue } from '../game/profileStore.js';

export function isValidOpaqueHexToken(token: string | null | undefined): token is string {
  return Boolean(token && /^[a-f0-9]{64}$/.test(token));
}

/**
 * Detects HTTPS both directly and behind reverse proxies (e.g. Google Cloud Run)
 * where `X-Forwarded-Proto` may contain a comma-separated proxy chain.
 */
export function isSecureRequest(req: Request): boolean {
  if (config.nodeEnv !== 'production') return false;
  if (req.secure === true) return true;
  const header = req.headers['x-forwarded-proto'];
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string') return false;
  const firstProto = raw.split(',')[0]?.trim().toLowerCase();
  return firstProto === 'https';
}

export function appendSetCookie(res: Response, cookieHeader: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieHeader);
    return;
  }
  const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  if (!list.includes(cookieHeader)) {
    list.push(cookieHeader);
  }
  res.setHeader('Set-Cookie', list);
}

export function buildAuthCookieHeader(rawToken: string, isSecure: boolean): string {
  const maxAgeSeconds = Math.max(60, Math.floor(config.authSessionTtlMs / 1000));
  const attrs = [
    `${config.authCookieName}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildClearAuthCookieHeader(isSecure: boolean): string {
  const attrs = [
    `${config.authCookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function extractRawAuthCookieToken(req: Request): string | null {
  return parseCookieValue(req.headers.cookie, config.authCookieName);
}

export function extractRawGuestToken(req: Request): string | null {
  const cookieToken = parseCookieValue(req.headers.cookie, config.profileCookieName);
  if (isValidOpaqueHexToken(cookieToken)) {
    return cookieToken;
  }
  const headerToken =
    typeof req.headers['x-player-token'] === 'string'
      ? req.headers['x-player-token'].trim()
      : null;
  if (isValidOpaqueHexToken(headerToken)) {
    return headerToken;
  }
  return null;
}

function getRequestHost(req: Request): string {
  const hostHeader = req.headers.host;
  if (typeof hostHeader === 'string' && hostHeader.trim()) {
    return hostHeader.trim().toLowerCase();
  }
  return '';
}

function getConfiguredAppOrigin(): string | null {
  if (!config.appUrl) return null;
  try {
    return new URL(config.appUrl).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Defense-in-depth CSRF protection for cookie-authenticated unsafe methods.
 * Rejects cross-site Fetch Metadata and mismatched Origin headers while allowing
 * absent Origin (same-origin non-browser clients, CLI, and in-process tests).
 */
export function requireSameOriginOnUnsafe(req: Request, res: Response, next: () => void): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite.trim().toLowerCase() === 'cross-site') {
    res.status(403).json({
      error: 'CSRF_REJECTED',
      message: 'Cross-site state-changing requests are not allowed.',
    });
    return;
  }

  const originHeader = req.headers.origin;
  if (originHeader === undefined) {
    next();
    return;
  }

  const rawOrigin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim() || rawOrigin.trim().toLowerCase() === 'null') {
    res.status(403).json({
      error: 'CSRF_REJECTED',
      message: 'Request origin could not be verified.',
    });
    return;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(rawOrigin.trim());
  } catch {
    res.status(403).json({
      error: 'CSRF_REJECTED',
      message: 'Request origin could not be verified.',
    });
    return;
  }

  const originStr = parsedOrigin.origin.toLowerCase();
  const configuredOrigin = getConfiguredAppOrigin();
  if (configuredOrigin && originStr === configuredOrigin) {
    next();
    return;
  }

  const host = getRequestHost(req);
  if (host) {
    if (config.nodeEnv === 'production') {
      const expectedProto = isSecureRequest(req) ? 'https:' : 'http:';
      if (parsedOrigin.protocol === expectedProto && parsedOrigin.host.toLowerCase() === host) {
        next();
        return;
      }
    } else if (
      (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') &&
      parsedOrigin.host.toLowerCase() === host
    ) {
      next();
      return;
    }
  }

  res.status(403).json({
    error: 'CSRF_REJECTED',
    message: 'Cross-origin request rejected.',
  });
}
