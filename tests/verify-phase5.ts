import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildHashForScreen,
  parseHash,
  resolveGuardedRoute,
} from '../src/lib/router.js';
import {
  createVoiceInputController,
  isSpeechRecognitionSupported,
  mapVoiceErrorMessage,
} from '../src/lib/voice.js';

async function runPhase5Tests() {
  // 1. Archive Forge hash route round-trip & session guard
  const parsed = parseHash('#/case/case_0427/archive');
  assert.equal(parsed.valid, true);
  assert.deepEqual(parsed.route, { screen: 'archive', caseId: 'case_0427' });
  assert.equal(buildHashForScreen({ screen: 'archive', caseId: 'case_0427' }), '#/case/case_0427/archive');

  const unstarted = resolveGuardedRoute({
    route: parsed.route,
    routeValid: true,
    preferences: { hasCompletedMainIntro: true, skipIntroOnReturn: true },
    hasActiveSession: false,
    activeCaseId: null,
    caseInfo: null,
    evidence: [],
    hasScore: false,
    hasReveal: false,
    activeWitnessId: '',
    activeEvidenceId: '',
  });
  assert.equal(unstarted.screen, 'hq');
  assert.equal(unstarted.redirected, true);
  assert.equal(unstarted.reason, 'no_session');

  // 2. Voice capability & graceful unsupported fallback (Node has no SpeechRecognition)
  assert.equal(isSpeechRecognitionSupported(), false);
  let capturedState = '';
  let capturedMessage = '';
  const controller = createVoiceInputController({
    onStateChange: (state, msg) => {
      capturedState = state;
      capturedMessage = msg ?? '';
    },
    onTranscript: () => {
      throw new Error('Should not emit transcript when unsupported');
    },
  });
  assert.equal(controller.start(), false);
  assert.equal(capturedState, 'unsupported');
  assert.ok(capturedMessage.toLowerCase().includes('typing'));

  // 3. Permission & error mapping messages stay clear and non-blocking
  assert.ok(mapVoiceErrorMessage('not-allowed').toLowerCase().includes('permission'));
  assert.ok(mapVoiceErrorMessage('audio-capture').toLowerCase().includes('microphone'));
  assert.ok(mapVoiceErrorMessage('no-speech').toLowerCase().includes('speech'));
  assert.ok(mapVoiceErrorMessage('network').toLowerCase().includes('text'));

  // 4. Server Permissions-Policy allows same-origin microphone for voice interrogation
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.ok(
    serverSource.includes('microphone=(self)'),
    'server.ts must allow same-origin microphone for optional voice interrogation',
  );

  // 5. Archive Forge uses live state props (no mock arrays) and never references lieLedger
  const archiveSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'components', 'ArchiveForgeView.tsx'),
    'utf8',
  );
  assert.ok(!archiveSrc.includes('lieLedger'), 'ArchiveForgeView must never reference lieLedger');
  assert.ok(archiveSrc.includes("c.state !== 'undiscovered' && c.state !== 'located'"));

  // 6. Reduced-motion & touch safety checks in CinematicMotion + index.css
  const motionSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'components', 'CinematicMotion.tsx'),
    'utf8',
  );
  assert.ok(motionSrc.includes('(pointer: fine)'));
  assert.ok(motionSrc.includes('(prefers-reduced-motion: reduce)'));

  const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'index.css'), 'utf8');
  assert.ok(cssSrc.includes('.animate-toggle-squash'));
  assert.ok(cssSrc.includes('.skeleton-shimmer'));

  console.log('PHASE 5 VOICE, ARCHIVE FORGE & PHASE 6 MOTION VERIFICATION PASSED');
}

runPhase5Tests().catch((err) => {
  console.error('PHASE 5 VERIFICATION FAILED:', err);
  process.exit(1);
});
