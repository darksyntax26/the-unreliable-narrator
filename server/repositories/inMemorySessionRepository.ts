import type { GameSession, InterrogationMessage, WitnessId } from '../types.js';
import {
  hashSessionId,
  type PersistedTurnRecord,
  type RewardClaimAttemptResult,
  type SessionRepository,
} from './sessionRepository.js';

interface StoredSessionRecord {
  session: GameSession;
  expiresAtMs: number;
  updatedAtMs: number;
  rewardClaimedAt: string | null;
  turnsByWitness: Map<WitnessId, PersistedTurnRecord[]>;
}

const API_HISTORY_WINDOW = 40;

/**
 * In-memory SessionRepository preserving exact interface parity for JSON-mode
 * fallback and isolated unit tests.
 */
export class InMemorySessionRepository implements SessionRepository {
  public readonly provider = 'memory' as const;
  private readonly maxSessions: number;
  private readonly records = new Map<string, StoredSessionRecord>();

  constructor(maxSessions = 500) {
    this.maxSessions = maxSessions;
  }

  private pruneSync(nowMs: number): number {
    let removed = 0;
    for (const [key, rec] of this.records.entries()) {
      if (nowMs >= rec.expiresAtMs) {
        this.records.delete(key);
        removed += 1;
      }
    }
    if (this.records.size > this.maxSessions) {
      const sorted = Array.from(this.records.entries()).sort(
        (a, b) => a[1].updatedAtMs - b[1].updatedAtMs,
      );
      const excess = this.records.size - this.maxSessions;
      for (let i = 0; i < excess; i += 1) {
        this.records.delete(sorted[i][0]);
        removed += 1;
      }
    }
    return removed;
  }

  private hydrate(rec: StoredSessionRecord, rawSessionId?: string): GameSession {
    const cloned = structuredClone(rec.session);
    cloned.sessionId = rawSessionId ?? '';
    const history: Record<WitnessId, InterrogationMessage[]> = {};
    for (const [wId, turns] of rec.turnsByWitness.entries()) {
      history[wId] = turns.slice(-API_HISTORY_WINDOW).map((t) => ({
        id: t.id,
        witnessId: t.witnessId,
        sender: t.sender,
        text: t.text,
        timestamp: t.timestamp,
        ...(t.mode ? { mode: t.mode } : {}),
        ...(t.pressured ? { pressured: true } : {}),
        confrontedEvidenceId: t.confrontedEvidenceId ?? null,
        confrontedEvidenceLabel: t.confrontedEvidenceLabel ?? null,
      }));
    }
    cloned.interrogationHistory = history;
    return cloned;
  }

  async create(session: GameSession, ttlMs: number): Promise<void> {
    const nowMs = Date.now();
    this.pruneSync(nowMs);
    const key = hashSessionId(session.sessionId);
    const stored = structuredClone(session);
    stored.sessionId = '';
    stored.interrogationHistory = {};
    this.records.set(key, {
      session: stored,
      expiresAtMs: Date.parse(session.createdAt) + ttlMs,
      updatedAtMs: nowMs,
      rewardClaimedAt: null,
      turnsByWitness: new Map(),
    });
  }

  async findBySessionId(rawSessionId: string): Promise<GameSession | undefined> {
    if (!rawSessionId) return undefined;
    const key = hashSessionId(rawSessionId);
    const rec = this.records.get(key);
    if (!rec) return undefined;
    if (Date.now() >= rec.expiresAtMs) {
      this.records.delete(key);
      return undefined;
    }
    return this.hydrate(rec, rawSessionId);
  }

  async findLatestByOwner(ownerTokenHash: string): Promise<GameSession | undefined> {
    const nowMs = Date.now();
    let best: StoredSessionRecord | undefined;
    for (const rec of this.records.values()) {
      if (rec.expiresAtMs <= nowMs) continue;
      if (rec.session.playerTokenHash !== ownerTokenHash) continue;
      if (!best || rec.updatedAtMs > best.updatedAtMs) {
        best = rec;
      }
    }
    return best ? this.hydrate(best) : undefined;
  }

  async save(session: GameSession, ttlMs: number): Promise<void> {
    const key = hashSessionId(session.sessionId);
    const rec = this.records.get(key);
    if (!rec) return;
    const stored = structuredClone(session);
    stored.sessionId = '';
    stored.interrogationHistory = {};
    rec.session = stored;
    rec.expiresAtMs = Date.parse(session.createdAt) + ttlMs;
    rec.updatedAtMs = Date.now();
  }

