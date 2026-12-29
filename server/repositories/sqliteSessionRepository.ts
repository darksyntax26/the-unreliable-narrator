import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentExecutionTelemetry,
  AiMode,
  CaseId,
  GamePhase,
  GameSession,
  InterrogationMessage,
  InternalStatement,
  PlayerAccusationInput,
  RevealPayload,
  RevealedHint,
  RewardGrantSummary,
  ScannerResult,
  ScoreBreakdown,
  SecretLieEntry,
  WitnessId,
} from '../types.js';
import { openSqliteDatabase } from './sqliteClient.js';
import {
  hashSessionId,
  type PersistedTurnRecord,
  type RewardClaimAttemptResult,
  type SessionRepository,
} from './sessionRepository.js';

interface SessionRow {
  session_id_hash: string;
  owner_token_hash: string;
  case_id: string;
  case_number: string;
  case_source: string;
  phase: string;
  ai_mode_used: string;
  ai_notice: string | null;
  statements_json: string;
  lie_ledger_json: string;
  inspected_evidence_json: string;
  hints_used: number;
  revealed_hints_json: string;
  scanner_used: number;
  scanner_result_json: string | null;
  retry_used_count: number;
  pressured_witness_ids_json: string;
  submitted_accusation_json: string | null;
  score_json: string | null;
  reveal_json: string | null;
  reward_grant_json: string | null;
  reward_claimed_at: string | null;
  telemetry_json: string;
  last_ask_at: number | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

interface TurnRow {
  id: string;
  session_id_hash: string;
  witness_id: string;
  turn_index: number;
  sender: string;
  text: string;
  timestamp_label: string;
  ai_mode: string | null;
  pressured: number;
  confronted_evidence_id: string | null;
  confronted_evidence_label: string | null;
  input_modality: string;
  created_at: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const API_HISTORY_WINDOW = 40;

/**
 * Durable ACID SQLite implementation of SessionRepository.
 *
 * Key properties:
 * - Stores ONLY SHA-256(sessionId) as PRIMARY KEY (raw bearer token is never persisted).
 * - Persists interrogation history in append-only `interrogation_turns` rows while
 *   rehydrating the latest 40 messages per witness onto `GameSession.interrogationHistory`.
 * - Enforces atomic single-claim reward transitions via `reward_claimed_at IS NULL`.
 * - Supports sharing a single `DatabaseSync` handle with `SqliteProfileRepository`
 *   so profile reward writes and session claim locks share one SQLite transaction.
 */
export class SqliteSessionRepository implements SessionRepository {
  public readonly provider = 'sqlite' as const;
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly ownsConnection: boolean;
  private readonly maxSessions: number;
  private closed = false;

  constructor(options: { dbPath: string; db?: DatabaseSync; maxSessions?: number }) {
    this.dbPath = options.dbPath;
    this.maxSessions = options.maxSessions ?? 500;
    if (options.db) {
      this.db = options.db;
      this.ownsConnection = false;
    } else {
      this.db = openSqliteDatabase(options.dbPath);
      this.ownsConnection = true;
    }
  }

