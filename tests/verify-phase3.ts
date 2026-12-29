import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GoogleGenAI } from '@google/genai';
import express from 'express';
import { config } from '../server/config.js';
import { getEvidenceLabelMap, loadCase0427 } from '../server/game/caseLoader.js';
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
import {
  resetGeminiCooldownForTest,
  setGeminiClientForTest,
} from '../server/services/geminiClient.js';
import {
  MEMORY_LIMITS,
  buildInvestigationMemory,
  containsNarratorHintLeak,
  containsWitnessSecretLeak,
} from '../server/services/investigationMemory.js';
import {
  generateNarratorBriefing,
  generateNarratorConfession,
  generateStatementHint,
} from '../server/services/narratorService.js';
import { interrogateWitness } from '../server/services/witnessService.js';
import type {
  CaseDefinition,
  GameSession,
  InterrogationMessage,
  InternalStatement,
  InvestigationStateSnapshot,
  SecretLieEntry,
} from '../server/types.js';

const FAKE_KEY = 'FAKE_PHASE3_TEST_KEY_0123456789abcdefghijk';

function buildDeterministicFixtures(caseDef: CaseDefinition): {
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
} {
  const evidenceLabels = getEvidenceLabelMap(caseDef);
  const statements: InternalStatement[] = caseDef.statementTemplates
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((tpl) => ({
      id: tpl.id,
      order: tpl.order,
      slotKey: tpl.slotKey,
      text: tpl.defaultText,
      isLie: tpl.isLie,
      truthFact: tpl.truthFact,
      explanation: tpl.explanation,
      supportingEvidenceIds: tpl.supportingEvidenceIds,
      relevantWitnessIds: tpl.relevantWitnessIds,
    }));

  const lieLedger: SecretLieEntry[] = caseDef.statementTemplates
    .filter((tpl) => tpl.isLie)
    .sort((a, b) => (a.lieOrder ?? 99) - (b.lieOrder ?? 99))
    .map((tpl, idx) => ({
      lieOrder: (tpl.lieOrder ?? (idx + 1)) as 1 | 2 | 3,
      statementId: tpl.id,
      falseStatement: tpl.defaultText,
      correctFact: tpl.truthFact,
      explanation: tpl.explanation,
      supportingEvidenceIds: tpl.supportingEvidenceIds,
      supportingEvidenceLabels: tpl.supportingEvidenceIds.map((id) => evidenceLabels[id] ?? id),
      relevantWitnessIds: tpl.relevantWitnessIds,
      relevantWitnessSummary: tpl.relevantWitnessSummary,
      anchorKeywords: tpl.contradictionKeywords,
    }));

  return { statements, lieLedger };
}

function makeSession(
  caseDef: CaseDefinition,
  overrides: Partial<GameSession> = {},
): GameSession {
  const { statements, lieLedger } = buildDeterministicFixtures(caseDef);
  return {
    sessionId: `phase3-${Math.random().toString(36).slice(2, 10)}`,
    caseId: caseDef.caseId ?? 'case_0427',
    caseNumber: caseDef.caseNumber,
    playerTokenHash: 'owner-hash-a',
    createdAt: new Date().toISOString(),
    phase: 'investigating',
    aiModeUsed: 'gemini',
    statements,
    lieLedger,
    interrogationHistory: {},
    inspectedEvidenceIds: [],
    hintsUsed: 0,
    revealedHints: [],
    scannerUsed: false,
    retryUsedCount: 0,
    pressuredWitnessIds: [],
    telemetry: [],
    ...overrides,
  };
}

