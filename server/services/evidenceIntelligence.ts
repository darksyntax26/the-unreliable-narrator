import type {
  CaseDefinition,
  EvidenceId,
  GameSession,
  InvestigationStateSnapshot,
  StatementId,
  WitnessId,
} from '../types.js';

export type StatementReadiness = 'unexplored' | 'partial' | 'strong';

export interface ReadyCombinationOpportunity {
  id: string;
  clueIds: [string, string];
  clueTitles: [string, string];
  linkedStatementIds: StatementId[];
}

export interface StatementIntelligence {
  statementId: StatementId;
  readiness: StatementReadiness;
  discoveredExhibitIds: EvidenceId[];
  discoveredExhibitCodes: string[];
  totalLinkedExhibits: number;
  revealedClueIds: string[];
  revealedClueTitles: string[];
  questionedWitnessIds: WitnessId[];
  questionedWitnessNames: string[];
  timelineEventTitles: string[];
  completedDeductionTitles: string[];
  feedback: string;
}

export interface ContradictionSignal {
  id: string;
  severity: 'info' | 'lead' | 'caution';
  title: string;
  detail: string;
  statementIds: StatementId[];
  evidenceIds: EvidenceId[];
  witnessIds: WitnessId[];
}

export interface EvidenceIntelligenceSnapshot {
  caseId: string;
  caseNumber: string;
  difficulty: string;
  coveragePercent: number;
  exhibitsInspected: number;
  exhibitsTotal: number;
  cluesRevealed: number;
  cluesTotal: number;
  puzzlesSolved: number;
  puzzlesTotal: number;
  combinationsCompleted: number;
  combinationsTotal: number;
  witnessesQuestioned: number;
  witnessesTotal: number;
  readyCombinations: ReadyCombinationOpportunity[];
  statementLinks: StatementIntelligence[];
  contradictionSignals: ContradictionSignal[];
  recommendedNextAction: string;
}

/**
 * Computes deterministic, spoiler-free Evidence Intelligence STRICTLY from
 * player-discovered exhibits, revealed clues (state >= 'inspected'), completed
 * deductions, solved puzzles, timeline events, and witness interviews.
 *
 * SECURITY INVARIANT: Never reads `lieLedger`, `isLie`, `truthFact`, `isCulprit`,
 * `expectedChoice`, `expectedOrder`, `expectedSelection`, or unrevealed clues.
 */
