import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CoopSharedDiscovery, EvidenceId, StatementId } from '../types.js';

export const ROOM_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
export const MAX_ROOM_MEMBERS = 4;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface StoredRoomMember {
  memberTokenHash: string;
  displayName: string;
  role: 'host' | 'investigator';
  connected: boolean;
  joinedAt: string;
  lastSeenAt: string;
}

export interface StoredCoopRoom {
  roomCode: string;
  caseId: string;
  caseNumber: string;
  hostTokenHash: string;
  sessionId: string;
  status: 'active' | 'closed';
  version: number;
  sharedFlags: StatementId[];
  sharedNotes: string;
  sharedRationales: Partial<Record<StatementId, EvidenceId | ''>>;
  sharedDiscoveries: CoopSharedDiscovery[];
  members: StoredRoomMember[];
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export class RoomVersionConflictError extends Error {
  public readonly latest: StoredCoopRoom;
  constructor(latest: StoredCoopRoom) {
    super('Room state changed concurrently. Refreshing latest shared state.');
    this.name = 'RoomVersionConflictError';
    this.latest = latest;
  }
}

export class RoomFullError extends Error {
  constructor() {
    super('This private investigation room is already full (maximum 4 investigators).');
    this.name = 'RoomFullError';
  }
}

export function generateRoomCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

function safeParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface RoomRepository {
  readonly provider: 'sqlite' | 'memory' | 'postgres';
  createRoom(input: {
    caseId: string;
    caseNumber: string;
    hostTokenHash: string;
    hostDisplayName: string;
    sessionId: string;
  }): StoredCoopRoom | Promise<StoredCoopRoom>;
  findRoom(roomCode: string): StoredCoopRoom | null | Promise<StoredCoopRoom | null>;
  joinRoom(
    roomCode: string,
    memberTokenHash: string,
    displayName: string,
  ): StoredCoopRoom | null | Promise<StoredCoopRoom | null>;
  setMemberConnected(
    roomCode: string,
    memberTokenHash: string,
    connected: boolean,
  ): StoredCoopRoom | null | Promise<StoredCoopRoom | null>;
  syncRoomState(params: {
    roomCode: string;
    expectedVersion: number;
    sharedFlags?: StatementId[];
    sharedNotes?: string;
    sharedRationales?: Partial<Record<StatementId, EvidenceId | ''>>;
    discovery?: CoopSharedDiscovery;
  }): StoredCoopRoom | null | Promise<StoredCoopRoom | null>;
  touchRoomVersion(roomCode: string): StoredCoopRoom | null | Promise<StoredCoopRoom | null>;
}

export class InMemoryRoomRepository implements RoomRepository {
  public readonly provider = 'memory' as const;
  private readonly rooms = new Map<string, StoredCoopRoom>();

  createRoom(input: {
    caseId: string;
    caseNumber: string;
    hostTokenHash: string;
    hostDisplayName: string;
    sessionId: string;
  }): StoredCoopRoom {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString();
    let code = generateRoomCode();
    while (this.rooms.has(code)) code = generateRoomCode();

    const room: StoredCoopRoom = {
      roomCode: code,
      caseId: input.caseId,
      caseNumber: input.caseNumber,
      hostTokenHash: input.hostTokenHash,
      sessionId: input.sessionId,
      status: 'active',
      version: 1,
      sharedFlags: [],
      sharedNotes: '',
      sharedRationales: {},
      sharedDiscoveries: [],
      members: [
        {
          memberTokenHash: input.hostTokenHash,
          displayName: input.hostDisplayName,
          role: 'host',
          connected: true,
          joinedAt: now,
          lastSeenAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
      expiresAt,
    };
    this.rooms.set(code, room);
    return structuredClone(room);
  }

  findRoom(roomCode: string): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return null;
    if (Date.parse(room.expiresAt) <= Date.now()) {
      this.rooms.delete(room.roomCode);
      return null;
    }
    return structuredClone(room);
  }

  joinRoom(roomCode: string, memberTokenHash: string, displayName: string): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room || Date.parse(room.expiresAt) <= Date.now()) return null;
    const now = new Date().toISOString();
    const existing = room.members.find((m) => m.memberTokenHash === memberTokenHash);
    if (existing) {
      existing.connected = true;
      existing.lastSeenAt = now;
      existing.displayName = displayName || existing.displayName;
    } else {
      if (room.members.length >= MAX_ROOM_MEMBERS) throw new RoomFullError();
      room.members.push({
        memberTokenHash,
        displayName,
        role: 'investigator',
        connected: true,
        joinedAt: now,
        lastSeenAt: now,
      });
    }
    room.version += 1;
    room.updatedAt = now;
    return structuredClone(room);
  }

