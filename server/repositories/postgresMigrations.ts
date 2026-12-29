import type { PgClientLike, PgPoolLike } from './postgresClient.js';

export interface PostgresMigrationDefinition {
  readonly version: number;
  readonly name: string;
  readonly statements: readonly string[];
}

export interface PostgresMigrationResult {
  appliedVersions: number[];
  skippedVersions: number[];
  currentVersions: number[];
}

/**
 * Stable 64-bit advisory lock key scoped to The Unreliable Narrator schema migrations
 * so concurrent Cloud Run instances cannot execute migrations simultaneously.
 */
export const POSTGRES_MIGRATION_LOCK_KEY = 84270427;

/**
 * Independent versioned PostgreSQL schema migrations mirroring SQLite v1–v5 faithfully:
 * - v1: players, case_progress, claimed_sessions
 * - v2: sessions, interrogation_turns
 * - v3: accounts, auth_identities, auth_sessions, linked_guests, audit_logs
 * - v4: accounts.username + partial unique index
 * - v5: coop_rooms, coop_room_members
 * - v6: coop_room_events (durable cross-instance SSE outbox)
 */
export const POSTGRES_MIGRATIONS: readonly PostgresMigrationDefinition[] = [
  {
    version: 1,
    name: 'v3_phase1_initial_profile_schema',
    statements: [
      `CREATE TABLE IF NOT EXISTS players (
        token_hash TEXT PRIMARY KEY,
        xp INTEGER NOT NULL DEFAULT 0,
        hint_tokens INTEGER NOT NULL DEFAULT 2,
        scanner_charges INTEGER NOT NULL DEFAULT 1,
        retry_tokens INTEGER NOT NULL DEFAULT 2,
        unlocked_case_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        unlocked_tools_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        achievements_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        first_clear_case_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        first_perfect_case_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS case_progress (
        token_hash TEXT NOT NULL,
        case_id TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        completed BOOLEAN NOT NULL DEFAULT FALSE,
        perfect_cleared BOOLEAN NOT NULL DEFAULT FALSE,
        best_score INTEGER NOT NULL DEFAULT 0,
        best_lies_identified INTEGER NOT NULL DEFAULT 0,
        discovered_clues_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        inspected_hotspots_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        visited_locations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        unlocked_locations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        solved_puzzles_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        completed_combos_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        rewarded_clues_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        rewarded_puzzles_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        last_played_at TIMESTAMPTZ NOT NULL,
        first_cleared_at TIMESTAMPTZ,
        PRIMARY KEY (token_hash, case_id),
        FOREIGN KEY (token_hash) REFERENCES players (token_hash) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS claimed_sessions (
        session_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        claimed_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (token_hash, session_id),
        FOREIGN KEY (token_hash) REFERENCES players (token_hash) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_players_updated_at ON players (updated_at)`,
      `CREATE INDEX IF NOT EXISTS idx_claimed_sessions_token ON claimed_sessions (token_hash)`,
    ],
  },
  {
    version: 2,
    name: 'v3_phase2a_durable_sessions',
    statements: [
      `CREATE TABLE IF NOT EXISTS sessions (
        session_id_hash TEXT PRIMARY KEY,
        owner_token_hash TEXT NOT NULL,
        case_id TEXT NOT NULL,
        case_number TEXT NOT NULL,
        case_source TEXT NOT NULL DEFAULT 'official',
        phase TEXT NOT NULL,
        ai_mode_used TEXT NOT NULL,
        ai_notice TEXT,
        statements_json JSONB NOT NULL,
        lie_ledger_json JSONB NOT NULL,
        inspected_evidence_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        hints_used INTEGER NOT NULL DEFAULT 0,
        revealed_hints_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        scanner_used BOOLEAN NOT NULL DEFAULT FALSE,
        scanner_result_json JSONB,
        retry_used_count INTEGER NOT NULL DEFAULT 0,
        pressured_witness_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        submitted_accusation_json JSONB,
        score_json JSONB,
        reveal_json JSONB,
        reward_grant_json JSONB,
        reward_claimed_at TIMESTAMPTZ,
        telemetry_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        last_ask_at BIGINT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS interrogation_turns (
        id TEXT PRIMARY KEY,
        session_id_hash TEXT NOT NULL,
        witness_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        timestamp_label TEXT NOT NULL,
        ai_mode TEXT,
        pressured BOOLEAN NOT NULL DEFAULT FALSE,
        confronted_evidence_id TEXT,
        confronted_evidence_label TEXT,
        input_modality TEXT NOT NULL DEFAULT 'text',
        created_at TIMESTAMPTZ NOT NULL,
        FOREIGN KEY (session_id_hash) REFERENCES sessions (session_id_hash) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_owner_updated ON sessions (owner_token_hash, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_turns_session_witness_idx ON interrogation_turns (session_id_hash, witness_id, turn_index ASC)`,
    ],
  },
  {
    version: 3,
    name: 'v3_phase2b_accounts_identity_rbac',
    statements: [
      `CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        owner_token_hash TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        photo_url TEXT,
        password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'admin')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        email_verified BOOLEAN NOT NULL DEFAULT FALSE,
        failed_login_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        FOREIGN KEY (owner_token_hash) REFERENCES players (token_hash) ON DELETE RESTRICT
      )`,
      `CREATE TABLE IF NOT EXISTS auth_identities (
        provider TEXT NOT NULL,
        provider_subject TEXT NOT NULL,
        account_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (provider, provider_subject),
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS auth_sessions (
        auth_token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        user_agent_hash TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS linked_guests (
        guest_token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        linked_at TIMESTAMPTZ NOT NULL,
        summary_json JSONB NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor_account_id TEXT,
        action TEXT NOT NULL,
        target_account_id TEXT,
        metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_auth_identities_account ON auth_identities (account_id)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_account ON auth_sessions (account_id)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions (expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_linked_guests_account ON linked_guests (account_id)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs (target_account_id)`,
    ],
  },
  {
    version: 4,
    name: 'v3_phase2b_account_username',
    statements: [
      `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS username TEXT`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_username ON accounts (username) WHERE username IS NOT NULL`,
    ],
  },
  {
    version: 5,
    name: 'v3_phase7_coop_rooms',
    statements: [
      `CREATE TABLE IF NOT EXISTS coop_rooms (
        room_code TEXT PRIMARY KEY,
        case_id TEXT NOT NULL,
        case_number TEXT NOT NULL,
        host_token_hash TEXT NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
        version INTEGER NOT NULL DEFAULT 1,
        shared_flags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        shared_notes TEXT NOT NULL DEFAULT '',
        shared_rationales_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        shared_discoveries_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS coop_room_members (
        room_code TEXT NOT NULL,
        member_token_hash TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'investigator' CHECK (role IN ('host', 'investigator')),
        connected BOOLEAN NOT NULL DEFAULT TRUE,
        joined_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (room_code, member_token_hash),
        FOREIGN KEY (room_code) REFERENCES coop_rooms (room_code) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_coop_rooms_expires ON coop_rooms (expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_coop_room_members_token ON coop_room_members (member_token_hash)`,
    ],
  },
  {
    version: 6,
    name: 'v3_v6_coop_room_events',
    statements: [
      `CREATE TABLE IF NOT EXISTS coop_room_events (
        event_id BIGSERIAL PRIMARY KEY,
        room_code TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL,
        FOREIGN KEY (room_code) REFERENCES coop_rooms (room_code) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_coop_room_events_room_id ON coop_room_events (room_code, event_id ASC)`,
    ],
  },
];

async function applySingleMigration(
  client: PgClientLike,
  migration: PostgresMigrationDefinition,
): Promise<void> {
  await client.query('BEGIN');
  try {
    for (const stmt of migration.statements) {
      await client.query(stmt);
    }
    await client.query(
      'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)',
      [migration.version, migration.name, new Date().toISOString()],
    );
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error on broken socket
    }
    throw err;
  }
}

/**
 * Executes pending PostgreSQL migrations safely using a session-level advisory lock.
 * Safe for repeated startups and simultaneous multi-instance Cloud Run boot.
 */
export async function runPostgresMigrations(pool: PgPoolLike): Promise<PostgresMigrationResult> {
  const client = await pool.connect();
  let locked = false;
  let brokenConnection = false;
  const appliedVersions: number[] = [];
  const skippedVersions: number[] = [];

  try {
    await client.query('SELECT pg_advisory_lock($1)', [POSTGRES_MIGRATION_LOCK_KEY]);
    locked = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL
      )
    `);

    const existing = await client.query<{ version: number }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC',
    );
    const appliedSet = new Set<number>(existing.rows.map((r) => Number(r.version)));

    for (const migration of POSTGRES_MIGRATIONS) {
      if (appliedSet.has(migration.version)) {
        skippedVersions.push(migration.version);
        continue;
      }
      await applySingleMigration(client, migration);
      appliedVersions.push(migration.version);
      appliedSet.add(migration.version);
    }

    return {
      appliedVersions,
      skippedVersions,
      currentVersions: Array.from(appliedSet).sort((a, b) => a - b),
    };
  } catch (err) {
    brokenConnection = true;
    throw err;
  } finally {
    if (locked && !brokenConnection) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [POSTGRES_MIGRATION_LOCK_KEY]);
      } catch {
        brokenConnection = true;
      }
    }
    client.release(brokenConnection);
  }
}
