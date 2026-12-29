import crypto from 'node:crypto';
import { config } from '../config.js';
import type {
  AchievementDefinition,
  AchievementId,
  CareerRankInfo,
  CaseDefinition,
  CaseId,
  DifficultyLevel,
  GameSession,
  PlayerProfile,
  PublicPlayerProfile,
  RewardGrantSummary,
  RewardInventory,
} from '../types.js';
import { DEFAULT_CASE_ID, loadCampaignCases } from './caseLoader.js';
import {
  DEFAULT_TOOLS,
  TOOL_UNLOCK_BY_CLEAR_CASE,
  applyClueCombination,
  applyClueDiscovery,
  applyHotspotInspect,
  applyPuzzleSolve,
  buildInvestigationSnapshot,
  getEffectiveUnlockedTools,
  isClueRevealed,
} from './investigationEngine.js';
import { createProfileRepository } from '../repositories/createProfileRepository.js';
import type { SessionRepository } from '../repositories/sessionRepository.js';
import { PostgresProfileRepository } from '../repositories/postgresProfileRepository.js';
import { PostgresSessionRepository } from '../repositories/postgresSessionRepository.js';
import { SqliteProfileRepository } from '../repositories/sqliteProfileRepository.js';
import { SqliteSessionRepository } from '../repositories/sqliteSessionRepository.js';
import type { ManagedProfileRepository } from '../repositories/types.js';
import type { ProfileRepository } from './profileRepository.js';

export class InsufficientTokensError extends Error {
  public readonly tokenKind: 'hint' | 'scanner' | 'retry';

  constructor(tokenKind: 'hint' | 'scanner' | 'retry', message: string) {
    super(message);
    this.name = 'InsufficientTokensError';
    this.tokenKind = tokenKind;
  }
}

export const ACHIEVEMENT_DEFINITIONS: readonly AchievementDefinition[] = [
  {
    id: 'first_case_closed',
    title: 'First Case Closed',
    description: 'Successfully complete your first investigation (at least 2 of 3 lies exposed).',
  },
  {
    id: 'perfect_case',
    title: 'Flawless Deduction',
    description: 'Achieve a perfect 60/60 verdict on any campaign case.',
  },
  {
    id: 'evidence_specialist',
    title: 'Evidence Specialist',
    description: 'Earn all 3 supporting evidence proof bonuses in a single investigation.',
  },
  {
    id: 'master_interrogator',
    title: 'Master Interrogator',
    description: 'Question every witness in a case and solve the investigation successfully.',
  },
  {
    id: 'no_hint_clear',
    title: 'Pure Instinct',
    description: 'Complete an investigation successfully without consuming any Hint Tokens.',
  },
  {
    id: 'clue_hunter',
    title: 'Forensic Eye',
    description: 'Discover and inspect at least 4 physical clues across crime scene rooms in a case.',
  },
  {
    id: 'master_puzzler',
    title: 'Clockwork Mind',
    description: 'Solve an investigative analysis puzzle to break open a hidden record or mechanism.',
  },
  {
    id: 'campaign_complete',
    title: 'The Seventh Seal',
    description: 'Complete all seven campaign investigations and expose the narrator’s archive.',
  },
];

/**
 * Campaign Career XP Rank Ladder.
 * Deliberately distinct from V1's single-case score ranks
 * (Observer of Records → Chief Archival Detective) so players never confuse the two.
 */
const CAREER_RANK_LADDER: ReadonlyArray<{ level: number; title: string; minXp: number }> = [
  { level: 1, title: 'Rookie Detective', minXp: 0 },
  { level: 2, title: 'Field Operative', minXp: 150 },
  { level: 3, title: 'Case Specialist', minXp: 350 },
  { level: 4, title: 'Senior Archivist', minXp: 650 },
  { level: 5, title: 'Grandmaster of the Archive', minXp: 1050 },
  { level: 6, title: 'Chief Chronicler', minXp: 1850 },
];

export const DIFFICULTY_XP_BONUS: Record<DifficultyLevel, number> = {
  Easy: 40,
  Medium: 75,
  Hard: 110,
  Expert: 160,
  Master: 210,
  Final: 280,
};

let activeRepository: ProfileRepository | null = null;

