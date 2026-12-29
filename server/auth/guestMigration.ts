import { DEFAULT_CASE_ID } from '../game/caseLoader.js';
import { DEFAULT_TOOLS, compareClueState } from '../game/investigationEngine.js';
import type {
  CaseProgressRecord,
  ClueDiscoveryState,
  PlayerProfile,
} from '../types.js';

export interface GuestMigrationSummary {
  xpBefore: number;
  xpAfter: number;
  casesMerged: number;
  achievementsAdded: number;
  cluesAdvanced: number;
  puzzlesMerged: number;
  reboundSessionsCount: number;
}

function unionStrings<T extends string>(a: readonly T[] = [], b: readonly T[] = []): T[] {
  return Array.from(new Set<T>([...a, ...b]));
}

function mergeRecordOfStringArrays(
  base: Record<string, string[]> = {},
  incoming: Record<string, string[]> = {},
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const keys = new Set<string>([...Object.keys(base), ...Object.keys(incoming)]);
  for (const key of keys) {
    const merged = unionStrings(base[key], incoming[key]);
    if (merged.length > 0) {
      out[key] = merged;
    }
  }
  return out;
}

function mergeCaseProgress(
  base: Record<string, CaseProgressRecord> = {},
  incoming: Record<string, CaseProgressRecord> = {},
): { merged: Record<string, CaseProgressRecord>; casesMerged: number } {
  const merged: Record<string, CaseProgressRecord> = {};
  const keys = new Set<string>([...Object.keys(base), ...Object.keys(incoming)]);
  for (const caseId of keys) {
    const a = base[caseId];
    const b = incoming[caseId];
    if (a && !b) {
      merged[caseId] = structuredClone(a);
    } else if (!a && b) {
      merged[caseId] = structuredClone(b);
    } else if (a && b) {
      const earliestFirstClear =
        a.firstClearedAt && b.firstClearedAt
          ? a.firstClearedAt <= b.firstClearedAt
            ? a.firstClearedAt
            : b.firstClearedAt
          : a.firstClearedAt ?? b.firstClearedAt;
      merged[caseId] = {
        caseId: a.caseId,
        attempts: Math.max(a.attempts, b.attempts),
        completed: a.completed || b.completed,
        perfectCleared: a.perfectCleared || b.perfectCleared,
        bestScore: Math.max(a.bestScore, b.bestScore),
        bestLiesIdentified: Math.max(a.bestLiesIdentified, b.bestLiesIdentified),
        lastPlayedAt: a.lastPlayedAt >= b.lastPlayedAt ? a.lastPlayedAt : b.lastPlayedAt,
        ...(earliestFirstClear ? { firstClearedAt: earliestFirstClear } : {}),
      };
    }
  }
  return { merged, casesMerged: Object.keys(incoming).length };
}

function mergeCluesByCase(
  base: Record<string, Record<string, ClueDiscoveryState>> = {},
  incoming: Record<string, Record<string, ClueDiscoveryState>> = {},
): { merged: Record<string, Record<string, ClueDiscoveryState>>; cluesAdvanced: number } {
  const merged: Record<string, Record<string, ClueDiscoveryState>> = {};
  let cluesAdvanced = 0;
  const caseIds = new Set<string>([...Object.keys(base), ...Object.keys(incoming)]);

  for (const caseId of caseIds) {
    const out: Record<string, ClueDiscoveryState> = { ...(base[caseId] ?? {}) };
    const inc = incoming[caseId] ?? {};
    for (const [clueId, incState] of Object.entries(inc)) {
      const curr = out[clueId] ?? 'undiscovered';
      if (compareClueState(incState, curr) > 0) {
        out[clueId] = incState;
        cluesAdvanced += 1;
      }
    }
    if (Object.keys(out).length > 0) {
      merged[caseId] = out;
    }
  }

  return { merged, cluesAdvanced };
}

/**
 * Conservative, anti-farming pure merge from a guest PlayerProfile into an
 * authenticated account's PlayerProfile.
 *
 * Uses MAX (never naive sum) on XP, inventory tokens, and best scores so creating
 * repeated guest cookies cannot farm XP or consumable tokens.
 */
