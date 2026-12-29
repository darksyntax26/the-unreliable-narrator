import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getCaseById, loadCampaignCases } from '../server/game/caseLoader.js';
import { JsonProfileRepository } from '../server/game/jsonProfileRepository.js';
import {
  consumeHintToken,
  createRawPlayerToken,
  getOrCreateProfile,
  hashPlayerToken,
  peekProfileRepository,
} from '../server/game/profileStore.js';
import { getActiveSessionCount } from '../server/game/sessionStore.js';
import { createProfileRepository } from '../server/repositories/createProfileRepository.js';
import { migrateJsonProfilesToSqlite } from '../server/repositories/migrateJsonToSqlite.js';
import { SqliteProfileRepository } from '../server/repositories/sqliteProfileRepository.js';
import { withIsolatedTestEnv } from './helpers/testEnv.js';

const FORBIDDEN_PRE_REVEAL_KEYS = new Set([
  'lieLedger',
  'lie_ledger',
  'isLie',
  'truthFact',
  'isCulprit',
  'expectedChoice',
  'expectedOrder',
  'expectedSelection',
  'anomalyNote',
  'rewardMessage',
  'hiddenDetail',
]);

function assertNoForbiddenKeys(obj: unknown, label: string, currentPath = '$'): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenKeys(item, label, `${currentPath}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    assert.ok(
      !FORBIDDEN_PRE_REVEAL_KEYS.has(k),
      `${label}: forbidden pre-reveal key "${k}" found at ${currentPath}.${k}`,
    );
    assertNoForbiddenKeys(v, label, `${currentPath}.${k}`);
  }
}

async function runPhase1Verification() {
  const realRuntimeProfiles = path.resolve(process.cwd(), 'server', 'data', 'runtime', 'profiles.json');
  const realProfilesHashBefore = fs.existsSync(realRuntimeProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
    : null;

  // 1. Repository factory checks (sqlite default, json supported, postgres reserved cleanly)
  assert.throws(() => createProfileRepository({ provider: 'postgres' }), /DB_PROVIDER=postgres/);

  // 2. Security Hardening Suite (1A, 1B, 1C, 1D, ownership binding, hotspot inspect, retry discoveredClues)
  await withIsolatedTestEnv({ provider: 'sqlite' }, async ({ repo, request }) => {
    const healthRes = await request('/api/health');
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; version: string; dbProvider: string };
    assert.equal(health.ok, true);
    assert.equal(health.version, '3.0.0-alpha.1');
    assert.equal(health.dbProvider, 'sqlite');

    // Unauthenticated GET /api/evidence blocked
    const unauthEv = await request('/api/evidence');
    assert.equal(unauthEv.status, 401, 'GET /api/evidence must reject unauthenticated callers');

    const tokenA = createRawPlayerToken();
    const tokenB = createRawPlayerToken();
    const headersA = { 'Content-Type': 'application/json', 'X-Player-Token': tokenA };
    const headersB = { 'Content-Type': 'application/json', 'X-Player-Token': tokenB };

    // Start Case 0427 as Player A & verify zero hiddenDetail / secret keys on /api/start
    const start427Res = await request('/api/start', {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ caseId: 'case_0427' }),
    });
    assert.equal(start427Res.status, 201);
    const start427 = (await start427Res.json()) as {
      sessionId: string;
      caseInfo: {
        crimeScene: { hotspots: Array<{ id: string; hiddenDetail?: string; revealed?: boolean }> };
        locations: Array<{ id: string; hotspots: Array<{ id: string; hiddenDetail?: string }> }>;
      };
      investigationState: { clues: Array<{ id: string; revealDetail?: string }> };
    };
    assertNoForbiddenKeys(start427, 'POST /api/start (case_0427)');

    const authA = { ...headersA, Authorization: `Bearer ${start427.sessionId}` };

    // Session ownership enforcement across investigation routes
    const missingOwnerRes = await request('/api/investigation/state', {
      method: 'GET',
      headers: { Authorization: `Bearer ${start427.sessionId}` },
    });
    assert.equal(missingOwnerRes.status, 401, 'Bearer session without player token must return 401');

    const wrongOwnerPaths: Array<[string, string, string?]> = [
      ['GET', '/api/evidence'],
      ['GET', '/api/investigation/state'],
      ['POST', '/api/ask', JSON.stringify({ witnessId: 'priya', question: 'Where were you?' })],
      ['POST', '/api/retry-question', JSON.stringify({ witnessId: 'mohan', question: 'Tell the truth!' })],
      ['POST', '/api/hint', '{}'],
      ['POST', '/api/scan', '{}'],
      ['POST', '/api/location/visit', JSON.stringify({ locationId: 'loc_0427_kitchen' })],
      ['POST', '/api/clue/discover', JSON.stringify({ clueId: 'clue_latch_gap', state: 'collected' })],
      ['POST', '/api/hotspot/inspect', JSON.stringify({ hotspotId: 'hs_0427_clock' })],
      ['POST', '/api/clue/combine', JSON.stringify({ clueA: 'a', clueB: 'b' })],
      ['POST', '/api/puzzle/solve', JSON.stringify({ puzzleId: 'pz_0427_timeline', orderedIds: [] })],
      ['POST', '/api/accuse', JSON.stringify({ selectedLieIds: ['S2'] })],
      ['POST', '/api/reveal', '{}'],
    ];
    for (const [method, urlPath, body] of wrongOwnerPaths) {
      const res = await request(urlPath, {
        method,
        headers: { ...headersB, Authorization: `Bearer ${start427.sessionId}` },
        body,
      });
      assert.equal(
        res.status,
        403,
        `Cross-player ${method} ${urlPath} must return 403 SESSION_OWNER_MISMATCH (got ${res.status})`,
      );
    }

    // 1A: state='located' must NEVER return revealDetail
    const locatedRes = await request('/api/clue/discover', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({
        clueId: 'clue_brass_hands',
        toolId: 'magnifying_glass',
        state: 'located',
      }),
    });
    assert.equal(locatedRes.status, 200);
    const locatedJson = (await locatedRes.json()) as {
      newState: string;
      xpAwarded: number;
      revealDetail: string | null;
      investigationState: { clues: Array<{ id: string; revealDetail?: string }> };
    };
    assert.equal(locatedJson.newState, 'located');
    assert.equal(locatedJson.xpAwarded, 0);
    assert.equal(locatedJson.revealDetail, null, '1A: located clue must NOT return top-level revealDetail');
    assert.equal(
      locatedJson.investigationState.clues.find((c) => c.id === 'clue_brass_hands')?.revealDetail,
      undefined,
    );

    // 1D: Client cannot self-declare 'analysed'
    const selfAnalyseRes = await request('/api/clue/discover', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({
        clueId: 'clue_opener_fiber',
        toolId: 'magnifying_glass',
        state: 'analysed',
      }),
    });
    assert.equal(selfAnalyseRes.status, 200);
    const selfAnalyseJson = (await selfAnalyseRes.json()) as { newState: string };
    assert.equal(
      selfAnalyseJson.newState,
      'collected',
      '1D: client-supplied analysed state must be clamped to collected',
    );

    // Server-gated hotspot inspection returns hiddenDetail only after passing tool check
    const noToolInspect = await request('/api/hotspot/inspect', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ hotspotId: 'hs_0427_clock' }),
    });
    assert.equal(noToolInspect.status, 400, 'Tool-gated hotspot must reject missing tool');

    const okInspect = await request('/api/hotspot/inspect', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ hotspotId: 'hs_0427_clock', toolId: 'magnifying_glass' }),
    });
    assert.equal(okInspect.status, 200);
    const okInspectJson = (await okInspect.json()) as {
      hiddenDetail: string | null;
      xpAwarded: number;
      investigationState: { inspectedHotspotIds: string[] };
    };
    assert.ok(okInspectJson.hiddenDetail && okInspectJson.hiddenDetail.includes('9:40'));
    assert.ok(okInspectJson.investigationState.inspectedHotspotIds.includes('hs_0427_clock'));

    // Pressure-mode retry succeeds while Player A has discovered clues (verifies retry-question discoveredClues path)
    const retryRes = await request('/api/retry-question', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ witnessId: 'mohan', question: 'Explain the opener fiber and 9:40 clock!' }),
    });
    assert.equal(retryRes.status, 200);
    const retryJson = (await retryRes.json()) as { reply: string; inventory: { retryTokens: number } };
    assert.ok(retryJson.reply.length > 15);
    assert.equal(retryJson.inventory.retryTokens, 1);

    // 1C: Locked room bypass prevention in Case 0431 (loc_0431_room414)
    const hashA = hashPlayerToken(tokenA);
    await repo.withProfileLock(
      hashA,
      () => {
        throw new Error('must exist');
      },
      (p) => {
        p.unlockedCaseIds.push('case_0431');
        return { result: null, persist: true };
      },
    );

    const start431Res = await request('/api/start', {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ caseId: 'case_0431' }),
    });
    assert.equal(start431Res.status, 201);
    const start431 = (await start431Res.json()) as {
      sessionId: string;
      caseInfo: { locations: Array<{ id: string; unlocked: boolean; hotspots: unknown[] }> };
    };
    assertNoForbiddenKeys(start431, 'POST /api/start (case_0431)');
    const room414 = start431.caseInfo.locations.find((l) => l.id === 'loc_0431_room414');
    assert.equal(room414?.unlocked, false);
    assert.equal(room414?.hotspots.length, 0);

    const auth431 = { ...headersA, Authorization: `Bearer ${start431.sessionId}` };

    const lockedClueRes = await request('/api/clue/discover', {
      method: 'POST',
      headers: auth431,
      body: JSON.stringify({
        clueId: 'clue_0431_latent',
        toolId: 'uv_flashlight',
        state: 'collected',
      }),
    });
    assert.equal(lockedClueRes.status, 403, '1C: clue inside locked Room 414 must return 403 LOCATION_LOCKED');

    const c431 = getCaseById('case_0431')!;
    const lockedPuzzleRes = await request('/api/puzzle/solve', {
      method: 'POST',
      headers: auth431,
      body: JSON.stringify({
        puzzleId: 'pz_0431_prints',
        choice: c431.puzzles!.find((p) => p.id === 'pz_0431_prints')!.expectedChoice,
      }),
    });
    assert.equal(lockedPuzzleRes.status, 403, '1C: puzzle inside locked Room 414 must return 403 LOCATION_LOCKED');

    // Unlock Room 414 legitimately by solving pz_0431_latch -> now Room 414 clue works
    const latchSolve = await request('/api/puzzle/solve', {
      method: 'POST',
      headers: auth431,
      body: JSON.stringify({
        puzzleId: 'pz_0431_latch',
        choice: c431.puzzles!.find((p) => p.id === 'pz_0431_latch')!.expectedChoice,
      }),
    });
    assert.equal(latchSolve.status, 200);

    const unlockedClueRes = await request('/api/clue/discover', {
      method: 'POST',
      headers: auth431,
      body: JSON.stringify({
        clueId: 'clue_0431_latent',
        toolId: 'uv_flashlight',
        state: 'collected',
      }),
    });
    assert.equal(unlockedClueRes.status, 200, 'Clue inside Room 414 succeeds after unlocking');
    assert.ok(((await unlockedClueRes.json()) as { revealDetail: string | null }).revealDetail);

    // Zero-leak scan across ALL 7 campaign cases on fresh player profile
    const tokenC = createRawPlayerToken();
    const headersC = { 'Content-Type': 'application/json', 'X-Player-Token': tokenC };
    const hashCReal = hashPlayerToken(tokenC);
    await getOrCreateProfile(hashCReal);
    await repo.withProfileLock(
      hashCReal,
      () => {
        throw new Error('missing');
      },
      (p) => {
        p.unlockedCaseIds = loadCampaignCases().map((c) => c.caseId!);
        return { result: null, persist: true };
      },
    );
    for (const c of loadCampaignCases()) {
      const sRes = await request('/api/start', {
        method: 'POST',
        headers: headersC,
        body: JSON.stringify({ caseId: c.caseId }),
      });
      assert.equal(sRes.status, 201, `Start ${c.caseId} must succeed when unlocked`);
      assertNoForbiddenKeys(await sRes.json(), `POST /api/start (${c.caseId})`);
    }
  });

  // 3. Verify isolation restored repository & cleared sessions cleanly
  assert.equal(getActiveSessionCount(), 0, 'Session store must be empty after test teardown');
  assert.equal(peekProfileRepository(), null, 'activeRepository must be restored after test teardown');

  // 4. SQLite persistence, concurrency, unbounded claimed_sessions (>200), & read-only V2.2 JSON migration
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-sqlite-mig-'));
  try {
    const legacyPath = path.join(migDir, 'profiles.json');
    const sqlitePath = path.join(migDir, 'v3.sqlite');
    const legacyTokenHash = hashPlayerToken(createRawPlayerToken());

    const jsonRepo = new JsonProfileRepository(legacyPath);
    await jsonRepo.getOrCreateByTokenHash(legacyTokenHash, () => ({
      tokenHash: legacyTokenHash,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      xp: 420,
      inventory: { hintTokens: 7, scannerCharges: 3, retryTokens: 4 },
      unlockedCaseIds: ['case_0427', 'case_0428'],
      caseProgress: {
        case_0427: {
          caseId: 'case_0427',
          attempts: 2,
          completed: true,
          perfectCleared: true,
          bestScore: 60,
          bestLiesIdentified: 3,
          lastPlayedAt: '2026-12-02T00:00:00.000Z',
          firstClearedAt: '2026-12-01T12:00:00.000Z',
        },
      },
      firstClearCaseIds: ['case_0427'],
      firstPerfectCaseIds: ['case_0427'],
      claimedSessionIds: Array.from({ length: 225 }, (_, i) => `sess_${i}`),
      achievements: ['first_case_closed', 'perfect_case'],
      unlockedTools: ['magnifying_glass', 'evidence_camera', 'document_analysis'],
      discoveredCluesByCase: { case_0427: { clue_brass_hands: 'connected' } },
      visitedLocationsByCase: { case_0427: ['loc_0427_study'] },
      unlockedLocationsByCase: {},
      solvedPuzzlesByCase: { case_0427: ['pz_0427_timeline'] },
      completedCombinationsByCase: { case_0427: ['combo_0427_timing'] },
      rewardedClueIdsByCase: { case_0427: ['clue_brass_hands'] },
      rewardedPuzzleIdsByCase: { case_0427: ['pz_0427_timeline'] },
    }));

    const legacyHashBefore = crypto.createHash('sha256').update(fs.readFileSync(legacyPath)).digest('hex');

    const sqlRepo = new SqliteProfileRepository(sqlitePath);
    try {
      const report1 = await migrateJsonProfilesToSqlite(legacyPath, sqlRepo);
      assert.equal(report1.profilesMigrated, 1);
      assert.equal(report1.profilesSkippedExisting, 0);

      // Re-running migration must be idempotent
      const report2 = await migrateJsonProfilesToSqlite(legacyPath, sqlRepo);
      assert.equal(report2.profilesMigrated, 0);
      assert.equal(report2.profilesSkippedExisting, 1);

      const loaded = await sqlRepo.findByTokenHash(legacyTokenHash);
      assert.ok(loaded);
      assert.equal(loaded.xp, 420);
      assert.equal(loaded.inventory.hintTokens, 7);
      assert.equal(loaded.claimedSessionIds.length, 225, 'Unbounded claimed_sessions must retain all 225 IDs');
      assert.equal(loaded.discoveredCluesByCase?.case_0427?.clue_brass_hands, 'connected');
      assert.deepEqual(loaded.solvedPuzzlesByCase?.case_0427, ['pz_0427_timeline']);

      // Source JSON must remain byte-for-byte identical
      const legacyHashAfter = crypto.createHash('sha256').update(fs.readFileSync(legacyPath)).digest('hex');
      assert.equal(legacyHashAfter, legacyHashBefore, 'Migration must not alter source profiles.json');
    } finally {
      sqlRepo.close();
    }

    // Reopen SQLite from disk + verify concurrency under 10 parallel deductions
    const sqlReloaded = new SqliteProfileRepository(sqlitePath);
    try {
      await sqlReloaded.withProfileLock(
        legacyTokenHash,
        () => {
          throw new Error('missing');
        },
        (p) => {
          p.inventory.hintTokens = 15;
          return { result: null, persist: true };
        },
      );
      const { setProfileRepository, resetProfileRepositoryForTest } = await import('../server/game/profileStore.js');
      setProfileRepository(sqlReloaded);
      try {
        await Promise.all(Array.from({ length: 10 }, () => consumeHintToken(legacyTokenHash)));
        const after = await getOrCreateProfile(legacyTokenHash);
        assert.equal(after.inventory.hintTokens, 5, 'SQLite transaction + queue must prevent lost updates');
      } finally {
        resetProfileRepositoryForTest();
      }
    } finally {
      sqlReloaded.close();
    }
  } finally {
    fs.rmSync(migDir, { recursive: true, force: true });
  }

  // 5. Real rate-limiter isolation check across separate routers in the same process
  await withIsolatedTestEnv({ provider: 'sqlite' }, async ({ request }) => {
    const ph = { 'Content-Type': 'application/json', 'X-Player-Token': createRawPlayerToken() };
    let hit429 = false;
    for (let i = 0; i < 20; i += 1) {
      const r = await request('/api/start', { method: 'POST', headers: ph, body: '{}' });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, 'First router must exhaust its own startLimiter');
  });

  await withIsolatedTestEnv({ provider: 'sqlite' }, async ({ request }) => {
    const ph = { 'Content-Type': 'application/json', 'X-Player-Token': createRawPlayerToken() };
    const r = await request('/api/start', { method: 'POST', headers: ph, body: '{}' });
    assert.equal(r.status, 201, 'Second isolated router must start with fresh rate-limit buckets');
  });

  // 6. Verify real runtime profiles.json was NEVER touched
  if (realProfilesHashBefore !== null) {
    const realProfilesHashAfter = crypto
      .createHash('sha256')
      .update(fs.readFileSync(realRuntimeProfiles))
      .digest('hex');
    assert.equal(
      realProfilesHashAfter,
      realProfilesHashBefore,
      'Real server/data/runtime/profiles.json MUST NOT be modified by tests',
    );
  }

  console.log('ALL V3 PHASE 1 CHECKS PASSED:');
  console.log('- 1A: revealDetail strictly omitted on located state');
  console.log('- 1B: hiddenDetail & secret keys absent across all 7 campaign cases on /api/start');
  console.log('- 1C: locked Room 414 clues & puzzles return 403 LOCATION_LOCKED until unlocked');
  console.log('- 1D: client self-declared analysed state clamped to collected');
  console.log('- Session ownership enforced (401 missing token / 403 wrong player) across all 13 routes');
  console.log('- Server-gated POST /api/hotspot/inspect & retry-question discoveredClues verified');
  console.log('- SQLite WAL persistence, concurrency (10 parallel deductions), unbounded claimed_sessions (225) & read-only V2.2 JSON migration verified');
  console.log('- Router rate-limiter, session, and repository isolation verified (real profiles.json untouched)');
}

runPhase1Verification().catch((err) => {
  console.error('PHASE 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
