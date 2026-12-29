import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../server/config.js';
import {
  createRawPlayerToken,
  hashPlayerToken,
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../server/game/profileStore.js';
import {
  resetSessionRepositoryForTest,
  setSessionRepository,
} from '../server/game/sessionStore.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import { hashSessionId } from '../server/repositories/sessionRepository.js';
import { SqliteSessionRepository } from '../server/repositories/sqliteSessionRepository.js';
import { createInProcessRequest, createIsolatedApp } from './helpers/testEnv.js';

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
  'session_id_hash',
]);

function assertNoForbiddenKeys(
  obj: unknown,
  label: string,
  allowedRevealedHotspots: ReadonlySet<string> = new Set(['hs_0427_clock']),
  currentPath = '$',
): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) =>
      assertNoForbiddenKeys(item, label, allowedRevealedHotspots, `${currentPath}[${idx}]`),
    );
    return;
  }
  const rec = obj as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (
      k === 'hiddenDetail' &&
      rec.revealed === true &&
      typeof rec.id === 'string' &&
      allowedRevealedHotspots.has(rec.id)
    ) {
      continue;
    }
    assert.ok(
      !FORBIDDEN_PRE_REVEAL_KEYS.has(k),
      `${label}: forbidden pre-reveal key "${k}" found at ${currentPath}.${k}`,
    );
    assertNoForbiddenKeys(v, label, allowedRevealedHotspots, `${currentPath}.${k}`);
  }
}

