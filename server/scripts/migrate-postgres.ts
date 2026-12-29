import { config } from '../config.js';
import {
  createPostgresPool,
  isPooledNeonConnectionUrl,
  redactDatabaseError,
} from '../repositories/postgresClient.js';
import { runPostgresMigrations } from '../repositories/postgresMigrations.js';

/**
 * Standalone advisory-locked PostgreSQL migration runner for pre-startup CI/CD
 * or manual Neon schema setup. Prefers DIRECT_DATABASE_URL over DATABASE_URL
 * so session-level pg_advisory_lock always executes on a direct connection.
 * Never prints or logs connection strings or credentials.
 */
async function main() {
  const directUrl = config.directDatabaseUrl;
  const runtimeUrl = config.databaseUrl;
  const targetUrl = directUrl || runtimeUrl;
  const envLabel = directUrl ? 'DIRECT_DATABASE_URL' : 'DATABASE_URL';

  if (!targetUrl) {
    console.error(
      'Missing DIRECT_DATABASE_URL / DATABASE_URL. Configure your Neon connection string locally before running migrations.',
    );
    process.exit(1);
  }

  if (!directUrl && isPooledNeonConnectionUrl(targetUrl)) {
    console.warn(
      '[migrate-postgres] Pooled Neon URL detected without DIRECT_DATABASE_URL; prefer the direct (non-pooler) URL for advisory-locked migrations.',
    );
  }

  const pool = await createPostgresPool({
    connectionString: targetUrl,
    max: 1,
    envLabel,
  });

  try {
    const result = await runPostgresMigrations(pool);
    console.log(
      JSON.stringify({
        ok: true,
        appliedVersions: result.appliedVersions,
        skippedVersions: result.skippedVersions,
        currentVersions: result.currentVersions,
      }),
    );
  } catch (err) {
    console.error('[migrate-postgres] failed:', redactDatabaseError(err));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[migrate-postgres] fatal:', redactDatabaseError(err));
  process.exit(1);
});