function makeSnapshot(
  caseDef: CaseDefinition,
  options: {
    caseId?: string;
    revealedClueIds?: string[];
    locatedOnlyClueIds?: string[];
    solvedPuzzleIds?: string[];
    includeCombo?: boolean;
  } = {},
): InvestigationStateSnapshot {
  const caseId = options.caseId ?? caseDef.caseId ?? 'case_0427';
  const revealedSet = new Set(options.revealedClueIds ?? []);
  const locatedSet = new Set(options.locatedOnlyClueIds ?? []);
  const solvedSet = new Set(options.solvedPuzzleIds ?? []);

  const clues = (caseDef.clues ?? []).map((clue) => {
    const state = revealedSet.has(clue.id)
      ? ('inspected' as const)
      : locatedSet.has(clue.id)
        ? ('located' as const)
        : ('undiscovered' as const);
    return {
      id: clue.id,
      title: clue.title,
      category: clue.category,
      locationId: clue.locationId,
      linkedEvidenceId: clue.linkedEvidenceId,
      linkedStatementIds: clue.linkedStatementIds,
      state,
      summary: clue.summary,
      ...(state === 'inspected' ? { revealDetail: clue.revealDetail } : {}),
    };
  });

  const puzzles = (caseDef.puzzles ?? []).map((p) => ({
    id: p.id,
    title: p.title,
    type: p.type,
    objective: p.objective,
    hint: p.hint,
    promptItems: [],
    solved: solvedSet.has(p.id),
    unlocked: true,
    ...(solvedSet.has(p.id) ? { rewardMessage: p.rewardMessage } : {}),
  }));

  const combo = caseDef.combinations?.[0];
  return {
    caseId,
    unlockedTools: ['magnifying_glass', 'evidence_camera'],
    availableTools: ['magnifying_glass', 'evidence_camera'],
    visitedLocationIds: ['study'],
    unlockedLocationIds: ['study'],
    clues,
    puzzles,
    solvedPuzzleIds: Array.from(solvedSet),
    completedCombinations:
      options.includeCombo && combo
        ? [
            {
              id: combo.id,
              clueIds: combo.clueIds,
              resultClueId: combo.resultClueId,
              resultTitle: combo.resultTitle,
              resultDetail: combo.resultDetail,
              linkedStatementIds: combo.linkedStatementIds,
            },
          ]
        : [],
    unlockedWitnessQuestions: [],
  };
}

function makeMockClient(
  handler: (args: { input: string; system_instruction: string }) => Promise<{ output_text: string }>,
): GoogleGenAI {
  return {
    interactions: {
      create: handler,
    },
  } as unknown as GoogleGenAI;
}