/**
 * Allows replacing the ProfileRepository (for tests or a future PostgreSQL adapter).
 */
export function setProfileRepository(repo: ProfileRepository): void {
  activeRepository = repo;
}

export function resetProfileRepositoryForTest(): void {
  activeRepository = null;
}

export function peekProfileRepository(): ProfileRepository | null {
  return activeRepository;
}

export function getProfileRepository(): ProfileRepository {
  if (!activeRepository) {
    activeRepository = createProfileRepository();
  }
  return activeRepository;
}

export function getActiveDbProvider(): 'sqlite' | 'json' | 'postgres' {
  const repo = activeRepository as Partial<ManagedProfileRepository> | null;
  if (repo?.provider) return repo.provider;
  return config.dbProvider;
}

export function closeProfileRepository(): void {
  const repo = activeRepository as Partial<ManagedProfileRepository> | null;
  if (repo?.close) {
    repo.close();
  }
}

export function createRawPlayerToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashPlayerToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const value = decodeURIComponent(part.slice(idx + 1).trim());
      return value || null;
    }
  }
  return null;
}

export function buildProfileCookieHeader(rawToken: string, isSecure: boolean): string {
  const attrs = [
    `${config.profileCookieName}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${60 * 60 * 24 * 180}`,
  ];
  if (isSecure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function createInitialProfile(tokenHash: string): PlayerProfile {
  const now = new Date().toISOString();
  return {
    tokenHash,
    createdAt: now,
    updatedAt: now,
    xp: 0,
    inventory: {
      hintTokens: config.startingHintTokens,
      scannerCharges: config.startingScannerCharges,
      retryTokens: config.startingRetryTokens,
    },
    unlockedCaseIds: [DEFAULT_CASE_ID],
    caseProgress: {},
    firstClearCaseIds: [],
    firstPerfectCaseIds: [],
    claimedSessionIds: [],
    achievements: [],
    unlockedTools: [...DEFAULT_TOOLS],
    discoveredCluesByCase: {},
    inspectedHotspotsByCase: {},
    visitedLocationsByCase: {},
    unlockedLocationsByCase: {},
    solvedPuzzlesByCase: {},
    completedCombinationsByCase: {},
    rewardedClueIdsByCase: {},
    rewardedPuzzleIdsByCase: {},
  };
}

export function computeCareerRank(xp: number): CareerRankInfo {
  let current = CAREER_RANK_LADDER[0];
  let nextTier: (typeof CAREER_RANK_LADDER)[number] | null = null;

  for (let i = 0; i < CAREER_RANK_LADDER.length; i += 1) {
    if (xp >= CAREER_RANK_LADDER[i].minXp) {
      current = CAREER_RANK_LADDER[i];
      nextTier = CAREER_RANK_LADDER[i + 1] ?? null;
    }
  }

  if (!nextTier) {
    return {
      title: current.title,
      level: current.level,
      currentXp: xp,
      nextRankXp: null,
      progressPercent: 100,
    };
  }

  const span = nextTier.minXp - current.minXp;
  const gained = Math.max(0, xp - current.minXp);
  return {
    title: current.title,
    level: current.level,
    currentXp: xp,
    nextRankXp: nextTier.minXp,
    progressPercent: Math.min(100, Math.round((gained / span) * 100)),
  };
}

export function toPublicProfile(profile: PlayerProfile): PublicPlayerProfile {
  const unlockedSet = new Set<CaseId>(profile.unlockedCaseIds);
  unlockedSet.add(DEFAULT_CASE_ID);
  const ownedAchievements = new Set<AchievementId>(profile.achievements);
  const allCases = loadCampaignCases();

  return {
    xp: profile.xp,
    careerRank: computeCareerRank(profile.xp),
    inventory: { ...profile.inventory },
    unlockedCaseIds: Array.from(unlockedSet),
    completedCaseIds: [...profile.firstClearCaseIds],
    perfectCaseIds: [...profile.firstPerfectCaseIds],
    unlockedTools: getEffectiveUnlockedTools(profile, allCases),
    achievements: ACHIEVEMENT_DEFINITIONS.map((def) => ({
      ...def,
      unlocked: ownedAchievements.has(def.id),
    })),
    totalCasesCompleted: profile.firstClearCaseIds.length,
  };
}

export async function getOrCreateProfile(tokenHash: string): Promise<PlayerProfile> {
  return getProfileRepository().getOrCreateByTokenHash(tokenHash, () => createInitialProfile(tokenHash));
}

export async function recordCaseAttempt(tokenHash: string, caseId: CaseId): Promise<PlayerProfile> {
  return getProfileRepository().withProfileLock<PlayerProfile>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => {
      const now = new Date().toISOString();
      const existing = profile.caseProgress[caseId] ?? {
        caseId,
        attempts: 0,
        completed: false,
        perfectCleared: false,
        bestScore: 0,
        bestLiesIdentified: 0,
        lastPlayedAt: now,
      };
      existing.attempts += 1;
      existing.lastPlayedAt = now;
      profile.caseProgress[caseId] = existing;
      return { result: structuredClone(profile), persist: true };
    },
  );
}

export async function consumeHintToken(tokenHash: string): Promise<RewardInventory> {
  return getProfileRepository().withProfileLock<RewardInventory>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => {
      if (profile.inventory.hintTokens <= 0) {
        throw new InsufficientTokensError(
          'hint',
          'No Hint Tokens remaining. Complete a case to earn more.',
        );
      }
      profile.inventory.hintTokens -= 1;
      return { result: { ...profile.inventory }, persist: true };
    },
  );
}

