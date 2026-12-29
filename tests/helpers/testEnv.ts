import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import express, { type Express } from 'express';
import http from 'node:http';
import {
  peekAccountRepository,
  resetAccountRepositoryForTest,
  setAccountRepository,
} from '../../server/auth/accountStore.js';
import { config } from '../../server/config.js';
import { resetCaseCacheForTest } from '../../server/game/caseLoader.js';
import type { ProfileRepository } from '../../server/game/profileRepository.js';
import {
  peekProfileRepository,
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../../server/game/profileStore.js';
import {
  peekSessionRepository,
  resetSessionRepositoryForTest,
  resetSessionsForTest,
  setSessionRepository,
} from '../../server/game/sessionStore.js';
import type { AccountRepository } from '../../server/repositories/accountRepository.js';
import { createRepositories } from '../../server/repositories/createRepositories.js';
import type { SessionRepository } from '../../server/repositories/sessionRepository.js';
import { createGameRouter } from '../../server/routes/gameRoutes.js';

export interface MockResponse {
  status: number;
  ok: boolean;
  headers: {
    get(name: string): string | null;
    getSetCookie(): string[];
  };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type TestFetch = (
  urlPath: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<MockResponse>;

export interface IsolatedTestContext {
  tmpDir: string;
  dbPath: string;
  repo: ProfileRepository;
  sessionRepo: SessionRepository;
  accountRepo: AccountRepository;
  app: Express;
  request: TestFetch;
}

/**
 * Dispatches an HTTP request directly through the Express middleware pipeline in-process,
 * avoiding TCP socket binds so suites run deterministically even in restricted sandboxes.
 */
export function createInProcessRequest(app: Express): TestFetch {
  return async (urlPath, init = {}) => {
    const parsedUrl = new URL(urlPath, 'http://127.0.0.1');
    const method = (init.method || 'GET').toUpperCase();
    const rawBody = init.body !== undefined ? Buffer.from(init.body, 'utf-8') : Buffer.alloc(0);

    const normalizedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers || {})) {
      normalizedHeaders[k.toLowerCase()] = v;
    }
    if (rawBody.length > 0 && !normalizedHeaders['content-length']) {
      normalizedHeaders['content-length'] = String(rawBody.length);
    }

    return new Promise<MockResponse>((resolve, reject) => {
      const reqStream = Readable.from(rawBody.length > 0 ? [rawBody] : []);
      const req = Object.assign(reqStream, {
        method,
        url: `${parsedUrl.pathname}${parsedUrl.search}`,
        originalUrl: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: normalizedHeaders,
        httpVersion: '1.1',
        httpVersionMajor: 1,
        httpVersionMinor: 1,
        socket: { remoteAddress: '127.0.0.1', encrypted: false },
        connection: { remoteAddress: '127.0.0.1', encrypted: false },
      }) as unknown as http.IncomingMessage;

      const resHeaders = new Map<string, string | string[]>();
      const chunks: Buffer[] = [];
      let statusCode = 200;
      let finished = false;
      let headersSent = false;
      let writableEnded = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        const bodyText = Buffer.concat(chunks).toString('utf-8');
        resolve({
          status: statusCode,
          ok: statusCode >= 200 && statusCode < 300,
          headers: {
            get(name: string) {
              const val = resHeaders.get(name.toLowerCase());
              if (val === undefined) return null;
              return Array.isArray(val) ? val.join(', ') : val;
            },
            getSetCookie() {
              const val = resHeaders.get('set-cookie');
              if (val === undefined) return [];
              return Array.isArray(val) ? [...val] : [val];
            },
          },
          text: async () => bodyText,
          json: async () => JSON.parse(bodyText),
        });
      };

      const res: Record<string, unknown> = {
        get statusCode() {
          return statusCode;
        },
        set statusCode(code: number) {
          statusCode = code;
        },
        get headersSent() {
          return headersSent;
        },
        set headersSent(value: boolean) {
          headersSent = value;
        },
        get writableEnded() {
          return writableEnded;
        },
        set writableEnded(value: boolean) {
          writableEnded = value;
        },
        status(code: number) {
          statusCode = code;
          return res;
        },
        setHeader(name: string, value: string | string[] | number) {
          resHeaders.set(name.toLowerCase(), Array.isArray(value) ? value : String(value));
        },
        getHeader(name: string) {
          return resHeaders.get(name.toLowerCase());
        },
        getHeaders() {
          return Object.fromEntries(resHeaders.entries());
        },
        removeHeader(name: string) {
          resHeaders.delete(name.toLowerCase());
        },
        writeHead(code: number, headers?: Record<string, string | string[] | number>) {
          statusCode = code;
          if (headers) {
            for (const [k, v] of Object.entries(headers)) {
              resHeaders.set(k.toLowerCase(), Array.isArray(v) ? v : String(v));
            }
          }
          headersSent = true;
          return res;
        },
        write(chunk: Buffer | string) {
          if (chunk !== undefined) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          return true;
        },
        end(chunk?: Buffer | string) {
          if (chunk !== undefined) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          headersSent = true;
          writableEnded = true;
          finish();
          return res;
        },
        on() {
          return res;
        },
        once() {
          return res;
        },
        emit() {
          return false;
        },
        removeListener() {
          return res;
        },
      };

      const dispatch = app as unknown as (
        r: unknown,
        w: unknown,
        next: (err?: unknown) => void,
      ) => void;
      dispatch(req, res, (err?: unknown) => {
        if (err) {
          reject(err);
          return;
        }
        statusCode = 404;
        finish();
      });
    });
  };
}

