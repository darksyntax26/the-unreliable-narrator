import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayerProfile } from '../types.js';
import type { ProfileRepository } from './profileRepository.js';

interface ProfilesDiskFormat {
  version: 2;
  profiles: Record<string, PlayerProfile>;
}

/**
 * Concurrency-safe, atomic local JSON ProfileRepository for local V2 development.
 *
 * Guarantees:
 * - Every read-modify-write cycle is serialized through an async mutex queue so
 *   concurrent HTTP requests cannot cause lost updates.
 * - Disk writes flush to a unique temp file with fsync before atomic renameSync,
 *   preventing half-written/corrupted JSON files.
 * - Not intended for durable Cloud Run storage (container disk is ephemeral).
 */
export class JsonProfileRepository implements ProfileRepository {
  private readonly filePath: string;
  private readonly maxProfiles: number;
  private protectedTokenHashProvider?: () => ReadonlySet<string>;
  private queue: Promise<void> = Promise.resolve();

  constructor(filePath: string, maxProfiles = 2000) {
    this.filePath = filePath;
    this.maxProfiles = maxProfiles;
  }

  /**
   * Optional provider returning owner token hashes that must never be evicted
   * by automatic guest profile pruning (wired to InMemoryAccountRepository in JSON mode).
   */
  setProtectedTokenHashProvider(provider?: () => ReadonlySet<string>): void {
    this.protectedTokenHashProvider = provider;
  }

  private runSerialized<T>(operation: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(
      () => operation(),
      () => operation(),
    );
    // Keep the queue alive regardless of whether an individual operation rejected.
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private ensureParentDir(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  private readAllFromDisk(): Record<string, PlayerProfile> {
    if (!fs.existsSync(this.filePath)) {
      return {};
    }
    const raw = fs.readFileSync(this.filePath, 'utf-8').trim();
    if (!raw) return {};

    try {
      const parsed = JSON.parse(raw) as Partial<ProfilesDiskFormat>;
      if (parsed && typeof parsed === 'object' && parsed.profiles && typeof parsed.profiles === 'object') {
        return { ...parsed.profiles };
      }
      return {};
    } catch {
      console.error('[JsonProfileRepository] Corrupted profiles store detected; backing up and starting clean.');
      try {
        const backupPath = `${this.filePath}.corrupt.${Date.now()}`;
        fs.copyFileSync(this.filePath, backupPath);
      } catch {
        // best-effort backup
      }
      return {};
    }
  }

  private pruneIfNeeded(
    profiles: Record<string, PlayerProfile>,
    protectedTokenHash?: string,
  ): void {
    const keys = Object.keys(profiles);
    const excess = keys.length - this.maxProfiles;
    if (excess <= 0) return;

    const protectedHashes = this.protectedTokenHashProvider?.();
    const eligible = keys
      .filter((key) => key !== protectedTokenHash && !protectedHashes?.has(key))
      .sort(
        (a, b) => Date.parse(profiles[a].updatedAt) - Date.parse(profiles[b].updatedAt),
      );
    const toDelete = Math.min(excess, eligible.length);
    for (let i = 0; i < toDelete; i += 1) {
      delete profiles[eligible[i]];
    }
  }

  private writeAllAtomically(
    profiles: Record<string, PlayerProfile>,
    protectedTokenHash?: string,
  ): void {
    this.ensureParentDir();
    this.pruneIfNeeded(profiles, protectedTokenHash);

    const payload: ProfilesDiskFormat = {
      version: 2,
      profiles,
    };
    const serialized = JSON.stringify(payload, null, 2);
    const tmpPath = `${this.filePath}.tmp.${process.pid}.${crypto.randomUUID()}`;

    let fd: number | null = null;
    try {
      fd = fs.openSync(tmpPath, 'w', 0o600);
      fs.writeFileSync(fd, serialized, 'utf-8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  async findByTokenHash(tokenHash: string): Promise<PlayerProfile | undefined> {
    return this.runSerialized(() => {
      const profiles = this.readAllFromDisk();
      const found = profiles[tokenHash];
      return found ? structuredClone(found) : undefined;
    });
  }

  async getOrCreateByTokenHash(
    tokenHash: string,
    factory: () => PlayerProfile,
  ): Promise<PlayerProfile> {
    return this.runSerialized(() => {
      const profiles = this.readAllFromDisk();
      const existing = profiles[tokenHash];
      if (existing) {
        return structuredClone(existing);
      }
      const created = factory();
      profiles[tokenHash] = created;
      this.writeAllAtomically(profiles, tokenHash);
      return structuredClone(created);
    });
  }

  async withProfileLock<T>(
    tokenHash: string,
    factory: () => PlayerProfile,
    mutator: (profile: PlayerProfile) => Promise<{ result: T; persist: boolean }> | { result: T; persist: boolean },
  ): Promise<T> {
    return this.runSerialized(async () => {
      const profiles = this.readAllFromDisk();
      const current = profiles[tokenHash] ? structuredClone(profiles[tokenHash]) : factory();
      const existed = Boolean(profiles[tokenHash]);

      const { result, persist } = await mutator(current);
      if (persist || !existed) {
        current.updatedAt = new Date().toISOString();
        profiles[tokenHash] = current;
        this.writeAllAtomically(profiles, tokenHash);
      }
      return result;
    });
  }

  async count(): Promise<number> {
    return this.runSerialized(() => {
      const profiles = this.readAllFromDisk();
      return Object.keys(profiles).length;
    });
  }
}