  setMemberConnected(roomCode: string, memberTokenHash: string, connected: boolean): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return null;
    const member = room.members.find((m) => m.memberTokenHash === memberTokenHash);
    if (!member) return null;
    const now = new Date().toISOString();
    member.connected = connected;
    member.lastSeenAt = now;
    room.version += 1;
    room.updatedAt = now;
    return structuredClone(room);
  }

  syncRoomState(params: {
    roomCode: string;
    expectedVersion: number;
    sharedFlags?: StatementId[];
    sharedNotes?: string;
    sharedRationales?: Partial<Record<StatementId, EvidenceId | ''>>;
    discovery?: CoopSharedDiscovery;
  }): StoredCoopRoom | null {
    const room = this.rooms.get(params.roomCode.toUpperCase());
    if (!room || Date.parse(room.expiresAt) <= Date.now()) return null;
    if (room.version !== params.expectedVersion) {
      throw new RoomVersionConflictError(structuredClone(room));
    }
    if (params.sharedFlags !== undefined) {
      room.sharedFlags = [...params.sharedFlags];
    }
    if (params.sharedNotes !== undefined) {
      room.sharedNotes = params.sharedNotes;
    }
    if (params.sharedRationales !== undefined) {
      room.sharedRationales = { ...params.sharedRationales };
    }
    if (params.discovery) {
      const exists = room.sharedDiscoveries.some(
        (d) => d.kind === params.discovery!.kind && d.id === params.discovery!.id,
      );
      if (!exists) {
        room.sharedDiscoveries = [params.discovery, ...room.sharedDiscoveries].slice(0, 30);
      }
    }
    room.version += 1;
    room.updatedAt = new Date().toISOString();
    return structuredClone(room);
  }

  touchRoomVersion(roomCode: string): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return null;
    room.version += 1;
    room.updatedAt = new Date().toISOString();
    return structuredClone(room);
  }
}

interface RoomRow {
  room_code: string;
  case_id: string;
  case_number: string;
  host_token_hash: string;
  session_id: string;
  status: 'active' | 'closed';
  version: number;
  shared_flags_json: string;
  shared_notes: string;
  shared_rationales_json: string;
  shared_discoveries_json: string;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

interface MemberRow {
  member_token_hash: string;
  display_name: string;
  role: 'host' | 'investigator';
  connected: number;
  joined_at: string;
  last_seen_at: string;
}

export class SqliteRoomRepository implements RoomRepository {
  public readonly provider = 'sqlite' as const;
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private hydrate(roomCode: string): StoredCoopRoom | null {
    const row = this.db
      .prepare('SELECT * FROM coop_rooms WHERE room_code = ?')
      .get(roomCode) as unknown as RoomRow | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM coop_rooms WHERE room_code = ?').run(roomCode);
      return null;
    }

    const memberRows = this.db
      .prepare(
        'SELECT member_token_hash, display_name, role, connected, joined_at, last_seen_at FROM coop_room_members WHERE room_code = ? ORDER BY joined_at ASC',
      )
      .all(roomCode) as unknown as MemberRow[];

    return {
      roomCode: row.room_code,
      caseId: row.case_id,
      caseNumber: row.case_number,
      hostTokenHash: row.host_token_hash,
      sessionId: row.session_id,
      status: row.status,
      version: Number(row.version),
      sharedFlags: safeParse<StatementId[]>(row.shared_flags_json, []),
      sharedNotes: row.shared_notes,
      sharedRationales: safeParse<Partial<Record<StatementId, EvidenceId | ''>>>(
        row.shared_rationales_json,
        {},
      ),
      sharedDiscoveries: safeParse<CoopSharedDiscovery[]>(row.shared_discoveries_json, []),
      members: memberRows.map((m) => ({
        memberTokenHash: m.member_token_hash,
        displayName: m.display_name,
        role: m.role,
        connected: m.connected === 1,
        joinedAt: m.joined_at,
        lastSeenAt: m.last_seen_at,
      })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
    };
  }

  createRoom(input: {
    caseId: string;
    caseNumber: string;
    hostTokenHash: string;
    hostDisplayName: string;
    sessionId: string;
  }): StoredCoopRoom {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ROOM_TTL_MS).toISOString();
    this.db.prepare('DELETE FROM coop_rooms WHERE expires_at <= ?').run(now);

    let code = generateRoomCode();
    for (let i = 0; i < 8; i += 1) {
      const exists = this.db
        .prepare('SELECT 1 FROM coop_rooms WHERE room_code = ?')
        .get(code);
      if (!exists) break;
      code = generateRoomCode();
    }

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db
        .prepare(
          `INSERT INTO coop_rooms (
            room_code, case_id, case_number, host_token_hash, session_id, status,
            version, shared_flags_json, shared_notes, shared_rationales_json,
            shared_discoveries_json, created_at, updated_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, 'active', 1, '[]', '', '{}', '[]', ?, ?, ?)`,
        )
        .run(code, input.caseId, input.caseNumber, input.hostTokenHash, input.sessionId, now, now, expiresAt);

