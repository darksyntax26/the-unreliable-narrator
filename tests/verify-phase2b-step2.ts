import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import { appendSetCookie, isSecureRequest } from '../server/auth/cookies.js';
import { config } from '../server/config.js';
import { createRawPlayerToken, hashPlayerToken } from '../server/game/profileStore.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import type { PlayerProfile } from '../server/types.js';
import {
  createInProcessRequest,
  createIsolatedApp,
  withIsolatedTestEnv,
  type MockResponse,
} from './helpers/testEnv.js';

function extractCookiePair(res: MockResponse, cookieName: string): string | null {
  const cookies = res.headers.getSetCookie();
  for (const raw of cookies) {
    const firstPart = raw.split(';')[0]?.trim() ?? '';
    if (firstPart.startsWith(`${cookieName}=`)) {
      return firstPart;
    }
  }
  return null;
}

function getSetCookieByName(res: MockResponse, cookieName: string): string | null {
  const cookies = res.headers.getSetCookie();
  for (const raw of cookies) {
    if (raw.trim().startsWith(`${cookieName}=`)) {
      return raw;
    }
  }
  return null;
}

function assertNoSecrets(value: unknown, label: string, extraForbidden: string[] = []): void {
  const serialized = JSON.stringify(value);
  const forbiddenKeys = [
    'passwordHash',
    'password_hash',
    'ownerTokenHash',
    'owner_token_hash',
    'authTokenHash',
    'auth_token_hash',
    'failedLoginAttempts',
    'failed_login_attempts',
    'lockedUntil',
    'locked_until',
  ];
  for (const key of forbiddenKeys) {
    assert.ok(!serialized.includes(`"${key}"`), `${label}: must not leak key "${key}"`);
  }
  for (const secret of extraForbidden) {
    if (!secret) continue;
    assert.ok(!serialized.includes(secret), `${label}: must not leak secret value`);
  }
}

function makeProfile(tokenHash: string, overrides: Partial<PlayerProfile> = {}): PlayerProfile {
  const nowIso = '2026-12-29T00:00:00.000Z';
  return {
    tokenHash,
    createdAt: nowIso,
    updatedAt: nowIso,
    xp: 0,
    inventory: { hintTokens: 2, scannerCharges: 1, retryTokens: 2 },
    unlockedCaseIds: ['case_0427'],
    caseProgress: {},
    firstClearCaseIds: [],
    firstPerfectCaseIds: [],
    claimedSessionIds: [],
    achievements: [],
    unlockedTools: ['magnifying_glass', 'evidence_camera'],
    discoveredCluesByCase: {},
    inspectedHotspotsByCase: {},
    visitedLocationsByCase: {},
    unlockedLocationsByCase: {},
    solvedPuzzlesByCase: {},
    completedCombinationsByCase: {},
    rewardedClueIdsByCase: {},
    rewardedPuzzleIdsByCase: {},
    ...overrides,
  };
}

