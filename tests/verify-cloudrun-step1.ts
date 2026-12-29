import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';
import { resetCaseCacheForTest } from '../server/game/caseLoader.js';
import {
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../server/game/profileStore.js';
import {
  resetSessionRepositoryForTest,
  setSessionRepository,
} from '../server/game/sessionStore.js';
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  createGracefulShutdown,
} from '../server/lifecycle/gracefulShutdown.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import {
  createInProcessRequest,
  createIsolatedApp,
  withIsolatedTestEnv,
} from './helpers/testEnv.js';

async function runCloudRunStep1Verification() {
  const realRuntimeProfiles = path.resolve(
    process.cwd(),
    'server',
    'data',
    'runtime',
    'profiles.json',
  );
  const realHashBefore = fs.existsSync(realRuntimeProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
    : null;

  try {
    // ------------------------------------------------------------------
    // 1. Dockerfile & package.json contract checks
    // ------------------------------------------------------------------
    const dockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf-8');
    const fromLines = dockerfile
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('FROM '));
    assert.equal(fromLines.length, 2, 'Dockerfile should have builder and runner stages');
    for (const line of fromLines) {
      assert.ok(line.startsWith('FROM node:24-alpine'), `Stage must pin node:24-alpine: ${line}`);
    }
    const mkdirIdx = dockerfile.indexOf('mkdir -p /app/server/data/runtime');
    const chownIdx = dockerfile.indexOf('chown node:node /app/server/data/runtime');
    const chmodIdx = dockerfile.indexOf('chmod 700 /app/server/data/runtime');
    const userNodeIdx = dockerfile.indexOf('USER node');
    assert.ok(mkdirIdx > 0 && chownIdx > mkdirIdx && chmodIdx > chownIdx && userNodeIdx > chmodIdx,
      'Runtime dir must be created, owned by node:node, and chmod 700 before USER node');
    assert.ok(dockerfile.includes('/api/ready'), 'Dockerfile HEALTHCHECK should hit /api/ready');

    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')) as {
      engines?: { node?: string };
      scripts?: Record<string, string>;
    };
    assert.equal(pkg.engines?.node, '>=22.13.0');
    assert.ok(pkg.scripts?.build?.includes('dist/provision-admin.js'));
    assert.equal(pkg.scripts?.['auth:provision-admin:prod'], 'node dist/provision-admin.js');

    // ------------------------------------------------------------------
    // 2. GET /api/ready (healthy, stale cookie, DB down, missing cases)
    // ------------------------------------------------------------------
    await withIsolatedTestEnv({ provider: 'sqlite' }, async (ctx) => {
      const okRes = await ctx.request('/api/ready');
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('cache-control'), 'no-store');
      const okBody = (await okRes.json()) as {
        ok: boolean;
        ready: boolean;
        dbProvider: string;
        sessionProvider: string;
        loadedCases: number;
        checks: { database: boolean; cases: boolean };
      };
      assert.equal(okBody.ok, true);
      assert.equal(okBody.ready, true);
      assert.equal(okBody.dbProvider, 'sqlite');
      assert.equal(okBody.sessionProvider, 'sqlite');
      assert.equal(okBody.loadedCases, 7);
      assert.deepEqual(okBody.checks, { database: true, cases: true });

      // Stale/malformed auth cookie must never fail readiness probe
      const staleRes = await ctx.request('/api/ready', {
        headers: { Cookie: `${config.authCookieName}=invalid-token` },
      });
      assert.equal(staleRes.status, 200);

      // Missing campaign case files -> 503 with cases:false
      const origCwd = process.cwd();
      const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-ready-empty-'));
      try {
        process.chdir(emptyDir);
        resetCaseCacheForTest();
        const casesDownRes = await ctx.request('/api/ready');
        assert.equal(casesDownRes.status, 503);
        const casesDownBody = (await casesDownRes.json()) as {
          ok: boolean;
          ready: boolean;
          checks: { database: boolean; cases: boolean };
        };
        assert.equal(casesDownBody.ok, false);
        assert.equal(casesDownBody.ready, false);
        assert.deepEqual(casesDownBody.checks, { database: true, cases: false });
      } finally {
        process.chdir(origCwd);
        resetCaseCacheForTest();
        fs.rmSync(emptyDir, { recursive: true, force: true });
      }

      // Database ping error -> 503 with database:false and ZERO leaked path/details
      const managedRepo = ctx.repo as unknown as { ping?: () => Promise<void> };
      const origPing = managedRepo.ping?.bind(managedRepo);
      managedRepo.ping = async () => {
        throw new Error('SQLITE_CANTOPEN /secret/internal/path/unreliable.sqlite');
      };
      try {
        const dbErrRes = await ctx.request('/api/ready');
        assert.equal(dbErrRes.status, 503);
        const rawText = await dbErrRes.text();
        assert.ok(!rawText.includes('/secret/internal/path'), 'Must not leak DB path in /api/ready');
        const parsed = JSON.parse(rawText) as {
          ok: boolean;
          ready: boolean;
          checks: { database: boolean; cases: boolean };
        };
        assert.equal(parsed.ok, false);
        assert.equal(parsed.ready, false);
        assert.deepEqual(parsed.checks, { database: false, cases: true });
      } finally {
        managedRepo.ping = origPing;
      }
    });

    // Real closed SQLite handle returns 503 database:false
    const closedTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-ready-closed-'));
    const closedBundle = createRepositories({
      provider: 'sqlite',
      sqlitePath: path.join(closedTmpDir, 'closed.sqlite'),
    });
    try {
      setProfileRepository(closedBundle.profileRepo);
      setSessionRepository(closedBundle.sessionRepo);
      const closedReq = createInProcessRequest(createIsolatedApp());
      assert.equal((await closedReq('/api/ready')).status, 200);
      closedBundle.close();
      const afterClose = await closedReq('/api/ready');
      assert.equal(afterClose.status, 503);
      assert.deepEqual(
        ((await afterClose.json()) as { checks: { database: boolean; cases: boolean } }).checks,
        { database: false, cases: true },
      );
    } finally {
      resetProfileRepositoryForTest();
      resetSessionRepositoryForTest();
      closedBundle.close();
      fs.rmSync(closedTmpDir, { recursive: true, force: true });
    }

    // JSON mode readiness check
    await withIsolatedTestEnv({ provider: 'json' }, async (ctx) => {
      const jsonReady = await ctx.request('/api/ready');
      assert.equal(jsonReady.status, 200);
      assert.equal(((await jsonReady.json()) as { ready: boolean }).ready, true);
    });

    // ------------------------------------------------------------------
    // 3. Graceful shutdown (8s default, forced close, idempotency)
    // ------------------------------------------------------------------
    assert.equal(DEFAULT_SHUTDOWN_TIMEOUT_MS, 8000);
    const quietLogger = { log() {}, error() {} };

    // Normal close
    let normalIdle = 0;
    let normalAll = 0;
    let normalCleanup = 0;
    let normalExit: number | null = null;
    const normalShutdown = createGracefulShutdown({
      server: {
        close(cb) {
          setTimeout(() => cb(), 5);
        },
        closeIdleConnections() {
          normalIdle += 1;
        },
        closeAllConnections() {
          normalAll += 1;
        },
      },
      onCleanup() {
        normalCleanup += 1;
      },
      timeoutMs: 500,
      onExit(code) {
        normalExit = code;
      },
      logger: quietLogger,
    });
    const [r1, r2] = await Promise.all([normalShutdown('SIGTERM'), normalShutdown('SIGINT')]);
    assert.equal(r1, 0);
    assert.equal(r2, 0);
    assert.equal(normalExit, 0);
    assert.equal(normalIdle, 1);
    assert.equal(normalAll, 0);
    assert.equal(normalCleanup, 1);

    // Hung keep-alive connection triggers forced closeAllConnections()
    let hungAll = 0;
    let hungCleanup = 0;
    let hungExit: number | null = null;
    const hungShutdown = createGracefulShutdown({
      server: {
        close() {
          // intentionally never calls callback
        },
        closeIdleConnections() {},
        closeAllConnections() {
          hungAll += 1;
        },
      },
      onCleanup() {
        hungCleanup += 1;
      },
      timeoutMs: 60,
      onExit(code) {
        hungExit = code;
      },
      logger: quietLogger,
    });
    const hungCode = await hungShutdown('SIGTERM');
    assert.equal(hungCode, 1);
    assert.equal(hungExit, 1);
    assert.equal(hungAll, 1);
    assert.equal(hungCleanup, 1);

    // Cleanup failure returns exit code 1
    let failExit: number | null = null;
    const failShutdown = createGracefulShutdown({
      server: {
        close(cb) {
          cb();
        },
      },
      onCleanup() {
        throw new Error('cleanup failed');
      },
      timeoutMs: 200,
      onExit(code) {
        failExit = code;
      },
      logger: quietLogger,
    });
    assert.equal(await failShutdown('SIGTERM'), 1);
    assert.equal(failExit, 1);

    // ------------------------------------------------------------------
    // 4. Compiled dist/provision-admin.js runs via plain `node` (no tsx)
    // ------------------------------------------------------------------
    const distCliPath = path.resolve(process.cwd(), 'dist', 'provision-admin.js');
    assert.ok(fs.existsSync(distCliPath), 'dist/provision-admin.js must exist after npm run build');
    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-prod-cli-'));
    const cliDbPath = path.join(cliDir, 'prod-cli.sqlite');
    const baseEnv = {
      ...process.env,
      DB_PROVIDER: 'sqlite',
      SQLITE_PATH: cliDbPath,
      DATA_DIR: cliDir,
      GEMINI_API_KEY: '',
    };
    try {
      const argFail = spawnSync(process.execPath, [distCliPath, 'a@b.com', 'AdminSecretPass12!'], {
        env: baseEnv,
        encoding: 'utf-8',
      });
      assert.notEqual(argFail.status, 0);

      const jsonFail = spawnSync(process.execPath, [distCliPath], {
        env: {
          ...baseEnv,
          DB_PROVIDER: 'json',
          ADMIN_EMAIL: 'prodadmin@example.com',
          ADMIN_PASSWORD: 'AdminSecretPass12!',
        },
        encoding: 'utf-8',
      });
      assert.notEqual(jsonFail.status, 0);

      const okRun = spawnSync(process.execPath, [distCliPath], {
        env: {
          ...baseEnv,
          ADMIN_EMAIL: 'prodadmin@example.com',
          ADMIN_DISPLAY_NAME: 'Prod Admin',
          ADMIN_PASSWORD: 'AdminSecretPass12!',
        },
        encoding: 'utf-8',
      });
      assert.equal(okRun.status, 0, `dist/provision-admin.js failed: ${okRun.stderr}`);
      assert.ok(!okRun.stdout.includes('AdminSecretPass12!'));
      assert.ok(!okRun.stdout.includes('scrypt$'));
      const lastLine =
        okRun.stdout
          .trim()
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .pop() ?? '';
      const out = JSON.parse(lastLine) as { ok: boolean; email: string; role: string };
      assert.equal(out.ok, true);
      assert.equal(out.email, 'prodadmin@example.com');
      assert.equal(out.role, 'admin');

      const dupFail = spawnSync(process.execPath, [distCliPath], {
        env: {
          ...baseEnv,
          ADMIN_EMAIL: 'prodadmin@example.com',
          ADMIN_PASSWORD: 'AdminSecretPass12!',
        },
        encoding: 'utf-8',
      });
      assert.notEqual(dupFail.status, 0);
    } finally {
      fs.rmSync(cliDir, { recursive: true, force: true });
    }

    console.log('CLOUD RUN DEPLOYMENT HARDENING STEP 1 VERIFICATION PASSED');
  } finally {
    const realHashAfter = fs.existsSync(realRuntimeProfiles)
      ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
      : null;
    assert.equal(
      realHashAfter,
      realHashBefore,
      'Real server/data/runtime/profiles.json must remain completely untouched',
    );
  }
}

runCloudRunStep1Verification().catch((err) => {
  console.error('CLOUD RUN DEPLOYMENT HARDENING STEP 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
