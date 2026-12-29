import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GoogleGenAI } from '@google/genai';
import { config } from '../server/config.js';
import { loadCase0427 } from '../server/game/caseLoader.js';
import {
  redactPotentialSecrets,
  resetGeminiCooldownForTest,
  setGeminiClientForTest,
} from '../server/services/geminiClient.js';
import { evaluateAccusation } from '../server/services/judgeService.js';
import {
  generateNarratorBriefing,
  generateNarratorConfession,
  generateStatementHint,
} from '../server/services/narratorService.js';
import { interrogateWitness } from '../server/services/witnessService.js';
import type { GameSession } from '../server/types.js';

const FAKE_KEY = 'FAKE_NON_AIZA_KEY_0123456789abcdefghijklmnopqrstuvwxyz';

function makeMockClient(
  handler: (args: Record<string, unknown>) => Promise<{ output_text: string }>,
): GoogleGenAI {
  return {
    interactions: {
      create: handler,
    },
  } as unknown as GoogleGenAI;
}

async function runGeminiHardeningVerification() {
  const realRuntimeProfiles = path.resolve(
    process.cwd(),
    'server',
    'data',
    'runtime',
    'profiles.json',
  );
  const realHashBefore = fs.existsSync(realRuntimeProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
    : null;

  const prevKey = config.geminiApiKey;
  const origWarn = console.warn;
  const capturedWarns: string[] = [];

  config.geminiApiKey = FAKE_KEY;
  console.warn = (...args: unknown[]) => {
    capturedWarns.push(args.map(String).join(' '));
  };

  try {
    const caseDef = loadCase0427();

    // ------------------------------------------------------------------
    // 1. Secret redaction (exact key, URL-encoded key, Bearer, AIza, ?key=)
    // ------------------------------------------------------------------
    const encodedKey = encodeURIComponent(FAKE_KEY);
    const sampleErr = `HTTP 401 key=${FAKE_KEY} encoded=${encodedKey} Authorization: Bearer super.secret-jwt_token123 legacy=AIzaSyFakeKeyValue01234567890123456789 url=https://example.test/?key=rawquerykey99`;
    const redacted = redactPotentialSecrets(sampleErr);
    assert.ok(!redacted.includes(FAKE_KEY), 'Exact configured key must be redacted');
    assert.ok(!redacted.includes(encodedKey), 'URL-encoded key must be redacted');
    assert.ok(!redacted.includes('super.secret-jwt_token123'), 'Bearer token must be redacted');
    assert.ok(!redacted.includes('AIzaSyFakeKeyValue'), 'AIza key must be redacted');
    assert.ok(!redacted.includes('rawquerykey99'), '?key= query param must be redacted');
    assert.ok(redacted.includes('[redacted-key]'));
    assert.ok(redacted.includes('Bearer [redacted-token]'));

    // ------------------------------------------------------------------
    // 2. Mocked Gemini success paths (narrator, witness, judge)
    // ------------------------------------------------------------------
    resetGeminiCooldownForTest();
    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text: JSON.stringify({
          statements: caseDef.statementTemplates.map((t) => ({
            id: t.id,
            text: t.defaultText,
          })),
        }),
      })),
    );
    const briefingOk = await generateNarratorBriefing(caseDef);
    assert.equal(briefingOk.aiMode, 'gemini');
    assert.equal(briefingOk.statements.length, 6);
    assert.equal(briefingOk.lieLedger.length, 3);

    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text: 'Notice how the glass face of the wall clock catches the lamplight.',
      })),
    );
    const hintOk = await generateStatementHint({
      caseDef,
      lieLedger: briefingOk.lieLedger,
      alreadyHintedIds: [],
    });
    assert.equal(hintOk.aiMode, 'gemini');

    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text:
          'You caught the clock pushed ahead by two minutes, traced the brass opener back to the desk, and proved Priya stayed on the line. The iron poker never left the hearth. I recorded the wrong story deliberately, and you dismantled every seam before midnight.',
      })),
    );
    const confOk = await generateNarratorConfession(caseDef, briefingOk.lieLedger, 3, 60);
    assert.equal(confOk.aiMode, 'gemini');

    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text:
          'I remained upstairs on that telephone line from 9:28 PM until 10:04 PM, and the guest call register confirms every minute.',
      })),
    );
    const witnessOk = await interrogateWitness({
      caseDef,
      witnessId: 'priya',
      question: 'Where were you at 9:40 PM?',
      history: [],
    });
    assert.equal(witnessOk.aiMode, 'gemini');

    const mockSession: GameSession = {
      sessionId: 'mock-session-id',
      caseId: caseDef.caseId!,
      caseNumber: caseDef.caseNumber,
      createdAt: new Date().toISOString(),
      phase: 'investigating',
      aiModeUsed: 'gemini',
      statements: briefingOk.statements,
      lieLedger: briefingOk.lieLedger,
      interrogationHistory: {},
      inspectedEvidenceIds: [],
      hintsUsed: 0,
      revealedHints: [],
      scannerUsed: false,
      retryUsedCount: 0,
      pressuredWitnessIds: [],
      telemetry: [],
    };
    const lieIds = briefingOk.lieLedger.map((l) => l.statementId);
    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text: JSON.stringify({
          evaluations: briefingOk.statements.map((s) => ({
            statementId: s.id,
            feedback: 'The court notes your ruling matches the verified archival record.',
          })),
        }),
      })),
    );
    const judgedOk = await evaluateAccusation({
      session: mockSession,
      caseDef,
      input: { selectedLieIds: lieIds },
    });
    assert.equal(judgedOk.score.aiMode, 'gemini');
    assert.equal(judgedOk.score.liesIdentified, 3);
    assert.equal(judgedOk.score.totalScore, 45, 'Judge prose must never alter deterministic score');

    // ------------------------------------------------------------------
    // 3. Fallback + validation rejection + safe logging hygiene
    // ------------------------------------------------------------------
    capturedWarns.length = 0;
    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text: 'Yes, this is a lie and you caught it immediately.',
      })),
    );
    const hintRejected = await generateStatementHint({
      caseDef,
      lieLedger: briefingOk.lieLedger,
      alreadyHintedIds: [],
    });
    assert.equal(hintRejected.aiMode, 'fallback');
    assert.ok(
      capturedWarns.some((w) => w === '[gemini fallback] agent=narrator action=generate_hint kind=validation_rejected'),
    );

    capturedWarns.length = 0;
    const secretPromptText = 'SENSITIVE_USER_EMAIL_qa@example.test SECRET_QUESTION_XYZ';
    setGeminiClientForTest(
      makeMockClient(async () => {
        throw new Error(`network failure fetch failed with ${FAKE_KEY} and ${secretPromptText}`);
      }),
    );
    const witnessFail = await interrogateWitness({
      caseDef,
      witnessId: 'priya',
      question: secretPromptText,
      history: [],
    });
    assert.equal(witnessFail.aiMode, 'fallback');
    assert.ok(witnessFail.reply.length > 10);
    assert.equal(capturedWarns.length, 1);
    assert.equal(
      capturedWarns[0],
      '[gemini fallback] agent=witness action=interrogation kind=network_error',
    );
    assert.ok(!capturedWarns[0].includes(FAKE_KEY));
    assert.ok(!capturedWarns[0].includes('qa@example.test'));
    assert.ok(!capturedWarns[0].includes('SECRET_QUESTION_XYZ'));

    // ------------------------------------------------------------------
    // 4. Fatal-error cooldown prevents repeated calls to unavailable API
    // ------------------------------------------------------------------
    for (const [label, errorMsg, expectedKind] of [
      ['429 quota', `429 RESOURCE_EXHAUSTED key=${FAKE_KEY}`, 'quota_exceeded'],
      ['401 auth', `401 api_key_invalid Bearer secret123`, 'auth_error'],
      ['404 model', '404 NOT_FOUND model missing', 'model_not_found'],
    ] as const) {
      resetGeminiCooldownForTest();
      capturedWarns.length = 0;
      let calls = 0;
      setGeminiClientForTest(
        makeMockClient(async () => {
          calls += 1;
          throw new Error(errorMsg);
        }),
      );
      const first = await interrogateWitness({
        caseDef,
        witnessId: 'mohan',
        question: 'Where were you?',
        history: [],
      });
      const second = await interrogateWitness({
        caseDef,
        witnessId: 'mohan',
        question: 'Still asking where you were?',
        history: [],
      });
      assert.equal(first.aiMode, 'fallback', `${label}: first call must fall back`);
      assert.equal(second.aiMode, 'fallback', `${label}: second call must fall back`);
      assert.equal(calls, 1, `${label}: cooldown must skip second SDK call`);
      assert.equal(
        capturedWarns[0],
        `[gemini fallback] agent=witness action=interrogation kind=${expectedKind}`,
      );
      assert.equal(
        capturedWarns[1],
        `[gemini fallback] agent=witness action=interrogation kind=${expectedKind}`,
      );
    }

    // Briefing malformed JSON falls back safely while keeping 3 canonical lies
    resetGeminiCooldownForTest();
    capturedWarns.length = 0;
    setGeminiClientForTest(
      makeMockClient(async () => ({ output_text: '{not valid json' })),
    );
    const badBriefing = await generateNarratorBriefing(caseDef);
    assert.equal(badBriefing.aiMode, 'fallback');
    assert.equal(badBriefing.statements.length, 6);
    assert.equal(badBriefing.lieLedger.length, 3);
    assert.ok(
      capturedWarns.some((w) => w === '[gemini fallback] agent=narrator action=create_briefing kind=invalid_output'),
    );

    console.log('GEMINI INTEGRATION HARDENING VERIFICATION PASSED');
  } finally {
    console.warn = origWarn;
    setGeminiClientForTest(null);
    resetGeminiCooldownForTest();
    config.geminiApiKey = prevKey;

    const realHashAfter = fs.existsSync(realRuntimeProfiles)
      ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
      : null;
    assert.equal(
      realHashAfter,
      realHashBefore,
      'Real server/data/runtime/profiles.json must remain completely untouched',
    );
  }
}

runGeminiHardeningVerification().catch((err) => {
  console.error('GEMINI INTEGRATION HARDENING VERIFICATION FAILED:', err);
  process.exit(1);
});