export function buildEvidenceIntelligence(params: {
  session: GameSession;
  caseDef: CaseDefinition;
  snapshot: InvestigationStateSnapshot;
}): EvidenceIntelligenceSnapshot {
  const { session, caseDef, snapshot } = params;
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;

  // Cross-case isolation guard
  const safeClues = snapshot.caseId === caseId ? snapshot.clues : [];
  const safePuzzles = snapshot.caseId === caseId ? snapshot.puzzles : [];
  const safeCombos = snapshot.caseId === caseId ? snapshot.completedCombinations : [];

  const evById = new Map(caseDef.evidence.map((ev) => [ev.id, ev]));
  const witnessById = new Map(caseDef.witnesses.map((w) => [w.id, w]));

  const inspectedSet = new Set(
    session.inspectedEvidenceIds.filter((id) => evById.has(id)),
  );

  // Strictly revealed clues only (must have passed 'inspected' AND have revealDetail)
  const revealedClues = safeClues.filter(
    (c) =>
      Boolean(c.revealDetail) &&
      c.state !== 'undiscovered' &&
      c.state !== 'located',
  );
  const revealedClueById = new Map(revealedClues.map((c) => [c.id, c]));

  const completedComboIds = new Set(safeCombos.map((c) => c.id));
  const readyCombinations: ReadyCombinationOpportunity[] = [];
  for (const recipe of caseDef.combinations ?? []) {
    if (completedComboIds.has(recipe.id)) continue;
    const clueA = revealedClueById.get(recipe.clueIds[0]);
    const clueB = revealedClueById.get(recipe.clueIds[1]);
    if (clueA && clueB) {
      readyCombinations.push({
        id: recipe.id,
        clueIds: [clueA.id, clueB.id],
        clueTitles: [clueA.title, clueB.title],
        linkedStatementIds: [...recipe.linkedStatementIds],
      });
    }
  }

  const questionedWitnessSet = new Set<WitnessId>();
  const confrontedByWitness = new Map<WitnessId, Set<EvidenceId>>();
  for (const w of caseDef.witnesses) {
    const turns = session.interrogationHistory[w.id] ?? [];
    const detectiveTurns = turns.filter((m) => m.sender === 'detective');
    if (detectiveTurns.length > 0) {
      questionedWitnessSet.add(w.id);
    }
    const confronted = new Set<EvidenceId>();
    for (const m of detectiveTurns) {
      if (m.confrontedEvidenceId && evById.has(m.confrontedEvidenceId)) {
        confronted.add(m.confrontedEvidenceId);
      }
    }
    confrontedByWitness.set(w.id, confronted);
  }

  const timelineEvents = caseDef.timelineEvents ?? [];

  // Build neutral, spoiler-free public association map (uses ONLY timeline, revealed clues,
  // completed deductions, scannerLinks if scannerUsed, and exhibit witness references — NEVER isLie/truthFact).
  const activeScannerLinks =
    session.scannerUsed && session.scannerResult ? session.scannerResult.links : [];

  const statementLinks: StatementIntelligence[] = session.statements
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((stmt) => {
      const publicLinkedEvIds = new Set<EvidenceId>();
      const timelineEventTitles: string[] = [];

      for (const evt of timelineEvents) {
        if (evt.relatedStatementIds.includes(stmt.id)) {
          timelineEventTitles.push(`${evt.timeLabel} — ${evt.title}`);
          for (const evId of evt.relatedEvidenceIds) {
            if (evById.has(evId)) publicLinkedEvIds.add(evId);
          }
        }
      }

      const stmtClues = revealedClues.filter((c) => c.linkedStatementIds.includes(stmt.id));
      for (const clue of stmtClues) {
        if (clue.linkedEvidenceId && evById.has(clue.linkedEvidenceId)) {
          publicLinkedEvIds.add(clue.linkedEvidenceId);
        }
      }

      for (const link of activeScannerLinks) {
        if (link.statementId === stmt.id && evById.has(link.evidenceId)) {
          publicLinkedEvIds.add(link.evidenceId);
        }
      }

      const discoveredExhibitIds = Array.from(publicLinkedEvIds).filter((id) =>
        inspectedSet.has(id),
      );
      const discoveredExhibitCodes = discoveredExhibitIds.map(
        (id) => evById.get(id)!.catalogCode,
      );

      // Witnesses publicly linked through discovered exhibits or timeline-associated exhibits
      const relevantWitnessIds = new Set<WitnessId>();
      for (const evId of discoveredExhibitIds) {
        for (const wId of evById.get(evId)?.relatedWitnessIds ?? []) {
          if (witnessById.has(wId)) relevantWitnessIds.add(wId);
        }
      }
      const questionedWitnessIds = Array.from(relevantWitnessIds).filter((wId) =>
        questionedWitnessSet.has(wId),
      );
      const questionedWitnessNames = questionedWitnessIds.map(
        (wId) => witnessById.get(wId)?.name ?? wId,
      );

      const completedDeductionTitles = safeCombos
        .filter((combo) => combo.linkedStatementIds.includes(stmt.id))
        .map((combo) => combo.resultTitle);

      let readiness: StatementReadiness = 'unexplored';
      const evidenceWeight =
        discoveredExhibitIds.length +
        stmtClues.length +
        completedDeductionTitles.length +
        (questionedWitnessIds.length > 0 ? 1 : 0);
      if (evidenceWeight >= 3 || (discoveredExhibitIds.length >= 1 && completedDeductionTitles.length >= 1)) {
        readiness = 'strong';
      } else if (evidenceWeight >= 1) {
        readiness = 'partial';
      }

      let feedback: string;
      if (readiness === 'strong') {
        feedback = `Multiple discovered threads (${discoveredExhibitCodes.join(', ') || 'clues & deductions'}) converge on ${stmt.id}. Compare wording closely before locking your ruling.`;
      } else if (readiness === 'partial') {
        if (discoveredExhibitIds.length === 0) {
          feedback = `You have partial leads for ${stmt.id}, but no linked physical exhibit inspected yet.`;
        } else if (questionedWitnessIds.length === 0) {
          feedback = `You inspected ${discoveredExhibitCodes.join(', ')}—consider testing that record in witness interrogation.`;
        } else {
          feedback = `Some context gathered for ${stmt.id}; look for corroborating clues or deductions to strengthen your theory.`;
        }
      } else {
        feedback = `Insufficient discovered evidence tied to ${stmt.id} so far. Inspect exhibits and timeline entries first.`;
      }

      return {
        statementId: stmt.id,
        readiness,
        discoveredExhibitIds,
        discoveredExhibitCodes,
        totalLinkedExhibits: publicLinkedEvIds.size,
        revealedClueIds: stmtClues.map((c) => c.id),
        revealedClueTitles: stmtClues.map((c) => c.title),
        questionedWitnessIds,
        questionedWitnessNames,
        timelineEventTitles: timelineEventTitles.slice(0, 3),
        completedDeductionTitles,
        feedback,
      };
    });

  // Deterministic contradiction & convergence signals strictly from player actions
  const contradictionSignals: ContradictionSignal[] = [];

  for (const ready of readyCombinations) {
    contradictionSignals.push({
      id: `ready-combo-${ready.id}`,
      severity: 'lead',
      title: 'Deduction Pair Ready',
      detail: `Both "${ready.clueTitles[0]}" and "${ready.clueTitles[1]}" are uncovered. Combine them inside the Clue Drawer or Archive Forge to record a link.`,
      statementIds: ready.linkedStatementIds,
      evidenceIds: [],
      witnessIds: [],
    });
  }

  for (const clue of revealedClues) {
    if (clue.linkedEvidenceId && !inspectedSet.has(clue.linkedEvidenceId)) {
      const ev = evById.get(clue.linkedEvidenceId);
      if (ev) {
        contradictionSignals.push({
          id: `clue-exhibit-${clue.id}`,
          severity: 'info',
          title: `Unreviewed Exhibit Linked to "${clue.title}"`,
          detail: `Open ${ev.catalogCode} (${ev.name}) in the Evidence Room to inspect the matching physical record.`,
          statementIds: [...clue.linkedStatementIds],
          evidenceIds: [ev.id],
          witnessIds: [...ev.relatedWitnessIds],
        });
      }
    }
  }

  // Witness confrontation gaps: exhibit inspected & tied to witness, but never presented to them
  for (const evId of inspectedSet) {
    const ev = evById.get(evId);
    if (!ev) continue;
    for (const wId of ev.relatedWitnessIds) {
      const witness = witnessById.get(wId);
      if (!witness) continue;
      if (questionedWitnessSet.has(wId) && !confrontedByWitness.get(wId)?.has(evId)) {
        const stmtIds = timelineEvents
          .filter((evt) => evt.relatedEvidenceIds.includes(evId))
          .flatMap((evt) => evt.relatedStatementIds);
        contradictionSignals.push({
          id: `confront-${wId}-${evId}`,
          severity: 'lead',
          title: `Test ${ev.catalogCode} Against ${witness.name}`,
          detail: `You already interviewed ${witness.name} and inspected ${ev.name}, yet you have not presented this exhibit directly during interrogation.`,
          statementIds: Array.from(new Set(stmtIds)),
          evidenceIds: [evId],
          witnessIds: [wId],
        });
        break;
      }
    }
  }

  // Scanner cross-check convergence
  if (activeScannerLinks.length > 0) {
    for (const link of activeScannerLinks) {
      const ev = evById.get(link.evidenceId);
      if (!ev || inspectedSet.has(ev.id)) continue;
      contradictionSignals.push({
        id: `scan-uninspected-${link.statementId}-${link.evidenceId}`,
        severity: 'caution',
        title: `Scanner Flagged Unexamined ${ev.catalogCode}`,
        detail: `The Evidence Scanner linked ${link.statementId} to ${ev.name}, which you have not opened yet.`,
        statementIds: [link.statementId],
        evidenceIds: [ev.id],
        witnessIds: [...ev.relatedWitnessIds],
      });
    }
  }

  const exhibitsTotal = caseDef.evidence.length;
  const cluesTotal = caseDef.clues?.length ?? 0;
  const puzzlesTotal = safePuzzles.length;
  const puzzlesSolved = safePuzzles.filter((p) => p.solved).length;
  const combinationsTotal = (caseDef.combinations ?? []).length;
  const witnessesTotal = caseDef.witnesses.length;

  const totalUnits = Math.max(1, exhibitsTotal + cluesTotal + puzzlesTotal + combinationsTotal + witnessesTotal);
  const doneUnits =
    inspectedSet.size +
    revealedClues.length +
    puzzlesSolved +
    safeCombos.length +
    questionedWitnessSet.size;
  const coveragePercent = Math.min(100, Math.round((doneUnits / totalUnits) * 100));

  let recommendedNextAction: string;
  if (readyCombinations.length > 0) {
    recommendedNextAction = `Combine "${readyCombinations[0].clueTitles[0]}" with "${readyCombinations[0].clueTitles[1]}" to unlock a linked deduction.`;
  } else if (inspectedSet.size < Math.min(3, exhibitsTotal)) {
    recommendedNextAction = `Inspect at least ${Math.min(3, exhibitsTotal) - inspectedSet.size} more physical exhibit(s) in the Evidence Room or Crime Scene.`;
  } else if (questionedWitnessSet.size < witnessesTotal) {
    const remaining = caseDef.witnesses.find((w) => !questionedWitnessSet.has(w.id));
    recommendedNextAction = remaining
      ? `Interview ${remaining.name} to cross-check testimony against your logged exhibits.`
      : 'Question remaining witnesses to verify alibis.';
  } else if (puzzlesSolved < puzzlesTotal) {
    const nextPuzzle = safePuzzles.find((p) => p.unlocked && !p.solved);
    recommendedNextAction = nextPuzzle
      ? `Solve "${nextPuzzle.title}" in the Crime Scene to uncover locked forensic details.`
      : 'Keep exploring unlocked rooms to access the remaining puzzle.';
  } else if (contradictionSignals.some((s) => s.severity === 'lead')) {
    recommendedNextAction = contradictionSignals.find((s) => s.severity === 'lead')!.detail;
  } else {
    recommendedNextAction = 'Review your Board & Archive Forge convergence notes, then file your accusation when confident.';
  }

  return {
    caseId,
    caseNumber: caseDef.caseNumber,
    difficulty: caseDef.difficulty ?? 'Easy',
    coveragePercent,
    exhibitsInspected: inspectedSet.size,
    exhibitsTotal,
    cluesRevealed: revealedClues.length,
    cluesTotal,
    puzzlesSolved,
    puzzlesTotal,
    combinationsCompleted: safeCombos.length,
    combinationsTotal,
    witnessesQuestioned: questionedWitnessSet.size,
    witnessesTotal,
    readyCombinations,
    statementLinks,
    contradictionSignals: contradictionSignals.slice(0, 8),
    recommendedNextAction,
  };
}
