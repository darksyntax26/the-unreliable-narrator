import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { loadCase0427 } from '../server/game/caseLoader.js';
import { gameRouter } from '../server/routes/gameRoutes.js';

async function runVerification() {
  // 1. Validate case invariants directly
  const caseDef = loadCase0427();
  assert.equal(caseDef.caseNumber, '0427', 'Case number must be 0427');
  assert.equal(caseDef.statementTemplates.length, 6, 'Must have exactly 6 statements');

  const lies = caseDef.statementTemplates.filter((s) => s.isLie);
  const truths = caseDef.statementTemplates.filter((s) => !s.isLie);
  assert.equal(lies.length, 3, 'Must have exactly 3 lies');
  assert.equal(truths.length, 3, 'Must have exactly 3 truths');

  const firstLie = lies.find((l) => l.lieOrder === 1);
  assert.ok(firstLie, 'First lie must exist');
  assert.ok(firstLie.defaultText.includes('9:42'), 'First lie must claim 9:42 PM clock time');
  assert.equal(caseDef.evidence.length, 5, 'Must include all 5 evidence exhibits');
  assert.equal(caseDef.witnesses.length, 3, 'Must include all 3 witnesses');

  // Priya alibi consistency (9:28 PM to 10:04 PM) across authoritative records
  const priyaTruth = caseDef.establishedTruth.find((t) => t.includes('Priya'));
  assert.ok(priyaTruth?.includes('9:28 PM') && priyaTruth?.includes('10:04 PM'), 'establishedTruth must state 9:28 PM–10:04 PM');
  const s5Tpl = caseDef.statementTemplates.find((s) => s.id === 'S5');
  assert.ok(s5Tpl?.truthFact.includes('9:28 PM') && s5Tpl?.truthFact.includes('10:04 PM'), 'S5 truthFact must state 9:28 PM–10:04 PM');
  const evCall = caseDef.evidence.find((e) => e.id === 'ev_call_record');
  assert.ok(evCall?.summary.includes('9:28 PM') && evCall?.summary.includes('10:04 PM'), 'Exhibit C summary must state 9:28 PM–10:04 PM');
  assert.ok(evCall?.keyInsight.includes('9:28 PM') && evCall?.keyInsight.includes('10:04 PM'), 'Exhibit C keyInsight must state 9:28 PM–10:04 PM');
  const alibiDetail = evCall?.details.find((d) => d.label === 'Alibi Status');
  assert.ok(alibiDetail?.value.includes('9:28 PM') && alibiDetail?.value.includes('10:04 PM'), 'Exhibit C Alibi Status must state 9:28 PM–10:04 PM');

  // 2. Spin up ephemeral Express app on port 0 to test full API lifecycle
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', gameRouter);
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      res.status(400).json({ error: 'INVALID_JSON', message: 'Malformed JSON request body.' });
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unexpected server error.' });
  });
  const server = createServer(app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'Failed to bind ephemeral port');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Health & no-store caching header
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('cache-control'), 'no-store');
    const health = (await healthRes.json()) as { ok: boolean; aiConfigured: boolean };
    assert.equal(health.ok, true);

    // Malformed JSON returns 400
    const badJsonRes = await fetch(`${baseUrl}/api/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400, 'Malformed JSON must return HTTP 400');

    // Start session
    const startRes = await fetch(`${baseUrl}/api/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(startRes.status, 201);
    const startRaw = await startRes.text();
    assert.ok(!startRaw.includes('lieLedger'), 'POST /api/start must not leak lieLedger');
    assert.ok(!startRaw.includes('lie_ledger'), 'POST /api/start must not leak lie_ledger');
    assert.ok(!startRaw.includes('"isLie"'), 'POST /api/start must not leak isLie');
    assert.ok(!startRaw.includes('truthFact'), 'POST /api/start must not leak truthFact');

    const started = JSON.parse(startRaw) as {
      sessionId: string;
      statements: Array<{ id: string; text: string }>;
    };
    assert.ok(started.sessionId.length >= 32, 'Session token must be strong');
    assert.equal(started.statements.length, 6, 'Start must return 6 statements');

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${started.sessionId}`,
    };

    // Evidence endpoint & inspection tracking
    const evRes = await fetch(`${baseUrl}/api/evidence?inspect=ev_clock`, {
      headers: { Authorization: `Bearer ${started.sessionId}` },
    });
    assert.equal(evRes.status, 200);
    const evRaw = await evRes.text();
    assert.ok(!evRaw.includes('lieLedger'), 'GET /api/evidence must not leak lieLedger');
    const evData = JSON.parse(evRaw) as {
      evidence: Array<{ id: string }>;
      inspectedEvidenceIds: string[];
    };
    assert.equal(evData.evidence.length, 5);
    assert.ok(evData.inspectedEvidenceIds.includes('ev_clock'));

    // Witness interrogation (all 3 witnesses)
    for (const [witnessId, question] of [
      ['priya', 'Where were you between 9:30 PM and 10:00 PM?'],
      ['mohan', 'Did you leave the kitchen between 9:34 PM and 9:46 PM?'],
      ['rao', 'What time did the haveli clock stop?'],
    ] as const) {
      const askRes = await fetch(`${baseUrl}/api/ask`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ witnessId, question }),
      });
      assert.equal(askRes.status, 200, `Witness ${witnessId} should respond 200`);
      const askRaw = await askRes.text();
      assert.ok(!askRaw.includes('lieLedger'), 'POST /api/ask must not leak lieLedger');
      const askData = JSON.parse(askRaw) as { reply: string; history: unknown[] };
      assert.ok(askData.reply.length > 20, `Witness ${witnessId} reply must be non-empty`);
      assert.equal(askData.history.length, 2);
      await new Promise((r) => setTimeout(r, 650)); // respect cooldown
    }

    // Consistency checks on witness answers
    const priyaCheck = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ witnessId: 'priya', question: 'Confirm your phone call alibi.' }),
    });
    const priyaData = (await priyaCheck.json()) as { reply: string };
    assert.ok(
      priyaData.reply.includes('9:28') && priyaData.reply.includes('10:04'),
      'Priya must confirm her 9:28 PM–10:04 PM call alibi',
    );

    // Block early reveal BEFORE accusation
    const earlyReveal = await fetch(`${baseUrl}/api/reveal`, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    });
    assert.equal(earlyReveal.status, 403, 'Reveal must be blocked before accusation');

    // Reject invalid statement IDs, >3 accusations, and invalid evidence IDs
    const badAccuse = await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ selectedLieIds: ['S99'] }),
    });
    assert.equal(badAccuse.status, 400, 'Invalid statement ID must be rejected');

    const tooManyAccuse = await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ selectedLieIds: ['S1', 'S2', 'S3', 'S5'] }),
    });
    assert.equal(tooManyAccuse.status, 400, 'More than 3 accusations must be rejected');

    const badEvAccuse = await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S3', 'S5'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_forged', explanation: '' },
        },
      }),
    });
    assert.equal(badEvAccuse.status, 400, 'Invalid evidence ID must be rejected');

    // Submit perfect accusation with Exhibits A/B/C ONLY (no explanations needed) -> 60/60
    const accuseRes = await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        selectedLieIds: ['S2', 'S3', 'S5'],
        rationaleByStatement: {
          S2: { evidenceId: 'ev_clock', explanation: '' },
          S3: { evidenceId: 'ev_opener', explanation: '' },
          S5: { evidenceId: 'ev_call_record', explanation: '' },
        },
        generalNote: 'Mohan killed Devraj at 9:40 PM with the brass letter opener.',
      }),
    });
    assert.equal(accuseRes.status, 200);
    const accuseData = (await accuseRes.json()) as {
      score: {
        totalScore: number;
        maxPossibleScore: number;
        liesIdentified: number;
        truthsIdentified: number;
        evidenceBonusesEarned: number;
        pointsFromEvidence: number;
        rankTitle: string;
        statementEvaluations: Array<{
          statementId: string;
          submittedEvidenceLabel?: string | null;
          evidenceBonusPoints: number;
        }>;
      };
    };
    assert.equal(accuseData.score.liesIdentified, 3);
    assert.equal(accuseData.score.truthsIdentified, 3);
    assert.equal(accuseData.score.evidenceBonusesEarned, 3);
    assert.equal(accuseData.score.pointsFromEvidence, 15);
    assert.equal(accuseData.score.totalScore, 60);
    assert.equal(accuseData.score.maxPossibleScore, 60);
    assert.equal(accuseData.score.rankTitle, 'Chief Archival Detective');
    const s2Eval = accuseData.score.statementEvaluations.find((e) => e.statementId === 'S2');
    const s3Eval = accuseData.score.statementEvaluations.find((e) => e.statementId === 'S3');
    const s5Eval = accuseData.score.statementEvaluations.find((e) => e.statementId === 'S5');
    assert.ok(s2Eval?.submittedEvidenceLabel?.includes('EX-0427-A') && s2Eval.evidenceBonusPoints === 5);
    assert.ok(s3Eval?.submittedEvidenceLabel?.includes('EX-0427-B') && s3Eval.evidenceBonusPoints === 5);
    assert.ok(s5Eval?.submittedEvidenceLabel?.includes('EX-0427-C') && s5Eval.evidenceBonusPoints === 5);

    // Duplicate accusation must NOT double-score
    const dupAccuse = await fetch(`${baseUrl}/api/accuse`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ selectedLieIds: ['S2', 'S3', 'S5'] }),
    });
    assert.equal(dupAccuse.status, 200);
    const dupData = (await dupAccuse.json()) as {
      score: { totalScore: number; duplicatePrevented?: boolean };
    };
    assert.equal(dupData.score.totalScore, 60, 'Duplicate accusation must not change score');
    assert.equal(dupData.score.duplicatePrevented, true, 'Duplicate accusation must report duplicatePrevented');

    // Reveal AFTER accusation succeeds and includes exactly 3 ledger entries with first lie = 9:42
    const revealRes = await fetch(`${baseUrl}/api/reveal`, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    });
    assert.equal(revealRes.status, 200);
    const revealData = (await revealRes.json()) as {
      lieLedger: Array<{ lieOrder: number; falseStatement: string }>;
      trueStatements: Array<{ statementId: string }>;
      confession: string;
      culprit: { name: string };
    };
    assert.equal(revealData.lieLedger.length, 3, 'Revealed ledger must have exactly 3 lies');
    assert.ok(revealData.lieLedger[0].falseStatement.includes('9:42'), 'First lie must be 9:42 clock claim');
    assert.equal(revealData.trueStatements.length, 3, 'Reveal must show exactly 3 truths');
    assert.equal(revealData.culprit.name, 'Mohan Sharma');
    assert.ok(revealData.confession.length > 80, 'Confession must be present');

    // Helper for fresh sessions
    const freshSession = async () => {
      const r = await fetch(`${baseUrl}/api/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(r.status, 201);
      const j = (await r.json()) as { sessionId: string };
      return j.sessionId;
    };

    // Missing evidence + forged client score fields -> must score 45/60 (no forgery, 0 bonuses)
    const sForge = await freshSession();
    const forgeRes = (await (
      await fetch(`${baseUrl}/api/accuse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sForge}` },
        body: JSON.stringify({
          selectedLieIds: ['S2', 'S3', 'S5'],
          totalScore: 999,
          score: 60,
          pointsFromEvidence: 15,
          evidenceBonusesEarned: 3,
        }),
      })
    ).json()) as { score: { totalScore: number; evidenceBonusesEarned: number; rankTitle: string } };
    assert.equal(forgeRes.score.totalScore, 45, 'Forged client score fields must be ignored');
    assert.equal(forgeRes.score.evidenceBonusesEarned, 0, 'Missing exhibits must earn 0 bonuses');
    assert.equal(forgeRes.score.rankTitle, 'Senior Case Investigator');

    // Wrong exhibit citations even WITH valid keywords -> must earn 0 proof bonuses (45/60)
    const sWrongEv = await freshSession();
    const wrongEvRes = (await (
      await fetch(`${baseUrl}/api/accuse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sWrongEv}` },
        body: JSON.stringify({
          selectedLieIds: ['S2', 'S3', 'S5'],
          rationaleByStatement: {
            S2: { evidenceId: 'ev_opener', explanation: 'Clock shows 9:40 PM, not 9:42 PM.' },
            S3: { evidenceId: 'ev_clock', explanation: 'Engraved brass letter opener was the weapon.' },
            S5: { evidenceId: 'ev_kitchen_log', explanation: 'Priya had a verified call from 9:28 to 10:04 PM.' },
          },
        }),
      })
    ).json()) as { score: { totalScore: number; evidenceBonusesEarned: number; pointsFromEvidence: number } };
    assert.equal(wrongEvRes.score.evidenceBonusesEarned, 0, 'Wrong exhibits must earn 0 proof bonuses even with keywords');
    assert.equal(wrongEvRes.score.pointsFromEvidence, 0);
    assert.equal(wrongEvRes.score.totalScore, 45);

    // Vague/echo written notes with no exhibit -> 0 proof bonuses (45/60)
    const sVague = await freshSession();
    const vagueRes = (await (
      await fetch(`${baseUrl}/api/accuse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sVague}` },
        body: JSON.stringify({
          selectedLieIds: ['S2', 'S3', 'S5'],
          rationaleByStatement: {
            S2: { evidenceId: '', explanation: 'the clock stopped' },
            S3: { evidenceId: '', explanation: 'iron poker was the weapon' },
            S5: { evidenceId: '', explanation: 'Priya had no confirmed alibi between 9:30 and 10:00' },
          },
        }),
      })
    ).json()) as { score: { totalScore: number; evidenceBonusesEarned: number } };
    assert.equal(vagueRes.score.evidenceBonusesEarned, 0, 'Vague or echoed notes must earn 0 proof bonuses');
    assert.equal(vagueRes.score.totalScore, 45);

    // Valid factual written contradiction without exhibit earns +5 on S2 -> 50/60
    const sWritten = await freshSession();
    const writtenRes = (await (
      await fetch(`${baseUrl}/api/accuse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sWritten}` },
        body: JSON.stringify({
          selectedLieIds: ['S2', 'S3', 'S5'],
          rationaleByStatement: {
            S2: { evidenceId: '', explanation: 'The wall clock actually stopped at 9:40 PM, not 9:42 PM.' },
          },
        }),
      })
    ).json()) as { score: { totalScore: number; evidenceBonusesEarned: number } };
    assert.equal(writtenRes.score.evidenceBonusesEarned, 1);
    assert.equal(writtenRes.score.totalScore, 50);

    // Partial scoring + stale rationale on unflagged S3 ignored -> 20/60
    const sPartial = await freshSession();
    const accuse2 = (await (
      await fetch(`${baseUrl}/api/accuse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sPartial}` },
        body: JSON.stringify({
          selectedLieIds: ['S2', 'S1'],
          rationaleByStatement: {
            S3: { evidenceId: 'ev_opener', explanation: 'Brass letter opener.' },
          },
        }),
      })
    ).json()) as { score: { totalScore: number; liesIdentified: number; truthsIdentified: number; evidenceBonusesEarned: number } };
    // S2 caught (+10), S1 false accusation (0), S3 missed (0), S4 kept true (+5), S5 missed (0), S6 kept true (+5) = 20
    assert.equal(accuse2.score.liesIdentified, 1);
    assert.equal(accuse2.score.truthsIdentified, 2);
    assert.equal(accuse2.score.evidenceBonusesEarned, 0, 'Unflagged lie rationale must not earn bonus');
    assert.equal(accuse2.score.totalScore, 20);

    // Duplicate lie IDs deduplicated -> cannot claim multiple bonuses for S2
    const sDupIds = await freshSession();
    const dupIdsRes = (await (
      await fetch(`${baseUrl}/api/accuse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sDupIds}` },
        body: JSON.stringify({
          selectedLieIds: ['S2', 'S2', 'S2'],
          rationaleByStatement: {
            S2: { evidenceId: 'ev_clock', explanation: '' },
          },
        }),
      })
    ).json()) as { score: { totalScore: number; liesIdentified: number; truthsIdentified: number; evidenceBonusesEarned: number } };
    // S2 caught (+10 + 5 proof), S1/S4/S6 kept true (+15) = 30
    assert.equal(dupIdsRes.score.liesIdentified, 1);
    assert.equal(dupIdsRes.score.truthsIdentified, 3);
    assert.equal(dupIdsRes.score.evidenceBonusesEarned, 1);
    assert.equal(dupIdsRes.score.totalScore, 30);

    // IP rate limiter triggers HTTP 429 on /api/start after 15 requests/min
    let hitRateLimit = false;
    for (let i = 0; i < 12; i += 1) {
      const r = await fetch(`${baseUrl}/api/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (r.status === 429) {
        hitRateLimit = true;
        assert.ok(r.headers.get('retry-after'), '429 response must include Retry-After header');
        break;
      }
    }
    assert.ok(hitRateLimit, 'IP rate limiter must return HTTP 429 when /api/start limit is exceeded');

    console.log('ALL VERIFICATION CHECKS PASSED:');
    console.log('- Case 0427 invariants & Priya alibi consistency (9:28 PM–10:04 PM)');
    console.log('- Zero-leak enforcement across /api/start, /api/evidence, /api/ask');
    console.log('- Cache-Control: no-store header & malformed JSON HTTP 400');
    console.log('- Witness interrogation & alibi consistency (Priya, Mohan, Inspector Rao)');
    console.log('- Early reveal blocked (HTTP 403) before accusation');
    console.log('- Invalid statement ID, >3 accusations & invalid evidence ID rejected (HTTP 400)');
    console.log('- Perfect scoring with exhibits A/B/C ONLY (60/60, Chief Archival Detective)');
    console.log('- Client score forgery rejected (45/60, 0 proof bonuses, Senior Case Investigator)');
    console.log('- Wrong exhibits earn 0 proof bonuses even with matching keywords');
    console.log('- Vague/echo written notes earn 0 bonuses; specific written contradiction earns +5');
    console.log('- Partial scoring (20/60), stale unflagged rationale ignored & duplicate IDs deduped (30/60)');
    console.log('- Duplicate accusation lock & IP rate limiting (HTTP 429 + Retry-After) verified');
    console.log('- Final reveal & narrator confession verified');
  } finally {
    server.close();
  }
}

runVerification().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