  getDatabaseHandle(): DatabaseSync {
    return this.db;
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

  private hydrateSessionSync(row: SessionRow, rawSessionId?: string): GameSession {
    const turnRows = this.db
      .prepare(
        'SELECT * FROM interrogation_turns WHERE session_id_hash = ? ORDER BY witness_id ASC, turn_index ASC',
      )
      .all(row.session_id_hash) as unknown as TurnRow[];

    const interrogationHistory: Record<WitnessId, InterrogationMessage[]> = {};
    for (const t of turnRows) {
      const list = (interrogationHistory[t.witness_id] ??= []);
      list.push({
        id: t.id,
        witnessId: t.witness_id,
        sender: t.sender === 'detective' ? 'detective' : 'witness',
        text: t.text,
        timestamp: t.timestamp_label,
        ...(t.ai_mode ? { mode: t.ai_mode as AiMode } : {}),
        ...(t.pressured === 1 ? { pressured: true } : {}),
        confrontedEvidenceId: t.confronted_evidence_id,
        confrontedEvidenceLabel: t.confronted_evidence_label,
      });
    }
    for (const witnessId of Object.keys(interrogationHistory)) {
      if (interrogationHistory[witnessId].length > API_HISTORY_WINDOW) {
        interrogationHistory[witnessId] = interrogationHistory[witnessId].slice(-API_HISTORY_WINDOW);
      }
    }

    return {
      // Never leak session_id_hash as a usable bearer token; callers resuming by latest
      // only receive a public resume payload (and never overwrite bearer auth).
      sessionId: rawSessionId ?? '',
      caseId: row.case_id as CaseId,
      caseNumber: row.case_number,
      playerTokenHash: row.owner_token_hash,
      createdAt: row.created_at,
      phase: row.phase as GamePhase,
      aiModeUsed: row.ai_mode_used as AiMode,
      ...(row.ai_notice ? { aiNotice: row.ai_notice } : {}),
      statements: safeJsonParse<InternalStatement[]>(row.statements_json, []),
      lieLedger: safeJsonParse<SecretLieEntry[]>(row.lie_ledger_json, []),
      interrogationHistory,
      inspectedEvidenceIds: safeJsonParse<string[]>(row.inspected_evidence_json, []),
      hintsUsed: Number(row.hints_used),
      revealedHints: safeJsonParse<RevealedHint[]>(row.revealed_hints_json, []),
      scannerUsed: row.scanner_used === 1,
      ...(row.scanner_result_json
        ? { scannerResult: safeJsonParse<ScannerResult | undefined>(row.scanner_result_json, undefined) }
        : {}),
      retryUsedCount: Number(row.retry_used_count),
      pressuredWitnessIds: safeJsonParse<WitnessId[]>(row.pressured_witness_ids_json, []),
      ...(row.submitted_accusation_json
        ? {
            submittedAccusation: safeJsonParse<PlayerAccusationInput | undefined>(
              row.submitted_accusation_json,
              undefined,
            ),
          }
        : {}),
      ...(row.score_json
        ? { score: safeJsonParse<ScoreBreakdown | undefined>(row.score_json, undefined) }
        : {}),
      ...(row.reveal_json
        ? { revealedPayload: safeJsonParse<RevealPayload | undefined>(row.reveal_json, undefined) }
        : {}),
      ...(row.reward_grant_json
        ? {
            rewardGrant: safeJsonParse<RewardGrantSummary | undefined>(
              row.reward_grant_json,
              undefined,
            ),
          }
        : {}),
      telemetry: safeJsonParse<AgentExecutionTelemetry[]>(row.telemetry_json, []),
      ...(row.last_ask_at !== null ? { lastAskAt: Number(row.last_ask_at) } : {}),
    };
  }

  private pruneExpiredSync(nowMs: number): number {
    const nowIso = new Date(nowMs).toISOString();
    const expiredRes = this.db
      .prepare('DELETE FROM sessions WHERE expires_at <= ?')
      .run(nowIso);
    let removed = Number(expiredRes.changes ?? 0);

    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM sessions').get() as { cnt: number };
    const excess = Number(countRow.cnt) - this.maxSessions;
    if (excess > 0) {
      const oldest = this.db
        .prepare('SELECT session_id_hash FROM sessions ORDER BY updated_at ASC LIMIT ?')
        .all(excess) as Array<{ session_id_hash: string }>;
      const delStmt = this.db.prepare('DELETE FROM sessions WHERE session_id_hash = ?');
      for (const item of oldest) {
        delStmt.run(item.session_id_hash);
        removed += 1;
      }
    }
    return removed;
  }

  async create(session: GameSession, ttlMs: number): Promise<void> {
    if (!session.sessionId) {
      throw new Error('Cannot persist session without sessionId.');
    }
    const sessionIdHash = hashSessionId(session.sessionId);
    const ownerTokenHash = session.playerTokenHash ?? '';
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(Date.parse(session.createdAt) + ttlMs).toISOString();

    this.runInTransactionSync(() => {
      this.pruneExpiredSync(nowMs);

      this.db
        .prepare(`
          INSERT INTO sessions (
            session_id_hash, owner_token_hash, case_id, case_number, case_source,
            phase, ai_mode_used, ai_notice, statements_json, lie_ledger_json,
            inspected_evidence_json, hints_used, revealed_hints_json,
            scanner_used, scanner_result_json, retry_used_count,
            pressured_witness_ids_json, submitted_accusation_json,
            score_json, reveal_json, reward_grant_json, reward_claimed_at,
            telemetry_json, last_ask_at, created_at, updated_at, expires_at
          ) VALUES (?, ?, ?, ?, 'official', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
        `)
        .run(
          sessionIdHash,
          ownerTokenHash,
          session.caseId,
          session.caseNumber,
          session.phase,
          session.aiModeUsed,
          session.aiNotice ?? null,
          JSON.stringify(session.statements),
          JSON.stringify(session.lieLedger),
          JSON.stringify(session.inspectedEvidenceIds),
          session.hintsUsed,
          JSON.stringify(session.revealedHints),
          session.scannerUsed ? 1 : 0,
          session.scannerResult ? JSON.stringify(session.scannerResult) : null,
          session.retryUsedCount,
          JSON.stringify(session.pressuredWitnessIds),
          session.submittedAccusation ? JSON.stringify(session.submittedAccusation) : null,
          session.score ? JSON.stringify(session.score) : null,
          session.revealedPayload ? JSON.stringify(session.revealedPayload) : null,
          session.rewardGrant ? JSON.stringify(session.rewardGrant) : null,
          JSON.stringify(session.telemetry),
          session.lastAskAt ?? null,
          session.createdAt,
          nowIso,
          expiresAt,
        );
    });
  }

  async findBySessionId(rawSessionId: string): Promise<GameSession | undefined> {
    if (!rawSessionId || typeof rawSessionId !== 'string') return undefined;
    const sessionIdHash = hashSessionId(rawSessionId);
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE session_id_hash = ?')
      .get(sessionIdHash) as SessionRow | undefined;
    if (!row) return undefined;

    const expiresMs = Date.parse(row.expires_at);
    if (Number.isNaN(expiresMs) || Date.now() >= expiresMs) {
      this.db.prepare('DELETE FROM sessions WHERE session_id_hash = ?').run(sessionIdHash);
      return undefined;
    }

    return this.hydrateSessionSync(row, rawSessionId);
  }

  async findLatestByOwner(ownerTokenHash: string): Promise<GameSession | undefined> {
    if (!ownerTokenHash) return undefined;
    const nowIso = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT * FROM sessions
         WHERE owner_token_hash = ? AND expires_at > ?
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(ownerTokenHash, nowIso) as SessionRow | undefined;
    if (!row) return undefined;
    return this.hydrateSessionSync(row);
  }

  async save(session: GameSession, ttlMs: number): Promise<void> {
    if (!session.sessionId) {
      throw new Error('Cannot update session without sessionId.');
    }
    const sessionIdHash = hashSessionId(session.sessionId);
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.parse(session.createdAt) + ttlMs).toISOString();

    this.db
      .prepare(`
        UPDATE sessions SET
          phase = ?,
          ai_mode_used = ?,
          ai_notice = ?,
          statements_json = ?,
          lie_ledger_json = ?,
          inspected_evidence_json = ?,
          hints_used = ?,
          revealed_hints_json = ?,
          scanner_used = ?,
          scanner_result_json = ?,
          retry_used_count = ?,
          pressured_witness_ids_json = ?,
          submitted_accusation_json = ?,
          score_json = ?,
          reveal_json = ?,
          reward_grant_json = ?,
          telemetry_json = ?,
          last_ask_at = ?,
          updated_at = ?,
          expires_at = ?
        WHERE session_id_hash = ?
      `)
      .run(
        session.phase,
        session.aiModeUsed,
        session.aiNotice ?? null,
        JSON.stringify(session.statements),
        JSON.stringify(session.lieLedger),
        JSON.stringify(session.inspectedEvidenceIds),
        session.hintsUsed,
        JSON.stringify(session.revealedHints),
        session.scannerUsed ? 1 : 0,
        session.scannerResult ? JSON.stringify(session.scannerResult) : null,
        session.retryUsedCount,
        JSON.stringify(session.pressuredWitnessIds),
        session.submittedAccusation ? JSON.stringify(session.submittedAccusation) : null,
        session.score ? JSON.stringify(session.score) : null,
        session.revealedPayload ? JSON.stringify(session.revealedPayload) : null,
        session.rewardGrant ? JSON.stringify(session.rewardGrant) : null,
        JSON.stringify(session.telemetry),
        session.lastAskAt ?? null,
        nowIso,
        expiresAt,
        sessionIdHash,
      );
  }

