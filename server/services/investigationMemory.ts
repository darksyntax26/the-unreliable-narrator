import { sanitizeUserText } from '../game/sanitizers.js';
import type {
  CaseDefinition,
  EvidenceId,
  EvidenceItem,
  GameSession,
  InterrogationMessage,
  InvestigationStage,
  InvestigationStateSnapshot,
  SecretLieEntry,
  StatementId,
  WitnessId,
} from '../types.js';

export const MEMORY_LIMITS = {
  maxInspectedExhibits: 6,
  maxRevealedClues: 8,
  maxDeductions: 4,
  maxSolvedPuzzles: 4,
  maxWitnessHistoryTurns: 10,
  maxTurnChars: 280,
  maxCrossWitnessNotes: 4,
  maxCrossWitnessSnippetChars: 140,
  maxPriorHints: 3,
  maxPromptMemoryChars: 2400,
} as const;

export interface RevealedClueDigest {
  id: string;
  title: string;
  summary: string;
  revealDetail: string;
  linkedEvidenceId?: EvidenceId;
  linkedStatementIds: StatementId[];
}

export interface CrossWitnessNote {
  witnessId: WitnessId;
  witnessName: string;
  evidenceCodesRaised: string[];
  latestStatementSnippet: string;
}

export interface WitnessMemoryContext {
  witnessId: WitnessId;
  priorTurnCount: number;
  wasPreviouslyPressured: boolean;
  alreadyConfrontedEvidenceIds: EvidenceId[];
  confrontedEvidenceAlreadyRaised: boolean;
  confrontedEvidenceIsRelevant: boolean;
  repeatQuestionDetected: boolean;
  boundedHistory: InterrogationMessage[];
  crossWitnessNotes: CrossWitnessNote[];
  discoveredClues: string[];
}

export interface InvestigationMemory {
  caseId: string;
  sessionId: string;
  stage: InvestigationStage;
  progressRatio: number;
  inspectedEvidenceIds: EvidenceId[];
  inspectedEvidenceLabels: string[];
  revealedClues: RevealedClueDigest[];
  solvedPuzzleTitles: string[];
  completedDeductions: Array<{
    title: string;
    detail: string;
    linkedStatementIds: StatementId[];
  }>;
  visitedLocationIds: string[];
  witnessesInterviewedIds: WitnessId[];
  witnessesInterviewedNames: string[];
  pressuredWitnessIds: WitnessId[];
  scannerUsed: boolean;
  hintsUsed: number;
  priorHints: Array<{
    statementId: StatementId | null;
    hint: string;
  }>;
  totalDetectiveTurns: number;
  progressSummary: string;
  witnessContext?: WitnessMemoryContext;
}