export function createIsolatedApp(): Express {
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', createGameRouter());
  app.use(
    (
      err: Error & { status?: number; statusCode?: number; type?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (err instanceof SyntaxError && (err.status === 400 || err.statusCode === 400) && 'body' in err) {
        res.status(400).json({ error: 'INVALID_JSON', message: 'Malformed JSON request body.' });
        return;
      }
      if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
        res.status(413).json({
          error: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds the allowed size limit.',
        });
        return;
      }
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unexpected server error.' });
    },
  );
  return app;
}

/**
 * Runs a test callback with completely isolated temp storage (SQLite default or JSON),
 * fresh Express router / rate limiters, clean sessions, and clean case cache.
 * Always restores prior repository state and deletes the temp directory in `finally`.
 */
export async function withIsolatedTestEnv<T>(
  options: { provider?: 'sqlite' | 'json'; maxProfiles?: number; disableLiveAi?: boolean } | undefined,
  fn: (ctx: IsolatedTestContext) => Promise<T>,
): Promise<T> {
  const provider = options?.provider ?? 'sqlite';
  const disableLiveAi = options?.disableLiveAi ?? true;
  const prevRepo = peekProfileRepository();
  const prevSessionRepo = peekSessionRepository();
  const prevAccountRepo = peekAccountRepository();
  const prevGeminiKey = config.geminiApiKey;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unreliable-narrator-test-'));
  const dbPath =
    provider === 'sqlite'
      ? path.join(tmpDir, 'test.sqlite')
      : path.join(tmpDir, 'profiles.json');
  const bundle = createRepositories({
    provider,
    sqlitePath: provider === 'sqlite' ? dbPath : undefined,
    jsonPath: provider === 'json' ? dbPath : undefined,
    maxProfiles: options?.maxProfiles ?? 2000,
  });

  if (disableLiveAi) {
    config.geminiApiKey = '';
  }
  setProfileRepository(bundle.profileRepo);
  setSessionRepository(bundle.sessionRepo);
  setAccountRepository(bundle.accountRepo);
  resetSessionsForTest();
  resetCaseCacheForTest();
  const app = createIsolatedApp();
  const request = createInProcessRequest(app);

  try {
    return await fn({
      tmpDir,
      dbPath,
      repo: bundle.profileRepo,
      sessionRepo: bundle.sessionRepo,
      accountRepo: bundle.accountRepo,
      app,
      request,
    });
  } finally {
    config.geminiApiKey = prevGeminiKey;
    resetSessionsForTest();
    resetCaseCacheForTest();
    bundle.close();
    if (prevRepo) {
      setProfileRepository(prevRepo);
    } else {
      resetProfileRepositoryForTest();
    }
    if (prevSessionRepo) {
      setSessionRepository(prevSessionRepo);
    } else {
      resetSessionRepositoryForTest();
    }
    if (prevAccountRepo) {
      setAccountRepository(prevAccountRepo);
    } else {
      resetAccountRepositoryForTest();
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
