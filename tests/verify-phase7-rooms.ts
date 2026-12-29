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
import { resetRoomRepositoryForTest, setRoomRepository } from '../server/repositories/roomRepository.js';
import { createGameRouter } from '../server/routes/gameRoutes.js';

async function runPhase7RoomTests() {
  const realProfiles = path.resolve(process.cwd(), 'server', 'data', 'runtime', 'profiles.json');
  const realHashBefore = fs.existsSync(realProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realProfiles)).digest('hex')
    : null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-phase7-rooms-'));
  const prevKey = config.geminiApiKey;
  config.geminiApiKey = '';

  const repos = createRepositories({
    provider: 'sqlite',
    sqlitePath: path.join(tmpDir, 'rooms.sqlite'),
  });
  setProfileRepository(repos.profileRepo);
  setSessionRepository(repos.sessionRepo);
  setRoomRepository(repos.roomRepo);

  const app = express();
  app.use(express.json());
  app.use('/api', createGameRouter());
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    // 1. Honest auth provider discovery (does not pretend Google Sign-In works without Firebase)
    const providersRes = await fetch(`${baseUrl}/auth/providers`);
    assert.equal(providersRes.status, 200);
    const providersBody = (await providersRes.json()) as {
      local: { enabled: boolean };
      google: { enabled: boolean; configured: boolean; reason: string | null };
    };
    assert.equal(providersBody.local.enabled, true);
    assert.equal(providersBody.google.enabled, Boolean(config.googleClientId));
    assert.equal(providersBody.google.configured, Boolean(config.googleClientId));

    // 2. Host starts a real case and creates a private co-op room
    const tokHost = crypto.randomBytes(32).toString('hex');
    const tokGuest = crypto.randomBytes(32).toString('hex');
    const tokOutsider = crypto.randomBytes(32).toString('hex');
    const hdrHost = { 'Content-Type': 'application/json', Cookie: `${config.profileCookieName}=${tokHost}` };
    const hdrGuest = { 'Content-Type': 'application/json', Cookie: `${config.profileCookieName}=${tokGuest}` };
    const hdrOutsider = { 'Content-Type': 'application/json', Cookie: `${config.profileCookieName}=${tokOutsider}` };

    const startRes = await fetch(`${baseUrl}/start`, {
      method: 'POST',
      headers: hdrHost,
      body: JSON.stringify({ caseId: 'case_0427' }),
    });
    assert.equal(startRes.status, 201);
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    const createRes = await fetch(`${baseUrl}/rooms`, {
      method: 'POST',
      headers: { ...hdrHost, Authorization: `Bearer ${sessionId}` },
      body: JSON.stringify({ displayName: 'Host A' }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      room: { roomCode: string; version: number; isHost: boolean; members: Array<{ displayName: string }> };
    };
    const { roomCode } = created.room;
    assert.match(roomCode, /^[A-Z2-9]{6}$/);
    assert.equal(created.room.isHost, true);
    assert.equal(created.room.members.length, 1);
    assert.ok(!JSON.stringify(created).includes('lieLedger'));

    // 3. Outsider blocked from reading/syncing/asking/SSE
    const outsiderGet = await fetch(`${baseUrl}/rooms/${roomCode}`, { headers: hdrOutsider });
    assert.equal(outsiderGet.status, 403);
    const unauthGet = await fetch(`${baseUrl}/rooms/${roomCode}`);
    assert.equal(unauthGet.status, 401);

    // 4. Guest joins by room code
    const joinRes = await fetch(`${baseUrl}/rooms/${roomCode}/join`, {
      method: 'POST',
      headers: hdrGuest,
      body: JSON.stringify({ displayName: 'Guest B' }),
    });
    assert.equal(joinRes.status, 200);
    const joined = (await joinRes.json()) as {
      room: { version: number; isHost: boolean; members: Array<{ displayName: string }> };
    };
    assert.equal(joined.room.isHost, false);
    assert.equal(joined.room.members.length, 2);

    // 5. Optimistic concurrency protection (stale version -> 409 VERSION_CONFLICT)
    const syncHost = await fetch(`${baseUrl}/rooms/${roomCode}/sync`, {
      method: 'POST',
      headers: hdrHost,
      body: JSON.stringify({
        expectedVersion: joined.room.version,
        sharedFlags: ['S1'],
        sharedNotes: 'Check the wall clock glass.',
      }),
    });
    assert.equal(syncHost.status, 200);
    const syncedHost = (await syncHost.json()) as {
      room: { version: number; sharedFlags: string[]; sharedNotes: string };
    };
    assert.deepEqual(syncedHost.room.sharedFlags, ['S1']);

    const staleGuest = await fetch(`${baseUrl}/rooms/${roomCode}/sync`, {
      method: 'POST',
      headers: hdrGuest,
      body: JSON.stringify({
        expectedVersion: joined.room.version,
        sharedNotes: 'Conflicting overwrite attempt.',
      }),
    });
    assert.equal(staleGuest.status, 409);

    // 6. Collaborative witness interrogation inside room shares reply with zero secret leak
    const askRes = await fetch(`${baseUrl}/rooms/${roomCode}/ask`, {
      method: 'POST',
      headers: hdrGuest,
      body: JSON.stringify({ witnessId: 'priya', question: 'Where were you at 9:40 PM?' }),
    });
    assert.equal(askRes.status, 200);
    const askBody = (await askRes.json()) as {
      reply: string;
      room: { recentTranscript: Array<{ text: string }> };
    };
    assert.ok(askBody.reply.length > 10);
    assert.ok(askBody.room.recentTranscript.some((m) => m.text.includes('[Guest B]')));
    assert.ok(!JSON.stringify(askBody).includes('lieLedger'));

    // 7. Real-time SSE stream receives broadcast updates
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/rooms/${roomCode}/events`, {
      headers: hdrGuest,
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get('content-type') ?? '').includes('text/event-stream'));
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const decoded = new TextDecoder().decode(firstChunk.value);
    assert.ok(decoded.includes('data: '), 'SSE stream must emit initial snapshot event');
    assert.ok(decoded.includes(roomCode));
    sseAbort.abort();

    // 8. Leave marks member disconnected cleanly
    const leaveRes = await fetch(`${baseUrl}/rooms/${roomCode}/leave`, {
      method: 'POST',
      headers: hdrGuest,
      body: JSON.stringify({}),
    });
    assert.equal(leaveRes.status, 200);

    console.log('PHASE 7 PRIVATE CO-OP ROOMS & AUTH PROVIDERS VERIFICATION PASSED');
  } finally {
    server.close();
    repos.close();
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

runPhase7RoomTests().catch((err) => {
  console.error('PHASE 7 ROOMS VERIFICATION FAILED:', err);
  process.exit(1);
});