  async appendTurns(
    rawSessionId: string,
    witnessId: WitnessId,
    turns: InterrogationMessage[],
  ): Promise<void> {
    if (!rawSessionId || turns.length === 0) return;
    const sessionIdHash = hashSessionId(rawSessionId);
    const nowIso = new Date().toISOString();

    this.runInTransactionSync(() => {
      const maxRow = this.db
        .prepare(
          'SELECT COALESCE(MAX(turn_index), -1) AS max_idx FROM interrogation_turns WHERE session_id_hash = ? AND witness_id = ?',
        )
        .get(sessionIdHash, witnessId) as { max_idx: number };
      let nextIdx = Number(maxRow.max_idx) + 1;

      const insertStmt = this.db.prepare(`
        INSERT OR IGNORE INTO interrogation_turns (
          id, session_id_hash, witness_id, turn_index, sender, text,
          timestamp_label, ai_mode, pressured, confronted_evidence_id,
          confronted_evidence_label, input_modality, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'text', ?)
      `);

      for (const turn of turns) {
        insertStmt.run(
          turn.id,
          sessionIdHash,
          witnessId,
          nextIdx,
          turn.sender,
          turn.text,
          turn.timestamp,
          turn.mode ?? null,
          turn.pressured ? 1 : 0,
          turn.confrontedEvidenceId ?? null,
          turn.confrontedEvidenceLabel ?? null,
          nowIso,
        );
        nextIdx += 1;
      }

      this.db
        .prepare('UPDATE sessions SET updated_at = ? WHERE session_id_hash = ?')
        .run(nowIso, sessionIdHash);
    });
  }