async function runPhase2aStep1Verification() {
  const realRuntimeProfiles = path.resolve(process.cwd(), 'server', 'data', 'runtime', 'profiles.json');
  const realHashBefore = fs.existsSync(realRuntimeProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
    : null;

  const prevGeminiKey = config.geminiApiKey;
  config.geminiApiKey = '';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-phase2a-step1-'));
  const sqlitePath = path.join(tmpDir, 'durable.sqlite');

  try {
    // 1. Additive migration v1 -> v2 preserves existing Phase 1 players
    const v1Hash = hashPlayerToken(createRawPlayerToken());
    const legacyDb = new DatabaseSync(sqlitePath);
    legacyDb.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      CREATE TABLE players (
        token_hash TEXT PRIMARY KEY,
        xp INTEGER NOT NULL DEFAULT 0,
        hint_tokens INTEGER NOT NULL DEFAULT 2,
        scanner_charges INTEGER NOT NULL DEFAULT 1,
        retry_tokens INTEGER NOT NULL DEFAULT 2,
        unlocked_case_ids_json TEXT NOT NULL,
        unlocked_tools_json TEXT NOT NULL,
        achievements_json TEXT NOT NULL,
        first_clear_case_ids_json TEXT NOT NULL,
        first_perfect_case_ids_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations VALUES (1, 'v3_phase1_initial_profile_schema', '2026-12-29T00:00:00.000Z');
      INSERT INTO players VALUES ('${v1Hash}', 320, 4, 2, 3, '["case_0427","case_0428"]', '["magnifying_glass","evidence_camera"]', '["first_case_closed"]', '["case_0427"]', '[]', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z');
      CREATE TABLE case_progress (
        token_hash TEXT NOT NULL, case_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        completed INTEGER NOT NULL DEFAULT 0, perfect_cleared INTEGER NOT NULL DEFAULT 0,
        best_score INTEGER NOT NULL DEFAULT 0, best_lies_identified INTEGER NOT NULL DEFAULT 0,
        discovered_clues_json TEXT NOT NULL, inspected_hotspots_json TEXT NOT NULL,
        visited_locations_json TEXT NOT NULL, unlocked_locations_json TEXT NOT NULL,
        solved_puzzles_json TEXT NOT NULL, completed_combos_json TEXT NOT NULL,
        rewarded_clues_json TEXT NOT NULL, rewarded_puzzles_json TEXT NOT NULL,
        last_played_at TEXT NOT NULL, first_cleared_at TEXT,
        PRIMARY KEY (token_hash, case_id),
        FOREIGN KEY (token_hash) REFERENCES players (token_hash) ON DELETE CASCADE
      );
      CREATE TABLE claimed_sessions (
        session_id TEXT NOT NULL, token_hash TEXT NOT NULL, claimed_at TEXT NOT NULL,
        PRIMARY KEY (token_hash, session_id),
        FOREIGN KEY (token_hash) REFERENCES players (token_hash) ON DELETE CASCADE
      );
    `);
    legacyDb.close();

    // Open server #1 against the migrated DB
    const bundle1 = createRepositories({ provider: 'sqlite', sqlitePath });
    setProfileRepository(bundle1.profileRepo);
    setSessionRepository(bundle1.sessionRepo);
    const req1 = createInProcessRequest(createIsolatedApp());

    const migratedPlayer = await bundle1.profileRepo.findByTokenHash(v1Hash);
    assert.ok(migratedPlayer, 'Existing Phase 1 player must survive v1->v2 migration');
    assert.equal(migratedPlayer.xp, 320);

    // Health exposes durable session provider
    const health = (await (await req1('/api/health')).json()) as {
      dbProvider: string;
      sessionProvider: string;
    };
    assert.equal(health.dbProvider, 'sqlite');
    assert.equal(health.sessionProvider, 'sqlite');

    const tokenA = createRawPlayerToken();
    const tokenB = createRawPlayerToken();
    const headersA = { 'Content-Type': 'application/json', 'X-Player-Token': tokenA };
    const headersB = { 'Content-Type': 'application/json', 'X-Player-Token': tokenB };

    // Unauthorized resume checks before any session exists
    assert.equal(
      (await req1('/api/session/resume')).status,
      401,
      'Resume without credentials must return 401',
    );
    assert.equal(
      (await req1('/api/session/resume', { headers: headersB })).status,
      404,
      'Resume latest for player with no sessions must return 404',
    );

    // Start session on server #1
    const startRes = await req1('/api/start', {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ caseId: 'case_0427' }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as {
      sessionId: string;
      statements: Array<{ id: string; text: string }>;
    };
    const authA = { ...headersA, Authorization: `Bearer ${started.sessionId}` };

    // Verify raw sessionId is NOT stored in SQLite (only SHA-256 hash)
    const rawCheckDb = new DatabaseSync(sqlitePath);
    const rawRow = rawCheckDb
      .prepare('SELECT session_id_hash FROM sessions WHERE session_id_hash = ?')
      .get(hashSessionId(started.sessionId)) as { session_id_hash: string } | undefined;
    const leakedRaw = rawCheckDb
      .prepare('SELECT session_id_hash FROM sessions WHERE session_id_hash = ?')
      .get(started.sessionId);
    rawCheckDb.close();
    assert.ok(rawRow, 'Hashed sessionId must exist in sessions table');
    assert.equal(leakedRaw, undefined, 'Raw sessionId must never be stored in DB');

    // Perform full investigation actions: evidence inspect, hotspot inspect, ask, retry, hint, scan
    await req1('/api/evidence?inspect=ev_clock', { method: 'GET', headers: authA });
    await req1('/api/hotspot/inspect', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ hotspotId: 'hs_0427_clock', toolId: 'magnifying_glass' }),
    });
    const askRes = await req1('/api/ask', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({
        witnessId: 'priya',
        question: 'Confirm your phone call alibi.',
        evidenceId: 'ev_call_record',
      }),
    });
    assert.equal(askRes.status, 200);

    await new Promise((r) => setTimeout(r, 650));
    const retryRes = await req1('/api/retry-question', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({
        witnessId: 'mohan',
        question: 'Explain the kitchen latch gap between 9:34 and 9:46 PM!',
      }),
    });
    assert.equal(retryRes.status, 200);

    const hintRes = await req1('/api/hint', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ statementId: 'S2' }),
    });
    assert.equal(hintRes.status, 200);

    const scanRes = await req1('/api/scan', { method: 'POST', headers: authA, body: '{}' });
    assert.equal(scanRes.status, 200);

    // Confirm >40 interrogation turns are durably retained in interrogation_turns
    const extraTurns = Array.from({ length: 44 }, (_, i) => ({
      id: `bulk-${i}`,
      witnessId: 'rao',
      sender: (i % 2 === 0 ? 'detective' : 'witness') as 'detective' | 'witness',
      text: `Archived exchange ${i}`,
      timestamp: '10:05 PM',
    }));
    await bundle1.sessionRepo.appendTurns(started.sessionId, 'rao', extraTurns);
    const allRaoTurns = await bundle1.sessionRepo.listAllTurnsForWitness(started.sessionId, 'rao');
    assert.equal(allRaoTurns.length, 44, 'Full turn history (>40) must remain persisted on disk');

    // Ownership checks on GET /api/session/resume
    assert.equal(
      (
        await req1('/api/session/resume', {
          headers: { Authorization: `Bearer ${started.sessionId}` },
        })
      ).status,
      401,
      'Resume with Bearer only (no player token) must return 401',
    );
    assert.equal(
      (
        await req1('/api/session/resume', {
          headers: { ...headersB, Authorization: `Bearer ${started.sessionId}` },
        })
      ).status,
      403,
      'Cross-player resume must return 403 SESSION_OWNER_MISMATCH',
    );
    assert.equal(
      (
        await req1('/api/session/resume', {
          headers: { ...headersA, Authorization: `Bearer ${'f'.repeat(64)}` },
        })
      ).status,
      401,
      'Unknown sessionId must return 401',
    );

    // Zero-leak resume BEFORE restart (phase=investigating)
    const resumeInvestigating = (await (
      await req1('/api/session/resume', { headers: authA })
    ).json()) as Record<string, unknown>;
    assertNoForbiddenKeys(resumeInvestigating, 'GET /api/session/resume (investigating)');
    assert.equal(resumeInvestigating.phase, 'investigating');
    assert.equal(resumeInvestigating.hasSessionToken, true);
    assert.equal(resumeInvestigating.score, null);
    assert.equal(resumeInvestigating.reveal, null);

    // SIMULATE FULL SERVER RESTART: close bundle1 and reset singletons completely
    bundle1.close();
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();

    const bundle2 = createRepositories({ provider: 'sqlite', sqlitePath });
    setProfileRepository(bundle2.profileRepo);
    setSessionRepository(bundle2.sessionRepo);
    const req2 = createInProcessRequest(createIsolatedApp());

    // Resume after restart with Bearer token
    const resumed2 = (await (
      await req2('/api/session/resume', { headers: authA })
    ).json()) as {
      phase: string;
      caseId: string;
      inspectedEvidenceIds: string[];
      hintsUsed: number;
      revealedHints: unknown[];
      scannerUsed: boolean;
      scannerLinks: unknown[];
      retryUsedCount: number;
      pressuredWitnessIds: string[];
      interrogationHistory: Record<string, Array<{ text: string; pressured?: boolean; confrontedEvidenceLabel?: string | null }>>;
    };
    assertNoForbiddenKeys(resumed2, 'GET /api/session/resume (post-restart investigating)');
    assert.equal(resumed2.caseId, 'case_0427');
    assert.equal(resumed2.phase, 'investigating');
    assert.ok(resumed2.inspectedEvidenceIds.includes('ev_clock'));
    assert.equal(resumed2.hintsUsed, 1);
    assert.equal(resumed2.revealedHints.length, 1);
    assert.equal(resumed2.scannerUsed, true);
    assert.ok(resumed2.scannerLinks.length >= 3);
    assert.equal(resumed2.retryUsedCount, 1);
    assert.deepEqual(resumed2.pressuredWitnessIds, ['mohan']);
    assert.equal(resumed2.interrogationHistory.priya.length, 2);
    assert.ok(
      resumed2.interrogationHistory.priya[0].confrontedEvidenceLabel?.includes('EX-0427-C'),
      'Confronted evidence label must survive restart',
    );
    assert.equal(resumed2.interrogationHistory.mohan[0].pressured, true);
    assert.equal(
      resumed2.interrogationHistory.rao.length,
      40,
      'API hydration returns latest 40 messages while DB retains all 44',
    );

    // Resume latest session without Bearer token succeeds with hasSessionToken=false & zero leaks
    const resumeLatest = (await (
      await req2('/api/session/resume', { headers: headersA })
    ).json()) as { resumed: boolean; hasSessionToken: boolean; caseId: string };
    assertNoForbiddenKeys(resumeLatest, 'GET /api/session/resume (latest)');
    assert.equal(resumeLatest.resumed, true);
    assert.equal(resumeLatest.hasSessionToken, false);
    assert.equal(resumeLatest.caseId, 'case_0427');

    // Submit accusation on server #2 -> verify zero-leak resume in phase=accused
    const accuseRes = await req2('/api/accuse', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S3', 'S5'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_clock', explanation: '' },
          S3: { evidenceId: 'ev_opener', explanation: '' },
          S5: { evidenceId: 'ev_call_record', explanation: '' },
        },
      }),
    });
    assert.equal(accuseRes.status, 200);

    const resumeAccused = (await (
      await req2('/api/session/resume', { headers: authA })
    ).json()) as { phase: string; score: { totalScore: number } | null; reveal: unknown };
    assertNoForbiddenKeys(resumeAccused, 'GET /api/session/resume (accused)');
    assert.equal(resumeAccused.phase, 'accused');
    assert.equal(resumeAccused.score?.totalScore, 60);
    assert.equal(resumeAccused.reveal, null, 'Reveal must stay null before POST /api/reveal');

    // Concurrent POST /api/reveal stress check (6 simultaneous requests -> EXACTLY 1 reward grant)
    const beforeRevealProfile = await bundle2.profileRepo.findByTokenHash(hashPlayerToken(tokenA));
    const xpBeforeReveal = beforeRevealProfile?.xp ?? 0;
    const hintsBeforeReveal = beforeRevealProfile?.inventory.hintTokens ?? 0;

    const parallelReveals = await Promise.all(
      Array.from({ length: 6 }, () => req2('/api/reveal', { method: 'POST', headers: authA, body: '{}' })),
    );
    for (const r of parallelReveals) {
      assert.equal(r.status, 200, 'Every concurrent reveal must return 200');
    }
    const afterRevealProfile = await bundle2.profileRepo.findByTokenHash(hashPlayerToken(tokenA));
    assert.ok(afterRevealProfile);
    // 60*2 (120) + Easy (40) + firstClear (50) + perfect (40) + noHint (0 since 1 hint used) = +250 XP strictly once!
    assert.equal(
      afterRevealProfile.xp - xpBeforeReveal,
      250,
      'Concurrent reveals must award XP strictly ONCE',
    );
    assert.equal(
      afterRevealProfile.inventory.hintTokens - hintsBeforeReveal,
      2,
      'First clear (+1) + first perfect (+1) = +2 hint tokens strictly once',
    );
    assert.equal(await bundle2.sessionRepo.isRewardClaimed(started.sessionId), true);

    // Direct atomic tryClaimReward concurrency check on a fresh session (10 parallel -> strictly 1 winner)
    const claimSessRes = (await (
      await req2('/api/start', {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    const claimResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        bundle2.sessionRepo.tryClaimReward(claimSessRes.sessionId, hashPlayerToken(tokenA)),
      ),
    );
    assert.equal(
      claimResults.filter((c) => c.claimed).length,
      1,
      'Atomic tryClaimReward must grant claim to strictly 1 of 10 concurrent callers',
    );

    // Restart server #3 and verify phase=revealed survives cleanly
    bundle2.close();
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();

    const bundle3 = createRepositories({ provider: 'sqlite', sqlitePath });
    setProfileRepository(bundle3.profileRepo);
    setSessionRepository(bundle3.sessionRepo);
    const req3 = createInProcessRequest(createIsolatedApp());

    const resumeRevealed = (await (
      await req3('/api/session/resume', { headers: authA })
    ).json()) as { phase: string; reveal: { culprit: { name: string }; lieLedger: unknown[] } | null };
    assert.equal(resumeRevealed.phase, 'revealed');
    assert.equal(resumeRevealed.reveal?.culprit.name, 'Mohan Sharma');
    assert.equal(resumeRevealed.reveal?.lieLedger.length, 3);

    // Expired session rejected & pruned
    const expSessRes = (await (
      await req3('/api/start', {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    const expDb = (bundle3.sessionRepo as SqliteSessionRepository).getDatabaseHandle();
    expDb
      .prepare('UPDATE sessions SET expires_at = ? WHERE session_id_hash = ?')
      .run('2020-01-01T00:00:00.000Z', hashSessionId(expSessRes.sessionId));
    const expResume = await req3('/api/session/resume', {
      headers: { ...headersA, Authorization: `Bearer ${expSessRes.sessionId}` },
    });
    assert.equal(expResume.status, 401, 'Expired session must return 401 INVALID_SESSION');

    bundle3.close();
  } finally {
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();
    config.geminiApiKey = prevGeminiKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (realHashBefore !== null) {
    const realHashAfter = crypto
      .createHash('sha256')
      .update(fs.readFileSync(realRuntimeProfiles))
      .digest('hex');
    assert.equal(
      realHashAfter,
      realHashBefore,
      'Real server/data/runtime/profiles.json MUST NOT be modified by tests',
    );
  }

  console.log('ALL V3 PHASE 2A STEP 1 CHECKS PASSED:');
  console.log('- Additive SQLite migration v1 -> v2 preserved existing Phase 1 player');
  console.log('- Raw sessionId never stored at rest (SHA-256 hash key only)');
  console.log('- Active & completed sessions + append-only interrogation turns (>40 retained) survive restarts');
  console.log('- GET /api/session/resume enforces strict ownership (401/403) & handles expired/missing sessions');
  console.log('- Deep zero-leak scan passed on investigating, post-restart, latest, and accused resume states');
  console.log('- Concurrent POST /api/reveal (6x) & tryClaimReward (10x) grant rewards strictly ONCE');
  console.log('- Real server/data/runtime/profiles.json verified untouched');
}

runPhase2aStep1Verification().catch((err) => {
  console.error('PHASE 2A STEP 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