export async function consumeScannerCharge(tokenHash: string): Promise<RewardInventory> {
  return getProfileRepository().withProfileLock<RewardInventory>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => {
      if (profile.inventory.scannerCharges <= 0) {
        throw new InsufficientTokensError(
          'scanner',
          'No Evidence Scanner charges remaining. Complete a case to recharge.',
        );
      }
      profile.inventory.scannerCharges -= 1;
      return { result: { ...profile.inventory }, persist: true };
    },
  );
}

export async function consumeRetryToken(tokenHash: string): Promise<RewardInventory> {
  return getProfileRepository().withProfileLock<RewardInventory>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => {
      if (profile.inventory.retryTokens <= 0) {
        throw new InsufficientTokensError(
          'retry',
          'No Interrogation Retry tokens remaining. Complete a case to earn more.',
        );
      }
      profile.inventory.retryTokens -= 1;
      return { result: { ...profile.inventory }, persist: true };
    },
  );
}

function emptyInventory(): RewardInventory {
  return { hintTokens: 0, scannerCharges: 0, retryTokens: 0 };
}

/**
 * Authoritative, concurrency-safe, idempotent reward awarding.
 * - Incomplete sessions (phase === 'investigating' or !score) are rejected.
 * - Duplicate session claims return alreadyClaimed: true without granting rewards twice.
 * - First-clear bonuses, first-perfect bonus, and unlocks are granted strictly ONCE per case.
 * - Passing replay clears grant reduced completion XP (score * 0.5) once per session.
 */
