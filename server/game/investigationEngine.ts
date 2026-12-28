import type {
  CaseDefinition,
  ClueDefinition,
  ClueDiscoveryState,
  DetectiveToolId,
  InvestigationStateSnapshot,
  PlayerProfile,
  PublicClueState,
  PublicCombinationState,
  PublicLocationNode,
  PublicPuzzleInfo,
  PuzzleDefinition,
  WitnessId,
} from '../types.js';

export const DEFAULT_TOOLS: readonly DetectiveToolId[] = ['magnifying_glass', 'evidence_camera'];

export const TOOL_UNLOCK_BY_CLEAR_CASE: Record<string, DetectiveToolId[]> = {
  case_0427: ['document_analysis'],
  case_0429: ['uv_flashlight'],
  case_0430: ['fingerprint_analysis'],
  case_0431: ['audio_analysis'],
};

export const CLUE_STATE_ORDER: readonly ClueDiscoveryState[] = [
  'undiscovered',
  'located',
  'inspected',
  'collected',
  'analysed',
  'connected',
  'used',
];

export function compareClueState(a: ClueDiscoveryState, b: ClueDiscoveryState): number {
  return CLUE_STATE_ORDER.indexOf(a) - CLUE_STATE_ORDER.indexOf(b);
}

export function advanceClueState(
  current: ClueDiscoveryState | undefined,
  target: ClueDiscoveryState,
): ClueDiscoveryState {
  const base = current ?? 'undiscovered';
  return compareClueState(target, base) > 0 ? target : base;
}

export function isClueRevealed(state: ClueDiscoveryState): boolean {
  return compareClueState(state, 'inspected') >= 0;
}

export function isClueCollected(state: ClueDiscoveryState): boolean {
  return compareClueState(state, 'collected') >= 0;
}

export function getEffectiveUnlockedTools(
  profile: PlayerProfile,
  allCases: readonly CaseDefinition[],
): DetectiveToolId[] {
  const set = new Set<DetectiveToolId>([
    ...DEFAULT_TOOLS,
    ...(profile.unlockedTools ?? []),
  ]);

  // Progressive unlock from cleared cases
  for (const clearedId of profile.firstClearCaseIds) {
    const unlocks = TOOL_UNLOCK_BY_CLEAR_CASE[clearedId];
    if (unlocks) {
      for (const tool of unlocks) set.add(tool);
    }
  }

  // Soft-lock prevention: ensure any unlocked case's required tools are available
  const unlockedCaseSet = new Set<string>(profile.unlockedCaseIds);
  for (const c of allCases) {
    if (c.caseId && unlockedCaseSet.has(c.caseId) && c.availableTools) {
      for (const tool of c.availableTools) set.add(tool);
    }
  }

  return Array.from(set);
}

export function getCaseClueStateMap(
  profile: PlayerProfile,
  caseId: string,
): Record<string, ClueDiscoveryState> {
  return { ...(profile.discoveredCluesByCase?.[caseId] ?? {}) };
}

export function isPuzzleUnlockedForProfile(
  puzzle: PuzzleDefinition,
  clueMap: Record<string, ClueDiscoveryState>,
): boolean {
  if (!puzzle.requiresClueIds || puzzle.requiresClueIds.length === 0) return true;
  return puzzle.requiresClueIds.every((id) => isClueRevealed(clueMap[id] ?? 'undiscovered'));
}

