import type { CoopSharedDiscovery, EvidenceId, StatementId } from '../types.js';
import {
  withPostgresTransaction,
  type PgClientLike,
  type PgPoolLike,
} from './postgresClient.js';
import {
  MAX_ROOM_MEMBERS,
  ROOM_TTL_MS,
  RoomFullError,
  RoomVersionConflictError,
  generateRoomCode,
  type RoomRepository,
  type StoredCoopRoom,
} from './roomRepository.js';

interface PgRoomRow {
  room_code: string;
  case_id: string;
  case_number: string;
  host_token_hash: string;
  session_id: string;
  status: 'active' | 'closed';
  version: number;
  shared_flags_json: unknown;
  shared_notes: string;
  shared_rationales_json: unknown;
  shared_discoveries_json: unknown;
  created_at: string | Date;
  updated_at: string | Date;
  expires_at: string | Date;
}

interface PgMemberRow {
  member_token_hash: string;
  display_name: string;
  role: 'host' | 'investigator';
  connected: boolean | number;
  joined_at: string | Date;
  last_seen_at: string | Date;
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

/**
 * ACID PostgreSQL implementation of RoomRepository.
 * Enforces the 4-investigator room cap and optimistic version concurrency strictly
 * inside transactions via `SELECT ... FOR UPDATE`.
 */
export class PostgresRoomRepository implements RoomRepository {
  public readonly provider = 'postgres' as const;
  private readonly pool: PgPoolLike;

  constructor(pool: PgPoolLike) {
    this.pool = pool;
  }

  private async hydrateInClient(
    client: PgClientLike,
    roomCode: string,
    lockForUpdate = false,
  ): Promise<StoredCoopRoom | null> {
    const lockClause = lockForUpdate ? ' FOR UPDATE' : '';
    const res = await client.query<PgRoomRow>(
      `SELECT * FROM coop_rooms WHERE room_code = $1${lockClause}`,
      [roomCode.toUpperCase()],
    );
    const row = res.rows[0];
    if (!row) return null;
    if (Date.parse(toIso(row.expires_at)) <= Date.now()) {
      await client.query('DELETE FROM coop_rooms WHERE room_code = $1', [row.room_code]);
      return null;
    }

    const memRes = await client.query<PgMemberRow>(
      `SELECT member_token_hash, display_name, role, connected, joined_at, last_seen_at
       FROM coop_room_members
       WHERE room_code = $1
       ORDER BY joined_at ASC`,
      [row.room_code],
    );

    return {
      roomCode: row.room_code,
      caseId: row.case_id,
      caseNumber: row.case_number,
      hostTokenHash: row.host_token_hash,
      sessionId: row.session_id,
      status: row.status,
      version: Number(row.version),
      sharedFlags: parseJsonColumn<StatementId[]>(row.shared_flags_json, []),
      sharedNotes: row.shared_notes,
      sharedRationales: parseJsonColumn<Partial<Record<StatementId, EvidenceId | ''>>>(
        row.shared_rationales_json,
        {},
      ),
      sharedDiscoveries: parseJsonColumn<CoopSharedDiscovery[]>(row.shared_discoveries_json, []),
      members: memRes.rows.map((m) => ({
        memberTokenHash: m.member_token_hash,
        displayName: m.display_name,
        role: m.role,
        connected: m.connected === true || m.connected === 1,
        joinedAt: toIso(m.joined_at),
        lastSeenAt: toIso(m.last_seen_at),
      })),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      expiresAt: toIso(row.expires_at),
    };
  }

  async createRoom(input: {
    caseId: string;
    caseNumber: string;
    hostTokenHash: string;
    hostDisplayName: string;
    sessionId: string;
  }): Promise<StoredCoopRoom> {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString();

    return withPostgresTransaction(this.pool, async (client) => {
      await client.query('DELETE FROM coop_rooms WHERE expires_at <= $1', [now]);

      let code = generateRoomCode();
      for (let i = 0; i < 8; i += 1) {
        const exists = await client.query('SELECT 1 FROM coop_rooms WHERE room_code = $1', [code]);
        if (exists.rows.length === 0) break;
        code = generateRoomCode();
      }

      await client.query(
        `INSERT INTO coop_rooms (
          room_code, case_id, case_number, host_token_hash, session_id, status,
          version, shared_flags_json, shared_notes, shared_rationales_json,
          shared_discoveries_json, created_at, updated_at, expires_at
        ) VALUES ($1, $2, $3, $4, $5, 'active', 1, '[]'::jsonb, '', '{}'::jsonb, '[]'::jsonb, $6, $6, $7)`,
        [code, input.caseId, input.caseNumber, input.hostTokenHash, input.sessionId, now, expiresAt],
      );

      await client.query(
        `INSERT INTO coop_room_members (
          room_code, member_token_hash, display_name, role, connected, joined_at, last_seen_at
        ) VALUES ($1, $2, $3, 'host', TRUE, $4, $4)`,
        [code, input.hostTokenHash, input.hostDisplayName, now],
      );

      return (await this.hydrateInClient(client, code, false))!;
    });
  }