export async function grantInvestigationRewards(params: {
  tokenHash: string;
  session: GameSession;
  caseDef: CaseDefinition;
  sessionRepo?: SessionRepository;
}): Promise<RewardGrantSummary> {
  const { tokenHash, session, caseDef, sessionRepo } = params;
  if (!session.score || session.phase === 'investigating') {
    throw new Error('Cannot award rewards before formal accusation is completed.');
  }

  const score = session.score;
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const difficulty: DifficultyLevel = caseDef.difficulty ?? 'Easy';
  const passed = score.liesIdentified >= config.passMinLies;
  const isPerfect = score.totalScore === score.maxPossibleScore && score.maxPossibleScore === 60;
  const allWitnessesQuestioned = caseDef.witnesses.every((w) =>
    (session.interrogationHistory[w.id] ?? []).some((m) => m.sender === 'detective'),
  );

  const computeGrant = (profile: PlayerProfile, alreadyClaimedOnSession: boolean) => {
    if (alreadyClaimedOnSession || profile.claimedSessionIds.includes(session.sessionId)) {
      return {
        persist: false,
        result: {
          alreadyClaimed: true,
          passed,
          firstClear: false,
          firstPerfect: false,
          xpEarned: 0,
          difficultyBonusXp: 0,
          firstClearBonusXp: 0,
          noHintBonusXp: 0,
          perfectBonusXp: 0,
          tokensEarned: emptyInventory(),
          newlyUnlockedCaseIds: [],
          newlyUnlockedAchievements: [],
          updatedProfile: toPublicProfile(profile),
        },
      };
    }

    const now = new Date().toISOString();
    const progress = profile.caseProgress[caseId] ?? {
      caseId,
      attempts: 1,
      completed: false,
      perfectCleared: false,
      bestScore: 0,
      bestLiesIdentified: 0,
      lastPlayedAt: now,
    };
    progress.bestScore = Math.max(progress.bestScore, score.totalScore);
    progress.bestLiesIdentified = Math.max(progress.bestLiesIdentified, score.liesIdentified);
    progress.lastPlayedAt = now;

    let firstClear = false;
    let firstPerfect = false;
    let xpEarned = 0;
    let difficultyBonusXp = 0;
    let firstClearBonusXp = 0;
    let noHintBonusXp = 0;
    let perfectBonusXp = 0;
    const tokensEarned: RewardInventory = emptyInventory();
    const newlyUnlockedCaseIds: CaseId[] = [];
    const newlyUnlockedTools: Array<import('../types.js').DetectiveToolId> = [];
    const newlyUnlockedAchievements: AchievementDefinition[] = [];

    if (passed) {
      progress.completed = true;
      if (isPerfect) {
        progress.perfectCleared = true;
      }

      firstClear = !profile.firstClearCaseIds.includes(caseId);
      firstPerfect = isPerfect && !profile.firstPerfectCaseIds.includes(caseId);

      if (firstClear) {
        profile.firstClearCaseIds.push(caseId);
        progress.firstClearedAt = now;

        difficultyBonusXp = DIFFICULTY_XP_BONUS[difficulty];
        firstClearBonusXp = 50;
        noHintBonusXp = session.hintsUsed === 0 ? 30 : 0;
        xpEarned = score.totalScore * 2 + difficultyBonusXp + firstClearBonusXp + noHintBonusXp;

        tokensEarned.hintTokens += 1;
        tokensEarned.scannerCharges += 1;
        tokensEarned.retryTokens += 1;
      } else {
        // Reduced replay XP once per valid finished session; never farms first-clear bonuses.
        xpEarned = Math.round(score.totalScore * 0.5);
      }

      if (firstPerfect) {
        profile.firstPerfectCaseIds.push(caseId);
        perfectBonusXp = 40;
        xpEarned += perfectBonusXp;
        tokensEarned.hintTokens += 1;
      }

      profile.xp += xpEarned;
      profile.inventory.hintTokens += tokensEarned.hintTokens;
      profile.inventory.scannerCharges += tokensEarned.scannerCharges;
      profile.inventory.retryTokens += tokensEarned.retryTokens;

      const allCases = loadCampaignCases();
      for (const candidate of allCases) {
        const candId = candidate.caseId!;
        if (
          candidate.unlockRequiresCaseId === caseId &&
          !profile.unlockedCaseIds.includes(candId)
        ) {
          profile.unlockedCaseIds.push(candId);
          newlyUnlockedCaseIds.push(candId);
        }
      }

      const currentTools = new Set(profile.unlockedTools ?? DEFAULT_TOOLS);
      const toolRewards = TOOL_UNLOCK_BY_CLEAR_CASE[caseId] ?? [];
      for (const tool of toolRewards) {
        if (!currentTools.has(tool)) {
          currentTools.add(tool);
          newlyUnlockedTools.push(tool);
        }
      }
      profile.unlockedTools = Array.from(currentTools);

      const earnAchievement = (id: AchievementId) => {
        if (profile.achievements.includes(id)) return;
        const def = ACHIEVEMENT_DEFINITIONS.find((a) => a.id === id);
        if (!def) return;
        profile.achievements.push(id);
        newlyUnlockedAchievements.push(def);
      };

      earnAchievement('first_case_closed');
      if (isPerfect) earnAchievement('perfect_case');
      if (score.evidenceBonusesEarned === 3) earnAchievement('evidence_specialist');
      if (allWitnessesQuestioned) earnAchievement('master_interrogator');
      if (session.hintsUsed === 0) earnAchievement('no_hint_clear');
      if (allCases.length >= 7 && profile.firstClearCaseIds.length >= allCases.length) {
        earnAchievement('campaign_complete');
      }
    }

    profile.caseProgress[caseId] = progress;
    profile.claimedSessionIds.push(session.sessionId);

    return {
      persist: true,
      result: {
        alreadyClaimed: false,
        passed,
        firstClear,
        firstPerfect,
        xpEarned,
        difficultyBonusXp,
        firstClearBonusXp,
        noHintBonusXp,
        perfectBonusXp,
        tokensEarned,
        newlyUnlockedCaseIds,
        newlyUnlockedTools,
        newlyUnlockedAchievements,
        updatedProfile: toPublicProfile(profile),
      },
    };
  };

  const repo = getProfileRepository();

  // Single-transaction atomic claim + reward write when both repos share one SQLite handle.
  if (
    repo instanceof SqliteProfileRepository &&
    sessionRepo instanceof SqliteSessionRepository &&
    repo.getDatabaseHandle() === sessionRepo.getDatabaseHandle() &&
    session.sessionId
  ) {
    return repo.withProfileLockAtomic<RewardGrantSummary>(
      tokenHash,
      () => createInitialProfile(tokenHash),
      (profile) => {
        const claim = sessionRepo.tryClaimRewardInActiveTx(session.sessionId, tokenHash);
        return computeGrant(profile, !claim.claimed);
      },
    );
  }

  // Single-transaction atomic claim + reward write when both repos share one PostgreSQL pool.
  if (
    repo instanceof PostgresProfileRepository &&
    sessionRepo instanceof PostgresSessionRepository &&
    repo.getPool() === sessionRepo.getPool() &&
    session.sessionId
  ) {
    return repo.runInTransaction<RewardGrantSummary>(async (client) => {
      let profile = await repo.readProfileInClient(client, tokenHash, true);
      if (!profile) {
        profile = createInitialProfile(tokenHash);
        await repo.writeProfileInClient(client, profile);
      }
      const working = structuredClone(profile);
      const claim = await sessionRepo.tryClaimRewardInActiveTx(
        client,
        session.sessionId,
        tokenHash,
      );
      const { result, persist } = computeGrant(working, !claim.claimed);
      if (persist) {
        await repo.writeProfileInClient(client, working);
      }
      return result;
    });
  }

  // Fallback for separate repos (e.g. JSON mode): claim session lock first, then persist profile.
  let alreadyClaimedOnSession = false;
  if (sessionRepo && session.sessionId) {
    const claim = await sessionRepo.tryClaimReward(session.sessionId, tokenHash);
    alreadyClaimedOnSession = !claim.claimed;
  }

  return repo.withProfileLock<RewardGrantSummary>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => computeGrant(profile, alreadyClaimedOnSession),
  );
}

