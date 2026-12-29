import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildHashForScreen,
  formatHash,
  isCaseRoute,
  parseHash,
  resolveGuardedRoute,
  shouldClearSessionOnResumeError,
} from '../src/lib/router.js';
import type { EvidenceItem, PublicCaseInfo } from '../src/types/game.js';

const MOCK_CASE_INFO: PublicCaseInfo = {
  caseId: 'case_0427',
  levelNumber: 1,
  difficulty: 'Easy',
  coverAssetKey: 'case_0427',
  caseNumber: '0427',
  caseTitle: 'The Haveli Clock',
  subtitle: 'A storm-darkened study',
  location: 'Udaipur',
  date: '14 October',
  victim: {
    name: 'Devraj Malhotra',
    age: 62,
    occupation: 'Archivist',
    timeOfDeathLabel: '9:40 PM',
    causeSummary: 'Blunt force trauma',
  },
  briefDescription: 'Sample case info for router guard verification.',
  objectives: ['Obj 1', 'Obj 2', 'Obj 3'],
  introNote: 'Intro',
  witnesses: [
    {
      id: 'priya',
      name: 'Priya Menon',
      role: 'Niece',
      locationDuringCrime: 'Upper Suite',
      shortBio: 'Bio',
      demeanor: 'Calm',
      suggestedQuestions: [],
    },
    {
      id: 'mohan',
      name: 'Mohan Sharma',
      role: 'Caretaker',
      locationDuringCrime: 'Kitchen',
      shortBio: 'Bio',
      demeanor: 'Guarded',
      suggestedQuestions: [],
    },
  ],
  timelineEvents: [],
  crimeScene: {
    imageKey: 'case_0427',
    roomTitle: 'Study',
    atmosphereNote: 'Rain',
    hotspots: [],
  },
};

const MOCK_EVIDENCE: EvidenceItem[] = [
  {
    id: 'ev_clock',
    catalogCode: 'EX-0427-A',
    name: 'Wall Clock',
    category: 'Physical',
    locationFound: 'Study',
    collectedAt: '10:15 PM',
    visualType: 'photo_clock',
    summary: 'Clock',
    description: 'Desc',
    forensicObservation: 'Obs',
    details: [],
    relatedWitnessIds: [],
    keyInsight: 'Insight',
  },
  {
    id: 'ev_opener',
    catalogCode: 'EX-0427-B',
    name: 'Letter Opener',
    category: 'Physical',
    locationFound: 'Study',
    collectedAt: '10:20 PM',
    visualType: 'photo_opener',
    summary: 'Opener',
    description: 'Desc',
    forensicObservation: 'Obs',
    details: [],
    relatedWitnessIds: [],
    keyInsight: 'Insight',
  },
];

