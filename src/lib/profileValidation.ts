import { ASSETS } from './assets';

export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 24;
export const MAX_DISPLAY_NAME_LENGTH = 80;
export const MAX_PHOTO_URL_LENGTH = 512;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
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

export interface AvatarPreset {
  id: string;
  label: string;
  src: string;
}

export const CURATED_AVATAR_PRESETS: readonly AvatarPreset[] = [
  { id: 'rao', label: 'Inspector Portrait', src: ASSETS.witnesses.rao },
  { id: 'priya', label: 'Guest Dossier', src: ASSETS.witnesses.priya },
  { id: 'mohan', label: 'Night Watch', src: ASSETS.witnesses.mohan },
  { id: 'devika', label: 'Chief Archivist', src: ASSETS.witnesses.devika },
  { id: 'kabir', label: 'Field Operative', src: ASSETS.witnesses.kabir },
  { id: 'meera_iyer', label: 'Forensic Analyst', src: ASSETS.witnesses.meera_iyer },
];

export type ClientFieldResult<T> =
  | { valid: true; value: T }
  | { valid: false; reason: string };

export function validateEmailInput(raw: string): ClientFieldResult<string> {
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !EMAIL_REGEX.test(normalized)) {
    return { valid: false, reason: 'Please enter a valid email address.' };
  }
  return { valid: true, value: normalized };
}

export function validateRegistrationPassword(raw: string): ClientFieldResult<string> {
  if (raw.includes('\u0000')) {
    return { valid: false, reason: 'Password contains an invalid character.' };
  }
  if (raw.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, reason: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (raw.length > MAX_PASSWORD_LENGTH) {
    return { valid: false, reason: `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.` };
  }
  if (raw.trim().length === 0) {
    return { valid: false, reason: 'Password cannot be whitespace only.' };
  }
  return { valid: true, value: raw };
}

export function validateLoginPassword(raw: string): ClientFieldResult<string> {
  if (!raw || raw.length > MAX_PASSWORD_LENGTH || raw.includes('\u0000')) {
    return { valid: false, reason: 'Please enter your password.' };
  }
  return { valid: true, value: raw };
}

export function validateDisplayNameInput(raw: string): ClientFieldResult<string> {
  const cleaned = raw.replace(CONTROL_CHARS_REGEX, '').trim();
  if (!cleaned || cleaned.length > MAX_DISPLAY_NAME_LENGTH) {
    return {
      valid: false,
      reason: `Display name must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters.`,
    };
  }
  return { valid: true, value: cleaned };
}

export function validateUsernameInput(raw: string): ClientFieldResult<string | null> {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return { valid: true, value: null };
  }
  if (!USERNAME_REGEX.test(normalized)) {
    return {
      valid: false,
      reason: `Use ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} lowercase letters, numbers, or underscores.`,
    };
  }
  if (RESERVED_USERNAMES.has(normalized)) {
    return { valid: false, reason: 'That username is reserved.' };
  }
  return { valid: true, value: normalized };
}

export function validatePhotoUrlInput(raw: string): ClientFieldResult<string | null> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, value: null };
  }
  if (trimmed.length > MAX_PHOTO_URL_LENGTH) {
    return { valid: false, reason: `URL must not exceed ${MAX_PHOTO_URL_LENGTH} characters.` };
  }
  if (CONTROL_CHARS_REGEX.test(trimmed) || /\s/.test(trimmed)) {
    return { valid: false, reason: 'Profile picture URL contains invalid characters.' };
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.includes('..') || !LOCAL_ASSET_PATH_REGEX.test(trimmed)) {
      return {
        valid: false,
        reason: 'Select a built-in portrait or provide a valid HTTPS image URL.',
      };
    }
    return { valid: true, value: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Please enter a valid HTTPS image URL.' };
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    return { valid: false, reason: 'Image URL must use HTTPS without embedded credentials.' };
  }
  return { valid: true, value: parsed.toString() };
}

export function getDisplayInitials(displayName: string, email?: string): string {
  const source = displayName.trim() || email?.split('@')[0]?.trim() || 'IN';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}
