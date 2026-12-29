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
import {
  withPostgresTransaction,
  type PgClientLike,
  type PgPoolLike,
} from './postgresClient.js';
import {
  hashSessionId,
  type PersistedTurnRecord,
  type RewardClaimAttemptResult,
  type SessionRepository,
} from './sessionRepository.js';

interface PgSessionRow {
  session_id_hash: string;
  owner_token_hash: string;
  case_id: string;
  case_number: string;
  case_source: string;
  phase: string;
  ai_mode_used: string;
  ai_notice: string | null;
  statements_json: unknown;
  lie_ledger_json: unknown;
  inspected_evidence_json: unknown;
  hints_used: number;
  revealed_hints_json: unknown;
  scanner_used: boolean | number;
  scanner_result_json: unknown;
  retry_used_count: number;
  pressured_witness_ids_json: unknown;
  submitted_accusation_json: unknown;
  score_json: unknown;
  reveal_json: unknown;
  reward_grant_json: unknown;
  reward_claimed_at: string | Date | null;
  telemetry_json: unknown;
  last_ask_at: string | number | null;
  created_at: string | Date;
  updated_at: string | Date;
  expires_at: string | Date;
}

interface PgTurnRow {
  id: string;
  session_id_hash: string;
  witness_id: string;
  turn_index: number;
  sender: string;
  text: string;
  timestamp_label: string;
  ai_mode: string | null;
  pressured: boolean | number;
  confronted_evidence_id: string | null;
  confronted_evidence_label: string | null;
  input_modality: string;
  created_at: string | Date;
}

const API_HISTORY_WINDOW = 40;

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
 * Durable ACID PostgreSQL implementation of SessionRepository.
 * Keys strictly on SHA-256(sessionId); raw bearer session tokens are never stored.
 */
export class PostgresSessionRepository implements SessionRepository {
  public readonly provider = 'postgres' as const;
  private readonly pool: PgPoolLike;
  private readonly ownsPool: boolean;
  private readonly maxSessions: number;

  constructor(pool: PgPoolLike, maxSessions = 500, ownsPool = false) {
    this.pool = pool;
    this.maxSessions = maxSessions;
    this.ownsPool = ownsPool;
  }

  getPool(): PgPoolLike {
    return this.pool;
  }

  async close(): Promise<void> {
    if (this.ownsPool) {
      await this.pool.end();
    }
  }

