import type {
  AuthStatus,
  CaseId,
  EvidenceId,
  EvidenceItem,
  PublicCaseInfo,
  Screen,
  WitnessId,
} from '../types/game';

export type CaseScreen =
  | 'intro'
  | 'workspace'
  | 'scene'
  | 'interrogation'
  | 'evidence'
  | 'board'
  | 'archive'
  | 'timeline'
  | 'accusation'
  | 'results';

export type RouteDescriptor =
  | { screen: 'landing'; isRootEmpty?: boolean }
  | { screen: 'cinematic'; isRootEmpty?: boolean }
  | { screen: 'hq' }
  | { screen: 'login' }
  | { screen: 'register' }
  | { screen: 'account' }
  | {
      screen: 'intro' | 'workspace' | 'scene' | 'board' | 'archive' | 'timeline' | 'accusation' | 'results';
      caseId: CaseId;
    }
  | { screen: 'interrogation'; caseId: CaseId; witnessId?: WitnessId }
  | { screen: 'evidence'; caseId: CaseId; evidenceId?: EvidenceId };

export interface ParsedHashResult {
  route: RouteDescriptor;
  valid: boolean;
  normalizedHash: string;
}

export type RouteRedirectReason =
  | 'root_preference'
  | 'auth_required'
  | 'already_authenticated'
  | 'no_session'
  | 'case_mismatch'
  | 'missing_scene'
  | 'results_locked'
  | 'results_needs_reveal'
  | 'witness_clamped'
  | 'evidence_clamped'
  | 'invalid_route';

export interface RouteGuardInput {
  route: RouteDescriptor;
  routeValid: boolean;
  preferences: { hasCompletedMainIntro: boolean; skipIntroOnReturn: boolean };
  authStatus?: AuthStatus;
  hasActiveSession: boolean;
  activeCaseId: CaseId | null;
  caseInfo: PublicCaseInfo | null;
  evidence: EvidenceItem[];
  hasScore: boolean;
  hasReveal: boolean;
  activeWitnessId: WitnessId;
  activeEvidenceId: EvidenceId;
}

export interface GuardedRouteResolution {
  screen: Screen;
  caseId?: CaseId;
  witnessId?: WitnessId;
  evidenceId?: EvidenceId;
  canonicalHash: string;
  redirected: boolean;
  reason?: RouteRedirectReason;
}

const CASE_ID_REGEX = /^[a-z0-9_]{3,32}$/;
const ENTITY_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_HASH_LENGTH = 256;

const SIMPLE_CASE_SEGMENTS = new Set<string>([
  'intro',
  'workspace',
  'scene',
  'board',
  'archive',
  'timeline',
  'accusation',
  'results',
]);

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function isValidRouteCaseId(value: string): boolean {
  return CASE_ID_REGEX.test(value);
}

export function isValidRouteEntityId(value: string): boolean {
  return ENTITY_ID_REGEX.test(value);
}

export function isCaseRoute(
  route: RouteDescriptor,
): route is Extract<RouteDescriptor, { caseId: CaseId }> {
  return 'caseId' in route;
}

export function formatHash(route: RouteDescriptor): string {
  switch (route.screen) {
    case 'cinematic':
      return '#/intro';
    case 'hq':
      return '#/hq';
    case 'landing':
      return '#/';
    case 'login':
      return '#/login';
    case 'register':
      return '#/register';
    case 'account':
      return '#/account';
    case 'interrogation': {
      const base = `#/case/${encodeURIComponent(route.caseId)}/witness`;
      return route.witnessId ? `${base}/${encodeURIComponent(route.witnessId)}` : base;
    }
    case 'evidence': {
      const base = `#/case/${encodeURIComponent(route.caseId)}/evidence`;
      return route.evidenceId ? `${base}/${encodeURIComponent(route.evidenceId)}` : base;
    }
    default:
      return `#/case/${encodeURIComponent(route.caseId)}/${route.screen}`;
  }
}

