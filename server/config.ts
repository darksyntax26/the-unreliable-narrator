import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const DEFAULT_GEMINI_MODEL = 'gemini-helium';
export type DbProvider = 'sqlite' | 'json' | 'postgres';

function resolveDbProvider(raw: string | undefined): DbProvider {
  const normalized = (raw || '').trim().toLowerCase();
  if (!normalized || normalized === 'sqlite') return 'sqlite';
  if (normalized === 'json') return 'json';
  if (normalized === 'postgres' || normalized === 'postgresql') return 'postgres';
  throw new Error(
    `Unsupported DB_PROVIDER "${normalized}". Expected one of: sqlite, json, postgres.`,
  );
}

/**
 * Validates PostgreSQL connection string strictly without logging or exposing its value.
 */
export function validatePostgresConfig(
  connectionString: string,
  envLabel = 'DATABASE_URL',
): void {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    throw new Error(
      `DB_PROVIDER=postgres requires ${envLabel} to be set. Refusing to fall back to SQLite or in-memory storage.`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `${envLabel} is not a valid PostgreSQL URL (expected postgres:// or postgresql:// scheme).`,
    );
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `${envLabel} must use the postgres:// or postgresql:// scheme.`,
    );
  }
}

export const config = {
  appVersion: '3.0.0-alpha.1',
  appUrl: (process.env.APP_URL || '').trim(),
  googleClientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  dbProvider: resolveDbProvider(process.env.DB_PROVIDER),
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  directDatabaseUrl: (process.env.DIRECT_DATABASE_URL || '').trim(),
  dbPoolMax: Number(process.env.DB_POOL_MAX) || 5,
  dbConnectTimeoutMs: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 10_000,
  dbIdleTimeoutMs: Number(process.env.DB_IDLE_TIMEOUT_MS) || 30_000,
  dbQueryTimeoutMs: Number(process.env.DB_QUERY_TIMEOUT_MS) || 15_000,
  dbSslMode: (process.env.DB_SSL_MODE || '').trim().toLowerCase(),
  dbSslRejectUnauthorized:
    (process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').trim().toLowerCase() !== 'false',
  sqlitePath: (process.env.SQLITE_PATH || '').trim(),
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL,
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  dataDir: (process.env.DATA_DIR || '').trim() || path.resolve(process.cwd(), 'server', 'data', 'runtime'),
  profileCookieName: 'un_player_token',
  authCookieName: 'un_auth_session',
  authSessionTtlMs: 1000 * 60 * 60 * 24 * 14,
  maxFailedLoginAttempts: 5,
  accountLockoutMs: 1000 * 60 * 15,
  maxSessions: 500,
  maxProfiles: 2000,
  sessionTtlMs: 1000 * 60 * 60 * 6,
  maxQuestionLength: 320,
  maxExplanationLength: 400,
  maxGeneralNoteLength: 600,
  askCooldownMs: 600,
  passMinLies: 2,
  startingHintTokens: 2,
  startingScannerCharges: 1,
  startingRetryTokens: 2,
};

export function isGeminiConfigured(): boolean {
  const key = config.geminiApiKey;
  if (!key) return false;
  const lowered = key.toLowerCase();
  if (lowered.includes('my_gemini_api_key') || lowered.includes('placeholder') || key.length < 12) {
    return false;
  }
  return true;
}

export function isGoogleAuthConfigured(): boolean {
  const clientId = config.googleClientId;
  if (!clientId) return false;
  const lowered = clientId.toLowerCase();
  if (lowered.includes('placeholder') || lowered.includes('your_google_client_id')) {
    return false;
  }
  return clientId.endsWith('.apps.googleusercontent.com') || clientId.length >= 16;
}
