import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { setAccountRepository } from '../server/auth/accountStore.js';
import { GoogleIdTokenVerifier, type GoogleJwk } from '../server/auth/googleAuth.js';
import { config } from '../server/config.js';
import {
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../server/game/profileStore.js';
import {
  resetSessionRepositoryForTest,
  setSessionRepository,
} from '../server/game/sessionStore.js';
import { attachAuthContext } from '../server/middleware/authMiddleware.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import { createAuthRouter } from '../server/routes/authRoutes.js';

const TEST_CLIENT_ID = 'test-client-123456.apps.googleusercontent.com';
const TEST_KID = 'test-rsa-key-1';

function signJwt(
  payload: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  headerOverride?: Record<string, unknown>,
): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: TEST_KID, ...(headerOverride ?? {}) };
  const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const p = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`, 'utf8');
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${h}.${p}.${sig}`;
}

function getSetCookies(res: Response): string[] {
  const fn = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof fn === 'function') return fn.call(res.headers);
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function extractAuthCookie(res: Response): string | null {
  for (const c of getSetCookies(res)) {
    const m = c.match(new RegExp(`(?:^|;\\s*)${config.authCookieName}=([^;]+)`));
    if (m) return `${config.authCookieName}=${m[1]}`;
  }
  return null;
}