export type LocationVisitResult =
  | { ok: false; status: number; error: string; message: string }
  | { ok: true; snapshot: import('../types.js').InvestigationStateSnapshot; profile: PublicPlayerProfile };

export type ClueDiscoverResult =
  | { ok: false; errorCode?: string; message: string }
  | {
      ok: true;
      message: string;
      newState?: import('../types.js').ClueDiscoveryState;
      xpAwarded: number;
      revealDetail?: string;
      unlockedLocationIds: string[];
      newlyUnlockedAchievements: AchievementDefinition[];
      snapshot: import('../types.js').InvestigationStateSnapshot;
      profile: PublicPlayerProfile;
    };

export type ClueCombineResult =
  | { ok: false; errorCode?: string; message: string }
  | {
      ok: true;
      alreadyCombined: boolean;
      message: string;
      xpAwarded: number;
      combination?: import('../types.js').PublicCombinationState;
      snapshot: import('../types.js').InvestigationStateSnapshot;
      profile: PublicPlayerProfile;
    };

export async function recordLocationVisit(params: {
  tokenHash: string;
  caseDef: CaseDefinition;
  locationId: string;
}): Promise<LocationVisitResult> {
  const { tokenHash, caseDef, locationId } = params;
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;
  const loc = caseDef.locations?.find((l) => l.id === locationId);
  if (!loc) {
    return { ok: false, status: 404, error: 'LOCATION_NOT_FOUND', message: 'Location not found in this case.' };
  }

  return getProfileRepository().withProfileLock<LocationVisitResult>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => {
      const allCases = loadCampaignCases();
      const snapBefore = buildInvestigationSnapshot(caseDef, profile, allCases);
      if (!snapBefore.unlockedLocationIds.includes(locationId)) {
        return {
          persist: false,
          result: {
            ok: false,
            status: 403,
            error: 'LOCATION_LOCKED',
            message: 'This room is sealed. Discover the required key or solve its lock first.',
          },
        };
      }
      const visitStore = (profile.visitedLocationsByCase ??= {});
      const list = (visitStore[caseId] ??= []);
      const changed = !list.includes(locationId);
      if (changed) {
        list.push(locationId);
      }
      const snapshot = buildInvestigationSnapshot(caseDef, profile, allCases);
      return {
        persist: changed,
        result: {
          ok: true,
          snapshot,
          profile: toPublicProfile(profile),
        },
      };
    },
  );
}

