import { GoogleGenAI } from '@google/genai';
import { config, isGeminiConfigured } from '../config.js';

export type GeminiErrorKind =
  | 'missing_key'
  | 'quota_exceeded'
  | 'auth_error'
  | 'model_not_found'
  | 'timeout'
  | 'network_error'
  | 'invalid_output'
  | 'unknown';

export class GeminiServiceError extends Error {
  public readonly kind: GeminiErrorKind;
  public readonly userMessage: string;

  constructor(kind: GeminiErrorKind, message: string, userMessage: string) {
    super(message);
    this.name = 'GeminiServiceError';
    this.kind = kind;
    this.userMessage = userMessage;
  }
}

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';
let overrideClient: GoogleGenAI | null = null;
let cooldownUntilMs = 0;
let cooldownKind: GeminiErrorKind | null = null;

const COOLDOWN_MS_BY_KIND: Partial<Record<GeminiErrorKind, number>> = {
  quota_exceeded: 60_000,
  auth_error: 5 * 60_000,
  model_not_found: 5 * 60_000,
};

const COOLDOWN_USER_MESSAGES: Partial<Record<GeminiErrorKind, string>> = {
  quota_exceeded:
    'Gemini quota or rate limit was recently reached. Running in archival mode temporarily while your progress stays intact.',
  auth_error:
    'Gemini authentication failed recently. Continuing in deterministic archival mode while your progress stays intact.',
  model_not_found:
    'The configured Gemini model was recently unavailable. Continuing in deterministic archival mode.',
};

export function setGeminiClientForTest(client: GoogleGenAI | null): void {
  overrideClient = client;
}

export function resetGeminiCooldownForTest(): void {
  cooldownUntilMs = 0;
  cooldownKind = null;
}

function assertNotInCooldown(): void {
  if (cooldownKind && Date.now() < cooldownUntilMs) {
    throw new GeminiServiceError(
      cooldownKind,
      `Gemini client in cooldown (${cooldownKind}).`,
      COOLDOWN_USER_MESSAGES[cooldownKind] ??
        'Gemini is temporarily paused. Continuing in deterministic archival mode.',
    );
  }
  if (cooldownKind && Date.now() >= cooldownUntilMs) {
    cooldownUntilMs = 0;
    cooldownKind = null;
  }
}

function activateCooldown(kind: GeminiErrorKind): void {
  const durationMs = COOLDOWN_MS_BY_KIND[kind];
  if (!durationMs) return;
  cooldownKind = kind;
  cooldownUntilMs = Date.now() + durationMs;
}

function clearCooldown(): void {
  cooldownUntilMs = 0;
  cooldownKind = null;
}

/**
 * Logs strictly non-sensitive fallback metadata (agent, action, error category only).
 * Never logs API keys, prompts, player inputs, emails, or raw error messages.
 */
export function logGeminiFallback(
  agent: 'narrator' | 'witness' | 'judge' | 'case_designer',
  action: string,
  errorOrKind: unknown,
): void {
  const kind =
    typeof errorOrKind === 'string'
      ? errorOrKind
      : errorOrKind instanceof GeminiServiceError
        ? errorOrKind.kind
        : 'unknown';
  console.warn(`[gemini fallback] agent=${agent} action=${action} kind=${kind}`);
}

function getClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    throw new GeminiServiceError(
      'missing_key',
      'GEMINI_API_KEY is not configured on the server.',
      'Gemini API key is not configured on the server. Running in deterministic archival mode while keeping the full case playable.',
    );
  }
  if (overrideClient) {
    return overrideClient;
  }
  if (!cachedClient || cachedKey !== config.geminiApiKey) {
    cachedClient = new GoogleGenAI({
      apiKey: config.geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedKey = config.geminiApiKey;
  }
  return cachedClient;
}

export function redactPotentialSecrets(message: string): string {
  let redacted = message;
  const configuredKey = config.geminiApiKey;
  if (configuredKey && configuredKey.length >= 6) {
    redacted = redacted.split(configuredKey).join('[redacted-key]');
    const encodedKey = encodeURIComponent(configuredKey);
    if (encodedKey !== configuredKey) {
      redacted = redacted.split(encodedKey).join('[redacted-key]');
    }
  }
  return redacted
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted-token]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[redacted]');
}

