import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const DEFAULT_GEMINI_MODEL = 'gemini-helium';

export const config = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL,
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  dataDir: (process.env.DATA_DIR || '').trim() || path.resolve(process.cwd(), 'server', 'data', 'runtime'),
  profileCookieName: 'un_player_token',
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