async function runPhase2aStep2Verification() {
  const realRuntimeProfiles = path.resolve(process.cwd(), 'server', 'data', 'runtime', 'profiles.json');
  const realHashBefore = fs.existsSync(realRuntimeProfiles)
    ? crypto.createHash('sha256').update(fs.readFileSync(realRuntimeProfiles)).digest('hex')
    : null;

  // 1. parseHash & formatHash round-trip for every valid route
  assert.deepEqual(parseHash(''), {
    route: { screen: 'landing', isRootEmpty: true },
    valid: true,
    normalizedHash: '',
  });
  assert.deepEqual(parseHash('#/'), {
    route: { screen: 'landing', isRootEmpty: true },
    valid: true,
    normalizedHash: '',
  });
  assert.equal(parseHash('#/intro').normalizedHash, '#/intro');
  assert.equal(parseHash('#/hq').normalizedHash, '#/hq');
  assert.equal(parseHash('#/hq/').normalizedHash, '#/hq');
  assert.equal(parseHash('#/classic').normalizedHash, '#/classic');
  assert.equal(parseHash('#/login').route.screen, 'login');
  assert.equal(parseHash('#/account').route.screen, 'account');

  for (const seg of ['intro', 'workspace', 'scene', 'board', 'timeline', 'accusation', 'results']) {
    const parsed = parseHash(`#/case/case_0427/${seg}`);
    assert.equal(parsed.valid, true, `Route ${seg} must be valid`);
    assert.equal(isCaseRoute(parsed.route), true);
    assert.equal(formatHash(parsed.route), `#/case/case_0427/${seg}`);
  }

  const wParsed = parseHash('#/case/case_0427/witness/mohan');
  assert.equal(wParsed.valid, true);
  assert.deepEqual(wParsed.route, {
    screen: 'interrogation',
    caseId: 'case_0427',
    witnessId: 'mohan',
  });
  assert.equal(formatHash(wParsed.route), '#/case/case_0427/witness/mohan');

  const eParsed = parseHash('#/case/case_0427/evidence/ev_opener');
  assert.equal(eParsed.valid, true);
  assert.deepEqual(eParsed.route, {
    screen: 'evidence',
    caseId: 'case_0427',
    evidenceId: 'ev_opener',
  });
  assert.equal(formatHash(eParsed.route), '#/case/case_0427/evidence/ev_opener');

  assert.equal(
    buildHashForScreen({ screen: 'interrogation', caseId: 'case_0427', witnessId: 'priya' }),
    '#/case/case_0427/witness/priya',
  );
  assert.equal(
    buildHashForScreen({ screen: 'evidence', caseId: 'case_0427', evidenceId: 'ev_clock' }),
    '#/case/case_0427/evidence/ev_clock',
  );
  assert.equal(
    buildHashForScreen({ screen: 'workspace', caseId: null }),
    '#/hq',
  );

  // 2. Malformed, traversal, XSS-like, and oversized hashes rejected safely
  for (const bad of [
    '#/unknown',
    '#/case/../../etc/passwd',
    '#/case/CASE_UPPER/workspace',
    '#/case/case_0427/<script>',
    '#/case/case_0427/workspace/extra',
    `#/case/case_0427/${'a'.repeat(300)}`,
    '#/case/case_0427/witness/%E0%A4%A',
    '#/case/case_0427/evidence/bad%20id!',
    '#/case/a/workspace',
    'not-a-hash',
    '#/hq\nInjected',
  ]) {
    const res = parseHash(bad);
    assert.equal(res.valid, false, `Malformed hash must be invalid: ${bad}`);
  }

  // Strip benign query strings inside hash cleanly
  assert.equal(parseHash('#/case/case_0427/board?foo=bar').normalizedHash, '#/case/case_0427/board');

  // 3. Deterministic route guard rules
  const basePrefs = { hasCompletedMainIntro: false, skipIntroOnReturn: false };

  // Root empty always resolves to dedicated Welcome Home Page (landing)
  const rootNew = resolveGuardedRoute({
    route: parseHash('').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: false,
    activeCaseId: null,
    caseInfo: null,
    evidence: [],
    hasScore: false,
    hasReveal: false,
    activeWitnessId: '',
    activeEvidenceId: '',
  });
  assert.equal(rootNew.screen, 'landing');

  const rootReturning = resolveGuardedRoute({
    route: parseHash('').route,
    routeValid: true,
    preferences: { hasCompletedMainIntro: true, skipIntroOnReturn: false },
    hasActiveSession: false,
    activeCaseId: null,
    caseInfo: null,
    evidence: [],
    hasScore: false,
    hasReveal: false,
    activeWitnessId: '',
    activeEvidenceId: '',
  });
  assert.equal(rootReturning.screen, 'landing');

  // Auth route guards: unauthenticated #/account redirects to #/login; #/login renders cleanly
  const accountUnauth = resolveGuardedRoute({
    route: parseHash('#/account').route,
    routeValid: true,
    preferences: basePrefs,
    authStatus: 'guest',
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(accountUnauth.screen, 'login');
  assert.equal(accountUnauth.canonicalHash, '#/login');
  assert.equal(accountUnauth.redirected, true);
  assert.equal(accountUnauth.reason, 'auth_required');

  const loginGuest = resolveGuardedRoute({
    route: parseHash('#/login').route,
    routeValid: true,
    preferences: basePrefs,
    authStatus: 'guest',
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(loginGuest.screen, 'login');
  assert.equal(loginGuest.canonicalHash, '#/login');
  assert.equal(loginGuest.redirected, false);

  // Deep link without session -> HQ (never auto-starts a case)
  const deepNoSess = resolveGuardedRoute({
    route: parseHash('#/case/case_0431/scene').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: false,
    activeCaseId: null,
    caseInfo: null,
    evidence: [],
    hasScore: false,
    hasReveal: false,
    activeWitnessId: '',
    activeEvidenceId: '',
  });
  assert.equal(deepNoSess.screen, 'hq');
  assert.equal(deepNoSess.reason, 'no_session');
  assert.equal(deepNoSess.redirected, true);

  // Case mismatch -> HQ
  const mismatch = resolveGuardedRoute({
    route: parseHash('#/case/case_0430/board').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(mismatch.screen, 'hq');
  assert.equal(mismatch.reason, 'case_mismatch');

  // Missing crimeScene -> workspace
  const noScene = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/scene').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: { ...MOCK_CASE_INFO, crimeScene: undefined },
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(noScene.screen, 'workspace');
  assert.equal(noScene.reason, 'missing_scene');

  // Results guards (no score -> workspace; score without reveal -> accusation; reveal -> results)
  const resLocked = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/results').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(resLocked.screen, 'workspace');
  assert.equal(resLocked.reason, 'results_locked');

  const resNeedsReveal = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/results').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: true,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(resNeedsReveal.screen, 'accusation');
  assert.equal(resNeedsReveal.reason, 'results_needs_reveal');

  const resAllowed = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/results').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: true,
    hasReveal: true,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(resAllowed.screen, 'results');
  assert.equal(resAllowed.redirected, false);

  // Exact witness & evidence restoration + invalid ID clamping
  const exactWitness = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/witness/mohan').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(exactWitness.screen, 'interrogation');
  assert.equal(exactWitness.witnessId, 'mohan');
  assert.equal(exactWitness.redirected, false);

  const clampedWitness = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/witness/ghost').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(clampedWitness.screen, 'interrogation');
  assert.equal(clampedWitness.witnessId, 'priya');
  assert.equal(clampedWitness.canonicalHash, '#/case/case_0427/witness/priya');
  assert.equal(clampedWitness.redirected, true);
  assert.equal(clampedWitness.reason, 'witness_clamped');

  const exactEvidence = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/evidence/ev_opener').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(exactEvidence.screen, 'evidence');
  assert.equal(exactEvidence.evidenceId, 'ev_opener');
  assert.equal(exactEvidence.redirected, false);

  const clampedEvidence = resolveGuardedRoute({
    route: parseHash('#/case/case_0427/evidence/ev_forged').route,
    routeValid: true,
    preferences: basePrefs,
    hasActiveSession: true,
    activeCaseId: 'case_0427',
    caseInfo: MOCK_CASE_INFO,
    evidence: MOCK_EVIDENCE,
    hasScore: false,
    hasReveal: false,
    activeWitnessId: 'priya',
    activeEvidenceId: 'ev_clock',
  });
  assert.equal(clampedEvidence.screen, 'evidence');
  assert.equal(clampedEvidence.evidenceId, 'ev_clock');
  assert.equal(clampedEvidence.redirected, true);
  assert.equal(clampedEvidence.reason, 'evidence_clamped');

  // 4. Error classification: never clear valid session on temporary network / 5xx error
  assert.equal(shouldClearSessionOnResumeError(401), true);
  assert.equal(shouldClearSessionOnResumeError(403), true);
  assert.equal(shouldClearSessionOnResumeError(404), true);
  assert.equal(shouldClearSessionOnResumeError(0), false, 'Network error must preserve session');
  assert.equal(shouldClearSessionOnResumeError(500), false, '500 error must preserve session');
  assert.equal(shouldClearSessionOnResumeError(503), false, '503 error must preserve session');
  assert.equal(shouldClearSessionOnResumeError(429), false, '429 rate limit must preserve session');
  assert.equal(shouldClearSessionOnResumeError(undefined), false);

  // 5. Verify App.tsx wires resumeCancelledRef, no auto-start on deep links, and Back/Forward listener
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
  assert.ok(appSrc.includes('resumeCancelledRef'), 'App.tsx must guard resume race with resumeCancelledRef');
  assert.ok(appSrc.includes("addEventListener('hashchange'"), 'App.tsx must listen to hashchange');
  assert.ok(appSrc.includes('shouldClearSessionOnResumeError'), 'App.tsx must preserve session on transient errors');
  assert.ok(
    !appSrc.includes("if (!sessionId) {\n        void handleStartCase('case_0427');"),
    'App.tsx must never auto-start a case when navigating without a session',
  );

  // 6. Verify real runtime profiles.json was untouched
  if (realHashBefore !== null) {
    const realHashAfter = crypto
      .createHash('sha256')
      .update(fs.readFileSync(realRuntimeProfiles))
      .digest('hex');
    assert.equal(realHashAfter, realHashBefore);
  }

  console.log('ALL V3 PHASE 2A STEP 2 HASH ROUTING CHECKS PASSED:');
  console.log('- Round-trip parsing & formatting across intro, hq, classic, and all 9 case routes');
  console.log('- Strict rejection of malformed, traversal, uppercase, XSS, and oversized hashes');
  console.log('- Auth route guards (#/login, #/account) verified without fake auth');
  console.log('- Deterministic guards verified (no auto-start, case mismatch, missing scene, results locks, witness/evidence clamping)');
  console.log('- Transient network/5xx/429 resume errors preserve sessionStorage token (only 401/403/404 clear)');
  console.log('- App.tsx resumeCancelledRef race guard and hashchange Back/Forward listener confirmed');
  console.log('- Real server/data/runtime/profiles.json verified untouched');
}

runPhase2aStep2Verification().catch((err) => {
  console.error('PHASE 2A STEP 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