function classifyError(error: unknown): GeminiServiceError {
  if (error instanceof GeminiServiceError) return error;

  const rawMsg = redactPotentialSecrets(error instanceof Error ? error.message : String(error ?? ''));
  const lower = rawMsg.toLowerCase();

  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit')) {
    return new GeminiServiceError(
      'quota_exceeded',
      rawMsg,
      'Gemini free-tier quota or rate limit was reached. Your investigation progress is preserved—archival mode responded so you can continue smoothly.',
    );
  }
  if (lower.includes('401') || lower.includes('403') || lower.includes('api_key_invalid') || lower.includes('permission_denied')) {
    return new GeminiServiceError(
      'auth_error',
      rawMsg,
      'The configured Gemini API key could not be authorized. Continuing in deterministic archival mode without interrupting your case.',
    );
  }
  if (lower.includes('404') || lower.includes('not_found')) {
    return new GeminiServiceError(
      'model_not_found',
      rawMsg,
      `The configured model (${config.geminiModel}) was unavailable. Continuing in deterministic archival mode.`,
    );
  }
  if (lower.includes('timeout') || lower.includes('aborted')) {
    return new GeminiServiceError(
      'timeout',
      rawMsg,
      'The AI service timed out while replying. Continuing with archival records so your progress stays intact.',
    );
  }
  if (lower.includes('fetch failed') || lower.includes('enotfound') || lower.includes('econnreset')) {
    return new GeminiServiceError(
      'network_error',
      rawMsg,
      'Network connection to Gemini failed temporarily. Continuing in archival mode so you can keep investigating.',
    );
  }

  return new GeminiServiceError(
    'unknown',
    rawMsg,
    'The AI service encountered an unexpected interruption. Your progress is preserved in archival mode.',
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runTextInteraction(options: {
  input: string;
  systemInstruction: string;
  timeoutMs?: number;
  retries?: number;
}): Promise<string> {
  const client = getClient();
  assertNotInCooldown();
  const maxRetries = options.retries ?? 1;
  const timeoutMs = options.timeoutMs ?? 12000;

  let lastError: GeminiServiceError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let interaction;
      try {
        interaction = await client.interactions.create(
          {
            model: config.geminiModel,
            input: options.input,
            system_instruction: options.systemInstruction,
            generation_config: {
              thinking_level: 'minimal',
            },
            store: false,
          },
          { signal: controller.signal },
        );
      } finally {
        clearTimeout(timer);
      }

      const text = (interaction.output_text ?? '').trim();
      if (!text) {
        throw new GeminiServiceError(
          'invalid_output',
          'Empty output_text received from Gemini.',
          'The AI service returned an empty reply. Using archival records instead.',
        );
      }
      clearCooldown();
      return text;
    } catch (err) {
      const classified = classifyError(err);
      lastError = classified;
      activateCooldown(classified.kind);
      if (
        classified.kind === 'missing_key' ||
        classified.kind === 'quota_exceeded' ||
        classified.kind === 'auth_error' ||
        classified.kind === 'model_not_found'
      ) {
        throw classified;
      }
      if (attempt < maxRetries) {
        await sleep(350 * (attempt + 1));
      }
    }
  }

  throw lastError ?? new GeminiServiceError('unknown', 'Unknown Gemini error', 'AI response unavailable.');
}

export async function runJsonInteraction<T>(options: {
  input: string;
  systemInstruction: string;
  schema: Record<string, unknown>;
  timeoutMs?: number;
  retries?: number;
}): Promise<T> {
  const client = getClient();
  assertNotInCooldown();
  const maxRetries = options.retries ?? 1;
  const timeoutMs = options.timeoutMs ?? 12000;

  let lastError: GeminiServiceError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let interaction;
      try {
        interaction = await client.interactions.create(
          {
            model: config.geminiModel,
            input: options.input,
            system_instruction: options.systemInstruction,
            generation_config: {
              thinking_level: 'minimal',
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: options.schema,
            },
            store: false,
          },
          { signal: controller.signal },
        );
      } finally {
        clearTimeout(timer);
      }

      const rawText = (interaction.output_text ?? '').trim();
      if (!rawText) {
        throw new GeminiServiceError(
          'invalid_output',
          'Empty JSON response from Gemini.',
          'Invalid AI output structure received. Falling back to verified archival data.',
        );
      }

      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const parsed = JSON.parse(cleaned) as T;
      clearCooldown();
      return parsed;
    } catch (err) {
      const classified =
        err instanceof SyntaxError
          ? new GeminiServiceError(
              'invalid_output',
              `Malformed JSON from Gemini: ${err.message}`,
              'Malformed AI response detected. Using verified archival data.',
            )
          : classifyError(err);
      lastError = classified;
      activateCooldown(classified.kind);

      if (
        classified.kind === 'missing_key' ||
        classified.kind === 'quota_exceeded' ||
        classified.kind === 'auth_error' ||
        classified.kind === 'model_not_found'
      ) {
        throw classified;
      }
      if (attempt < maxRetries) {
        await sleep(350 * (attempt + 1));
      }
    }
  }

  throw lastError ?? new GeminiServiceError('unknown', 'Unknown JSON Gemini error', 'AI response unavailable.');
}
