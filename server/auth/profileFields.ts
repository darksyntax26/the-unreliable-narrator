export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 24;
export const MAX_DISPLAY_NAME_LENGTH = 80;
export const MAX_PHOTO_URL_LENGTH = 512;

const USERNAME_REGEX = /^[a-z0-9_]{3,24}$/;
const LOCAL_ASSET_PATH_REGEX = /^\/src\/assets\/[a-zA-Z0-9/_-]+\.(jpg|jpeg|png|webp)$/i;
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;

const RESERVED_USERNAMES = new Set<string>([
  'admin',
  'administrator',
  'root',
  'system',
  'narrator',
  'the_unreliable_narrator',
  'official',
  'support',
  'security',
  'staff',
  'moderator',
  'mod',
  'api',
  'auth',
  'account',
  'login',
  'register',
  'logout',
  'guest',
  'archive',
  'null',
  'undefined',
]);

export type FieldValidationResult<T> =
  | { valid: true; value: T }
  | { valid: false; reason: string };

export function validateDisplayName(raw: unknown): FieldValidationResult<string> {
  if (typeof raw !== 'string') {
    return { valid: false, reason: 'Display name must be a string.' };
  }
  const cleaned = raw.replace(CONTROL_CHARS_REGEX, '').trim();
  if (cleaned.length === 0 || cleaned.length > MAX_DISPLAY_NAME_LENGTH) {
    return {
      valid: false,
      reason: `Display name must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters.`,
    };
  }
  return { valid: true, value: cleaned };
}

export function normalizeUsernameInput(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsername(raw: unknown): FieldValidationResult<string | null> {
  if (raw === undefined || raw === null) {
    return { valid: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { valid: false, reason: 'Username must be a string.' };
  }
  const normalized = normalizeUsernameInput(raw);
  if (normalized.length === 0) {
    return { valid: true, value: null };
  }
  if (!USERNAME_REGEX.test(normalized)) {
    return {
      valid: false,
      reason: `Username must be ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} characters using lowercase letters, numbers, or underscores.`,
    };
  }
  if (RESERVED_USERNAMES.has(normalized)) {
    return {
      valid: false,
      reason: 'That username is reserved.',
    };
  }
  return { valid: true, value: normalized };
}

export function validatePhotoUrl(raw: unknown): FieldValidationResult<string | null> {
  if (raw === undefined || raw === null) {
    return { valid: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { valid: false, reason: 'Profile picture URL must be a string.' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { valid: true, value: null };
  }
  if (trimmed.length > MAX_PHOTO_URL_LENGTH) {
    return {
      valid: false,
      reason: `Profile picture URL must not exceed ${MAX_PHOTO_URL_LENGTH} characters.`,
    };
  }
  if (CONTROL_CHARS_REGEX.test(trimmed) || /\s/.test(trimmed)) {
    return { valid: false, reason: 'Profile picture URL contains invalid characters.' };
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.includes('..') || !LOCAL_ASSET_PATH_REGEX.test(trimmed)) {
      return {
        valid: false,
        reason: 'Local profile picture paths must reference a valid bundled image asset.',
      };
    }
    return { valid: true, value: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Profile picture URL must be a valid HTTPS URL.' };
  }

  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    return {
      valid: false,
      reason: 'Profile picture URL must use HTTPS without embedded credentials.',
    };
  }

  return { valid: true, value: parsed.toString() };
}
