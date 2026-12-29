import type {
  AchievementId,
  CaseId,
  CaseProgressRecord,
  ClueDiscoveryState,
  DetectiveToolId,
  PlayerProfile,
} from '../types.js';
import {
  pingPostgresPool,
  withPostgresTransaction,
  type PgClientLike,
  type PgPoolLike,
} from './postgresClient.js';
import type { ManagedProfileRepository } from './types.js';

interface PgPlayerRow {
  token_hash: string;
  xp: number;
  hint_tokens: number;
  scanner_charges: number;
  retry_tokens: number;
  unlocked_case_ids_json: unknown;
  unlocked_tools_json: unknown;
  achievements_json: unknown;
  first_clear_case_ids_json: unknown;
  first_perfect_case_ids_json: unknown;
  created_at: string | Date;
  updated_at: string | Date;
}

interface PgCaseProgressRow {
  token_hash: string;
  case_id: string;
  attempts: number;
  completed: boolean | number;
  perfect_cleared: boolean | number;
  best_score: number;
  best_lies_identified: number;
  discovered_clues_json: unknown;
  inspected_hotspots_json: unknown;
  visited_locations_json: unknown;
  unlocked_locations_json: unknown;
  solved_puzzles_json: unknown;
  completed_combos_json: unknown;
  rewarded_clues_json: unknown;
  rewarded_puzzles_json: unknown;
  last_played_at: string | Date;
  first_cleared_at: string | Date | null;
}

interface PgClaimedSessionRow {
  session_id: string;
}

function parseJsonColumn<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw as T;
}

function toIso(val: string | Date | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : String(val);
}

function toBool(val: boolean | number): boolean {
  return val === true || val === 1;
}

/**
 * ACID PostgreSQL implementation of ProfileRepository using parameterized SQL
 * and row-level `SELECT ... FOR UPDATE` locking inside transactions.
 */
export class PostgresProfileRepository implements ManagedProfileRepository {
  public readonly provider = 'postgres' as const;
  private readonly pool: PgPoolLike;
  private readonly ownsPool: boolean;
  private readonly maxProfiles: number;

  constructor(pool: PgPoolLike, maxProfiles = 2000, ownsPool = false) {
    this.pool = pool;
    this.maxProfiles = maxProfiles;
    this.ownsPool = ownsPool;
  }

  getPool(): PgPoolLike {
    return this.pool;
  }

  async ping(): Promise<void> {
    await pingPostgresPool(this.pool);
  }

  async close(): Promise<void> {
    if (this.ownsPool) {
      await this.pool.end();
    }
  }

