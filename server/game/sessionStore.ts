import crypto from 'node:crypto';
import { config } from '../config.js';
import type { AiMode, GameSession, InternalStatement, SecretLieEntry } from '../types.js';

const sessions = new Map<string, GameSession>();

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    const createdAt = Date.parse(session.createdAt);
    if (Number.isNaN(createdAt) || now - createdAt > config.sessionTtlMs) {
      sessions.delete(id);
    }
  }
  if (sessions.size > config.maxSessions) {
    const entries = Array.from(sessions.entries()).sort(
      (a, b) => Date.parse(a[1].createdAt) - Date.parse(b[1].createdAt),
    );
    const excess = sessions.size - config.maxSessions;
    for (let i = 0; i < excess; i += 1) {
      sessions.delete(entries[i][0]);
    }
  }
}

export function createSession(params: {
  caseNumber: string;
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
  aiModeUsed: AiMode;
  aiNotice?: string;
}): GameSession {
  pruneExpiredSessions();

  const sessionId = crypto.randomBytes(32).toString('hex');
  const session: GameSession = {
    sessionId,
    caseNumber: params.caseNumber,
    createdAt: new Date().toISOString(),
    phase: 'investigating',
    aiModeUsed: params.aiModeUsed,
    aiNotice: params.aiNotice,
    statements: params.statements,
    lieLedger: params.lieLedger,
    interrogationHistory: {
      priya: [],
      mohan: [],
      rao: [],
    },
    inspectedEvidenceIds: [],
  };

  sessions.set(sessionId, session);
  return session;
}

export function getSession(sessionId: string | undefined | null): GameSession | undefined {
  if (!sessionId || typeof sessionId !== 'string') return undefined;
  const session = sessions.get(sessionId);
  if (!session) return undefined;
  if (Date.now() - Date.parse(session.createdAt) > config.sessionTtlMs) {
    sessions.delete(sessionId);
    return undefined;
  }
  return session;
}

export function getActiveSessionCount(): number {
  pruneExpiredSessions();
  return sessions.size;
}
