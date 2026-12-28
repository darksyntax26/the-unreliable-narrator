import { Router, type Request, type Response } from 'express';
import { config, isGeminiConfigured } from '../config.js';
import { getPublicCaseInfo, loadCase0427 } from '../game/caseLoader.js';
import {
  isValidEvidenceId,
  isValidStatementId,
  isValidWitnessId,
  sanitizeQuestion,
  sanitizeUserText,
  toPublicStatement,
} from '../game/sanitizers.js';
import { createSession, getSession } from '../game/sessionStore.js';
import { evaluateAccusation } from '../services/judgeService.js';
import { generateNarratorBriefing, generateNarratorConfession } from '../services/narratorService.js';
import { interrogateWitness } from '../services/witnessService.js';
import type { EvidenceId, InterrogationMessage, PlayerAccusationInput, RevealPayload, StatementId } from '../types.js';

export const gameRouter = Router();

interface RateBucket {
  timestamps: number[];
}

const MAX_RATE_BUCKETS = 5000;

function createIpRateLimiter(options: { windowMs: number; maxRequests: number; label: string }) {
  const buckets = new Map<string, RateBucket>();

  function pruneExpired(now: number): void {
    const cutoff = now - options.windowMs;
    for (const [key, bucket] of buckets.entries()) {
      const kept = bucket.timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        buckets.delete(key);
      } else {
        bucket.timestamps = kept;
      }
    }
    if (buckets.size > MAX_RATE_BUCKETS) {
      const excess = buckets.size - MAX_RATE_BUCKETS;
      const keys = buckets.keys();
      for (let i = 0; i < excess; i += 1) {
        const oldest = keys.next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
    }
  }

  return (req: Request, res: Response, next: () => void): void => {
    const now = Date.now();
    if (buckets.size > MAX_RATE_BUCKETS / 2) {
      pruneExpired(now);
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const cutoff = now - options.windowMs;
    const current = buckets.get(clientIp);
    const activeTimestamps = current ? current.timestamps.filter((ts) => ts > cutoff) : [];

    if (activeTimestamps.length >= options.maxRequests) {
      const oldestInWindow = activeTimestamps[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestInWindow + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Too many ${options.label} requests. Please wait ${retryAfterSeconds}s and try again.`,
        retryAfterSeconds,
      });
      return;
    }

    activeTimestamps.push(now);
    buckets.set(clientIp, { timestamps: activeTimestamps });
    next();
  };
}

const healthLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 120, label: 'health check' });
const startLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 15, label: 'new investigation' });
const evidenceLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 60, label: 'evidence' });
const askLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 20, label: 'interrogation' });
const accuseLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 15, label: 'accusation' });
const revealLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 15, label: 'reveal' });

gameRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function extractSessionToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const headerToken = req.headers['x-session-id'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  return null;
}

gameRouter.get('/health', healthLimiter, (_req: Request, res: Response) => {
  res.json({
    ok: true,
    aiConfigured: isGeminiConfigured(),
    model: isGeminiConfigured() ? config.geminiModel : null,
  });
});

/**
 * POST /api/start
 * Starts a fresh game session for Case 0427, creates the secret server-side lie_ledger,
 * and returns ONLY player-visible case details and the six unlabelled narrator statements.
 */
gameRouter.post('/start', startLimiter, async (_req: Request, res: Response) => {
  try {
    const caseDef = loadCase0427();
    const generated = await generateNarratorBriefing(caseDef);

    const session = createSession({
      caseNumber: caseDef.caseNumber,
      statements: generated.statements,
      lieLedger: generated.lieLedger,
      aiModeUsed: generated.aiMode,
      aiNotice: generated.notice,
    });

    res.status(201).json({
      sessionId: session.sessionId,
      phase: session.phase,
      aiConfigured: isGeminiConfigured(),
      aiMode: generated.aiMode,
      aiNotice: generated.notice ?? null,
      caseInfo: getPublicCaseInfo(caseDef),
      statements: session.statements.map(toPublicStatement),
      evidenceCount: caseDef.evidence.length,
    });
  } catch (err) {
    console.error('[POST /api/start] failed:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: 'START_FAILED',
      message: 'Unable to initialize the case file. Please try again.',
    });
  }
});

/**
 * GET /api/evidence
 * Returns player-visible forensic exhibits for the active case. Never returns secret ledger data.
 */
gameRouter.get('/evidence', evidenceLimiter, (req: Request, res: Response) => {
  const token = extractSessionToken(req);
  const session = getSession(token);
  const caseDef = loadCase0427();

  if (token && !session) {
    res.status(401).json({
      error: 'INVALID_SESSION',
      message: 'Your investigation session expired. Please start a new case.',
    });
    return;
  }

  const evidenceIdParam = typeof req.query.inspect === 'string' ? req.query.inspect : '';
  if (session && evidenceIdParam && isValidEvidenceId(evidenceIdParam)) {
    if (!session.inspectedEvidenceIds.includes(evidenceIdParam)) {
      session.inspectedEvidenceIds.push(evidenceIdParam);
    }
  }

  res.json({
    caseNumber: caseDef.caseNumber,
    evidence: caseDef.evidence,
    inspectedEvidenceIds: session ? session.inspectedEvidenceIds : [],
  });
});

/**
 * POST /api/ask
 * Sends a player question to a specific witness grounded strictly in established case truth.
 */
gameRouter.post('/ask', askLimiter, async (req: Request, res: Response) => {
  const token = extractSessionToken(req);
  const session = getSession(token);
  if (!session) {
    res.status(401).json({
      error: 'INVALID_SESSION',
      message: 'Active investigation session not found. Please start a new investigation.',
    });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  const witnessId = body?.witnessId;
  if (!isValidWitnessId(witnessId)) {
    res.status(400).json({
      error: 'INVALID_WITNESS',
      message: 'Please select a valid witness (priya, mohan, or rao).',
    });
    return;
  }

  const question = sanitizeQuestion(body?.question);
  if (!question || question.length < 3) {
    res.status(400).json({
      error: 'INVALID_QUESTION',
      message: 'Enter a clear question of at least 3 characters before interviewing the witness.',
    });
    return;
  }

  const now = Date.now();
  if (session.lastAskAt && now - session.lastAskAt < config.askCooldownMs) {
    res.status(429).json({
      error: 'TOO_FAST',
      message: 'Give the witness a moment to finish speaking before asking another question.',
    });
    return;
  }
  session.lastAskAt = now;

  try {
    const caseDef = loadCase0427();
    const priorHistory = session.interrogationHistory[witnessId];
    const result = await interrogateWitness({
      caseDef,
      witnessId,
      question,
      history: priorHistory,
    });

    const timestamp = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

    const detectiveMsg: InterrogationMessage = {
      id: `q-${now}-${Math.random().toString(36).slice(2, 7)}`,
      witnessId,
      sender: 'detective',
      text: question,
      timestamp,
    };

    const witnessMsg: InterrogationMessage = {
      id: `a-${now}-${Math.random().toString(36).slice(2, 7)}`,
      witnessId,
      sender: 'witness',
      text: result.reply,
      timestamp,
      mode: result.aiMode,
    };

    priorHistory.push(detectiveMsg, witnessMsg);
    if (priorHistory.length > 40) {
      session.interrogationHistory[witnessId] = priorHistory.slice(-40);
    }

    res.json({
      witnessId,
      reply: result.reply,
      aiMode: result.aiMode,
      aiNotice: result.notice ?? null,
      history: session.interrogationHistory[witnessId],
    });
  } catch (err) {
    console.error('[POST /api/ask] failed:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: 'INTERROGATION_FAILED',
      message: 'Unable to reach the witness right now. Your transcript is preserved—please try again.',
    });
  }
});

/**
 * POST /api/accuse
 * Validates submitted statement IDs, evaluates against the secret server-side lie_ledger,
 * calculates authoritative backend score, and prevents duplicate scoring.
 */
gameRouter.post('/accuse', accuseLimiter, async (req: Request, res: Response) => {
  const token = extractSessionToken(req);
  const session = getSession(token);
  if (!session) {
    res.status(401).json({
      error: 'INVALID_SESSION',
      message: 'Active investigation session not found. Please start a new investigation.',
    });
    return;
  }

  // Prevent duplicate scoring on repeated submissions.
  if (session.phase === 'accused' || session.phase === 'revealed') {
    if (session.score) {
      res.json({
        phase: session.phase,
        score: {
          ...session.score,
          duplicatePrevented: true,
        },
        aiNotice: 'Your accusation was already locked and scored. Duplicate scoring is disabled.',
      });
      return;
    }
  }

  const body = req.body as Record<string, unknown> | undefined;
  const rawIds = body?.selectedLieIds;
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    res.status(400).json({
      error: 'MISSING_ACCUSATIONS',
      message: 'Select the narrator statements you accuse of being lies before submitting.',
    });
    return;
  }

  const dedupedIds: StatementId[] = [];
  for (const id of rawIds) {
    if (!isValidStatementId(id)) {
      res.status(400).json({
        error: 'INVALID_STATEMENT_ID',
        message: `Invalid statement ID supplied. Expected one of S1 through S6.`,
      });
      return;
    }
    if (!dedupedIds.includes(id)) {
      dedupedIds.push(id);
    }
  }

  if (dedupedIds.length > 3) {
    res.status(400).json({
      error: 'TOO_MANY_ACCUSATIONS',
      message: 'Exactly three lies are hidden in the briefing. Select at most three statements to accuse.',
    });
    return;
  }

  const sanitizedRationales: PlayerAccusationInput['rationaleByStatement'] = {};
  const rawRationales = body?.rationaleByStatement;
  if (rawRationales && typeof rawRationales === 'object' && !Array.isArray(rawRationales)) {
    for (const [key, val] of Object.entries(rawRationales as Record<string, unknown>)) {
      if (!isValidStatementId(key) || !dedupedIds.includes(key) || !val || typeof val !== 'object') {
        continue;
      }
      const entry = val as Record<string, unknown>;
      let evId: EvidenceId | '' = '';
      if (entry.evidenceId !== undefined && entry.evidenceId !== null && entry.evidenceId !== '') {
        if (!isValidEvidenceId(entry.evidenceId)) {
          res.status(400).json({
            error: 'INVALID_EVIDENCE_ID',
            message: 'Invalid evidence ID supplied for supporting proof.',
          });
          return;
        }
        evId = entry.evidenceId;
      }
      const explanation = sanitizeUserText(entry.explanation, config.maxExplanationLength);
      sanitizedRationales[key] = {
        evidenceId: evId,
        explanation,
      };
    }
  }

  const accusationInput: PlayerAccusationInput = {
    selectedLieIds: dedupedIds,
    rationaleByStatement: sanitizedRationales,
    generalNote: sanitizeUserText(body?.generalNote, config.maxGeneralNoteLength),
  };

  try {
    const caseDef = loadCase0427();
    const { score, notice } = await evaluateAccusation({
      session,
      caseDef,
      input: accusationInput,
    });

    session.submittedAccusation = accusationInput;
    session.score = score;
    session.phase = 'accused';

    res.json({
      phase: session.phase,
      score,
      aiNotice: notice ?? null,
    });
  } catch (err) {
    console.error('[POST /api/accuse] failed:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: 'ACCUSATION_FAILED',
      message: 'Failed to evaluate your accusation. Please try again.',
    });
  }
});

/**
 * POST /api/reveal
 * Releases the secret lie_ledger, full evidence breakdown, and narrator's confession.
 * Strictly blocked until after the accusation stage has completed.
 */
gameRouter.post('/reveal', revealLimiter, async (req: Request, res: Response) => {
  const token = extractSessionToken(req);
  const session = getSession(token);
  if (!session) {
    res.status(401).json({
      error: 'INVALID_SESSION',
      message: 'Active investigation session not found. Please start a new investigation.',
    });
    return;
  }

  if (session.phase === 'investigating' || !session.score) {
    res.status(403).json({
      error: 'ACCUSATION_REQUIRED',
      message: 'Submit your formal accusation before unlocking the secret ledger and confession.',
    });
    return;
  }

  if (session.revealedPayload) {
    res.json(session.revealedPayload);
    return;
  }

  try {
    const caseDef = loadCase0427();
    const selectedSet = new Set<StatementId>(session.submittedAccusation?.selectedLieIds ?? []);
    const evalById = new Map(session.score.statementEvaluations.map((ev) => [ev.statementId, ev]));

    const { confession, aiMode } = await generateNarratorConfession(
      caseDef,
      session.lieLedger,
      session.score.liesIdentified,
      session.score.totalScore,
    );

    const payload: RevealPayload = {
      caseNumber: caseDef.caseNumber,
      caseTitle: caseDef.caseTitle,
      score: session.score,
      culprit: {
        name: 'Mohan Sharma',
        role: 'Household Cook',
        motive: 'Confronted by Devraj Malhotra over missing estate ledger folios and a drafted letter of dismissal.',
      },
      establishedTruth: caseDef.establishedTruth,
      lieLedger: session.lieLedger.map((entry) => {
        const evalItem = evalById.get(entry.statementId);
        return {
          ...entry,
          playerCaughtLie: selectedSet.has(entry.statementId),
          evidenceBonusEarned: Boolean(evalItem?.evidenceBonusAwarded),
        };
      }),
      trueStatements: session.statements
        .filter((s) => !s.isLie)
        .sort((a, b) => a.order - b.order)
        .map((s) => ({
          statementId: s.id,
          text: s.text,
          verificationNote: s.explanation,
          playerMarkedTrue: !selectedSet.has(s.id),
        })),
      confession,
      caseResolutionSummary: caseDef.caseResolutionSummary,
      aiMode,
    };

    session.revealedPayload = payload;
    session.phase = 'revealed';

    res.json(payload);
  } catch (err) {
    console.error('[POST /api/reveal] failed:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: 'REVEAL_FAILED',
      message: 'Unable to unseal the confession right now. Please try again.',
    });
  }
});
