import { config, type DbProvider } from '../config.js';
import { JsonProfileRepository } from '../game/jsonProfileRepository.js';
import type { AccountRepository } from './accountRepository.js';
import { resolveDefaultSqlitePath, resolveLegacyJsonPath } from './createProfileRepository.js';
import { InMemoryAccountRepository } from './inMemoryAccountRepository.js';
import { InMemorySessionRepository } from './inMemorySessionRepository.js';
import type { SessionRepository } from './sessionRepository.js';
import { SqliteAccountRepository } from './sqliteAccountRepository.js';
import { openSqliteDatabase } from './sqliteClient.js';
import { SqliteProfileRepository } from './sqliteProfileRepository.js';
import { SqliteSessionRepository } from './sqliteSessionRepository.js';
import type { ManagedProfileRepository } from './types.js';

export interface RepositoryBundle {
  readonly provider: DbProvider;
  readonly profileRepo: ManagedProfileRepository;
  readonly sessionRepo: SessionRepository;
  readonly accountRepo: AccountRepository;
  close(): void;
}

/**
 * Constructs paired profile, session, and account repositories for the configured backend.
 * Under SQLite, all repositories share a single DatabaseSync handle so reward claims,
 * account registration, and guest-to-account migration commit atomically in one transaction.
 */
export function createRepositories(options?: {
  provider?: DbProvider;
  sqlitePath?: string;
  jsonPath?: string;
  maxProfiles?: number;
  maxSessions?: number;
}): RepositoryBundle {
  const provider = options?.provider ?? config.dbProvider;
  const maxProfiles = options?.maxProfiles ?? config.maxProfiles;
  const maxSessions = options?.maxSessions ?? config.maxSessions;

  if (provider === 'postgres') {
    throw new Error(
      'DB_PROVIDER=postgres is reserved for future durable hosting. Use DB_PROVIDER=sqlite for local V3 development or implement Postgres repositories.',
    );
  }

  if (provider === 'json') {
    const jsonRepo = new JsonProfileRepository(options?.jsonPath ?? resolveLegacyJsonPath(), maxProfiles);
    const profileRepo: ManagedProfileRepository = Object.assign(jsonRepo, {
      provider: 'json' as const,
    });
    const sessionRepo = new InMemorySessionRepository(maxSessions);
    const accountRepo = new InMemoryAccountRepository(profileRepo, sessionRepo);
    jsonRepo.setProtectedTokenHashProvider(() => accountRepo.getProtectedOwnerTokenHashes());
    return {
      provider: 'json',
      profileRepo,
      sessionRepo,
      accountRepo,
      close() {
        // nothing to close
      },
    };
  }

  const dbPath = options?.sqlitePath ?? resolveDefaultSqlitePath();
  const sharedDb = openSqliteDatabase(dbPath);
  const profileRepo = new SqliteProfileRepository(dbPath, maxProfiles, sharedDb);
  const sessionRepo = new SqliteSessionRepository({ dbPath, db: sharedDb, maxSessions });
  const accountRepo = new SqliteAccountRepository(sharedDb, profileRepo);
  let closed = false;

  return {
    provider: 'sqlite',
    profileRepo,
    sessionRepo,
    accountRepo,
    close() {
      if (closed) return;
      closed = true;
      sharedDb.close();
    },
  };
}
