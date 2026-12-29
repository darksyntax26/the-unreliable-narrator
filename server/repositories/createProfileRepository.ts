import path from 'node:path';
import { config, type DbProvider } from '../config.js';
import { JsonProfileRepository } from '../game/jsonProfileRepository.js';
import { SqliteProfileRepository } from './sqliteProfileRepository.js';
import type { ManagedProfileRepository } from './types.js';

export function resolveDefaultSqlitePath(): string {
  return config.sqlitePath || path.join(config.dataDir, 'unreliable_narrator.sqlite');
}

export function resolveLegacyJsonPath(): string {
  return path.join(config.dataDir, 'profiles.json');
}

export function createProfileRepository(options?: {
  provider?: DbProvider;
  sqlitePath?: string;
  jsonPath?: string;
  maxProfiles?: number;
}): ManagedProfileRepository {
  const provider = options?.provider ?? config.dbProvider;
  const maxProfiles = options?.maxProfiles ?? config.maxProfiles;

  if (provider === 'postgres') {
    throw new Error(
      'DB_PROVIDER=postgres is reserved for future durable hosting. Use DB_PROVIDER=sqlite for local V3 development or implement PostgresProfileRepository against the ProfileRepository interface.',
    );
  }

  if (provider === 'json') {
    const jsonRepo = new JsonProfileRepository(options?.jsonPath ?? resolveLegacyJsonPath(), maxProfiles);
    return Object.assign(jsonRepo, { provider: 'json' as const });
  }

  return new SqliteProfileRepository(options?.sqlitePath ?? resolveDefaultSqlitePath(), maxProfiles);
}
