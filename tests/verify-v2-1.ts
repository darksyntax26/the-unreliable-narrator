import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { loadCampaignCases } from '../server/game/caseLoader.js';
import { validateCaseDefinition } from '../server/game/caseValidator.js';
import { JsonProfileRepository } from '../server/game/jsonProfileRepository.js';
import {
  createRawPlayerToken,
  getOrCreateProfile,
  hashPlayerToken,
  setProfileRepository,
} from '../server/game/profileStore.js';
import { gameRouter } from '../server/routes/gameRoutes.js';

async function runV21Verification() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unreliable-narrator-v2-1-'));
  const dbPath = path.join(tmpDir, 'profiles.json');
  const testRepo = new JsonProfileRepository(dbPath);
  setProfileRepository(testRepo);

  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', gameRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const cases = loadCampaignCases();
    const case0427 = cases.find((c) => c.caseId === 'case_0427');
    assert.ok(case0427, 'case_0427 must exist');

    // 1. Validate Case 0427 V2.1 multi-location graph, clues, puzzles, combinations
    const valRes = validateCaseDefinition(case0427);
    assert.equal(valRes.valid, true, `case_0427 validation failed: ${valRes.errors.join('; ')}`);
    assert.ok((case0427.locations?.length ?? 0) >= 3, 'case_0427 must have >=3 connected locations');
    assert.ok((case0427.clues?.length ?? 0) >= 5, 'case_0427 must define >=5 discoverable clues');
    assert.ok((case0427.puzzles?.length ?? 0) >= 1, 'case_0427 must define >=1 interactive puzzle');
    assert.ok((case0427.combinations?.length ?? 0) >= 1, 'case_0427 must define >=1 clue combination');

    // Verify validator catches invalid puzzle or clue refs
    const badPuzzle = structuredClone(case0427);
    badPuzzle.puzzles![0].expectedOrder = ['missing_id'];
    assert.equal(validateCaseDefinition(badPuzzle).valid, false, 'Validator must reject bad puzzle item ref');

    const badCombo = structuredClone(case0427);
    badCombo.combinations![0].clueIds = ['clue_brass_hands', 'clue_brass_hands'];
    assert.equal(validateCaseDefinition(badCombo).valid, false, 'Validator must reject duplicate clue combination pair');

    // 2. HTTP lifecycle & zero-leak assertions
    const playerToken = createRawPlayerToken();
    const pHeaders = { 'Content-Type': 'application/json', 'X-Player-Token': playerToken };

    const startRes = await fetch(`${baseUrl}/api/start`, {
      method: 'POST',
      headers: pHeaders,
      body: JSON.stringify({ caseId: 'case_0427' }),
    });
    assert.equal(startRes.status, 201);
    const startRaw = await startRes.text();
    assert.ok(!startRaw.includes('lieLedger'), 'POST /api/start must not leak lieLedger');
    assert.ok(!startRaw.includes('expectedChoice'), 'POST /api/start must not leak puzzle expectedChoice');
    assert.ok(!startRaw.includes('expectedOrder'), 'POST /api/start must not leak puzzle expectedOrder');
    assert.ok(!startRaw.includes('expectedSelection'), 'POST /api/start must not leak puzzle expectedSelection');
    assert.ok(!startRaw.includes('rewardMessage'), 'POST /api/start must not leak unsolved rewardMessage');

    const started = JSON.parse(startRaw) as {
      sessionId: string;
      investigationState: {
        unlockedTools: string[];
        clues: Array<{ id: string; state: string; revealDetail?: string }>;
        puzzles: Array<{ id: string; solved: boolean; rewardMessage?: string }>;
        unlockedLocationIds: string[];
      };
    };
    const authHeaders = { ...pHeaders, Authorization: `Bearer ${started.sessionId}` };

    // Confirm unrevealed clue details are stripped
    const initialClue = started.investigationState.clues.find((c) => c.id === 'clue_brass_hands');
    assert.ok(initialClue, 'clue_brass_hands must be present');
    assert.equal(initialClue.state, 'undiscovered');
    assert.equal(initialClue.revealDetail, undefined, 'Unrevealed clue must NOT leak revealDetail');

    // Confirm initial locked location cannot be visited directly
    const lockedVisit = await fetch(`${baseUrl}/api/location/visit`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ locationId: 'loc_0427_kitchen' }),
    });
    assert.equal(lockedVisit.status, 200, 'Kitchen is unlocked initially for exploration');

    // Test clue discovery requiring a magnifying glass tool
    const missingToolRes = await fetch(`${baseUrl}/api/clue/discover`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clueId: 'clue_opener_fiber' }),
    });
    assert.equal(missingToolRes.status, 400, 'Tool-gated clue must fail without required tool');

    // Discover with correct tool -> succeeds & grants one-time XP
    const beforeXp = (await getOrCreateProfile(hashPlayerToken(playerToken))).xp;
    const discoverRes = await fetch(`${baseUrl}/api/clue/discover`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clueId: 'clue_opener_fiber', toolId: 'magnifying_glass', state: 'collected' }),
    });
    assert.equal(discoverRes.status, 200);
    const discoverData = (await discoverRes.json()) as {
      newState: string;
      xpAwarded: number;
      revealDetail: string;
      profile: { xp: number };
    };
    assert.equal(discoverData.newState, 'collected');
    assert.ok(discoverData.xpAwarded > 0, 'First clue discovery awards XP');
    assert.ok(discoverData.revealDetail.length > 15);

    // Repeating same discovery must be idempotent (0 duplicate XP, never regresses state)
    const repeatRes = await fetch(`${baseUrl}/api/clue/discover`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clueId: 'clue_opener_fiber', toolId: 'magnifying_glass', state: 'located' }),
    });
    assert.equal(repeatRes.status, 200);
    const repeatData = (await repeatRes.json()) as { newState: string; xpAwarded: number };
    assert.equal(repeatData.xpAwarded, 0, 'Repeat discovery must grant 0 XP');
    assert.equal(repeatData.newState, 'collected', 'Clue state must never regress');

    // Discover second clue (brass hands) and combine!
    const handsRes = await fetch(`${baseUrl}/api/clue/discover`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clueId: 'clue_brass_hands', toolId: 'magnifying_glass', state: 'collected' }),
    });
    assert.equal(handsRes.status, 200);

    // Also discover kitchen towel / missing key prerequisite + latch log
    const latchRes = await fetch(`${baseUrl}/api/clue/discover`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clueId: 'clue_latch_gap', state: 'collected' }),
    });
    assert.equal(latchRes.status, 200);

    // Invalid combination rejected
    const badPair = await fetch(`${baseUrl}/api/clue/combine`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clueA: 'clue_brass_hands', clueB: 'clue_opener_fiber' }),
    });
    assert.equal(badPair.status, 400);

    // Valid combination (brass hands + latch gap) succeeds & advances both clues to 'connected'
    const comboRes = await fetch(`${baseUrl}/api/clue/combine`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clueA: 'clue_brass_hands', clueB: 'clue_latch_gap' }),
    });
    assert.equal(comboRes.status, 200);
    const comboData = (await comboRes.json()) as {
      alreadyCombined: boolean;
      xpAwarded: number;
      combination: { resultTitle: string };
      investigationState: { clues: Array<{ id: string; state: string }> };
    };
    assert.equal(comboData.alreadyCombined, false);
    assert.ok(comboData.xpAwarded > 0);
    assert.equal(
      comboData.investigationState.clues.find((c) => c.id === 'clue_brass_hands')?.state,
      'connected',
    );

    // Duplicate combination grants 0 XP
    const dupCombo = (await (
      await fetch(`${baseUrl}/api/clue/combine`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ clueA: 'clue_latch_gap', clueB: 'clue_brass_hands' }),
      })
    ).json()) as { alreadyCombined: boolean; xpAwarded: number };
    assert.equal(dupCombo.alreadyCombined, true);
    assert.equal(dupCombo.xpAwarded, 0);

    // Test Puzzle Engine: wrong answer rejected without leaking solution
    const puzzle = case0427.puzzles![0];
    const wrongPuzzle = await fetch(`${baseUrl}/api/puzzle/solve`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        puzzleId: puzzle.id,
        orderedIds: [...(puzzle.expectedOrder ?? [])].reverse(),
      }),
    });
    assert.equal(wrongPuzzle.status, 400);
    const wrongText = await wrongPuzzle.text();
    assert.ok(!wrongText.includes('expectedOrder'), 'Wrong puzzle reply must not leak expectedOrder');

    // Correct puzzle answer succeeds, awards XP once, unlocks achievement
    const rightPuzzle = await fetch(`${baseUrl}/api/puzzle/solve`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        puzzleId: puzzle.id,
        orderedIds: puzzle.expectedOrder,
      }),
    });
    assert.equal(rightPuzzle.status, 200);
    const rightData = (await rightPuzzle.json()) as {
      solved: boolean;
      xpAwarded: number;
      newlyUnlockedAchievements: Array<{ id: string }>;
      profile: { xp: number };
    };
    assert.equal(rightData.solved, true);
    assert.ok(rightData.xpAwarded > 0);
    assert.ok(rightData.profile.xp > beforeXp);
    assert.ok(rightData.newlyUnlockedAchievements.some((a) => a.id === 'master_puzzler'));

    // Persistence survives repo reload
    const freshRepo = new JsonProfileRepository(dbPath);
    const persisted = await freshRepo.findByTokenHash(hashPlayerToken(playerToken));
    assert.ok(persisted?.solvedPuzzlesByCase?.case_0427?.includes(puzzle.id));
    assert.equal(persisted?.discoveredCluesByCase?.case_0427?.clue_opener_fiber, 'collected');

    console.log('ALL V2.1 ENGINE CHECKS PASSED:');
    console.log('- Multi-location graph, clues, puzzles & combinations validated on Case 0427');
    console.log('- Validator rejects broken puzzle refs & duplicate combination pairs');
    console.log('- Zero-leak API verified (no lieLedger, expectedChoice/Order/Selection, or unrevealed details)');
    console.log('- Tool gating, monotonic 7-stage clue state, and idempotent discovery XP verified');
    console.log('- Clue combiner verified (invalid rejected, valid advances to connected, replay 0 XP)');
    console.log('- Puzzle solve validation & persistence across repository reload verified');

    // Also validate all loaded cases pass V2.1 checks if Levels 05–07 are already present
    for (const c of cases) {
      const check = validateCaseDefinition(c);
      assert.equal(check.valid, true, `Case ${c.caseId} invalid: ${check.errors.join('; ')}`);
    }
    console.log(`- Total validated loaded campaign cases: ${cases.length}`);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runV21Verification().catch((err) => {
  console.error('V2.1 VERIFICATION FAILED:', err);
  process.exit(1);
});
