import { Router, type Request, type Response } from 'express';
import { agentOrchestrator } from '../agents/orchestrator.js';
import {
  appendSetCookie,
  extractRawGuestToken,
  isSecureRequest,
} from '../auth/cookies.js';
import { getCaseById, loadCase0427 } from '../game/caseLoader.js';
import {
  buildProfileCookieHeader,
  createRawPlayerToken,
  getInvestigationSnapshotForProfile,
  hashPlayerToken,
} from '../game/profileStore.js';
import {
  isValidEvidenceIdForCase,
  isValidStatementId,
  isValidWitnessIdForCase,
  sanitizeQuestion,
  sanitizeUserText,
} from '../game/sanitizers.js';
import {
  appendInterrogationTurnsAsync,
  getSessionAsync,
  saveSessionAsync,
} from '../game/sessionStore.js';
import { getAuthContext } from '../middleware/authMiddleware.js';
import { createIpRateLimiter } from '../middleware/rateLimit.js';
import {
  RoomFullError,
  RoomVersionConflictError,
  getRoomRepository,
  type StoredCoopRoom,
} from '../repositories/roomRepository.js';
import type {
  CoopRoomSnapshot,
  CoopSharedDiscovery,
  EvidenceId,
  InterrogationMessage,
  StatementId,
} from '../types.js';

const ROOM_CODE_REGEX = /^[A-Z2-9]{6}$/;

interface SseClient {
  memberTokenHash: string;
  res: Response;
}

const roomSubscribers = new Map<string, Set<SseClient>>();

function extractCallerTokenHash(req: Request): string | null {
  const auth = getAuthContext(req);
  if (auth.kind === 'account') return auth.ownerTokenHash;
  const guest = extractRawGuestToken(req);
  return guest ? hashPlayerToken(guest) : null;
}

function resolveOrIssueCallerTokenHash(req: Request, res: Response): string {
  const existing = extractCallerTokenHash(req);
  if (existing) return existing;
  const fresh = createRawPlayerToken();
  appendSetCookie(res, buildProfileCookieHeader(fresh, isSecureRequest(req)));
  return hashPlayerToken(fresh);
}

function extractSessionToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const headerToken = req.headers['x-session-id'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  return null;
}

function defaultMemberName(req: Request, fallback: string): string {
  const auth = getAuthContext(req);
  if (auth.kind === 'account' && auth.account.displayName) {
    return sanitizeUserText(auth.account.displayName, 40) || fallback;
  }
  return fallback;
}

function toRoomSnapshot(
  room: StoredCoopRoom,
  viewerTokenHash: string,
  recentTranscript: InterrogationMessage[] = [],
): CoopRoomSnapshot {
  return {
    roomCode: room.roomCode,
    caseId: room.caseId,
    caseNumber: room.caseNumber,
    status: room.status,
    version: room.version,
    isHost: room.hostTokenHash === viewerTokenHash,
    members: room.members.map((m) => ({
      displayName: m.displayName,
      role: m.role,
      connected: m.connected,
      isYou: m.memberTokenHash === viewerTokenHash,
      lastSeenAt: m.lastSeenAt,
    })),
    sharedFlags: room.sharedFlags,
    sharedNotes: room.sharedNotes,
    sharedRationales: room.sharedRationales,
    sharedDiscoveries: room.sharedDiscoveries,
    recentTranscript: recentTranscript.slice(-16),
    updatedAt: room.updatedAt,
    expiresAt: room.expiresAt,
  };
}

async function loadRoomTranscript(sessionId: string): Promise<InterrogationMessage[]> {
  const session = await getSessionAsync(sessionId);
  if (!session) return [];
  const all = Object.values(session.interrogationHistory).flat();
  all.sort((a, b) => a.id.localeCompare(b.id));
  return all.slice(-16);
}

