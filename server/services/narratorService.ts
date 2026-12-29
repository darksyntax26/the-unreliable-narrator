import { isGeminiConfigured } from '../config.js';
import { getEvidenceLabelMap } from '../game/caseLoader.js';
import { stripAccidentalMetaLeak } from '../game/sanitizers.js';
import type {
  AiMode,
  CaseDefinition,
  InternalStatement,
  SecretLieEntry,
  StatementId,
} from '../types.js';
import {
  GeminiServiceError,
  logGeminiFallback,
  runJsonInteraction,
  runTextInteraction,
} from './geminiClient.js';

interface NarratorGeneratedPayload {
  statements: Array<{
    id: string;
    text: string;
  }>;
}

const NARRATOR_SCHEMA = {
  type: 'object',
  properties: {
    statements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Statement ID such as S1 through S6' },
          text: { type: 'string', description: 'Single crisp literary sentence matching the assigned claim.' },
        },
        required: ['id', 'text'],
      },
    },
  },
  required: ['statements'],
};

function buildDeterministicStatements(caseDef: CaseDefinition): {
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
} {
  const evidenceLabels = getEvidenceLabelMap(caseDef);

  const statements: InternalStatement[] = caseDef.statementTemplates
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((tpl) => ({
      id: tpl.id,
      order: tpl.order,
      slotKey: tpl.slotKey,
      text: tpl.defaultText,
      isLie: tpl.isLie,
      truthFact: tpl.truthFact,
      explanation: tpl.explanation,
      supportingEvidenceIds: tpl.supportingEvidenceIds,
      relevantWitnessIds: tpl.relevantWitnessIds,
    }));

  const lieLedger: SecretLieEntry[] = caseDef.statementTemplates
    .filter((tpl) => tpl.isLie)
    .sort((a, b) => (a.lieOrder ?? 99) - (b.lieOrder ?? 99))
    .map((tpl, index) => ({
      lieOrder: (tpl.lieOrder ?? (index + 1)) as 1 | 2 | 3,
      statementId: tpl.id,
      falseStatement: tpl.defaultText,
      correctFact: tpl.truthFact,
      explanation: tpl.explanation,
      supportingEvidenceIds: tpl.supportingEvidenceIds,
      supportingEvidenceLabels: tpl.supportingEvidenceIds.map((id) => evidenceLabels[id] ?? id),
      relevantWitnessIds: tpl.relevantWitnessIds,
      relevantWitnessSummary: tpl.relevantWitnessSummary,
      anchorKeywords: tpl.contradictionKeywords,
    }));

  return { statements, lieLedger };
}

function validateGeneratedSentence(
  candidate: string,
  requiredAnchors: string[],
  forbiddenTerms: string[] = [],
): boolean {
  const trimmed = candidate.trim();
  if (trimmed.length < 35 || trimmed.length > 260) return false;
  if (trimmed.includes('\n')) return false;
  const lower = trimmed.toLowerCase();
  for (const anchor of requiredAnchors) {
    if (!lower.includes(anchor.toLowerCase())) return false;
  }
  for (const forbidden of forbiddenTerms) {
    if (lower.includes(forbidden.toLowerCase())) return false;
  }
  return true;
}

/**
 * AGENT 1 — NARRATOR
 * Responsible strictly for atmospheric briefing delivery, subtle directional hints,
 * and final confession prose. Never exposes the secret lie_ledger directly.
 */
