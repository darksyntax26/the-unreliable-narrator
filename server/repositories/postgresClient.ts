import { config, validatePostgresConfig } from '../config.js';

export interface PgQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number | null;
}

export interface PgClientLike {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<PgQueryResult<Row>>;
  release(err?: Error | boolean): void;
}

export interface PgPoolLike {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<PgQueryResult<Row>>;
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
  on?(event: 'error', listener: (err: Error) => void): void;
}

export interface PgPoolConfig {
  connectionString: string;
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  query_timeout?: number;
  ssl?: false | { rejectUnauthorized: boolean };
}

export interface PgErrorLike {
  code?: string;
  constraint?: string;
  message?: string;
}

export function isNeonConnectionUrl(connectionString: string): boolean {
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return host.endsWith('.neon.tech') || host.includes('.neon.');
  } catch {
    return false;
  }
}

export function isPooledNeonConnectionUrl(connectionString: string): boolean {
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return host.includes('-pooler.');
  } catch {
    return false;
  }
}

/**
 * Redacts connection strings, passwords, and bearer tokens from database error text
 * before any log or diagnostic emission.
 */
export function redactDatabaseError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown database error');
  let out = raw;
  for (const secretUrl of [config.databaseUrl, config.directDatabaseUrl]) {
    if (secretUrl && secretUrl.length >= 6) {
      out = out.split(secretUrl).join('[redacted-database-url]');
    }
  }
  return out
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[redacted]')
    .replace(/(password\s*[=:]\s*)[^\s&,;]+/gi, '$1[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted-token]')
    .slice(0, 320);
}

export function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const code = (err as PgErrorLike).code;
  return typeof code === 'string' ? code : undefined;
}

export function getPgErrorConstraint(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const constraint = (err as PgErrorLike).constraint;
  return typeof constraint === 'string' ? constraint : undefined;
}

export function resolvePostgresSslOption(options?: {
  sslMode?: string;
  rejectUnauthorized?: boolean;
  nodeEnv?: string;
  connectionString?: string;
}): false | { rejectUnauthorized: boolean } {
  const mode = (options?.sslMode ?? config.dbSslMode).trim().toLowerCase();
  if (mode === 'disable' || mode === 'off' || mode === 'false') {
    return false;
  }
  const rejectUnauthorized =
    options?.rejectUnauthorized ?? config.dbSslRejectUnauthorized;
  if (mode === 'require' || mode === 'verify-full' || mode === 'verify-ca' || mode === 'true') {
    return { rejectUnauthorized };
  }

  // Auto-enable TLS for Neon endpoints or URLs carrying sslmode=require/verify-* even in local dev.
  const conn = (options?.connectionString ?? '').trim();
  if (conn) {
    if (isNeonConnectionUrl(conn)) {
      return { rejectUnauthorized };
    }
    try {
      const urlSslMode = new URL(conn).searchParams.get('sslmode')?.trim().toLowerCase() ?? '';
      if (urlSslMode === 'require' || urlSslMode === 'verify-full' || urlSslMode === 'verify-ca') {
        return { rejectUnauthorized };
      }
      if (urlSslMode === 'disable') {
        return false;
      }
    } catch {
      // invalid URL handled elsewhere
    }
  }

  // Auto default: require TLS in production (Cloud Run / managed Postgres); off in local dev unless requested.
  const env = options?.nodeEnv ?? config.nodeEnv;
  return env === 'production' ? { rejectUnauthorized } : false;
}

export function buildPgPoolConfig(overrides?: {
  connectionString?: string;
  max?: number;
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  queryTimeoutMillis?: number;
  sslMode?: string;
  rejectUnauthorized?: boolean;
  nodeEnv?: string;
  envLabel?: string;
}): PgPoolConfig {
  const connectionString = (overrides?.connectionString ?? config.databaseUrl).trim();
  validatePostgresConfig(connectionString, overrides?.envLabel ?? 'DATABASE_URL');

  const max = Math.max(1, Math.min(20, overrides?.max ?? config.dbPoolMax));
  const connectionTimeoutMillis = Math.max(
    1000,
    Math.min(30_000, overrides?.connectionTimeoutMillis ?? config.dbConnectTimeoutMs),
  );
  const idleTimeoutMillis = Math.max(
    1000,
    Math.min(300_000, overrides?.idleTimeoutMillis ?? config.dbIdleTimeoutMs),
  );
  const queryTimeoutMillis = Math.max(
    1000,
    Math.min(60_000, overrides?.queryTimeoutMillis ?? config.dbQueryTimeoutMs),
  );

  return {
    connectionString,
    max,
    connectionTimeoutMillis,
    idleTimeoutMillis,
    query_timeout: queryTimeoutMillis,
    ssl: resolvePostgresSslOption({
      sslMode: overrides?.sslMode,
      rejectUnauthorized: overrides?.rejectUnauthorized,
      nodeEnv: overrides?.nodeEnv,
      connectionString,
    }),
  };
}

/**
 * Dynamically imports the `pg` driver ONLY when `DB_PROVIDER=postgres` is selected.
 * Keeps SQLite and JSON modes zero-dependency when Postgres is unused.
 */
export async function createPostgresPool(options?: {
  connectionString?: string;
  max?: number;
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  queryTimeoutMillis?: number;
  sslMode?: string;
  rejectUnauthorized?: boolean;
  envLabel?: string;
  poolFactory?: (poolConfig: PgPoolConfig) => PgPoolLike;
}): Promise<PgPoolLike> {
  const poolConfig = buildPgPoolConfig(options);

  let pool: PgPoolLike;
  if (options?.poolFactory) {
    pool = options.poolFactory(poolConfig);
  } else {
    const driverName = 'pg';
    let pgModule: { Pool?: new (cfg: PgPoolConfig) => PgPoolLike; default?: { Pool?: new (cfg: PgPoolConfig) => PgPoolLike } };
    try {
      pgModule = (await import(driverName)) as typeof pgModule;
    } catch {
      throw new Error(
        'PostgreSQL driver package "pg" is not installed. Approve installing "pg" (and "@types/pg" for development) before running with DB_PROVIDER=postgres.',
      );
    }
    const PoolCtor = pgModule.Pool ?? pgModule.default?.Pool;
    if (!PoolCtor) {
      throw new Error('Loaded "pg" module did not expose a Pool constructor.');
    }
    pool = new PoolCtor(poolConfig);
  }

  // Prevent unhandled pool-level idle client errors from crashing the Node process.
  pool.on?.('error', (err) => {
    console.error('[postgres pool error]', redactDatabaseError(err));
  });

  return pool;
}

export async function pingPostgresPool(pool: PgPoolLike): Promise<void> {
  await pool.query('SELECT 1 AS ok');
}

export async function withPostgresTransaction<T>(
  pool: PgPoolLike,
  fn: (client: PgClientLike) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let txOpen = false;
  let brokenConnection = false;
  try {
    await client.query('BEGIN');
    txOpen = true;
    const result = await fn(client);
    await client.query('COMMIT');
    txOpen = false;
    return result;
  } catch (err) {
    if (txOpen) {
      try {
        await client.query('ROLLBACK');
      } catch {
        brokenConnection = true;
      }
    }
    throw err;
  } finally {
    client.release(brokenConnection);
  }
}
