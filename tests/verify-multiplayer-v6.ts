import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { config } from '../server/config.js';
import {
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../server/game/profileStore.js';
import {
  resetSessionRepositoryForTest,
  setSessionRepository,
} from '../server/game/sessionStore.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import {
  InMemoryRoomRepository,
  ROOM_TTL_MS,
  resetRoomRepositoryForTest,
  setRoomRepository,
} from '../server/repositories/roomRepository.js';
import { createGameRouter } from '../server/routes/gameRoutes.js';
import { createRoomRouter } from '../server/routes/roomRoutes.js';

function cookieHeader(token: string) {
  return {
    'Content-Type': 'application/json',
    Cookie: `${config.profileCookieName}=${token}`,
  };
}

async function readSseChunkMatching(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs = 5000,
): Promise<string> {
  const decoder = new TextDecoder();
  let acc = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(50, deadline - Date.now());
    const result = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), remaining),
      ),
    ]);
    if (result.value) {
      acc += decoder.decode(result.value, { stream: true });
      if (predicate(acc)) return acc;
    }
    if (result.done) break;
  }
  throw new Error(`Timed out waiting for matching SSE chunk. Buffer: ${acc.slice(-300)}`);
}

async function runMultiplayerV6Tests() {
  const realProfiles = path.resolve(process.cwd(), 'server', 'data', 'runtime', 'profiles.json');
  const realHashBefore = fs.existsSync(realProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realProfiles)).digest('hex')
    : null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-multiplayer-v6-'));
  const sqlitePath = path.join(tmpDir, 'shared-multiplayer.sqlite');
  const prevKey = config.geminiApiKey;
  config.geminiApiKey = '';

  // Two independent repository bundles sharing ONE SQLite DB file, simulating two Cloud Run instances.
  const reposA = createRepositories({ provider: 'sqlite', sqlitePath });
  const reposB = createRepositories({ provider: 'sqlite', sqlitePath });
  setProfileRepository(reposA.profileRepo);
  setSessionRepository(reposA.sessionRepo);
  setRoomRepository(reposA.roomRepo);

  const appA = express();
  appA.use(express.json());
  appA.use('/api', createGameRouter());
  const serverA = await new Promise<ReturnType<typeof appA.listen>>((resolve) => {
    const s = appA.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addrA = serverA.address();
  assert.ok(addrA && typeof addrA === 'object');
  const urlA = `http://127.0.0.1:${addrA.port}/api`;

  // Instance B mounts its own independent room router wired to reposB (separate in-memory listener map!).
  const appB = express();
  appB.use(express.json());
  appB.use(
    '/api/rooms',
    createRoomRouter({
      roomRepo: reposB.roomRepo,
      sessionRepo: reposB.sessionRepo,
      pollIntervalMs: 250,
    }),
  );
  const serverB = await new Promise<ReturnType<typeof appB.listen>>((resolve) => {
    const s = appB.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addrB = serverB.address();
  assert.ok(addrB && typeof addrB === 'object');
  const urlB = `http://127.0.0.1:${addrB.port}/api`;

  try {
    // 1. Verify InMemoryRoomRepository parity for closeRoom, events, expiry
    const memRepo = new InMemoryRoomRepository();
    const memRoom = memRepo.createRoom({
      caseId: 'case_0427',
      caseNumber: '0427',
      hostTokenHash: 'h1',
      hostDisplayName: 'Host',
      sessionId: 's1',
    });
    assert.ok(memRoom.latestEventId >= 1);
    const closedMem = memRepo.closeRoom(memRoom.roomCode, 'h1');
    assert.equal(closedMem?.status, 'closed');
    assert.ok(memRepo.listRoomEventsSince(memRoom.roomCode, 0).some((e) => e.eventType === 'room_closed'));

    // 2. Host + 4 additional players (5 total synthetic players)
    const tokHost = crypto.randomBytes(32).toString('hex');
    const tokP2 = crypto.randomBytes(32).toString('hex');
    const tokP3 = crypto.randomBytes(32).toString('hex');
    const tokP4 = crypto.randomBytes(32).toString('hex');
    const tokP5 = crypto.randomBytes(32).toString('hex');

    const startRes = await fetch(`${urlA}/start`, {
      method: 'POST',
      headers: cookieHeader(tokHost),
      body: JSON.stringify({ caseId: 'case_0427' }),
    });
    assert.equal(startRes.status, 201);
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    // Host inspects a real exhibit from Case 0427 so teammates verify inspectedEvidenceIds sync
    const evListRes = await fetch(`${urlA}/evidence`, {
      headers: { ...cookieHeader(tokHost), Authorization: `Bearer ${sessionId}` },
    });
    assert.equal(evListRes.status, 200);
    const evListBody = (await evListRes.json()) as {
      evidence: Array<{ id: string; catalogCode: string; name: string }>;
    };
    const firstExhibit = evListBody.evidence[0];
    assert.ok(firstExhibit?.id, 'Case 0427 must have at least one exhibit');

    const evRes = await fetch(`${urlA}/evidence?inspect=${encodeURIComponent(firstExhibit.id)}`, {
      headers: { ...cookieHeader(tokHost), Authorization: `Bearer ${sessionId}` },
    });
    assert.equal(evRes.status, 200);

    // Host creates room on Instance A
    const createRes = await fetch(`${urlA}/rooms`, {
      method: 'POST',
      headers: { ...cookieHeader(tokHost), Authorization: `Bearer ${sessionId}` },
      body: JSON.stringify({ displayName: 'Host One' }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      room: {
        roomCode: string;
        version: number;
        latestEventId: number;
        phase: string;
        inspectedEvidenceIds: string[];
        accusationSummary: unknown;
      };
    };
    const { roomCode } = created.room;
    assert.equal(created.room.phase, 'investigating');
    assert.equal(created.room.accusationSummary, null);
    assert.ok(created.room.latestEventId >= 1);
    assert.ok(created.room.inspectedEvidenceIds.includes(firstExhibit.id));
    assert.ok(!JSON.stringify(created).includes('lieLedger'));

    // 3. Unauthorized access blocked (no cookie -> 401; non-member -> 403)
    assert.equal((await fetch(`${urlA}/rooms/${roomCode}`)).status, 401);
    assert.equal((await fetch(`${urlA}/rooms/${roomCode}`, { headers: cookieHeader(tokP5) })).status, 403);
    assert.equal((await fetch(`${urlA}/rooms/${roomCode}/events/poll`, { headers: cookieHeader(tokP5) })).status, 403);

    // 4. Simultaneous joins: P2, P3, P4 succeed; P5 rejected with 409 ROOM_FULL
    const joinResults = await Promise.all(
      [
        { tok: tokP2, name: 'Player Two' },
        { tok: tokP3, name: 'Player Three' },
        { tok: tokP4, name: 'Player Four' },
        { tok: tokP5, name: 'Player Five' },
      ].map((p) =>
        fetch(`${urlA}/rooms/${roomCode}/join`, {
          method: 'POST',
          headers: cookieHeader(p.tok),
          body: JSON.stringify({ displayName: p.name }),
        }),
      ),
    );
    const statuses = joinResults.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 409], 'Exactly 4 total members allowed; 5th must return 409');

    // Duplicate rejoin by existing member succeeds cleanly without exceeding cap
    const acceptedTok = joinResults.findIndex((r) => r.status === 200);
    const rejoinTok = [tokP2, tokP3, tokP4, tokP5][acceptedTok];
    const rejoinRes = await fetch(`${urlB}/rooms/${roomCode}/join`, {
      method: 'POST',
      headers: cookieHeader(rejoinTok),
      body: JSON.stringify({ displayName: 'Rejoined Investigator' }),
    });
    assert.equal(rejoinRes.status, 200);
    const afterRejoin = (await rejoinRes.json()) as {
      room: { version: number; latestEventId: number; members: unknown[] };
    };
    assert.equal(afterRejoin.room.members.length, 4);

    // 5. Cross-instance SSE delivery:
    //    Client subscribes on INSTANCE B while Host writes sync on INSTANCE A!
    const sseAbortB = new AbortController();
    const sseResB = await fetch(`${urlB}/rooms/${roomCode}/events`, {
      headers: cookieHeader(rejoinTok),
      signal: sseAbortB.signal,
    });
    assert.equal(sseResB.status, 200);
    const readerB = sseResB.body!.getReader();
    const firstChunkB = await readSseChunkMatching(readerB, (t) => t.includes('data: ') && t.includes(roomCode));
    assert.ok(firstChunkB.includes('id: '), 'SSE frame must include monotonic event id:');

    // Host updates flags, notes, rationales, and shares discovery on INSTANCE A
    const syncResA = await fetch(`${urlA}/rooms/${roomCode}/sync`, {
      method: 'POST',
      headers: cookieHeader(tokHost),
      body: JSON.stringify({
        expectedVersion: afterRejoin.room.version,
        sharedFlags: ['S1', 'S4'],
        sharedNotes: 'Cross-instance sync verified!',
        sharedRationales: { S1: firstExhibit.id },
        discovery: {
          kind: 'exhibit',
          id: firstExhibit.id,
          label: `${firstExhibit.catalogCode} — ${firstExhibit.name}`,
        },
      }),
    });
    assert.equal(syncResA.status, 200);
    const syncedA = (await syncResA.json()) as { room: { version: number; latestEventId: number } };

    // Instance B SSE listener MUST receive the update from the shared DB outbox within ~2s!
    const crossChunk = await readSseChunkMatching(
      readerB,
      (t) => t.includes('Cross-instance sync verified!') && t.includes(`"eventId":${syncedA.room.latestEventId}`),
      4000,
    );
    assert.ok(crossChunk.includes(`id: ${syncedA.room.latestEventId}`));
    assert.ok(crossChunk.includes(firstExhibit.catalogCode));
    assert.ok(!crossChunk.includes('lieLedger'));
    sseAbortB.abort();

    // 6. Simultaneous stale sync -> 409 VERSION_CONFLICT
    const conflictRes = await fetch(`${urlB}/rooms/${roomCode}/sync`, {
      method: 'POST',
      headers: cookieHeader(rejoinTok),
      body: JSON.stringify({
        expectedVersion: afterRejoin.room.version,
        sharedNotes: 'Stale write attempt',
      }),
    });
    assert.equal(conflictRes.status, 409);

    // 7. Reconnect with Last-Event-ID & JSON poll fallback
    const pollRes = await fetch(`${urlB}/rooms/${roomCode}/events/poll?after=0`, {
      headers: cookieHeader(rejoinTok),
    });
    assert.equal(pollRes.status, 200);
    const pollBody = (await pollRes.json()) as {
      events: Array<{ eventId: number; eventType: string }>;
      latestEventId: number;
    };
    assert.ok(pollBody.events.length >= 3);
    assert.ok(pollBody.events.every((e, i, arr) => i === 0 || e.eventId > arr[i - 1].eventId));

    const reconnectAbort = new AbortController();
    const reconnectRes = await fetch(`${urlB}/rooms/${roomCode}/events`, {
      headers: {
        ...cookieHeader(rejoinTok),
        'Last-Event-ID': String(afterRejoin.room.latestEventId),
      },
      signal: reconnectAbort.signal,
    });
    assert.equal(reconnectRes.status, 200);
    const replayReader = reconnectRes.body!.getReader();
    const replayChunk = await readSseChunkMatching(replayReader, (t) => t.includes('Cross-instance sync verified!'));
    const idMatch = replayChunk.match(/^id:\s*(\d+)/m);
    assert.ok(idMatch && Number(idMatch[1]) >= syncedA.room.latestEventId, 'Reconnect SSE frame must carry monotonic id >= last seen event');

    // 8. Non-host cannot close room (403 ROOM_HOST_REQUIRED)
    const nonHostClose = await fetch(`${urlB}/rooms/${roomCode}/close`, {
      method: 'POST',
      headers: cookieHeader(rejoinTok),
      body: JSON.stringify({}),
    });
    assert.equal(nonHostClose.status, 403);

    // 9. Host closes room on Instance A -> Instance B SSE receives `event: closed` and subsequent writes fail with 409 ROOM_CLOSED
    const hostClose = await fetch(`${urlA}/rooms/${roomCode}/close`, {
      method: 'POST',
      headers: cookieHeader(tokHost),
      body: JSON.stringify({}),
    });
    assert.equal(hostClose.status, 200);
    const closedChunk = await readSseChunkMatching(replayReader, (t) => t.includes('event: closed'), 4000);
    assert.ok(closedChunk.includes('event: closed'));
    reconnectAbort.abort();

    const syncAfterClose = await fetch(`${urlA}/rooms/${roomCode}/sync`, {
      method: 'POST',
      headers: cookieHeader(tokHost),
      body: JSON.stringify({ expectedVersion: 99, sharedNotes: 'Should fail' }),
    });
    assert.equal(syncAfterClose.status, 409);
    const closedBody = (await syncAfterClose.json()) as { error: string };
    assert.equal(closedBody.error, 'ROOM_CLOSED');

    // 10. Expired room pruning works cleanly
    const tempRoom = reposA.roomRepo.createRoom({
      caseId: 'case_0427',
      caseNumber: '0427',
      hostTokenHash: 'expired_host',
      hostDisplayName: 'Expired Host',
      sessionId: 'expired_session',
    });
    assert.ok(tempRoom && typeof tempRoom === 'object' && 'roomCode' in tempRoom);
    const expiredIso = new Date(Date.now() - ROOM_TTL_MS).toISOString();
    // Force expiry using a fresh handle on the temp SQLite file
    const { DatabaseSync } = await import('node:sqlite');
    const rawDb = new DatabaseSync(sqlitePath);
    rawDb.prepare('UPDATE coop_rooms SET expires_at = ? WHERE room_code = ?').run(expiredIso, (tempRoom as { roomCode: string }).roomCode);
    rawDb.close();
    const pruned = await reposA.roomRepo.pruneExpiredRooms();
    assert.ok(pruned >= 1);
    assert.equal(await reposA.roomRepo.findRoom((tempRoom as { roomCode: string }).roomCode), null);

    console.log('MULTIPLAYER V6 (4-PLAYER, CROSS-INSTANCE OUTBOX SSE, HOST CLOSE, PRUNE) VERIFICATION PASSED');
  } finally {
    serverA.close();
    serverB.close();
    reposA.close();
    reposB.close();
    config.geminiApiKey = prevKey;
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();
    resetRoomRepositoryForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });

    const realHashAfter = fs.existsSync(realProfiles)
      ? crypto.createHash('sha256').update(fs.readFileSync(realProfiles)).digest('hex')
      : null;
    assert.equal(realHashAfter, realHashBefore);
  }
}

runMultiplayerV6Tests().catch((err) => {
  console.error('MULTIPLAYER V6 VERIFICATION FAILED:', err);
  process.exit(1);
});
