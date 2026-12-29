import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../server/auth/password.js';
import {
  validateDisplayName,
  validatePhotoUrl,
  validateUsername,
} from '../server/auth/profileFields.js';
import { config } from '../server/config.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import {
  DuplicateUsernameError,
} from '../server/repositories/accountRepository.js';
import { withIsolatedTestEnv, type MockResponse } from './helpers/testEnv.js';

function extractCookiePair(res: MockResponse, cookieName: string): string | null {
  for (const raw of res.headers.getSetCookie()) {
    const firstPart = raw.split(';')[0]?.trim() ?? '';
    if (firstPart.startsWith(`${cookieName}=`)) return firstPart;
  }
  return null;
}

function assertNoSecrets(value: unknown, label: string, extraForbidden: string[] = []): void {
  const serialized = JSON.stringify(value);
  for (const key of [
    'passwordHash',
    'password_hash',
    'ownerTokenHash',
    'owner_token_hash',
    'authTokenHash',
    'auth_token_hash',
    'failedLoginAttempts',
    'lockedUntil',
  ]) {
    assert.ok(!serialized.includes(`"${key}"`), `${label}: must not leak key "${key}"`);
  }
  for (const secret of extraForbidden) {
    if (secret) {
      assert.ok(!serialized.includes(secret), `${label}: must not leak secret`);
    }
  }
}