  async readProfileInClient(
    client: PgClientLike,
    tokenHash: string,
    lockForUpdate = false,
  ): Promise<PlayerProfile | undefined> {
    const lockClause = lockForUpdate ? ' FOR UPDATE' : '';
    const playerRes = await client.query<PgPlayerRow>(
      `SELECT token_hash, xp, hint_tokens, scanner_charges, retry_tokens,
              unlocked_case_ids_json, unlocked_tools_json, achievements_json,
              first_clear_case_ids_json, first_perfect_case_ids_json,
              created_at, updated_at
       FROM players
       WHERE token_hash = $1${lockClause}`,
      [tokenHash],
    );
    const playerRow = playerRes.rows[0];
    if (!playerRow) return undefined;

    const progressRes = await client.query<PgCaseProgressRow>(
      `SELECT token_hash, case_id, attempts, completed, perfect_cleared,
              best_score, best_lies_identified,
              discovered_clues_json, inspected_hotspots_json,
              visited_locations_json, unlocked_locations_json,
              solved_puzzles_json, completed_combos_json,
              rewarded_clues_json, rewarded_puzzles_json,
              last_played_at, first_cleared_at
       FROM case_progress
       WHERE token_hash = $1`,
      [tokenHash],
    );

    const claimedRes = await client.query<PgClaimedSessionRow>(
      'SELECT session_id FROM claimed_sessions WHERE token_hash = $1 ORDER BY claimed_at ASC',
      [tokenHash],
    );

    const caseProgress: Record<string, CaseProgressRecord> = {};
    const discoveredCluesByCase: Record<string, Record<string, ClueDiscoveryState>> = {};
    const inspectedHotspotsByCase: Record<string, string[]> = {};
    const visitedLocationsByCase: Record<string, string[]> = {};
    const unlockedLocationsByCase: Record<string, string[]> = {};
    const solvedPuzzlesByCase: Record<string, string[]> = {};
    const completedCombinationsByCase: Record<string, string[]> = {};
    const rewardedClueIdsByCase: Record<string, string[]> = {};
    const rewardedPuzzleIdsByCase: Record<string, string[]> = {};

    for (const row of progressRes.rows) {
      caseProgress[row.case_id] = {
        caseId: row.case_id as CaseId,
        attempts: Number(row.attempts),
        completed: toBool(row.completed),
        perfectCleared: toBool(row.perfect_cleared),
        bestScore: Number(row.best_score),
        bestLiesIdentified: Number(row.best_lies_identified),
        lastPlayedAt: toIso(row.last_played_at),
        ...(row.first_cleared_at ? { firstClearedAt: toIso(row.first_cleared_at) } : {}),
      };
      const clues = parseJsonColumn<Record<string, ClueDiscoveryState>>(row.discovered_clues_json, {});
      if (Object.keys(clues).length > 0) discoveredCluesByCase[row.case_id] = clues;
      const hotspots = parseJsonColumn<string[]>(row.inspected_hotspots_json, []);
      if (hotspots.length > 0) inspectedHotspotsByCase[row.case_id] = hotspots;
      const visited = parseJsonColumn<string[]>(row.visited_locations_json, []);
      if (visited.length > 0) visitedLocationsByCase[row.case_id] = visited;
      const unlockedLocs = parseJsonColumn<string[]>(row.unlocked_locations_json, []);
      if (unlockedLocs.length > 0) unlockedLocationsByCase[row.case_id] = unlockedLocs;
      const solvedPuzzles = parseJsonColumn<string[]>(row.solved_puzzles_json, []);
      if (solvedPuzzles.length > 0) solvedPuzzlesByCase[row.case_id] = solvedPuzzles;
      const combos = parseJsonColumn<string[]>(row.completed_combos_json, []);
      if (combos.length > 0) completedCombinationsByCase[row.case_id] = combos;
      const rewardedClues = parseJsonColumn<string[]>(row.rewarded_clues_json, []);
      if (rewardedClues.length > 0) rewardedClueIdsByCase[row.case_id] = rewardedClues;
      const rewardedPuzzles = parseJsonColumn<string[]>(row.rewarded_puzzles_json, []);
      if (rewardedPuzzles.length > 0) rewardedPuzzleIdsByCase[row.case_id] = rewardedPuzzles;
    }

    return {
      tokenHash: playerRow.token_hash,
      createdAt: toIso(playerRow.created_at),
      updatedAt: toIso(playerRow.updated_at),
      xp: Number(playerRow.xp),
      inventory: {
        hintTokens: Number(playerRow.hint_tokens),
        scannerCharges: Number(playerRow.scanner_charges),
        retryTokens: Number(playerRow.retry_tokens),
      },
      unlockedCaseIds: parseJsonColumn<CaseId[]>(playerRow.unlocked_case_ids_json, ['case_0427']),
      unlockedTools: parseJsonColumn<DetectiveToolId[]>(playerRow.unlocked_tools_json, []),
      achievements: parseJsonColumn<AchievementId[]>(playerRow.achievements_json, []),
      firstClearCaseIds: parseJsonColumn<CaseId[]>(playerRow.first_clear_case_ids_json, []),
      firstPerfectCaseIds: parseJsonColumn<CaseId[]>(playerRow.first_perfect_case_ids_json, []),
      claimedSessionIds: claimedRes.rows.map((r) => r.session_id),
      caseProgress,
      discoveredCluesByCase,
      inspectedHotspotsByCase,
      visitedLocationsByCase,
      unlockedLocationsByCase,
      solvedPuzzlesByCase,
      completedCombinationsByCase,
      rewardedClueIdsByCase,
      rewardedPuzzleIdsByCase,
    };
  }

