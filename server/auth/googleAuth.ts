import crypto from 'node:crypto';
import { config } from '../config.js';
import type { AuthVerifier, VerifiedExternalIdentity } from './authVerifier.js';
import { isValidEmailFormat, normalizeEmail } from './password.js';
import { validatePhotoUrl } from './profileFields.js';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set<string>(['https://accounts.google.com', 'accounts.google.com']);
const MAX_TOKEN_LENGTH = 4096;
const CLOCK_SKEW_SECONDS = 30;
const MIN_CACHE_TTL_MS = 60_000;
const MAX_CACHE_TTL_MS = 6 * 60 * 60_000;
const DEFAULT_CACHE_TTL_MS = 60 * 60_000;
const MIN_FORCED_REFRESH_GAP_MS = 10_000;

export interface GoogleJwk {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

export interface GoogleJwksDocument {
  keys: GoogleJwk[];
  cacheMaxAgeMs?: number;
}

export type GoogleAuthErrorCode =
  | 'GOOGLE_NOT_CONFIGURED'
  | 'INVALID_GOOGLE_TOKEN'
  | 'GOOGLE_TOKEN_EXPIRED'
  | 'GOOGLE_EMAIL_UNVERIFIED'
  | 'GOOGLE_JWKS_UNAVAILABLE';

export class GoogleAuthError extends Error {
  public readonly code: GoogleAuthErrorCode;
  public readonly status: number;

  constructor(code: GoogleAuthErrorCode, message: string, status = 401) {
    super(message);
    this.name = 'GoogleAuthError';
    this.code = code;
    this.status = status;
  }
}

export interface GoogleIdTokenVerifierOptions {
  /** Override expected OAuth 2.0 Web Client ID (defaults to `config.googleClientId`). */
  clientId?: string;
  /** Injectable JWKS fetcher for isolated unit tests (zero network calls). */
  jwksFetcher?: () => Promise<GoogleJwksDocument>;
  /** Optional clock override in epoch ms for expiration testing. */
  nowMs?: () => number;
}

function parseMaxAgeMs(cacheControl: string | null): number {
  if (!cacheControl) return DEFAULT_CACHE_TTL_MS;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_CACHE_TTL_MS;
  const secs = Number(match[1]);
  if (!Number.isFinite(secs) || secs <= 0) return MIN_CACHE_TTL_MS;
  return Math.max(MIN_CACHE_TTL_MS, Math.min(MAX_CACHE_TTL_MS, secs * 1000));
}

function decodeBase64UrlJson<T>(segment: string): T {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Malformed Google sign-in token.');
  }
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    return JSON.parse(raw) as T;
  } catch {
    throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Malformed Google sign-in token.');
  }
}