export function buildHashForScreen(params: {
  screen: Screen;
  caseId?: CaseId | null;
  witnessId?: WitnessId;
  evidenceId?: EvidenceId;
}): string {
  const { screen, caseId, witnessId, evidenceId } = params;
  if (screen === 'cinematic') return formatHash({ screen: 'cinematic' });
  if (screen === 'hq') return formatHash({ screen: 'hq' });
  if (screen === 'landing') return formatHash({ screen: 'landing' });
  if (screen === 'login') return formatHash({ screen: 'login' });
  if (screen === 'register') return formatHash({ screen: 'register' });
  if (screen === 'account') return formatHash({ screen: 'account' });
  if (!caseId || !isValidRouteCaseId(caseId)) return formatHash({ screen: 'hq' });

  if (screen === 'interrogation') {
    const validW = witnessId && isValidRouteEntityId(witnessId) ? witnessId : undefined;
    return formatHash({ screen: 'interrogation', caseId, witnessId: validW });
  }
  if (screen === 'evidence') {
    const validE = evidenceId && isValidRouteEntityId(evidenceId) ? evidenceId : undefined;
    return formatHash({ screen: 'evidence', caseId, evidenceId: validE });
  }
  return formatHash({ screen, caseId });
}

export function parseHash(rawHash: string): ParsedHashResult {
  if (typeof rawHash !== 'string' || rawHash.length > MAX_HASH_LENGTH) {
    return { route: { screen: 'hq' }, valid: false, normalizedHash: '#/hq' };
  }

  // Strip leading '#' and discard query/fragment extras defensively.
  let cleaned = rawHash.trim();
  if (cleaned.startsWith('#')) {
    cleaned = cleaned.slice(1);
  }
  const qIdx = cleaned.indexOf('?');
  if (qIdx !== -1) {
    cleaned = cleaned.slice(0, qIdx);
  }
  if (/[\u0000-\u001F\u007F]/.test(cleaned)) {
    return { route: { screen: 'hq' }, valid: false, normalizedHash: '#/hq' };
  }

  if (cleaned === '' || cleaned === '/') {
    return {
      route: { screen: 'landing', isRootEmpty: true },
      valid: true,
      normalizedHash: '',
    };
  }

  if (!cleaned.startsWith('/')) {
    return { route: { screen: 'hq' }, valid: false, normalizedHash: '#/hq' };
  }

  // Strip trailing slashes (except root already handled above).
  const normalizedPath = cleaned.replace(/\/+$/, '');
  const segments = normalizedPath.slice(1).split('/');

  if (segments.length === 1) {
    const seg = segments[0];
    if (seg === 'intro') {
      return { route: { screen: 'cinematic', isRootEmpty: false }, valid: true, normalizedHash: '#/intro' };
    }
    if (seg === 'hq') {
      return { route: { screen: 'hq' }, valid: true, normalizedHash: '#/hq' };
    }
    if (seg === 'classic') {
      return { route: { screen: 'landing' }, valid: true, normalizedHash: '#/classic' };
    }
    if (seg === 'login') {
      return { route: { screen: 'login' }, valid: true, normalizedHash: '#/login' };
    }
    if (seg === 'register') {
      return { route: { screen: 'register' }, valid: true, normalizedHash: '#/register' };
    }
    if (seg === 'account') {
      return { route: { screen: 'account' }, valid: true, normalizedHash: '#/account' };
    }
    return { route: { screen: 'hq' }, valid: false, normalizedHash: '#/hq' };
  }

  if (segments[0] === 'case' && (segments.length === 3 || segments.length === 4)) {
    const rawCaseId = safeDecode(segments[1]);
    if (!rawCaseId || !isValidRouteCaseId(rawCaseId)) {
      return { route: { screen: 'hq' }, valid: false, normalizedHash: '#/hq' };
    }
    const section = segments[2];
    const hasEntity = segments.length === 4;

    if (section === 'witness') {
      if (!hasEntity) {
        const route: RouteDescriptor = { screen: 'interrogation', caseId: rawCaseId };
        return { route, valid: true, normalizedHash: formatHash(route) };
      }
      const rawWitnessId = safeDecode(segments[3]);
      if (!rawWitnessId || !isValidRouteEntityId(rawWitnessId)) {
        const route: RouteDescriptor = { screen: 'interrogation', caseId: rawCaseId };
        return { route, valid: false, normalizedHash: formatHash(route) };
      }
      const route: RouteDescriptor = {
        screen: 'interrogation',
        caseId: rawCaseId,
        witnessId: rawWitnessId,
      };
      return { route, valid: true, normalizedHash: formatHash(route) };
    }

    if (section === 'evidence') {
      if (!hasEntity) {
        const route: RouteDescriptor = { screen: 'evidence', caseId: rawCaseId };
        return { route, valid: true, normalizedHash: formatHash(route) };
      }
      const rawEvidenceId = safeDecode(segments[3]);
      if (!rawEvidenceId || !isValidRouteEntityId(rawEvidenceId)) {
        const route: RouteDescriptor = { screen: 'evidence', caseId: rawCaseId };
        return { route, valid: false, normalizedHash: formatHash(route) };
      }
      const route: RouteDescriptor = {
        screen: 'evidence',
        caseId: rawCaseId,
        evidenceId: rawEvidenceId,
      };
      return { route, valid: true, normalizedHash: formatHash(route) };
    }

    if (!hasEntity && SIMPLE_CASE_SEGMENTS.has(section)) {
      const route: RouteDescriptor = {
        screen: section as Exclude<CaseScreen, 'interrogation' | 'evidence'>,
        caseId: rawCaseId,
      };
      return { route, valid: true, normalizedHash: formatHash(route) };
    }
  }

  return { route: { screen: 'hq' }, valid: false, normalizedHash: '#/hq' };
}