  async writeProfileInClient(client: PgClientLike, profile: PlayerProfile): Promise<void> {
    await client.query(
      `INSERT INTO players (
        token_hash, xp, hint_tokens, scanner_charges, retry_tokens,
        unlocked_case_ids_json, unlocked_tools_json, achievements_json,
        first_clear_case_ids_json, first_perfect_case_ids_json,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11, $12)
      ON CONFLICT (token_hash) DO UPDATE SET
        xp = EXCLUDED.xp,
        hint_tokens = EXCLUDED.hint_tokens,
        scanner_charges = EXCLUDED.scanner_charges,
        retry_tokens = EXCLUDED.retry_tokens,
        unlocked_case_ids_json = EXCLUDED.unlocked_case_ids_json,
        unlocked_tools_json = EXCLUDED.unlocked_tools_json,
        achievements_json = EXCLUDED.achievements_json,
        first_clear_case_ids_json = EXCLUDED.first_clear_case_ids_json,
        first_perfect_case_ids_json = EXCLUDED.first_perfect_case_ids_json,
        updated_at = EXCLUDED.updated_at`,
      [
        profile.tokenHash,
        profile.xp,
        profile.inventory.hintTokens,
        profile.inventory.scannerCharges,
        profile.inventory.retryTokens,
        JSON.stringify(profile.unlockedCaseIds),
        JSON.stringify(profile.unlockedTools ?? []),
        JSON.stringify(profile.achievements),
        JSON.stringify(profile.firstClearCaseIds),
        JSON.stringify(profile.firstPerfectCaseIds),
        profile.createdAt,
        profile.updatedAt,
      ],
    );

    const caseIds = new Set<string>([
      ...Object.keys(profile.caseProgress),
      ...Object.keys(profile.discoveredCluesByCase ?? {}),
      ...Object.keys(profile.inspectedHotspotsByCase ?? {}),
      ...Object.keys(profile.visitedLocationsByCase ?? {}),
      ...Object.keys(profile.unlockedLocationsByCase ?? {}),
      ...Object.keys(profile.solvedPuzzlesByCase ?? {}),
      ...Object.keys(profile.completedCombinationsByCase ?? {}),
      ...Object.keys(profile.rewardedClueIdsByCase ?? {}),
      ...Object.keys(profile.rewardedPuzzleIdsByCase ?? {}),
    ]);

    for (const caseId of caseIds) {
      const rec = profile.caseProgress[caseId];
      await client.query(
        `INSERT INTO case_progress (
          token_hash, case_id, attempts, completed, perfect_cleared,
          best_score, best_lies_identified,
          discovered_clues_json, inspected_hotspots_json,
          visited_locations_json, unlocked_locations_json,
          solved_puzzles_json, completed_combos_json,
          rewarded_clues_json, rewarded_puzzles_json,
          last_played_at, first_cleared_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb,
          $12::jsonb, $13::jsonb, $14::jsonb, $15::jsonb,
          $16, $17
        )
        ON CONFLICT (token_hash, case_id) DO UPDATE SET
          attempts = EXCLUDED.attempts,
          completed = EXCLUDED.completed,
          perfect_cleared = EXCLUDED.perfect_cleared,
          best_score = EXCLUDED.best_score,
          best_lies_identified = EXCLUDED.best_lies_identified,
          discovered_clues_json = EXCLUDED.discovered_clues_json,
          inspected_hotspots_json = EXCLUDED.inspected_hotspots_json,
          visited_locations_json = EXCLUDED.visited_locations_json,
          unlocked_locations_json = EXCLUDED.unlocked_locations_json,
          solved_puzzles_json = EXCLUDED.solved_puzzles_json,
          completed_combos_json = EXCLUDED.completed_combos_json,
          rewarded_clues_json = EXCLUDED.rewarded_clues_json,
          rewarded_puzzles_json = EXCLUDED.rewarded_puzzles_json,
          last_played_at = EXCLUDED.last_played_at,
          first_cleared_at = EXCLUDED.first_cleared_at`,
        [
          profile.tokenHash,
          caseId,
          rec?.attempts ?? 0,
          Boolean(rec?.completed),
          Boolean(rec?.perfectCleared),
          rec?.bestScore ?? 0,
          rec?.bestLiesIdentified ?? 0,
          JSON.stringify(profile.discoveredCluesByCase?.[caseId] ?? {}),
          JSON.stringify(profile.inspectedHotspotsByCase?.[caseId] ?? []),
          JSON.stringify(profile.visitedLocationsByCase?.[caseId] ?? []),
          JSON.stringify(profile.unlockedLocationsByCase?.[caseId] ?? []),
          JSON.stringify(profile.solvedPuzzlesByCase?.[caseId] ?? []),
          JSON.stringify(profile.completedCombinationsByCase?.[caseId] ?? []),
          JSON.stringify(profile.rewardedClueIdsByCase?.[caseId] ?? []),
          JSON.stringify(profile.rewardedPuzzleIdsByCase?.[caseId] ?? []),
          rec?.lastPlayedAt ?? profile.updatedAt,
          rec?.firstClearedAt ?? null,
        ],
      );
    }

    for (const sessionId of profile.claimedSessionIds) {
      await client.query(
        `INSERT INTO claimed_sessions (session_id, token_hash, claimed_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (token_hash, session_id) DO NOTHING`,
        [sessionId, profile.tokenHash, profile.updatedAt],
      );
    }

    await this.pruneUnprotectedGuestsInClient(client);
  }