export function mergeGuestProfileIntoAccount(
  accountProfile: PlayerProfile,
  guestProfile: PlayerProfile,
): { merged: PlayerProfile; summary: GuestMigrationSummary } {
  const xpBefore = accountProfile.xp;
  const xpAfter = Math.max(accountProfile.xp, guestProfile.xp);

  const prevAchCount = accountProfile.achievements.length;
  const achievements = unionStrings(accountProfile.achievements, guestProfile.achievements);

  const { merged: caseProgress, casesMerged } = mergeCaseProgress(
    accountProfile.caseProgress,
    guestProfile.caseProgress,
  );
  const { merged: discoveredCluesByCase, cluesAdvanced } = mergeCluesByCase(
    accountProfile.discoveredCluesByCase,
    guestProfile.discoveredCluesByCase,
  );
  const solvedPuzzlesByCase = mergeRecordOfStringArrays(
    accountProfile.solvedPuzzlesByCase,
    guestProfile.solvedPuzzlesByCase,
  );
  const prevPuzzles = Object.values(accountProfile.solvedPuzzlesByCase ?? {}).reduce(
    (sum, list) => sum + list.length,
    0,
  );
  const nextPuzzles = Object.values(solvedPuzzlesByCase).reduce((sum, list) => sum + list.length, 0);

  const merged: PlayerProfile = {
    tokenHash: accountProfile.tokenHash,
    createdAt:
      accountProfile.createdAt <= guestProfile.createdAt
        ? accountProfile.createdAt
        : guestProfile.createdAt,
    updatedAt: new Date().toISOString(),
    xp: xpAfter,
    inventory: {
      hintTokens: Math.max(accountProfile.inventory.hintTokens, guestProfile.inventory.hintTokens),
      scannerCharges: Math.max(
        accountProfile.inventory.scannerCharges,
        guestProfile.inventory.scannerCharges,
      ),
      retryTokens: Math.max(accountProfile.inventory.retryTokens, guestProfile.inventory.retryTokens),
    },
    unlockedCaseIds: unionStrings(
      [DEFAULT_CASE_ID, ...accountProfile.unlockedCaseIds],
      guestProfile.unlockedCaseIds,
    ),
    caseProgress,
    firstClearCaseIds: unionStrings(accountProfile.firstClearCaseIds, guestProfile.firstClearCaseIds),
    firstPerfectCaseIds: unionStrings(
      accountProfile.firstPerfectCaseIds,
      guestProfile.firstPerfectCaseIds,
    ),
    claimedSessionIds: unionStrings(accountProfile.claimedSessionIds, guestProfile.claimedSessionIds),
    achievements,
    unlockedTools: unionStrings(
      [...DEFAULT_TOOLS, ...(accountProfile.unlockedTools ?? [])],
      guestProfile.unlockedTools ?? [],
    ),
    discoveredCluesByCase,
    inspectedHotspotsByCase: mergeRecordOfStringArrays(
      accountProfile.inspectedHotspotsByCase,
      guestProfile.inspectedHotspotsByCase,
    ),
    visitedLocationsByCase: mergeRecordOfStringArrays(
      accountProfile.visitedLocationsByCase,
      guestProfile.visitedLocationsByCase,
    ),
    unlockedLocationsByCase: mergeRecordOfStringArrays(
      accountProfile.unlockedLocationsByCase,
      guestProfile.unlockedLocationsByCase,
    ),
    solvedPuzzlesByCase,
    completedCombinationsByCase: mergeRecordOfStringArrays(
      accountProfile.completedCombinationsByCase,
      guestProfile.completedCombinationsByCase,
    ),
    rewardedClueIdsByCase: mergeRecordOfStringArrays(
      accountProfile.rewardedClueIdsByCase,
      guestProfile.rewardedClueIdsByCase,
    ),
    rewardedPuzzleIdsByCase: mergeRecordOfStringArrays(
      accountProfile.rewardedPuzzleIdsByCase,
      guestProfile.rewardedPuzzleIdsByCase,
    ),
  };

  return {
    merged,
    summary: {
      xpBefore,
      xpAfter,
      casesMerged,
      achievementsAdded: Math.max(0, achievements.length - prevAchCount),
      cluesAdvanced,
      puzzlesMerged: Math.max(0, nextPuzzles - prevPuzzles),
      reboundSessionsCount: 0,
    },
  };
}