  async findRoom(roomCode: string): Promise<StoredCoopRoom | null> {
    const client = await this.pool.connect();
    try {
      return await this.hydrateInClient(client, roomCode, false);
    } finally {
      client.release();
    }
  }

  async joinRoom(
    roomCode: string,
    memberTokenHash: string,
    displayName: string,
  ): Promise<StoredCoopRoom | null> {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();

    return withPostgresTransaction(this.pool, async (client) => {
      // Lock the room row first so concurrent joins serialize cleanly at the DB layer.
      const current = await this.hydrateInClient(client, code, true);
      if (!current) return null;

      const existing = current.members.find((m) => m.memberTokenHash === memberTokenHash);
      if (existing) {
        await client.query(
          `UPDATE coop_room_members
           SET connected = TRUE, display_name = $3, last_seen_at = $4
           WHERE room_code = $1 AND member_token_hash = $2`,
          [code, memberTokenHash, displayName || existing.displayName, now],
        );
      } else {
        if (current.members.length >= MAX_ROOM_MEMBERS) {
          throw new RoomFullError();
        }
        await client.query(
          `INSERT INTO coop_room_members (
            room_code, member_token_hash, display_name, role, connected, joined_at, last_seen_at
          ) VALUES ($1, $2, $3, 'investigator', TRUE, $4, $4)`,
          [code, memberTokenHash, displayName, now],
        );
      }

      await client.query(
        'UPDATE coop_rooms SET version = version + 1, updated_at = $2 WHERE room_code = $1',
        [code, now],
      );

      return await this.hydrateInClient(client, code, false);
    });
  }

  async setMemberConnected(
    roomCode: string,
    memberTokenHash: string,
    connected: boolean,
  ): Promise<StoredCoopRoom | null> {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();
    return withPostgresTransaction(this.pool, async (client) => {
      const upd = await client.query(
        `UPDATE coop_room_members
         SET connected = $3, last_seen_at = $4
         WHERE room_code = $1 AND member_token_hash = $2`,
        [code, memberTokenHash, connected, now],
      );
      if (Number(upd.rowCount ?? 0) === 0) return null;
      await client.query(
        'UPDATE coop_rooms SET version = version + 1, updated_at = $2 WHERE room_code = $1',
        [code, now],
      );
      return await this.hydrateInClient(client, code, false);
    });
  }

  async syncRoomState(params: {
    roomCode: string;
    expectedVersion: number;
    sharedFlags?: StatementId[];
    sharedNotes?: string;
    sharedRationales?: Partial<Record<StatementId, EvidenceId | ''>>;
    discovery?: CoopSharedDiscovery;
  }): Promise<StoredCoopRoom | null> {
    const code = params.roomCode.toUpperCase();
    const now = new Date().toISOString();

    return withPostgresTransaction(this.pool, async (client) => {
      const current = await this.hydrateInClient(client, code, true);
      if (!current) return null;
      if (current.version !== params.expectedVersion) {
        throw new RoomVersionConflictError(current);
      }

      const nextFlags = params.sharedFlags !== undefined ? params.sharedFlags : current.sharedFlags;
      const nextNotes = params.sharedNotes !== undefined ? params.sharedNotes : current.sharedNotes;
      const nextRationales =
        params.sharedRationales !== undefined ? params.sharedRationales : current.sharedRationales;
      let nextDiscoveries = current.sharedDiscoveries;
      if (params.discovery) {
        const exists = nextDiscoveries.some(
          (d) => d.kind === params.discovery!.kind && d.id === params.discovery!.id,
        );
        if (!exists) {
          nextDiscoveries = [params.discovery, ...nextDiscoveries].slice(0, 30);
        }
      }

      await client.query(
        `UPDATE coop_rooms
         SET version = version + 1,
             shared_flags_json = $2::jsonb,
             shared_notes = $3,
             shared_rationales_json = $4::jsonb,
             shared_discoveries_json = $5::jsonb,
             updated_at = $6
         WHERE room_code = $1 AND version = $7`,
        [
          code,
          JSON.stringify(nextFlags),
          nextNotes,
          JSON.stringify(nextRationales),
          JSON.stringify(nextDiscoveries),
          now,
          params.expectedVersion,
        ],
      );

      return await this.hydrateInClient(client, code, false);
    });
  }

  async touchRoomVersion(roomCode: string): Promise<StoredCoopRoom | null> {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();
    const res = await this.pool.query(
      'UPDATE coop_rooms SET version = version + 1, updated_at = $2 WHERE room_code = $1',
      [code, now],
    );
    if (Number(res.rowCount ?? 0) === 0) return null;
    return this.findRoom(code);
  }
}
