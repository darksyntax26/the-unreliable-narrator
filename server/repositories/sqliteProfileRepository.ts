import type { DatabaseSync } from 'node:sqlite';
import type {
  AchievementId,
  CaseId,
  CaseProgressRecord,
  ClueDiscoveryState,
  DetectiveToolId,
  PlayerProfile,
} from '../types.js';
import { openSqliteDatabase } from './sqliteClient.js';
import type { ManagedProfileRepository } from './types.js';

interface PlayerRow {
  token_hash: string;
  xp: number;
  hint_tokens: number;
  scanner_charges: number;
  retry_tokens: number;
  unlocked_case_ids_json: string;
  unlocked_tools_json: string;
  achievements_json: string;
  first_clear_case_ids_json: string;
  first_perfect_case_ids_json: string;
  created_at: string;
  updated_at: string;
}

interface CaseProgressRow {
  token_hash: string;
  case_id: string;
  attempts: number;
  completed: number;
  perfect_cleared: number;
  best_score: number;
  best_lies_identified: number;
  discovered_clues_json: string;
  inspected_hotspots_json: string;
  visited_locations_json: string;
  unlocked_locations_json: string;
  solved_puzzles_json: string;
  completed_combos_json: string;
  rewarded_clues_json: string;
  rewarded_puzzles_json: string;
  last_played_at: string;
  first_cleared_at: string | null;
}

interface ClaimedSessionRow {
  session_id: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * ACID SQLite implementation of ProfileRepository for local V3 development.
 *
 * Guarantees:
 * - Serialized async queue + SQLite `BEGIN IMMEDIATE` transactions prevent lost updates
 *   even under concurrent HTTP calls.
 * - Unbounded `claimed_sessions` table eliminates the V2.2 200-entry idempotency cap.
 * - Full V1 / V2.2 PlayerProfile compatibility (including optional V3 fields).
 * - Parameterized ANSI SQL mirrors the planned PostgreSQL adapter schema.
 */
export class SqliteProfileRepository implements ManagedProfileRepository {
  public readonly provider = 'sqlite' as const;
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly ownsConnection: boolean;
  private readonly maxProfiles: number;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(dbPath: string, maxProfiles = 2000, sharedDb?: DatabaseSync) {
    this.dbPath = dbPath;
    this.maxProfiles = maxProfiles;
    if (sharedDb) {
      this.db = sharedDb;
      this.ownsConnection = false;
    } else {
      this.db = openSqliteDatabase(dbPath);
      this.ownsConnection = true;
    }
  }

  getDatabaseHandle(): DatabaseSync {
    return this.db;
  }

  /**
   * Synchronous helpers for cross-table atomic transactions (e.g. guest-to-account
   * migration) sharing this repository's DatabaseSync handle.
   */
  readProfileInActiveTx(tokenHash: string): PlayerProfile | undefined {
    const found = this.readProfileSync(tokenHash);
    return found ? structuredClone(found) : undefined;
  }

  writeProfileInActiveTx(profile: PlayerProfile): void {
    this.writeProfileSync(profile);
  }

  /**
   * Shares the profile repository serialization queue across sibling repositories
   * using the same SQLite handle so concurrent mutations never race.
   */
  async runSerializedShared<T>(operation: () => Promise<T> | T): Promise<T> {
    return this.runSerialized(operation);
  }

  /**
   * Executes an atomic SQLite `BEGIN IMMEDIATE` transaction serialized behind
   * the repository queue, enabling cross-table atomic commits (e.g. reward grant
   * + session `reward_claimed_at` claim lock).
   */
  async withProfileLockAtomic<T>(
    tokenHash: string,
    factory: () => PlayerProfile,
    mutator: (
      profile: PlayerProfile,
      db: DatabaseSync,
    ) => { result: T; persist: boolean },
  ): Promise<T> {
    return this.runSerialized(() =>
      this.runInTransactionSync(() => {
        const existing = this.readProfileSync(tokenHash);
        const current = existing ? structuredClone(existing) : factory();
        const existed = Boolean(existing);

        const { result, persist } = mutator(current, this.db);
        if (persist || !existed) {
          current.updatedAt = new Date().toISOString();
          this.writeProfileSync(current);
        }
        return result;
      }),
    );
  }

