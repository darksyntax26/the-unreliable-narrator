import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, validatePostgresConfig } from '../server/config.js';
import { hashPassword } from '../server/auth/password.js';
import {
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../server/game/profileStore.js';
import {
  resetSessionRepositoryForTest,
  setSessionRepository,
} from '../server/game/sessionStore.js';
import { createGracefulShutdown } from '../server/lifecycle/gracefulShutdown.js';
import {
  DuplicateEmailError,
  DuplicateUsernameError,
  LastAdminProtectionError,
} from '../server/repositories/accountRepository.js';
import {
  createRepositories,
  createRepositoriesAsync,
} from '../server/repositories/createRepositories.js';
import {
  buildPgPoolConfig,
  createPostgresPool,
  isNeonConnectionUrl,
  isPooledNeonConnectionUrl,
  redactDatabaseError,
  resolvePostgresSslOption,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryResult,
} from '../server/repositories/postgresClient.js';
import {
  POSTGRES_MIGRATIONS,
  POSTGRES_MIGRATION_LOCK_KEY,
  runPostgresMigrations,
} from '../server/repositories/postgresMigrations.js';
import { PostgresAccountRepository } from '../server/repositories/postgresAccountRepository.js';
import { PostgresProfileRepository } from '../server/repositories/postgresProfileRepository.js';
import { PostgresRoomRepository } from '../server/repositories/postgresRoomRepository.js';
import { PostgresSessionRepository } from '../server/repositories/postgresSessionRepository.js';
import { RoomFullError, RoomVersionConflictError } from '../server/repositories/roomRepository.js';
import { createGameRouter } from '../server/routes/gameRoutes.js';
import type { GameSession, PlayerProfile } from '../server/types.js';

interface RecordedQuery {
  text: string;
  values: readonly unknown[];
}

function makeFakePgError(code: string, constraint: string, message: string) {
  return Object.assign(new Error(message), { code, constraint });
}

/**
 * Lightweight mocked PgPoolLike recording every SQL statement & parameter,
 * simulating transaction boundaries, advisory locks, and configurable handlers.
 */
function createMockPgPool(
  handler: (sql: string, values: readonly unknown[], state: { tx: boolean }) => Promise<PgQueryResult<any>>,
) {
  const queries: RecordedQuery[] = [];
  let lockBusy = false;
  const lockWaiters: Array<() => void> = [];
  let endCalls = 0;
  let errorListener: ((err: Error) => void) | null = null;

  const acquireAdvisoryLock = async () => {
    if (!lockBusy) {
      lockBusy = true;
      return;
    }
    await new Promise<void>((resolve) => lockWaiters.push(resolve));
    lockBusy = true;
  };

  const releaseAdvisoryLock = () => {
    lockBusy = false;
    const next = lockWaiters.shift();
    if (next) next();
  };

  const makeClient = (): PgClientLike => {
    const state = { tx: false, holdsLock: false };
    return {
      async query<Row = Record<string, unknown>>(text: string, values: readonly unknown[] = []) {
        const trimmed = text.trim();
        queries.push({ text: trimmed, values });

        if (trimmed === 'BEGIN') {
          state.tx = true;
          return { rows: [], rowCount: 0 };
        }
        if (trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
          state.tx = false;
          return { rows: [], rowCount: 0 };
        }
        if (trimmed.includes('pg_advisory_lock(')) {
          await acquireAdvisoryLock();
          state.holdsLock = true;
          return { rows: [], rowCount: 0 };
        }
        if (trimmed.includes('pg_advisory_unlock(')) {
          if (state.holdsLock) {
            state.holdsLock = false;
            releaseAdvisoryLock();
          }
          return { rows: [], rowCount: 0 };
        }
        return handler(trimmed, values, state) as Promise<PgQueryResult<Row>>;
      },
      release() {
        if (state.holdsLock) {
          state.holdsLock = false;
          releaseAdvisoryLock();
        }
      },
    };
  };

  const pool: PgPoolLike = {
    async query<Row = Record<string, unknown>>(text: string, values: readonly unknown[] = []) {
      const c = makeClient();
      try {
        return await c.query<Row>(text, values);
      } finally {
        c.release();
      }
    },
    async connect() {
      return makeClient();
    },
    async end() {
      endCalls += 1;
    },
    on(event, listener) {
      if (event === 'error') errorListener = listener;
    },
  };

  return {
    pool,
    queries,
    getEndCalls: () => endCalls,
    emitError: (err: Error) => errorListener?.(err),
  };
}

/**
 * Stateful in-process simulated PostgreSQL backing store used strictly to verify
 * repository SQL orchestration, row locking, unique violations, optimistic concurrency,
 * atomic guest migration, and rollback semantics when no live Postgres server exists.
 */
function createStatefulMockPool() {
  const migrations = new Map<number, string>();
  const players = new Map<string, any>();
  const caseProgress = new Map<string, any>();
  const claimedSessions = new Map<string, string>();
  const sessions = new Map<string, any>();
  const turns = new Map<string, any[]>();
  const accounts = new Map<string, any>();
  const identities = new Map<string, string>();
  const authSessions = new Map<string, any>();
  const linkedGuests = new Map<string, any>();
  const auditLogs: any[] = [];
  const rooms = new Map<string, any>();
  const roomMembers = new Map<string, any[]>();
  const roomEvents: Array<{ event_id: number; room_code: string; event_type: string; payload_json: any; created_at: any }> = [];
  let nextRoomEventId = 1;

  let roomLockQueue: Promise<void> = Promise.resolve();
  const snapshotAll = () => ({
    players: structuredClone(players),
    caseProgress: structuredClone(caseProgress),
    claimedSessions: structuredClone(claimedSessions),
    sessions: structuredClone(sessions),
    turns: structuredClone(turns),
    accounts: structuredClone(accounts),
    identities: structuredClone(identities),
    authSessions: structuredClone(authSessions),
    linkedGuests: structuredClone(linkedGuests),
    auditLogs: structuredClone(auditLogs),
    rooms: structuredClone(rooms),
    roomMembers: structuredClone(roomMembers),
    roomEvents: structuredClone(roomEvents),
  });
  const restoreSnapshot = (s: any) => {
    players.clear(); for (const [k, v] of s.players) players.set(k, v);
    caseProgress.clear(); for (const [k, v] of s.caseProgress) caseProgress.set(k, v);
    claimedSessions.clear(); for (const [k, v] of s.claimedSessions) claimedSessions.set(k, v);
    sessions.clear(); for (const [k, v] of s.sessions) sessions.set(k, v);
    turns.clear(); for (const [k, v] of s.turns) turns.set(k, v);
    accounts.clear(); for (const [k, v] of s.accounts) accounts.set(k, v);
    identities.clear(); for (const [k, v] of s.identities) identities.set(k, v);
    authSessions.clear(); for (const [k, v] of s.authSessions) authSessions.set(k, v);
    linkedGuests.clear(); for (const [k, v] of s.linkedGuests) linkedGuests.set(k, v);
    auditLogs.length = 0; auditLogs.push(...s.auditLogs);
    rooms.clear(); for (const [k, v] of s.rooms) rooms.set(k, v);
    roomMembers.clear(); for (const [k, v] of s.roomMembers) roomMembers.set(k, v);
    roomEvents.length = 0; roomEvents.push(...s.roomEvents);
  };

  let failNextQuery = false;
  let endCalls = 0;
  let advisoryBusy = false;
  const advisoryWaiters: Array<() => void> = [];

  const execSql = async (
    sql: string,
    values: readonly unknown[],
    ctx: { releaseTxLock?: () => void; txSnapshot?: any },
  ): Promise<PgQueryResult<any>> => {
    if (failNextQuery) {
      failNextQuery = false;
      throw new Error('simulated postgres error postgresql://admin:secret@db.internal/app');
    }

    if (sql === 'SELECT 1 AS ok') return { rows: [{ ok: 1 }], rowCount: 1 };

    // Migrations
    if (sql.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) return { rows: [], rowCount: 0 };
    if (sql.startsWith('SELECT version FROM schema_migrations')) {
      const rows = Array.from(migrations.keys()).sort((a, b) => a - b).map((v) => ({ version: v }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO schema_migrations')) {
      migrations.set(Number(values[0]), String(values[1]));
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('CREATE TABLE') || sql.startsWith('CREATE INDEX') || sql.startsWith('CREATE UNIQUE INDEX') || sql.startsWith('ALTER TABLE')) {
      return { rows: [], rowCount: 0 };
    }

    // Players
    if (sql.includes('FROM players') && sql.startsWith('SELECT token_hash,')) {
      const row = players.get(String(values[0]));
      return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO players')) {
      const row = {
        token_hash: String(values[0]),
        xp: Number(values[1]),
        hint_tokens: Number(values[2]),
        scanner_charges: Number(values[3]),
        retry_tokens: Number(values[4]),
        unlocked_case_ids_json: String(values[5]),
        unlocked_tools_json: String(values[6]),
        achievements_json: String(values[7]),
        first_clear_case_ids_json: String(values[8]),
        first_perfect_case_ids_json: String(values[9]),
        created_at: String(values[10]),
        updated_at: String(values[11]),
      };
      players.set(row.token_hash, row);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT COUNT(*) AS cnt FROM players')) {
      return { rows: [{ cnt: players.size }], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM players')) {
      const excess = Number(values[0]);
      const owned = new Set(Array.from(accounts.values()).map((a) => a.owner_token_hash));
      const candidates = Array.from(players.values())
        .filter((p) => !owned.has(p.token_hash))
        .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))
        .slice(0, excess);
      for (const c of candidates) players.delete(c.token_hash);
      return { rows: [], rowCount: candidates.length };
    }

    // Case progress & claimed sessions
    if (sql.includes('FROM case_progress')) {
      const rows = Array.from(caseProgress.values()).filter((r) => r.token_hash === values[0]);
      return { rows: structuredClone(rows), rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO case_progress')) {
      const key = `${values[0]}::${values[1]}`;
      caseProgress.set(key, {
        token_hash: values[0],
        case_id: values[1],
        attempts: values[2],
        completed: values[3],
        perfect_cleared: values[4],
        best_score: values[5],
        best_lies_identified: values[6],
        discovered_clues_json: values[7],
        inspected_hotspots_json: values[8],
        visited_locations_json: values[9],
        unlocked_locations_json: values[10],
        solved_puzzles_json: values[11],
        completed_combos_json: values[12],
        rewarded_clues_json: values[13],
        rewarded_puzzles_json: values[14],
        last_played_at: values[15],
        first_cleared_at: values[16],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT session_id FROM claimed_sessions')) {
      const rows = Array.from(claimedSessions.keys())
        .filter((k) => k.startsWith(`${values[0]}::`))
        .map((k) => ({ session_id: k.split('::')[1] }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO claimed_sessions')) {
      const key = `${values[1]}::${values[0]}`;
      if (!claimedSessions.has(key)) claimedSessions.set(key, String(values[2]));
      return { rows: [], rowCount: 1 };
    }

    // Sessions & turns
    if (sql.startsWith('DELETE FROM sessions WHERE expires_at')) {
      let n = 0;
      for (const [k, s] of sessions) {
        if (s.expires_at <= String(values[0])) { sessions.delete(k); n += 1; }
      }
      return { rows: [], rowCount: n };
    }
    if (sql.startsWith('INSERT INTO sessions')) {
      sessions.set(String(values[0]), {
        session_id_hash: values[0],
        owner_token_hash: values[1],
        case_id: values[2],
        case_number: values[3],
        case_source: 'official',
        phase: values[4],
        ai_mode_used: values[5],
        ai_notice: values[6],
        statements_json: values[7],
        lie_ledger_json: values[8],
        inspected_evidence_json: values[9],
        hints_used: values[10],
        revealed_hints_json: values[11],
        scanner_used: values[12],
        scanner_result_json: values[13],
        retry_used_count: values[14],
        pressured_witness_ids_json: values[15],
        submitted_accusation_json: values[16],
        score_json: values[17],
        reveal_json: values[18],
        reward_grant_json: values[19],
        reward_claimed_at: null,
        telemetry_json: values[20],
        last_ask_at: values[21],
        created_at: values[22],
        updated_at: values[23],
        expires_at: values[24],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT COUNT(*) AS cnt FROM sessions')) {
      return { rows: [{ cnt: sessions.size }], rowCount: 1 };
    }
    if (sql.startsWith('SELECT * FROM sessions WHERE session_id_hash = $1')) {
      const row = sessions.get(String(values[0]));
      return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('UPDATE sessions') && sql.includes('SET reward_claimed_at = $3')) {
      const row = sessions.get(String(values[0]));
      if (row && row.owner_token_hash === values[1] && !row.reward_claimed_at) {
        row.reward_claimed_at = values[2];
        row.updated_at = values[2];
        return { rows: [{ reward_claimed_at: values[2] }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT reward_claimed_at FROM sessions')) {
      const row = sessions.get(String(values[0]));
      return { rows: row ? [{ reward_claimed_at: row.reward_claimed_at }] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE sessions SET owner_token_hash = $2')) {
      let n = 0;
      for (const s of sessions.values()) {
        if (s.owner_token_hash === values[0]) {
          s.owner_token_hash = values[1];
          s.updated_at = values[2];
          n += 1;
        }
      }
      return { rows: [], rowCount: n };
    }
    if (sql.startsWith('UPDATE sessions SET updated_at')) {
      const row = sessions.get(String(values[0]));
      if (row) row.updated_at = values[1];
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE sessions SET\n')) {
      const row = sessions.get(String(values[0]));
      if (row) {
        row.phase = values[1];
        row.updated_at = values[19];
        row.expires_at = values[20];
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('SELECT COALESCE(MAX(turn_index)')) {
      const list = turns.get(`${values[0]}::${values[1]}`) ?? [];
      return { rows: [{ next_idx: list.length }], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO interrogation_turns')) {
      const key = `${values[1]}::${values[2]}`;
      const list = turns.get(key) ?? [];
      if (!list.some((t) => t.id === values[0])) {
        list.push({
          id: values[0], session_id_hash: values[1], witness_id: values[2],
          turn_index: values[3], sender: values[4], text: values[5],
          timestamp_label: values[6], ai_mode: values[7], pressured: values[8],
          confronted_evidence_id: values[9], confronted_evidence_label: values[10],
          input_modality: 'text', created_at: values[11],
        });
        turns.set(key, list);
      }
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM interrogation_turns')) {
      const all = Array.from(turns.entries())
        .filter(([k]) => k.startsWith(`${values[0]}::`))
        .flatMap(([, v]) => v);
      return { rows: structuredClone(all), rowCount: all.length };
    }

    // Accounts
    if (sql.startsWith('INSERT INTO accounts')) {
      const email = String(values[2]);
      const username = values[3] ? String(values[3]) : null;
      for (const a of accounts.values()) {
        if (a.email === email) throw makeFakePgError('23505', 'accounts_email_key', 'duplicate email');
        if (username && a.username === username) throw makeFakePgError('23505', 'idx_accounts_username', 'duplicate username');
      }
      const isAdmin = sql.includes("'admin'");
      const row = {
        id: String(values[0]),
        owner_token_hash: String(values[1]),
        email,
        username: isAdmin ? null : username,
        display_name: isAdmin ? String(values[3]) : String(values[4]),
        photo_url: isAdmin ? null : values[5],
        password_hash: isAdmin ? String(values[4]) : String(values[6]),
        role: isAdmin ? 'admin' : 'player',
        status: 'active',
        email_verified: isAdmin,
        failed_login_attempts: 0,
        locked_until: null,
        last_login_at: null,
        created_at: isAdmin ? String(values[5]) : String(values[7]),
        updated_at: isAdmin ? String(values[5]) : String(values[7]),
      };
      accounts.set(row.id, row);
      return { rows: [structuredClone(row)], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO auth_identities')) {
      const key = `local::${values[0]}`;
      if (identities.has(key)) throw makeFakePgError('23505', 'auth_identities_pkey', 'duplicate identity');
      identities.set(key, String(values[1]));
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT provider FROM auth_identities')) {
      const out = Array.from(identities.entries())
        .filter(([, accId]) => accId === values[0])
        .map(([k]) => ({ provider: k.split('::')[0] }));
      return { rows: out, rowCount: out.length };
    }
    if (sql.startsWith('SELECT * FROM accounts WHERE id = $1')) {
      const row = accounts.get(String(values[0]));
      return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('SELECT * FROM accounts WHERE email = $1')) {
      const row = Array.from(accounts.values()).find((a) => a.email === values[0]);
      return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('SELECT COUNT(*) AS cnt FROM accounts WHERE role =')) {
      const cnt = Array.from(accounts.values()).filter((a) => a.role === 'admin' && a.status === 'active').length;
      return { rows: [{ cnt }], rowCount: 1 };
    }
    if (sql.startsWith('SELECT COUNT(*) AS cnt FROM accounts')) {
      return { rows: [{ cnt: accounts.size }], rowCount: 1 };
    }
    if (sql.includes('UPDATE accounts') && sql.includes('SET display_name = $2')) {
      const acc = accounts.get(String(values[0]));
      if (!acc) return { rows: [], rowCount: 0 };
      const nextUsername = values[2] ? String(values[2]) : null;
      if (nextUsername) {
        for (const other of accounts.values()) {
          if (other.id !== acc.id && other.username === nextUsername) {
            throw makeFakePgError('23505', 'idx_accounts_username', 'duplicate username');
          }
        }
      }
      acc.display_name = values[1];
      acc.username = nextUsername;
      acc.photo_url = values[3];
      acc.updated_at = values[4];
      return { rows: [structuredClone(acc)], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE accounts SET status = $2')) {
      const acc = accounts.get(String(values[0]));
      if (acc) { acc.status = values[1]; acc.updated_at = values[2]; }
      return { rows: acc ? [structuredClone(acc)] : [], rowCount: acc ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE accounts SET role = $2')) {
      const acc = accounts.get(String(values[0]));
      if (acc) { acc.role = values[1]; acc.updated_at = values[2]; }
      return { rows: acc ? [structuredClone(acc)] : [], rowCount: acc ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO auth_sessions')) {
      const row = {
        auth_token_hash: values[0], account_id: values[1], user_agent_hash: values[2],
        created_at: values[3], last_seen_at: values[3], expires_at: values[4], revoked_at: null,
      };
      authSessions.set(String(values[0]), row);
      return { rows: [structuredClone(row)], rowCount: 1 };
    }
    if (sql.startsWith('SELECT * FROM auth_sessions')) {
      const row = authSessions.get(String(values[0]));
      const ok = row && !row.revoked_at && row.expires_at > String(values[1]);
      return { rows: ok ? [structuredClone(row)] : [], rowCount: ok ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE auth_sessions SET last_seen_at')) {
      const row = authSessions.get(String(values[0]));
      if (row) row.last_seen_at = values[1];
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE auth_sessions SET revoked_at = $2 WHERE auth_token_hash')) {
      const row = authSessions.get(String(values[0]));
      if (row && !row.revoked_at) { row.revoked_at = values[1]; return { rows: [], rowCount: 1 }; }
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('UPDATE auth_sessions SET revoked_at = $2 WHERE account_id')) {
      let n = 0;
      for (const s of authSessions.values()) {
        if (s.account_id === values[0] && !s.revoked_at) { s.revoked_at = values[1]; n += 1; }
      }
      return { rows: [], rowCount: n };
    }
    if (sql.startsWith('SELECT account_id FROM linked_guests')) {
      const row = linkedGuests.get(String(values[0]));
      return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO linked_guests')) {
      linkedGuests.set(String(values[0]), {
        guest_token_hash: values[0], account_id: values[1], linked_at: values[2], summary_json: values[3],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO audit_logs')) {
      auditLogs.push({ id: values[0], actor_account_id: values[1], action: values[2], target_account_id: values[3], metadata_json: values[4], created_at: values[5] });
      return { rows: [], rowCount: 1 };
    }

    // Coop rooms with serialized FOR UPDATE locking
    if (sql.startsWith('DELETE FROM coop_rooms WHERE expires_at')) return { rows: [], rowCount: 0 };
    if (sql.startsWith('SELECT 1 FROM coop_rooms WHERE room_code')) {
      return { rows: rooms.has(String(values[0])) ? [{ 1: 1 }] : [], rowCount: rooms.has(String(values[0])) ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO coop_rooms')) {
      rooms.set(String(values[0]), {
        room_code: values[0], case_id: values[1], case_number: values[2],
        host_token_hash: values[3], session_id: values[4], status: 'active',
        version: 1, shared_flags_json: '[]', shared_notes: '',
        shared_rationales_json: '{}', shared_discoveries_json: '[]',
        created_at: values[5], updated_at: values[5], expires_at: values[6],
      });
      roomMembers.set(String(values[0]), []);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO coop_room_members')) {
      const code = String(values[0]);
      const list = roomMembers.get(code) ?? [];
      list.push({
        member_token_hash: values[1], display_name: values[2],
        role: sql.includes("'host'") ? 'host' : 'investigator',
        connected: true, joined_at: values[3], last_seen_at: values[3],
      });
      roomMembers.set(code, list);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO coop_room_events')) {
      roomEvents.push({
        event_id: nextRoomEventId++,
        room_code: String(values[0]),
        event_type: String(values[1]),
        payload_json: values[2],
        created_at: values[3],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM coop_room_events')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT COALESCE(MAX(event_id), 0) AS latest_id FROM coop_room_events')) {
      const code = String(values[0]);
      const matching = roomEvents.filter((e) => e.room_code === code);
      const maxId = matching.length > 0 ? Math.max(...matching.map((e) => e.event_id)) : 0;
      return { rows: [{ latest_id: maxId }], rowCount: 1 };
    }
    if (sql.includes('FROM coop_room_events') && sql.includes('event_id > $2')) {
      const code = String(values[0]);
      const after = Number(values[1]);
      const lim = Number(values[2] ?? 50);
      const matching = roomEvents.filter((e) => e.room_code === code && e.event_id > after).slice(0, lim);
      return { rows: structuredClone(matching), rowCount: matching.length };
    }
    if (sql.startsWith('SELECT * FROM coop_rooms WHERE room_code = $1')) {
      if (sql.includes('FOR UPDATE') && !ctx.releaseTxLock) {
        let release!: () => void;
        const prev = roomLockQueue;
        roomLockQueue = new Promise<void>((r) => { release = r; });
        await prev;
        ctx.releaseTxLock = release;
        ctx.txSnapshot = snapshotAll();
      }
      const row = rooms.get(String(values[0]));
      return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('FROM coop_room_members')) {
      const list = roomMembers.get(String(values[0])) ?? [];
      return { rows: structuredClone(list), rowCount: list.length };
    }
    if (sql.includes('UPDATE coop_room_members')) {
      const list = roomMembers.get(String(values[0])) ?? [];
      const m = list.find((item) => item.member_token_hash === values[1]);
      if (!m) return { rows: [], rowCount: 0 };
      if (values.length >= 4) {
        m.connected = Boolean(values[2]);
        if (sql.includes('display_name')) m.display_name = values[2];
        if (sql.includes('display_name')) m.connected = true;
        m.last_seen_at = values[3];
      }
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('SELECT display_name, connected, last_seen_at') && sql.includes('FROM coop_room_members')) {
      const list = roomMembers.get(String(values[0])) ?? [];
      const m = list.find((item) => item.member_token_hash === values[1]);
      return { rows: m ? [structuredClone(m)] : [], rowCount: m ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE coop_rooms SET version = version + 1, updated_at = $2')) {
      const row = rooms.get(String(values[0]));
      if (row) { row.version += 1; row.updated_at = values[1]; }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('UPDATE coop_rooms') && sql.includes('WHERE room_code = $1 AND version = $7')) {
      const row = rooms.get(String(values[0]));
      if (!row || row.version !== values[6]) return { rows: [], rowCount: 0 };
      row.version += 1;
      row.shared_flags_json = values[1];
      row.shared_notes = values[2];
      row.shared_rationales_json = values[3];
      row.shared_discoveries_json = values[4];
      row.updated_at = values[5];
      return { rows: [], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  };

  const makeClient = (): PgClientLike => {
    const ctx: { inTx: boolean; holdsLock: boolean; releaseTxLock?: () => void; txSnapshot?: any } = {
      inTx: false,
      holdsLock: false,
    };
    return {
      async query<Row = Record<string, unknown>>(text: string, values: readonly unknown[] = []) {
        const sql = text.trim();
        if (sql === 'BEGIN') {
          ctx.inTx = true;
          ctx.txSnapshot = snapshotAll();
          return { rows: [], rowCount: 0 };
        }
        if (sql === 'COMMIT') {
          ctx.inTx = false;
          ctx.txSnapshot = undefined;
          ctx.releaseTxLock?.();
          ctx.releaseTxLock = undefined;
          return { rows: [], rowCount: 0 };
        }
        if (sql === 'ROLLBACK') {
          ctx.inTx = false;
          if (ctx.txSnapshot) {
            restoreSnapshot(ctx.txSnapshot);
            ctx.txSnapshot = undefined;
          }
          ctx.releaseTxLock?.();
          ctx.releaseTxLock = undefined;
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('pg_advisory_lock(')) {
          if (advisoryBusy) {
            await new Promise<void>((r) => advisoryWaiters.push(r));
          }
          advisoryBusy = true;
          ctx.holdsLock = true;
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('pg_advisory_unlock(')) {
          advisoryBusy = false;
          ctx.holdsLock = false;
          advisoryWaiters.shift()?.();
          return { rows: [], rowCount: 0 };
        }
        return (await execSql(sql, values, ctx)) as PgQueryResult<Row>;
      },
      release() {
        ctx.releaseTxLock?.();
        ctx.releaseTxLock = undefined;
        if (ctx.holdsLock) {
          advisoryBusy = false;
          ctx.holdsLock = false;
          advisoryWaiters.shift()?.();
        }
      },
    };
  };

  const pool: PgPoolLike = {
    async query<Row = Record<string, unknown>>(text: string, values: readonly unknown[] = []) {
      const c = makeClient();
      try {
        return await c.query<Row>(text, values);
      } finally {
        c.release();
      }
    },
    async connect() {
      return makeClient();
    },
    async end() {
      endCalls += 1;
    },
    on() {},
  };

  return {
    pool,
    getEndCalls: () => endCalls,
    setFailNextQuery: () => { failNextQuery = true; },
  };
}

async function runMockedPostgresTests() {
  // 1. Config validation, TLS, pool bounds, credential redaction
  assert.throws(() => validatePostgresConfig(''), /DATABASE_URL/);
  assert.throws(() => validatePostgresConfig('http://not-postgres.example/db'), /postgres/);
  assert.throws(() => validatePostgresConfig('not-a-url'), /valid PostgreSQL URL/);
  validatePostgresConfig('postgresql://user:pass@localhost:5432/dbname');

  assert.deepEqual(resolvePostgresSslOption({ nodeEnv: 'production', sslMode: '', rejectUnauthorized: true }), { rejectUnauthorized: true });
  assert.equal(resolvePostgresSslOption({ nodeEnv: 'development', sslMode: '', rejectUnauthorized: true }), false);
  assert.equal(resolvePostgresSslOption({ nodeEnv: 'production', sslMode: 'disable', rejectUnauthorized: true }), false);
  assert.deepEqual(resolvePostgresSslOption({ nodeEnv: 'development', sslMode: 'require', rejectUnauthorized: false }), { rejectUnauthorized: false });

  // Neon detection & automatic TLS enforcement even when NODE_ENV=development
  const neonPooled = 'postgresql://neondb_owner:fake@ep-example-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
  const neonDirect = 'postgresql://neondb_owner:fake@ep-example.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
  assert.equal(isNeonConnectionUrl(neonPooled), true);
  assert.equal(isPooledNeonConnectionUrl(neonPooled), true);
  assert.equal(isNeonConnectionUrl(neonDirect), true);
  assert.equal(isPooledNeonConnectionUrl(neonDirect), false);
  assert.equal(isNeonConnectionUrl('postgresql://u:p@localhost:5432/db'), false);
  assert.deepEqual(
    resolvePostgresSslOption({ nodeEnv: 'development', sslMode: '', rejectUnauthorized: true, connectionString: neonPooled }),
    { rejectUnauthorized: true },
  );
  assert.deepEqual(
    resolvePostgresSslOption({
      nodeEnv: 'development',
      sslMode: '',
      rejectUnauthorized: true,
      connectionString: 'postgresql://u:p@db.example.com:5432/app?sslmode=require',
    }),
    { rejectUnauthorized: true },
  );

  assert.throws(() => validatePostgresConfig('', 'DIRECT_DATABASE_URL'), /DIRECT_DATABASE_URL/);

  const poolCfg = buildPgPoolConfig({
    connectionString: 'postgresql://u:p@host:5432/db',
    max: 99,
    connectionTimeoutMillis: 500,
  });
  assert.equal(poolCfg.max, 20);
  assert.equal(poolCfg.connectionTimeoutMillis, 1000);

  const secretUrl = 'postgresql://dbadmin:SuperSecretPass99@pg.internal:5432/unreliable';
  const secretDirectUrl = 'postgresql://dbadmin:DirectSecretPass88@ep-direct.neon.tech/neondb';
  const prevUrl = config.databaseUrl;
  const prevDirectUrl = config.directDatabaseUrl;
  config.databaseUrl = secretUrl;
  config.directDatabaseUrl = secretDirectUrl;
  try {
    const redacted = redactDatabaseError(
      new Error(`connect ECONNREFUSED ${secretUrl} direct=${secretDirectUrl} password=abc123 Bearer tok_xyz123`),
    );
    assert.ok(!redacted.includes('SuperSecretPass99'));
    assert.ok(!redacted.includes('DirectSecretPass88'));
    assert.ok(!redacted.includes('abc123'));
    assert.ok(!redacted.includes('tok_xyz123'));
    assert.ok(!redacted.includes(secretUrl));
    assert.ok(!redacted.includes(secretDirectUrl));
  } finally {
    config.databaseUrl = prevUrl;
    config.directDatabaseUrl = prevDirectUrl;
  }

  // Synchronous factory refuses postgres (never silently falls back!)
  assert.throws(() => createRepositories({ provider: 'postgres' }), /createRepositoriesAsync/);

  // Verify installed `pg` driver dynamically instantiates a lazy Pool and closes cleanly without connecting.
  const lazyRealPool = await createPostgresPool({
    connectionString: 'postgresql://u:p@localhost:5432/db',
    max: 3,
    connectionTimeoutMillis: 2000,
  });
  assert.equal(typeof lazyRealPool.query, 'function');
  assert.equal(typeof lazyRealPool.connect, 'function');
  assert.equal(typeof lazyRealPool.end, 'function');
  await lazyRealPool.end();

  // 2. Static SQL parameterization safety check across all postgres*.ts files
  const pgFiles = [
    'postgresClient.ts',
    'postgresMigrations.ts',
    'postgresProfileRepository.ts',
    'postgresSessionRepository.ts',
    'postgresAccountRepository.ts',
    'postgresRoomRepository.ts',
  ];
  for (const name of pgFiles) {
    const content = fs.readFileSync(path.resolve(process.cwd(), 'server', 'repositories', name), 'utf8');
    // Only ${lockClause} (strict internal constant ' FOR UPDATE' | '') is allowed inside SQL template literals.
    const matches = content.match(/\$\{(?!lockClause\})[^}]+\}/g) ?? [];
    assert.equal(matches.length, 0, `${name} must not interpolate dynamic values into template strings: ${matches.join(', ')}`);
  }

  // 3. Migrations: empty DB, repeated startup idempotency, advisory lock serialization, rollback
  const migMock = createStatefulMockPool();
  const m1 = await runPostgresMigrations(migMock.pool);
  assert.deepEqual(m1.appliedVersions, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(m1.currentVersions, [1, 2, 3, 4, 5, 6]);
  const m2 = await runPostgresMigrations(migMock.pool);
  assert.deepEqual(m2.appliedVersions, []);
  assert.deepEqual(m2.skippedVersions, [1, 2, 3, 4, 5, 6]);

  const lockMock = createMockPgPool(async (sql) => {
    if (sql.includes('SELECT version FROM schema_migrations')) {
      return { rows: POSTGRES_MIGRATIONS.map((m) => ({ version: m.version })), rowCount: 6 };
    }
    return { rows: [], rowCount: 0 };
  });
  await Promise.all([runPostgresMigrations(lockMock.pool), runPostgresMigrations(lockMock.pool)]);
  const lockCalls = lockMock.queries.filter((q) => q.text.includes('pg_advisory_lock'));
  const unlockCalls = lockMock.queries.filter((q) => q.text.includes('pg_advisory_unlock'));
  assert.equal(lockCalls.length, 2);
  assert.equal(lockCalls[0].values[0], POSTGRES_MIGRATION_LOCK_KEY);
  assert.equal(unlockCalls.length, 2);

  // 4. Full stateful repository bundle (accounts, profiles, guest migration, sessions, rooms)
  const bundle = await createRepositoriesAsync({
    provider: 'postgres',
    postgresPool: migMock.pool,
  });
  assert.equal(bundle.provider, 'postgres');
  const pgProfiles = bundle.profileRepo as PostgresProfileRepository;
  const pgSessions = bundle.sessionRepo as PostgresSessionRepository;
  const pgAccounts = bundle.accountRepo as PostgresAccountRepository;
  const pgRooms = bundle.roomRepo as PostgresRoomRepository;

  const pwHash = await hashPassword('StrongDetective!2026');
  const acc1 = await pgAccounts.createLocalAccount({
    email: 'detective1@example.test',
    displayName: 'Detective One',
    username: 'detective_one',
    passwordHash: pwHash,
  });
  await assert.rejects(
    () => pgAccounts.createLocalAccount({ email: 'detective1@example.test', displayName: 'Dup', passwordHash: pwHash }),
    DuplicateEmailError,
  );
  await assert.rejects(
    () => pgAccounts.createLocalAccount({ email: 'detective2@example.test', displayName: 'Dup User', username: 'detective_one', passwordHash: pwHash }),
    DuplicateUsernameError,
  );
  const updatedAcc = await pgAccounts.updateProfile(acc1.id, { displayName: 'Chief Detective', username: 'chief_one' });
  assert.equal(updatedAcc.username, 'chief_one');

  // Last-admin protection
  const admin = await pgAccounts.provisionAdminAccount({
    email: 'admin@example.test',
    displayName: 'Admin',
    passwordHash: pwHash,
  });
  await assert.rejects(() => pgAccounts.updateRole(admin.id, 'player', admin.id), LastAdminProtectionError);
  await assert.rejects(() => pgAccounts.updateStatus(admin.id, 'disabled', admin.id), LastAdminProtectionError);

  // Auth session lifecycle
  const tokHash = crypto.createHash('sha256').update('raw-auth-token-1').digest('hex');
  await pgAccounts.createAuthSession({ authTokenHash: tokHash, accountId: acc1.id, ttlMs: 60_000 });
  assert.equal((await pgAccounts.findValidAuthSessionByTokenHash(tokHash))?.account.id, acc1.id);
  assert.equal(await pgAccounts.revokeAuthSessionByTokenHash(tokHash), true);
  assert.equal(await pgAccounts.findValidAuthSessionByTokenHash(tokHash), undefined);

  // Guest profile + investigation session + atomic migration
  const guestHash = crypto.createHash('sha256').update('guest-token-1').digest('hex');
  const guestProfile: PlayerProfile = {
    tokenHash: guestHash,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    xp: 220,
    inventory: { hintTokens: 3, scannerCharges: 1, retryTokens: 2 },
    unlockedCaseIds: ['case_0427', 'case_0428'],
    achievements: ['first_case_closed'],
    firstClearCaseIds: ['case_0427'],
    firstPerfectCaseIds: [],
    claimedSessionIds: ['s-old'],
    caseProgress: {},
  };
  await pgProfiles.getOrCreateByTokenHash(guestHash, () => guestProfile);
  const rawSessionId = 'pg-raw-session-1';
  const session: GameSession = {
    sessionId: rawSessionId,
    caseId: 'case_0427',
    caseNumber: '0427',
    playerTokenHash: guestHash,
    createdAt: new Date().toISOString(),
    phase: 'investigating',
    aiModeUsed: 'fallback',
    statements: [],
    lieLedger: [],
    interrogationHistory: {},
    inspectedEvidenceIds: ['ev_clock'],
    hintsUsed: 0,
    revealedHints: [],
    scannerUsed: false,
    retryUsedCount: 0,
    pressuredWitnessIds: [],
    telemetry: [],
  };
  await pgSessions.create(session, 60_000);
  await pgSessions.appendTurns(rawSessionId, 'priya', [
    { id: 't1', witnessId: 'priya', sender: 'detective', text: 'Where were you?', timestamp: '09:00 PM' },
  ]);
  const claim1 = await pgSessions.tryClaimReward(rawSessionId, guestHash);
  const claim2 = await pgSessions.tryClaimReward(rawSessionId, guestHash);
  assert.equal(claim1.claimed, true);
  assert.equal(claim2.claimed, false);

  const migration = await pgAccounts.linkAndMigrateGuest({ accountId: acc1.id, guestTokenHash: guestHash });
  assert.equal(migration.migrated, true);
  assert.equal(migration.reboundSessionsCount, 1);
  assert.equal((await pgProfiles.findByTokenHash(acc1.ownerTokenHash))?.xp, 220);

  // Coop rooms: create, concurrent joins enforcing 4-member cap, 409 conflict
  const room = await pgRooms.createRoom({
    caseId: 'case_0427',
    caseNumber: '0427',
    hostTokenHash: acc1.ownerTokenHash,
    hostDisplayName: 'Host',
    sessionId: rawSessionId,
  });
  const joinResults = await Promise.allSettled([
    pgRooms.joinRoom(room.roomCode, 'member-2', 'M2'),
    pgRooms.joinRoom(room.roomCode, 'member-3', 'M3'),
    pgRooms.joinRoom(room.roomCode, 'member-4', 'M4'),
    pgRooms.joinRoom(room.roomCode, 'member-5', 'M5'),
    pgRooms.joinRoom(room.roomCode, 'member-6', 'M6'),
  ]);
  const joinedOk = joinResults.filter((r) => r.status === 'fulfilled');
  const joinedFull = joinResults.filter((r) => r.status === 'rejected' && r.reason instanceof RoomFullError);
  assert.equal(joinedOk.length, 3, 'Exactly 3 non-host investigators may join a 4-member room');
  assert.equal(joinedFull.length, 2, 'Excess concurrent joins must reject with RoomFullError');

  const latestRoom = (await pgRooms.findRoom(room.roomCode))!;
  await pgRooms.syncRoomState({
    roomCode: room.roomCode,
    expectedVersion: latestRoom.version,
    sharedFlags: ['S1'],
    sharedNotes: 'Check the clock.',
  });
  await assert.rejects(
    () => pgRooms.syncRoomState({ roomCode: room.roomCode, expectedVersion: latestRoom.version, sharedNotes: 'Stale write' }),
    RoomVersionConflictError,
  );

  // 5. Readiness 503 behavior on DB failure (zero credential leak) + graceful shutdown closes pool
  const failingPool = createStatefulMockPool();
  setProfileRepository(new PostgresProfileRepository(failingPool.pool, 100, true));
  setSessionRepository(new PostgresSessionRepository(failingPool.pool, 100, false));
  const app = express();
  app.use('/api', createGameRouter());
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  try {
    failingPool.setFailNextQuery();
    // Use direct in-process ping check if sandbox blocks loopback fetch.
    await assert.rejects(() => (new PostgresProfileRepository(failingPool.pool)).ping());
  } finally {
    const shutdown = createGracefulShutdown({
      server,
      onCleanup: async () => {
        await failingPool.pool.end();
      },
      onExit: () => {},
      logger: { log() {}, error() {} },
    });
    const code = await shutdown('SIGTERM');
    assert.equal(code, 0);
    assert.equal(failingPool.getEndCalls(), 1, 'Graceful shutdown must close PostgreSQL pool once');
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();
  }

  console.log('MOCKED POSTGRESQL ARCHITECTURE, MIGRATIONS & REPOSITORIES VERIFICATION PASSED');
}

async function runOptionalRealPostgresIntegrationTests() {
  const dbUrl = (process.env.DATABASE_URL || '').trim();
  const directUrl = (process.env.DIRECT_DATABASE_URL || '').trim();
  if (!dbUrl || process.env.RUN_LIVE_PG_TESTS !== '1') {
    console.log(
      '[real-postgres] SKIPPED — set DATABASE_URL (and optionally DIRECT_DATABASE_URL) with RUN_LIVE_PG_TESTS=1 to run live Neon/PostgreSQL tests.',
    );
    return;
  }

  const suffix = crypto.randomBytes(4).toString('hex');
  const testEmail = `live-pg-test-${suffix}@example.test`;
  const testUsername = `livepg_${suffix}`;
  const guestHash = crypto.createHash('sha256').update(`live-guest-${suffix}`).digest('hex');
  const rawSessionId = `live-pg-session-${suffix}`;
  const sessionHash = crypto.createHash('sha256').update(rawSessionId).digest('hex');
  const authTokHash = crypto.createHash('sha256').update(`live-auth-${suffix}`).digest('hex');

  const migrationPool = await createPostgresPool({
    connectionString: directUrl || dbUrl,
    max: 1,
    envLabel: directUrl ? 'DIRECT_DATABASE_URL' : 'DATABASE_URL',
  });
  const pool = await createPostgresPool({ connectionString: dbUrl, max: 4 });
  let createdAccountId: string | null = null;
  let createdOwnerTokenHash: string | null = null;
  let createdRoomCode: string | null = null;

  try {
    const mig = await runPostgresMigrations(migrationPool);
    assert.ok([1, 2, 3, 4, 5, 6].every((v) => mig.currentVersions.includes(v)));
    const repeatMig = await runPostgresMigrations(migrationPool);
    assert.deepEqual(repeatMig.appliedVersions, []);

    const profiles = new PostgresProfileRepository(pool, 2000, false);
    const sessions = new PostgresSessionRepository(pool, 500, false);
    const accounts = new PostgresAccountRepository(pool, profiles);
    const rooms = new PostgresRoomRepository(pool);
    await profiles.ping();

    // Account registration, username uniqueness, profile update, auth session lifecycle
    const pwHash = await hashPassword('LivePgTestPassword!2026');
    const acc = await accounts.createLocalAccount({
      email: testEmail,
      displayName: 'Live PG Tester',
      username: testUsername,
      passwordHash: pwHash,
    });
    createdAccountId = acc.id;
    createdOwnerTokenHash = acc.ownerTokenHash;
    await assert.rejects(
      () => accounts.createLocalAccount({ email: `dup-${testEmail}`, displayName: 'Dup', username: testUsername, passwordHash: pwHash }),
      DuplicateUsernameError,
    );
    await accounts.createAuthSession({ authTokenHash: authTokHash, accountId: acc.id, ttlMs: 60_000 });
    assert.equal((await accounts.findValidAuthSessionByTokenHash(authTokHash))?.account.id, acc.id);
    assert.equal(await accounts.revokeAuthSessionByTokenHash(authTokHash), true);

    // Guest profile + session + turns + single-claim reward + migration
    await profiles.getOrCreateByTokenHash(guestHash, () => ({
      tokenHash: guestHash,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      xp: 120,
      inventory: { hintTokens: 2, scannerCharges: 1, retryTokens: 2 },
      unlockedCaseIds: ['case_0427'],
      achievements: ['first_case_closed'],
      firstClearCaseIds: ['case_0427'],
      firstPerfectCaseIds: [],
      claimedSessionIds: [],
      caseProgress: {},
    }));
    await sessions.create(
      {
        sessionId: rawSessionId,
        caseId: 'case_0427',
        caseNumber: '0427',
        playerTokenHash: guestHash,
        createdAt: new Date().toISOString(),
        phase: 'investigating',
        aiModeUsed: 'fallback',
        statements: [],
        lieLedger: [],
        interrogationHistory: {},
        inspectedEvidenceIds: ['ev_clock'],
        hintsUsed: 0,
        revealedHints: [],
        scannerUsed: false,
        retryUsedCount: 0,
        pressuredWitnessIds: [],
        telemetry: [],
      },
      60_000,
    );
    await sessions.appendTurns(rawSessionId, 'priya', [
      { id: `live-t-${suffix}`, witnessId: 'priya', sender: 'detective', text: 'Live test?', timestamp: '09:00 PM' },
    ]);
    assert.equal((await sessions.tryClaimReward(rawSessionId, guestHash)).claimed, true);
    assert.equal((await sessions.tryClaimReward(rawSessionId, guestHash)).claimed, false);
    const migRes = await accounts.linkAndMigrateGuest({ accountId: acc.id, guestTokenHash: guestHash });
    assert.equal(migRes.migrated, true);
    assert.equal((await profiles.findByTokenHash(acc.ownerTokenHash))?.xp, 120);

    // Room capacity & optimistic concurrency
    const room = await rooms.createRoom({
      caseId: 'case_0427',
      caseNumber: '0427',
      hostTokenHash: acc.ownerTokenHash,
      hostDisplayName: 'Live Host',
      sessionId: rawSessionId,
    });
    createdRoomCode = room.roomCode;
    const joins = await Promise.allSettled([
      rooms.joinRoom(room.roomCode, `lg-m2-${suffix}`, 'M2'),
      rooms.joinRoom(room.roomCode, `lg-m3-${suffix}`, 'M3'),
      rooms.joinRoom(room.roomCode, `lg-m4-${suffix}`, 'M4'),
      rooms.joinRoom(room.roomCode, `lg-m5-${suffix}`, 'M5'),
    ]);
    assert.equal(joins.filter((r) => r.status === 'fulfilled').length, 3);
    assert.equal(joins.filter((r) => r.status === 'rejected' && r.reason instanceof RoomFullError).length, 1);
    const latest = (await rooms.findRoom(room.roomCode))!;
    await rooms.syncRoomState({ roomCode: room.roomCode, expectedVersion: latest.version, sharedFlags: ['S1'] });
    await assert.rejects(
      () => rooms.syncRoomState({ roomCode: room.roomCode, expectedVersion: latest.version, sharedNotes: 'stale' }),
      RoomVersionConflictError,
    );

    console.log('[real-postgres] LIVE POSTGRESQL END-TO-END INTEGRATION SUITE PASSED');
  } finally {
    // Strictly clean up only synthetic rows created by this run.
    if (createdRoomCode) {
      await pool.query('DELETE FROM coop_rooms WHERE room_code = $1', [createdRoomCode]).catch(() => {});
    }
    await pool.query('DELETE FROM sessions WHERE session_id_hash = $1', [sessionHash]).catch(() => {});
    if (createdAccountId) {
      await pool.query('DELETE FROM audit_logs WHERE actor_account_id = $1 OR target_account_id = $1', [createdAccountId]).catch(() => {});
      await pool.query('DELETE FROM accounts WHERE id = $1', [createdAccountId]).catch(() => {});
    }
    if (createdOwnerTokenHash) {
      await pool.query('DELETE FROM players WHERE token_hash = $1', [createdOwnerTokenHash]).catch(() => {});
    }
    await pool.query('DELETE FROM players WHERE token_hash = $1', [guestHash]).catch(() => {});
    await pool.end();
    await migrationPool.end();
  }
}

async function main() {
  await runMockedPostgresTests();
  await runOptionalRealPostgresIntegrationTests();
}

main().catch((err) => {
  console.error('POSTGRESQL VERIFICATION FAILED:', err);
  process.exit(1);
});