async function runPhase2bStep2Verification() {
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

  const prevNodeEnv = config.nodeEnv;
  const prevAppUrl = config.appUrl;

  try {
    // ------------------------------------------------------------------
    // 0. Cookie utility unit checks (multi Set-Cookie + Cloud Run proxy)
    // ------------------------------------------------------------------
    const headerStore = new Map<string, string | string[]>();
    const fakeRes = {
      getHeader(k: string) {
        return headerStore.get(k.toLowerCase());
      },
      setHeader(k: string, v: string | string[]) {
        headerStore.set(k.toLowerCase(), v);
      },
    } as unknown as Response;
    appendSetCookie(fakeRes, 'un_player_token=aaa; Path=/; HttpOnly; SameSite=Lax');
    appendSetCookie(fakeRes, 'un_auth_session=bbb; Path=/; HttpOnly; SameSite=Lax');
    appendSetCookie(fakeRes, 'un_auth_session=bbb; Path=/; HttpOnly; SameSite=Lax');
    assert.deepEqual(headerStore.get('set-cookie'), [
      'un_player_token=aaa; Path=/; HttpOnly; SameSite=Lax',
      'un_auth_session=bbb; Path=/; HttpOnly; SameSite=Lax',
    ]);

    config.nodeEnv = 'production';
    assert.equal(
      isSecureRequest({ secure: false, headers: { 'x-forwarded-proto': 'https, http' } } as never),
      true,
    );
    assert.equal(
      isSecureRequest({ secure: false, headers: { 'x-forwarded-proto': 'http, https' } } as never),
      false,
    );
    assert.equal(
      isSecureRequest({ secure: true, headers: {} } as never),
      true,
    );
    config.nodeEnv = prevNodeEnv;

    await withIsolatedTestEnv({ provider: 'sqlite' }, async (ctx) => {
      // ----------------------------------------------------------------
      // 1. Registration validation, secret hygiene, cookie flags, opt-in
      // ----------------------------------------------------------------
      assert.equal(
        (
          await ctx.request('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(['not-an-object']),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await ctx.request('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'bad', password: 'StrongPassword1!', displayName: 'A' }),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await ctx.request('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'short@example.com', password: 'short', displayName: 'A' }),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await ctx.request('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: 'noname@example.com',
              password: 'StrongPassword1!',
              displayName: '   \u0000\n  ',
            }),
          })
        ).status,
        400,
      );

      // Seed a guest with XP to prove default registration does NOT silently migrate
      const guestA = createRawPlayerToken();
      const guestAHash = hashPlayerToken(guestA);
      await ctx.repo.withProfileLock(
        guestAHash,
        () => makeProfile(guestAHash),
        (p) => {
          p.xp = 250;
          return { result: undefined, persist: true };
        },
      );
      const guestAStart = (await (
        await ctx.request('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Player-Token': guestA },
          body: JSON.stringify({ caseId: 'case_0427' }),
        })
      ).json()) as { sessionId: string };
      assert.ok(guestAStart.sessionId);

      // Production HTTPS cookie flag check via Cloud Run forwarded proto
      config.nodeEnv = 'production';
      const regARes = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https, http',
          'X-Player-Token': guestA,
        },
        body: JSON.stringify({
          email: '  Alice@Example.COM ',
          password: 'AlicePassword123!',
          displayName: '  Detective Alice  ',
          role: 'admin',
          status: 'disabled',
          emailVerified: true,
          xp: 99999,
          id: 'forged-id',
          ownerTokenHash: 'forged-hash',
        }),
      });
      config.nodeEnv = prevNodeEnv;

      assert.equal(regARes.status, 201);
      assert.equal(regARes.headers.get('cache-control'), 'no-store');
      const regACookieFull = getSetCookieByName(regARes, config.authCookieName);
      assert.ok(regACookieFull, 'Registration must issue auth cookie');
      assert.ok(regACookieFull.includes('HttpOnly'));
      assert.ok(regACookieFull.includes('SameSite=Lax'));
      assert.ok(regACookieFull.includes('Path=/'));
      assert.ok(regACookieFull.includes('Secure'), 'Production HTTPS must set Secure flag');
      const aliceCookie = extractCookiePair(regARes, config.authCookieName)!;
      const aliceRawAuthToken = aliceCookie.slice(config.authCookieName.length + 1);

      const regABody = (await regARes.json()) as {
        account: { id: string; email: string; role: string; status: string; emailVerified: boolean };
        profile: { xp: number };
        migration: { status: string; attempted: boolean; migrated: boolean };
      };
      assert.equal(regABody.account.email, 'alice@example.com');
      assert.equal(regABody.account.role, 'player', 'Forged admin role must be ignored');
      assert.equal(regABody.account.status, 'active');
      assert.equal(regABody.account.emailVerified, false);
      assert.notEqual(regABody.account.id, 'forged-id');
      assert.equal(regABody.profile.xp, 0, 'Default register must NOT migrate guest silently');
      assert.equal(regABody.migration.attempted, false);
      assert.equal(regABody.migration.status, 'skipped');
      assertNoSecrets(regABody, 'register response', ['AlicePassword123!', aliceRawAuthToken, guestA]);

      // Duplicate email -> 409 EMAIL_EXISTS
      const dupRes = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'OtherPassword123!',
          displayName: 'Clone',
        }),
      });
      assert.equal(dupRes.status, 409);
      assert.equal(((await dupRes.json()) as { error: string }).error, 'EMAIL_EXISTS');

      // ----------------------------------------------------------------
      // 2. GET /api/auth/me & account-vs-guest identity precedence
      // ----------------------------------------------------------------
      const meUnauth = await ctx.request('/api/auth/me');
      assert.equal(meUnauth.status, 401);
      assert.equal(((await meUnauth.json()) as { error: string }).error, 'AUTH_REQUIRED');

      const meAlice = await ctx.request('/api/auth/me', {
        headers: { Cookie: aliceCookie },
      });
      assert.equal(meAlice.status, 200);
      const meAliceBody = (await meAlice.json()) as {
        authenticated: boolean;
        account: { id: string; role: string };
        profile: { xp: number };
      };
      assert.equal(meAliceBody.authenticated, true);
      assert.equal(meAliceBody.account.id, regABody.account.id);
      assertNoSecrets(meAliceBody, 'GET /api/auth/me', [aliceRawAuthToken]);

      // Authenticated account overrides concurrent X-Player-Token & un_player_token
      const profOverride = await ctx.request('/api/profile', {
        headers: {
          Cookie: `${aliceCookie}; ${config.profileCookieName}=${guestA}`,
          'X-Player-Token': guestA,
        },
      });
      assert.equal(profOverride.status, 200);
      assert.equal(
        getSetCookieByName(profOverride, config.profileCookieName),
        null,
        'Authenticated requests must never issue a guest cookie',
      );
      const profOverrideBody = (await profOverride.json()) as { profile: { xp: number } };
      assert.equal(
        profOverrideBody.profile.xp,
        0,
        'Account identity must not be overridden by guest token/cookie',
      );

      // ----------------------------------------------------------------
      // 3. Explicit guest migration, ownership protections & conflict handling
      // ----------------------------------------------------------------
      // Reject forged migration body fields
      for (const badBody of [
        { guestTokenHash: guestAHash },
        { accountId: regABody.account.id },
        { ownerTokenHash: 'deadbeef' },
        { role: 'admin' },
        { status: 'active' },
      ]) {
        const forgedMig = await ctx.request('/api/auth/migrate-guest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
          body: JSON.stringify(badBody),
        });
        assert.equal(forgedMig.status, 400);
      }

      const migRes = await ctx.request('/api/auth/migrate-guest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${aliceCookie}; ${config.profileCookieName}=${guestA}`,
        },
        body: JSON.stringify({}),
      });
      assert.equal(migRes.status, 200);
      const migBody = (await migRes.json()) as {
        status: string;
        migrated: boolean;
        reboundSessionsCount: number;
        profile: { xp: number };
      };
      assert.equal(migBody.status, 'migrated');
      assert.equal(migBody.migrated, true);
      assert.equal(migBody.reboundSessionsCount, 1);
      assert.equal(migBody.profile.xp, 250);
      assertNoSecrets(migBody, 'migrate-guest', [guestA, guestAHash, guestAStart.sessionId]);

      // Old guest can no longer resume rebound session; Alice can
      assert.equal(
        (
          await ctx.request('/api/session/resume', {
            headers: { 'X-Player-Token': guestA, 'X-Session-Id': guestAStart.sessionId },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await ctx.request('/api/session/resume', {
            headers: { 'X-Player-Token': guestA },
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await ctx.request('/api/session/resume', {
            headers: { Cookie: aliceCookie, 'X-Session-Id': guestAStart.sessionId },
          })
        ).status,
        200,
      );

      // Idempotent repeat migration
      const migRepeat = await ctx.request('/api/auth/migrate-guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie, 'X-Player-Token': guestA },
        body: JSON.stringify({}),
      });
      assert.equal(migRepeat.status, 200);
      assert.equal(((await migRepeat.json()) as { status: string }).status, 'already_linked');

      // Register Bob WITH migrateGuest:true using ALREADY-LINKED guestA:
      // Account creation MUST STILL SUCCEED (201) with valid cookie + clear migration.errorCode!
      const regBobConflict = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': guestA },
        body: JSON.stringify({
          email: 'bob@example.com',
          password: 'BobPassword123!',
          displayName: 'Bob',
          migrateGuest: true,
        }),
      });
      assert.equal(regBobConflict.status, 201, 'Registration must succeed even if optional migration fails');
      const bobCookie = extractCookiePair(regBobConflict, config.authCookieName)!;
      assert.ok(bobCookie);
      const bobBody = (await regBobConflict.json()) as {
        account: { id: string };
        profile: { xp: number };
        migration: { attempted: boolean; status: string; errorCode: string | null };
      };
      assert.equal(bobBody.profile.xp, 0);
      assert.equal(bobBody.migration.attempted, true);
      assert.equal(bobBody.migration.status, 'failed');
      assert.equal(bobBody.migration.errorCode, 'GUEST_ALREADY_LINKED');
      assert.equal((await ctx.request('/api/auth/me', { headers: { Cookie: bobCookie } })).status, 200);

      // Explicit POST /api/auth/migrate-guest conflict returns 409
      const bobMigConflict = await ctx.request('/api/auth/migrate-guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: bobCookie, 'X-Player-Token': guestA },
        body: JSON.stringify({}),
      });
      assert.equal(bobMigConflict.status, 409);
      assert.equal(
        ((await bobMigConflict.json()) as { error: string }).error,
        'GUEST_ALREADY_LINKED',
      );

      // Bob cannot access Alice's rebound session
      assert.equal(
        (
          await ctx.request('/api/session/resume', {
            headers: { Cookie: bobCookie, 'X-Session-Id': guestAStart.sessionId },
          })
        ).status,
        403,
      );

      // Register Carol WITH migrateGuest:true and fresh unlinked guestB -> succeeds & merges
      const guestB = createRawPlayerToken();
      const guestBHash = hashPlayerToken(guestB);
      await ctx.repo.withProfileLock(
        guestBHash,
        () => makeProfile(guestBHash),
        (p) => {
          p.xp = 180;
          return { result: undefined, persist: true };
        },
      );
      const regCarol = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': guestB },
        body: JSON.stringify({
          email: 'carol@example.com',
          password: 'CarolPassword123!',
          displayName: 'Carol',
          migrateGuest: true,
        }),
      });
      assert.equal(regCarol.status, 201);
      const regCarolBody = (await regCarol.json()) as {
        profile: { xp: number };
        migration: { status: string; migrated: boolean };
      };
      assert.equal(regCarolBody.migration.status, 'migrated');
      assert.equal(regCarolBody.migration.migrated, true);
      assert.equal(regCarolBody.profile.xp, 180);

      // ----------------------------------------------------------------
      // 4. Logout preserves guest cookie, invalid cookie fails closed
      // ----------------------------------------------------------------
      const logoutRes = await ctx.request('/api/auth/logout', {
        method: 'POST',
        headers: { Cookie: `${aliceCookie}; ${config.profileCookieName}=${guestA}` },
      });
      assert.equal(logoutRes.status, 200);
      const logoutClearAuth = getSetCookieByName(logoutRes, config.authCookieName);
      assert.ok(logoutClearAuth?.includes('Max-Age=0'));
      assert.equal(
        getSetCookieByName(logoutRes, config.profileCookieName),
        null,
        'Logout must NOT clear guest profile cookie',
      );
      // Idempotent second logout
      assert.equal((await ctx.request('/api/auth/logout', { method: 'POST' })).status, 200);

      // Revoked auth cookie fails closed (401 + cleared) on gameplay routes instead of guest fallback
      const staleGameplay = await ctx.request('/api/profile', {
        headers: {
          Cookie: `${aliceCookie}; ${config.profileCookieName}=${guestA}`,
          'X-Player-Token': guestA,
        },
      });
      assert.equal(staleGameplay.status, 401);
      assert.ok(getSetCookieByName(staleGameplay, config.authCookieName)?.includes('Max-Age=0'));

      // Malformed auth cookie also fails closed on gameplay, while /health remains 200
      assert.equal(
        (await ctx.request('/api/profile', { headers: { Cookie: `${config.authCookieName}=bad` } }))
          .status,
        401,
      );
      assert.equal(
        (await ctx.request('/api/health', { headers: { Cookie: `${config.authCookieName}=bad` } }))
          .status,
        200,
      );

      // Guest with NO auth cookie continues working seamlessly (V1/V2 compatibility)
      const guestProf = await ctx.request('/api/profile', {
        headers: { 'X-Player-Token': guestA },
      });
      assert.equal(guestProf.status, 200);
      assert.equal(((await guestProf.json()) as { profile: { xp: number } }).profile.xp, 250);

      // ----------------------------------------------------------------
      // 5. Login, uniform 401, external-only, disabled, lockout, conflict
      // ----------------------------------------------------------------
      // Unknown email & wrong password return uniform 401 INVALID_CREDENTIALS
      const unknownLogin = await ctx.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody@example.com', password: 'WrongPassword1!' }),
      });
      assert.equal(unknownLogin.status, 401);
      assert.equal(((await unknownLogin.json()) as { error: string }).error, 'INVALID_CREDENTIALS');

      // Login after stale cookie sets single fresh cookie (no conflicting Max-Age=0)
      const aliceLoginRes = await ctx.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceCookie, 'X-Player-Token': guestB },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'AlicePassword123!',
          migrateGuest: true,
        }),
      });
      assert.equal(aliceLoginRes.status, 200);
      const authCookiesOnLogin = aliceLoginRes.headers
        .getSetCookie()
        .filter((c) => c.trim().startsWith(`${config.authCookieName}=`));
      assert.equal(authCookiesOnLogin.length, 1);
      assert.ok(!authCookiesOnLogin[0].includes('Max-Age=0'));
      const aliceLoginBody = (await aliceLoginRes.json()) as {
        migration: { status: string; errorCode: string | null };
      };
      assert.equal(aliceLoginBody.migration.status, 'failed');
      assert.equal(aliceLoginBody.migration.errorCode, 'GUEST_ALREADY_LINKED');
      const aliceFreshCookie = extractCookiePair(aliceLoginRes, config.authCookieName)!;

      // Lockout after 5 failed attempts on Bob
      for (let i = 1; i <= 4; i++) {
        const bad = await ctx.request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'bob@example.com', password: `WrongPass${i}!` }),
        });
        assert.equal(bad.status, 401);
        assert.equal(((await bad.json()) as { error: string }).error, 'INVALID_CREDENTIALS');
      }
      const fifth = await ctx.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'WrongPass5!' }),
      });
      assert.equal(fifth.status, 429);
      assert.equal(((await fifth.json()) as { error: string }).error, 'ACCOUNT_LOCKED');
      assert.ok(fifth.headers.get('retry-after'));

      // Even correct password while locked stays 429
      const whileLocked = await ctx.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'BobPassword123!' }),
      });
      assert.equal(whileLocked.status, 429);

      // Disabled account returns uniform 401 INVALID_CREDENTIALS
      const adminSeed = await ctx.accountRepo.provisionAdminAccount({
        email: 'root@example.com',
        displayName: 'Root Admin',
        passwordHash: (await ctx.accountRepo.findByEmail('alice@example.com'))!.passwordHash!,
      });
      await ctx.accountRepo.updateStatus(bobBody.account.id, 'disabled', adminSeed.id);
      const disabledLogin = await ctx.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'BobPassword123!' }),
      });
      assert.equal(disabledLogin.status, 401);
      assert.equal(((await disabledLogin.json()) as { error: string }).error, 'INVALID_CREDENTIALS');

      // ----------------------------------------------------------------
      // 6. Admin RBAC & minimal admin status endpoint
      // ----------------------------------------------------------------
      assert.equal((await ctx.request('/api/admin/status')).status, 401);
      const playerAdminRes = await ctx.request('/api/admin/status', {
        headers: { Cookie: aliceFreshCookie },
      });
      assert.equal(playerAdminRes.status, 403);
      assert.equal(((await playerAdminRes.json()) as { error: string }).error, 'ADMIN_REQUIRED');

      const adminLogin = await ctx.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'root@example.com', password: 'AlicePassword123!' }),
      });
      assert.equal(adminLogin.status, 200);
      const adminCookie = extractCookiePair(adminLogin, config.authCookieName)!;

      const adminStatusRes = await ctx.request('/api/admin/status', {
        headers: { Cookie: adminCookie },
      });
      assert.equal(adminStatusRes.status, 200);
      const adminStatusBody = (await adminStatusRes.json()) as {
        ok: boolean;
        dbProvider: string;
        totalAccounts: number;
        totalProfiles: number;
        activeInvestigationSessions: number;
        recentAuditEvents: Array<{ action: string; metadata: Record<string, unknown> }>;
      };
      assert.equal(adminStatusBody.ok, true);
      assert.equal(adminStatusBody.dbProvider, 'sqlite');
      assert.ok(adminStatusBody.totalAccounts >= 4);
      assert.ok(adminStatusBody.recentAuditEvents.length > 0);
      assertNoSecrets(adminStatusBody, 'GET /api/admin/status', [
        'AlicePassword123!',
        'BobPassword123!',
        'alice@example.com',
        'bob@example.com',
        'root@example.com',
        aliceRawAuthToken,
        guestA,
        guestAHash,
      ]);

      // ----------------------------------------------------------------
      // 7. CSRF protections
      // ----------------------------------------------------------------
      const badOrigin = await ctx.request('/api/auth/logout', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', Host: '127.0.0.1:3000', Cookie: aliceFreshCookie },
      });
      assert.equal(badOrigin.status, 403);
      assert.equal(((await badOrigin.json()) as { error: string }).error, 'CSRF_REJECTED');

      const nullOrigin = await ctx.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'null', Host: '127.0.0.1:3000' },
        body: JSON.stringify({ email: 'alice@example.com', password: 'AlicePassword123!' }),
      });
      assert.equal(nullOrigin.status, 403);

      const crossSite = await ctx.request('/api/auth/logout', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site', Cookie: aliceFreshCookie },
      });
      assert.equal(crossSite.status, 403);

      config.appUrl = 'https://game.example.com';
      const configuredOriginOk = await ctx.request('/api/auth/logout', {
        method: 'POST',
        headers: { Origin: 'https://game.example.com', Host: 'internal-host:8080' },
      });
      assert.equal(configuredOriginOk.status, 200);
      config.appUrl = prevAppUrl;

      const sameOriginOk = await ctx.request('/api/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'http://127.0.0.1:3000',
          Host: '127.0.0.1:3000',
          'Sec-Fetch-Site': 'same-origin',
        },
      });
      assert.equal(sameOriginOk.status, 200);
    });

    // ------------------------------------------------------------------
    // 8. Rate limiting (registerLimiter & loginLimiter) on isolated app
    // ------------------------------------------------------------------
    await withIsolatedTestEnv({ provider: 'sqlite' }, async (ctx) => {
      let lastRegStatus = 0;
      for (let i = 0; i < 11; i++) {
        const res = await ctx.request('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'bad', password: 'x', displayName: '' }),
        });
        lastRegStatus = res.status;
        if (i === 10) {
          assert.ok(res.headers.get('retry-after'));
        }
      }
      assert.equal(lastRegStatus, 429);

      let lastLoginStatus = 0;
      for (let i = 0; i < 16; i++) {
        const res = await ctx.request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'bad', password: 'x' }),
        });
        lastLoginStatus = res.status;
        if (i === 15) {
          assert.ok(res.headers.get('retry-after'));
        }
      }
      assert.equal(lastLoginStatus, 429);
    });

    // ------------------------------------------------------------------
    // 9. Offline admin provisioning CLI verification
    // ------------------------------------------------------------------
    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-phase2b-cli-'));
    const cliDbPath = path.join(cliDir, 'cli.sqlite');
    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    const cliScript = path.resolve(process.cwd(), 'server', 'scripts', 'provision-admin.ts');
    const baseEnv = {
      ...process.env,
      DB_PROVIDER: 'sqlite',
      SQLITE_PATH: cliDbPath,
      DATA_DIR: cliDir,
      GEMINI_API_KEY: '',
    };

    try {
      // Positional args rejected
      const posArgRun = spawnSync(tsxBin, [cliScript, 'admin@example.com', 'AdminSecretPass12!'], {
        env: baseEnv,
        encoding: 'utf-8',
      });
      assert.notEqual(posArgRun.status, 0);

      // JSON provider rejected
      const jsonRun = spawnSync(tsxBin, [cliScript], {
        env: {
          ...baseEnv,
          DB_PROVIDER: 'json',
          ADMIN_EMAIL: 'cliadmin@example.com',
          ADMIN_PASSWORD: 'AdminSecretPass12!',
        },
        encoding: 'utf-8',
      });
      assert.notEqual(jsonRun.status, 0);

      // Weak admin password (<12 chars) rejected
      const weakRun = spawnSync(tsxBin, [cliScript], {
        env: {
          ...baseEnv,
          ADMIN_EMAIL: 'cliadmin@example.com',
          ADMIN_PASSWORD: 'short11111!',
        },
        encoding: 'utf-8',
      });
      assert.notEqual(weakRun.status, 0);

      // Valid admin provisioning succeeds cleanly without printing secret/hash
      const okRun = spawnSync(tsxBin, [cliScript], {
        env: {
          ...baseEnv,
          ADMIN_EMAIL: 'cliadmin@example.com',
          ADMIN_DISPLAY_NAME: 'CLI Archive Admin',
          ADMIN_PASSWORD: 'AdminSecretPass12!',
        },
        encoding: 'utf-8',
      });
      assert.equal(okRun.status, 0, `CLI failed: ${okRun.stderr}`);
      assert.ok(!okRun.stdout.includes('AdminSecretPass12!'));
      assert.ok(!okRun.stdout.includes('scrypt$'));
      const lastStdoutLine = okRun.stdout
        .trim()
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .pop() ?? '';
      const cliOut = JSON.parse(lastStdoutLine) as {
        ok: boolean;
        id: string;
        email: string;
        role: string;
      };
      assert.equal(cliOut.ok, true);
      assert.equal(cliOut.email, 'cliadmin@example.com');
      assert.equal(cliOut.role, 'admin');

      // Duplicate email rejected
      const dupCliRun = spawnSync(tsxBin, [cliScript], {
        env: {
          ...baseEnv,
          ADMIN_EMAIL: 'cliadmin@example.com',
          ADMIN_PASSWORD: 'AdminSecretPass12!',
        },
        encoding: 'utf-8',
      });
      assert.notEqual(dupCliRun.status, 0);

      // Verify CLI-created admin can actually sign in & call /api/admin/status
      const cliBundle = createRepositories({ provider: 'sqlite', sqlitePath: cliDbPath });
      const { setProfileRepository, resetProfileRepositoryForTest } = await import(
        '../server/game/profileStore.js'
      );
      const { setSessionRepository, resetSessionRepositoryForTest } = await import(
        '../server/game/sessionStore.js'
      );
      const { setAccountRepository, resetAccountRepositoryForTest } = await import(
        '../server/auth/accountStore.js'
      );
      try {
        setProfileRepository(cliBundle.profileRepo);
        setSessionRepository(cliBundle.sessionRepo);
        setAccountRepository(cliBundle.accountRepo);
        const cliReq = createInProcessRequest(createIsolatedApp());
        const cliLogin = await cliReq('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'cliadmin@example.com', password: 'AdminSecretPass12!' }),
        });
        assert.equal(cliLogin.status, 200);
        const cliCookie = extractCookiePair(cliLogin, config.authCookieName)!;
        assert.equal(
          (await cliReq('/api/admin/status', { headers: { Cookie: cliCookie } })).status,
          200,
        );
      } finally {
        resetProfileRepositoryForTest();
        resetSessionRepositoryForTest();
        resetAccountRepositoryForTest();
        cliBundle.close();
      }
    } finally {
      fs.rmSync(cliDir, { recursive: true, force: true });
    }

    // ------------------------------------------------------------------
    // 10. JSON / InMemory mode parity smoke test
    // ------------------------------------------------------------------
    await withIsolatedTestEnv({ provider: 'json' }, async (ctx) => {
      const memGuest = createRawPlayerToken();
      const memGuestHash = hashPlayerToken(memGuest);
      await ctx.repo.withProfileLock(
        memGuestHash,
        () => makeProfile(memGuestHash),
        (p) => {
          p.xp = 140;
          return { result: undefined, persist: true };
        },
      );
      const reg = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': memGuest },
        body: JSON.stringify({
          email: 'jsonuser@example.com',
          password: 'JsonPassword123!',
          displayName: 'JSON User',
          migrateGuest: true,
        }),
      });
      assert.equal(reg.status, 201);
      const memCookie = extractCookiePair(reg, config.authCookieName)!;
      const regBody = (await reg.json()) as { profile: { xp: number }; migration: { status: string } };
      assert.equal(regBody.migration.status, 'migrated');
      assert.equal(regBody.profile.xp, 140);
      assert.equal((await ctx.request('/api/auth/me', { headers: { Cookie: memCookie } })).status, 200);
      assert.equal((await ctx.request('/api/admin/status', { headers: { Cookie: memCookie } })).status, 403);
      assert.equal(
        (await ctx.request('/api/auth/logout', { method: 'POST', headers: { Cookie: memCookie } })).status,
        200,
      );
      assert.equal((await ctx.request('/api/auth/me', { headers: { Cookie: memCookie } })).status, 401);
    });

    console.log('PHASE 2B STEP 2 VERIFICATION PASSED');
  } finally {
    config.nodeEnv = prevNodeEnv;
    config.appUrl = prevAppUrl;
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

runPhase2bStep2Verification().catch((err) => {
  console.error('PHASE 2B STEP 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
