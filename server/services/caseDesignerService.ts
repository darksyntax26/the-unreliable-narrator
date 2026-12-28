import { isGeminiConfigured } from '../config.js';
import { validateCaseDefinition, type CaseValidationResult } from '../game/caseValidator.js';
import type { CaseDefinition, DifficultyLevel } from '../types.js';
import { runJsonInteraction } from './geminiClient.js';

const CASE_DESIGNER_SCHEMA = {
  type: 'object',
  properties: {
    caseId: { type: 'string' },
    caseNumber: { type: 'string' },
    caseTitle: { type: 'string' },
    subtitle: { type: 'string' },
    location: { type: 'string' },
    date: { type: 'string' },
    victim: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'number' },
        occupation: { type: 'string' },
        timeOfDeathLabel: { type: 'string' },
        causeSummary: { type: 'string' },
      },
      required: ['name', 'age', 'occupation', 'timeOfDeathLabel', 'causeSummary'],
    },
    briefDescription: { type: 'string' },
    objectives: { type: 'array', items: { type: 'string' } },
    introNote: { type: 'string' },
    establishedTruth: { type: 'array', items: { type: 'string' } },
    statementTemplates: { type: 'array', items: { type: 'object' } },
    evidence: { type: 'array', items: { type: 'object' } },
    witnesses: { type: 'array', items: { type: 'object' } },
    timelineEvents: { type: 'array', items: { type: 'object' } },
    hintTemplates: { type: 'object' },
    scannerLinks: { type: 'array', items: { type: 'object' } },
    defaultConfession: { type: 'string' },
    caseResolutionSummary: { type: 'string' },
  },
  required: [
    'caseId',
    'caseNumber',
    'caseTitle',
    'location',
    'date',
    'victim',
    'briefDescription',
    'objectives',
    'establishedTruth',
    'statementTemplates',
    'evidence',
    'witnesses',
    'defaultConfession',
    'caseResolutionSummary',
  ],
};

/**
 * AGENT 4 — CASE DESIGNER (OFFLINE TOOLING ONLY)
 *
 * Never exposed as a live HTTP route and never auto-published into gameplay.
 * Every generated blueprint must pass validateCaseDefinition() and manual editorial
 * review before being added to the campaign registry.
 */
export async function designCaseBlueprint(params: {
  theme: string;
  difficulty: DifficultyLevel;
  caseNumber: string;
  levelNumber: number;
}): Promise<{ draft: CaseDefinition; validation: CaseValidationResult }> {
  if (!isGeminiConfigured()) {
    throw new Error(
      'GEMINI_API_KEY must be configured on the server to invoke the offline Case Designer agent.',
    );
  }

  const draft = await runJsonInteraction<CaseDefinition>({
    systemInstruction:
      'You are the Chief Mystery Architect (Agent 4 — Case Designer) for "The Unreliable Narrator". Produce a completely self-consistent, fair detective mystery JSON conforming strictly to these invariants: exactly 6 statements (S1–S6) with exactly 3 deliberate lies (lieOrder 1, 2, 3) and 3 accurate truths; at least 5 physical/document exhibits; at least 3 distinct witnesses with exactly 1 culprit (`isCulprit: true`); chronological `timelineEvents`; subtle non-spoiler `hintTemplates` for all 3 lies; `scannerLinks` covering all 3 lies; `defaultConfession` and `caseResolutionSummary` naming the culprit; every `requiredAnchors` token present in its statement `defaultText`; zero `forbiddenTerms` inside `defaultText`. Return strictly valid JSON.',
    input: `Design a ${params.difficulty}-difficulty mystery blueprint.\nCase Number: ${params.caseNumber}\nLevel Number: ${params.levelNumber}\nTheme / Setting: ${params.theme}`,
    schema: CASE_DESIGNER_SCHEMA,
    timeoutMs: 25000,
    retries: 1,
  });

  const normalized: CaseDefinition = {
    ...draft,
    caseId: draft.caseId || `case_${params.caseNumber}`,
    caseNumber: draft.caseNumber || params.caseNumber,
    levelNumber: params.levelNumber,
    difficulty: params.difficulty,
  };

  const validation = validateCaseDefinition(normalized);
  return { draft: normalized, validation };
}