async function broadcastRoomUpdate(room: StoredCoopRoom): Promise<void> {
  const clients = roomSubscribers.get(room.roomCode);
  if (!clients || clients.size === 0) return;
  const transcript = await loadRoomTranscript(room.sessionId);
  for (const client of Array.from(clients)) {
    const payload = JSON.stringify({
      type: 'snapshot',
      room: toRoomSnapshot(room, client.memberTokenHash, transcript),
    });
    try {
      client.res.write(`data: ${payload}\n\n`);
    } catch {
      clients.delete(client);
    }
  }
}

function requireRoomCode(req: Request, res: Response): string | null {
  const raw = typeof req.params.code === 'string' ? req.params.code.trim().toUpperCase() : '';
  if (!ROOM_CODE_REGEX.test(raw)) {
    res.status(400).json({ error: 'INVALID_ROOM_CODE', message: 'Invalid room code format.' });
    return null;
  }
  return raw;
}

/**
 * Private Co-op Investigation Rooms API.
 * Enforces strict room membership, optimistic concurrency versioning, and zero secret leakage.
 * Real-time updates stream over Server-Sent Events (single-instance); multi-instance fan-out
 * requires a shared pub/sub broker (documented in DEPLOYMENT.md).
 */
export function createRoomRouter(): Router {
  const router = Router();
  const roomLimiter = createIpRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    label: 'co-op room',
  });
  const roomAskLimiter = createIpRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    label: 'co-op interrogation',
  });

  /**
   * POST /api/rooms
   * Creates a private room bound to the host's active owned investigation session.
   */
  router.post('/', roomLimiter, async (req: Request, res: Response) => {
    const sessionToken = extractSessionToken(req);
    const session = await getSessionAsync(sessionToken);
    if (!session) {
      res.status(401).json({
        error: 'INVALID_SESSION',
        message: 'Start a case before creating a private co-op room.',
      });
      return;
    }
    const callerHash = extractCallerTokenHash(req);
    if (!callerHash || (session.playerTokenHash && session.playerTokenHash !== callerHash)) {
      res.status(403).json({
        error: 'SESSION_OWNER_MISMATCH',
        message: 'You can only host a room for your own active investigation.',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const requestedName = sanitizeUserText(body?.displayName, 40);
    const hostDisplayName = requestedName || defaultMemberName(req, 'Lead Investigator');

    try {
      const room = await getRoomRepository().createRoom({
        caseId: session.caseId,
        caseNumber: session.caseNumber,
        hostTokenHash: callerHash,
        hostDisplayName,
        sessionId: session.sessionId,
      });
      const transcript = await loadRoomTranscript(room.sessionId);
      res.status(201).json({ room: toRoomSnapshot(room, callerHash, transcript) });
    } catch (err) {
      console.error('[POST /api/rooms] failed:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'ROOM_CREATE_FAILED', message: 'Unable to create private room.' });
    }
  });

  /**
   * POST /api/rooms/:code/join
   */
  router.post('/:code/join', roomLimiter, async (req: Request, res: Response) => {
    const roomCode = requireRoomCode(req, res);
    if (!roomCode) return;

    const callerHash = resolveOrIssueCallerTokenHash(req, res);
    const body = req.body as Record<string, unknown> | undefined;
    const requestedName = sanitizeUserText(body?.displayName, 40);
    const displayName = requestedName || defaultMemberName(req, 'Investigator');

    try {
      const room = await getRoomRepository().joinRoom(roomCode, callerHash, displayName);
      if (!room) {
        res.status(404).json({
          error: 'ROOM_NOT_FOUND',
          message: 'Private room not found or expired.',
        });
        return;
      }
      await broadcastRoomUpdate(room);
      const transcript = await loadRoomTranscript(room.sessionId);
      res.json({ room: toRoomSnapshot(room, callerHash, transcript) });
    } catch (err) {
      if (err instanceof RoomFullError) {
        res.status(409).json({ error: 'ROOM_FULL', message: err.message });
        return;
      }
      console.error('[POST /api/rooms/:code/join] failed:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'ROOM_JOIN_FAILED', message: 'Unable to join private room.' });
    }
  });

  /**
   * GET /api/rooms/:code
   */
  router.get('/:code', roomLimiter, async (req: Request, res: Response) => {
    const roomCode = requireRoomCode(req, res);
    if (!roomCode) return;

    const callerHash = extractCallerTokenHash(req);
    if (!callerHash) {
      res.status(401).json({ error: 'PLAYER_AUTH_REQUIRED', message: 'Investigator session required.' });
      return;
    }

    const room = await getRoomRepository().findRoom(roomCode);
    if (!room) {
      res.status(404).json({ error: 'ROOM_NOT_FOUND', message: 'Private room not found or expired.' });
      return;
    }
    if (!room.members.some((m) => m.memberTokenHash === callerHash)) {
      res.status(403).json({
        error: 'ROOM_ACCESS_DENIED',
        message: 'Join this private room with its room code before viewing its dossier.',
      });
      return;
    }

    const transcript = await loadRoomTranscript(room.sessionId);
    res.json({ room: toRoomSnapshot(room, callerHash, transcript) });
  });

  /**
   * POST /api/rooms/:code/sync
   * Optimistically versioned update of shared flags, deductions/notes, or discovered items.
   */
  router.post('/:code/sync', roomLimiter, async (req: Request, res: Response) => {
    const roomCode = requireRoomCode(req, res);
    if (!roomCode) return;

    const callerHash = extractCallerTokenHash(req);
    if (!callerHash) {
      res.status(401).json({ error: 'PLAYER_AUTH_REQUIRED', message: 'Investigator session required.' });
      return;
    }

    const repo = getRoomRepository();
    const existing = await repo.findRoom(roomCode);
    if (!existing) {
      res.status(404).json({ error: 'ROOM_NOT_FOUND', message: 'Private room not found or expired.' });
      return;
    }
    const member = existing.members.find((m) => m.memberTokenHash === callerHash);
    if (!member) {
      res.status(403).json({ error: 'ROOM_ACCESS_DENIED', message: 'Not a member of this room.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const expectedVersion = Number(body?.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      res.status(400).json({ error: 'INVALID_VERSION', message: 'Valid expectedVersion is required.' });
      return;
    }

    const caseDef = getCaseById(existing.caseId) ?? loadCase0427();
    let sharedFlags: StatementId[] | undefined;
    if (Array.isArray(body?.sharedFlags)) {
      const deduped: StatementId[] = [];
      for (const id of body.sharedFlags) {
        if (!isValidStatementId(id)) {
          res.status(400).json({ error: 'INVALID_STATEMENT_ID', message: 'Invalid statement ID.' });
          return;
        }
        if (!deduped.includes(id)) deduped.push(id);
      }
      if (deduped.length > 3) {
        res.status(400).json({ error: 'TOO_MANY_FLAGS', message: 'Flag at most 3 statements.' });
        return;
      }
      sharedFlags = deduped;
    }

    let sharedNotes: string | undefined;
    if (typeof body?.sharedNotes === 'string') {
      sharedNotes = sanitizeUserText(body.sharedNotes, 1200);
    }

    let sharedRationales: Partial<Record<StatementId, EvidenceId | ''>> | undefined;
    if (body?.sharedRationales && typeof body.sharedRationales === 'object' && !Array.isArray(body.sharedRationales)) {
      sharedRationales = {};
      for (const [k, v] of Object.entries(body.sharedRationales as Record<string, unknown>)) {
        if (!isValidStatementId(k)) continue;
        if (v === '') {
          sharedRationales[k] = '';
        } else if (isValidEvidenceIdForCase(caseDef, v)) {
          sharedRationales[k] = v;
        }
      }
    }

    let discovery: CoopSharedDiscovery | undefined;
    if (body?.discovery && typeof body.discovery === 'object' && !Array.isArray(body.discovery)) {
      const d = body.discovery as Record<string, unknown>;
      const kind = d.kind === 'exhibit' || d.kind === 'clue' || d.kind === 'note' ? d.kind : null;
      const id = sanitizeUserText(d.id, 64);
      const label = sanitizeUserText(d.label, 120);
      if (kind && id && label) {
        discovery = {
          kind,
          id,
          label,
          sharedBy: member.displayName,
          sharedAt: new Date().toISOString(),
        };
      }
    }

    try {
      const updated = await repo.syncRoomState({
        roomCode,
        expectedVersion,
        sharedFlags,
        sharedNotes,
        sharedRationales,
        discovery,
      });
      if (!updated) {
        res.status(404).json({ error: 'ROOM_NOT_FOUND', message: 'Private room not found.' });
        return;
      }
      await broadcastRoomUpdate(updated);
      const transcript = await loadRoomTranscript(updated.sessionId);
      res.json({ room: toRoomSnapshot(updated, callerHash, transcript) });
    } catch (err) {
      if (err instanceof RoomVersionConflictError) {
        const transcript = await loadRoomTranscript(err.latest.sessionId);
        res.status(409).json({
          error: 'VERSION_CONFLICT',
          message: err.message,
          room: toRoomSnapshot(err.latest, callerHash, transcript),
        });
        return;
      }
      console.error('[POST /api/rooms/:code/sync] failed:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'ROOM_SYNC_FAILED', message: 'Unable to sync room state.' });
    }
  });

  /**
   * POST /api/rooms/:code/ask
   * Collaborative witness interrogation executed against the room's authoritative session.
   */
  router.post('/:code/ask', roomAskLimiter, async (req: Request, res: Response) => {
    const roomCode = requireRoomCode(req, res);
    if (!roomCode) return;

    const callerHash = extractCallerTokenHash(req);
    if (!callerHash) {
      res.status(401).json({ error: 'PLAYER_AUTH_REQUIRED', message: 'Investigator session required.' });
      return;
    }

    const repo = getRoomRepository();
    const room = await repo.findRoom(roomCode);
    if (!room) {
      res.status(404).json({ error: 'ROOM_NOT_FOUND', message: 'Private room not found or expired.' });
      return;
    }
    const member = room.members.find((m) => m.memberTokenHash === callerHash);
    if (!member) {
      res.status(403).json({ error: 'ROOM_ACCESS_DENIED', message: 'Not a member of this room.' });
      return;
    }

    const session = await getSessionAsync(room.sessionId);
    if (!session) {
      res.status(404).json({ error: 'SESSION_EXPIRED', message: 'Host investigation session expired.' });
      return;
    }

    const caseDef = getCaseById(session.caseId) ?? loadCase0427();
    const body = req.body as Record<string, unknown> | undefined;
    const witnessId = body?.witnessId;
    if (!isValidWitnessIdForCase(caseDef, witnessId)) {
      res.status(400).json({ error: 'INVALID_WITNESS', message: 'Invalid witness for this case.' });
      return;
    }

    const question = sanitizeQuestion(body?.question);
    if (!question || question.length < 3) {
      res.status(400).json({ error: 'INVALID_QUESTION', message: 'Enter at least 3 characters.' });
      return;
    }

    let confrontedEvidenceId: EvidenceId | undefined;
    if (body?.evidenceId !== undefined && body?.evidenceId !== null && body?.evidenceId !== '') {
      if (!isValidEvidenceIdForCase(caseDef, body.evidenceId)) {
        res.status(400).json({ error: 'INVALID_EVIDENCE_ID', message: 'Invalid exhibit for this case.' });
        return;
      }
      confrontedEvidenceId = body.evidenceId;
    }

    try {
      const priorHistory = session.interrogationHistory[witnessId] ?? [];
      const snapshot = session.playerTokenHash
        ? await getInvestigationSnapshotForProfile({ tokenHash: session.playerTokenHash, caseDef })
        : null;

      const result = await agentOrchestrator.askWitness({
        session,
        caseDef,
        witnessId,
        question,
        history: priorHistory,
        confrontedEvidenceId,
        snapshot,
      });

      const now = Date.now();
      const timestamp = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });

      const detectiveMsg: InterrogationMessage = {
        id: `rq-${now}-${Math.random().toString(36).slice(2, 7)}`,
        witnessId,
        sender: 'detective',
        text: `[${member.displayName}] ${question}`,
        timestamp,
        confrontedEvidenceId: confrontedEvidenceId ?? null,
        confrontedEvidenceLabel: result.confrontedEvidenceLabel ?? null,
      };
      const witnessMsg: InterrogationMessage = {
        id: `ra-${now}-${Math.random().toString(36).slice(2, 7)}`,
        witnessId,
        sender: 'witness',
        text: result.reply,
        timestamp,
        mode: result.aiMode,
        confrontedEvidenceId: confrontedEvidenceId ?? null,
        confrontedEvidenceLabel: result.confrontedEvidenceLabel ?? null,
      };

      priorHistory.push(detectiveMsg, witnessMsg);
      session.interrogationHistory[witnessId] = priorHistory.slice(-40);
      await appendInterrogationTurnsAsync(session.sessionId, witnessId, [detectiveMsg, witnessMsg]);
      await saveSessionAsync(session);

      const touched = (await repo.touchRoomVersion(roomCode)) ?? room;
      await broadcastRoomUpdate(touched);
      const transcript = await loadRoomTranscript(touched.sessionId);
      res.json({
        reply: result.reply,
        aiMode: result.aiMode,
        room: toRoomSnapshot(touched, callerHash, transcript),
      });
    } catch (err) {
      console.error('[POST /api/rooms/:code/ask] failed:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'ROOM_ASK_FAILED', message: 'Unable to question witness in room.' });
    }
  });

  /**
   * POST /api/rooms/:code/leave
   */
  router.post('/:code/leave', roomLimiter, async (req: Request, res: Response) => {
    const roomCode = requireRoomCode(req, res);
    if (!roomCode) return;

    const callerHash = extractCallerTokenHash(req);
    if (!callerHash) {
      res.status(401).json({ error: 'PLAYER_AUTH_REQUIRED', message: 'Investigator session required.' });
      return;
    }

    const updated = await getRoomRepository().setMemberConnected(roomCode, callerHash, false);
    if (updated) {
      await broadcastRoomUpdate(updated);
    }
    res.json({ ok: true });
  });

  /**
   * GET /api/rooms/:code/events
   * Real-time Server-Sent Events stream with membership verification and disconnect tracking.
   */
  router.get('/:code/events', async (req: Request, res: Response) => {
    const roomCode = requireRoomCode(req, res);
    if (!roomCode) return;

    const callerHash = extractCallerTokenHash(req);
    if (!callerHash) {
      res.status(401).json({ error: 'PLAYER_AUTH_REQUIRED', message: 'Investigator session required.' });
      return;
    }

    const repo = getRoomRepository();
    const room = await repo.findRoom(roomCode);
    if (!room) {
      res.status(404).json({ error: 'ROOM_NOT_FOUND', message: 'Private room not found or expired.' });
      return;
    }
    if (!room.members.some((m) => m.memberTokenHash === callerHash)) {
      res.status(403).json({ error: 'ROOM_ACCESS_DENIED', message: 'Not a member of this room.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const client: SseClient = { memberTokenHash: callerHash, res };
    let bucket = roomSubscribers.get(roomCode);
    if (!bucket) {
      bucket = new Set();
      roomSubscribers.set(roomCode, bucket);
    }
    bucket.add(client);

    const connectedRoom = (await repo.setMemberConnected(roomCode, callerHash, true)) ?? room;
    await broadcastRoomUpdate(connectedRoom);

    const pingTimer = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(pingTimer);
      }
    }, 20_000);
    pingTimer.unref();

    req.on('close', () => {
      clearInterval(pingTimer);
      const set = roomSubscribers.get(roomCode);
      set?.delete(client);
      if (set && set.size === 0) roomSubscribers.delete(roomCode);
      const stillConnected = Array.from(set ?? []).some((c) => c.memberTokenHash === callerHash);
      if (!stillConnected) {
        void Promise.resolve(repo.setMemberConnected(roomCode, callerHash, false)).then((disconnected) => {
          if (disconnected) {
            void broadcastRoomUpdate(disconnected);
          }
        });
      }
    });
  });

  return router;
}
