import { config } from '../config.js';
import type { CaseDefinition, EvidenceId, InternalStatement, PublicStatement, StatementId, WitnessId } from '../types.js';

export const VALID_STATEMENT_IDS: ReadonlySet<string> = new Set<StatementId>(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
export const VALID_WITNESS_IDS: ReadonlySet<string> = new Set<WitnessId>(['priya', 'mohan', 'rao']);
export const VALID_EVIDENCE_IDS: ReadonlySet<string> = new Set<EvidenceId>([
  'ev_clock',
  'ev_opener',
  'ev_call_record',
  'ev_kitchen_log',
  'ev_statements',
]);

export function sanitizeUserText(input: unknown, maxLength: number): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function isValidStatementId(value: unknown): value is StatementId {
  return typeof value === 'string' && VALID_STATEMENT_IDS.has(value);
}

export function isValidCaseIdFormat(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_]{3,32}$/.test(value);
}

export function isValidWitnessId(value: unknown): value is WitnessId {
  return typeof value === 'string' && VALID_WITNESS_IDS.has(value);
}

export function isValidEvidenceId(value: unknown): value is EvidenceId {
  return typeof value === 'string' && VALID_EVIDENCE_IDS.has(value);
}

export function isValidWitnessIdForCase(caseDef: CaseDefinition, value: unknown): value is WitnessId {
  return typeof value === 'string' && caseDef.witnesses.some((w) => w.id === value);
}

export function isValidEvidenceIdForCase(caseDef: CaseDefinition, value: unknown): value is EvidenceId {
  return typeof value === 'string' && caseDef.evidence.some((e) => e.id === value);
}

/**
 * Strips all secret fields so lie_ledger metadata can never cross the API boundary
 * during normal gameplay endpoints.
 */
export function toPublicStatement(statement: InternalStatement): PublicStatement {
  return {
    id: statement.id,
    order: statement.order,
    text: statement.text,
  };
}

/**
 * Guard against accidental prompt-injection leakage of internal ledger terms in AI outputs.
 */
export function stripAccidentalMetaLeak(text: string): string {
  const forbiddenPhrases = [
    /lie_ledger/gi,
    /secret\s+ledger/gi,
    /statement\s*#?\s*S[1-6]\s+is\s+(a\s+)?lie/gi,
    /deliberate\s+lie\s*#?\s*[1-3]/gi,
  ];
  let cleaned = text.trim();
  for (const pattern of forbiddenPhrases) {
    if (pattern.test(cleaned)) {
      cleaned = cleaned.replace(pattern, '[redacted]');
    }
  }
  return cleaned;
}

export function sanitizeQuestion(raw: unknown): string {
  return sanitizeUserText(raw, config.maxQuestionLength);
}