      this.db
        .prepare(
          `INSERT INTO coop_room_members (
            room_code, member_token_hash, display_name, role, connected, joined_at, last_seen_at
          ) VALUES (?, ?, ?, 'host', 1, ?, ?)`,
        )
        .run(code, input.hostTokenHash, input.hostDisplayName, now, now);

      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }

    return this.hydrate(code)!;
  }

  findRoom(roomCode: string): StoredCoopRoom | null {
    return this.hydrate(roomCode.toUpperCase());
  }

  joinRoom(roomCode: string, memberTokenHash: string, displayName: string): StoredCoopRoom | null {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const current = this.hydrate(code);
      if (!current) {
        this.db.exec('ROLLBACK;');
        return null;
      }
      const existing = current.members.find((m) => m.memberTokenHash === memberTokenHash);
      if (existing) {
        this.db
          .prepare(
            'UPDATE coop_room_members SET connected = 1, display_name = ?, last_seen_at = ? WHERE room_code = ? AND member_token_hash = ?',
          )
          .run(displayName || existing.displayName, now, code, memberTokenHash);
      } else {
        if (current.members.length >= MAX_ROOM_MEMBERS) {
          this.db.exec('ROLLBACK;');
          throw new RoomFullError();
        }
        this.db
          .prepare(
            `INSERT INTO coop_room_members (
              room_code, member_token_hash, display_name, role, connected, joined_at, last_seen_at
            ) VALUES (?, ?, ?, 'investigator', 1, ?, ?)`,
          )
          .run(code, memberTokenHash, displayName, now, now);
      }
      this.db
        .prepare('UPDATE coop_rooms SET version = version + 1, updated_at = ? WHERE room_code = ?')
        .run(now, code);
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // already rolled back
      }
      throw err;
    }
    return this.hydrate(code);
  }

  setMemberConnected(roomCode: string, memberTokenHash: string, connected: boolean): StoredCoopRoom | null {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();
    const updated = this.db
      .prepare(
        'UPDATE coop_room_members SET connected = ?, last_seen_at = ? WHERE room_code = ? AND member_token_hash = ?',
      )
      .run(connected ? 1 : 0, now, code, memberTokenHash);
    if (Number(updated.changes) === 0) return null;
    this.db
      .prepare('UPDATE coop_rooms SET version = version + 1, updated_at = ? WHERE room_code = ?')
      .run(now, code);
    return this.hydrate(code);
  }

  syncRoomState(params: {
    roomCode: string;
    expectedVersion: number;
    sharedFlags?: StatementId[];
    sharedNotes?: string;
    sharedRationales?: Partial<Record<StatementId, EvidenceId | ''>>;
    discovery?: CoopSharedDiscovery;
  }): StoredCoopRoom | null {
    const code = params.roomCode.toUpperCase();
    const now = new Date().toISOString();

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const current = this.hydrate(code);
      if (!current) {
        this.db.exec('ROLLBACK;');
        return null;
      }
      if (current.version !== params.expectedVersion) {
        this.db.exec('ROLLBACK;');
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

      this.db
        .prepare(
          `UPDATE coop_rooms
           SET version = version + 1,
               shared_flags_json = ?,
               shared_notes = ?,
               shared_rationales_json = ?,
               shared_discoveries_json = ?,
               updated_at = ?
           WHERE room_code = ? AND version = ?`,
        )
        .run(
          JSON.stringify(nextFlags),
          nextNotes,
          JSON.stringify(nextRationales),
          JSON.stringify(nextDiscoveries),
          now,
          code,
          params.expectedVersion,
        );

      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // already rolled back
      }
      throw err;
    }

    return this.hydrate(code);
  }

  touchRoomVersion(roomCode: string): StoredCoopRoom | null {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE coop_rooms SET version = version + 1, updated_at = ? WHERE room_code = ?')
      .run(now, code);
    if (Number(res.changes) === 0) return null;
    return this.hydrate(code);
  }
}

let activeRoomRepo: RoomRepository | null = null;

export function setRoomRepository(repo: RoomRepository): void {
  activeRoomRepo = repo;
}

export function resetRoomRepositoryForTest(): void {
  activeRoomRepo = null;
}

export function getRoomRepository(): RoomRepository {
  if (!activeRoomRepo) {
    activeRoomRepo = new InMemoryRoomRepository();
  }
  return activeRoomRepo;
}
