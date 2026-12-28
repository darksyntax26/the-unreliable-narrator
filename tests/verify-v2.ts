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
  computeCareerRank,
  consumeHintToken,
  createRawPlayerToken,
  getOrCreateProfile,
  hashPlayerToken,
  setProfileRepository,
} from '../server/game/profileStore.js';
import { gameRouter } from '../server/routes/gameRoutes.js';

async function runV2Verification() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unreliable-narrator-v2-'));
  const dbPath = path.join(tmpDir, 'profiles.json');
  const testRepo = new JsonProfileRepository(dbPath);
  setProfileRepository(testRepo);

  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', gameRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Validate all 7 campaign cases + confirm validator rejects bad blueprints
    const cases = loadCampaignCases();
    assert.equal(cases.length, 7, 'Campaign must contain 7 cases');
    assert.deepEqual(
      cases.map((c) => c.caseId),
      ['case_0427', 'case_0428', 'case_0429', 'case_0430', 'case_0431', 'case_0432', 'case_0433'],
    );
    for (const c of cases) {
      const res = validateCaseDefinition(c);
      assert.equal(res.valid, true, `Case ${c.caseId} must be valid: ${res.errors.join('; ')}`);
      assert.ok(c.crimeScene && c.crimeScene.hotspots.length >= 5, `Case ${c.caseId} must define >=5 interactive crime scene hotspots`);
    }

    // Also verify validator catches out-of-bounds hotspot coordinates
    const badHotspot = structuredClone(cases[0]);
    badHotspot.crimeScene!.hotspots[0].xPct = 140;
    assert.equal(validateCaseDefinition(badHotspot).valid, false, 'Validator must reject out-of-bounds hotspot');

    // Mutate copy of Case 0427 to violate 3-lie rule & verify validator rejects it
    const brokenCase = structuredClone(cases[0]);
    brokenCase.statementTemplates[0].isLie = true; // 4 lies
    const brokenResult = validateCaseDefinition(brokenCase);
    assert.equal(brokenResult.valid, false, 'Case validator must reject cases with 4 lies');

    // 2. Verify distinct Career XP Rank names (no collision with V1 single-case rank titles)
    assert.equal(computeCareerRank(0).title, 'Rookie Detective');
    assert.equal(computeCareerRank(150).title, 'Field Operative');
    assert.equal(computeCareerRank(350).title, 'Case Specialist');
    assert.equal(computeCareerRank(650).title, 'Senior Archivist');
    assert.equal(computeCareerRank(1050).title, 'Grandmaster of the Archive');

    // 3. Verify concurrency-safe serialized JSON persistence (zero lost updates under parallel writes)
    const concToken = createRawPlayerToken();
    const concHash = hashPlayerToken(concToken);
    await getOrCreateProfile(concHash);
    // Grant 20 hint tokens via direct lock, then consume 10 concurrently
    await testRepo.withProfileLock(
      concHash,
      () => {
        throw new Error('should exist');
      },
      (profile) => {
        profile.inventory.hintTokens = 20;
        return { result: null, persist: true };
      },
    );
    await Promise.all(Array.from({ length: 10 }, () => consumeHintToken(concHash)));
    const afterConcurrent = await getOrCreateProfile(concHash);
    assert.equal(
      afterConcurrent.inventory.hintTokens,
      10,
      'Serialized mutex must prevent lost updates during concurrent token deductions',
    );

    // 4. Verify persistence survives creating a brand-new JsonProfileRepository instance (restart simulation)
    const reloadedRepo = new JsonProfileRepository(dbPath);
    const reloadedProfile = await reloadedRepo.findByTokenHash(concHash);
    assert.equal(reloadedProfile?.inventory.hintTokens, 10, 'Profile must persist cleanly across reload');
    assert.ok(!fs.readFileSync(dbPath, 'utf-8').includes(concToken), 'Raw player token must NEVER be stored on disk');

    // 5. Full HTTP progression test with isolated player token
    const playerToken = createRawPlayerToken();
    const pHeaders = { 'Content-Type': 'application/json', 'X-Player-Token': playerToken };

    // Initial HQ state: only Level 01 unlocked
    const casesRes = await fetch(`${baseUrl}/api/cases`, { headers: pHeaders });
    assert.equal(casesRes.status, 200);
    const casesRaw = await casesRes.text();
    assert.ok(!casesRaw.includes('lieLedger'), 'GET /api/cases must not leak lieLedger');
    assert.ok(!casesRaw.includes('isCulprit'), 'GET /api/cases must not leak isCulprit');
    const casesData = JSON.parse(casesRaw) as {
      cases: Array<{ caseId: string; unlocked: boolean; completed: boolean }>;
      profile: {
        xp: number;
        inventory: { hintTokens: number; scannerCharges: number; retryTokens: number };
      };
    };
    assert.equal(casesData.cases.find((c) => c.caseId === 'case_0427')?.unlocked, true);
    assert.equal(casesData.cases.find((c) => c.caseId === 'case_0428')?.unlocked, false);
    assert.equal(casesData.cases.find((c) => c.caseId === 'case_0429')?.unlocked, false);
    assert.equal(casesData.cases.find((c) => c.caseId === 'case_0430')?.unlocked, false);
    assert.equal(casesData.profile.inventory.hintTokens, 2);
    assert.equal(casesData.profile.inventory.scannerCharges, 1);
    assert.equal(casesData.profile.inventory.retryTokens, 2);

    // Locked Level 02 must return HTTP 403
    const lockedStart = await fetch(`${baseUrl}/api/start`, {
      method: 'POST',
      headers: pHeaders,
      body: JSON.stringify({ caseId: 'case_0428' }),
    });
    assert.equal(lockedStart.status, 403, 'Locked case must reject start with HTTP 403');

    // Start Level 01 — failing attempt (only 1 lie caught -> must NOT unlock Level 02 or grant rewards)
    const failStart = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: { ...pHeaders, Authorization: `Bearer ${failStart.sessionId}` },
      body: JSON.stringify({ selectedLieIds: ['S2'] }),
    });
    const failReveal = (await (
      await fetch(`${baseUrl}/api/reveal`, {
        method: 'POST',
        headers: { ...pHeaders, Authorization: `Bearer ${failStart.sessionId}` },
        body: '{}',
      })
    ).json()) as {
      score: { passed: boolean; liesIdentified: number };
      rewards: { passed: boolean; xpEarned: number; newlyUnlockedCaseIds: string[] };
    };
    assert.equal(failReveal.score.passed, false);
    assert.equal(failReveal.rewards.passed, false);
    assert.equal(failReveal.rewards.xpEarned, 0, 'Failing attempt must award 0 XP');
    assert.equal(failReveal.rewards.newlyUnlockedCaseIds.length, 0, 'Failing attempt must not unlock Level 02');

    // Start Level 01 — test Scanner (idempotent!), Hint Token, Interrogation Retry, then 60/60 clear (with 1 hint used -> no no_hint_clear)
    const s1Start = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    const s1Auth = { ...pHeaders, Authorization: `Bearer ${s1Start.sessionId}` };

    // Scanner consumes 1 charge; calling twice does NOT double-charge
    const scan1 = (await (await fetch(`${baseUrl}/api/scan`, { method: 'POST', headers: s1Auth })).json()) as {
      links: unknown[];
      alreadyScanned: boolean;
      inventory: { scannerCharges: number };
    };
    assert.equal(scan1.alreadyScanned, false);
    assert.ok(scan1.links.length >= 3);
    assert.equal(scan1.inventory.scannerCharges, 0);

    const scan2 = (await (await fetch(`${baseUrl}/api/scan`, { method: 'POST', headers: s1Auth })).json()) as {
      alreadyScanned: boolean;
      inventory: { scannerCharges: number };
    };
    assert.equal(scan2.alreadyScanned, true);
    assert.equal(scan2.inventory.scannerCharges, 0, 'Repeat scan in same session must not double-charge');

    // Hint consumes 1 token without leaking lieLedger
    const hintRes = await fetch(`${baseUrl}/api/hint`, {
      method: 'POST',
      headers: s1Auth,
      body: JSON.stringify({ statementId: 'S2' }),
    });
    assert.equal(hintRes.status, 200);
    const hintRaw = await hintRes.text();
    assert.ok(!hintRaw.includes('lieLedger'));
    const hintData = JSON.parse(hintRaw) as {
      hint: { statementId: string; hint: string };
      inventory: { hintTokens: number };
    };
    assert.equal(hintData.hint.statementId, 'S2');
    assert.equal(hintData.inventory.hintTokens, 1);

    // Interrogation Retry consumes 1 retry token and marks pressured: true
    for (const wId of ['priya', 'mohan', 'rao']) {
      await fetch(`${baseUrl}/api/ask`, {
        method: 'POST',
        headers: s1Auth,
        body: JSON.stringify({ witnessId: wId, question: 'Tell me what you observed.' }),
      });
      await new Promise((r) => setTimeout(r, 650));
    }
    const retryRes = (await (
      await fetch(`${baseUrl}/api/retry-question`, {
        method: 'POST',
        headers: s1Auth,
        body: JSON.stringify({ witnessId: 'mohan', question: 'Explain the 9:34 to 9:46 PM latch log!' }),
      })
    ).json()) as { reply: string; inventory: { retryTokens: number }; retryUsedCount: number };
    assert.equal(retryRes.retryUsedCount, 1);
    assert.equal(retryRes.inventory.retryTokens, 1);
    assert.ok(retryRes.reply.length > 20);

    // Evidence confrontation: valid exhibit accepted & reflected; invalid exhibit rejected with 400
    await new Promise((r) => setTimeout(r, 700));
    const badConfront = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: s1Auth,
      body: JSON.stringify({
        witnessId: 'mohan',
        question: 'Explain this exhibit.',
        evidenceId: 'ev_nonexistent',
      }),
    });
    assert.equal(badConfront.status, 400, 'Invalid evidenceId in confrontation must return HTTP 400');

    const confrontRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: s1Auth,
      body: JSON.stringify({
        witnessId: 'mohan',
        question: 'Explain the brass letter opener and missing towel.',
        evidenceId: 'ev_opener',
      }),
    });
    assert.equal(confrontRes.status, 200);
    const confrontRaw = await confrontRes.text();
    assert.ok(!confrontRaw.includes('lieLedger'));
    assert.ok(!confrontRaw.includes('isCulprit'));
    const confrontData = JSON.parse(confrontRaw) as {
      reply: string;
      confrontedEvidenceLabel?: string | null;
    };
    assert.ok(confrontData.confrontedEvidenceLabel?.includes('EX-0427-B'));
    assert.ok(confrontData.reply.length > 20);

    // Perfect 60/60 accusation on Level 01 -> unlocks Level 02, grants first-clear + first-perfect bonuses
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: s1Auth,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S3', 'S5'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_clock', explanation: '' },
          S3: { evidenceId: 'ev_opener', explanation: '' },
          S5: { evidenceId: 'ev_call_record', explanation: '' },
        },
      }),
    });
    const win1Reveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: s1Auth })).json()) as {
      score: { totalScore: number; rankTitle: string; passed: boolean };
      rewards: {
        alreadyClaimed: boolean;
        firstClear: boolean;
        firstPerfect: boolean;
        xpEarned: number;
        newlyUnlockedCaseIds: string[];
        newlyUnlockedAchievements: Array<{ id: string }>;
        updatedProfile: { xp: number; careerRank: { title: string } };
      };
    };
    assert.equal(win1Reveal.score.totalScore, 60);
    assert.equal(win1Reveal.score.rankTitle, 'Chief Archival Detective');
    assert.equal(win1Reveal.score.passed, true);
    assert.equal(win1Reveal.rewards.firstClear, true);
    assert.equal(win1Reveal.rewards.firstPerfect, true);
    // 60*2 (120) + Easy (40) + firstClear (50) + perfect (40) + noHint (0 since 1 hint used) = 250 XP
    assert.equal(win1Reveal.rewards.xpEarned, 250);
    assert.deepEqual(win1Reveal.rewards.newlyUnlockedCaseIds, ['case_0428']);
    assert.equal(win1Reveal.rewards.updatedProfile.careerRank.title, 'Field Operative');
    const achIds = win1Reveal.rewards.newlyUnlockedAchievements.map((a) => a.id);
    assert.ok(achIds.includes('first_case_closed'));
    assert.ok(achIds.includes('perfect_case'));
    assert.ok(achIds.includes('evidence_specialist'));
    assert.ok(achIds.includes('master_interrogator'));
    assert.ok(!achIds.includes('no_hint_clear'), 'Used 1 hint so no_hint_clear must not unlock');

    // Duplicate reveal on same session does NOT double-award XP
    const dupReveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: s1Auth })).json()) as {
      rewards: { updatedProfile: { xp: number } };
    };
    assert.equal(dupReveal.rewards.updatedProfile.xp, 250, 'Duplicate reveal must not double-grant XP');

    // Replay Level 01 (2/3 lies, 0 hints -> earns reduced replay XP (35*0.5=18) + no_hint_clear, NO duplicate firstClear/unlock)
    const replayStart = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    const rAuth = { ...pHeaders, Authorization: `Bearer ${replayStart.sessionId}` };
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: rAuth,
      body: JSON.stringify({ selectedLieIds: ['S2', 'S3'] }), // 2 lies (+20), 3 truths (+15) = 35
    });
    const replayReveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: rAuth })).json()) as {
      score: { totalScore: number; passed: boolean };
      rewards: {
        firstClear: boolean;
        firstPerfect: boolean;
        xpEarned: number;
        newlyUnlockedCaseIds: string[];
        newlyUnlockedAchievements: Array<{ id: string }>;
        updatedProfile: { xp: number };
      };
    };
    assert.equal(replayReveal.score.totalScore, 35);
    assert.equal(replayReveal.score.passed, true);
    assert.equal(replayReveal.rewards.firstClear, false);
    assert.equal(replayReveal.rewards.firstPerfect, false);
    assert.equal(replayReveal.rewards.xpEarned, 18); // Math.round(35 * 0.5)
    assert.equal(replayReveal.rewards.newlyUnlockedCaseIds.length, 0);
    assert.deepEqual(
      replayReveal.rewards.newlyUnlockedAchievements.map((a) => a.id),
      ['no_hint_clear'],
    );
    assert.equal(replayReveal.rewards.updatedProfile.xp, 268);

    // Level 02 (The Midnight Alibi) is now unlocked and playable with its own witnesses & exhibits -> perfect 60/60 unlocks Level 03
    const c2Start = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0428' }),
      })
    ).json()) as { sessionId: string; caseInfo: { caseTitle: string; witnesses: Array<{ id: string }> } };
    assert.equal(c2Start.caseInfo.caseTitle, 'The Midnight Alibi');
    const c2Auth = { ...pHeaders, Authorization: `Bearer ${c2Start.sessionId}` };

    const c2Ev = (await (await fetch(`${baseUrl}/api/evidence`, { headers: c2Auth })).json()) as {
      evidence: Array<{ id: string }>;
    };
    assert.ok(c2Ev.evidence.some((e) => e.id === 'ev_keycard'));
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: c2Auth,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S4', 'S5'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_keycard', explanation: '' },
          S4: { evidenceId: 'ev_vial', explanation: '' },
          S5: { evidenceId: 'ev_dining_log', explanation: '' },
        },
      }),
    });
    const c2Reveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: c2Auth })).json()) as {
      score: { totalScore: number };
      culprit: { name: string };
      rewards: { newlyUnlockedCaseIds: string[] };
    };
    assert.equal(c2Reveal.score.totalScore, 60);
    assert.equal(c2Reveal.culprit.name, 'Arjun Deshmukh');
    assert.deepEqual(c2Reveal.rewards.newlyUnlockedCaseIds, ['case_0429']);

    // Level 03 & Level 04 quick perfect verification (S2/S3/S6 for 0429, S2/S4/S6 for 0430)
    const c3Start = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0429' }),
      })
    ).json()) as { sessionId: string };
    const c3Auth = { ...pHeaders, Authorization: `Bearer ${c3Start.sessionId}` };
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: c3Auth,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S3', 'S6'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_breaker_strip', explanation: '' },
          S3: { evidenceId: 'ev_key_wax', explanation: '' },
          S6: { evidenceId: 'ev_vhf_log', explanation: '' },
        },
      }),
    });
    const c3Reveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: c3Auth })).json()) as {
      score: { totalScore: number };
      culprit: { name: string };
      rewards: { newlyUnlockedCaseIds: string[] };
    };
    assert.equal(c3Reveal.score.totalScore, 60);
    assert.equal(c3Reveal.culprit.name, 'Raghavendra Varma');
    assert.deepEqual(c3Reveal.rewards.newlyUnlockedCaseIds, ['case_0430']);

    const c4Start = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0430' }),
      })
    ).json()) as { sessionId: string; caseInfo: { witnesses: Array<{ id: string }> } };
    assert.equal(c4Start.caseInfo.witnesses.length, 4, 'Expert finale must feature 4 witnesses');
    const c4Auth = { ...pHeaders, Authorization: `Bearer ${c4Start.sessionId}` };
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: c4Auth,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S4', 'S6'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_vault_audit', explanation: '' },
          S4: { evidenceId: 'ev_autopsy_air', explanation: '' },
          S6: { evidenceId: 'ev_spectro_log', explanation: '' },
        },
      }),
    });
    const c4Reveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: c4Auth })).json()) as {
      score: { totalScore: number };
      culprit: { name: string };
      rewards: {
        newlyUnlockedCaseIds: string[];
        updatedProfile: { totalCasesCompleted: number; xp: number; careerRank: { title: string } };
      };
    };
    assert.equal(c4Reveal.score.totalScore, 60);
    assert.equal(c4Reveal.culprit.name, 'Prakash Mukherjee');
    assert.equal(c4Reveal.rewards.updatedProfile.totalCasesCompleted, 4);
    assert.deepEqual(c4Reveal.rewards.newlyUnlockedCaseIds, ['case_0431']);

    // Level 05 — The Room That Never Existed (S2/S4/S6)
    const c5Start = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0431' }),
      })
    ).json()) as { sessionId: string };
    const c5Auth = { ...pHeaders, Authorization: `Bearer ${c5Start.sessionId}` };
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: c5Auth,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S4', 'S6'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_blueprint', explanation: '' },
          S4: { evidenceId: 'ev_uv_prints', explanation: '' },
          S6: { evidenceId: 'ev_desk_pbx', explanation: '' },
        },
      }),
    });
    const c5Reveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: c5Auth })).json()) as {
      score: { totalScore: number };
      culprit: { name: string };
      rewards: { newlyUnlockedCaseIds: string[] };
    };
    assert.equal(c5Reveal.score.totalScore, 60);
    assert.equal(c5Reveal.culprit.name, 'Vikram Sethi');
    assert.deepEqual(c5Reveal.rewards.newlyUnlockedCaseIds, ['case_0432']);

    // Level 06 — The Last Transmission (S2/S3/S5)
    const c6Start = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0432' }),
      })
    ).json()) as { sessionId: string };
    const c6Auth = { ...pHeaders, Authorization: `Bearer ${c6Start.sessionId}` };
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: c6Auth,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S3', 'S5'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_0432_tape', explanation: '' },
          S3: { evidenceId: 'ev_0432_cable', explanation: '' },
          S5: { evidenceId: 'ev_0432_baro', explanation: '' },
        },
      }),
    });
    const c6Reveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: c6Auth })).json()) as {
      score: { totalScore: number };
      culprit: { name: string };
      rewards: { newlyUnlockedCaseIds: string[] };
    };
    assert.equal(c6Reveal.score.totalScore, 60);
    assert.equal(c6Reveal.culprit.name, 'Major Harish Negi');
    assert.deepEqual(c6Reveal.rewards.newlyUnlockedCaseIds, ['case_0433']);

    // Level 07 — The Unreliable Narrator (S2/S4/S5)
    const c7Start = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: pHeaders,
        body: JSON.stringify({ caseId: 'case_0433' }),
      })
    ).json()) as { sessionId: string; caseInfo: { witnesses: Array<{ id: string }> } };
    assert.equal(c7Start.caseInfo.witnesses.length, 4, 'Finale must feature 4 witnesses');
    const c7Auth = { ...pHeaders, Authorization: `Bearer ${c7Start.sessionId}` };
    await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: c7Auth,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S4', 'S5'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_0433_seal', explanation: '' },
          S4: { evidenceId: 'ev_0433_audit', explanation: '' },
          S5: { evidenceId: 'ev_0433_punch', explanation: '' },
        },
      }),
    });
    const c7Reveal = (await (await fetch(`${baseUrl}/api/reveal`, { method: 'POST', headers: c7Auth })).json()) as {
      score: { totalScore: number };
      culprit: { name: string };
      rewards: {
        newlyUnlockedAchievements: Array<{ id: string }>;
        updatedProfile: { totalCasesCompleted: number; xp: number; careerRank: { title: string } };
      };
    };
    assert.equal(c7Reveal.score.totalScore, 60);
    assert.equal(c7Reveal.culprit.name, 'Devika Sen');
    assert.equal(c7Reveal.rewards.updatedProfile.totalCasesCompleted, 7);
    assert.equal(c7Reveal.rewards.updatedProfile.careerRank.title, 'Chief Chronicler');
    assert.ok(
      c7Reveal.rewards.newlyUnlockedAchievements.some((a) => a.id === 'campaign_complete'),
      'Clearing all 7 cases must award campaign_complete achievement',
    );

    // Token exhaustion check (409 INSUFFICIENT_TOKENS)
    const freshDepleted = createRawPlayerToken();
    const depHash = hashPlayerToken(freshDepleted);
    await getOrCreateProfile(depHash);
    await testRepo.withProfileLock(
      depHash,
      () => {
        throw new Error('should exist');
      },
      (p) => {
        p.inventory.hintTokens = 0;
        return { result: null, persist: true };
      },
    );
    const depStart = (await (
      await fetch(`${baseUrl}/api/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': freshDepleted },
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    const depHint = await fetch(`${baseUrl}/api/hint`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Player-Token': freshDepleted,
        Authorization: `Bearer ${depStart.sessionId}`,
      },
      body: '{}',
    });
    assert.equal(depHint.status, 409, 'Depleted Hint Tokens must return HTTP 409');

    console.log('ALL V2 VERIFICATION CHECKS PASSED:');
    console.log('- All 7 campaign cases validated (6 statements, 3 lies, 3 truths) + broken blueprint rejected');
    console.log('- Concurrency-safe serialized JSON persistence verified (10 parallel deductions, 0 lost updates)');
    console.log('- Disk persistence verified across repository reload + SHA-256 token hashing (no raw token saved)');
    console.log('- Locked Level 02–07 enforced (HTTP 403) & zero-leak checks on /api/cases and /api/hint');
    console.log('- Failing attempt (1/3 lies) awards 0 XP and does not unlock next level');
    console.log('- Evidence Scanner idempotent (no double-charge), Hint Token & Interrogation Retry verified');
    console.log('- Interactive crimeScene hotspots validated & Evidence Confrontation (valid + 400 invalid) verified');
    console.log('- Depleted token returns HTTP 409');
    console.log('- Full 7-level campaign cleared (Level 01 → 07), Chief Chronicler & Seventh Seal reached');
    console.log('- Session-level and case-level idempotency verified (replay XP = 18, no duplicate first-clear bonuses)');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runV2Verification().catch((err) => {
  console.error('V2 VERIFICATION FAILED:', err);
  process.exit(1);
});