async function runPhase3Tests() {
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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-phase3-'));
  const sqlitePath = path.join(tmpDir, 'phase3.sqlite');
  const prevKey = config.geminiApiKey;
  const origWarn = console.warn;
  const capturedWarns: string[] = [];
  console.warn = (...args: unknown[]) => {
    capturedWarns.push(args.map(String).join(' '));
  };

  try {
    const caseDef = loadCase0427();
    const { lieLedger } = buildDeterministicFixtures(caseDef);
    const firstLie = lieLedger[0];
    const firstClue = caseDef.clues?.[0];
    const secondClue = caseDef.clues?.[1];
    assert.ok(firstClue, 'Case 0427 should have at least one clue definition');
    const targetSupportingEvId = firstLie.supportingEvidenceIds[0];
    const targetWitnessId = firstLie.relevantWitnessIds[0];

    // ------------------------------------------------------------------
    // 1. Adaptive Narrator hints differ across investigation states (FALLBACK)
    // ------------------------------------------------------------------
    config.geminiApiKey = '';
    const emptySession = makeSession(caseDef);
    const openingMem = buildInvestigationMemory({
      session: emptySession,
      caseDef,
      snapshot: makeSnapshot(caseDef),
    });
    assert.equal(openingMem.stage, 'opening');

    const hintOpening = await generateStatementHint({
      caseDef,
      lieLedger,
      alreadyHintedIds: [],
      preferredStatementId: firstLie.statementId,
      memory: openingMem,
    });
    assert.equal(hintOpening.aiMode, 'fallback');
    assert.equal(hintOpening.stage, 'opening');

    const inspectedSession = makeSession(caseDef, {
      inspectedEvidenceIds: [targetSupportingEvId],
    });
    const inspectedMem = buildInvestigationMemory({
      session: inspectedSession,
      caseDef,
      snapshot: makeSnapshot(caseDef),
    });
    const hintInspected = await generateStatementHint({
      caseDef,
      lieLedger,
      alreadyHintedIds: [],
      preferredStatementId: firstLie.statementId,
      memory: inspectedMem,
    });
    assert.notEqual(
      hintInspected.hint,
      hintOpening.hint,
      'Hint must adapt after the player inspects a supporting exhibit',
    );

    const progressedSession = makeSession(caseDef, {
      inspectedEvidenceIds: [targetSupportingEvId],
      interrogationHistory: {
        [targetWitnessId]: [
          {
            id: 'd1',
            witnessId: targetWitnessId,
            sender: 'detective',
            text: 'Where were you that evening?',
            timestamp: '09:00 PM',
          },
          {
            id: 'w1',
            witnessId: targetWitnessId,
            sender: 'witness',
            text: 'I stayed in my assigned place.',
            timestamp: '09:00 PM',
          },
        ],
      },
    });
    const progressedMem = buildInvestigationMemory({
      session: progressedSession,
      caseDef,
      snapshot: makeSnapshot(caseDef, {
        revealedClueIds: [firstClue.id],
      }),
    });
    const hintProgressed = await generateStatementHint({
      caseDef,
      lieLedger,
      alreadyHintedIds: [],
      preferredStatementId: firstLie.statementId,
      memory: progressedMem,
    });
    assert.notEqual(
      hintProgressed.hint,
      hintInspected.hint,
      'Hint must adapt further once clues are uncovered and witnesses questioned',
    );
    assert.ok(!containsNarratorHintLeak(hintOpening.hint, firstLie, caseDef));
    assert.ok(!containsNarratorHintLeak(hintInspected.hint, firstLie, caseDef));
    assert.ok(!containsNarratorHintLeak(hintProgressed.hint, firstLie, caseDef));

    // Adaptive fallback confession reflects actual player path
    const confEarly = await generateNarratorConfession(caseDef, lieLedger, 3, 60, openingMem);
    const confRich = await generateNarratorConfession(caseDef, lieLedger, 3, 60, progressedMem);
    assert.notEqual(confEarly.confession, confRich.confession);
    assert.ok(confRich.confession.includes('exhibits'));

    // ------------------------------------------------------------------
    // 2. Adaptive Narrator Gemini prompt context + anti-leakage protections
    // ------------------------------------------------------------------
    config.geminiApiKey = FAKE_KEY;
    resetGeminiCooldownForTest();
    let capturedInput = '';
    let capturedSystem = '';
    setGeminiClientForTest(
      makeMockClient(async (args) => {
        capturedInput = args.input;
        capturedSystem = args.system_instruction;
        return {
          output_text: 'Re-examine the fine etching on the exhibit already sitting on your desk.',
        };
      }),
    );
    const hintWithClue = await generateStatementHint({
      caseDef,
      lieLedger,
      alreadyHintedIds: [],
      preferredStatementId: firstLie.statementId,
      memory: buildInvestigationMemory({
        session: makeSession(caseDef, {
          inspectedEvidenceIds: [targetSupportingEvId],
          revealedHints: [
            {
              statementId: lieLedger[1].statementId,
              hint: 'Earlier pointer about another record.',
              mode: 'gemini',
              createdAt: new Date().toISOString(),
            },
          ],
        }),
        caseDef,
        snapshot: makeSnapshot(caseDef, {
          revealedClueIds: [firstClue.id],
          locatedOnlyClueIds: secondClue ? [secondClue.id] : [],
        }),
      }),
    });
    assert.equal(hintWithClue.aiMode, 'gemini');
    assert.ok(capturedInput.includes('ALREADY inspected'), 'Prompt must note inspected exhibit');
    assert.ok(capturedInput.includes('Earlier pointer about another record.'), 'Prompt must include prior hint to prevent repetition');
    assert.ok(!capturedInput.includes(firstLie.correctFact), 'Hint prompt must NEVER include hidden truth fact');
    assert.ok(!capturedInput.includes(firstLie.explanation), 'Hint prompt must NEVER include secret explanation');
    if (secondClue) {
      assert.ok(
        !capturedInput.includes(secondClue.revealDetail),
        'Unrevealed clue detail (state=located) must NEVER enter narrator prompt',
      );
    }
    assert.ok(capturedSystem.includes('Never repeat prior hints'));

    // Narrator leak rejection: verbatim culprit accusation / false label / truth overlap
    capturedWarns.length = 0;
    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text: `Truth uncovered: ${firstLie.correctFact}`,
      })),
    );
    const leakedHint = await generateStatementHint({
      caseDef,
      lieLedger,
      alreadyHintedIds: [],
      preferredStatementId: firstLie.statementId,
      memory: inspectedMem,
    });
    assert.equal(leakedHint.aiMode, 'fallback', 'Hint repeating hidden truth verbatim must be rejected');
    assert.ok(
      capturedWarns.some((w) => w.includes('agent=narrator action=generate_hint kind=validation_rejected')),
    );

    // ------------------------------------------------------------------
    // 3. Intelligent Witnesses: bounds, dedupe, cross-witness notes,
    //    repeat detection, relevant vs tangential exhibits, leak guards
    // ------------------------------------------------------------------
    const longHistory: InterrogationMessage[] = [];
    for (let i = 0; i < 20; i += 1) {
      longHistory.push({
        id: `d-${i}`,
        witnessId: 'priya',
        sender: 'detective',
        text: `Repeated long inquiry number ${i} ` + 'detail '.repeat(60),
        timestamp: '09:00 PM',
        confrontedEvidenceId: i === 18 ? 'ev_call_record' : null,
      });
      longHistory.push({
        id: `w-${i}`,
        witnessId: 'priya',
        sender: 'witness',
        text: 'I stayed on the line upstairs the entire time.',
        timestamp: '09:00 PM',
      });
    }
    // Add consecutive duplicate message to verify dedupe
    longHistory.push({
      id: 'w-dup',
      witnessId: 'priya',
      sender: 'witness',
      text: 'I stayed on the line upstairs the entire time.',
      timestamp: '09:01 PM',
    });

    const otherWitnessHistory: Record<string, InterrogationMessage[]> = {};
    for (const w of caseDef.witnesses) {
      if (w.id === 'priya') {
        otherWitnessHistory[w.id] = longHistory;
      } else {
        otherWitnessHistory[w.id] = [
          {
            id: `od-${w.id}`,
            witnessId: w.id,
            sender: 'detective',
            text: 'What did you observe?',
            timestamp: '09:05 PM',
            confrontedEvidenceId: 'ev_clock',
          },
          {
            id: `ow-${w.id}`,
            witnessId: w.id,
            sender: 'witness',
            text: `Statement from ${w.name} ` + 'word '.repeat(50),
            timestamp: '09:05 PM',
          },
        ];
      }
    }

    const richWitnessSession = makeSession(caseDef, {
      interrogationHistory: otherWitnessHistory,
      pressuredWitnessIds: ['priya'],
    });
    const witnessMem = buildInvestigationMemory({
      session: richWitnessSession,
      caseDef,
      snapshot: makeSnapshot(caseDef, {
        revealedClueIds: [firstClue.id],
        locatedOnlyClueIds: secondClue ? [secondClue.id] : [],
      }),
      focusWitnessId: 'priya',
      question: 'Can you answer that repeated long inquiry number 18 in detail?',
      confrontedEvidenceId: 'ev_call_record',
    });

    assert.ok(witnessMem.witnessContext);
    assert.ok(
      witnessMem.witnessContext.boundedHistory.length <= MEMORY_LIMITS.maxWitnessHistoryTurns,
      'Conversation history must be bounded',
    );
    assert.ok(
      witnessMem.witnessContext.boundedHistory.every((m) => m.text.length <= MEMORY_LIMITS.maxTurnChars),
      'Each bounded turn must respect maxTurnChars',
    );
    // Duplicate trailing witness turn collapsed
    const lastTwo = witnessMem.witnessContext.boundedHistory.slice(-2);
    assert.ok(
      !(lastTwo.length === 2 && lastTwo[0].sender === lastTwo[1].sender && lastTwo[0].text === lastTwo[1].text),
      'Consecutive duplicate turns must be deduplicated',
    );
    assert.ok(witnessMem.witnessContext.crossWitnessNotes.length <= MEMORY_LIMITS.maxCrossWitnessNotes);
    assert.equal(witnessMem.witnessContext.confrontedEvidenceAlreadyRaised, true);
    assert.equal(witnessMem.witnessContext.wasPreviouslyPressured, true);
    assert.equal(witnessMem.witnessContext.repeatQuestionDetected, true);
    if (secondClue) {
      assert.ok(
        witnessMem.witnessContext.discoveredClues.every((c) => !c.includes(secondClue.revealDetail)),
        'Unrevealed clue must never leak into witness discoveredClues',
      );
    }

    // Mismatched case snapshot is ignored (cross-case isolation)
    const mismatchedMem = buildInvestigationMemory({
      session: richWitnessSession,
      caseDef,
      snapshot: makeSnapshot(caseDef, {
        caseId: 'case_9999',
        revealedClueIds: [firstClue.id],
      }),
      focusWitnessId: 'priya',
    });
    assert.equal(mismatchedMem.revealedClues.length, 0, 'Mismatched snapshot must be ignored');

    // Witness prompt receives cross-witness boundary, prior pressure, repeat-exhibit note
    setGeminiClientForTest(
      makeMockClient(async (args) => {
        capturedInput = args.input;
        capturedSystem = args.system_instruction;
        return {
          output_text: 'As I already noted, the guest call register confirms my line stayed open upstairs.',
        };
      }),
    );
    const witnessRes = await interrogateWitness({
      caseDef,
      witnessId: 'priya',
      question: 'Look at this call record again.',
      history: longHistory,
      confrontedEvidenceId: 'ev_call_record',
      memory: witnessMem,
    });
    assert.equal(witnessRes.aiMode, 'gemini');
    assert.equal(witnessRes.stage, 'confrontation');
    assert.ok(capturedSystem.includes('already presented this exact exhibit earlier'));
    assert.ok(capturedSystem.includes('pressed you firmly earlier'));
    assert.ok(capturedSystem.includes('do NOT claim to have overheard them directly'));
    assert.ok(capturedInput.length <= MEMORY_LIMITS.maxPromptMemoryChars + 500);

    // Witness fallback repeat-exhibit + tangential-exhibit behavior
    config.geminiApiKey = '';
    const tangentialEv = caseDef.evidence.find(
      (ev) => !ev.relatedWitnessIds.includes('priya') && ev.id !== 'ev_call_record',
    );
    const culprit = caseDef.witnesses.find((w) => w.isCulprit)!;
    const repeatedFallback = await interrogateWitness({
      caseDef,
      witnessId: 'priya',
      question: 'Check the call record again.',
      history: longHistory,
      confrontedEvidenceId: 'ev_call_record',
      memory: witnessMem,
    });
    assert.ok(repeatedFallback.reply.includes('ev_call_record') || repeatedFallback.reply.includes('EX-03') || repeatedFallback.reply.includes('first showed'));

    if (tangentialEv) {
      const tangMem = buildInvestigationMemory({
        session: makeSession(caseDef),
        caseDef,
        focusWitnessId: 'priya',
        confrontedEvidenceId: tangentialEv.id,
      });
      if (!tangMem.witnessContext!.confrontedEvidenceIsRelevant) {
        const tangRes = await interrogateWitness({
          caseDef,
          witnessId: 'priya',
          question: 'Explain this exhibit.',
          history: [],
          confrontedEvidenceId: tangentialEv.id,
          memory: tangMem,
        });
        assert.ok(tangRes.reply.includes('outside what I personally witnessed'));
      }
    }

    // Culprit premature confession leak guard
    config.geminiApiKey = FAKE_KEY;
    capturedWarns.length = 0;
    setGeminiClientForTest(
      makeMockClient(async () => ({
        output_text: 'Fine, I confess, I murdered him and planted the clue.',
      })),
    );
    assert.equal(containsWitnessSecretLeak('I confess, I murdered him.', true), true);
    const leakedWitness = await interrogateWitness({
      caseDef,
      witnessId: culprit.id,
      question: 'Did you do it?',
      history: [],
      pressureMode: true,
    });
    assert.equal(leakedWitness.aiMode, 'fallback', 'Culprit confession must be rejected by guard');
    assert.ok(
      capturedWarns.some((w) => w.includes('agent=witness action=pressure_interrogation kind=validation_rejected')),
    );

    // ------------------------------------------------------------------
    // 4. Briefing & Lie-ledger integrity under Gemini failure/cooldown
    // ------------------------------------------------------------------
    resetGeminiCooldownForTest();
    let sdkCalls = 0;
    setGeminiClientForTest(
      makeMockClient(async () => {
        sdkCalls += 1;
        throw new Error(`429 RESOURCE_EXHAUSTED key=${FAKE_KEY}`);
      }),
    );
    const b1 = await generateNarratorBriefing(caseDef);
    assert.equal(b1.aiMode, 'fallback');
    assert.equal(b1.statements.length, 6);
    assert.equal(b1.lieLedger.length, 3);
    const b2 = await generateNarratorBriefing(caseDef);
    assert.equal(b2.aiMode, 'fallback');
    assert.equal(sdkCalls, 1, 'Quota cooldown must skip repeated Gemini calls');

    // ------------------------------------------------------------------
    // 5. Full HTTP integration + cross-player isolation + 60-pt scoring
    // ------------------------------------------------------------------
    resetGeminiCooldownForTest();
    setGeminiClientForTest(
      makeMockClient(async (args) => {
        if (args.input.includes('Polish these six')) {
          return {
            output_text: JSON.stringify({
              statements: caseDef.statementTemplates.map((t) => ({ id: t.id, text: t.defaultText })),
            }),
          };
        }
        if (args.input.includes('Statement to nudge:')) {
          return { output_text: 'Look once more at the glass dial already listed in your dossier.' };
        }
        if (args.input.includes('Evaluate these six locked rulings')) {
          return {
            output_text: JSON.stringify({
              evaluations: caseDef.statementTemplates.map((t) => ({
                statementId: t.id,
                feedback: 'Your ruling aligns with the archived forensic record.',
              })),
            }),
          };
        }
        if (args.input.includes('Deliver the final confession')) {
          return {
            output_text:
              'You challenged the clock, tested the brass opener against the hearth, and verified the telephone register line by line. I concealed three deliberate falsehoods behind calm prose, and you peeled every single one away before the night ended.',
          };
        }
        return {
          output_text: 'The upstairs call register confirms my line remained open throughout that window.',
        };
      }),
    );

    const repos = createRepositories({ provider: 'sqlite', sqlitePath });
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
      const tokenA = crypto.randomBytes(32).toString('hex');
      const tokenB = crypto.randomBytes(32).toString('hex');
      const hdrA = {
        'Content-Type': 'application/json',
        Cookie: `${config.profileCookieName}=${tokenA}`,
      };
      const hdrB = {
        'Content-Type': 'application/json',
        Cookie: `${config.profileCookieName}=${tokenB}`,
      };

      const startA = await fetch(`${baseUrl}/start`, {
        method: 'POST',
        headers: hdrA,
        body: JSON.stringify({ caseId: 'case_0427' }),
      });
      assert.equal(startA.status, 201);
      const startBodyA = (await startA.json()) as {
        sessionId: string;
        statements: Array<{ id: string; text: string }>;
      };
      assert.equal(startBodyA.statements.length, 6);
      assert.ok(!('lieLedger' in startBodyA));

      // Cross-player access blocked
      const crossAsk = await fetch(`${baseUrl}/ask`, {
        method: 'POST',
        headers: { ...hdrB, Authorization: `Bearer ${startBodyA.sessionId}` },
        body: JSON.stringify({ witnessId: 'priya', question: 'Stealing session?' }),
      });
      assert.equal(crossAsk.status, 403, 'Player B must be blocked from Player A session');

      // Player A asks witness with unique marker + requests adaptive hint
      const playerASecretQuestion = 'UNIQUE_PLAYER_A_INQUIRY_940_MARKER';
      const askA = await fetch(`${baseUrl}/ask`, {
        method: 'POST',
        headers: { ...hdrA, Authorization: `Bearer ${startBodyA.sessionId}` },
        body: JSON.stringify({ witnessId: 'priya', question: playerASecretQuestion }),
      });
      assert.equal(askA.status, 200);
      const askBody = (await askA.json()) as { aiMode: string; stage: string; reply: string };
      assert.equal(askBody.aiMode, 'gemini');
      assert.ok(['opening', 'developing', 'closing', 'confrontation'].includes(askBody.stage));
      assert.ok(!('lieLedger' in askBody));

      // Player B's own session never receives Player A's transcript in AI prompt
      let playerBSeenPrompt = '';
      setGeminiClientForTest(
        makeMockClient(async (args) => {
          if (args.input.includes('Polish these six')) {
            return {
              output_text: JSON.stringify({
                statements: caseDef.statementTemplates.map((t) => ({ id: t.id, text: t.defaultText })),
              }),
            };
          }
          playerBSeenPrompt = `${args.system_instruction}\n${args.input}`;
          return { output_text: 'I stayed upstairs on the telephone line the entire time.' };
        }),
      );
      const startB = await fetch(`${baseUrl}/start`, {
        method: 'POST',
        headers: hdrB,
        body: JSON.stringify({ caseId: 'case_0427' }),
      });
      assert.equal(startB.status, 201);
      const startBodyB = (await startB.json()) as { sessionId: string };
      const askB = await fetch(`${baseUrl}/ask`, {
        method: 'POST',
        headers: { ...hdrB, Authorization: `Bearer ${startBodyB.sessionId}` },
        body: JSON.stringify({ witnessId: 'priya', question: 'Where were you?' }),
      });
      assert.equal(askB.status, 200);
      assert.ok(!playerBSeenPrompt.includes(playerASecretQuestion), 'Player B prompt must never leak Player A turns');

      // Restore full mock handler for Player A hint/accuse/reveal
      setGeminiClientForTest(
        makeMockClient(async (args) => {
          if (args.input.includes('Statement to nudge:')) {
            return { output_text: 'Look once more at the glass dial already listed in your dossier.' };
          }
          if (args.input.includes('Evaluate these six locked rulings')) {
            return {
              output_text: JSON.stringify({
                evaluations: caseDef.statementTemplates.map((t) => ({
                  statementId: t.id,
                  feedback: 'Your ruling aligns with the archived forensic record.',
                })),
              }),
            };
          }
          if (args.input.includes('Deliver the final confession')) {
            return {
              output_text:
                'You challenged the clock, tested the brass opener against the hearth, and verified the telephone register line by line. I concealed three deliberate falsehoods behind calm prose, and you peeled every single one away before the night ended.',
            };
          }
          return { output_text: 'The upstairs call register confirms my line remained open throughout that window.' };
        }),
      );

      const hintA = await fetch(`${baseUrl}/hint`, {
        method: 'POST',
        headers: { ...hdrA, Authorization: `Bearer ${startBodyA.sessionId}` },
        body: JSON.stringify({}),
      });
      assert.equal(hintA.status, 200);
      const hintBody = (await hintA.json()) as {
        hint: { hint: string; mode: string; stage: string; statementId: string };
      };
      assert.equal(hintBody.hint.mode, 'gemini');
      assert.ok(['opening', 'developing', 'closing'].includes(hintBody.hint.stage));
      assert.ok(!JSON.stringify(hintBody).includes(firstLie.correctFact));

      // Deterministic 60-point scoring preserved (3 correct lies + 3 valid exhibits = 60)
      const accuseA = await fetch(`${baseUrl}/accuse`, {
        method: 'POST',
        headers: { ...hdrA, Authorization: `Bearer ${startBodyA.sessionId}` },
        body: JSON.stringify({
          selectedLieIds: lieLedger.map((l) => l.statementId),
          rationaleByStatement: Object.fromEntries(
            lieLedger.map((l) => [l.statementId, { evidenceId: l.supportingEvidenceIds[0] }]),
          ),
          generalNote: 'Verified against exhibits.',
        }),
      });
      assert.equal(accuseA.status, 200);
      const accuseBody = (await accuseA.json()) as {
        score: { totalScore: number; liesIdentified: number; passed: boolean };
      };
      assert.equal(accuseBody.score.liesIdentified, 3);
      assert.equal(accuseBody.score.totalScore, 60);
      assert.equal(accuseBody.score.passed, true);

      const revealA = await fetch(`${baseUrl}/reveal`, {
        method: 'POST',
        headers: { ...hdrA, Authorization: `Bearer ${startBodyA.sessionId}` },
        body: JSON.stringify({}),
      });
      assert.equal(revealA.status, 200);
      const revealBody = (await revealA.json()) as { lieLedger: unknown[]; confession: string; aiMode: string };
      assert.equal(revealBody.lieLedger.length, 3);
      assert.equal(revealBody.aiMode, 'gemini');
      assert.ok(revealBody.confession.length > 100);
    } finally {
      server.close();
      await repos.close();
    }

    console.log('PHASE 3 ADAPTIVE NARRATOR & INTELLIGENT WITNESSES VERIFICATION PASSED');
  } finally {
    console.warn = origWarn;
    setGeminiClientForTest(null);
    resetGeminiCooldownForTest();
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();
    config.geminiApiKey = prevKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });

    const realHashAfter = fs.existsSync(realRuntimeProfiles)
      ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
      : null;
    assert.equal(
      realHashAfter,
      realHashBefore,
      'Real server/data/runtime/profiles.json must remain untouched',
    );
  }
}

runPhase3Tests().catch((err) => {
  console.error('PHASE 3 VERIFICATION FAILED:', err);
  process.exit(1);
});