export function buildPublicLocations(
  caseDef: CaseDefinition,
  profile: PlayerProfile,
): PublicLocationNode[] {
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const locations = caseDef.locations ?? [];
  const clueMap = getCaseClueStateMap(profile, caseId);
  const visitedSet = new Set<string>(profile.visitedLocationsByCase?.[caseId] ?? []);
  const explicitUnlocked = new Set<string>(profile.unlockedLocationsByCase?.[caseId] ?? []);
  const solvedPuzzles = new Set<string>(profile.solvedPuzzlesByCase?.[caseId] ?? []);

  return locations.map((loc) => {
    const reqClueMet =
      !loc.unlockRequiresClueId || isClueRevealed(clueMap[loc.unlockRequiresClueId] ?? 'undiscovered');
    const reqPuzzleMet =
      !loc.unlockRequiresPuzzleId || solvedPuzzles.has(loc.unlockRequiresPuzzleId);
    const unlocked = loc.startsUnlocked || explicitUnlocked.has(loc.id) || (reqClueMet && reqPuzzleMet);

    let unlockHint: string | undefined;
    if (!unlocked) {
      if (loc.unlockRequiresPuzzleId && !reqPuzzleMet) {
        const puzzle = caseDef.puzzles?.find((p) => p.id === loc.unlockRequiresPuzzleId);
        unlockHint = puzzle ? `Solve "${puzzle.title}" to gain access.` : 'Locked — solve the related lock first.';
      } else if (loc.unlockRequiresClueId && !reqClueMet) {
        const clue = caseDef.clues?.find((c) => c.id === loc.unlockRequiresClueId);
        unlockHint = clue ? `Discover "${clue.title}" to unlock this area.` : 'Inspect connected rooms to locate access.';
      }
    }

    return {
      id: loc.id,
      name: loc.name,
      shortLabel: loc.shortLabel,
      imageKey: loc.imageKey,
      ambientProfile: loc.ambientProfile,
      atmosphereNote: loc.atmosphereNote,
      mapX: loc.mapX,
      mapY: loc.mapY,
      connectedLocationIds: loc.connectedLocationIds,
      unlocked,
      visited: visitedSet.has(loc.id) || loc.startsUnlocked,
      unlockHint,
      // Never leak hidden detail from locked locations prematurely
      hotspots: unlocked ? loc.hotspots : [],
    };
  });
}

export function buildPublicPuzzles(
  caseDef: CaseDefinition,
  profile: PlayerProfile,
): PublicPuzzleInfo[] {
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const clueMap = getCaseClueStateMap(profile, caseId);
  const solvedSet = new Set<string>(profile.solvedPuzzlesByCase?.[caseId] ?? []);

  return (caseDef.puzzles ?? []).map((puzzle) => {
    const solved = solvedSet.has(puzzle.id);
    const unlocked = isPuzzleUnlockedForProfile(puzzle, clueMap);
    // Strip expectedSelection, expectedOrder, expectedChoice completely!
    return {
      id: puzzle.id,
      title: puzzle.title,
      type: puzzle.type,
      locationId: puzzle.locationId,
      objective: puzzle.objective,
      hint: puzzle.hint,
      requiredTool: puzzle.requiredTool,
      requiresClueIds: puzzle.requiresClueIds,
      imageKey: puzzle.imageKey,
      promptItems: puzzle.promptItems.map((item) => ({
        id: item.id,
        label: item.label,
        detail: item.detail,
        meta: item.meta,
        xPct: item.xPct,
        yPct: item.yPct,
        bars: item.bars,
        startSec: item.startSec,
        endSec: item.endSec,
        // Never leak anomalyNote before puzzle is solved
        anomalyNote: solved ? item.anomalyNote : undefined,
      })),
      passcodeLabel: puzzle.passcodeLabel,
      passcodeLength: puzzle.passcodeLength,
      solved,
      unlocked,
      rewardMessage: solved ? puzzle.rewardMessage : undefined,
    };
  });
}

