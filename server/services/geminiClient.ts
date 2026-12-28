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

function getClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    throw new GeminiServiceError(
      'missing_key',
      'GEMINI_API_KEY is not configured on the server.',
      'Gemini API key is not configured on the server. Running in deterministic archival mode while keeping the full case playable.',
    );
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

function redactPotentialSecrets(message: string): string {
  return message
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
      return text;
    } catch (err) {
      const classified = classifyError(err);
      lastError = classified;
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