function dedupeStrings(values: readonly string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const cleaned = raw.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeForSimilarity(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSignificantTokens(text: string): Set<string> {
  const stopWords = new Set([
    'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'were', 'was',
    'are', 'you', 'your', 'about', 'what', 'when', 'where', 'who', 'why', 'how',
    'did', 'does', 'tell', 'can', 'could', 'would', 'please', 'into', 'over',
    'been', 'there', 'their', 'they', 'them', 'just', 'then', 'than',
  ]);
  const tokens = normalizeForSimilarity(text)
    .split(' ')
    .filter((tok) => tok.length >= 4 && !stopWords.has(tok));
  return new Set(tokens);
}

function isSimilarQuestion(a: string, b: string): boolean {
  const normA = normalizeForSimilarity(a);
  const normB = normalizeForSimilarity(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const setA = extractSignificantTokens(normA);
  const setB = extractSignificantTokens(normB);
  if (setA.size < 2 || setB.size < 2) return false;

  let overlap = 0;
  for (const tok of setA) {
    if (setB.has(tok)) overlap += 1;
  }
  const union = setA.size + setB.size - overlap;
  return union > 0 && overlap / union >= 0.72;
}

function dedupeAndBoundHistory(history: readonly InterrogationMessage[]): InterrogationMessage[] {
  const out: InterrogationMessage[] = [];
  for (const msg of history) {
    if (!msg || typeof msg.text !== 'string') continue;
    const text = sanitizeUserText(msg.text, MEMORY_LIMITS.maxTurnChars);
    if (!text) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.sender === msg.sender &&
      (prev.confrontedEvidenceId ?? null) === (msg.confrontedEvidenceId ?? null) &&
      normalizeForSimilarity(prev.text) === normalizeForSimilarity(text)
    ) {
      continue;
    }
    out.push({
      ...msg,
      text,
    });
  }
  return out.slice(-MEMORY_LIMITS.maxWitnessHistoryTurns);
}

function isEvidenceDirectlyRelevantToWitness(
  caseDef: CaseDefinition,
  witnessId: WitnessId,
  evidence: EvidenceItem | undefined,
): boolean {
  if (!evidence) return false;
  if (evidence.relatedWitnessIds.includes(witnessId)) return true;

  const linkedInTemplates = caseDef.statementTemplates.some(
    (tpl) =>
      tpl.supportingEvidenceIds.includes(evidence.id) &&
      tpl.relevantWitnessIds.includes(witnessId),
  );
  if (linkedInTemplates) return true;

  const witness = caseDef.witnesses.find((w) => w.id === witnessId);
  if (!witness) return false;
  const hay = `${evidence.name} ${evidence.summary} ${evidence.keyInsight}`.toLowerCase();
  const firstName = witness.name.split(' ').filter((p) => !p.endsWith('.'))[0]?.toLowerCase() ?? '';
  return firstName.length >= 4 && hay.includes(firstName);
}

/**
 * Truncates prompt memory sections cleanly to stay inside MEMORY_LIMITS.maxPromptMemoryChars.
 */
export function clampPromptMemory(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MEMORY_LIMITS.maxPromptMemoryChars) return trimmed;
  return `${trimmed.slice(0, MEMORY_LIMITS.maxPromptMemoryChars - 3).trimEnd()}...`;
}

/**
 * Builds strictly scoped, deduplicated, bounded investigation memory for a single
 * verified session + player snapshot. Never reads global caches or another session.
 */
export function buildInvestigationMemory(params: {
  session: GameSession;
  caseDef: CaseDefinition;
  snapshot?: InvestigationStateSnapshot | null;
  focusWitnessId?: WitnessId;
  question?: string;
  confrontedEvidenceId?: EvidenceId;
  pressureMode?: boolean;
}): InvestigationMemory {
  const {
    session,
    caseDef,
    snapshot,
    focusWitnessId,
    question,
    confrontedEvidenceId,
    pressureMode = false,
  } = params;

  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  // Strict cross-case / cross-session isolation guard.
  const safeSnapshot =
    snapshot && snapshot.caseId === caseId && session.caseId === caseId ? snapshot : null;

  const validEvidenceById = new Map(caseDef.evidence.map((ev) => [ev.id, ev]));
  const validWitnessById = new Map(caseDef.witnesses.map((w) => [w.id, w]));

  const inspectedEvidenceIds = dedupeStrings(
    session.inspectedEvidenceIds.filter((id) => validEvidenceById.has(id)),
    MEMORY_LIMITS.maxInspectedExhibits,
  );
  const inspectedEvidenceLabels = inspectedEvidenceIds.map((id) => {
    const ev = validEvidenceById.get(id)!;
    return `${ev.catalogCode} — ${ev.name}`;
  });

  // Strictly include ONLY revealed clues (state >= 'inspected', i.e. revealDetail populated).
  const revealedClues: RevealedClueDigest[] = [];
  const seenClueIds = new Set<string>();
  if (safeSnapshot) {
    for (const clue of safeSnapshot.clues) {
      if (!clue.revealDetail || seenClueIds.has(clue.id)) continue;
      if (clue.state === 'undiscovered' || clue.state === 'located') continue;
      seenClueIds.add(clue.id);
      revealedClues.push({
        id: clue.id,
        title: sanitizeUserText(clue.title, 80),
        summary: sanitizeUserText(clue.summary, 140),
        revealDetail: sanitizeUserText(clue.revealDetail, 200),
        linkedEvidenceId: clue.linkedEvidenceId,
        linkedStatementIds: clue.linkedStatementIds,
      });
      if (revealedClues.length >= MEMORY_LIMITS.maxRevealedClues) break;
    }
  }

  const solvedPuzzleTitles = safeSnapshot
    ? dedupeStrings(
        safeSnapshot.puzzles.filter((p) => p.solved).map((p) => sanitizeUserText(p.title, 80)),
        MEMORY_LIMITS.maxSolvedPuzzles,
      )
    : [];

  const completedDeductions = safeSnapshot
    ? safeSnapshot.completedCombinations.slice(0, MEMORY_LIMITS.maxDeductions).map((combo) => ({
        title: sanitizeUserText(combo.resultTitle, 90),
        detail: sanitizeUserText(combo.resultDetail, 180),
        linkedStatementIds: combo.linkedStatementIds,
      }))
    : [];

  const visitedLocationIds = safeSnapshot
    ? dedupeStrings(safeSnapshot.visitedLocationIds, 12)
    : [];

  const witnessesInterviewedIds: WitnessId[] = [];
  let totalDetectiveTurns = 0;
  for (const witness of caseDef.witnesses) {
    const turns = session.interrogationHistory[witness.id] ?? [];
    const detectiveCount = turns.filter((m) => m.sender === 'detective').length;
    if (detectiveCount > 0) {
      witnessesInterviewedIds.push(witness.id);
      totalDetectiveTurns += detectiveCount;
    }
  }
  const witnessesInterviewedNames = witnessesInterviewedIds.map(
    (id) => validWitnessById.get(id)?.name ?? id,
  );

  const pressuredWitnessIds = dedupeStrings(
    session.pressuredWitnessIds.filter((id) => validWitnessById.has(id)),
    caseDef.witnesses.length,
  );

  const totalExhibits = Math.max(1, caseDef.evidence.length);
  const totalWitnesses = Math.max(1, caseDef.witnesses.length);
  const totalClues = Math.max(1, caseDef.clues?.length ?? 1);
  const totalPuzzles = Math.max(1, caseDef.puzzles?.length ?? 1);

  const progressRatio = Math.min(
    1,
    Number(
      (
        (inspectedEvidenceIds.length / totalExhibits) * 0.35 +
        (witnessesInterviewedIds.length / totalWitnesses) * 0.25 +
        ((caseDef.clues?.length ?? 0) > 0
          ? (revealedClues.length / totalClues) * 0.25
          : (totalDetectiveTurns > 0 ? 0.12 : 0)) +
        ((caseDef.puzzles?.length ?? 0) > 0
          ? (solvedPuzzleTitles.length / totalPuzzles) * 0.15
          : (completedDeductions.length > 0 ? 0.15 : 0))
      ).toFixed(2),
    ),
  );

  let stage: InvestigationStage = 'opening';
  if (pressureMode || (confrontedEvidenceId && focusWitnessId)) {
    stage = 'confrontation';
  } else if (
    progressRatio >= 0.65 ||
    completedDeductions.length >= 2 ||
    solvedPuzzleTitles.length >= 2 ||
    session.hintsUsed >= 2
  ) {
    stage = 'closing';
  } else if (
    inspectedEvidenceIds.length >= 2 ||
    revealedClues.length >= 1 ||
    totalDetectiveTurns >= 2 ||
    session.scannerUsed
  ) {
    stage = 'developing';
  }

  const priorHints = session.revealedHints.slice(-MEMORY_LIMITS.maxPriorHints).map((h) => ({
    statementId: h.statementId,
    hint: sanitizeUserText(h.hint, 220),
  }));

  const progressSummary = [
    `${inspectedEvidenceIds.length}/${caseDef.evidence.length} exhibits inspected`,
    `${witnessesInterviewedIds.length}/${caseDef.witnesses.length} witnesses questioned`,
    ...(caseDef.clues?.length
      ? [`${revealedClues.length}/${caseDef.clues.length} clues uncovered`]
      : []),
    ...(solvedPuzzleTitles.length > 0 ? [`${solvedPuzzleTitles.length} puzzle(s) solved`] : []),
    ...(completedDeductions.length > 0
      ? [`${completedDeductions.length} deduction(s) linked`]
      : []),
    ...(session.scannerUsed ? ['evidence scanner used'] : []),
  ].join(', ');

  let witnessContext: WitnessMemoryContext | undefined;
  if (focusWitnessId && validWitnessById.has(focusWitnessId)) {
    const rawFocusHistory = session.interrogationHistory[focusWitnessId] ?? [];
    const boundedHistory = dedupeAndBoundHistory(rawFocusHistory);
    const priorDetectiveMsgs = rawFocusHistory.filter((m) => m.sender === 'detective');

    const alreadyConfrontedEvidenceIds = dedupeStrings(
      rawFocusHistory
        .map((m) => m.confrontedEvidenceId)
        .filter((id): id is EvidenceId => Boolean(id && validEvidenceById.has(id))),
      MEMORY_LIMITS.maxInspectedExhibits,
    );

    const confrontedEvidence = confrontedEvidenceId
      ? validEvidenceById.get(confrontedEvidenceId)
      : undefined;
    const confrontedEvidenceAlreadyRaised = Boolean(
      confrontedEvidenceId && alreadyConfrontedEvidenceIds.includes(confrontedEvidenceId),
    );
    const confrontedEvidenceIsRelevant = isEvidenceDirectlyRelevantToWitness(
      caseDef,
      focusWitnessId,
      confrontedEvidence,
    );

    const repeatQuestionDetected = Boolean(
      question &&
        priorDetectiveMsgs.some((prev) => isSimilarQuestion(prev.text, question)),
    );

    // Bounded, non-omniscient cross-witness notes from THIS session only.
    const crossWitnessNotes: CrossWitnessNote[] = [];
    for (const otherWitness of caseDef.witnesses) {
      if (otherWitness.id === focusWitnessId) continue;
      const otherTurns = session.interrogationHistory[otherWitness.id] ?? [];
      if (otherTurns.length === 0) continue;
      const latestWitnessReply = [...otherTurns]
        .reverse()
        .find((m) => m.sender === 'witness');
      if (!latestWitnessReply) continue;
      const evidenceCodesRaised = dedupeStrings(
        otherTurns
          .map((m) => m.confrontedEvidenceId)
          .filter((id): id is EvidenceId => Boolean(id && validEvidenceById.has(id)))
          .map((id) => validEvidenceById.get(id)!.catalogCode),
        3,
      );
      crossWitnessNotes.push({
        witnessId: otherWitness.id,
        witnessName: otherWitness.name,
        evidenceCodesRaised,
        latestStatementSnippet: sanitizeUserText(
          latestWitnessReply.text,
          MEMORY_LIMITS.maxCrossWitnessSnippetChars,
        ),
      });
      if (crossWitnessNotes.length >= MEMORY_LIMITS.maxCrossWitnessNotes) break;
    }

    const discoveredClues = dedupeStrings(
      [
        ...revealedClues.map((c) => `${c.title}: ${c.revealDetail}`),
        ...completedDeductions.map((d) => `Linked deduction — ${d.title}: ${d.detail}`),
      ],
      MEMORY_LIMITS.maxRevealedClues,
    );

    witnessContext = {
      witnessId: focusWitnessId,
      priorTurnCount: priorDetectiveMsgs.length,
      wasPreviouslyPressured: pressuredWitnessIds.includes(focusWitnessId),
      alreadyConfrontedEvidenceIds,
      confrontedEvidenceAlreadyRaised,
      confrontedEvidenceIsRelevant,
      repeatQuestionDetected,
      boundedHistory,
      crossWitnessNotes,
      discoveredClues,
    };
  }

  return {
    caseId,
    sessionId: session.sessionId,
    stage,
    progressRatio,
    inspectedEvidenceIds,
    inspectedEvidenceLabels,
    revealedClues,
    solvedPuzzleTitles,
    completedDeductions,
    visitedLocationIds,
    witnessesInterviewedIds,
    witnessesInterviewedNames,
    pressuredWitnessIds,
    scannerUsed: session.scannerUsed,
    hintsUsed: session.hintsUsed,
    priorHints,
    totalDetectiveTurns,
    progressSummary,
    witnessContext,
  };
}

/**
 * Checks whether generated AI output accidentally exposes internal ledger metadata,
 * explicitly labels a statement false, or copies the secret truth fact verbatim.
 */
export function containsNarratorHintLeak(
  candidate: string,
  target: SecretLieEntry,
  caseDef: CaseDefinition,
): boolean {
  const lower = candidate.toLowerCase();
  if (
    /\bis\s+a\s+lie\b/i.test(candidate) ||
    /\bthis\s+(?:statement\s+)?is\s+false\b/i.test(candidate) ||
    /\bdeliberate\s+lie\b/i.test(candidate) ||
    /\blie_ledger\b/i.test(candidate) ||
    /\bsecret\s+ledger\b/i.test(candidate) ||
    /\bthe\s+culprit\s+is\b/i.test(candidate)
  ) {
    return true;
  }

  // Reject leaking the culprit's full name unless already mentioned in the statement being nudged.
  const culpritName = caseDef.culprit?.name ?? caseDef.witnesses.find((w) => w.isCulprit)?.name;
  if (
    culpritName &&
    culpritName.length >= 6 &&
    !target.falseStatement.toLowerCase().includes(culpritName.toLowerCase()) &&
    lower.includes(culpritName.toLowerCase()) &&
    /\b(guilty|killed|murdered|did it|culprit|responsible|forged|planted|staged)\b/i.test(candidate)
  ) {
    return true;
  }

  // Reject verbatim 5-word overlap with the authoritative hidden truth fact.
  const truthWords = normalizeForSimilarity(target.correctFact).split(' ').filter(Boolean);
  const candNorm = normalizeForSimilarity(candidate);
  if (truthWords.length >= 5) {
    for (let i = 0; i <= truthWords.length - 5; i += 1) {
      const ngram = truthWords.slice(i, i + 5).join(' ');
      if (candNorm.includes(ngram)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Prevents witnesses from leaking internal ledger terms or prematurely confessing the culprit role.
 */
export function containsWitnessSecretLeak(
  candidate: string,
  witnessIsCulprit: boolean,
): boolean {
  if (
    /\blie_ledger\b/i.test(candidate) ||
    /\bsecret\s+ledger\b/i.test(candidate) ||
    /\bdeliberate\s+lie\b/i.test(candidate) ||
    /\bstatement\s*#?\s*S[1-6]\s+is\s+(?:a\s+)?lie\b/i.test(candidate)
  ) {
    return true;
  }

  if (
    witnessIsCulprit &&
    /\b(?:i\s+killed|i\s+murdered|i\s+am\s+the\s+culprit|i\s+am\s+guilty|i\s+forged\s+the|i\s+planted\s+the|i\s+confess|yes,\s+i\s+did\s+it)\b/i.test(
      candidate,
    )
  ) {
    return true;
  }

  return false;
}