  private runSerialized<T>(operation: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(
      () => operation(),
      () => operation(),
    );
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private readProfileSync(tokenHash: string): PlayerProfile | undefined {
    const player = this.db
      .prepare('SELECT * FROM players WHERE token_hash = ?')
      .get(tokenHash) as PlayerRow | undefined;
    if (!player) return undefined;

    const progressRows = this.db
      .prepare('SELECT * FROM case_progress WHERE token_hash = ?')
      .all(tokenHash) as unknown as CaseProgressRow[];
    const claimedRows = this.db
      .prepare('SELECT session_id FROM claimed_sessions WHERE token_hash = ? ORDER BY claimed_at ASC')
      .all(tokenHash) as unknown as ClaimedSessionRow[];

    const caseProgress: Record<string, CaseProgressRecord> = {};
    const discoveredCluesByCase: Record<string, Record<string, ClueDiscoveryState>> = {};
    const inspectedHotspotsByCase: Record<string, string[]> = {};
    const visitedLocationsByCase: Record<string, string[]> = {};
    const unlockedLocationsByCase: Record<string, string[]> = {};
    const solvedPuzzlesByCase: Record<string, string[]> = {};
    const completedCombinationsByCase: Record<string, string[]> = {};
    const rewardedClueIdsByCase: Record<string, string[]> = {};
    const rewardedPuzzleIdsByCase: Record<string, string[]> = {};

    for (const row of progressRows) {
      const hasProgressStats =
        row.attempts > 0 || row.completed === 1 || row.best_score > 0 || row.best_lies_identified > 0;
      if (hasProgressStats) {
        caseProgress[row.case_id] = {
          caseId: row.case_id as CaseId,
          attempts: Number(row.attempts),
          completed: row.completed === 1,
          perfectCleared: row.perfect_cleared === 1,
          bestScore: Number(row.best_score),
          bestLiesIdentified: Number(row.best_lies_identified),
          lastPlayedAt: row.last_played_at,
          ...(row.first_cleared_at ? { firstClearedAt: row.first_cleared_at } : {}),
        };
      }

      const clues = safeJsonParse<Record<string, ClueDiscoveryState>>(row.discovered_clues_json, {});
      if (Object.keys(clues).length > 0) discoveredCluesByCase[row.case_id] = clues;

      const hotspots = safeJsonParse<string[]>(row.inspected_hotspots_json, []);
      if (hotspots.length > 0) inspectedHotspotsByCase[row.case_id] = hotspots;

      const visited = safeJsonParse<string[]>(row.visited_locations_json, []);
      if (visited.length > 0) visitedLocationsByCase[row.case_id] = visited;

      const unlocked = safeJsonParse<string[]>(row.unlocked_locations_json, []);
      if (unlocked.length > 0) unlockedLocationsByCase[row.case_id] = unlocked;

      const solved = safeJsonParse<string[]>(row.solved_puzzles_json, []);
      if (solved.length > 0) solvedPuzzlesByCase[row.case_id] = solved;

      const combos = safeJsonParse<string[]>(row.completed_combos_json, []);
      if (combos.length > 0) completedCombinationsByCase[row.case_id] = combos;

      const rewardedClues = safeJsonParse<string[]>(row.rewarded_clues_json, []);
      if (rewardedClues.length > 0) rewardedClueIdsByCase[row.case_id] = rewardedClues;

      const rewardedPuzzles = safeJsonParse<string[]>(row.rewarded_puzzles_json, []);
      if (rewardedPuzzles.length > 0) rewardedPuzzleIdsByCase[row.case_id] = rewardedPuzzles;
    }

    return {
      tokenHash: player.token_hash,
      createdAt: player.created_at,
      updatedAt: player.updated_at,
      xp: Number(player.xp),
      inventory: {
        hintTokens: Number(player.hint_tokens),
        scannerCharges: Number(player.scanner_charges),
        retryTokens: Number(player.retry_tokens),
      },
      unlockedCaseIds: safeJsonParse<CaseId[]>(player.unlocked_case_ids_json, ['case_0427']),
      caseProgress,
      firstClearCaseIds: safeJsonParse<CaseId[]>(player.first_clear_case_ids_json, []),
      firstPerfectCaseIds: safeJsonParse<CaseId[]>(player.first_perfect_case_ids_json, []),
      claimedSessionIds: claimedRows.map((r) => r.session_id),
      achievements: safeJsonParse<AchievementId[]>(player.achievements_json, []),
      unlockedTools: safeJsonParse<DetectiveToolId[]>(player.unlocked_tools_json, [
        'magnifying_glass',
        'evidence_camera',
      ]),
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

  private writeProfileSync(profile: PlayerProfile): void {
    const upsertPlayer = this.db.prepare(`
      INSERT INTO players (
        token_hash, xp, hint_tokens, scanner_charges, retry_tokens,
        unlocked_case_ids_json, unlocked_tools_json, achievements_json,
        first_clear_case_ids_json, first_perfect_case_ids_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(token_hash) DO UPDATE SET
        xp = excluded.xp,
        hint_tokens = excluded.hint_tokens,
        scanner_charges = excluded.scanner_charges,
        retry_tokens = excluded.retry_tokens,
        unlocked_case_ids_json = excluded.unlocked_case_ids_json,
        unlocked_tools_json = excluded.unlocked_tools_json,
        achievements_json = excluded.achievements_json,
        first_clear_case_ids_json = excluded.first_clear_case_ids_json,
        first_perfect_case_ids_json = excluded.first_perfect_case_ids_json,
        updated_at = excluded.updated_at
    `);

    upsertPlayer.run(
      profile.tokenHash,
      profile.xp,
      profile.inventory.hintTokens,
      profile.inventory.scannerCharges,
      profile.inventory.retryTokens,
      JSON.stringify(profile.unlockedCaseIds),
      JSON.stringify(profile.unlockedTools ?? ['magnifying_glass', 'evidence_camera']),
      JSON.stringify(profile.achievements),
      JSON.stringify(profile.firstClearCaseIds),
      JSON.stringify(profile.firstPerfectCaseIds),
      profile.createdAt,
      profile.updatedAt,
    );

    const caseIds = new Set<string>([
      ...Object.keys(profile.caseProgress ?? {}),
      ...Object.keys(profile.discoveredCluesByCase ?? {}),
      ...Object.keys(profile.inspectedHotspotsByCase ?? {}),
      ...Object.keys(profile.visitedLocationsByCase ?? {}),
      ...Object.keys(profile.unlockedLocationsByCase ?? {}),
      ...Object.keys(profile.solvedPuzzlesByCase ?? {}),
      ...Object.keys(profile.completedCombinationsByCase ?? {}),
      ...Object.keys(profile.rewardedClueIdsByCase ?? {}),
      ...Object.keys(profile.rewardedPuzzleIdsByCase ?? {}),
    ]);

    const upsertProgress = this.db.prepare(`
      INSERT INTO case_progress (
        token_hash, case_id, attempts, completed, perfect_cleared,
        best_score, best_lies_identified,
        discovered_clues_json, inspected_hotspots_json, visited_locations_json,
        unlocked_locations_json, solved_puzzles_json, completed_combos_json,
        rewarded_clues_json, rewarded_puzzles_json,
        last_played_at, first_cleared_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(token_hash, case_id) DO UPDATE SET
        attempts = excluded.attempts,
        completed = excluded.completed,
        perfect_cleared = excluded.perfect_cleared,
        best_score = excluded.best_score,
        best_lies_identified = excluded.best_lies_identified,
        discovered_clues_json = excluded.discovered_clues_json,
        inspected_hotspots_json = excluded.inspected_hotspots_json,
        visited_locations_json = excluded.visited_locations_json,
        unlocked_locations_json = excluded.unlocked_locations_json,
        solved_puzzles_json = excluded.solved_puzzles_json,
        completed_combos_json = excluded.completed_combos_json,
        rewarded_clues_json = excluded.rewarded_clues_json,
        rewarded_puzzles_json = excluded.rewarded_puzzles_json,
        last_played_at = excluded.last_played_at,
        first_cleared_at = excluded.first_cleared_at
    `);

    for (const caseId of caseIds) {
      const prog = profile.caseProgress[caseId];
      upsertProgress.run(
        profile.tokenHash,
        caseId,
        prog?.attempts ?? 0,
        prog?.completed ? 1 : 0,
        prog?.perfectCleared ? 1 : 0,
        prog?.bestScore ?? 0,
        prog?.bestLiesIdentified ?? 0,
        JSON.stringify(profile.discoveredCluesByCase?.[caseId] ?? {}),
        JSON.stringify(profile.inspectedHotspotsByCase?.[caseId] ?? []),
        JSON.stringify(profile.visitedLocationsByCase?.[caseId] ?? []),
        JSON.stringify(profile.unlockedLocationsByCase?.[caseId] ?? []),
        JSON.stringify(profile.solvedPuzzlesByCase?.[caseId] ?? []),
        JSON.stringify(profile.completedCombinationsByCase?.[caseId] ?? []),
        JSON.stringify(profile.rewardedClueIdsByCase?.[caseId] ?? []),
        JSON.stringify(profile.rewardedPuzzleIdsByCase?.[caseId] ?? []),
        prog?.lastPlayedAt ?? profile.updatedAt,
        prog?.firstClearedAt ?? null,
      );
    }

    const insertClaim = this.db.prepare(`
      INSERT OR IGNORE INTO claimed_sessions (session_id, token_hash, claimed_at)
      VALUES (?, ?, ?)
    `);
    for (const sessionId of profile.claimedSessionIds) {
      insertClaim.run(sessionId, profile.tokenHash, profile.updatedAt);
    }

    this.pruneIfNeededSync(profile.tokenHash);
  }

  private pruneIfNeededSync(protectedTokenHash?: string): void {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM players').get() as { cnt: number };
    const excess = Number(countRow.cnt) - this.maxProfiles;
    if (excess <= 0) return;

    const oldRows = protectedTokenHash
      ? (this.db
          .prepare(
            `SELECT token_hash FROM players
             WHERE token_hash != ?
               AND NOT EXISTS (
                 SELECT 1 FROM accounts WHERE accounts.owner_token_hash = players.token_hash
               )
             ORDER BY updated_at ASC
             LIMIT ?`,
          )
          .all(protectedTokenHash, excess) as Array<{ token_hash: string }>)
      : (this.db
          .prepare(
            `SELECT token_hash FROM players
             WHERE NOT EXISTS (
               SELECT 1 FROM accounts WHERE accounts.owner_token_hash = players.token_hash
             )
             ORDER BY updated_at ASC
             LIMIT ?`,
          )
          .all(excess) as Array<{ token_hash: string }>);
    const delStmt = this.db.prepare('DELETE FROM players WHERE token_hash = ?');
    for (const row of oldRows) {
      delStmt.run(row.token_hash);
    }
  }

  private runInTransactionSync<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const value = fn();
      this.db.exec('COMMIT;');
      return value;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  /**
   * Idempotently imports an existing PlayerProfile if its token_hash is not yet present.
   * Used exclusively by read-only V2.2 JSON -> SQLite migration.
   */
  async insertIfAbsent(profile: PlayerProfile): Promise<boolean> {
    return this.runSerialized(() =>
      this.runInTransactionSync(() => {
        const existing = this.db
          .prepare('SELECT token_hash FROM players WHERE token_hash = ?')
          .get(profile.tokenHash);
        if (existing) return false;
        this.writeProfileSync(profile);
        return true;
      }),
    );
  }

  async findByTokenHash(tokenHash: string): Promise<PlayerProfile | undefined> {
    return this.runSerialized(() => {
      const found = this.readProfileSync(tokenHash);
      return found ? structuredClone(found) : undefined;
    });
  }

  async getOrCreateByTokenHash(
    tokenHash: string,
    factory: () => PlayerProfile,
  ): Promise<PlayerProfile> {
    return this.runSerialized(() =>
      this.runInTransactionSync(() => {
        const existing = this.readProfileSync(tokenHash);
        if (existing) return structuredClone(existing);
        const created = factory();
        this.writeProfileSync(created);
        return structuredClone(created);
      }),
    );
  }

  async withProfileLock<T>(
    tokenHash: string,
    factory: () => PlayerProfile,
    mutator: (
      profile: PlayerProfile,
    ) => Promise<{ result: T; persist: boolean }> | { result: T; persist: boolean },
  ): Promise<T> {
    return this.runSerialized(async () => {
      const existing = this.readProfileSync(tokenHash);
      const current = existing ? structuredClone(existing) : factory();
      const existed = Boolean(existing);

      const { result, persist } = await mutator(current);
      if (persist || !existed) {
        this.runInTransactionSync(() => {
          current.updatedAt = new Date().toISOString();
          this.writeProfileSync(current);
        });
      }
      return result;
    });
  }

  async count(): Promise<number> {
    return this.runSerialized(() => {
      const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM players').get() as { cnt: number };
      return Number(row.cnt);
    });
  }

  async ping(): Promise<void> {
    if (this.closed) {
      throw new Error('Database connection is closed.');
    }
    this.db.prepare('SELECT 1 AS ok').get();
  }

  close(): void {
    if (!this.ownsConnection || this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
