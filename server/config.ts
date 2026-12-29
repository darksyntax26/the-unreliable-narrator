import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const DEFAULT_GEMINI_MODEL = 'gemini-helium';
export type DbProvider = 'sqlite' | 'json' | 'postgres';

function resolveDbProvider(raw: string | undefined): DbProvider {
  const normalized = (raw || '').trim().toLowerCase();
  if (normalized === 'json') return 'json';
  if (normalized === 'postgres' || normalized === 'postgresql') return 'postgres';
  return 'sqlite';
}

export const config = {
  appVersion: '3.0.0-alpha.1',
  appUrl: (process.env.APP_URL || '').trim(),
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  dbProvider: resolveDbProvider(process.env.DB_PROVIDER),
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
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