  /**
   * Prunes oldest unprotected guest profiles only; never deletes account-owned profiles.
   */
  private async pruneUnprotectedGuestsInClient(client: PgClientLike): Promise<void> {
    if (this.maxProfiles <= 0) return;
    const countRes = await client.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM players',
    );
    const total = Number(countRes.rows[0]?.cnt ?? 0);
    if (total <= this.maxProfiles) return;
    const excess = total - this.maxProfiles;

    await client.query(
      `DELETE FROM players
       WHERE token_hash IN (
         SELECT p.token_hash
         FROM players p
         WHERE NOT EXISTS (
           SELECT 1 FROM accounts a WHERE a.owner_token_hash = p.token_hash
         )
         ORDER BY p.updated_at ASC
         LIMIT $1
       )`,
      [excess],
    );
  }

  async runInTransaction<T>(fn: (client: PgClientLike) => Promise<T>): Promise<T> {
    return withPostgresTransaction(this.pool, fn);
  }

  async findByTokenHash(tokenHash: string): Promise<PlayerProfile | undefined> {
    const client = await this.pool.connect();
    try {
      return await this.readProfileInClient(client, tokenHash, false);
    } finally {
      client.release();
    }
  }

  async getOrCreateByTokenHash(
    tokenHash: string,
    factory: () => PlayerProfile,
  ): Promise<PlayerProfile> {
    return withPostgresTransaction(this.pool, async (client) => {
      const existing = await this.readProfileInClient(client, tokenHash, false);
      if (existing) return existing;
      const fresh = factory();
      await this.writeProfileInClient(client, fresh);
      return structuredClone(fresh);
    });
  }

  async withProfileLock<T>(
    tokenHash: string,
    factory: () => PlayerProfile,
    mutator: (
      profile: PlayerProfile,
    ) => Promise<{ result: T; persist: boolean }> | { result: T; persist: boolean },
  ): Promise<T> {
    return withPostgresTransaction(this.pool, async (client) => {
      let profile = await this.readProfileInClient(client, tokenHash, true);
      if (!profile) {
        profile = factory();
        await this.writeProfileInClient(client, profile);
      }
      const working = structuredClone(profile);
      const { result, persist } = await mutator(working);
      if (persist) {
        await this.writeProfileInClient(client, working);
      }
      return result;
    });
  }

  async count(): Promise<number> {
    const res = await this.pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM players',
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }
}