export async function generateNarratorBriefing(caseDef: CaseDefinition): Promise<{
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
  aiMode: AiMode;
  notice?: string;
}> {
  const fallback = buildDeterministicStatements(caseDef);

  if (!isGeminiConfigured()) {
    return {
      ...fallback,
      aiMode: 'fallback',
      notice:
        `Live Gemini API key is not configured on the server. Case ${caseDef.caseNumber} is running with curated archival narration and full investigative gameplay.`,
    };
  }

  try {
    const promptLines = caseDef.statementTemplates.map((tpl) => {
      return `${tpl.id}: Rewrite in refined noir detective prose as EXACTLY ONE sentence. Preserve this exact factual claim without changing any names, times, or objects: "${tpl.defaultText}"`;
    });

    const result = await runJsonInteraction<NarratorGeneratedPayload>({
      systemInstruction:
        'You are the calm, refined archival narrator for a noir detective mystery ("The Unreliable Narrator"). Polish each sentence into evocative, literary single-sentence prose while strictly preserving every name, exact clock time, weapon/cause, key/card ID, and alibi claim given to you. Never hint which claims are false. Never add extra claims or disclaimers. Return strictly valid JSON.',
      input: `Polish these six briefing sentences for Case ${caseDef.caseNumber} (${caseDef.caseTitle}):\n\n${promptLines.join('\n')}`,
      schema: NARRATOR_SCHEMA,
      timeoutMs: 9000,
      retries: 1,
    });

    if (!result?.statements || !Array.isArray(result.statements) || result.statements.length !== 6) {
      throw new GeminiServiceError('invalid_output', 'Narrator did not return exactly 6 statements.', 'Using archival narration.');
    }

    const generatedMap = new Map<StatementId, string>();
    for (const item of result.statements) {
      if (item?.id && typeof item.text === 'string') {
        generatedMap.set(item.id.trim() as StatementId, stripAccidentalMetaLeak(item.text));
      }
    }

    const evidenceLabels = getEvidenceLabelMap(caseDef);
    const statements: InternalStatement[] = [];
    const lieLedger: SecretLieEntry[] = [];

    for (const tpl of caseDef.statementTemplates.slice().sort((a, b) => a.order - b.order)) {
      const candidate = generatedMap.get(tpl.id) ?? '';
      const valid = validateGeneratedSentence(candidate, tpl.requiredAnchors, tpl.forbiddenTerms);
      // Authoritative safeguard: lock back to canonical text if any polished sentence drifts.
      const finalText = valid ? candidate : tpl.defaultText;

      statements.push({
        id: tpl.id,
        order: tpl.order,
        slotKey: tpl.slotKey,
        text: finalText,
        isLie: tpl.isLie,
        truthFact: tpl.truthFact,
        explanation: tpl.explanation,
        supportingEvidenceIds: tpl.supportingEvidenceIds,
        relevantWitnessIds: tpl.relevantWitnessIds,
      });
    }

    const sortedLies = caseDef.statementTemplates
      .filter((t) => t.isLie)
      .sort((a, b) => (a.lieOrder ?? 99) - (b.lieOrder ?? 99));

    for (let i = 0; i < sortedLies.length; i += 1) {
      const tpl = sortedLies[i];
      const stmt = statements.find((s) => s.id === tpl.id)!;
      lieLedger.push({
        lieOrder: (tpl.lieOrder ?? (i + 1)) as 1 | 2 | 3,
        statementId: tpl.id,
        falseStatement: stmt.text,
        correctFact: tpl.truthFact,
        explanation: tpl.explanation,
        supportingEvidenceIds: tpl.supportingEvidenceIds,
        supportingEvidenceLabels: tpl.supportingEvidenceIds.map((id) => evidenceLabels[id] ?? id),
        relevantWitnessIds: tpl.relevantWitnessIds,
        relevantWitnessSummary: tpl.relevantWitnessSummary,
        anchorKeywords: tpl.contradictionKeywords,
      });
    }

    if (
      statements.length !== 6 ||
      lieLedger.length !== 3 ||
      (caseDef.caseNumber === '0427' && !lieLedger[0].falseStatement.includes('9:42'))
    ) {
      logGeminiFallback('narrator', 'create_briefing', 'validation_rejected');
      return { ...fallback, aiMode: 'fallback' };
    }

    return {
      statements,
      lieLedger,
      aiMode: 'gemini',
    };
  } catch (err) {
    logGeminiFallback('narrator', 'create_briefing', err);
    const notice =
      err instanceof GeminiServiceError
        ? err.userMessage
        : 'Live narration fell back to the archival dossier so your investigation can begin immediately.';
    return {
      ...fallback,
      aiMode: 'fallback',
      notice,
    };
  }
}

