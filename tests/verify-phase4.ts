import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { config } from '../server/config.js';
import { getEvidenceLabelMap, loadCampaignCases, loadCase0427 } from '../server/game/caseLoader.js';
import {
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../server/game/profileStore.js';
import {
  resetSessionRepositoryForTest,
  setSessionRepository,
} from '../server/game/sessionStore.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import { createGameRouter } from '../server/routes/gameRoutes.js';
import { buildEvidenceIntelligence } from '../server/services/evidenceIntelligence.js';
import type { GameSession, InvestigationStateSnapshot } from '../server/types.js';

function makeSession(caseDef: ReturnType<typeof loadCase0427>): GameSession {
  const evLabels = getEvidenceLabelMap(caseDef);
  return {
    sessionId: 'phase4-test',
    caseId: caseDef.caseId ?? 'case_0427',
    caseNumber: caseDef.caseNumber,
    playerTokenHash: 'owner-a',
    createdAt: new Date().toISOString(),
    phase: 'investigating',
    aiModeUsed: 'fallback',
    statements: caseDef.statementTemplates.map((t) => ({
      id: t.id,
      order: t.order,
      slotKey: t.slotKey,
      text: t.defaultText,
      isLie: t.isLie,
      truthFact: t.truthFact,
      explanation: t.explanation,
      supportingEvidenceIds: t.supportingEvidenceIds,
      relevantWitnessIds: t.relevantWitnessIds,
    })),
    lieLedger: caseDef.statementTemplates
      .filter((t) => t.isLie)
      .map((t, idx) => ({
        lieOrder: (t.lieOrder ?? (idx + 1)) as 1 | 2 | 3,
        statementId: t.id,
        falseStatement: t.defaultText,
        correctFact: t.truthFact,
        explanation: t.explanation,
        supportingEvidenceIds: t.supportingEvidenceIds,
        supportingEvidenceLabels: t.supportingEvidenceIds.map((id) => evLabels[id] ?? id),
        relevantWitnessIds: t.relevantWitnessIds,
        relevantWitnessSummary: t.relevantWitnessSummary,
        anchorKeywords: t.contradictionKeywords,
      })),
    interrogationHistory: {},
    inspectedEvidenceIds: [],
    hintsUsed: 0,
    revealedHints: [],
    scannerUsed: false,
    retryUsedCount: 0,
    pressuredWitnessIds: [],
    telemetry: [],
  };
}

function makeSnapshot(
  caseDef: ReturnType<typeof loadCase0427>,
  revealedIds: string[] = [],
  locatedOnlyIds: string[] = [],
): InvestigationStateSnapshot {
  const revealed = new Set(revealedIds);
  const located = new Set(locatedOnlyIds);
  return {
    caseId: caseDef.caseId ?? 'case_0427',
    unlockedTools: ['magnifying_glass', 'evidence_camera'],
    availableTools: ['magnifying_glass', 'evidence_camera'],
    visitedLocationIds: [],
    unlockedLocationIds: [],
    clues: (caseDef.clues ?? []).map((c) => {
      const state = revealed.has(c.id)
        ? 'inspected'
        : located.has(c.id)
          ? 'located'
          : 'undiscovered';
      return {
        id: c.id,
        title: c.title,
        category: c.category,
        linkedEvidenceId: c.linkedEvidenceId,
        linkedStatementIds: c.linkedStatementIds,
        state,
        summary: c.summary,
        ...(state === 'inspected' ? { revealDetail: c.revealDetail } : {}),
      };
    }),
    puzzles: (caseDef.puzzles ?? []).map((p) => ({
      id: p.id,
      title: p.title,
      type: p.type,
      objective: p.objective,
      hint: p.hint,
      promptItems: [],
      solved: false,
      unlocked: true,
    })),
    solvedPuzzleIds: [],
    completedCombinations: [],
    unlockedWitnessQuestions: [],
  };
}

async function runPhase4Tests() {
  const realProfiles = path.resolve(process.cwd(), 'server', 'data', 'runtime', 'profiles.json');
  const realHashBefore = fs.existsSync(realProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realProfiles)).digest('hex')
    : null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-phase4-'));
  const prevKey = config.geminiApiKey;
  config.geminiApiKey = '';

  try {
    // 1. All 7 campaign cases produce valid, zero-leak intelligence snapshots
    const allCases = loadCampaignCases();
    assert.equal(allCases.length, 7);
    for (const c of allCases) {
      const session = makeSession(c);
      const snap = makeSnapshot(c);
      const intel = buildEvidenceIntelligence({ session, caseDef: c, snapshot: snap });
      assert.equal(intel.statementLinks.length, 6, `${c.caseId}: must return 6 statement links`);
      assert.equal(intel.exhibitsTotal, c.evidence.length);
      assert.equal(intel.readyCombinations.length, 0, `${c.caseId}: no ready combos before clues uncovered`);
      assert.equal(intel.cluesRevealed, 0);

      const serialized = JSON.stringify(intel);
      assert.ok(!serialized.includes('lieLedger'), `${c.caseId}: must never expose lieLedger`);
      assert.ok(!serialized.includes('isCulprit'), `${c.caseId}: must never expose isCulprit`);
      for (const lie of session.lieLedger) {
        assert.ok(!serialized.includes(lie.correctFact), `${c.caseId}: must never leak correctFact`);
      }
    }

    // 2. Undiscovered/located-only clues MUST NOT unlock combinations
    const case0427 = loadCase0427();
    const combo = case0427.combinations?.[0];
    assert.ok(combo, 'Case 0427 must have a clue combination recipe');

    const partialIntel = buildEvidenceIntelligence({
      session: makeSession(case0427),
      caseDef: case0427,
      snapshot: makeSnapshot(case0427, [combo.clueIds[0]], [combo.clueIds[1]]),
    });
    assert.equal(partialIntel.cluesRevealed, 1);
    assert.equal(partialIntel.readyCombinations.length, 0, 'Located-only clue must not make combo ready');

    // Once BOTH clues are revealed (>= inspected), combination becomes ready
    const readyIntel = buildEvidenceIntelligence({
      session: makeSession(case0427),
      caseDef: case0427,
      snapshot: makeSnapshot(case0427, [combo.clueIds[0], combo.clueIds[1]]),
    });
    assert.equal(readyIntel.cluesRevealed, 2);
    assert.equal(readyIntel.readyCombinations.length, 1);
    assert.equal(readyIntel.readyCombinations[0].id, combo.id);

    // 3. HTTP ownership & live integration for GET /api/investigation/intelligence
    const repos = createRepositories({
      provider: 'sqlite',
      sqlitePath: path.join(tmpDir, 'phase4.sqlite'),
    });
    setProfileRepository(repos.profileRepo);
    setSessionRepository(repos.sessionRepo);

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
      const tokA = crypto.randomBytes(32).toString('hex');
      const tokB = crypto.randomBytes(32).toString('hex');
      const hdrA = { 'Content-Type': 'application/json', Cookie: `${config.profileCookieName}=${tokA}` };
      const hdrB = { 'Content-Type': 'application/json', Cookie: `${config.profileCookieName}=${tokB}` };

      const startRes = await fetch(`${baseUrl}/start`, {
        method: 'POST',
        headers: hdrA,
        body: JSON.stringify({ caseId: 'case_0427' }),
      });
      assert.equal(startRes.status, 201);
      const { sessionId } = (await startRes.json()) as { sessionId: string };

      const unauth = await fetch(`${baseUrl}/investigation/intelligence`, {
        headers: { Authorization: `Bearer ${sessionId}` },
      });
      assert.equal(unauth.status, 401);

      const wrongPlayer = await fetch(`${baseUrl}/investigation/intelligence`, {
        headers: { ...hdrB, Authorization: `Bearer ${sessionId}` },
      });
      assert.equal(wrongPlayer.status, 403);

      const intelBefore = await fetch(`${baseUrl}/investigation/intelligence`, {
        headers: { ...hdrA, Authorization: `Bearer ${sessionId}` },
      });
      assert.equal(intelBefore.status, 200);
      const beforeBody = (await intelBefore.json()) as { intelligence: { exhibitsInspected: number; coveragePercent: number } };
      assert.equal(beforeBody.intelligence.exhibitsInspected, 0);

      // Inspect exhibit A and confirm coverage increases deterministically
      await fetch(`${baseUrl}/evidence?inspect=ev_clock`, {
        headers: { ...hdrA, Authorization: `Bearer ${sessionId}` },
      });
      const intelAfter = await fetch(`${baseUrl}/investigation/intelligence`, {
        headers: { ...hdrA, Authorization: `Bearer ${sessionId}` },
      });
      assert.equal(intelAfter.status, 200);
      const afterBody = (await intelAfter.json()) as { intelligence: { exhibitsInspected: number; coveragePercent: number } };
      assert.equal(afterBody.intelligence.exhibitsInspected, 1);
      assert.ok(afterBody.intelligence.coveragePercent >= beforeBody.intelligence.coveragePercent);
    } finally {
      server.close();
      repos.close();
    }

    console.log('PHASE 4 EVIDENCE INTELLIGENCE VERIFICATION PASSED');
  } finally {
    config.geminiApiKey = prevKey;
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });

    const realHashAfter = fs.existsSync(realProfiles)
      ? crypto.createHash('sha256').update(fs.readFileSync(realProfiles)).digest('hex')
      : null;
    assert.equal(realHashAfter, realHashBefore);
  }
}

runPhase4Tests().catch((err) => {
  console.error('PHASE 4 VERIFICATION FAILED:', err);
  process.exit(1);
});
