import crypto from 'node:crypto';

const SCRYPT_PREFIX = 'scrypt';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAX_MEM_BYTES = 64 * 1024 * 1024;
export const MAX_PASSWORD_LENGTH = 128;
export const MIN_PLAYER_PASSWORD_LENGTH = 8;
export const MIN_ADMIN_PASSWORD_LENGTH = 12;

// Random per-process dummy salt/hash used solely so unknown-email or external-only
// logins still perform a full scrypt derivation to avoid timing enumeration leaks.
const DUMMY_SALT = crypto.randomBytes(SALT_LENGTH);
const DUMMY_HASH = crypto.scryptSync('__unreliable_narrator_dummy__', DUMMY_SALT, KEY_LENGTH, {
  N: SCRYPT_N,
  r: SCRYPT_R,
  p: SCRYPT_P,
  maxmem: MAX_MEM_BYTES,
});

export interface PasswordPolicyResult {
  valid: boolean;
  reason?: string;
}

export function validatePasswordPolicy(
  password: unknown,
  options?: { isAdmin?: boolean },
): PasswordPolicyResult {
  if (typeof password !== 'string') {
    return { valid: false, reason: 'Password must be a string.' };
  }
  if (password.includes('\u0000')) {
    return { valid: false, reason: 'Password contains an invalid character.' };
  }
  const minLen = options?.isAdmin ? MIN_ADMIN_PASSWORD_LENGTH : MIN_PLAYER_PASSWORD_LENGTH;
  if (password.length < minLen) {
    return {
      valid: false,
      reason: `Password must be at least ${minLen} characters long.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }
  if (password.trim().length === 0) {
    return { valid: false, reason: 'Password cannot be whitespace only.' };
  }
  return { valid: true };
}

function deriveScrypt(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
  keyLen: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keyLen, { N: n, r, p, maxmem: MAX_MEM_BYTES }, (err, derived) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derived);
    });
  });
}

function parseStoredScryptHash(stored: string): {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  expected: Buffer;
} | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== SCRYPT_PREFIX) return null;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  // Guard against malformed or maliciously inflated cost parameters.
  if (
    !Number.isInteger(n) ||
    n < 1024 ||
    n > 65536 ||
    (n & (n - 1)) !== 0 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 4
  ) {
    return null;
  }

  if (!/^[a-f0-9]+$/i.test(parts[4]) || !/^[a-f0-9]+$/i.test(parts[5])) {
    return null;
  }
  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  if (salt.length < 8 || expected.length < 32 || expected.length > 128) {
    return null;
  }

  return { n, r, p, salt, expected };
}

export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error('Password does not meet length requirements.');
  }
  const salt = crypto.randomBytes(SALT_LENGTH);
  const derived = await deriveScrypt(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, KEY_LENGTH);
  return `${SCRYPT_PREFIX}$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(
  password: unknown,
  storedHash: string | null | undefined,
): Promise<boolean> {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return false;
  }

  const parsed = storedHash ? parseStoredScryptHash(storedHash) : null;
  if (!parsed) {
    // Perform dummy derivation so missing/external-only accounts match normal latency.
    const dummy = await deriveScrypt(password, DUMMY_SALT, SCRYPT_N, SCRYPT_R, SCRYPT_P, KEY_LENGTH);
    crypto.timingSafeEqual(dummy, DUMMY_HASH);
    return false;
  }

  try {
    const derived = await deriveScrypt(
      password,
      parsed.salt,
      parsed.n,
      parsed.r,
      parsed.p,
      parsed.expected.length,
    );
    if (derived.length !== parsed.expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, parsed.expected);
  } catch {
    return false;
  }
}

export function createOpaqueToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function deriveAccountOwnerTokenHash(accountId: string): string {
  return crypto.createHash('sha256').update(`acct:${accountId}`).digest('hex');
}

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidEmailFormat(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}
