import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CoopRoomEventType,
  CoopSharedDiscovery,
  EvidenceId,
  StatementId,
} from '../types.js';

export const ROOM_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
export const MAX_ROOM_MEMBERS = 4;
export const MAX_ROOM_EVENTS_PER_ROOM = 250;
const PRESENCE_HEARTBEAT_DEBOUNCE_MS = 30_000;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface StoredCoopRoomEvent {
  eventId: number;
  roomCode: string;
  eventType: CoopRoomEventType;
  payload: Record<string, unknown>;
  createdAt: string;
}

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
  latestEventId: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export class RoomClosedError extends Error {
  constructor() {
    super('This private investigation room has been closed by the host.');
    this.name = 'RoomClosedError';
  }
}

export class RoomForbiddenError extends Error {
  constructor(message = 'Only the room host can perform this action.') {
    super(message);
    this.name = 'RoomForbiddenError';
  }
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
  touchRoomVersion(
    roomCode: string,
    eventMeta?: { eventType?: CoopRoomEventType; payload?: Record<string, unknown> },
  ): StoredCoopRoom | null | Promise<StoredCoopRoom | null>;
  closeRoom(
    roomCode: string,
    actorTokenHash: string,
  ): StoredCoopRoom | null | Promise<StoredCoopRoom | null>;
  listRoomEventsSince(
    roomCode: string,
    afterEventId: number,
    limit?: number,
  ): StoredCoopRoomEvent[] | Promise<StoredCoopRoomEvent[]>;
  pruneExpiredRooms(): number | Promise<number>;
}

export class InMemoryRoomRepository implements RoomRepository {
  public readonly provider = 'memory' as const;
  private readonly rooms = new Map<string, StoredCoopRoom>();
  private readonly events = new Map<string, StoredCoopRoomEvent[]>();
  private nextEventId = 1;

