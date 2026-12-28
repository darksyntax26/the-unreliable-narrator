import type {
  AiMode,
  CaseDefinition,
  EvidenceId,
  GameSession,
  PlayerAccusationInput,
  ScoreBreakdown,
  StatementId,
} from '../types.js';
import { getEvidenceLabelMap } from './caseLoader.js';

export const POINTS_CORRECT_LIE = 10;
export const POINTS_CORRECT_TRUE = 5;
export const POINTS_EVIDENCE_BONUS = 5;

export interface DeterministicEvaluationResult {
  score: ScoreBreakdown;
}

const SPECIFIC_FACT_ANCHORS: Partial<Record<StatementId, RegExp[]>> = {
  S2: [/(?:\b9:40\b|\b21:40\b|two\s+minutes|\bviii\b|\beighth\b)/i],
  S3: [/(?:\bbrass\b|letter\s+opener|\bopener\b)/i],
  S5: [
    /(?:\b9:28\b|\b10:04\b|\b21:28\b|\b22:04\b|\bmeera\b|\bpbx\b|\btrunk\b|\bexchange\b|extension\s*#?0?4)/i,
  ],
};

function hasSpecificWrittenContradiction(
  statementId: StatementId,
  explanation: string,
  contradictionKeywords: string[],
): boolean {
  const lower = explanation.trim().toLowerCase();
  if (lower.length < 10) return false;

  // Reject statements that merely repeat the narrator's lie without refuting it.
  if (statementId === 'S5' && /\bno\s+(?:confirmed|verified)\s+(?:alibi|call)\b/.test(lower)) {
    return false;
  }
  if (
    statementId === 'S2' &&
    /\b9:42\b/.test(lower) &&
    !/\b(?:9:40|21:40|viii|eighth|two\s+minutes)\b/.test(lower)
  ) {
    return false;
  }
  if (statementId === 'S3' && /\biron\b/.test(lower) && !/\b(?:brass|opener)\b/.test(lower)) {
    return false;
  }

  let keywordHits = 0;
  for (const kw of contradictionKeywords) {
    if (lower.includes(kw.toLowerCase())) {
      keywordHits += 1;
    }
  }
  if (keywordHits < 2) return false;

  const anchors = SPECIFIC_FACT_ANCHORS[statementId];
  if (anchors && anchors.length > 0) {
    if (anchors.some((rx) => rx.test(lower))) {
      return true;
    }
    if (
      statementId === 'S5' &&
      /\b(?:call|phone|landline)\b/.test(lower) &&
      /\b(?:confirmed|verified|unbroken|continuous|cleared)\b/.test(lower)
    ) {
      return true;
    }
    return false;
  }

  return true;
}

export function hasEvidenceSupport(
  explanation: string,
  submittedEvidenceId: EvidenceId | undefined | null,
  expectedEvidenceIds: EvidenceId[],
  contradictionKeywords: string[],
  statementId?: StatementId,
): boolean {
  // When an exhibit is explicitly cited, validate it strictly against the lie's expected exhibits.
  // Wrong exhibits never earn a bonus even if keywords appear in the written note.
  if (submittedEvidenceId) {
    return expectedEvidenceIds.includes(submittedEvidenceId);
  }

  if (statementId) {
    return hasSpecificWrittenContradiction(statementId, explanation, contradictionKeywords);
  }

  const lower = explanation.trim().toLowerCase();
  if (lower.length < 10) return false;

  let keywordHits = 0;
  for (const kw of contradictionKeywords) {
    if (lower.includes(kw.toLowerCase())) {
      keywordHits += 1;
    }
  }
  return keywordHits >= 2;
}

export function computeRankTitle(totalScore: number): string {
  if (totalScore >= 55) return 'Chief Archival Detective';
  if (totalScore >= 45) return 'Senior Case Investigator';
  if (totalScore >= 30) return 'Field Inspector';
  if (totalScore >= 15) return 'Junior Analyst';
  return 'Observer of Records';
}

export function buildAuthoritativeScore(
  session: GameSession,
  caseDef: CaseDefinition,
  input: PlayerAccusationInput,
  judgeNotesByStatement?: Partial<Record<StatementId, string>>,
  aiMode: AiMode = 'fallback',
): ScoreBreakdown {
  const selectedLieSet = new Set<StatementId>(input.selectedLieIds);
  const evidenceLabels = getEvidenceLabelMap(caseDef);

  const ledgerByStatement = new Map(session.lieLedger.map((entry) => [entry.statementId, entry]));
  const templateById = new Map(caseDef.statementTemplates.map((t) => [t.id, t]));

  let pointsFromLies = 0;
  let pointsFromTruths = 0;
  let pointsFromEvidence = 0;
  let liesIdentified = 0;
  let truthsIdentified = 0;
  let evidenceBonusesEarned = 0;
  const creditedLieBonusIds = new Set<StatementId>();

  // Score every statement strictly ONCE on the server.
  const statementEvaluations = session.statements
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((stmt) => {
      const playerVerdict: 'lie' | 'true' = selectedLieSet.has(stmt.id) ? 'lie' : 'true';
      const lieEntry = ledgerByStatement.get(stmt.id);
      const template = templateById.get(stmt.id);
      const rationale = playerVerdict === 'lie' ? input.rationaleByStatement?.[stmt.id] : undefined;
      const submittedEvidenceId = (rationale?.evidenceId || null) as EvidenceId | null;
      const submittedEvidenceLabel = submittedEvidenceId
        ? (evidenceLabels[submittedEvidenceId] ?? submittedEvidenceId)
        : null;
      const submittedExplanation = (rationale?.explanation || '').trim();

      let verdictCorrect = false;
      let pointsAwarded = 0;
      let evidenceBonusAwarded = false;
      let evidenceBonusPoints = 0;
      let defaultFeedback = '';

      if (lieEntry) {
        if (playerVerdict === 'lie') {
          verdictCorrect = true;
          liesIdentified += 1;
          pointsAwarded = POINTS_CORRECT_LIE;
          pointsFromLies += POINTS_CORRECT_LIE;

          const supported =
            !creditedLieBonusIds.has(stmt.id) &&
            hasEvidenceSupport(
              submittedExplanation,
              submittedEvidenceId,
              lieEntry.supportingEvidenceIds,
              template?.contradictionKeywords || lieEntry.anchorKeywords,
              stmt.id,
            );

          if (supported) {
            creditedLieBonusIds.add(stmt.id);
            evidenceBonusAwarded = true;
            evidenceBonusPoints = POINTS_EVIDENCE_BONUS;
            evidenceBonusesEarned += 1;
            pointsFromEvidence += POINTS_EVIDENCE_BONUS;
            defaultFeedback = `Correctly exposed as a deliberate lie (+10) and corroborated with contradicting proof (+5): ${lieEntry.supportingEvidenceLabels.join(', ')}.`;
          } else if (submittedEvidenceId) {
            defaultFeedback = `Correctly exposed as a deliberate lie (+10). However, ${submittedEvidenceLabel} does not disprove this claim (+0 proof bonus). Expected: ${lieEntry.supportingEvidenceLabels.join(' or ')}.`;
          } else {
            defaultFeedback = `Correctly exposed as a deliberate lie (+10). Attach ${lieEntry.supportingEvidenceLabels.join(' or ')} or explain the contradiction to claim the +5 proof bonus.`;
          }
        } else {
          defaultFeedback = `Missed lie (0 points). You accepted this statement as true, yet it contradicts the verified record.`;
        }
      } else {
        if (playerVerdict === 'true') {
          verdictCorrect = true;
          truthsIdentified += 1;
          pointsAwarded = POINTS_CORRECT_TRUE;
          pointsFromTruths += POINTS_CORRECT_TRUE;
          defaultFeedback = `Correctly recognized as an accurate fact (+5).`;
        } else {
          const supportingLabel = (template?.supportingEvidenceIds || [])
            .map((id) => evidenceLabels[id])
            .filter(Boolean)
            .join(', ');
          defaultFeedback = `False accusation (0 points). This statement matches verified case records${supportingLabel ? ` (${supportingLabel})` : ''}.`;
        }
      }

      const customNote = judgeNotesByStatement?.[stmt.id]?.trim();

      return {
        statementId: stmt.id,
        statementText: stmt.text,
        playerVerdict,
        verdictCorrect,
        pointsAwarded,
        evidenceBonusAwarded,
        evidenceBonusPoints,
        judgeFeedback: customNote || defaultFeedback,
        submittedEvidenceId,
        submittedEvidenceLabel,
        submittedExplanation: submittedExplanation || undefined,
      };
    });

  const maxPossibleScore = 3 * POINTS_CORRECT_LIE + 3 * POINTS_CORRECT_TRUE + 3 * POINTS_EVIDENCE_BONUS;
  const totalScore = Math.min(maxPossibleScore, pointsFromLies + pointsFromTruths + pointsFromEvidence);

  let summaryFeedback = '';
  if (liesIdentified === 3 && evidenceBonusesEarned === 3) {
    summaryFeedback =
      'Complete dismantling of the narrator’s briefing. Every fabrication was exposed and anchored directly to verified physical proof.';
  } else if (liesIdentified === 3) {
    summaryFeedback =
      'All three deliberate lies were successfully uncovered. Sharpen your evidentiary citations to secure a flawless archival record.';
  } else if (liesIdentified === 2) {
    summaryFeedback =
      'Strong investigative instincts—two of the three lies fell under scrutiny, though one distortion slipped past your final filing.';
  } else if (liesIdentified === 1) {
    summaryFeedback =
      'Partial breakthrough. One contradiction was caught, leaving the narrator’s broader misdirection intact.';
  } else {
    summaryFeedback =
      'The narrator’s account survived your filing. Revisit Exhibits A through E and cross-check every timestamp and weapon claim.';
  }

  return {
    totalScore,
    maxPossibleScore,
    liesIdentified,
    totalLies: 3,
    truthsIdentified,
    totalTruths: 3,
    evidenceBonusesEarned,
    pointsFromLies,
    pointsFromTruths,
    pointsFromEvidence,
    rankTitle: computeRankTitle(totalScore),
    summaryFeedback,
    evaluatedAt: new Date().toISOString(),
    aiMode,
    statementEvaluations,
  };
}
