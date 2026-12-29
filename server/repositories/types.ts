import type { DbProvider } from '../config.js';
import type { ProfileRepository } from '../game/profileRepository.js';

export type { DbProvider, ProfileRepository };

export interface MigrationReport {
  sourcePath: string;
  sourceFound: boolean;
  profilesScanned: number;
  profilesMigrated: number;
  profilesSkippedExisting: number;
}

export interface ManagedProfileRepository extends ProfileRepository {
  readonly provider: DbProvider;
  ping?: () => Promise<void> | void;
  close?: () => void;
}