export async function generateStatementHint(params: {
  caseDef: CaseDefinition;
  lieLedger: SecretLieEntry[];
  alreadyHintedIds: StatementId[];
  preferredStatementId?: StatementId;
}): Promise<{ statementId: StatementId; hint: string; aiMode: AiMode }> {
  const { caseDef, lieLedger, alreadyHintedIds, preferredStatementId } = params;
  const unhintedLies = lieLedger.filter((entry) => !alreadyHintedIds.includes(entry.statementId));

  const target =
    (preferredStatementId
      ? unhintedLies.find((entry) => entry.statementId === preferredStatementId)
      : undefined) ?? unhintedLies[0];

  if (!target) {
    throw new Error('ALL_HINTS_USED');
  }

  const fallbackHint =
    caseDef.hintTemplates?.[target.statementId] ??
    `Cross-check ${target.statementId} carefully against ${target.supportingEvidenceLabels.join(' or ')}.`;

  if (!isGeminiConfigured()) {
    return {
      statementId: target.statementId,
      hint: fallbackHint,
      aiMode: 'fallback',
    };
  }

  try {
    const raw = await runTextInteraction({
      systemInstruction:
        'You are the enigmatic archival narrator offering a subtle, single-sentence investigative nudge for a Hint Token. Point the detective toward which exhibit or detail to inspect closer without stating the exact true fact, naming the culprit, or explicitly declaring the statement false. Strictly 1 concise sentence.',
      input: `Case ${caseDef.caseNumber} (${caseDef.caseTitle}). Statement to nudge: "${target.falseStatement}". Relevant exhibit label(s): ${target.supportingEvidenceLabels.join(', ')}. Write a subtle nudge without spoiling the actual answer.`,
      timeoutMs: 8000,
      retries: 1,
    });

    const cleaned = stripAccidentalMetaLeak(raw)
      .replace(/^["“]|["”]$/g, '')
      .trim();

    if (
      cleaned.length < 20 ||
      cleaned.length > 260 ||
      /\bis\s+a\s+lie\b/i.test(cleaned) ||
      /\bthis\s+is\s+false\b/i.test(cleaned)
    ) {
      logGeminiFallback('narrator', 'generate_hint', 'validation_rejected');
      return { statementId: target.statementId, hint: fallbackHint, aiMode: 'fallback' };
    }

    return {
      statementId: target.statementId,
      hint: cleaned,
      aiMode: 'gemini',
    };
  } catch (err) {
    logGeminiFallback('narrator', 'generate_hint', err);
    return {
      statementId: target.statementId,
      hint: fallbackHint,
      aiMode: 'fallback',
    };
  }
}

export async function generateNarratorConfession(
  caseDef: CaseDefinition,
  lieLedger: SecretLieEntry[],
  liesIdentified: number,
  totalScore: number,
): Promise<{ confession: string; aiMode: AiMode }> {
  if (!isGeminiConfigured()) {
    return { confession: caseDef.defaultConfession, aiMode: 'fallback' };
  }

  try {
    const culpritName = caseDef.culprit?.name ?? caseDef.witnesses.find((w) => w.isCulprit)?.name ?? 'the culprit';
    const lieSummary = lieLedger
      .map((l) => `${l.lieOrder}. Claimed: "${l.falseStatement}" | Truth: ${l.correctFact}`)
      .join('\n');

    const text = await runTextInteraction({
      systemInstruction:
        `You are the refined, quietly unrepentant archival narrator from Case ${caseDef.caseNumber} (${caseDef.caseTitle}), now exposed at the end of a detective mystery. Write a single atmospheric literary paragraph of 4 to 6 sentences delivering your confession. Address the detective directly in second person ("you"). Reference all three deliberate lies, acknowledge ${culpritName} as the responsible party, and stay consistent with the case resolution. Never break character or use bullet points.`,
      input: `The detective identified ${liesIdentified} of 3 lies and scored ${totalScore}/60.\n\nThe three deliberate lies you planted:\n${lieSummary}\n\nCase resolution: ${caseDef.caseResolutionSummary}\n\nDeliver the final confession.`,
      timeoutMs: 9000,
      retries: 1,
    });

    const cleaned = stripAccidentalMetaLeak(text);
    if (cleaned.length < 120) {
      logGeminiFallback('narrator', 'generate_confession', 'validation_rejected');
      return { confession: caseDef.defaultConfession, aiMode: 'fallback' };
    }
    return { confession: cleaned, aiMode: 'gemini' };
  } catch (err) {
    logGeminiFallback('narrator', 'generate_confession', err);
    return { confession: caseDef.defaultConfession, aiMode: 'fallback' };
  }
}