  private async hydrateSession(
    client: PgClientLike,
    row: PgSessionRow,
    rawSessionId?: string,
  ): Promise<GameSession> {
    const turnsRes = await client.query<PgTurnRow>(
      `SELECT id, session_id_hash, witness_id, turn_index, sender, text,
              timestamp_label, ai_mode, pressured, confronted_evidence_id,
              confronted_evidence_label, input_modality, created_at
       FROM interrogation_turns
       WHERE session_id_hash = $1
       ORDER BY witness_id ASC, turn_index ASC`,
      [row.session_id_hash],
    );

    const interrogationHistory: Record<WitnessId, InterrogationMessage[]> = {};
    for (const t of turnsRes.rows) {
      const list = (interrogationHistory[t.witness_id] ??= []);
      list.push({
        id: t.id,
        witnessId: t.witness_id,
        sender: t.sender === 'witness' ? 'witness' : 'detective',
        text: t.text,
        timestamp: t.timestamp_label,
        ...(t.ai_mode ? { mode: t.ai_mode as AiMode } : {}),
        ...(toBool(t.pressured) ? { pressured: true } : {}),
        ...(t.confronted_evidence_id ? { confrontedEvidenceId: t.confronted_evidence_id } : {}),
        ...(t.confronted_evidence_label ? { confrontedEvidenceLabel: t.confronted_evidence_label } : {}),
      });
    }
    for (const wId of Object.keys(interrogationHistory)) {
      if (interrogationHistory[wId].length > API_HISTORY_WINDOW) {
        interrogationHistory[wId] = interrogationHistory[wId].slice(-API_HISTORY_WINDOW);
      }
    }

    const session: GameSession = {
      sessionId: rawSessionId ?? row.session_id_hash,
      caseId: row.case_id as CaseId,
      caseNumber: row.case_number,
      playerTokenHash: row.owner_token_hash,
      createdAt: toIso(row.created_at),
      phase: row.phase as GamePhase,
      aiModeUsed: row.ai_mode_used as AiMode,
      ...(row.ai_notice ? { aiNotice: row.ai_notice } : {}),
      statements: parseJsonColumn<InternalStatement[]>(row.statements_json, []),
      lieLedger: parseJsonColumn<SecretLieEntry[]>(row.lie_ledger_json, []),
      interrogationHistory,
      inspectedEvidenceIds: parseJsonColumn<string[]>(row.inspected_evidence_json, []),
      hintsUsed: Number(row.hints_used),
      revealedHints: parseJsonColumn<RevealedHint[]>(row.revealed_hints_json, []),
      scannerUsed: toBool(row.scanner_used),
      retryUsedCount: Number(row.retry_used_count),
      pressuredWitnessIds: parseJsonColumn<string[]>(row.pressured_witness_ids_json, []),
      telemetry: parseJsonColumn<AgentExecutionTelemetry[]>(row.telemetry_json, []),
    };

    const scannerResult = parseJsonColumn<ScannerResult | null>(row.scanner_result_json, null);
    if (scannerResult) session.scannerResult = scannerResult;
    const submittedAccusation = parseJsonColumn<PlayerAccusationInput | null>(
      row.submitted_accusation_json,
      null,
    );
    if (submittedAccusation) session.submittedAccusation = submittedAccusation;
    const score = parseJsonColumn<ScoreBreakdown | null>(row.score_json, null);
    if (score) session.score = score;
    const reveal = parseJsonColumn<RevealPayload | null>(row.reveal_json, null);
    if (reveal) session.revealedPayload = reveal;
    const rewardGrant = parseJsonColumn<RewardGrantSummary | null>(row.reward_grant_json, null);
    if (rewardGrant) session.rewardGrant = rewardGrant;
    if (row.last_ask_at !== null && row.last_ask_at !== undefined) {
      session.lastAskAt = Number(row.last_ask_at);
    }

    return session;
  }

  async create(session: GameSession, ttlMs: number): Promise<void> {
    const idHash = hashSessionId(session.sessionId);
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + ttlMs).toISOString();

