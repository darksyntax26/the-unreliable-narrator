import crypto from 'node:crypto';
import { config } from '../config.js';
import { InMemorySessionRepository } from '../repositories/inMemorySessionRepository.js';
import type { SessionRepository } from '../repositories/sessionRepository.js';
import type {
  AiMode,
  CaseId,
  GameSession,
  InterrogationMessage,
  InternalStatement,
  SecretLieEntry,
  WitnessId,
} from '../types.js';

let activeSessionRepo: SessionRepository | null = null;

export function setSessionRepository(repo: SessionRepository): void {
  activeSessionRepo = repo;
}

export function peekSessionRepository(): SessionRepository | null {
  return activeSessionRepo;
}

export function resetSessionRepositoryForTest(): void {
  activeSessionRepo = null;
}

export function getSessionRepository(): SessionRepository {
  if (!activeSessionRepo) {
    activeSessionRepo = new InMemorySessionRepository(config.maxSessions);
  }
  return activeSessionRepo;
}

function buildSessionObject(params: {
  caseId: CaseId;
  caseNumber: string;
  witnessIds: WitnessId[];
  playerTokenHash?: string;
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
  aiModeUsed: AiMode;
  aiNotice?: string;
}): GameSession {
  const interrogationHistory: Record<WitnessId, InterrogationMessage[]> = {};
  for (const wId of params.witnessIds) {
    interrogationHistory[wId] = [];
  }

  return {
    sessionId: crypto.randomBytes(32).toString('hex'),
    caseId: params.caseId,
    caseNumber: params.caseNumber,
    playerTokenHash: params.playerTokenHash,
    createdAt: new Date().toISOString(),
    phase: 'investigating',
    aiModeUsed: params.aiModeUsed,
    aiNotice: params.aiNotice,
    statements: params.statements,
    lieLedger: params.lieLedger,
    interrogationHistory,
    inspectedEvidenceIds: [],
    hintsUsed: 0,
    revealedHints: [],
    scannerUsed: false,
    retryUsedCount: 0,
    pressuredWitnessIds: [],
    telemetry: [],
  };
}

export async function createSessionAsync(params: {
  caseId: CaseId;
  caseNumber: string;
  witnessIds: WitnessId[];
  playerTokenHash?: string;
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
  aiModeUsed: AiMode;
  aiNotice?: string;
}): Promise<GameSession> {
  const session = buildSessionObject(params);
  await getSessionRepository().create(session, config.sessionTtlMs);
  return session;
}

export async function getSessionAsync(
  sessionId: string | undefined | null,
): Promise<GameSession | undefined> {
  if (!sessionId || typeof sessionId !== 'string') return undefined;
  return getSessionRepository().findBySessionId(sessionId);
}

export async function findLatestSessionByOwnerAsync(
  ownerTokenHash: string,
): Promise<GameSession | undefined> {
  return getSessionRepository().findLatestByOwner(ownerTokenHash);
}

export async function saveSessionAsync(session: GameSession): Promise<void> {
  await getSessionRepository().save(session, config.sessionTtlMs);
}

export async function appendInterrogationTurnsAsync(
  sessionId: string,
  witnessId: WitnessId,
  turns: InterrogationMessage[],
): Promise<void> {
  await getSessionRepository().appendTurns(sessionId, witnessId, turns);
}

export async function getActiveSessionCountAsync(): Promise<number> {
  return getSessionRepository().count();
}

export function resetSessionsForTest(): void {
  activeSessionRepo?.clear?.();
}

/**
 * Legacy helper retained for direct unit tests operating on the default in-memory repo.
 */
export function createSession(params: {
  caseId: CaseId;
  caseNumber: string;
  witnessIds: WitnessId[];
  playerTokenHash?: string;
  statements: InternalStatement[];
  lieLedger: SecretLieEntry[];
  aiModeUsed: AiMode;
  aiNotice?: string;
}): GameSession {
  const session = buildSessionObject(params);
  const repo = getSessionRepository();
  void repo.create(session, config.sessionTtlMs);
  return session;
}

export function getActiveSessionCount(): number {
  const repo = activeSessionRepo;
  if (!repo || repo.provider !== 'memory') return 0;
  return (repo as InMemorySessionRepository).sizeSync();
}