  async listAllTurnsForWitness(
    rawSessionId: string,
    witnessId: WitnessId,
  ): Promise<PersistedTurnRecord[]> {
    const sessionIdHash = hashSessionId(rawSessionId);
    const rows = this.db
      .prepare(
        'SELECT * FROM interrogation_turns WHERE session_id_hash = ? AND witness_id = ? ORDER BY turn_index ASC',
      )
      .all(sessionIdHash, witnessId) as unknown as TurnRow[];

    return rows.map((t) => ({
      id: t.id,
      witnessId: t.witness_id,
      turnIndex: Number(t.turn_index),
      sender: t.sender === 'detective' ? 'detective' : 'witness',
      text: t.text,
      timestamp: t.timestamp_label,
      ...(t.ai_mode ? { mode: t.ai_mode as AiMode } : {}),
      ...(t.pressured === 1 ? { pressured: true } : {}),
      confrontedEvidenceId: t.confronted_evidence_id,
      confrontedEvidenceLabel: t.confronted_evidence_label,
      inputModality: t.input_modality === 'voice' ? 'voice' : 'text',
      createdAt: t.created_at,
    }));
  }

  /**
   * Synchronous atomic claim helper usable inside a shared SQLite transaction
   * alongside `SqliteProfileRepository`.
   */
  tryClaimRewardInActiveTx(rawSessionId: string, ownerTokenHash: string): RewardClaimAttemptResult {
    const sessionIdHash = hashSessionId(rawSessionId);
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE sessions
         SET reward_claimed_at = ?, updated_at = ?
         WHERE session_id_hash = ? AND owner_token_hash = ? AND reward_claimed_at IS NULL`,
      )
      .run(nowIso, nowIso, sessionIdHash, ownerTokenHash);

    if (Number(res.changes ?? 0) === 1) {
      return { claimed: true, rewardClaimedAt: nowIso };
    }

    const row = this.db
      .prepare('SELECT reward_claimed_at FROM sessions WHERE session_id_hash = ?')
      .get(sessionIdHash) as { reward_claimed_at: string | null } | undefined;
    return {
      claimed: false,
      rewardClaimedAt: row?.reward_claimed_at ?? nowIso,
    };
  }

  async tryClaimReward(
    rawSessionId: string,
    ownerTokenHash: string,
  ): Promise<RewardClaimAttemptResult> {
    return this.runInTransactionSync(() =>
      this.tryClaimRewardInActiveTx(rawSessionId, ownerTokenHash),
    );
  }

  async isRewardClaimed(rawSessionId: string): Promise<boolean> {
    const sessionIdHash = hashSessionId(rawSessionId);
    const row = this.db
      .prepare('SELECT reward_claimed_at FROM sessions WHERE session_id_hash = ?')
      .get(sessionIdHash) as { reward_claimed_at: string | null } | undefined;
    return Boolean(row?.reward_claimed_at);
  }

  async pruneExpired(nowMs = Date.now()): Promise<number> {
    return this.runInTransactionSync(() => this.pruneExpiredSync(nowMs));
  }

  async count(): Promise<number> {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM sessions').get() as { cnt: number };
    return Number(row.cnt);
  }

  clear(): void {
    this.db.exec('DELETE FROM interrogation_turns; DELETE FROM sessions;');
  }

  close(): void {
    if (!this.ownsConnection || this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