    await withPostgresTransaction(this.pool, async (client) => {
      await client.query('DELETE FROM sessions WHERE expires_at <= $1', [nowIso]);
      await client.query(
        `INSERT INTO sessions (
          session_id_hash, owner_token_hash, case_id, case_number, case_source,
          phase, ai_mode_used, ai_notice, statements_json, lie_ledger_json,
          inspected_evidence_json, hints_used, revealed_hints_json,
          scanner_used, scanner_result_json, retry_used_count,
          pressured_witness_ids_json, submitted_accusation_json,
          score_json, reveal_json, reward_grant_json, reward_claimed_at,
          telemetry_json, last_ask_at, created_at, updated_at, expires_at
        ) VALUES (
          $1, $2, $3, $4, 'official',
          $5, $6, $7, $8::jsonb, $9::jsonb,
          $10::jsonb, $11, $12::jsonb,
          $13, $14::jsonb, $15,
          $16::jsonb, $17::jsonb,
          $18::jsonb, $19::jsonb, $20::jsonb, NULL,
          $21::jsonb, $22, $23, $24, $25
        )`,
        [
          idHash,
          session.playerTokenHash ?? '',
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
          session.scannerUsed,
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
          expiresIso,
        ],
      );

      if (this.maxSessions > 0) {
        const cntRes = await client.query<{ cnt: string | number }>(
          'SELECT COUNT(*) AS cnt FROM sessions',
        );
        const total = Number(cntRes.rows[0]?.cnt ?? 0);
        if (total > this.maxSessions) {
          await client.query(
            `DELETE FROM sessions
             WHERE session_id_hash IN (
               SELECT session_id_hash FROM sessions
               ORDER BY updated_at ASC
               LIMIT $1
             )`,
            [total - this.maxSessions],
          );
        }
      }
    });
  }

  async findBySessionId(rawSessionId: string): Promise<GameSession | undefined> {
    const idHash = hashSessionId(rawSessionId);
    const nowIso = new Date().toISOString();
    const client = await this.pool.connect();
    try {
      const res = await client.query<PgSessionRow>(
        'SELECT * FROM sessions WHERE session_id_hash = $1',
        [idHash],
      );
      const row = res.rows[0];
      if (!row) return undefined;
      if (toIso(row.expires_at) <= nowIso) {
        await client.query('DELETE FROM sessions WHERE session_id_hash = $1', [idHash]);
        return undefined;
      }
      return await this.hydrateSession(client, row, rawSessionId);
    } finally {
      client.release();
    }
  }

  async findLatestByOwner(ownerTokenHash: string): Promise<GameSession | undefined> {
    const nowIso = new Date().toISOString();
    const client = await this.pool.connect();
    try {
      const res = await client.query<PgSessionRow>(
        `SELECT * FROM sessions
         WHERE owner_token_hash = $1 AND expires_at > $2
         ORDER BY updated_at DESC
         LIMIT 1`,
        [ownerTokenHash, nowIso],
      );
      const row = res.rows[0];
      if (!row) return undefined;
      return await this.hydrateSession(client, row);
    } finally {
      client.release();
    }
  }

  async save(session: GameSession, ttlMs: number): Promise<void> {
    const idHash = hashSessionId(session.sessionId);
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + ttlMs).toISOString();

    await this.pool.query(
      `UPDATE sessions SET
        phase = $2,
        ai_mode_used = $3,
        ai_notice = $4,
        statements_json = $5::jsonb,
        lie_ledger_json = $6::jsonb,
        inspected_evidence_json = $7::jsonb,
        hints_used = $8,
        revealed_hints_json = $9::jsonb,
        scanner_used = $10,
        scanner_result_json = $11::jsonb,
        retry_used_count = $12,
        pressured_witness_ids_json = $13::jsonb,
        submitted_accusation_json = $14::jsonb,
        score_json = $15::jsonb,
        reveal_json = $16::jsonb,
        reward_grant_json = $17::jsonb,
        telemetry_json = $18::jsonb,
        last_ask_at = $19,
        updated_at = $20,
        expires_at = $21
       WHERE session_id_hash = $1`,
      [
        idHash,
        session.phase,
        session.aiModeUsed,
        session.aiNotice ?? null,
        JSON.stringify(session.statements),
        JSON.stringify(session.lieLedger),
        JSON.stringify(session.inspectedEvidenceIds),
        session.hintsUsed,
        JSON.stringify(session.revealedHints),
        session.scannerUsed,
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
        expiresIso,
      ],
    );
  }

  async appendTurns(
    rawSessionId: string,
    witnessId: WitnessId,
    turns: InterrogationMessage[],
  ): Promise<void> {
    if (turns.length === 0) return;
    const idHash = hashSessionId(rawSessionId);
    const nowIso = new Date().toISOString();

    await withPostgresTransaction(this.pool, async (client) => {
      const idxRes = await client.query<{ next_idx: number }>(
        'SELECT COALESCE(MAX(turn_index), -1) + 1 AS next_idx FROM interrogation_turns WHERE session_id_hash = $1 AND witness_id = $2',
        [idHash, witnessId],
      );
      let nextIdx = Number(idxRes.rows[0]?.next_idx ?? 0);

      for (const turn of turns) {
        await client.query(
          `INSERT INTO interrogation_turns (
            id, session_id_hash, witness_id, turn_index, sender, text,
            timestamp_label, ai_mode, pressured, confronted_evidence_id,
            confronted_evidence_label, input_modality, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'text', $12)
          ON CONFLICT (id) DO NOTHING`,
          [
            turn.id,
            idHash,
            witnessId,
            nextIdx,
            turn.sender,
            turn.text,
            turn.timestamp,
            turn.mode ?? null,
            Boolean(turn.pressured),
            turn.confrontedEvidenceId ?? null,
            turn.confrontedEvidenceLabel ?? null,
            nowIso,
          ],
        );
        nextIdx += 1;
      }

      await client.query(
        'UPDATE sessions SET updated_at = $2 WHERE session_id_hash = $1',
        [idHash, nowIso],
      );
    });
  }

  async listAllTurnsForWitness(
    rawSessionId: string,
    witnessId: WitnessId,
  ): Promise<PersistedTurnRecord[]> {
    const idHash = hashSessionId(rawSessionId);
    const res = await this.pool.query<PgTurnRow>(
      `SELECT id, session_id_hash, witness_id, turn_index, sender, text,
              timestamp_label, ai_mode, pressured, confronted_evidence_id,
              confronted_evidence_label, input_modality, created_at
       FROM interrogation_turns
       WHERE session_id_hash = $1 AND witness_id = $2
       ORDER BY turn_index ASC`,
      [idHash, witnessId],
    );
    return res.rows.map((t) => ({
      id: t.id,
      witnessId: t.witness_id,
      turnIndex: Number(t.turn_index),
      sender: t.sender === 'witness' ? 'witness' : 'detective',
      text: t.text,
      timestamp: t.timestamp_label,
      ...(t.ai_mode ? { mode: t.ai_mode as AiMode } : {}),
      ...(toBool(t.pressured) ? { pressured: true } : {}),
      ...(t.confronted_evidence_id ? { confrontedEvidenceId: t.confronted_evidence_id } : {}),
      ...(t.confronted_evidence_label ? { confrontedEvidenceLabel: t.confronted_evidence_label } : {}),
      inputModality: t.input_modality === 'voice' ? 'voice' : 'text',
      createdAt: toIso(t.created_at),
    }));
  }

  async tryClaimRewardInActiveTx(
    client: PgClientLike,
    rawSessionId: string,
    ownerTokenHash: string,
  ): Promise<RewardClaimAttemptResult> {
    const idHash = hashSessionId(rawSessionId);
    const nowIso = new Date().toISOString();

    const updateRes = await client.query<{ reward_claimed_at: string | Date }>(
      `UPDATE sessions
       SET reward_claimed_at = $3, updated_at = $3
       WHERE session_id_hash = $1 AND owner_token_hash = $2 AND reward_claimed_at IS NULL
       RETURNING reward_claimed_at`,
      [idHash, ownerTokenHash, nowIso],
    );
    if ((updateRes.rowCount ?? updateRes.rows.length) > 0) {
      return {
        claimed: true,
        rewardClaimedAt: toIso(updateRes.rows[0]?.reward_claimed_at ?? nowIso),
      };
    }

    const existing = await client.query<{ reward_claimed_at: string | Date | null }>(
      'SELECT reward_claimed_at FROM sessions WHERE session_id_hash = $1 AND owner_token_hash = $2',
      [idHash, ownerTokenHash],
    );
    return {
      claimed: false,
      rewardClaimedAt: toIso(existing.rows[0]?.reward_claimed_at ?? nowIso),
    };
  }

  async tryClaimReward(
    rawSessionId: string,
    ownerTokenHash: string,
  ): Promise<RewardClaimAttemptResult> {
    return withPostgresTransaction(this.pool, (client) =>
      this.tryClaimRewardInActiveTx(client, rawSessionId, ownerTokenHash),
    );
  }

  async isRewardClaimed(rawSessionId: string): Promise<boolean> {
    const idHash = hashSessionId(rawSessionId);
    const res = await this.pool.query<{ reward_claimed_at: string | Date | null }>(
      'SELECT reward_claimed_at FROM sessions WHERE session_id_hash = $1',
      [idHash],
    );
    return Boolean(res.rows[0]?.reward_claimed_at);
  }

  async pruneExpired(nowMs = Date.now()): Promise<number> {
    const res = await this.pool.query(
      'DELETE FROM sessions WHERE expires_at <= $1',
      [new Date(nowMs).toISOString()],
    );
    return Number(res.rowCount ?? 0);
  }

  async count(): Promise<number> {
    const res = await this.pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM sessions',
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }
}