export async function discoverClueForProfile(params: {
  tokenHash: string;
  caseDef: CaseDefinition;
  clueId: string;
  toolId?: import('../types.js').DetectiveToolId;
  desiredState?: import('../types.js').ClueDiscoveryState;
}): Promise<ClueDiscoverResult> {
  const { tokenHash, caseDef, clueId, toolId, desiredState } = params;
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;

  return getProfileRepository().withProfileLock<ClueDiscoverResult>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => {
      const allCases = loadCampaignCases();
      const outcome = applyClueDiscovery({
        caseDef,
        profile,
        allCases,
        clueId,
        toolId,
        desiredState,
      });
      if (!outcome.ok) {
        return {
          persist: false,
          result: {
            ok: false,
            errorCode: outcome.errorCode,
            message: outcome.message,
          },
        };
      }

      // Check clue_hunter achievement (4+ inspected clues in one case)
      const revealedCount = Object.values(profile.discoveredCluesByCase?.[caseId] ?? {}).filter(
        (st) => st !== 'undiscovered' && st !== 'located',
      ).length;
      const newlyUnlockedAchievements: AchievementDefinition[] = [];
      if (revealedCount >= 4 && !profile.achievements.includes('clue_hunter')) {
        const def = ACHIEVEMENT_DEFINITIONS.find((a) => a.id === 'clue_hunter');
        if (def) {
          profile.achievements.push('clue_hunter');
          newlyUnlockedAchievements.push(def);
        }
      }

      const snapshot = buildInvestigationSnapshot(caseDef, profile, allCases);
      return {
        persist: true,
        result: {
          ok: true,
          message: outcome.message,
          newState: outcome.newState,
          xpAwarded: outcome.xpAwarded,
          revealDetail:
            outcome.newState && isClueRevealed(outcome.newState)
              ? outcome.clue?.revealDetail
              : undefined,
          unlockedLocationIds: outcome.unlockedLocationIds,
          newlyUnlockedAchievements,
          snapshot,
          profile: toPublicProfile(profile),
        },
      };
    },
  );
}

export type HotspotInspectResult =
  | { ok: false; errorCode?: string; message: string }
  | {
      ok: true;
      message: string;
      hotspotId: string;
      hiddenDetail?: string;
      linkedEvidenceId?: string;
      xpAwarded: number;
      unlockedLocationIds: string[];
      grantedClueId?: string;
      newClueState?: import('../types.js').ClueDiscoveryState;
      newlyUnlockedAchievements: AchievementDefinition[];
      snapshot: import('../types.js').InvestigationStateSnapshot;
      profile: PublicPlayerProfile;
    };