async function runGoogleAuthTests() {
  const realProfiles = path.resolve(process.cwd(), 'server', 'data', 'runtime', 'profiles.json');
  const realHashBefore = fs.existsSync(realProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realProfiles)).digest('hex')
    : null;

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otherKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' }) as GoogleJwk;
  publicJwk.kid = TEST_KID;
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';

  let mockNowMs = Date.now();
  const verifier = new GoogleIdTokenVerifier({
    clientId: TEST_CLIENT_ID,
    nowMs: () => mockNowMs,
    jwksFetcher: async () => ({ keys: [publicJwk], cacheMaxAgeMs: 600_000 }),
  });

  const unconfiguredVerifier = new GoogleIdTokenVerifier({
    clientId: '',
    jwksFetcher: async () => ({ keys: [publicJwk] }),
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-google-auth-'));
  const repos = createRepositories({
    provider: 'sqlite',
    sqlitePath: path.join(tmpDir, 'google-auth.sqlite'),
  });
  setProfileRepository(repos.profileRepo);
  setSessionRepository(repos.sessionRepo);
  setAccountRepository(repos.accountRepo);

  const app = express();
  app.use(express.json());
  app.use(attachAuthContext);
  app.use('/api/auth', createAuthRouter({ googleVerifier: verifier }));
  app.use('/api/auth-off', createAuthRouter({ googleVerifier: unconfiguredVerifier }));

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}/api/auth`;
  const offUrl = `http://127.0.0.1:${addr.port}/api/auth-off`;

  try {
    // 1. Provider discovery (honest off vs configured on)
    const offRes = await fetch(`${offUrl}/providers`);
    const offBody = (await offRes.json()) as { google: { enabled: boolean; configured: boolean; clientId: string | null } };
    assert.equal(offBody.google.enabled, false);
    assert.equal(offBody.google.configured, false);
    assert.equal(offBody.google.clientId, null);

    const onRes = await fetch(`${baseUrl}/providers`);
    const onBody = (await onRes.json()) as { google: { enabled: boolean; configured: boolean; clientId: string | null } };
    assert.equal(onBody.google.enabled, true);
    assert.equal(onBody.google.configured, true);
    assert.equal(onBody.google.clientId, TEST_CLIENT_ID);

    const nowSec = Math.floor(mockNowMs / 1000);
    const validPayload = {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'google-immutable-sub-1001',
      email: 'Maya.Google@example.com',
      email_verified: true,
      name: 'Maya Google',
      picture: 'https://lh3.googleusercontent.com/a/example-photo',
      iat: nowSec - 10,
      exp: nowSec + 3600,
    };

    // 2. Reject unconfigured call cleanly with 503
    const validTok = signJwt(validPayload, privateKey);
    const unconfPost = await fetch(`${offUrl}/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: validTok }),
    });
    assert.equal(unconfPost.status, 503);

    // 3. Reject forged signature, wrong aud, wrong iss, alg:none, expired, unverified email
    const badSig = signJwt(validPayload, otherKey.privateKey);
    assert.equal((await fetch(`${baseUrl}/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: badSig }) })).status, 401);

    const wrongAud = signJwt({ ...validPayload, aud: 'other-app.apps.googleusercontent.com' }, privateKey);
    assert.equal((await fetch(`${baseUrl}/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: wrongAud }) })).status, 401);

    const wrongIss = signJwt({ ...validPayload, iss: 'https://evil.example.com' }, privateKey);
    assert.equal((await fetch(`${baseUrl}/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: wrongIss }) })).status, 401);

    const algNone = signJwt(validPayload, privateKey, { alg: 'none' });
    assert.equal((await fetch(`${baseUrl}/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: algNone }) })).status, 401);

    const expired = signJwt({ ...validPayload, exp: nowSec - 300 }, privateKey);
    assert.equal((await fetch(`${baseUrl}/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: expired }) })).status, 401);

    const unverified = signJwt({ ...validPayload, email_verified: false }, privateKey);
    assert.equal((await fetch(`${baseUrl}/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: unverified }) })).status, 403);

    // 4. First-time Google sign-in creates account (201) with HttpOnly cookie & role='player'
    const guestTok = crypto.randomBytes(32).toString('hex');
    const signupRes = await fetch(`${baseUrl}/google`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${config.profileCookieName}=${guestTok}`,
      },
      body: JSON.stringify({ credential: validTok, migrateGuest: true }),
    });
    assert.equal(signupRes.status, 201);
    const googleCookie = extractAuthCookie(signupRes);
    assert.ok(googleCookie, 'HttpOnly auth session cookie must be issued');
    const signupBody = (await signupRes.json()) as {
      isNewAccount: boolean;
      account: { id: string; email: string; role: string; emailVerified: boolean; providers: string[] };
    };
    assert.equal(signupBody.isNewAccount, true);
    assert.equal(signupBody.account.email, 'maya.google@example.com');
    assert.equal(signupBody.account.role, 'player');
    assert.equal(signupBody.account.emailVerified, true);
    assert.ok(signupBody.account.providers.includes('google'));
    assert.ok(!JSON.stringify(signupBody).includes('passwordHash'));
    assert.ok(!JSON.stringify(signupBody).includes('ownerTokenHash'));

    // 5. Returning Google login returns 200 and same account ID (even if email changes on Google!)
    const renamedTok = signJwt({ ...validPayload, email: 'renamed@example.com' }, privateKey);
    const returnRes = await fetch(`${baseUrl}/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: renamedTok }),
    });
    assert.equal(returnRes.status, 200);
    const returnBody = (await returnRes.json()) as { isNewAccount: boolean; account: { id: string } };
    assert.equal(returnBody.isNewAccount, false);
    assert.equal(returnBody.account.id, signupBody.account.id, 'Identity lookup must use immutable sub, not mutable email');

    // 6. Account takeover prevention: existing local email account MUST refuse silent auto-link (409 ACCOUNT_LINK_REQUIRED)
    const regLocal = await fetch(`${baseUrl}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'local.victim@example.com',
        password: 'StrongLocalPassword!2026',
        displayName: 'Local User',
      }),
    });
    assert.equal(regLocal.status, 201);
    const localCookie = extractAuthCookie(regLocal);
    assert.ok(localCookie);

    const collideTok = signJwt(
      { ...validPayload, sub: 'google-sub-attacker-9999', email: 'local.victim@example.com' },
      privateKey,
    );
    const takeoverAttempt = await fetch(`${baseUrl}/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: collideTok }),
    });
    assert.equal(takeoverAttempt.status, 409);
    const takeoverBody = (await takeoverAttempt.json()) as { error: string };
    assert.equal(takeoverBody.error, 'ACCOUNT_LINK_REQUIRED');

    // 7. Explicit authenticated linking succeeds (200), idempotent repeat succeeds, cross-account link blocked (409)
    const linkRes = await fetch(`${baseUrl}/google/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: localCookie },
      body: JSON.stringify({ credential: collideTok }),
    });
    assert.equal(linkRes.status, 200);
    const linkedBody = (await linkRes.json()) as { account: { providers: string[]; emailVerified: boolean } };
    assert.ok(linkedBody.account.providers.includes('local'));
    assert.ok(linkedBody.account.providers.includes('google'));
    assert.equal(linkedBody.account.emailVerified, true);

    const idempotentLink = await fetch(`${baseUrl}/google/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: localCookie },
      body: JSON.stringify({ credential: collideTok }),
    });
    assert.equal(idempotentLink.status, 200);

    // Trying to link Maya's Google sub to Local User fails with 409 IDENTITY_EXISTS
    const crossLink = await fetch(`${baseUrl}/google/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: localCookie },
      body: JSON.stringify({ credential: validTok }),
    });
    assert.equal(crossLink.status, 409);

    // 8. Logout & email/password sign-in continue working normally
    const logoutRes = await fetch(`${baseUrl}/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: googleCookie },
      body: JSON.stringify({}),
    });
    assert.equal(logoutRes.status, 200);
    const meAfterLogout = await fetch(`${baseUrl}/me`, { headers: { Cookie: googleCookie } });
    assert.equal(meAfterLogout.status, 401);

    const loginLocal = await fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'local.victim@example.com',
        password: 'StrongLocalPassword!2026',
      }),
    });
    assert.equal(loginLocal.status, 200);

    console.log('GOOGLE SIGN-IN OAUTH (RS256 JWKS, TAKEOVER BLOCK, EXPLICIT LINK, NON-REGRESSION) VERIFICATION PASSED');
  } finally {
    server.close();
    repos.close();
    resetProfileRepositoryForTest();
    resetSessionRepositoryForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });

    const realHashAfter = fs.existsSync(realProfiles)
      ? crypto.createHash('sha256').update(fs.readFileSync(realProfiles)).digest('hex')
      : null;
    assert.equal(realHashAfter, realHashBefore);
  }
}

runGoogleAuthTests().catch((err) => {
  console.error('GOOGLE AUTH VERIFICATION FAILED:', err);
  process.exit(1);
});