async function defaultFetchGoogleJwks(): Promise<GoogleJwksDocument> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(GOOGLE_JWKS_URL, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`JWKS HTTP ${response.status}`);
    }
    const json = (await response.json()) as { keys?: unknown };
    if (!Array.isArray(json?.keys)) {
      throw new Error('JWKS missing keys array');
    }
    return {
      keys: json.keys as GoogleJwk[],
      cacheMaxAgeMs: parseMaxAgeMs(response.headers.get('cache-control')),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Zero-dependency standards-based Google OAuth 2.0 ID-token verifier.
 * Uses Google Identity Services RS256 ID tokens verified strictly against Google's
 * public JWK set via Node's native `node:crypto` — no Firebase/third-party SDK needed.
 */
export class GoogleIdTokenVerifier implements AuthVerifier {
  public readonly provider = 'google' as const;
  private readonly overrideClientId?: string;
  private readonly jwksFetcher: () => Promise<GoogleJwksDocument>;
  private readonly nowMs: () => number;

  private cachedKeys = new Map<string, GoogleJwk>();
  private cacheExpiresAt = 0;
  private lastFetchAt = 0;

  constructor(options?: GoogleIdTokenVerifierOptions) {
    this.overrideClientId = options?.clientId;
    this.jwksFetcher = options?.jwksFetcher ?? defaultFetchGoogleJwks;
    this.nowMs = options?.nowMs ?? (() => Date.now());
  }

  private getExpectedClientId(): string {
    return (this.overrideClientId ?? config.googleClientId).trim();
  }

  isConfigured(): boolean {
    return Boolean(this.getExpectedClientId());
  }

  getClientId(): string | null {
    const id = this.getExpectedClientId();
    return id || null;
  }

  private async refreshJwks(force = false): Promise<void> {
    const now = this.nowMs();
    if (!force && this.cachedKeys.size > 0 && now < this.cacheExpiresAt) {
      return;
    }
    if (force && this.cachedKeys.size > 0 && now - this.lastFetchAt < MIN_FORCED_REFRESH_GAP_MS) {
      return;
    }
    let doc: GoogleJwksDocument;
    try {
      doc = await this.jwksFetcher();
    } catch {
      throw new GoogleAuthError(
        'GOOGLE_JWKS_UNAVAILABLE',
        'Unable to verify Google credentials right now. Please try again shortly.',
        503,
      );
    }

    const next = new Map<string, GoogleJwk>();
    for (const key of doc.keys) {
      if (key && key.kty === 'RSA' && typeof key.kid === 'string' && key.kid.trim()) {
        next.set(key.kid, key);
      }
    }
    if (next.size === 0) {
      throw new GoogleAuthError(
        'GOOGLE_JWKS_UNAVAILABLE',
        'Unable to verify Google credentials right now.',
        503,
      );
    }
    this.cachedKeys = next;
    this.lastFetchAt = now;
    this.cacheExpiresAt = now + Math.max(MIN_CACHE_TTL_MS, Math.min(MAX_CACHE_TTL_MS, doc.cacheMaxAgeMs ?? DEFAULT_CACHE_TTL_MS));
  }

  private async resolveSigningKey(kid: string): Promise<GoogleJwk | null> {
    await this.refreshJwks(false);
    const existing = this.cachedKeys.get(kid);
    if (existing) return existing;
    await this.refreshJwks(true);
    return this.cachedKeys.get(kid) ?? null;
  }

  async verifyIdToken(idToken: string): Promise<VerifiedExternalIdentity> {
    const expectedClientId = this.getExpectedClientId();
    if (!expectedClientId) {
      throw new GoogleAuthError(
        'GOOGLE_NOT_CONFIGURED',
        'Google Sign-In is not configured on this server yet.',
        503,
      );
    }

    if (typeof idToken !== 'string') {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Missing Google sign-in token.');
    }
    const trimmed = idToken.trim();
    if (!trimmed || trimmed.length > MAX_TOKEN_LENGTH || /\s/.test(trimmed)) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Malformed Google sign-in token.');
    }

    const parts = trimmed.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Malformed Google sign-in token.');
    }
    const [headerB64, payloadB64, sigB64] = parts;

    const header = decodeBase64UrlJson<{ alg?: unknown; kid?: unknown; typ?: unknown }>(headerB64);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Unsupported Google token signature.');
    }

    const jwk = await this.resolveSigningKey(header.kid);
    if (!jwk || !jwk.n || !jwk.e) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Unable to verify Google token key.');
    }

    let signatureValid = false;
    try {
      const publicKey = crypto.createPublicKey({
        key: { kty: 'RSA', n: jwk.n, e: jwk.e },
        format: 'jwk',
      });
      const signature = Buffer.from(sigB64, 'base64url');
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${headerB64}.${payloadB64}`, 'utf8');
      verifier.end();
      signatureValid = verifier.verify(publicKey, signature);
    } catch {
      signatureValid = false;
    }

    if (!signatureValid) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Google sign-in signature verification failed.');
    }

    const payload = decodeBase64UrlJson<Record<string, unknown>>(payloadB64);
    const nowSec = Math.floor(this.nowMs() / 1000);

    if (typeof payload.iss !== 'string' || !GOOGLE_ISSUERS.has(payload.iss)) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Invalid Google token issuer.');
    }

    const aud = payload.aud;
    const audMatches = aud === expectedClientId;
    if (!audMatches) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Google token audience does not match this application.');
    }

    const exp = payload.exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Google token missing expiration.');
    }
    if (exp <= nowSec - CLOCK_SKEW_SECONDS) {
      throw new GoogleAuthError('GOOGLE_TOKEN_EXPIRED', 'Your Google sign-in token expired. Please try again.');
    }

    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || payload.nbf > nowSec + CLOCK_SKEW_SECONDS) {
        throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Google token is not valid yet.');
      }
    }

    if (payload.iat !== undefined) {
      if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > nowSec + 300) {
        throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Google token issued-at timestamp is invalid.');
      }
    }

    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!sub || sub.length > 128) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Google token missing immutable subject ID.');
    }

    const email = normalizeEmail(payload.email);
    if (!isValidEmailFormat(email)) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN', 'Google account did not supply a valid email.');
    }

    if (payload.email_verified !== true) {
      throw new GoogleAuthError(
        'GOOGLE_EMAIL_UNVERIFIED',
        'Please verify your email address with Google before signing in.',
        403,
      );
    }

    const rawName = typeof payload.name === 'string' ? payload.name.trim().slice(0, 80) : '';
    const displayName = rawName || email.split('@')[0].slice(0, 80) || 'Investigator';

    let photoUrl: string | null = null;
    if (typeof payload.picture === 'string' && payload.picture.trim()) {
      const checked = validatePhotoUrl(payload.picture.trim());
      if (checked.valid) photoUrl = checked.value;
    }

    return {
      provider: 'google',
      providerSubject: sub,
      email,
      emailVerified: true,
      displayName,
      photoUrl,
    };
  }
}

export const defaultGoogleIdTokenVerifier = new GoogleIdTokenVerifier();