export async function inspectHotspotForProfile(params: {
  tokenHash: string;
  caseDef: CaseDefinition;
  hotspotId: string;
  toolId?: import('../types.js').DetectiveToolId;
}): Promise<HotspotInspectResult> {
  const { tokenHash, caseDef, hotspotId, toolId } = params;
  const caseId = caseDef.caseId ?? `case_${caseDef.caseNumber}`;

  return getProfileRepository().withProfileLock<HotspotInspectResult>(
    tokenHash,
    () => createInitialProfile(tokenHash),
    (profile) => {
      const allCases = loadCampaignCases();
      const outcome = applyHotspotInspect({
        caseDef,
        profile,
        allCases,
        hotspotId,
        toolId,
      });
      if (!outcome.ok) {
        return {
          persist: false,
          result: {
            ok: false,
            errorCode: outcome.errorCode,
            message: outcome.message,
          },
        };
      }

      const revealedCount = Object.values(profile.discoveredCluesByCase?.[caseId] ?? {}).filter(
        (st) => st !== 'undiscovered' && st !== 'located',
      ).length;
      const newlyUnlockedAchievements: AchievementDefinition[] = [];
      if (revealedCount >= 4 && !profile.achievements.includes('clue_hunter')) {
        const def = ACHIEVEMENT_DEFINITIONS.find((a) => a.id === 'clue_hunter');
        if (def) {
          profile.achievements.push('clue_hunter');
          newlyUnlockedAchievements.push(def);
        }
      }

      const snapshot = buildInvestigationSnapshot(caseDef, profile, allCases);
      return {
        persist: true,
        result: {
          ok: true,
          message: outcome.message,
          hotspotId: outcome.hotspotId ?? hotspotId,
          hiddenDetail: outcome.hiddenDetail,
          linkedEvidenceId: outcome.linkedEvidenceId,
          xpAwarded: outcome.xpAwarded,
          unlockedLocationIds: outcome.unlockedLocationIds,
          grantedClueId: outcome.grantedClueId,
          newClueState: outcome.newClueState,
          newlyUnlockedAchievements,
          snapshot,
          profile: toPublicProfile(profile),
        },
      };
    },
  );
}

export async function combineCluesForProfile(params: {
  tokenHash: string;
  caseDef: CaseDefinition;
  clueA: string;
  clueB: string;
}): Promise<ClueCombineResult> {
  return getProfileRepository().withProfileLock<ClueCombineResult>(
    params.tokenHash,
    () => createInitialProfile(params.tokenHash),
    (profile) => {
      const allCases = loadCampaignCases();
      const outcome = applyClueCombination({
        caseDef: params.caseDef,
        profile,
        clueA: params.clueA,
        clueB: params.clueB,
      });
      if (!outcome.ok) {
        return {
          persist: false,
          result: {
            ok: false,
            errorCode: outcome.errorCode,
            message: outcome.message,
          },
        };
      }
      const snapshot = buildInvestigationSnapshot(params.caseDef, profile, allCases);
      return {
        persist: !outcome.alreadyCombined,
        result: {
          ok: true,
          alreadyCombined: Boolean(outcome.alreadyCombined),
          message: outcome.message,
          xpAwarded: outcome.xpAwarded,
          combination: outcome.combination,
          snapshot,
          profile: toPublicProfile(profile),
        },
      };
    },
  );
}

export async function solvePuzzleForProfile(params: {
  tokenHash: string;
  caseDef: CaseDefinition;
  puzzleId: string;
  selection?: string[];
  orderedIds?: string[];
  choice?: string;
}) {
  return getProfileRepository().withProfileLock(
    params.tokenHash,
    () => createInitialProfile(params.tokenHash),
    (profile) => {
      const allCases = loadCampaignCases();
      const outcome = applyPuzzleSolve({
        caseDef: params.caseDef,
        profile,
        allCases,
        puzzleId: params.puzzleId,
        selection: params.selection,
        orderedIds: params.orderedIds,
        choice: params.choice,
      });

      const newlyUnlockedAchievements: AchievementDefinition[] = [];
      if (outcome.solved && !profile.achievements.includes('master_puzzler')) {
        const def = ACHIEVEMENT_DEFINITIONS.find((a) => a.id === 'master_puzzler');
        if (def) {
          profile.achievements.push('master_puzzler');
          newlyUnlockedAchievements.push(def);
        }
      }

      const snapshot = buildInvestigationSnapshot(params.caseDef, profile, allCases);
      return {
        persist: outcome.solved && !outcome.alreadySolved,
        result: {
          ...outcome,
          newlyUnlockedAchievements,
          snapshot,
          profile: toPublicProfile(profile),
        },
      };
    },
  );
}

export async function getInvestigationSnapshotForProfile(params: {
  tokenHash: string;
  caseDef: CaseDefinition;
}) {
  const profile = await getOrCreateProfile(params.tokenHash);
  const allCases = loadCampaignCases();
  return buildInvestigationSnapshot(params.caseDef, profile, allCases);
}
