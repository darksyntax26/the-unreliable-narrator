import fs from 'node:fs';
import type { PlayerProfile } from '../types.js';
import type { SqliteProfileRepository } from './sqliteProfileRepository.js';
import type { MigrationReport } from './types.js';

interface LegacyProfilesDiskFormat {
  version?: number;
  profiles?: Record<string, PlayerProfile>;
}

/**
 * Strictly read-only import of V2.2 `profiles.json` into SQLite.
 * Never modifies, truncates, or deletes the source JSON file.
 */
export async function migrateJsonProfilesToSqlite(
  jsonPath: string,
  targetRepo: SqliteProfileRepository,
): Promise<MigrationReport> {
  if (!fs.existsSync(jsonPath)) {
    return {
      sourcePath: jsonPath,
      sourceFound: false,
      profilesScanned: 0,
      profilesMigrated: 0,
      profilesSkippedExisting: 0,
    };
  }

  const raw = fs.readFileSync(jsonPath, 'utf-8').trim();
  if (!raw) {
    return {
      sourcePath: jsonPath,
      sourceFound: true,
      profilesScanned: 0,
      profilesMigrated: 0,
      profilesSkippedExisting: 0,
    };
  }

  const parsed = JSON.parse(raw) as LegacyProfilesDiskFormat;
  const profiles =
    parsed && typeof parsed === 'object' && parsed.profiles && typeof parsed.profiles === 'object'
      ? Object.values(parsed.profiles)
      : [];

  let profilesMigrated = 0;
  let profilesSkippedExisting = 0;

  for (const profile of profiles) {
    if (!profile || typeof profile.tokenHash !== 'string' || !profile.tokenHash.trim()) {
      continue;
    }
    const inserted = await targetRepo.insertIfAbsent(profile);
    if (inserted) {
      profilesMigrated += 1;
    } else {
      profilesSkippedExisting += 1;
    }
  }

  return {
    sourcePath: jsonPath,
    sourceFound: true,
    profilesScanned: profiles.length,
    profilesMigrated,
    profilesSkippedExisting,
  };
}