  async appendTurns(
    rawSessionId: string,
    witnessId: WitnessId,
    turns: InterrogationMessage[],
  ): Promise<void> {
    const key = hashSessionId(rawSessionId);
    const rec = this.records.get(key);
    if (!rec) return;
    const list = rec.turnsByWitness.get(witnessId) ?? [];
    const nowIso = new Date().toISOString();
    const seen = new Set(list.map((t) => t.id));
    for (const turn of turns) {
      if (seen.has(turn.id)) continue;
      seen.add(turn.id);
      list.push({
        ...structuredClone(turn),
        turnIndex: list.length,
        inputModality: 'text',
        createdAt: nowIso,
      });
    }
    rec.turnsByWitness.set(witnessId, list);
    rec.updatedAtMs = Date.now();
  }

  async listAllTurnsForWitness(
    rawSessionId: string,
    witnessId: WitnessId,
  ): Promise<PersistedTurnRecord[]> {
    const key = hashSessionId(rawSessionId);
    const rec = this.records.get(key);
    if (!rec) return [];
    return structuredClone(rec.turnsByWitness.get(witnessId) ?? []);
  }

  async tryClaimReward(
    rawSessionId: string,
    ownerTokenHash: string,
  ): Promise<RewardClaimAttemptResult> {
    const key = hashSessionId(rawSessionId);
    const rec = this.records.get(key);
    const nowIso = new Date().toISOString();
    if (!rec || rec.session.playerTokenHash !== ownerTokenHash || rec.rewardClaimedAt) {
      return { claimed: false, rewardClaimedAt: rec?.rewardClaimedAt ?? nowIso };
    }
    rec.rewardClaimedAt = nowIso;
    rec.updatedAtMs = Date.now();
    return { claimed: true, rewardClaimedAt: nowIso };
  }

  async isRewardClaimed(rawSessionId: string): Promise<boolean> {
    const rec = this.records.get(hashSessionId(rawSessionId));
    return Boolean(rec?.rewardClaimedAt);
  }

  async pruneExpired(nowMs = Date.now()): Promise<number> {
    return this.pruneSync(nowMs);
  }

  async count(): Promise<number> {
    this.pruneSync(Date.now());
    return this.records.size;
  }

  countActiveByOwner(ownerTokenHash: string, nowMs = Date.now()): number {
    if (!ownerTokenHash) return 0;
    let count = 0;
    for (const rec of this.records.values()) {
      if (rec.expiresAtMs > nowMs && rec.session.playerTokenHash === ownerTokenHash) {
        count += 1;
      }
    }
    return count;
  }

  rebindUnexpiredOwner(
    fromOwnerTokenHash: string,
    toOwnerTokenHash: string,
    nowMs = Date.now(),
  ): { reboundHashes: string[]; previousUpdatedAtMs: Map<string, number> } {
    const reboundHashes: string[] = [];
    const previousUpdatedAtMs = new Map<string, number>();
    if (!fromOwnerTokenHash || !toOwnerTokenHash) {
      return { reboundHashes, previousUpdatedAtMs };
    }
    for (const [key, rec] of this.records.entries()) {
      if (rec.expiresAtMs > nowMs && rec.session.playerTokenHash === fromOwnerTokenHash) {
        previousUpdatedAtMs.set(key, rec.updatedAtMs);
        rec.session.playerTokenHash = toOwnerTokenHash;
        rec.updatedAtMs = nowMs;
        reboundHashes.push(key);
      }
    }
    return { reboundHashes, previousUpdatedAtMs };
  }

  restoreReboundOwner(
    undo: { reboundHashes: string[]; previousUpdatedAtMs: Map<string, number> },
    originalOwnerTokenHash: string,
  ): void {
    for (const key of undo.reboundHashes) {
      const rec = this.records.get(key);
      if (!rec) continue;
      rec.session.playerTokenHash = originalOwnerTokenHash;
      const prevUpdated = undo.previousUpdatedAtMs.get(key);
      if (prevUpdated !== undefined) {
        rec.updatedAtMs = prevUpdated;
      }
    }
  }

  clear(): void {
    this.records.clear();
  }

  sizeSync(): number {
    this.pruneSync(Date.now());
    return this.records.size;
  }
}