export function buildInvestigationSnapshot(
  caseDef: CaseDefinition,
  profile: PlayerProfile,
  allCases: readonly CaseDefinition[],
): InvestigationStateSnapshot {
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const unlockedTools = getEffectiveUnlockedTools(profile, allCases);
  const caseTools = caseDef.availableTools ?? [...DEFAULT_TOOLS];
  const clueMap = getCaseClueStateMap(profile, caseId);
  const solvedPuzzleIds = [...(profile.solvedPuzzlesByCase?.[caseId] ?? [])];
  const completedComboIds = new Set<string>(profile.completedCombinationsByCase?.[caseId] ?? []);
  const locations = buildPublicLocations(caseDef, profile);

  const clues: PublicClueState[] = (caseDef.clues ?? []).map((clue) => {
    const state: ClueDiscoveryState = clueMap[clue.id] ?? 'undiscovered';
    const revealed = isClueRevealed(state);
    return {
      id: clue.id,
      title: clue.title,
      category: clue.category,
      locationId: clue.locationId,
      linkedEvidenceId: clue.linkedEvidenceId,
      linkedStatementIds: clue.linkedStatementIds,
      requiredTool: clue.requiredTool,
      requiresClueId: clue.requiresClueId,
      requiresPuzzleId: clue.requiresPuzzleId,
      state,
      summary: clue.summary,
      revealDetail: revealed ? clue.revealDetail : undefined,
      unlocksQuestionForWitness: revealed ? clue.unlocksQuestionForWitness : undefined,
    };
  });

  const completedCombinations: PublicCombinationState[] = (caseDef.combinations ?? [])
    .filter((combo) => completedComboIds.has(combo.id))
    .map((combo) => ({
      id: combo.id,
      clueIds: combo.clueIds,
      resultClueId: combo.resultClueId,
      resultTitle: combo.resultTitle,
      resultDetail: combo.resultDetail,
      linkedStatementIds: combo.linkedStatementIds,
    }));

  const unlockedWitnessQuestions: Array<{
    witnessId: WitnessId;
    question: string;
    sourceClueTitle: string;
  }> = [];

  for (const clue of caseDef.clues ?? []) {
    const state = clueMap[clue.id] ?? 'undiscovered';
    if (isClueRevealed(state) && clue.unlocksQuestionForWitness) {
      unlockedWitnessQuestions.push({
        witnessId: clue.unlocksQuestionForWitness.witnessId,
        question: clue.unlocksQuestionForWitness.question,
        sourceClueTitle: clue.title,
      });
    }
  }

  return {
    caseId,
    unlockedTools,
    availableTools: caseTools.filter((t) => unlockedTools.includes(t)),
    visitedLocationIds: locations.filter((l) => l.visited).map((l) => l.id),
    unlockedLocationIds: locations.filter((l) => l.unlocked).map((l) => l.id),
    clues,
    puzzles: buildPublicPuzzles(caseDef, profile),
    solvedPuzzleIds,
    completedCombinations,
    unlockedWitnessQuestions,
  };
}

export interface ClueDiscoveryOutcome {
  ok: boolean;
  errorCode?: 'CLUE_NOT_FOUND' | 'TOOL_REQUIRED' | 'TOOL_LOCKED' | 'PREREQUISITE_MISSING' | 'PUZZLE_REQUIRED';
  message: string;
  newState?: ClueDiscoveryState;
  xpAwarded: number;
  clue?: ClueDefinition;
  unlockedLocationIds: string[];
}