/**
 * Pure deterministic route guard. Never triggers side effects or auto-starts a case.
 */
export function resolveGuardedRoute(input: RouteGuardInput): GuardedRouteResolution {
  const {
    route,
    routeValid,
    preferences,
    authStatus = 'guest',
    hasActiveSession,
    activeCaseId,
    caseInfo,
    evidence,
    hasScore,
    hasReveal,
    activeWitnessId,
    activeEvidenceId,
  } = input;

  // Protected account route: keep loading state stable; redirect non-authenticated users to login.
  if (route.screen === 'account') {
    if (authStatus === 'loading' || authStatus === 'authenticated') {
      return {
        screen: 'account',
        canonicalHash: '#/account',
        redirected: false,
      };
    }
    return {
      screen: 'login',
      canonicalHash: '#/login',
      redirected: true,
      reason: 'auth_required',
    };
  }

  // Auth entry routes redirect already-authenticated users to their account dossier.
  if (route.screen === 'login' || route.screen === 'register') {
    if (authStatus === 'authenticated') {
      return {
        screen: 'account',
        canonicalHash: '#/account',
        redirected: true,
        reason: 'already_authenticated',
      };
    }
    return {
      screen: route.screen,
      canonicalHash: formatHash(route),
      redirected: false,
    };
  }

  if (!routeValid && route.screen === 'hq') {
    return {
      screen: 'hq',
      canonicalHash: '#/hq',
      redirected: true,
      reason: 'invalid_route',
    };
  }

  if (route.screen === 'cinematic') {
    if (route.isRootEmpty) {
      const targetScreen: Screen =
        preferences.hasCompletedMainIntro || preferences.skipIntroOnReturn ? 'hq' : 'cinematic';
      return {
        screen: targetScreen,
        canonicalHash: targetScreen === 'hq' ? '#/hq' : '#/intro',
        redirected: false,
        reason: 'root_preference',
      };
    }
    return {
      screen: 'cinematic',
      canonicalHash: '#/intro',
      redirected: false,
    };
  }

  if (route.screen === 'hq') {
    return {
      screen: 'hq',
      canonicalHash: '#/hq',
      redirected: false,
    };
  }

  if (route.screen === 'landing') {
    return {
      screen: 'landing',
      canonicalHash: route.isRootEmpty ? '#/' : '#/classic',
      redirected: false,
    };
  }

  // Case routes strictly require an active matching session; never auto-start a case.
  if (!hasActiveSession || !caseInfo || !activeCaseId) {
    return {
      screen: 'hq',
      canonicalHash: '#/hq',
      redirected: true,
      reason: 'no_session',
    };
  }

  if (route.caseId !== activeCaseId) {
    return {
      screen: 'hq',
      canonicalHash: '#/hq',
      redirected: true,
      reason: 'case_mismatch',
    };
  }

  if (route.screen === 'scene' && !caseInfo.crimeScene) {
    return {
      screen: 'workspace',
      caseId: activeCaseId,
      canonicalHash: formatHash({ screen: 'workspace', caseId: activeCaseId }),
      redirected: true,
      reason: 'missing_scene',
    };
  }

  if (route.screen === 'results') {
    if (!hasReveal && !hasScore) {
      return {
        screen: 'workspace',
        caseId: activeCaseId,
        canonicalHash: formatHash({ screen: 'workspace', caseId: activeCaseId }),
        redirected: true,
        reason: 'results_locked',
      };
    }
    if (!hasReveal && hasScore) {
      return {
        screen: 'accusation',
        caseId: activeCaseId,
        canonicalHash: formatHash({ screen: 'accusation', caseId: activeCaseId }),
        redirected: true,
        reason: 'results_needs_reveal',
      };
    }
  }

  if (route.screen === 'interrogation') {
    const validIds = new Set(caseInfo.witnesses.map((w) => w.id));
    const fallbackId =
      (activeWitnessId && validIds.has(activeWitnessId) ? activeWitnessId : undefined) ??
      caseInfo.witnesses[0]?.id ??
      '';
    const requestedValid = Boolean(route.witnessId && validIds.has(route.witnessId));
    const resolvedWitnessId = requestedValid ? route.witnessId! : fallbackId;
    const redirected = !routeValid || (Boolean(route.witnessId) && !requestedValid);
    return {
      screen: 'interrogation',
      caseId: activeCaseId,
      witnessId: resolvedWitnessId,
      canonicalHash: formatHash({
        screen: 'interrogation',
        caseId: activeCaseId,
        witnessId: resolvedWitnessId || undefined,
      }),
      redirected: redirected || !route.witnessId,
      ...(redirected ? { reason: 'witness_clamped' as const } : {}),
    };
  }

  if (route.screen === 'evidence') {
    const validIds = new Set(evidence.map((e) => e.id));
    const fallbackId =
      (activeEvidenceId && validIds.has(activeEvidenceId) ? activeEvidenceId : undefined) ??
      evidence[0]?.id ??
      '';
    const requestedValid = Boolean(route.evidenceId && validIds.has(route.evidenceId));
    const resolvedEvidenceId = requestedValid ? route.evidenceId! : fallbackId;
    const redirected = !routeValid || (Boolean(route.evidenceId) && !requestedValid);
    return {
      screen: 'evidence',
      caseId: activeCaseId,
      evidenceId: resolvedEvidenceId,
      canonicalHash: formatHash({
        screen: 'evidence',
        caseId: activeCaseId,
        evidenceId: resolvedEvidenceId || undefined,
      }),
      redirected: redirected || !route.evidenceId,
      ...(redirected ? { reason: 'evidence_clamped' as const } : {}),
    };
  }

  return {
    screen: route.screen,
    caseId: activeCaseId,
    canonicalHash: formatHash({ screen: route.screen, caseId: activeCaseId }),
    redirected: !routeValid,
  };
}

/**
 * Distinguishes definitive invalid/unauthorized resume failures (safe to clear
 * tab sessionStorage) from transient network or 5xx errors (must preserve token).
 */
export function shouldClearSessionOnResumeError(status: number | undefined): boolean {
  return status === 401 || status === 403 || status === 404;
}

export function applyHash(hash: string, mode: 'push' | 'replace' = 'push'): void {
  if (typeof window === 'undefined') return;
  if (window.location.hash === hash) return;
  if (mode === 'replace') {
    window.history.replaceState(null, '', hash);
  } else {
    window.location.hash = hash;
  }
}
