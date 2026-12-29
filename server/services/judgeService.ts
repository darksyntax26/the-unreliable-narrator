import { isGeminiConfigured } from '../config.js';
import { buildAuthoritativeScore } from '../game/scoring.js';
import { stripAccidentalMetaLeak } from '../game/sanitizers.js';
import type {
  CaseDefinition,
  GameSession,
  PlayerAccusationInput,
  ScoreBreakdown,
  StatementId,
} from '../types.js';
import {
  GeminiServiceError,
  logGeminiFallback,
  runJsonInteraction,
} from './geminiClient.js';

interface JudgeNotesResponse {
  evaluations: Array<{
    statementId: string;
    feedback: string;
  }>;
}

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    evaluations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          statementId: { type: 'string' },
          feedback: { type: 'string', description: 'Concise 1-sentence authoritative detective evaluation explaining why the verdict earned its points.' },
        },
        required: ['statementId', 'feedback'],
      },
    },
  },
  required: ['evaluations'],
};

/**
 * AGENT 3 — JUDGE
 * Generates judicial feedback prose and explanation narratives ONLY.
 * Deterministic backend logic (scoring.ts + profileStore.ts) exclusively controls
 * numeric points, pass/fail, unlocks, and rewards.
 */
export async function evaluateAccusation(params: {
  session: GameSession;
  caseDef: CaseDefinition;
  input: PlayerAccusationInput;
}): Promise<{ score: ScoreBreakdown; notice?: string }> {
  const { session, caseDef, input } = params;

  // Authoritative numeric score & pass/fail calculated strictly first on the backend.
  const baseScore = buildAuthoritativeScore(session, caseDef, input, undefined, 'fallback');

  if (!isGeminiConfigured()) {
    return { score: baseScore };
  }

  try {
    const ledgerById = new Map(session.lieLedger.map((entry) => [entry.statementId, entry]));

    const reviewLines = baseScore.statementEvaluations.map((ev) => {
      const lieEntry = ledgerById.get(ev.statementId);
      return [
        `${ev.statementId}: Statement="${ev.statementText}"`,
        `  Authoritative truth: ${lieEntry ? `FALSE (${lieEntry.correctFact})` : 'TRUE'}`,
        `  Player marked: ${ev.playerVerdict.toUpperCase()} | Correct: ${ev.verdictCorrect ? 'YES' : 'NO'} | Points: ${ev.pointsAwarded} | Evidence bonus: ${ev.evidenceBonusPoints}`,
        ev.submittedEvidenceId
          ? `  Cited evidence: ${ev.submittedEvidenceLabel ?? ev.submittedEvidenceId} (${ev.evidenceBonusAwarded ? 'VALID' : 'DOES NOT SUPPORT CLAIM'})`
          : '',
        ev.submittedExplanation ? `  Player note: "${ev.submittedExplanation}"` : '',
      ]
        .filter(Boolean)
        .join('\n');
    });

    const result = await runJsonInteraction<JudgeNotesResponse>({
      systemInstruction:
        `You are the impartial Chief Judge reviewing a detective’s formal accusation filing for Case ${caseDef.caseNumber} (${caseDef.caseTitle}). For each statement S1–S6, write exactly one crisp, authoritative sentence explaining the verdict outcome and points earned. Do NOT invent new scores, change pass/fail status, or contradict whether the verdict or evidence bonus was awarded.`,
      input: `Evaluate these six locked rulings:\n\n${reviewLines.join('\n\n')}`,
      schema: JUDGE_SCHEMA,
      timeoutMs: 9000,
      retries: 1,
    });

    if (!result?.evaluations || !Array.isArray(result.evaluations)) {
      logGeminiFallback('judge', 'evaluate_accusation', 'validation_rejected');
      return { score: baseScore };
    }

    const judgeNotes: Partial<Record<StatementId, string>> = {};
    for (const item of result.evaluations) {
      if (item?.statementId && typeof item.feedback === 'string') {
        const cleaned = stripAccidentalMetaLeak(item.feedback);
        if (cleaned.length >= 16 && cleaned.length <= 260) {
          judgeNotes[item.statementId.trim() as StatementId] = cleaned;
        }
      }
    }

    if (Object.keys(judgeNotes).length === 0) {
      logGeminiFallback('judge', 'evaluate_accusation', 'validation_rejected');
      return { score: baseScore };
    }

    const enrichedScore = buildAuthoritativeScore(session, caseDef, input, judgeNotes, 'gemini');
    return { score: enrichedScore };
  } catch (err) {
    logGeminiFallback('judge', 'evaluate_accusation', err);
    const notice =
      err instanceof GeminiServiceError
        ? err.userMessage
        : 'Judge commentary used deterministic archival review; your backend score is fully accurate.';
    return { score: baseScore, notice };
  }
}