export function applyClueDiscovery(params: {
  caseDef: CaseDefinition;
  profile: PlayerProfile;
  allCases: readonly CaseDefinition[];
  clueId: string;
  toolId?: DetectiveToolId;
  desiredState?: ClueDiscoveryState;
}): ClueDiscoveryOutcome {
  const { caseDef, profile, allCases, clueId, toolId, desiredState = 'collected' } = params;
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const clue = caseDef.clues?.find((c) => c.id === clueId);
  if (!clue) {
    return {
      ok: false,
      errorCode: 'CLUE_NOT_FOUND',
      message: 'Clue not found in this investigation.',
      xpAwarded: 0,
      unlockedLocationIds: [],
    };
  }

  const clueMap = (profile.discoveredCluesByCase ??= {});
  const caseClues = (clueMap[caseId] ??= {});
  const solvedPuzzles = new Set<string>(profile.solvedPuzzlesByCase?.[caseId] ?? []);
  const unlockedTools = new Set<DetectiveToolId>(getEffectiveUnlockedTools(profile, allCases));

  if (clue.requiresPuzzleId && !solvedPuzzles.has(clue.requiresPuzzleId)) {
    return {
      ok: false,
      errorCode: 'PUZZLE_REQUIRED',
      message: 'Solve the linked mechanism first to access this clue.',
      xpAwarded: 0,
      unlockedLocationIds: [],
    };
  }

  if (clue.requiresClueId && !isClueRevealed(caseClues[clue.requiresClueId] ?? 'undiscovered')) {
    const req = caseDef.clues?.find((c) => c.id === clue.requiresClueId);
    return {
      ok: false,
      errorCode: 'PREREQUISITE_MISSING',
      message: req ? `Find "${req.title}" first.` : 'A required clue has not been discovered yet.',
      xpAwarded: 0,
      unlockedLocationIds: [],
    };
  }

  if (clue.requiredTool) {
    if (!unlockedTools.has(clue.requiredTool)) {
      return {
        ok: false,
        errorCode: 'TOOL_LOCKED',
        message: `You have not unlocked the required tool (${clue.requiredTool.replace(/_/g, ' ')}).`,
        xpAwarded: 0,
        unlockedLocationIds: [],
      };
    }
    if (toolId !== clue.requiredTool) {
      return {
        ok: false,
        errorCode: 'TOOL_REQUIRED',
        message: `Equip the ${clue.requiredTool.replace(/_/g, ' ')} to uncover this clue.`,
        xpAwarded: 0,
        unlockedLocationIds: [],
      };
    }
  }

  // Clamp requested state to 'collected' (analysed/connected/used are earned via tools/combiner/board)
  const allowedTarget: ClueDiscoveryState =
    desiredState === 'located' || desiredState === 'inspected' || desiredState === 'collected'
      ? desiredState
      : desiredState === 'analysed' && toolId
        ? 'analysed'
        : 'collected';

  const nextState = advanceClueState(caseClues[clueId], allowedTarget);
  caseClues[clueId] = nextState;

  // Idempotent one-time discovery XP
  const rewardedStore = (profile.rewardedClueIdsByCase ??= {});
  const rewardedList = (rewardedStore[caseId] ??= []);
  let xpAwarded = 0;
  if (isClueRevealed(nextState) && !rewardedList.includes(clueId)) {
    rewardedList.push(clueId);
    xpAwarded = clue.xpValue ?? 5;
    profile.xp += xpAwarded;
  }

  // Auto-unlock any location gated strictly on this clue
  const unlockedLocStore = (profile.unlockedLocationsByCase ??= {});
  const unlockedLocs = (unlockedLocStore[caseId] ??= []);
  const newlyUnlockedLocations: string[] = [];
  for (const loc of caseDef.locations ?? []) {
    if (
      loc.unlockRequiresClueId === clueId &&
      !loc.unlockRequiresPuzzleId &&
      !unlockedLocs.includes(loc.id)
    ) {
      unlockedLocs.push(loc.id);
      newlyUnlockedLocations.push(loc.id);
    }
  }

  return {
    ok: true,
    message: nextState === 'located' ? `Located: ${clue.title}` : `Discovered: ${clue.title}`,
    newState: nextState,
    xpAwarded,
    clue,
    unlockedLocationIds: newlyUnlockedLocations,
  };
}

