import type { PlayerProfile } from '../types.js';

/**
 * Storage-agnostic repository interface for player progression profiles.
 *
 * LOCAL DEVELOPMENT:
 *   Backed by JsonProfileRepository (serialized, atomic JSON file writes).
 *
 * FUTURE CLOUD RUN DEPLOYMENT:
 *   Cloud Run's local container filesystem is EPHEMERAL even with --max-instances=1
 *   (scale-to-zero, restarts, and new revisions wipe local disk). Before deploying
 *   V2 progression durably to Cloud Run, implement this interface with a persistent
 *   backend such as Firestore, Cloud SQL (PostgreSQL), or a GCS-backed repository.
 */
export interface ProfileRepository {
  findByTokenHash(tokenHash: string): Promise<PlayerProfile | undefined>;
  getOrCreateByTokenHash(
    tokenHash: string,
    factory: () => PlayerProfile,
  ): Promise<PlayerProfile>;
  withProfileLock<T>(
    tokenHash: string,
    factory: () => PlayerProfile,
    mutator: (profile: PlayerProfile) => Promise<{ result: T; persist: boolean }> | { result: T; persist: boolean },
  ): Promise<T>;
  count(): Promise<number>;
}
