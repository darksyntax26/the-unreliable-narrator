import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createOpaqueToken,
  deriveAccountOwnerTokenHash,
  hashOpaqueToken,
  hashPassword,
  isValidEmailFormat,
  normalizeEmail,
  validatePasswordPolicy,
  verifyPassword,
} from '../server/auth/password.js';
import { config } from '../server/config.js';
import {
  createRawPlayerToken,
  hashPlayerToken,
  resetProfileRepositoryForTest,
  setProfileRepository,
} from '../server/game/profileStore.js';
import {
  resetSessionRepositoryForTest,
  resetSessionsForTest,
  setSessionRepository,
} from '../server/game/sessionStore.js';
import {
  AccountNotFoundError,
  DuplicateEmailError,
  DuplicateIdentityError,
  GuestAlreadyLinkedError,
  LastAdminProtectionError,
  toPublicAccount,
} from '../server/repositories/accountRepository.js';
import { createRepositories } from '../server/repositories/createRepositories.js';
import { hashSessionId } from '../server/repositories/sessionRepository.js';
import type { PlayerProfile } from '../server/types.js';
import {
  createInProcessRequest,
  createIsolatedApp,
  withIsolatedTestEnv,
} from './helpers/testEnv.js';

function makeProfile(tokenHash: string, overrides: Partial<PlayerProfile> = {}): PlayerProfile {
  const nowIso = '2026-12-29T00:00:00.000Z';
  return {
    tokenHash,
    createdAt: nowIso,
    updatedAt: nowIso,
    xp: 0,
    inventory: {
      hintTokens: 2,
      scannerCharges: 1,
      retryTokens: 2,
    },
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

function assertNoSensitiveAccountFields(obj: Record<string, unknown>, label: string): void {
  const forbidden = [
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
  for (const key of forbidden) {
    assert.ok(!(key in obj), `${label}: must not expose sensitive field "${key}"`);
  }
}

async function runPhase2bStep1Verification() {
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

  const prevGeminiKey = config.geminiApiKey;
  config.geminiApiKey = '';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-phase2b-step1-'));
  const sqlitePath = path.join(tmpDir, 'accounts.sqlite');
  let activeBundle: ReturnType<typeof createRepositories> | null = null;

  try {
    // ------------------------------------------------------------------
    // 1. Password policy, scrypt hashing, timing-safe verify & helpers
    // ------------------------------------------------------------------
    assert.equal(validatePasswordPolicy(12345678).valid, false);
    assert.equal(validatePasswordPolicy('short7').valid, false);
    assert.equal(validatePasswordPolicy('player8!').valid, true);
    assert.equal(validatePasswordPolicy('eleven11111', { isAdmin: true }).valid, false);
    assert.equal(validatePasswordPolicy('adminTwelve!', { isAdmin: true }).valid, true);
    assert.equal(validatePasswordPolicy('a'.repeat(129)).valid, false);
    assert.equal(validatePasswordPolicy('good\u0000pass').valid, false);
    assert.equal(validatePasswordPolicy('            ').valid, false);

    await assert.rejects(() => hashPassword(''));
    await assert.rejects(() => hashPassword('x'.repeat(129)));

    const hashA = await hashPassword('CorrectHorseBattery99!');
    const hashB = await hashPassword('CorrectHorseBattery99!');
    assert.notEqual(hashA, hashB, 'Same password must receive unique random salt');
    assert.match(hashA, /^scrypt\$16384\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/);

    assert.equal(await verifyPassword('CorrectHorseBattery99!', hashA), true);
    assert.equal(await verifyPassword('WrongPassword!', hashA), false);
    assert.equal(await verifyPassword('', hashA), false);
    assert.equal(await verifyPassword('x'.repeat(129), hashA), false);
    assert.equal(await verifyPassword(null, hashA), false);
    // Missing/external-only null hash & malformed/inflated-cost hashes must fail cleanly
    assert.equal(await verifyPassword('CorrectHorseBattery99!', null), false);
    assert.equal(await verifyPassword('CorrectHorseBattery99!', undefined), false);
    assert.equal(await verifyPassword('CorrectHorseBattery99!', 'not-a-valid-hash'), false);
    assert.equal(
      await verifyPassword(
        'CorrectHorseBattery99!',
        `scrypt$99999999$8$1$${'ab'.repeat(16)}$${'cd'.repeat(64)}`,
      ),
      false,
    );
    assert.equal(
      await verifyPassword('CorrectHorseBattery99!', 'scrypt$16384$8$1$0011$2233'),
      false,
    );
    assert.equal(
      await verifyPassword(
        'CorrectHorseBattery99!',
        `scrypt$16384$8$1$${'zz'.repeat(16)}$${'cd'.repeat(64)}`,
      ),
      false,
    );

    const opaque1 = createOpaqueToken();
    const opaque2 = createOpaqueToken();
    assert.match(opaque1, /^[a-f0-9]{64}$/);
    assert.notEqual(opaque1, opaque2);
    assert.equal(hashOpaqueToken(opaque1), hashOpaqueToken(opaque1));
    assert.notEqual(hashOpaqueToken(opaque1), opaque1);
    const derivedA = deriveAccountOwnerTokenHash('acct-1');
    const derivedB = deriveAccountOwnerTokenHash('acct-2');
    assert.match(derivedA, /^[a-f0-9]{64}$/);
    assert.notEqual(derivedA, derivedB);
    assert.notEqual(derivedA, hashOpaqueToken('acct-1'));
    assert.equal(normalizeEmail('  Alice@Example.COM '), 'alice@example.com');
    assert.equal(normalizeEmail(null), '');
    assert.equal(isValidEmailFormat('alice@example.com'), true);
    assert.equal(isValidEmailFormat('bad-email'), false);
    assert.equal(isValidEmailFormat(`${'a'.repeat(250)}@b.co`), false);

    // ------------------------------------------------------------------
    // 2. Additive migration v1/v2 -> v3 preserves existing guest & session
    // ------------------------------------------------------------------
    const legacyGuestRaw = createRawPlayerToken();
    const legacyGuestHash = hashPlayerToken(legacyGuestRaw);
    const legacySessionRaw = 'legacy-session-token-for-migration-check-0001';
    const legacySessionHash = hashSessionId(legacySessionRaw);
    const futureExpiry = new Date(Date.now() + 3600_000).toISOString();

    const v2Db = new DatabaseSync(sqlitePath);
    v2Db.exec(`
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
        session_id_hash TEXT PRIMARY KEY,
        owner_token_hash TEXT NOT NULL,
        case_id TEXT NOT NULL,
        case_number TEXT NOT NULL,
        case_source TEXT NOT NULL DEFAULT 'official',
        phase TEXT NOT NULL,
        ai_mode_used TEXT NOT NULL,
        ai_notice TEXT,
        statements_json TEXT NOT NULL,
        lie_ledger_json TEXT NOT NULL,
        inspected_evidence_json TEXT NOT NULL,
        hints_used INTEGER NOT NULL DEFAULT 0,
        revealed_hints_json TEXT NOT NULL,
        scanner_used INTEGER NOT NULL DEFAULT 0,
        scanner_result_json TEXT,
        retry_used_count INTEGER NOT NULL DEFAULT 0,
        pressured_witness_ids_json TEXT NOT NULL,
        submitted_accusation_json TEXT,
        score_json TEXT,
        reveal_json TEXT,
        reward_grant_json TEXT,
        reward_claimed_at TEXT,
        telemetry_json TEXT NOT NULL,
        last_ask_at INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE interrogation_turns (
        id TEXT PRIMARY KEY,
        session_id_hash TEXT NOT NULL,
        witness_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        timestamp_label TEXT NOT NULL,
        ai_mode TEXT,
        pressured INTEGER NOT NULL DEFAULT 0,
        confronted_evidence_id TEXT,
        confronted_evidence_label TEXT,
        input_modality TEXT NOT NULL DEFAULT 'text',
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id_hash) REFERENCES sessions (session_id_hash) ON DELETE CASCADE
      );
    `);
    v2Db
      .prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
      .run(1, 'v3_phase1_initial_profile_schema', '2026-12-28T00:00:00.000Z');
    v2Db
      .prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
      .run(2, 'v3_phase2a_durable_sessions', '2026-12-29T00:00:00.000Z');
    v2Db
      .prepare(
        `INSERT INTO players VALUES (
          ?, 450, 3, 2, 2, '["case_0427","case_0428"]',
          '["magnifying_glass","evidence_camera"]', '["first_case_closed"]',
          '["case_0427"]', '[]', '2026-12-28T00:00:00.000Z', '2026-12-29T00:00:00.000Z'
        )`,
      )
      .run(legacyGuestHash);
    v2Db
      .prepare(
        `INSERT INTO sessions VALUES (
          ?, ?, 'case_0427', '0427', 'official', 'investigating', 'fallback', NULL,
          '[]', '{}', '[]', 0, '[]', 0, NULL, 0, '[]', NULL, NULL, NULL, NULL, NULL,
          '{}', NULL, '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z', ?
        )`,
      )
      .run(legacySessionHash, legacyGuestHash, futureExpiry);
    v2Db.close();

    // Open migrated DB via repository bundle
    activeBundle = createRepositories({ provider: 'sqlite', sqlitePath });
    setProfileRepository(activeBundle.profileRepo);
    setSessionRepository(activeBundle.sessionRepo);
    const request = createInProcessRequest(createIsolatedApp());

    const inspectDb = new DatabaseSync(sqlitePath);
    const versions = (
      inspectDb.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all() as Array<{
        version: number;
      }>
    ).map((r) => Number(r.version));
    for (const requiredVersion of [1, 2, 3]) {
      assert.ok(
        versions.includes(requiredVersion),
        `Migration v${requiredVersion} must be recorded (found: ${versions.join(',')})`,
      );
    }

    const tables = new Set(
      (
        inspectDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name),
    );
    for (const tbl of [
      'accounts',
      'auth_identities',
      'auth_sessions',
      'linked_guests',
      'audit_logs',
    ]) {
      assert.ok(tables.has(tbl), `Missing migration v3 table: ${tbl}`);
    }

    const legacyPlayer = await activeBundle.profileRepo.findByTokenHash(legacyGuestHash);
    assert.ok(legacyPlayer, 'Legacy guest player must survive v2->v3 migration');
    assert.equal(legacyPlayer.xp, 450);
    const legacySess = await activeBundle.sessionRepo.findBySessionId(legacySessionRaw);
    assert.ok(legacySess, 'Legacy active session must survive v2->v3 migration');

    // Fresh in-memory DB migration parity
    const memSqlite = createRepositories({ provider: 'sqlite', sqlitePath: ':memory:' });
    assert.equal(await memSqlite.accountRepo.count(), 0);
    memSqlite.close();

    // ------------------------------------------------------------------
    // 3. Public registration enforces role=player, provider_subject=id, secret hygiene
    // ------------------------------------------------------------------
    const forgedInput = {
      email: '  Alice@Example.COM ',
      displayName: '  Detective Alice  ',
      passwordHash: hashA,
      role: 'admin',
    } as unknown as Parameters<typeof activeBundle.accountRepo.createLocalAccount>[0];

    const alice = await activeBundle.accountRepo.createLocalAccount(forgedInput);
    assert.equal(alice.role, 'player', 'Public registration must NEVER grant admin');
    assert.equal(alice.status, 'active');
    assert.equal(alice.email, 'alice@example.com');
    assert.equal(alice.displayName, 'Detective Alice');
    assert.equal(alice.ownerTokenHash, deriveAccountOwnerTokenHash(alice.id));

    const aliceIdentity = inspectDb
      .prepare('SELECT provider, provider_subject, account_id FROM auth_identities WHERE account_id = ?')
      .get(alice.id) as { provider: string; provider_subject: string; account_id: string };
    assert.equal(aliceIdentity.provider, 'local');
    assert.equal(
      aliceIdentity.provider_subject,
      alice.id,
      'Local provider_subject must be immutable account.id, NOT mutable email',
    );
    assert.notEqual(aliceIdentity.provider_subject, alice.email);

    // Changing email in DB must not break lookup by stable local identity
    inspectDb
      .prepare('UPDATE accounts SET email = ? WHERE id = ?')
      .run('alice.renamed@example.com', alice.id);
    const aliceByIdAfterRename = await activeBundle.accountRepo.findByIdentity('local', alice.id);
    assert.equal(aliceByIdAfterRename?.id, alice.id);
    assert.equal(aliceByIdAfterRename?.email, 'alice.renamed@example.com');
    assert.equal(await activeBundle.accountRepo.findByEmail('alice@example.com'), undefined);
    // Restore original email for subsequent uniqueness check
    inspectDb
      .prepare('UPDATE accounts SET email = ? WHERE id = ?')
      .run('alice@example.com', alice.id);

    const alicePublic = toPublicAccount(
      alice,
      await activeBundle.accountRepo.getProvidersForAccount(alice.id),
    );
    assertNoSensitiveAccountFields(
      alicePublic as unknown as Record<string, unknown>,
      'toPublicAccount',
    );
    assert.deepEqual(alicePublic.providers, ['local']);

    // ------------------------------------------------------------------
    // 4. Uniqueness, CHECK constraints, and ON DELETE RESTRICT
    // ------------------------------------------------------------------
    await assert.rejects(
      () =>
        activeBundle!.accountRepo.createLocalAccount({
          email: 'ALICE@example.com',
          displayName: 'Clone',
          passwordHash: hashB,
        }),
      (err: unknown) => err instanceof DuplicateEmailError && err.code === 'EMAIL_EXISTS',
    );

    assert.throws(() => {
      inspectDb
        .prepare(
          'INSERT INTO auth_identities (provider, provider_subject, account_id, created_at) VALUES (?, ?, ?, ?)',
        )
        .run('local', alice.id, alice.id, new Date().toISOString());
    }, /UNIQUE constraint failed/i);
    assert.equal(new DuplicateIdentityError().code, 'IDENTITY_EXISTS');

    assert.throws(() => {
      inspectDb
        .prepare(
          `INSERT INTO accounts (
            id, owner_token_hash, email, display_name, role, status, created_at, updated_at
          ) VALUES ('bad-role', 'bad-hash-1', 'badrole@example.com', 'Bad', 'superadmin', 'active', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')`,
        )
        .run();
    }, /CHECK constraint failed/i);

    assert.throws(() => {
      inspectDb
        .prepare(
          `INSERT INTO accounts (
            id, owner_token_hash, email, display_name, role, status, created_at, updated_at
          ) VALUES ('bad-status', 'bad-hash-2', 'badstatus@example.com', 'Bad', 'player', 'banned', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')`,
        )
        .run();
    }, /CHECK constraint failed/i);

    inspectDb.exec('PRAGMA foreign_keys = ON;');
    assert.throws(() => {
      inspectDb.prepare('DELETE FROM players WHERE token_hash = ?').run(alice.ownerTokenHash);
    }, /FOREIGN KEY constraint failed/i);

    // ------------------------------------------------------------------
    // 5. Admin provisioning & last-active-admin protection
    // ------------------------------------------------------------------
    const admin1 = await activeBundle.accountRepo.provisionAdminAccount({
      email: 'admin1@example.com',
      displayName: 'Lead Admin',
      passwordHash: hashA,
    });
    assert.equal(admin1.role, 'admin');

    await assert.rejects(
      () => activeBundle!.accountRepo.updateRole(admin1.id, 'player', admin1.id),
      (err: unknown) => err instanceof LastAdminProtectionError && err.code === 'LAST_ADMIN_REQUIRED',
    );
    await assert.rejects(
      () => activeBundle!.accountRepo.updateStatus(admin1.id, 'disabled', admin1.id),
      (err: unknown) => err instanceof LastAdminProtectionError && err.code === 'LAST_ADMIN_REQUIRED',
    );

    const admin2 = await activeBundle.accountRepo.provisionAdminAccount({
      email: 'admin2@example.com',
      displayName: 'Backup Admin',
      passwordHash: hashB,
      actorAccountId: admin1.id,
    });
    const demotedAdmin1 = await activeBundle.accountRepo.updateRole(admin1.id, 'player', admin2.id);
    assert.equal(demotedAdmin1.role, 'player');
    await assert.rejects(
      () => activeBundle!.accountRepo.updateStatus(admin2.id, 'disabled', admin2.id),
      (err: unknown) => err instanceof LastAdminProtectionError,
    );

    // ------------------------------------------------------------------
    // 6. Auth sessions, disable revocation, password change & lockout
    // ------------------------------------------------------------------
    const rawAuth1 = createOpaqueToken();
    const rawAuth2 = createOpaqueToken();
    const rawExpired = createOpaqueToken();
    const authHash1 = hashOpaqueToken(rawAuth1);
    const authHash2 = hashOpaqueToken(rawAuth2);
    const expiredHash = hashOpaqueToken(rawExpired);

    await activeBundle.accountRepo.createAuthSession({
      authTokenHash: expiredHash,
      accountId: alice.id,
      ttlMs: -5000,
    });
    assert.equal(
      await activeBundle.accountRepo.findValidAuthSessionByTokenHash(expiredHash),
      undefined,
    );

    await activeBundle.accountRepo.createAuthSession({
      authTokenHash: authHash1,
      accountId: alice.id,
      ttlMs: 3600_000,
      userAgentHash: hashOpaqueToken('ua-1'),
    });
    await activeBundle.accountRepo.createAuthSession({
      authTokenHash: authHash2,
      accountId: alice.id,
      ttlMs: 3600_000,
    });
    // Raw bearer tokens must never appear at rest
    const storedSessCount = inspectDb
      .prepare('SELECT COUNT(*) AS cnt FROM auth_sessions WHERE auth_token_hash IN (?, ?)')
      .get(rawAuth1, rawAuth2) as { cnt: number };
    assert.equal(Number(storedSessCount.cnt), 0);
    // Expired session pruned on subsequent create
    const expiredStillPresent = inspectDb
      .prepare('SELECT COUNT(*) AS cnt FROM auth_sessions WHERE auth_token_hash = ?')
      .get(expiredHash) as { cnt: number };
    assert.equal(Number(expiredStillPresent.cnt), 0);

    assert.equal(await activeBundle.accountRepo.countActiveAuthSessions(alice.id), 2);
    const ctx1 = await activeBundle.accountRepo.findValidAuthSessionByTokenHash(authHash1);
    assert.equal(ctx1?.account.id, alice.id);
    assert.deepEqual(ctx1?.providers, ['local']);

    // Failed logins lock at threshold 5, then updatePasswordHash clears lock & revokes OTHER sessions
    for (let i = 1; i <= 4; i++) {
      const f: { failedLoginAttempts: number; lockedUntil: string | null } =
        await activeBundle.accountRepo.recordFailedLogin(alice.id, 5, 15 * 60_000);
      assert.equal(f.failedLoginAttempts, i);
      assert.equal(f.lockedUntil, null);
    }
    const fifth = await activeBundle.accountRepo.recordFailedLogin(alice.id, 5, 15 * 60_000);
    assert.equal(fifth.failedLoginAttempts, 5);
    assert.ok(fifth.lockedUntil && Date.parse(fifth.lockedUntil) > Date.now());

    const hashNew = await hashPassword('NewStrongPassword123!');
    await activeBundle.accountRepo.updatePasswordHash(alice.id, hashNew, {
      exceptAuthTokenHash: authHash1,
    });
    assert.ok(await activeBundle.accountRepo.findValidAuthSessionByTokenHash(authHash1));
    assert.equal(await activeBundle.accountRepo.findValidAuthSessionByTokenHash(authHash2), undefined);
    const aliceAfterPwd = await activeBundle.accountRepo.findById(alice.id);
    assert.equal(aliceAfterPwd?.failedLoginAttempts, 0);
    assert.equal(aliceAfterPwd?.lockedUntil, null);
    assert.equal(await verifyPassword('NewStrongPassword123!', aliceAfterPwd?.passwordHash), true);

    await activeBundle.accountRepo.clearFailedLoginsAndTouchLogin(alice.id);
    assert.ok((await activeBundle.accountRepo.findById(alice.id))?.lastLoginAt);

    // Disable revokes remaining sessions immediately
    await activeBundle.accountRepo.updateStatus(alice.id, 'disabled', admin2.id);
    assert.equal(await activeBundle.accountRepo.findValidAuthSessionByTokenHash(authHash1), undefined);
    assert.equal(await activeBundle.accountRepo.countActiveAuthSessions(alice.id), 0);
    await activeBundle.accountRepo.updateStatus(alice.id, 'active', admin2.id);

    // Single revoke semantics
    const rawAuth3 = createOpaqueToken();
    const authHash3 = hashOpaqueToken(rawAuth3);
    await activeBundle.accountRepo.createAuthSession({
      authTokenHash: authHash3,
      accountId: alice.id,
      ttlMs: 3600_000,
    });
    assert.equal(await activeBundle.accountRepo.revokeAuthSessionByTokenHash(authHash3), true);
    assert.equal(await activeBundle.accountRepo.revokeAuthSessionByTokenHash(authHash3), false);

    // Display name update & missing account error
    const renamed = await activeBundle.accountRepo.updateDisplayName(
      alice.id,
      `  ${'Z'.repeat(100)}  `,
    );
    assert.equal(renamed.displayName.length, 80);
    await assert.rejects(
      () => activeBundle!.accountRepo.updateDisplayName('nonexistent-id', 'Nobody'),
      (err: unknown) => err instanceof AccountNotFoundError,
    );

    // ------------------------------------------------------------------
    // 7. Atomic guest-to-account migration (anti-farming MAX + session rebind)
    // ------------------------------------------------------------------
    const bob = await activeBundle.accountRepo.createLocalAccount({
      email: 'bob@example.com',
      displayName: 'Bob',
      passwordHash: hashA,
    });
    await activeBundle.profileRepo.withProfileLock(
      bob.ownerTokenHash,
      () => makeProfile(bob.ownerTokenHash),
      (p) => {
        p.xp = 120;
        p.inventory = { hintTokens: 3, scannerCharges: 1, retryTokens: 2 };
        p.achievements = ['first_case_closed'];
        p.caseProgress = {
          case_0427: {
            caseId: 'case_0427',
            attempts: 1,
            completed: false,
            perfectCleared: false,
            bestScore: 30,
            bestLiesIdentified: 1,
            lastPlayedAt: '2026-12-28T10:00:00.000Z',
          },
        };
        p.discoveredCluesByCase = {
          case_0427: { c1: 'connected', c2: 'undiscovered' },
        };
        p.solvedPuzzlesByCase = { case_0427: ['p1'] };
        return { result: undefined, persist: true };
      },
    );

    const guestRaw = createRawPlayerToken();
    const guestHash = hashPlayerToken(guestRaw);
    await activeBundle.profileRepo.withProfileLock(
      guestHash,
      () => makeProfile(guestHash),
      (p) => {
        p.xp = 200;
        p.inventory = { hintTokens: 2, scannerCharges: 3, retryTokens: 5 };
        p.unlockedCaseIds = ['case_0427', 'case_0428'];
        p.achievements = ['first_case_closed', 'clue_hunter'];
        p.caseProgress = {
          case_0427: {
            caseId: 'case_0427',
            attempts: 2,
            completed: true,
            perfectCleared: false,
            bestScore: 45,
            bestLiesIdentified: 2,
            lastPlayedAt: '2026-12-29T10:00:00.000Z',
            firstClearedAt: '2026-12-29T10:00:00.000Z',
          },
        };
        p.discoveredCluesByCase = {
          // c1 must NOT regress from connected -> collected; c2 must advance to inspected
          case_0427: { c1: 'collected', c2: 'inspected' },
        };
        p.solvedPuzzlesByCase = { case_0427: ['p1', 'p2'] };
        return { result: undefined, persist: true };
      },
    );

    // Start two real game sessions for the guest; expire one in SQLite
    const startActive = (await (
      await request('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': guestRaw },
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    const startExpired = (await (
      await request('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': guestRaw },
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    assert.ok(startActive.sessionId && startExpired.sessionId);

    const activeSessHash = hashSessionId(startActive.sessionId);
    const expiredSessHash = hashSessionId(startExpired.sessionId);
    inspectDb
      .prepare('UPDATE sessions SET expires_at = ? WHERE session_id_hash = ?')
      .run('2020-01-01T00:00:00.000Z', expiredSessHash);

    const migrateRes = await activeBundle.accountRepo.linkAndMigrateGuest({
      accountId: bob.id,
      guestTokenHash: guestHash,
    });
    assert.equal(migrateRes.alreadyLinked, false);
    assert.equal(migrateRes.migrated, true);
    assert.equal(migrateRes.reboundSessionsCount, 1);
    assert.equal(migrateRes.summary?.xpBefore, 120);
    assert.equal(migrateRes.summary?.xpAfter, 200);
    assert.equal(migrateRes.summary?.achievementsAdded, 1);
    assert.equal(migrateRes.summary?.cluesAdvanced, 1);
    assert.equal(migrateRes.summary?.puzzlesMerged, 1);

    const bobProfile = await activeBundle.profileRepo.findByTokenHash(bob.ownerTokenHash);
    assert.ok(bobProfile);
    assert.equal(bobProfile.xp, 200, 'Anti-farming MAX must not sum XP');
    assert.deepEqual(bobProfile.inventory, {
      hintTokens: 3,
      scannerCharges: 3,
      retryTokens: 5,
    });
    assert.deepEqual(bobProfile.unlockedCaseIds.sort(), ['case_0427', 'case_0428']);
    assert.deepEqual(bobProfile.achievements.sort(), ['clue_hunter', 'first_case_closed']);
    assert.equal(bobProfile.caseProgress.case_0427.bestScore, 45);
    assert.equal(bobProfile.caseProgress.case_0427.completed, true);
    assert.equal(bobProfile.discoveredCluesByCase?.case_0427.c1, 'connected');
    assert.equal(bobProfile.discoveredCluesByCase?.case_0427.c2, 'inspected');
    assert.deepEqual(bobProfile.solvedPuzzlesByCase?.case_0427.sort(), ['p1', 'p2']);

    // Unexpired session rebound to Bob; expired session stays on guest
    const activeSessRow = inspectDb
      .prepare('SELECT owner_token_hash FROM sessions WHERE session_id_hash = ?')
      .get(activeSessHash) as { owner_token_hash: string };
    const expiredSessRow = inspectDb
      .prepare('SELECT owner_token_hash FROM sessions WHERE session_id_hash = ?')
      .get(expiredSessHash) as { owner_token_hash: string };
    assert.equal(activeSessRow.owner_token_hash, bob.ownerTokenHash);
    assert.equal(expiredSessRow.owner_token_hash, guestHash);

    // Old guest token can no longer resume the rebound session (403 on explicit ID, 404 on latest)
    const oldGuestResume = await request('/api/session/resume', {
      headers: { 'X-Player-Token': guestRaw, 'X-Session-Id': startActive.sessionId },
    });
    assert.equal(oldGuestResume.status, 403);
    const oldGuestResumeLatest = await request('/api/session/resume', {
      headers: { 'X-Player-Token': guestRaw },
    });
    assert.equal(oldGuestResumeLatest.status, 404);

    // Audit log contains zero raw tokens or guest hash
    const logs = await activeBundle.accountRepo.listAuditLogs(50);
    const migrateLog = logs.find((l) => l.action === 'guest_migrated' && l.targetAccountId === bob.id);
    assert.ok(migrateLog);
    const serializedLog = JSON.stringify(migrateLog);
    assert.ok(!serializedLog.includes(guestRaw));
    assert.ok(!serializedLog.includes(guestHash));
    assert.ok(!serializedLog.includes(startActive.sessionId));

    // Idempotent same-account re-link
    const relinkSame = await activeBundle.accountRepo.linkAndMigrateGuest({
      accountId: bob.id,
      guestTokenHash: guestHash,
    });
    assert.equal(relinkSame.alreadyLinked, true);
    assert.equal(relinkSame.migrated, false);
    assert.equal(relinkSame.reboundSessionsCount, 0);

    // Linking same guest to a DIFFERENT account must throw
    await assert.rejects(
      () =>
        activeBundle!.accountRepo.linkAndMigrateGuest({
          accountId: alice.id,
          guestTokenHash: guestHash,
        }),
      (err: unknown) =>
        err instanceof GuestAlreadyLinkedError && err.code === 'GUEST_ALREADY_LINKED',
    );

    // Linking account's own ownerTokenHash & unknown guest
    const selfLink = await activeBundle.accountRepo.linkAndMigrateGuest({
      accountId: bob.id,
      guestTokenHash: bob.ownerTokenHash,
    });
    assert.equal(selfLink.alreadyLinked, true);
    assert.equal(selfLink.migrated, false);

    const emptyLink = await activeBundle.accountRepo.linkAndMigrateGuest({
      accountId: bob.id,
      guestTokenHash: hashPlayerToken(createRawPlayerToken()),
    });
    assert.equal(emptyLink.alreadyLinked, false);
    assert.equal(emptyLink.migrated, false);

    // ------------------------------------------------------------------
    // 8. Real SQLite ROLLBACK on failure mid-migration (trigger-based)
    // ------------------------------------------------------------------
    const carol = await activeBundle.accountRepo.createLocalAccount({
      email: 'carol@example.com',
      displayName: 'Carol',
      passwordHash: hashA,
    });
    const rbGuestRaw = createRawPlayerToken();
    const rbGuestHash = hashPlayerToken(rbGuestRaw);
    await activeBundle.profileRepo.withProfileLock(
      rbGuestHash,
      () => makeProfile(rbGuestHash),
      (p) => {
        p.xp = 999;
        return { result: undefined, persist: true };
      },
    );
    const rbStart = (await (
      await request('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': rbGuestRaw },
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    const rbSessHash = hashSessionId(rbStart.sessionId);

    inspectDb.exec(`
      CREATE TRIGGER fail_linked_guest
      BEFORE INSERT ON linked_guests
      BEGIN
        SELECT RAISE(ABORT, 'simulated_migration_failure');
      END;
    `);
    await assert.rejects(
      () =>
        activeBundle!.accountRepo.linkAndMigrateGuest({
          accountId: carol.id,
          guestTokenHash: rbGuestHash,
        }),
      /simulated_migration_failure/,
    );

    // Every single mutation in the failed tx must have rolled back
    assert.equal((await activeBundle.profileRepo.findByTokenHash(carol.ownerTokenHash))?.xp, 0);
    const rbSessAfterFail = inspectDb
      .prepare('SELECT owner_token_hash FROM sessions WHERE session_id_hash = ?')
      .get(rbSessHash) as { owner_token_hash: string };
    assert.equal(rbSessAfterFail.owner_token_hash, rbGuestHash);
    const rbLinkCount = inspectDb
      .prepare('SELECT COUNT(*) AS cnt FROM linked_guests WHERE guest_token_hash = ?')
      .get(rbGuestHash) as { cnt: number };
    assert.equal(Number(rbLinkCount.cnt), 0);
    const rbAuditCount = inspectDb
      .prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'guest_migrated' AND target_account_id = ?")
      .get(carol.id) as { cnt: number };
    assert.equal(Number(rbAuditCount.cnt), 0);

    // Dropping the trigger allows a clean retry
    inspectDb.exec('DROP TRIGGER fail_linked_guest;');
    const rbRetry = await activeBundle.accountRepo.linkAndMigrateGuest({
      accountId: carol.id,
      guestTokenHash: rbGuestHash,
    });
    assert.equal(rbRetry.migrated, true);
    assert.equal((await activeBundle.profileRepo.findByTokenHash(carol.ownerTokenHash))?.xp, 999);
    const rbSessAfterRetry = inspectDb
      .prepare('SELECT owner_token_hash FROM sessions WHERE session_id_hash = ?')
      .get(rbSessHash) as { owner_token_hash: string };
    assert.equal(rbSessAfterRetry.owner_token_hash, carol.ownerTokenHash);

    // ------------------------------------------------------------------
    // 9. Concurrent guest migration executes strictly once
    // ------------------------------------------------------------------
    const dave = await activeBundle.accountRepo.createLocalAccount({
      email: 'dave@example.com',
      displayName: 'Dave',
      passwordHash: hashA,
    });
    const concGuestRaw = createRawPlayerToken();
    const concGuestHash = hashPlayerToken(concGuestRaw);
    await activeBundle.profileRepo.withProfileLock(
      concGuestHash,
      () => makeProfile(concGuestHash),
      (p) => {
        p.xp = 555;
        return { result: undefined, persist: true };
      },
    );
    const concStart = (await (
      await request('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Player-Token': concGuestRaw },
        body: JSON.stringify({ caseId: 'case_0427' }),
      })
    ).json()) as { sessionId: string };
    assert.ok(concStart.sessionId);

    const concResults = await Promise.all(
      Array.from({ length: 6 }, () =>
        activeBundle!.accountRepo.linkAndMigrateGuest({
          accountId: dave.id,
          guestTokenHash: concGuestHash,
        }),
      ),
    );
    const migratedCount = concResults.filter((r) => r.migrated).length;
    const alreadyLinkedCount = concResults.filter((r) => r.alreadyLinked && !r.migrated).length;
    assert.equal(migratedCount, 1, 'Strictly one concurrent migration may commit');
    assert.equal(alreadyLinkedCount, 5, 'Remaining concurrent calls must see alreadyLinked=true');
    assert.equal((await activeBundle.profileRepo.findByTokenHash(dave.ownerTokenHash))?.xp, 555);
    const concAuditCount = inspectDb
      .prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'guest_migrated' AND target_account_id = ?")
      .get(dave.id) as { cnt: number };
    assert.equal(Number(concAuditCount.cnt), 1);

    inspectDb.close();

    // ------------------------------------------------------------------
    // 10. Close & reopen durability
    // ------------------------------------------------------------------
    activeBundle.close();
    activeBundle = null;

    const reopened = createRepositories({ provider: 'sqlite', sqlitePath });
    activeBundle = reopened;
    const bobReopened = await reopened.accountRepo.findByIdentity('local', bob.id);
    assert.equal(bobReopened?.email, 'bob@example.com');
    assert.equal((await reopened.profileRepo.findByTokenHash(bob.ownerTokenHash))?.xp, 200);
    assert.equal(
      (await reopened.sessionRepo.findBySessionId(startActive.sessionId))?.playerTokenHash,
      bob.ownerTokenHash,
    );
    assert.ok((await reopened.accountRepo.listAuditLogs(20)).length >= 5);
    reopened.close();
    activeBundle = null;

    // ------------------------------------------------------------------
    // 11. SQLite profile pruning protects accounts & preserves guest pruning
    // ------------------------------------------------------------------
    const prunePath = path.join(tmpDir, 'prune.sqlite');
    const pruneBundle = createRepositories({
      provider: 'sqlite',
      sqlitePath: prunePath,
      maxProfiles: 3,
    });
    activeBundle = pruneBundle;
    const pruneDb = new DatabaseSync(prunePath);

    const acct1 = await pruneBundle.accountRepo.createLocalAccount({
      email: 'prune1@example.com',
      displayName: 'Protected One',
      passwordHash: hashA,
    });
    await pruneBundle.profileRepo.withProfileLock(
      acct1.ownerTokenHash,
      () => makeProfile(acct1.ownerTokenHash),
      (p) => {
        p.xp = 111;
        return { result: undefined, persist: true };
      },
    );
    // Backdate Account 1 so it is the OLDEST row in players
    pruneDb
      .prepare('UPDATE players SET updated_at = ? WHERE token_hash = ?')
      .run('2025-01-01T00:00:00.000Z', acct1.ownerTokenHash);

    const g1 = hashPlayerToken(createRawPlayerToken());
    const g2 = hashPlayerToken(createRawPlayerToken());
    const g3 = hashPlayerToken(createRawPlayerToken());
    for (const [hash, ts] of [
      [g1, '2025-02-01T00:00:00.000Z'],
      [g2, '2025-03-01T00:00:00.000Z'],
      [g3, '2025-04-01T00:00:00.000Z'],
    ] as const) {
      await pruneBundle.profileRepo.getOrCreateByTokenHash(hash, () =>
        makeProfile(hash, { createdAt: ts, updatedAt: ts }),
      );
      pruneDb.prepare('UPDATE players SET updated_at = ? WHERE token_hash = ?').run(ts, hash);
    }

    assert.equal(await pruneBundle.profileRepo.count(), 3);
    assert.equal(
      (await pruneBundle.profileRepo.findByTokenHash(acct1.ownerTokenHash))?.xp,
      111,
      'Oldest account-owned profile must never be pruned',
    );
    assert.equal(
      await pruneBundle.profileRepo.findByTokenHash(g1),
      undefined,
      'Oldest guest profile must be pruned first',
    );
    assert.ok(await pruneBundle.profileRepo.findByTokenHash(g2));
    assert.ok(await pruneBundle.profileRepo.findByTokenHash(g3));

    // Adding Accounts 2 & 3 prunes remaining guests G2 & G3 while keeping all accounts
    const acct2 = await pruneBundle.accountRepo.createLocalAccount({
      email: 'prune2@example.com',
      displayName: 'Protected Two',
      passwordHash: hashA,
    });
    const acct3 = await pruneBundle.accountRepo.createLocalAccount({
      email: 'prune3@example.com',
      displayName: 'Protected Three',
      passwordHash: hashB,
    });
    assert.equal(await pruneBundle.profileRepo.findByTokenHash(g2), undefined);
    assert.equal(await pruneBundle.profileRepo.findByTokenHash(g3), undefined);
    assert.ok(await pruneBundle.profileRepo.findByTokenHash(acct1.ownerTokenHash));
    assert.ok(await pruneBundle.profileRepo.findByTokenHash(acct2.ownerTokenHash));
    assert.ok(await pruneBundle.profileRepo.findByTokenHash(acct3.ownerTokenHash));

    // Adding Account 4 beyond maxProfiles (0 guests left) must NOT self-prune or fail FK
    const acct4 = await pruneBundle.accountRepo.createLocalAccount({
      email: 'prune4@example.com',
      displayName: 'Protected Four',
      passwordHash: hashB,
    });
    assert.equal(await pruneBundle.accountRepo.count(), 4);
    assert.equal(await pruneBundle.profileRepo.count(), 4);
    assert.ok(await pruneBundle.profileRepo.findByTokenHash(acct4.ownerTokenHash));

    pruneDb.close();
    pruneBundle.close();
    activeBundle = null;

    // Guest-only pruning behavior remains intact
    const guestPrunePath = path.join(tmpDir, 'guest-prune.sqlite');
    const guestPruneBundle = createRepositories({
      provider: 'sqlite',
      sqlitePath: guestPrunePath,
      maxProfiles: 2,
    });
    activeBundle = guestPruneBundle;
    const guestPruneDb = new DatabaseSync(guestPrunePath);
    const gpHashes = Array.from({ length: 4 }, () => hashPlayerToken(createRawPlayerToken()));
    for (let i = 0; i < gpHashes.length; i++) {
      const ts = `2025-05-0${i + 1}T00:00:00.000Z`;
      await guestPruneBundle.profileRepo.getOrCreateByTokenHash(gpHashes[i], () =>
        makeProfile(gpHashes[i], { createdAt: ts, updatedAt: ts }),
      );
      guestPruneDb
        .prepare('UPDATE players SET updated_at = ? WHERE token_hash = ?')
        .run(ts, gpHashes[i]);
    }
    assert.equal(await guestPruneBundle.profileRepo.count(), 2);
    assert.equal(await guestPruneBundle.profileRepo.findByTokenHash(gpHashes[0]), undefined);
    assert.equal(await guestPruneBundle.profileRepo.findByTokenHash(gpHashes[1]), undefined);
    assert.ok(await guestPruneBundle.profileRepo.findByTokenHash(gpHashes[2]));
    assert.ok(await guestPruneBundle.profileRepo.findByTokenHash(gpHashes[3]));
    guestPruneDb.close();
    guestPruneBundle.close();
    activeBundle = null;

    // ------------------------------------------------------------------
    // 12. InMemoryAccountRepository parity check (provider: 'json')
    // ------------------------------------------------------------------
    await withIsolatedTestEnv({ provider: 'json' }, async (ctx) => {
      assert.equal(ctx.accountRepo.provider, 'memory');
      const memPlayer = await ctx.accountRepo.createLocalAccount({
        email: 'MEM@Example.com',
        displayName: 'Mem Player',
        passwordHash: hashA,
        ...({ role: 'admin' } as Record<string, unknown>),
      });
      assert.equal(memPlayer.role, 'player');
      assert.equal((await ctx.accountRepo.findByIdentity('local', memPlayer.id))?.id, memPlayer.id);
      await assert.rejects(
        () =>
          ctx.accountRepo.createLocalAccount({
            email: 'mem@example.com',
            displayName: 'Dup',
            passwordHash: hashB,
          }),
        (err: unknown) => err instanceof DuplicateEmailError,
      );

      const memAdmin = await ctx.accountRepo.provisionAdminAccount({
        email: 'memadmin@example.com',
        displayName: 'Mem Admin',
        passwordHash: hashA,
      });
      await assert.rejects(
        () => ctx.accountRepo.updateRole(memAdmin.id, 'player', memAdmin.id),
        (err: unknown) => err instanceof LastAdminProtectionError,
      );

      const memOther = await ctx.accountRepo.createLocalAccount({
        email: 'mem2@example.com',
        displayName: 'Mem Two',
        passwordHash: hashB,
      });
      const memGuestRaw = createRawPlayerToken();
      const memGuestHash = hashPlayerToken(memGuestRaw);
      await ctx.repo.withProfileLock(
        memGuestHash,
        () => makeProfile(memGuestHash),
        (p) => {
          p.xp = 333;
          p.inventory.retryTokens = 4;
          p.achievements = ['clue_hunter'];
          return { result: undefined, persist: true };
        },
      );

      // Start one unexpired and one expired session for the guest
      const memStartActive = (await (
        await ctx.request('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Player-Token': memGuestRaw },
          body: JSON.stringify({ caseId: 'case_0427' }),
        })
      ).json()) as { sessionId: string };
      const memStartExpired = (await (
        await ctx.request('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Player-Token': memGuestRaw },
          body: JSON.stringify({ caseId: 'case_0427' }),
        })
      ).json()) as { sessionId: string };
      const expiredObj = await ctx.sessionRepo.findBySessionId(memStartExpired.sessionId);
      assert.ok(expiredObj);
      expiredObj.createdAt = '2020-01-01T00:00:00.000Z';
      await ctx.sessionRepo.save(expiredObj, 1000);

      // Concurrent 6x migration must execute strictly once
      const memConcResults = await Promise.all(
        Array.from({ length: 6 }, () =>
          ctx.accountRepo.linkAndMigrateGuest({
            accountId: memPlayer.id,
            guestTokenHash: memGuestHash,
          }),
        ),
      );
      assert.equal(memConcResults.filter((r) => r.migrated).length, 1);
      assert.equal(memConcResults.filter((r) => r.alreadyLinked && !r.migrated).length, 5);
      const memMigrated = memConcResults.find((r) => r.migrated)!;
      assert.equal(memMigrated.reboundSessionsCount, 1);
      assert.equal((await ctx.repo.findByTokenHash(memPlayer.ownerTokenHash))?.xp, 333);
      assert.equal(
        (await ctx.sessionRepo.findBySessionId(memStartActive.sessionId))?.playerTokenHash,
        memPlayer.ownerTokenHash,
      );
      // Old guest can no longer resume the rebound session
      assert.equal(
        (
          await ctx.request('/api/session/resume', {
            headers: { 'X-Player-Token': memGuestRaw, 'X-Session-Id': memStartActive.sessionId },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await ctx.request('/api/session/resume', {
            headers: { 'X-Player-Token': memGuestRaw },
          })
        ).status,
        404,
      );
      // Single audit log, zero raw tokens/guest hashes
      const memLogs = await ctx.accountRepo.listAuditLogs(50);
      const memMigLogs = memLogs.filter(
        (l) => l.action === 'guest_migrated' && l.targetAccountId === memPlayer.id,
      );
      assert.equal(memMigLogs.length, 1);
      const memLogJson = JSON.stringify(memMigLogs[0]);
      assert.ok(!memLogJson.includes(memGuestRaw));
      assert.ok(!memLogJson.includes(memGuestHash));
      assert.ok(!memLogJson.includes(memStartActive.sessionId));
      // Expired session was NOT rebound (still owned by guest in storage)
      assert.equal(
        await ctx.sessionRepo.findLatestByOwner(memGuestHash),
        undefined,
      );
      const memSessInternal = ctx.sessionRepo as unknown as {
        records: Map<string, { session: { playerTokenHash?: string } }>;
      };
      assert.equal(
        memSessInternal.records.get(hashSessionId(memStartExpired.sessionId))?.session
          .playerTokenHash,
        memGuestHash,
      );

      assert.equal(
        (
          await ctx.accountRepo.linkAndMigrateGuest({
            accountId: memPlayer.id,
            guestTokenHash: memGuestHash,
          })
        ).alreadyLinked,
        true,
      );
      await assert.rejects(
        () =>
          ctx.accountRepo.linkAndMigrateGuest({
            accountId: memOther.id,
            guestTokenHash: memGuestHash,
          }),
        (err: unknown) => err instanceof GuestAlreadyLinkedError,
      );

      // Session-only guest (no profile row) still migrates & rebinds unexpired session
      const memSessOnlyRaw = createRawPlayerToken();
      const memSessOnlyHash = hashPlayerToken(memSessOnlyRaw);
      const templateSess = await ctx.sessionRepo.findBySessionId(memStartActive.sessionId);
      assert.ok(templateSess);
      const sessOnlyId = createOpaqueToken();
      await ctx.sessionRepo.create(
        {
          ...structuredClone(templateSess),
          sessionId: sessOnlyId,
          playerTokenHash: memSessOnlyHash,
          createdAt: new Date().toISOString(),
        },
        3600_000,
      );
      assert.equal(await ctx.repo.findByTokenHash(memSessOnlyHash), undefined);
      const sessOnlyRes = await ctx.accountRepo.linkAndMigrateGuest({
        accountId: memOther.id,
        guestTokenHash: memSessOnlyHash,
      });
      assert.equal(sessOnlyRes.migrated, true);
      assert.equal(sessOnlyRes.reboundSessionsCount, 1);
      assert.equal(
        (await ctx.sessionRepo.findBySessionId(sessOnlyId))?.playerTokenHash,
        memOther.ownerTokenHash,
      );

      // Rollback-equivalent tests: failures mid-migration leave zero partial state
      const memRbAcc = await ctx.accountRepo.createLocalAccount({
        email: 'memrb@example.com',
        displayName: 'Mem Rollback',
        passwordHash: hashA,
      });
      await ctx.repo.withProfileLock(
        memRbAcc.ownerTokenHash,
        () => makeProfile(memRbAcc.ownerTokenHash),
        (p) => {
          p.xp = 11;
          p.achievements = ['first_case_closed'];
          return { result: undefined, persist: true };
        },
      );
      const memRbGuestRaw = createRawPlayerToken();
      const memRbGuestHash = hashPlayerToken(memRbGuestRaw);
      await ctx.repo.withProfileLock(
        memRbGuestHash,
        () => makeProfile(memRbGuestHash),
        (p) => {
          p.xp = 888;
          p.achievements = ['clue_hunter'];
          return { result: undefined, persist: true };
        },
      );
      const memRbStart = (await (
        await ctx.request('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Player-Token': memRbGuestRaw },
          body: JSON.stringify({ caseId: 'case_0427' }),
        })
      ).json()) as { sessionId: string };

      const internalRepo = ctx.accountRepo as unknown as {
        linkedGuests: Map<string, unknown>;
        pushAudit: (...args: unknown[]) => string;
      };
      const origLinkedSet = internalRepo.linkedGuests.set.bind(internalRepo.linkedGuests);
      internalRepo.linkedGuests.set = () => {
        throw new Error('simulated_inmem_link_failure');
      };
      await assert.rejects(
        () =>
          ctx.accountRepo.linkAndMigrateGuest({
            accountId: memRbAcc.id,
            guestTokenHash: memRbGuestHash,
          }),
        /simulated_inmem_link_failure/,
      );
      internalRepo.linkedGuests.set = origLinkedSet;

      // Profile, session owner, linkedGuests, and auditLogs must all be reverted
      const rbAccAfterLinkFail = await ctx.repo.findByTokenHash(memRbAcc.ownerTokenHash);
      assert.equal(rbAccAfterLinkFail?.xp, 11);
      assert.deepEqual(rbAccAfterLinkFail?.achievements, ['first_case_closed']);
      assert.equal(
        (await ctx.sessionRepo.findBySessionId(memRbStart.sessionId))?.playerTokenHash,
        memRbGuestHash,
      );
      assert.equal(
        (await ctx.accountRepo.listAuditLogs(50)).filter(
          (l) => l.action === 'guest_migrated' && l.targetAccountId === memRbAcc.id,
        ).length,
        0,
      );

      // Failure at audit step (after profile write, session rebind, and linkedGuests insert)
      const origPushAudit = internalRepo.pushAudit.bind(internalRepo);
      internalRepo.pushAudit = () => {
        throw new Error('simulated_inmem_audit_failure');
      };
      await assert.rejects(
        () =>
          ctx.accountRepo.linkAndMigrateGuest({
            accountId: memRbAcc.id,
            guestTokenHash: memRbGuestHash,
          }),
        /simulated_inmem_audit_failure/,
      );
      internalRepo.pushAudit = origPushAudit;

      const rbAccAfterAuditFail = await ctx.repo.findByTokenHash(memRbAcc.ownerTokenHash);
      assert.equal(rbAccAfterAuditFail?.xp, 11);
      assert.deepEqual(rbAccAfterAuditFail?.achievements, ['first_case_closed']);
      assert.equal(
        (await ctx.sessionRepo.findBySessionId(memRbStart.sessionId))?.playerTokenHash,
        memRbGuestHash,
      );
      assert.equal(internalRepo.linkedGuests.has(memRbGuestHash), false);

      // Retry now succeeds cleanly
      const rbRetry = await ctx.accountRepo.linkAndMigrateGuest({
        accountId: memRbAcc.id,
        guestTokenHash: memRbGuestHash,
      });
      assert.equal(rbRetry.migrated, true);
      assert.equal(rbRetry.reboundSessionsCount, 1);
      assert.equal((await ctx.repo.findByTokenHash(memRbAcc.ownerTokenHash))?.xp, 888);
      assert.equal(
        (await ctx.sessionRepo.findBySessionId(memRbStart.sessionId))?.playerTokenHash,
        memRbAcc.ownerTokenHash,
      );

      const memAuthHash = hashOpaqueToken(createOpaqueToken());
      await ctx.accountRepo.createAuthSession({
        authTokenHash: memAuthHash,
        accountId: memPlayer.id,
        ttlMs: 60_000,
      });
      assert.ok(await ctx.accountRepo.findValidAuthSessionByTokenHash(memAuthHash));
      await ctx.accountRepo.updateStatus(memPlayer.id, 'disabled', memAdmin.id);
      assert.equal(await ctx.accountRepo.findValidAuthSessionByTokenHash(memAuthHash), undefined);
      ctx.accountRepo.clear?.();
      assert.equal(await ctx.accountRepo.count(), 0);
    });

    // ------------------------------------------------------------------
    // 13. JSON fallback profile pruning protects accounts & keeps guest pruning
    // ------------------------------------------------------------------
    const jsonPrunePath = path.join(tmpDir, 'json-prune.json');
    const jsonPruneBundle = createRepositories({
      provider: 'json',
      jsonPath: jsonPrunePath,
      maxProfiles: 3,
    });
    try {
      const jAcct1 = await jsonPruneBundle.accountRepo.createLocalAccount({
        email: 'jprune1@example.com',
        displayName: 'JSON Protected One',
        passwordHash: hashA,
      });
      await jsonPruneBundle.profileRepo.withProfileLock(
        jAcct1.ownerTokenHash,
        () => makeProfile(jAcct1.ownerTokenHash),
        (p) => {
          p.xp = 222;
          return { result: undefined, persist: true };
        },
      );
      // Backdate Account 1 on disk so it is the OLDEST profile entry
      const diskData = JSON.parse(fs.readFileSync(jsonPrunePath, 'utf-8')) as {
        version: number;
        profiles: Record<string, PlayerProfile>;
      };
      diskData.profiles[jAcct1.ownerTokenHash].updatedAt = '2025-01-01T00:00:00.000Z';
      fs.writeFileSync(jsonPrunePath, JSON.stringify(diskData, null, 2), 'utf-8');

      const jg1 = hashPlayerToken(createRawPlayerToken());
      const jg2 = hashPlayerToken(createRawPlayerToken());
      const jg3 = hashPlayerToken(createRawPlayerToken());
      for (const [hash, ts] of [
        [jg1, '2025-02-01T00:00:00.000Z'],
        [jg2, '2025-03-01T00:00:00.000Z'],
        [jg3, '2025-04-01T00:00:00.000Z'],
      ] as const) {
        await jsonPruneBundle.profileRepo.getOrCreateByTokenHash(hash, () =>
          makeProfile(hash, { createdAt: ts, updatedAt: ts }),
        );
      }

      assert.equal(await jsonPruneBundle.profileRepo.count(), 3);
      assert.equal(
        (await jsonPruneBundle.profileRepo.findByTokenHash(jAcct1.ownerTokenHash))?.xp,
        222,
        'Oldest account-owned JSON profile must never be pruned',
      );
      assert.equal(
        await jsonPruneBundle.profileRepo.findByTokenHash(jg1),
        undefined,
        'Oldest guest JSON profile must be pruned first',
      );
      assert.ok(await jsonPruneBundle.profileRepo.findByTokenHash(jg2));
      assert.ok(await jsonPruneBundle.profileRepo.findByTokenHash(jg3));

      // Adding Accounts 2 & 3 prunes remaining guests while protecting all accounts
      const jAcct2 = await jsonPruneBundle.accountRepo.createLocalAccount({
        email: 'jprune2@example.com',
        displayName: 'JSON Protected Two',
        passwordHash: hashA,
      });
      const jAcct3 = await jsonPruneBundle.accountRepo.createLocalAccount({
        email: 'jprune3@example.com',
        displayName: 'JSON Protected Three',
        passwordHash: hashB,
      });
      assert.equal(await jsonPruneBundle.profileRepo.findByTokenHash(jg2), undefined);
      assert.equal(await jsonPruneBundle.profileRepo.findByTokenHash(jg3), undefined);
      assert.ok(await jsonPruneBundle.profileRepo.findByTokenHash(jAcct1.ownerTokenHash));
      assert.ok(await jsonPruneBundle.profileRepo.findByTokenHash(jAcct2.ownerTokenHash));
      assert.ok(await jsonPruneBundle.profileRepo.findByTokenHash(jAcct3.ownerTokenHash));

      // Adding Account 4 beyond maxProfiles (0 guests left) keeps all 4 accounts
      const jAcct4 = await jsonPruneBundle.accountRepo.createLocalAccount({
        email: 'jprune4@example.com',
        displayName: 'JSON Protected Four',
        passwordHash: hashB,
      });
      assert.equal(await jsonPruneBundle.accountRepo.count(), 4);
      assert.equal(await jsonPruneBundle.profileRepo.count(), 4);
      assert.ok(await jsonPruneBundle.profileRepo.findByTokenHash(jAcct4.ownerTokenHash));
    } finally {
      jsonPruneBundle.close();
    }

    // Guest-only JSON pruning behavior remains intact
    const jsonGuestPrunePath = path.join(tmpDir, 'json-guest-prune.json');
    const jsonGuestPruneBundle = createRepositories({
      provider: 'json',
      jsonPath: jsonGuestPrunePath,
      maxProfiles: 2,
    });
    try {
      const jgpHashes = Array.from({ length: 4 }, () => hashPlayerToken(createRawPlayerToken()));
      for (let i = 0; i < jgpHashes.length; i++) {
        const ts = `2025-05-0${i + 1}T00:00:00.000Z`;
        await jsonGuestPruneBundle.profileRepo.getOrCreateByTokenHash(jgpHashes[i], () =>
          makeProfile(jgpHashes[i], { createdAt: ts, updatedAt: ts }),
        );
      }
      assert.equal(await jsonGuestPruneBundle.profileRepo.count(), 2);
      assert.equal(await jsonGuestPruneBundle.profileRepo.findByTokenHash(jgpHashes[0]), undefined);
      assert.equal(await jsonGuestPruneBundle.profileRepo.findByTokenHash(jgpHashes[1]), undefined);
      assert.ok(await jsonGuestPruneBundle.profileRepo.findByTokenHash(jgpHashes[2]));
      assert.ok(await jsonGuestPruneBundle.profileRepo.findByTokenHash(jgpHashes[3]));
    } finally {
      jsonGuestPruneBundle.close();
    }

    console.log('PHASE 2B STEP 1 VERIFICATION PASSED');
  } finally {
    config.geminiApiKey = prevGeminiKey;
    resetSessionRepositoryForTest();
    resetProfileRepositoryForTest();
    resetSessionsForTest();
    activeBundle?.close();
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

runPhase2bStep1Verification().catch((err) => {
  console.error('PHASE 2B STEP 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
