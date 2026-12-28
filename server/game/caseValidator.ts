import type { CaseDefinition, StatementId } from '../types.js';

export interface CaseValidationResult {
  valid: boolean;
  caseId: string;
  errors: string[];
  warnings: string[];
}

const EXPECTED_STATEMENT_IDS: readonly StatementId[] = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
const VALID_DIFFICULTIES = new Set(['Easy', 'Medium', 'Hard', 'Expert', 'Master', 'Final']);
const VALID_TOOLS = new Set([
  'magnifying_glass',
  'evidence_camera',
  'document_analysis',
  'uv_flashlight',
  'fingerprint_analysis',
  'audio_analysis',
]);
const VALID_PUZZLE_TYPES = new Set([
  'locked_container',
  'torn_document',
  'fingerprint_match',
  'record_diff',
  'timeline_order',
  'photo_diff',
  'audio_signal',
]);
const META_LEAK_PATTERNS = [/lie_ledger/i, /secret\s+ledger/i, /\bis\s+a\s+lie\b/i, /\bthis\s+is\s+false\b/i];

export function validateCaseDefinition(caseDef: CaseDefinition): CaseValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const caseId = caseDef.caseId || `case_${caseDef.caseNumber || 'unknown'}`;

  if (!caseDef.caseNumber?.trim()) errors.push('Missing caseNumber.');
  if (!caseDef.caseTitle?.trim()) errors.push('Missing caseTitle.');
  if (!caseDef.location?.trim()) errors.push('Missing location.');
  if (!caseDef.date?.trim()) errors.push('Missing date.');
  if (!caseDef.briefDescription?.trim() || caseDef.briefDescription.length < 40) {
    errors.push('briefDescription must be at least 40 characters.');
  }
  if (!Array.isArray(caseDef.objectives) || caseDef.objectives.length < 3) {
    errors.push('objectives must contain at least 3 items.');
  }
  if (!caseDef.victim?.name || !caseDef.victim?.timeOfDeathLabel || !caseDef.victim?.causeSummary) {
    errors.push('victim dossier is incomplete.');
  }
  if (caseDef.difficulty && !VALID_DIFFICULTIES.has(caseDef.difficulty)) {
    errors.push(`Invalid difficulty "${caseDef.difficulty}".`);
  }
  if (caseDef.levelNumber !== undefined && (!Number.isInteger(caseDef.levelNumber) || caseDef.levelNumber < 1)) {
    errors.push('levelNumber must be a positive integer.');
  }

  // Statements: strictly 6 total, 3 lies (orders 1..3), 3 truths.
  const stmts = caseDef.statementTemplates ?? [];
  if (stmts.length !== 6) {
    errors.push(`Must contain exactly 6 statements (found ${stmts.length}).`);
  }

  const stmtIds = new Set<string>();
  const stmtOrders = new Set<number>();
  for (const s of stmts) {
    if (!EXPECTED_STATEMENT_IDS.includes(s.id)) {
      errors.push(`Unexpected statement ID "${s.id}". Expected S1–S6.`);
    }
    if (stmtIds.has(s.id)) {
      errors.push(`Duplicate statement ID "${s.id}".`);
    }
    stmtIds.add(s.id);

    if (stmtOrders.has(s.order)) {
      errors.push(`Duplicate statement order ${s.order}.`);
    }
    stmtOrders.add(s.order);

    const lowerText = (s.defaultText ?? '').toLowerCase();
    if (!lowerText || lowerText.length < 25) {
      errors.push(`${s.id}: defaultText is too short.`);
    }
    for (const anchor of s.requiredAnchors ?? []) {
      if (!lowerText.includes(anchor.toLowerCase())) {
        errors.push(`${s.id}: defaultText is missing required anchor "${anchor}".`);
      }
    }
    for (const forbidden of s.forbiddenTerms ?? []) {
      if (lowerText.includes(forbidden.toLowerCase())) {
        errors.push(`${s.id}: defaultText contains forbidden term "${forbidden}".`);
      }
    }
    if (!s.truthFact?.trim()) errors.push(`${s.id}: missing truthFact.`);
    if (!s.explanation?.trim()) errors.push(`${s.id}: missing explanation.`);
  }

  const lies = stmts.filter((s) => s.isLie);
  const truths = stmts.filter((s) => !s.isLie);
  if (lies.length !== 3) errors.push(`Must contain exactly 3 lies (found ${lies.length}).`);
  if (truths.length !== 3) errors.push(`Must contain exactly 3 truths (found ${truths.length}).`);

  const lieOrders = lies.map((l) => l.lieOrder).sort((a, b) => (a ?? 99) - (b ?? 99));
  if (lieOrders.join(',') !== '1,2,3') {
    errors.push(`Lie orders must be exactly 1, 2, 3 (found ${lieOrders.join(',')}).`);
  }

  // Evidence validation
  const evidence = caseDef.evidence ?? [];
  if (evidence.length < 5) {
    errors.push(`Must include at least 5 evidence exhibits (found ${evidence.length}).`);
  }
  const evidenceIds = new Set<string>();
  const catalogCodes = new Set<string>();
  for (const ev of evidence) {
    if (!ev.id?.trim()) errors.push('Evidence exhibit missing id.');
    if (evidenceIds.has(ev.id)) errors.push(`Duplicate evidence ID "${ev.id}".`);
    evidenceIds.add(ev.id);

    if (!ev.catalogCode?.trim()) errors.push(`${ev.id}: missing catalogCode.`);
    if (catalogCodes.has(ev.catalogCode)) errors.push(`Duplicate catalogCode "${ev.catalogCode}".`);
    catalogCodes.add(ev.catalogCode);

    if (!ev.name?.trim() || !ev.summary?.trim() || !ev.description?.trim() || !ev.forensicObservation?.trim() || !ev.keyInsight?.trim()) {
      errors.push(`${ev.id}: incomplete exhibit text fields.`);
    }
    if (!Array.isArray(ev.details) || ev.details.length < 2) {
      errors.push(`${ev.id}: must contain at least 2 forensic detail rows.`);
    }
  }

  // Witnesses validation
  const witnesses = caseDef.witnesses ?? [];
  if (witnesses.length < 3) {
    errors.push(`Must include at least 3 witnesses (found ${witnesses.length}).`);
  }
  const witnessIds = new Set<string>();
  const culprits = witnesses.filter((w) => w.isCulprit);
  if (culprits.length !== 1) {
    errors.push(`Must designate exactly 1 culprit witness (found ${culprits.length}).`);
  }
  for (const w of witnesses) {
    if (!w.id?.trim()) errors.push('Witness missing id.');
    if (witnessIds.has(w.id)) errors.push(`Duplicate witness ID "${w.id}".`);
    witnessIds.add(w.id);

    if (!w.name?.trim() || !w.role?.trim() || !w.systemPersona?.trim() || !w.defaultFallback?.trim()) {
      errors.push(`Witness "${w.id}": missing required profile or fallback fields.`);
    }
    if (!Array.isArray(w.knownFacts) || w.knownFacts.length < 2) {
      errors.push(`Witness "${w.id}": knownFacts must contain at least 2 facts.`);
    }
    if (!Array.isArray(w.boundaries) || w.boundaries.length < 2) {
      errors.push(`Witness "${w.id}": boundaries must contain at least 2 rules.`);
    }
    if (!Array.isArray(w.fallbackReplies) || w.fallbackReplies.length < 2) {
      errors.push(`Witness "${w.id}": fallbackReplies must contain at least 2 entries.`);
    }
  }

  // Culprit metadata cross-check
  if (caseDef.culprit && culprits.length === 1) {
    if (caseDef.culprit.witnessId !== culprits[0].id) {
      errors.push(`culprit.witnessId "${caseDef.culprit.witnessId}" does not match culprit witness "${culprits[0].id}".`);
    }
    if (caseDef.culprit.name !== culprits[0].name) {
      errors.push(`culprit.name "${caseDef.culprit.name}" does not match witness name "${culprits[0].name}".`);
    }
  }

  // Referential integrity for statements & exhibits
  for (const ev of evidence) {
    for (const wId of ev.relatedWitnessIds ?? []) {
      if (!witnessIds.has(wId)) {
        errors.push(`Evidence "${ev.id}" references unknown witness "${wId}".`);
      }
    }
  }

  for (const s of stmts) {
    if (!Array.isArray(s.supportingEvidenceIds) || s.supportingEvidenceIds.length === 0) {
      errors.push(`${s.id}: must list at least 1 supportingEvidenceId.`);
    }
    for (const evId of s.supportingEvidenceIds ?? []) {
      if (!evidenceIds.has(evId)) {
        errors.push(`${s.id}: references unknown evidence ID "${evId}".`);
      }
    }
    for (const wId of s.relevantWitnessIds ?? []) {
      if (!witnessIds.has(wId)) {
        errors.push(`${s.id}: references unknown witness ID "${wId}".`);
      }
    }
    if (s.isLie && (!Array.isArray(s.contradictionKeywords) || s.contradictionKeywords.length < 2)) {
      errors.push(`${s.id}: lie must define at least 2 contradictionKeywords.`);
    }
  }

  // Hints check (subtle, zero direct spoiler leaks)
  if (caseDef.hintTemplates) {
    for (const lie of lies) {
      const hint = caseDef.hintTemplates[lie.id];
      if (!hint || hint.trim().length < 20) {
        errors.push(`hintTemplates missing meaningful directional hint for lie ${lie.id}.`);
      } else {
        for (const rx of META_LEAK_PATTERNS) {
          if (rx.test(hint)) {
            errors.push(`hintTemplates.${lie.id} contains spoiler/meta-leak phrasing.`);
          }
        }
      }
    }
  } else {
    warnings.push('No hintTemplates defined (optional fallback).');
  }

  // Scanner links check
  if (caseDef.scannerLinks) {
    if (caseDef.scannerLinks.length < 3) {
      errors.push('scannerLinks must include at least 3 links covering the three lies.');
    }
    const coveredLies = new Set<string>();
    for (const link of caseDef.scannerLinks) {
      if (!stmtIds.has(link.statementId)) {
        errors.push(`scannerLinks references unknown statement "${link.statementId}".`);
      }
      if (!evidenceIds.has(link.evidenceId)) {
        errors.push(`scannerLinks references unknown evidence "${link.evidenceId}".`);
      }
      if (!link.clue?.trim()) {
        errors.push(`scannerLinks entry for ${link.statementId} missing clue.`);
      }
      coveredLies.add(link.statementId);
    }
    for (const lie of lies) {
      if (!coveredLies.has(lie.id)) {
        errors.push(`scannerLinks does not cover lie ${lie.id}.`);
      }
    }
  } else {
    warnings.push('No scannerLinks defined (optional fallback).');
  }

  // Timeline chronology check
  if (caseDef.timelineEvents) {
    if (caseDef.timelineEvents.length < 4) {
      errors.push('timelineEvents must include at least 4 chronological entries.');
    }
    let prevMinutes = -Infinity;
    const seenEventIds = new Set<string>();
    for (const evt of caseDef.timelineEvents) {
      if (!evt.id?.trim() || seenEventIds.has(evt.id)) {
        errors.push(`timelineEvents has missing or duplicate id "${evt.id}".`);
      }
      seenEventIds.add(evt.id);
      if (typeof evt.minutesFromStart !== 'number' || evt.minutesFromStart < prevMinutes) {
        errors.push(`timelineEvents out of chronological order at "${evt.id}".`);
      }
      prevMinutes = evt.minutesFromStart;
      for (const evId of evt.relatedEvidenceIds ?? []) {
        if (!evidenceIds.has(evId)) {
          errors.push(`Timeline event "${evt.id}" references unknown evidence "${evId}".`);
        }
      }
      for (const stId of evt.relatedStatementIds ?? []) {
        if (!stmtIds.has(stId)) {
          errors.push(`Timeline event "${evt.id}" references unknown statement "${stId}".`);
        }
      }
    }
  } else {
    warnings.push('No timelineEvents defined.');
  }

  // Crime scene hotspots validation
  if (caseDef.crimeScene) {
    if (!caseDef.crimeScene.imageKey?.trim() || !caseDef.crimeScene.roomTitle?.trim()) {
      errors.push('crimeScene requires imageKey and roomTitle.');
    }
    const hotspots = caseDef.crimeScene.hotspots ?? [];
    if (hotspots.length < 5) {
      errors.push(`crimeScene must define at least 5 interactive hotspots (found ${hotspots.length}).`);
    }
    const seenHotspots = new Set<string>();
    const coveredExhibits = new Set<string>();
    for (const hs of hotspots) {
      if (!hs.id?.trim() || seenHotspots.has(hs.id)) {
        errors.push(`crimeScene has missing or duplicate hotspot id "${hs.id}".`);
      }
      seenHotspots.add(hs.id);
      if (hs.xPct < 0 || hs.xPct > 100 || hs.yPct < 0 || hs.yPct > 100) {
        errors.push(`crimeScene hotspot "${hs.id}" coordinates out of bounds (0..100).`);
      }
      if (!evidenceIds.has(hs.linkedEvidenceId)) {
        errors.push(`crimeScene hotspot "${hs.id}" references unknown evidence "${hs.linkedEvidenceId}".`);
      }
      coveredExhibits.add(hs.linkedEvidenceId);
      for (const stId of hs.linkedStatementIds ?? []) {
        if (!stmtIds.has(stId)) {
          errors.push(`crimeScene hotspot "${hs.id}" references unknown statement "${stId}".`);
        }
      }
      if (!hs.initialObservation?.trim() || !hs.hiddenDetail?.trim()) {
        errors.push(`crimeScene hotspot "${hs.id}" missing observation or hiddenDetail.`);
      }
    }
    for (const ev of evidence) {
      if (!coveredExhibits.has(ev.id)) {
        warnings.push(`crimeScene does not have a hotspot linking exhibit "${ev.id}".`);
      }
    }
  }

  // V2.1 multi-location navigation, clues, puzzles, tools, and combination validation
  if (caseDef.availableTools) {
    for (const t of caseDef.availableTools) {
      if (!VALID_TOOLS.has(t)) {
        errors.push(`availableTools contains unknown tool "${t}".`);
      }
    }
  }

  const locationIds = new Set<string>();
  const clueIds = new Set<string>();
  const puzzleIds = new Set<string>();

  for (const clue of caseDef.clues ?? []) {
    if (!clue.id?.trim() || clueIds.has(clue.id)) {
      errors.push(`clues has missing or duplicate id "${clue.id}".`);
    }
    clueIds.add(clue.id);
    if (!clue.title?.trim() || !clue.summary?.trim() || !clue.revealDetail?.trim()) {
      errors.push(`clue "${clue.id}" missing title, summary, or revealDetail.`);
    }
    if (clue.requiredTool && !VALID_TOOLS.has(clue.requiredTool)) {
      errors.push(`clue "${clue.id}" references unknown requiredTool "${clue.requiredTool}".`);
    }
    if (clue.linkedEvidenceId && !evidenceIds.has(clue.linkedEvidenceId)) {
      errors.push(`clue "${clue.id}" references unknown linkedEvidenceId "${clue.linkedEvidenceId}".`);
    }
    for (const stId of clue.linkedStatementIds ?? []) {
      if (!stmtIds.has(stId)) {
        errors.push(`clue "${clue.id}" references unknown statement "${stId}".`);
      }
    }
    if (clue.unlocksQuestionForWitness && !witnessIds.has(clue.unlocksQuestionForWitness.witnessId)) {
      errors.push(`clue "${clue.id}" unlocks question for unknown witness "${clue.unlocksQuestionForWitness.witnessId}".`);
    }
  }

  for (const puzzle of caseDef.puzzles ?? []) {
    if (!puzzle.id?.trim() || puzzleIds.has(puzzle.id)) {
      errors.push(`puzzles has missing or duplicate id "${puzzle.id}".`);
    }
    puzzleIds.add(puzzle.id);
    if (!VALID_PUZZLE_TYPES.has(puzzle.type)) {
      errors.push(`puzzle "${puzzle.id}" has unknown type "${puzzle.type}".`);
    }
    if (!puzzle.title?.trim() || !puzzle.objective?.trim() || !puzzle.rewardMessage?.trim()) {
      errors.push(`puzzle "${puzzle.id}" missing title, objective, or rewardMessage.`);
    }
    if (!Array.isArray(puzzle.promptItems) || puzzle.promptItems.length < 2) {
      errors.push(`puzzle "${puzzle.id}" must define at least 2 promptItems.`);
    }
    const itemIds = new Set((puzzle.promptItems ?? []).map((p) => p.id));
    if (puzzle.type === 'locked_container' || puzzle.type === 'fingerprint_match') {
      if (!puzzle.expectedChoice?.trim()) {
        errors.push(`puzzle "${puzzle.id}" (${puzzle.type}) requires expectedChoice.`);
      }
    } else if (puzzle.type === 'torn_document' || puzzle.type === 'timeline_order') {
      if (!Array.isArray(puzzle.expectedOrder) || puzzle.expectedOrder.length < 2) {
        errors.push(`puzzle "${puzzle.id}" (${puzzle.type}) requires expectedOrder.`);
      } else {
        for (const id of puzzle.expectedOrder) {
          if (!itemIds.has(id)) {
            errors.push(`puzzle "${puzzle.id}" expectedOrder references unknown item "${id}".`);
          }
        }
      }
    } else {
      if (!Array.isArray(puzzle.expectedSelection) || puzzle.expectedSelection.length < 1) {
        errors.push(`puzzle "${puzzle.id}" (${puzzle.type}) requires expectedSelection.`);
      } else {
        for (const id of puzzle.expectedSelection) {
          if (!itemIds.has(id)) {
            errors.push(`puzzle "${puzzle.id}" expectedSelection references unknown item "${id}".`);
          }
        }
      }
    }
    if (puzzle.requiredTool && !VALID_TOOLS.has(puzzle.requiredTool)) {
      errors.push(`puzzle "${puzzle.id}" references unknown requiredTool "${puzzle.requiredTool}".`);
    }
    if (puzzle.rewardClueId && !clueIds.has(puzzle.rewardClueId)) {
      errors.push(`puzzle "${puzzle.id}" references unknown rewardClueId "${puzzle.rewardClueId}".`);
    }
    for (const reqClue of puzzle.requiresClueIds ?? []) {
      if (!clueIds.has(reqClue)) {
        errors.push(`puzzle "${puzzle.id}" requires unknown clue "${reqClue}".`);
      }
    }
  }

  for (const loc of caseDef.locations ?? []) {
    if (!loc.id?.trim() || locationIds.has(loc.id)) {
      errors.push(`locations has missing or duplicate id "${loc.id}".`);
    }
    locationIds.add(loc.id);
    if (!loc.name?.trim() || !loc.imageKey?.trim()) {
      errors.push(`location "${loc.id}" missing name or imageKey.`);
    }
    if (loc.mapX < 0 || loc.mapX > 100 || loc.mapY < 0 || loc.mapY > 100) {
      errors.push(`location "${loc.id}" map coordinates out of bounds (0..100).`);
    }
    if (loc.unlockRequiresClueId && !clueIds.has(loc.unlockRequiresClueId)) {
      errors.push(`location "${loc.id}" unlockRequiresClueId references unknown clue "${loc.unlockRequiresClueId}".`);
    }
    if (loc.unlockRequiresPuzzleId && !puzzleIds.has(loc.unlockRequiresPuzzleId)) {
      errors.push(`location "${loc.id}" unlockRequiresPuzzleId references unknown puzzle "${loc.unlockRequiresPuzzleId}".`);
    }
    for (const hs of loc.hotspots ?? []) {
      if (hs.xPct < 0 || hs.xPct > 100 || hs.yPct < 0 || hs.yPct > 100) {
        errors.push(`location "${loc.id}" hotspot "${hs.id}" coordinates out of bounds.`);
      }
      if (!evidenceIds.has(hs.linkedEvidenceId)) {
        errors.push(`location "${loc.id}" hotspot "${hs.id}" references unknown evidence "${hs.linkedEvidenceId}".`);
      }
      if (hs.requiredTool && !VALID_TOOLS.has(hs.requiredTool)) {
        errors.push(`location "${loc.id}" hotspot "${hs.id}" references unknown requiredTool "${hs.requiredTool}".`);
      }
      if (hs.grantsClueId && !clueIds.has(hs.grantsClueId)) {
        errors.push(`location "${loc.id}" hotspot "${hs.id}" grants unknown clue "${hs.grantsClueId}".`);
      }
      if (hs.requiresClueId && !clueIds.has(hs.requiresClueId)) {
        errors.push(`location "${loc.id}" hotspot "${hs.id}" requires unknown clue "${hs.requiresClueId}".`);
      }
      if (hs.unlocksPuzzleId && !puzzleIds.has(hs.unlocksPuzzleId)) {
        errors.push(`location "${loc.id}" hotspot "${hs.id}" unlocks unknown puzzle "${hs.unlocksPuzzleId}".`);
      }
    }
  }

  for (const loc of caseDef.locations ?? []) {
    for (const target of loc.connectedLocationIds ?? []) {
      if (!locationIds.has(target)) {
        errors.push(`location "${loc.id}" connects to unknown location "${target}".`);
      }
    }
  }
  for (const clue of caseDef.clues ?? []) {
    if (clue.locationId && locationIds.size > 0 && !locationIds.has(clue.locationId)) {
      errors.push(`clue "${clue.id}" references unknown location "${clue.locationId}".`);
    }
    if (clue.requiresClueId && !clueIds.has(clue.requiresClueId)) {
      errors.push(`clue "${clue.id}" requires unknown clue "${clue.requiresClueId}".`);
    }
    if (clue.requiresPuzzleId && !puzzleIds.has(clue.requiresPuzzleId)) {
      errors.push(`clue "${clue.id}" requires unknown puzzle "${clue.requiresPuzzleId}".`);
    }
  }
  for (const puzzle of caseDef.puzzles ?? []) {
    if (puzzle.locationId && locationIds.size > 0 && !locationIds.has(puzzle.locationId)) {
      errors.push(`puzzle "${puzzle.id}" references unknown location "${puzzle.locationId}".`);
    }
    if (puzzle.unlocksLocationId && !locationIds.has(puzzle.unlocksLocationId)) {
      errors.push(`puzzle "${puzzle.id}" unlocks unknown location "${puzzle.unlocksLocationId}".`);
    }
  }

  const comboIds = new Set<string>();
  for (const combo of caseDef.combinations ?? []) {
    if (!combo.id?.trim() || comboIds.has(combo.id)) {
      errors.push(`combinations has missing or duplicate id "${combo.id}".`);
    }
    comboIds.add(combo.id);
    if (!Array.isArray(combo.clueIds) || combo.clueIds.length !== 2 || combo.clueIds[0] === combo.clueIds[1]) {
      errors.push(`combination "${combo.id}" must reference 2 distinct clueIds.`);
    } else {
      for (const cid of combo.clueIds) {
        if (!clueIds.has(cid)) {
          errors.push(`combination "${combo.id}" references unknown clue "${cid}".`);
        }
      }
    }
    if (combo.resultClueId && !clueIds.has(combo.resultClueId)) {
      errors.push(`combination "${combo.id}" references unknown resultClueId "${combo.resultClueId}".`);
    }
    for (const stId of combo.linkedStatementIds ?? []) {
      if (!stmtIds.has(stId)) {
        errors.push(`combination "${combo.id}" references unknown statement "${stId}".`);
      }
    }
  }

  // Confession & resolution checks
  if (!caseDef.defaultConfession?.trim() || caseDef.defaultConfession.length < 80) {
    errors.push('defaultConfession must be at least 80 characters.');
  }
  if (!caseDef.caseResolutionSummary?.trim() || caseDef.caseResolutionSummary.length < 60) {
    errors.push('caseResolutionSummary must be at least 60 characters.');
  }
  if (culprits.length === 1) {
    const firstName = culprits[0].name.split(' ')[0];
    if (!caseDef.defaultConfession.includes(firstName)) {
      errors.push(`defaultConfession must reference culprit "${culprits[0].name}".`);
    }
    if (!caseDef.caseResolutionSummary.includes(firstName)) {
      errors.push(`caseResolutionSummary must reference culprit "${culprits[0].name}".`);
    }
  }

  // Preserved V1 invariants specifically for Case 0427
  if (caseDef.caseNumber === '0427') {
    const firstLie = lies.find((l) => l.lieOrder === 1);
    if (!firstLie || !firstLie.defaultText.includes('9:42')) {
      errors.push('Case 0427 invariant violated: first deliberate lie must be the 9:42 PM clock claim.');
    }
    const priyaTruth = (caseDef.establishedTruth ?? []).find((t) => t.includes('Priya'));
    if (!priyaTruth || !priyaTruth.includes('9:28 PM') || !priyaTruth.includes('10:04 PM')) {
      errors.push('Case 0427 invariant violated: Priya alibi must state 9:28 PM to 10:04 PM.');
    }
  }

  return {
    valid: errors.length === 0,
    caseId,
    errors,
    warnings,
  };
}

export function assertValidCaseDefinition(caseDef: CaseDefinition): void {
  const result = validateCaseDefinition(caseDef);
  if (!result.valid) {
    throw new Error(`Invalid case definition (${result.caseId}):\n- ${result.errors.join('\n- ')}`);
  }
}
