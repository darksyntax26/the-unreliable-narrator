import crypto from 'node:crypto';
import type { GameSession, InterrogationMessage, WitnessId } from '../types.js';

export function hashSessionId(rawSessionId: string): string {
  return crypto.createHash('sha256').update(rawSessionId).digest('hex');
}

export interface PersistedTurnRecord extends InterrogationMessage {
  turnIndex: number;
  inputModality?: 'text' | 'voice';
  createdAt: string;
}

export interface RewardClaimAttemptResult {
  claimed: boolean;
  rewardClaimedAt: string;
}

/**
 * Storage-agnostic repository interface for durable investigation sessions.
 *
 * Security invariants:
 * - Raw bearer `sessionId` is never stored at rest — callers pass raw ID or hash,
 *   and implementations key strictly on `SHA-256(sessionId)`.
 * - `lie_ledger_json` stays strictly server-side until post-accusation reveal projection.
 * - `tryClaimReward` executes atomically so duplicate or concurrent reveals cannot double-award.
 */
export interface SessionRepository {
  readonly provider: 'sqlite' | 'memory' | 'postgres';
  create(session: GameSession, ttlMs: number): Promise<void>;
  findBySessionId(rawSessionId: string): Promise<GameSession | undefined>;
  findLatestByOwner(ownerTokenHash: string): Promise<GameSession | undefined>;
  save(session: GameSession, ttlMs: number): Promise<void>;
  appendTurns(
    rawSessionId: string,
    witnessId: WitnessId,
    turns: InterrogationMessage[],
  ): Promise<void>;
  listAllTurnsForWitness(
    rawSessionId: string,
    witnessId: WitnessId,
  ): Promise<PersistedTurnRecord[]>;
  tryClaimReward(rawSessionId: string, ownerTokenHash: string): Promise<RewardClaimAttemptResult>;
  isRewardClaimed(rawSessionId: string): Promise<boolean>;
  pruneExpired(nowMs?: number): Promise<number>;
  count(): Promise<number>;
  clear?(): void;
  close?(): void;
}