async function runPhase2bStep3aVerification() {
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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-phase2b-step3a-'));

  try {
    // ------------------------------------------------------------------
    // 1. Unit checks for profile field validation helpers
    // ------------------------------------------------------------------
    assert.deepEqual(validateDisplayName('  Detective Rao \u0000 '), {
      valid: true,
      value: 'Detective Rao',
    });
    assert.equal(validateDisplayName('   ').valid, false);
    assert.equal(validateDisplayName('a'.repeat(81)).valid, false);
    assert.equal(validateDisplayName(42).valid, false);

    assert.deepEqual(validateUsername(undefined), { valid: true, value: null });
    assert.deepEqual(validateUsername(null), { valid: true, value: null });
    assert.deepEqual(validateUsername('   '), { valid: true, value: null });
    assert.deepEqual(validateUsername('  Noir_Sleuth_01 '), {
      valid: true,
      value: 'noir_sleuth_01',
    });
    assert.equal(validateUsername('ab').valid, false);
    assert.equal(validateUsername('a'.repeat(25)).valid, false);
    assert.equal(validateUsername('bad-handle').valid, false);
    assert.equal(validateUsername('admin').valid, false);
    assert.equal(validateUsername('SYSTEM').valid, false);
    assert.equal(validateUsername('narrator').valid, false);
    assert.equal(validateUsername(123).valid, false);

    assert.deepEqual(validatePhotoUrl(null), { valid: true, value: null });
    assert.deepEqual(validatePhotoUrl(''), { valid: true, value: null });
    assert.equal(validatePhotoUrl('https://example.com/avatar.png').valid, true);
    assert.equal(validatePhotoUrl('/src/assets/images/portrait_rao.jpg').valid, true);
    assert.equal(validatePhotoUrl('javascript:alert(1)').valid, false);
    assert.equal(validatePhotoUrl('data:image/svg+xml,<svg></svg>').valid, false);
    assert.equal(validatePhotoUrl('http://insecure.example/avatar.png').valid, false);
    assert.equal(validatePhotoUrl('https://user:pass@example.com/a.png').valid, false);
    assert.equal(validatePhotoUrl('//evil.example/a.png').valid, false);
    assert.equal(validatePhotoUrl('/src/assets/../secret.jpg').valid, false);
    assert.equal(validatePhotoUrl(`https://example.com/${'a'.repeat(510)}.png`).valid, false);

    // ------------------------------------------------------------------
    // 2. Additive SQLite migration v3 -> v4 preserves accounts & partial UNIQUE
    // ------------------------------------------------------------------
    const migPath = path.join(tmpDir, 'v3-to-v4.sqlite');
    const v3Db = new DatabaseSync(migPath);
    v3Db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      CREATE TABLE players (
        token_hash TEXT PRIMARY KEY,
        xp INTEGER NOT NULL DEFAULT 0,
        hint_tokens INTEGER NOT NULL DEFAULT 2,
        scanner_charges INTEGER NOT NULL DEFAULT 1,
        retry_tokens INTEGER NOT NULL DEFAULT 2,
        unlocked_case_ids_json TEXT NOT NULL,
        unlocked_tools_json TEXT NOT NULL,
        achievements_json TEXT NOT NULL,
        first_clear_case_ids_json TEXT NOT NULL,
        first_perfect_case_ids_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE case_progress (
        token_hash TEXT NOT NULL, case_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        completed INTEGER NOT NULL DEFAULT 0, perfect_cleared INTEGER NOT NULL DEFAULT 0,
        best_score INTEGER NOT NULL DEFAULT 0, best_lies_identified INTEGER NOT NULL DEFAULT 0,
        discovered_clues_json TEXT NOT NULL, inspected_hotspots_json TEXT NOT NULL,
        visited_locations_json TEXT NOT NULL, unlocked_locations_json TEXT NOT NULL,
        solved_puzzles_json TEXT NOT NULL, completed_combos_json TEXT NOT NULL,
        rewarded_clues_json TEXT NOT NULL, rewarded_puzzles_json TEXT NOT NULL,
        last_played_at TEXT NOT NULL, first_cleared_at TEXT,
        PRIMARY KEY (token_hash, case_id),
        FOREIGN KEY (token_hash) REFERENCES players (token_hash) ON DELETE CASCADE
      );
      CREATE TABLE claimed_sessions (
        session_id TEXT NOT NULL, token_hash TEXT NOT NULL, claimed_at TEXT NOT NULL,
        PRIMARY KEY (token_hash, session_id),
        FOREIGN KEY (token_hash) REFERENCES players (token_hash) ON DELETE CASCADE
      );
      CREATE TABLE sessions (
        session_id_hash TEXT PRIMARY KEY, owner_token_hash TEXT NOT NULL,
        case_id TEXT NOT NULL, case_number TEXT NOT NULL, case_source TEXT NOT NULL DEFAULT 'official',
        phase TEXT NOT NULL, ai_mode_used TEXT NOT NULL, ai_notice TEXT,
        statements_json TEXT NOT NULL, lie_ledger_json TEXT NOT NULL,
        inspected_evidence_json TEXT NOT NULL, hints_used INTEGER NOT NULL DEFAULT 0,
        revealed_hints_json TEXT NOT NULL, scanner_used INTEGER NOT NULL DEFAULT 0,
        scanner_result_json TEXT, retry_used_count INTEGER NOT NULL DEFAULT 0,
        pressured_witness_ids_json TEXT NOT NULL, submitted_accusation_json TEXT,
        score_json TEXT, reveal_json TEXT, reward_grant_json TEXT, reward_claimed_at TEXT,
        telemetry_json TEXT NOT NULL, last_ask_at INTEGER,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT NOT NULL
      );
      CREATE TABLE interrogation_turns (
        id TEXT PRIMARY KEY, session_id_hash TEXT NOT NULL, witness_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL,
        timestamp_label TEXT NOT NULL, ai_mode TEXT, pressured INTEGER NOT NULL DEFAULT 0,
        confronted_evidence_id TEXT, confronted_evidence_label TEXT,
        input_modality TEXT NOT NULL DEFAULT 'text', created_at TEXT NOT NULL,
        FOREIGN KEY (session_id_hash) REFERENCES sessions (session_id_hash) ON DELETE CASCADE
      );
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY, owner_token_hash TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, photo_url TEXT,
        password_hash TEXT, role TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'admin')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        email_verified INTEGER NOT NULL DEFAULT 0, failed_login_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT, last_login_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY (owner_token_hash) REFERENCES players (token_hash) ON DELETE RESTRICT
      );
      CREATE TABLE auth_identities (
        provider TEXT NOT NULL, provider_subject TEXT NOT NULL, account_id TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (provider, provider_subject),
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
      );
      CREATE TABLE auth_sessions (
        auth_token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, user_agent_hash TEXT,
        created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT,
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
      );
      CREATE TABLE linked_guests (
        guest_token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, linked_at TEXT NOT NULL, summary_json TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
      );
      CREATE TABLE audit_logs (
        id TEXT PRIMARY KEY, actor_account_id TEXT, action TEXT NOT NULL,
        target_account_id TEXT, metadata_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);
    v3Db
      .prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
      .run(1, 'v3_phase1_initial_profile_schema', '2026-12-28T00:00:00.000Z');
    v3Db
      .prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
      .run(2, 'v3_phase2a_durable_sessions', '2026-12-29T00:00:00.000Z');
    v3Db
      .prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
      .run(3, 'v3_phase2b_accounts_identity_rbac', '2026-12-29T00:00:00.000Z');
    const legacyHash = crypto.createHash('sha256').update('acct:legacy-v3-id').digest('hex');
    const legacyPwdHash = await hashPassword('LegacyPassword1!');
    v3Db
      .prepare(
        `INSERT INTO players VALUES (?, 510, 2, 1, 2, '["case_0427"]', '["magnifying_glass"]', '[]', '[]', '[]', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')`,
      )
      .run(legacyHash);
    v3Db
      .prepare(
        `INSERT INTO accounts VALUES ('legacy-v3-id', ?, 'legacy@example.com', 'Legacy User', NULL, ?, 'player', 'active', 0, 0, NULL, NULL, '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')`,
      )
      .run(legacyHash, legacyPwdHash);
    v3Db.close();

    const migrated = createRepositories({ provider: 'sqlite', sqlitePath: migPath });
    try {
      const inspectDb = new DatabaseSync(migPath);
      const versions = (
        inspectDb.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all() as Array<{
          version: number;
        }>
      ).map((r) => Number(r.version));
      assert.ok([1, 2, 3, 4].every((v) => versions.includes(v)), `Expected migrations 1-4, got ${versions.join(',')}`);
      inspectDb.close();

      const legacyAcc = await migrated.accountRepo.findById('legacy-v3-id');
      assert.ok(legacyAcc);
      assert.equal(legacyAcc.email, 'legacy@example.com');
      assert.equal(legacyAcc.username, null, 'Existing v3 accounts must migrate with username=null');
      assert.equal((await migrated.profileRepo.findByTokenHash(legacyHash))?.xp, 510);

      // Multiple NULL usernames are allowed by partial unique index
      const secondNull = await migrated.accountRepo.createLocalAccount({
        email: 'null2@example.com',
        displayName: 'Null Two',
        passwordHash: legacyPwdHash,
      });
      assert.equal(secondNull.username, null);

      // Duplicate non-null username rejected at repository layer
      await migrated.accountRepo.updateProfile('legacy-v3-id', { username: 'inspector_one' });
      await assert.rejects(
        () => migrated.accountRepo.updateProfile(secondNull.id, { username: 'inspector_one' }),
        (err: unknown) => err instanceof DuplicateUsernameError && err.code === 'USERNAME_EXISTS',
      );
    } finally {
      migrated.close();
    }

    // ------------------------------------------------------------------
    // 3. HTTP registration optional username + PATCH /api/auth/profile
    // ------------------------------------------------------------------
    await withIsolatedTestEnv({ provider: 'sqlite' }, async (ctx) => {
      // Unauthenticated PATCH rejected
      assert.equal(
        (
          await ctx.request('/api/auth/profile', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ displayName: 'Nobody' }),
          })
        ).status,
        401,
      );

      // Register without username (backward compatible)
      const regA = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'alpha@example.com',
          password: 'AlphaPassword1!',
          displayName: 'Alpha',
        }),
      });
      assert.equal(regA.status, 201);
      const cookieA = extractCookiePair(regA, config.authCookieName)!;
      const bodyA = (await regA.json()) as { account: { id: string; username: string | null } };
      assert.equal(bodyA.account.username, null);

      // Register with valid mixed-case username -> normalized
      const regB = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'beta@example.com',
          password: 'BetaPassword1!',
          displayName: 'Beta',
          username: '  Noir_Sleuth_01 ',
        }),
      });
      assert.equal(regB.status, 201);
      const cookieB = extractCookiePair(regB, config.authCookieName)!;
      const bodyB = (await regB.json()) as { account: { id: string; username: string | null } };
      assert.equal(bodyB.account.username, 'noir_sleuth_01');

      // Duplicate username on register -> 409 USERNAME_EXISTS
      const regDupUser = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'gamma@example.com',
          password: 'GammaPassword1!',
          displayName: 'Gamma',
          username: 'NOIR_SLEUTH_01',
        }),
      });
      assert.equal(regDupUser.status, 409);
      assert.equal(((await regDupUser.json()) as { error: string }).error, 'USERNAME_EXISTS');

      // Reserved/invalid username on register -> 400 VALIDATION_ERROR
      for (const badUsername of ['ab', 'bad-name', 'admin', 'narrator', 'SYSTEM', 123]) {
        const res = await ctx.request('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `bad_${String(badUsername)}@example.com`,
            password: 'BadUserPassword1!',
            displayName: 'Bad',
            username: badUsername,
          }),
        });
        assert.equal(res.status, 400);
        assert.equal(((await res.json()) as { error: string }).error, 'VALIDATION_ERROR');
      }

      // CSRF protection on PATCH /api/auth/profile
      assert.equal(
        (
          await ctx.request('/api/auth/profile', {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Cookie: cookieA,
              Origin: 'https://evil.example',
              Host: '127.0.0.1:3000',
            },
            body: JSON.stringify({ displayName: 'CSRF' }),
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await ctx.request('/api/auth/profile', {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Cookie: cookieA,
              'Sec-Fetch-Site': 'cross-site',
            },
            body: JSON.stringify({ displayName: 'CSRF' }),
          })
        ).status,
        403,
      );

      // Empty body, array, unknown key, and forbidden privileged fields rejected
      for (const badBody of [
        [],
        {},
        { unknownKey: 'x' },
        { id: bodyB.account.id },
        { email: 'hijack@example.com' },
        { role: 'admin' },
        { status: 'disabled' },
        { emailVerified: true },
        { password: 'NewPassword123!' },
        { passwordHash: 'fake' },
        { ownerTokenHash: 'fake' },
        { xp: 9999 },
        { providers: ['firebase_google'] },
      ]) {
        const res = await ctx.request('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookieA },
          body: JSON.stringify(badBody),
        });
        assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(badBody)}`);
      }
    });

    // Separate isolated app so profileUpdateLimiter (20/15m) covers full happy + photo tests
    await withIsolatedTestEnv({ provider: 'sqlite' }, async (ctx) => {
      const regA = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'alpha@example.com',
          password: 'AlphaPassword1!',
          displayName: 'Alpha',
        }),
      });
      assert.equal(regA.status, 201);
      const cookieA = extractCookiePair(regA, config.authCookieName)!;
      const bodyA = (await regA.json()) as { account: { id: string; username: string | null } };

      const regB = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'beta@example.com',
          password: 'BetaPassword1!',
          displayName: 'Beta',
          username: 'noir_sleuth_01',
        }),
      });
      assert.equal(regB.status, 201);
      const cookieB = extractCookiePair(regB, config.authCookieName)!;

      // Malicious photoUrl rejected
      for (const badPhoto of [
        'javascript:alert(1)',
        'data:image/svg+xml,<svg/>',
        'http://insecure.example/p.png',
        'https://user:pass@example.com/p.png',
        '/src/assets/../secret.jpg',
        `https://example.com/${'z'.repeat(510)}.png`,
      ]) {
        const res = await ctx.request('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookieA },
          body: JSON.stringify({ photoUrl: badPhoto }),
        });
        assert.equal(res.status, 400, `Expected 400 for photoUrl ${badPhoto}`);
      }

      // Valid profile updates (displayName, username, https photoUrl)
      const patchA = await ctx.request('/api/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({
          displayName: '  Detective Alpha  ',
          username: '  Alpha_Case_7 ',
          photoUrl: 'https://example.com/alpha.png',
        }),
      });
      assert.equal(patchA.status, 200);
      const patchABody = (await patchA.json()) as {
        account: {
          id: string;
          email: string;
          username: string | null;
          displayName: string;
          photoUrl: string | null;
          role: string;
        };
      };
      assert.equal(patchABody.account.id, bodyA.account.id);
      assert.equal(patchABody.account.email, 'alpha@example.com');
      assert.equal(patchABody.account.username, 'alpha_case_7');
      assert.equal(patchABody.account.displayName, 'Detective Alpha');
      assert.equal(patchABody.account.photoUrl, 'https://example.com/alpha.png');
      assert.equal(patchABody.account.role, 'player');
      assertNoSecrets(patchABody, 'PATCH /api/auth/profile');

      // Local bundled asset preset allowed
      const patchPreset = await ctx.request('/api/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ photoUrl: '/src/assets/images/portrait_rao.jpg' }),
      });
      assert.equal(patchPreset.status, 200);
      assert.equal(
        ((await patchPreset.json()) as { account: { photoUrl: string } }).account.photoUrl,
        '/src/assets/images/portrait_rao.jpg',
      );

      // Keeping own username succeeds; claiming another account's username fails 409
      assert.equal(
        (
          await ctx.request('/api/auth/profile', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: cookieA },
            body: JSON.stringify({ username: 'ALPHA_CASE_7' }),
          })
        ).status,
        200,
      );
      const collisionRes = await ctx.request('/api/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ username: 'noir_sleuth_01' }),
      });
      assert.equal(collisionRes.status, 409);
      assert.equal(((await collisionRes.json()) as { error: string }).error, 'USERNAME_EXISTS');

      // Clearing username & photoUrl frees the username for Beta
      const clearRes = await ctx.request('/api/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ username: null, photoUrl: null }),
      });
      assert.equal(clearRes.status, 200);
      const cleared = ((await clearRes.json()) as { account: { username: null; photoUrl: null } })
        .account;
      assert.equal(cleared.username, null);
      assert.equal(cleared.photoUrl, null);

      // Concurrent username claim race: strictly 1 wins (200), 1 conflicts (409)
      const [raceA, raceB] = await Promise.all([
        ctx.request('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookieA },
          body: JSON.stringify({ username: 'contested_handle' }),
        }),
        ctx.request('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookieB },
          body: JSON.stringify({ username: 'contested_handle' }),
        }),
      ]);
      const statuses = [raceA.status, raceB.status].sort();
      assert.deepEqual(statuses, [200, 409], 'Strictly one concurrent claim must succeed');

      // Audit log records profile_updated with sanitized metadata only
      const logs = await ctx.accountRepo.listAuditLogs(50);
      const profLog = logs.find((l) => l.action === 'profile_updated');
      assert.ok(profLog);
      const logJson = JSON.stringify(profLog);
      assert.ok(!logJson.includes('alpha@example.com'));
      assert.ok(!logJson.includes('https://example.com/alpha.png'));

      // Invalid/revoked cookie fails closed (401 + cleared)
      const invalidPatch = await ctx.request('/api/auth/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${config.authCookieName}=bad`,
        },
        body: JSON.stringify({ displayName: 'Invalid' }),
      });
      assert.equal(invalidPatch.status, 401);
      assert.ok(invalidPatch.headers.getSetCookie().some((c) => c.includes('Max-Age=0')));

      // Persistence check via GET /api/auth/me
      const meAfter = await ctx.request('/api/auth/me', { headers: { Cookie: cookieA } });
      assert.equal(meAfter.status, 200);
      const meAfterBody = (await meAfter.json()) as { account: { displayName: string } };
      assert.equal(meAfterBody.account.displayName, 'Detective Alpha');
    });

    // ------------------------------------------------------------------
    // 4. Rate limiting on PATCH /api/auth/profile (20 / 15m)
    // ------------------------------------------------------------------
    await withIsolatedTestEnv({ provider: 'sqlite' }, async (ctx) => {
      const reg = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'ratelimit@example.com',
          password: 'RatePassword1!',
          displayName: 'Rater',
        }),
      });
      const cookie = extractCookiePair(reg, config.authCookieName)!;
      let lastStatus = 0;
      for (let i = 0; i < 21; i++) {
        const res = await ctx.request('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ displayName: `Rater ${i}` }),
        });
        lastStatus = res.status;
        if (i === 20) {
          assert.ok(res.headers.get('retry-after'));
        }
      }
      assert.equal(lastStatus, 429);
    });

    // ------------------------------------------------------------------
    // 5. SQLite close/reopen durability for username & profile updates
    // ------------------------------------------------------------------
    const durablePath = path.join(tmpDir, 'durable-profile.sqlite');
    const b1 = createRepositories({ provider: 'sqlite', sqlitePath: durablePath });
    let accId = '';
    try {
      const created = await b1.accountRepo.createLocalAccount({
        email: 'durable@example.com',
        username: 'durable_one',
        displayName: 'Before Restart',
        passwordHash: await hashPassword('DurablePassword1!'),
      });
      accId = created.id;
      await b1.accountRepo.updateProfile(accId, {
        displayName: 'After Edit',
        username: 'durable_two',
        photoUrl: 'https://example.com/durable.png',
      });
    } finally {
      b1.close();
    }
    const b2 = createRepositories({ provider: 'sqlite', sqlitePath: durablePath });
    try {
      const loaded = await b2.accountRepo.findById(accId);
      assert.equal(loaded?.displayName, 'After Edit');
      assert.equal(loaded?.username, 'durable_two');
      assert.equal(loaded?.photoUrl, 'https://example.com/durable.png');
    } finally {
      b2.close();
    }

    // ------------------------------------------------------------------
    // 6. InMemoryAccountRepository / JSON mode parity
    // ------------------------------------------------------------------
    await withIsolatedTestEnv({ provider: 'json' }, async (ctx) => {
      const reg1 = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'mem1@example.com',
          password: 'MemPassword1!',
          displayName: 'Mem One',
          username: 'mem_handle_1',
        }),
      });
      assert.equal(reg1.status, 201);
      const cookie1 = extractCookiePair(reg1, config.authCookieName)!;

      const reg2 = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'mem2@example.com',
          password: 'MemPassword1!',
          displayName: 'Mem Two',
          username: 'mem_handle_1',
        }),
      });
      assert.equal(reg2.status, 409);

      const reg2Ok = await ctx.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'mem2@example.com',
          password: 'MemPassword1!',
          displayName: 'Mem Two',
        }),
      });
      const cookie2 = extractCookiePair(reg2Ok, config.authCookieName)!;

      const [m1, m2] = await Promise.all([
        ctx.request('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
          body: JSON.stringify({ username: 'mem_race' }),
        }),
        ctx.request('/api/auth/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
          body: JSON.stringify({ username: 'mem_race' }),
        }),
      ]);
      assert.deepEqual([m1.status, m2.status].sort(), [200, 409]);

      // Clearing frees username
      const winnerCookie = m1.status === 200 ? cookie1 : cookie2;
      const loserCookie = m1.status === 200 ? cookie2 : cookie1;
      assert.equal(
        (
          await ctx.request('/api/auth/profile', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: winnerCookie },
            body: JSON.stringify({ username: null }),
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await ctx.request('/api/auth/profile', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Cookie: loserCookie },
            body: JSON.stringify({ username: 'mem_race' }),
          })
        ).status,
        200,
      );

      ctx.accountRepo.clear?.();
      assert.equal(await ctx.accountRepo.count(), 0);
    });

    console.log('PHASE 2B STEP 3A VERIFICATION PASSED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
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

runPhase2bStep3aVerification().catch((err) => {
  console.error('PHASE 2B STEP 3A VERIFICATION FAILED:', err);
  process.exit(1);
});