export interface PuzzleSolveOutcome {
  ok: boolean;
  solved: boolean;
  alreadySolved?: boolean;
  errorCode?: 'PUZZLE_NOT_FOUND' | 'PUZZLE_LOCKED' | 'TOOL_REQUIRED' | 'INCORRECT_SOLUTION';
  message: string;
  rewardMessage?: string;
  xpAwarded: number;
  rewardClueId?: string;
  unlockedLocationId?: string;
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

export function applyPuzzleSolve(params: {
  caseDef: CaseDefinition;
  profile: PlayerProfile;
  allCases: readonly CaseDefinition[];
  puzzleId: string;
  selection?: string[];
  orderedIds?: string[];
  choice?: string;
}): PuzzleSolveOutcome {
  const { caseDef, profile, allCases, puzzleId, selection, orderedIds, choice } = params;
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const puzzle = caseDef.puzzles?.find((p) => p.id === puzzleId);

  if (!puzzle) {
    return {
      ok: false,
      solved: false,
      errorCode: 'PUZZLE_NOT_FOUND',
      message: 'Puzzle not found in this case.',
      xpAwarded: 0,
    };
  }

  const solvedStore = (profile.solvedPuzzlesByCase ??= {});
  const solvedList = (solvedStore[caseId] ??= []);
  if (solvedList.includes(puzzleId)) {
    return {
      ok: true,
      solved: true,
      alreadySolved: true,
      message: 'Already solved.',
      rewardMessage: puzzle.rewardMessage,
      xpAwarded: 0,
      rewardClueId: puzzle.rewardClueId,
      unlockedLocationId: puzzle.unlocksLocationId,
    };
  }

  const clueMap = (profile.discoveredCluesByCase ??= {});
  const caseClues = (clueMap[caseId] ??= {});
  if (!isPuzzleUnlockedForProfile(puzzle, caseClues)) {
    return {
      ok: false,
      solved: false,
      errorCode: 'PUZZLE_LOCKED',
      message: 'Locate the prerequisite clues before attempting this analysis.',
      xpAwarded: 0,
    };
  }

  if (puzzle.requiredTool) {
    const tools = new Set<DetectiveToolId>(getEffectiveUnlockedTools(profile, allCases));
    if (!tools.has(puzzle.requiredTool)) {
      return {
        ok: false,
        solved: false,
        errorCode: 'TOOL_REQUIRED',
        message: `Requires ${puzzle.requiredTool.replace(/_/g, ' ')}.`,
        xpAwarded: 0,
      };
    }
  }

  let matched = false;
  if (puzzle.type === 'locked_container' || puzzle.type === 'fingerprint_match') {
    if (puzzle.expectedChoice && typeof choice === 'string') {
      matched = normalizeToken(choice) === normalizeToken(puzzle.expectedChoice);
    }
  } else if (puzzle.type === 'torn_document' || puzzle.type === 'timeline_order') {
    if (puzzle.expectedOrder && Array.isArray(orderedIds)) {
      matched =
        orderedIds.length === puzzle.expectedOrder.length &&
        orderedIds.every((id, i) => normalizeToken(id) === normalizeToken(puzzle.expectedOrder![i]));
    }
  } else if (
    puzzle.type === 'record_diff' ||
    puzzle.type === 'photo_diff' ||
    puzzle.type === 'audio_signal'
  ) {
    if (puzzle.expectedSelection && Array.isArray(selection)) {
      const expected = [...new Set(puzzle.expectedSelection.map(normalizeToken))].sort();
      const got = [...new Set(selection.map(normalizeToken))].sort();
      matched =
        expected.length === got.length && expected.every((val, idx) => val === got[idx]);
    }
  }

  if (!matched) {
    return {
      ok: false,
      solved: false,
      errorCode: 'INCORRECT_SOLUTION',
      message: 'That does not align with the evidence yet. Re-examine the details and try again.',
      xpAwarded: 0,
    };
  }

  // Mark solved & grant idempotent reward XP
  solvedList.push(puzzleId);
  const rewardedStore = (profile.rewardedPuzzleIdsByCase ??= {});
  const rewardedList = (rewardedStore[caseId] ??= []);
  let xpAwarded = 0;
  if (!rewardedList.includes(puzzleId)) {
    rewardedList.push(puzzleId);
    xpAwarded = puzzle.xpValue ?? 20;
    profile.xp += xpAwarded;
  }

  if (puzzle.rewardClueId) {
    caseClues[puzzle.rewardClueId] = advanceClueState(caseClues[puzzle.rewardClueId], 'analysed');
    const clueRewarded = (profile.rewardedClueIdsByCase ??= {});
    const clueList = (clueRewarded[caseId] ??= []);
    if (!clueList.includes(puzzle.rewardClueId)) {
      clueList.push(puzzle.rewardClueId);
    }
  }

  if (puzzle.unlocksLocationId) {
    const locStore = (profile.unlockedLocationsByCase ??= {});
    const locList = (locStore[caseId] ??= []);
    if (!locList.includes(puzzle.unlocksLocationId)) {
      locList.push(puzzle.unlocksLocationId);
    }
  }

  return {
    ok: true,
    solved: true,
    message: 'Analysis verified.',
    rewardMessage: puzzle.rewardMessage,
    xpAwarded,
    rewardClueId: puzzle.rewardClueId,
    unlockedLocationId: puzzle.unlocksLocationId,
  };
}

export interface ClueCombineOutcome {
  ok: boolean;
  alreadyCombined?: boolean;
  errorCode?: 'CLUES_NOT_DISCOVERED' | 'NO_MATCH';
  message: string;
  combination?: PublicCombinationState;
  xpAwarded: number;
}

export function applyClueCombination(params: {
  caseDef: CaseDefinition;
  profile: PlayerProfile;
  clueA: string;
  clueB: string;
}): ClueCombineOutcome {
  const { caseDef, profile, clueA, clueB } = params;
  if (clueA === clueB) {
    return { ok: false, errorCode: 'NO_MATCH', message: 'Select two distinct clues to compare.', xpAwarded: 0 };
  }

  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const clueMap = (profile.discoveredCluesByCase ??= {});
  const caseClues = (clueMap[caseId] ??= {});

  if (
    !isClueRevealed(caseClues[clueA] ?? 'undiscovered') ||
    !isClueRevealed(caseClues[clueB] ?? 'undiscovered')
  ) {
    return {
      ok: false,
      errorCode: 'CLUES_NOT_DISCOVERED',
      message: 'Discover and inspect both clues before combining them.',
      xpAwarded: 0,
    };
  }

  const pair = [clueA, clueB].sort().join('::');
  const recipe = (caseDef.combinations ?? []).find(
    (r) => [...r.clueIds].sort().join('::') === pair,
  );
  if (!recipe) {
    return {
      ok: false,
      errorCode: 'NO_MATCH',
      message: 'These two clues do not form a direct contradiction or deduction link.',
      xpAwarded: 0,
    };
  }

  const comboStore = (profile.completedCombinationsByCase ??= {});
  const comboList = (comboStore[caseId] ??= []);
  const alreadyCombined = comboList.includes(recipe.id);

  let xpAwarded = 0;
  if (!alreadyCombined) {
    comboList.push(recipe.id);
    xpAwarded = recipe.xpValue ?? 15;
    profile.xp += xpAwarded;
    caseClues[clueA] = advanceClueState(caseClues[clueA], 'connected');
    caseClues[clueB] = advanceClueState(caseClues[clueB], 'connected');
    if (recipe.resultClueId) {
      caseClues[recipe.resultClueId] = advanceClueState(caseClues[recipe.resultClueId], 'analysed');
    }
  }

  return {
    ok: true,
    alreadyCombined,
    message: alreadyCombined ? 'Connection already recorded.' : `Connection verified: ${recipe.resultTitle}`,
    combination: {
      id: recipe.id,
      clueIds: recipe.clueIds,
      resultClueId: recipe.resultClueId,
      resultTitle: recipe.resultTitle,
      resultDetail: recipe.resultDetail,
      linkedStatementIds: recipe.linkedStatementIds,
    },
    xpAwarded,
  };
}