  private appendEvent(
    roomCode: string,
    eventType: CoopRoomEventType,
    payload: Record<string, unknown> = {},
    createdAt = new Date().toISOString(),
  ): StoredCoopRoomEvent {
    const event: StoredCoopRoomEvent = {
      eventId: this.nextEventId++,
      roomCode,
      eventType,
      payload,
      createdAt,
    };
    const list = this.events.get(roomCode) ?? [];
    list.push(event);
    if (list.length > MAX_ROOM_EVENTS_PER_ROOM) {
      list.splice(0, list.length - MAX_ROOM_EVENTS_PER_ROOM);
    }
    this.events.set(roomCode, list);
    const room = this.rooms.get(roomCode);
    if (room) room.latestEventId = event.eventId;
    return event;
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
    this.pruneExpiredRooms();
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
      latestEventId: 0,
      createdAt: now,
      updatedAt: now,
      expiresAt,
    };
    this.rooms.set(code, room);
    this.appendEvent(code, 'room_created', { caseNumber: input.caseNumber }, now);
    return structuredClone(room);
  }

  findRoom(roomCode: string): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return null;
    if (Date.parse(room.expiresAt) <= Date.now()) {
      this.rooms.delete(room.roomCode);
      this.events.delete(room.roomCode);
      return null;
    }
    return structuredClone(room);
  }

  joinRoom(roomCode: string, memberTokenHash: string, displayName: string): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room || Date.parse(room.expiresAt) <= Date.now()) return null;
    if (room.status === 'closed') throw new RoomClosedError();
    const now = new Date().toISOString();
    const existing = room.members.find((m) => m.memberTokenHash === memberTokenHash);
    let isNewMember = false;
    if (existing) {
      existing.connected = true;
      existing.lastSeenAt = now;
      existing.displayName = displayName || existing.displayName;
    } else {
      if (room.members.length >= MAX_ROOM_MEMBERS) throw new RoomFullError();
      isNewMember = true;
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
    this.appendEvent(
      room.roomCode,
      isNewMember ? 'member_joined' : 'member_presence',
      { displayName: existing ? existing.displayName : displayName, connected: true },
      now,
    );
    return structuredClone(room);
  }

  setMemberConnected(roomCode: string, memberTokenHash: string, connected: boolean): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return null;
    const member = room.members.find((m) => m.memberTokenHash === memberTokenHash);
    if (!member) return null;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const unchangedRecently =
      member.connected === connected &&
      nowMs - Date.parse(member.lastSeenAt) < PRESENCE_HEARTBEAT_DEBOUNCE_MS;
    if (unchangedRecently) {
      return structuredClone(room);
    }
    member.connected = connected;
    member.lastSeenAt = now;
    room.version += 1;
    room.updatedAt = now;
    this.appendEvent(
      room.roomCode,
      'member_presence',
      { displayName: member.displayName, connected },
      now,
    );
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
    if (room.status === 'closed') throw new RoomClosedError();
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
    const now = new Date().toISOString();
    room.version += 1;
    room.updatedAt = now;
    this.appendEvent(
      room.roomCode,
      'state_synced',
      {
        version: room.version,
        hasDiscovery: Boolean(params.discovery),
      },
      now,
    );
    return structuredClone(room);
  }

  touchRoomVersion(
    roomCode: string,
    eventMeta?: { eventType?: CoopRoomEventType; payload?: Record<string, unknown> },
  ): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return null;
    const now = new Date().toISOString();
    room.version += 1;
    room.updatedAt = now;
    this.appendEvent(room.roomCode, eventMeta?.eventType ?? 'state_synced', eventMeta?.payload ?? {}, now);
    return structuredClone(room);
  }

  closeRoom(roomCode: string, actorTokenHash: string): StoredCoopRoom | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room || Date.parse(room.expiresAt) <= Date.now()) return null;
    if (room.hostTokenHash !== actorTokenHash) {
      throw new RoomForbiddenError('Only the room host can close this private room.');
    }
    if (room.status === 'closed') {
      return structuredClone(room);
    }
    const now = new Date().toISOString();
    room.status = 'closed';
    room.version += 1;
    room.updatedAt = now;
    for (const m of room.members) {
      m.connected = false;
      m.lastSeenAt = now;
    }
    this.appendEvent(room.roomCode, 'room_closed', { version: room.version }, now);
    return structuredClone(room);
  }

  listRoomEventsSince(
    roomCode: string,
    afterEventId: number,
    limit = 50,
  ): StoredCoopRoomEvent[] {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const list = this.events.get(roomCode.toUpperCase()) ?? [];
    return list
      .filter((e) => e.eventId > afterEventId)
      .slice(0, safeLimit)
      .map((e) => structuredClone(e));
  }

  pruneExpiredRooms(): number {
    const nowMs = Date.now();
    let deleted = 0;
    for (const [code, room] of this.rooms.entries()) {
      if (Date.parse(room.expiresAt) <= nowMs) {
        this.rooms.delete(code);
        this.events.delete(code);
        deleted += 1;
      }
    }
    return deleted;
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

interface EventRow {
  event_id: number;
  room_code: string;
  event_type: CoopRoomEventType;
  payload_json: string;
  created_at: string;
}

export class SqliteRoomRepository implements RoomRepository {
  public readonly provider = 'sqlite' as const;
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private appendEventSync(
    roomCode: string,
    eventType: CoopRoomEventType,
    payload: Record<string, unknown> = {},
    createdAt = new Date().toISOString(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO coop_room_events (room_code, event_type, payload_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(roomCode, eventType, JSON.stringify(payload), createdAt);

    // Keep outbox bounded per room to protect storage footprint.
    this.db
      .prepare(
        `DELETE FROM coop_room_events
         WHERE room_code = ?
           AND event_id NOT IN (
             SELECT event_id FROM coop_room_events
             WHERE room_code = ?
             ORDER BY event_id DESC
             LIMIT ?
           )`,
      )
      .run(roomCode, roomCode, MAX_ROOM_EVENTS_PER_ROOM);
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

    const latestRow = this.db
      .prepare('SELECT COALESCE(MAX(event_id), 0) AS latest_id FROM coop_room_events WHERE room_code = ?')
      .get(roomCode) as { latest_id: number } | undefined;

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
      latestEventId: Number(latestRow?.latest_id ?? 0),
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
    this.pruneExpiredRooms();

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

      this.appendEventSync(code, 'room_created', { caseNumber: input.caseNumber }, now);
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
      if (current.status === 'closed') {
        this.db.exec('ROLLBACK;');
        throw new RoomClosedError();
      }
      const existing = current.members.find((m) => m.memberTokenHash === memberTokenHash);
      let isNewMember = false;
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
        isNewMember = true;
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
      this.appendEventSync(
        code,
        isNewMember ? 'member_joined' : 'member_presence',
        { displayName: existing ? existing.displayName : displayName, connected: true },
        now,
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

  setMemberConnected(roomCode: string, memberTokenHash: string, connected: boolean): StoredCoopRoom | null {
    const code = roomCode.toUpperCase();
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.db
        .prepare(
          'SELECT display_name, connected, last_seen_at FROM coop_room_members WHERE room_code = ? AND member_token_hash = ?',
        )
        .get(code, memberTokenHash) as { display_name: string; connected: number; last_seen_at: string } | undefined;
      if (!existing) {
        this.db.exec('ROLLBACK;');
        return null;
      }
      const prevConnected = existing.connected === 1;
      const unchangedRecently =
        prevConnected === connected &&
        nowMs - Date.parse(existing.last_seen_at) < PRESENCE_HEARTBEAT_DEBOUNCE_MS;
      if (unchangedRecently) {
        this.db.exec('COMMIT;');
        return this.hydrate(code);
      }
      this.db
        .prepare(
          'UPDATE coop_room_members SET connected = ?, last_seen_at = ? WHERE room_code = ? AND member_token_hash = ?',
        )
        .run(connected ? 1 : 0, now, code, memberTokenHash);
      this.db
        .prepare('UPDATE coop_rooms SET version = version + 1, updated_at = ? WHERE room_code = ?')
        .run(now, code);
      this.appendEventSync(
        code,
        'member_presence',
        { displayName: existing.display_name, connected },
        now,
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
      if (current.status === 'closed') {
        this.db.exec('ROLLBACK;');
        throw new RoomClosedError();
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

      this.appendEventSync(
        code,
        'state_synced',
        { version: params.expectedVersion + 1, hasDiscovery: Boolean(params.discovery) },
        now,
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

  touchRoomVersion(
    roomCode: string,
    eventMeta?: { eventType?: CoopRoomEventType; payload?: Record<string, unknown> },
  ): StoredCoopRoom | null {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const res = this.db
        .prepare('UPDATE coop_rooms SET version = version + 1, updated_at = ? WHERE room_code = ?')
        .run(now, code);
      if (Number(res.changes) === 0) {
        this.db.exec('ROLLBACK;');
        return null;
      }
      this.appendEventSync(code, eventMeta?.eventType ?? 'state_synced', eventMeta?.payload ?? {}, now);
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

  closeRoom(roomCode: string, actorTokenHash: string): StoredCoopRoom | null {
    const code = roomCode.toUpperCase();
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const current = this.hydrate(code);
      if (!current) {
        this.db.exec('ROLLBACK;');
        return null;
      }
      if (current.hostTokenHash !== actorTokenHash) {
        this.db.exec('ROLLBACK;');
        throw new RoomForbiddenError('Only the room host can close this private room.');
      }
      if (current.status === 'closed') {
        this.db.exec('COMMIT;');
        return current;
      }
      this.db
        .prepare("UPDATE coop_rooms SET status = 'closed', version = version + 1, updated_at = ? WHERE room_code = ?")
        .run(now, code);
      this.db
        .prepare('UPDATE coop_room_members SET connected = 0, last_seen_at = ? WHERE room_code = ?')
        .run(now, code);
      this.appendEventSync(code, 'room_closed', { version: current.version + 1 }, now);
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

  listRoomEventsSince(
    roomCode: string,
    afterEventId: number,
    limit = 50,
  ): StoredCoopRoomEvent[] {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const safeAfter = Math.max(0, Math.floor(afterEventId));
    const rows = this.db
      .prepare(
        `SELECT event_id, room_code, event_type, payload_json, created_at
         FROM coop_room_events
         WHERE room_code = ? AND event_id > ?
         ORDER BY event_id ASC
         LIMIT ?`,
      )
      .all(roomCode.toUpperCase(), safeAfter, safeLimit) as unknown as EventRow[];
    return rows.map((r) => ({
      eventId: Number(r.event_id),
      roomCode: r.room_code,
      eventType: r.event_type,
      payload: safeParse<Record<string, unknown>>(r.payload_json, {}),
      createdAt: r.created_at,
    }));
  }

  pruneExpiredRooms(): number {
    const now = new Date().toISOString();
    const res = this.db.prepare('DELETE FROM coop_rooms WHERE expires_at <= ?').run(now);
    return Number(res.changes ?? 0);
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
