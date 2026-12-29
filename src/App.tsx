import { useCallback, useEffect, useRef, useState } from 'react';
import { AccusationView } from './components/AccusationView';
import { CaseIntroPage } from './components/CaseIntroPage';
import { CinematicIntro } from './components/CinematicIntro';
import { CrimeSceneView } from './components/CrimeSceneView';
import { EvidenceBoardView } from './components/EvidenceBoardView';
import { EvidenceRoomView } from './components/EvidenceRoomView';
import { HeadquartersPage } from './components/HeadquartersPage';
import { InterrogationView } from './components/InterrogationView';
import { LandingPage } from './components/LandingPage';
import { NoticeBanner } from './components/NoticeBanner';
import { ResultsPage } from './components/ResultsPage';
import { SettingsModal } from './components/SettingsModal';
import { TimelineView } from './components/TimelineView';
import { TopBar } from './components/TopBar';
import { WorkspacePage } from './components/WorkspacePage';
import { ApiClientError, gameApi } from './lib/api';
import { audioEngine } from './lib/audio';
import {
  loadPreferences,
  recordCompletedCase,
  saveNotesDraft,
  saveSkipIntroPreference,
  updatePreferences,
  type StoredPreferences,
} from './lib/preferences';
import {
  applyHash,
  buildHashForScreen,
  isCaseRoute,
  parseHash,
  resolveGuardedRoute,
  shouldClearSessionOnResumeError,
} from './lib/router';
import type {
  AccusationRationale,
  CampaignCaseSummary,
  CaseId,
  DetectiveToolId,
  EvidenceId,
  EvidenceItem,
  InterrogationMessage,
  InvestigationStateSnapshot,
  PublicCaseInfo,
  PublicPlayerProfile,
  PublicStatement,
  RevealPayload,
  RevealedHint,
  ScannerLink,
  ScoreBreakdown,
  Screen,
  StatementId,
  WitnessId,
} from './types/game';

export default function App() {
  const initialPrefs = loadPreferences();
  const initialParsedRef = useRef(
    typeof window !== 'undefined' ? parseHash(window.location.hash) : parseHash(''),
  );
  const resumeCancelledRef = useRef(false);
  const [preferences, setPreferences] = useState<StoredPreferences>(initialPrefs);
  const [screen, setScreen] = useState<Screen>(() => {
    const parsed = initialParsedRef.current;
    if (parsed.route.screen === 'cinematic') {
      if (parsed.route.isRootEmpty) {
        return initialPrefs.hasCompletedMainIntro || initialPrefs.skipIntroOnReturn
          ? 'hq'
          : 'cinematic';
      }
      return 'cinematic';
    }
    if (parsed.route.screen === 'landing') return 'landing';
    return 'hq';
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);

  const [campaignCases, setCampaignCases] = useState<CampaignCaseSummary[]>([]);
  const [profile, setProfile] = useState<PublicPlayerProfile | null>(null);
  const [newlyUnlockedCaseIds, setNewlyUnlockedCaseIds] = useState<CaseId[]>([]);

  // Tab-scoped session token in sessionStorage enables durable refresh resume;
  // server enforces strict ownership binding against HttpOnly un_player_token cookie.
  const [sessionId, setSessionId] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem('un_active_session_id');
    } catch {
      return null;
    }
  });
  const [activeCaseId, setActiveCaseId] = useState<CaseId>('case_0427');
  const [startingCaseId, setStartingCaseId] = useState<CaseId | null>(null);
  const [caseInfo, setCaseInfo] = useState<PublicCaseInfo | null>(null);
  const [statements, setStatements] = useState<PublicStatement[]>([]);
  const [evidence, setEvidence] = useState<EvidenceItem[]>([]);
  const [inspectedEvidenceIds, setInspectedEvidenceIds] = useState<EvidenceId[]>([]);
  const [discoveredHotspotIds, setDiscoveredHotspotIds] = useState<string[]>([]);
  const [investigationState, setInvestigationState] = useState<InvestigationStateSnapshot | null>(null);
  const [activeEvidenceId, setActiveEvidenceId] = useState<EvidenceId>('');

  const [activeWitnessId, setActiveWitnessId] = useState<WitnessId>('');
  const [interrogationHistory, setInterrogationHistory] =
    useState<Record<WitnessId, InterrogationMessage[]>>({});

  const [flaggedLieIds, setFlaggedLieIds] = useState<StatementId[]>([]);
  const [rationales, setRationales] = useState<Partial<Record<StatementId, AccusationRationale>>>({});
  const [generalNote, setGeneralNote] = useState('');
  const [notes, setNotes] = useState<string>(initialPrefs.notesDraft);

  const [revealedHints, setRevealedHints] = useState<RevealedHint[]>([]);
  const [scannerUsed, setScannerUsed] = useState(false);
  const [scannerLinks, setScannerLinks] = useState<ScannerLink[]>([]);

  const [score, setScore] = useState<ScoreBreakdown | null>(null);
  const [reveal, setReveal] = useState<RevealPayload | null>(null);

  const [isStarting, setIsStarting] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [isRequestingHint, setIsRequestingHint] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRevealing, setIsRevealing] = useState(false);

  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  const routeStateRef = useRef({
    preferences,
    sessionId,
    activeCaseId,
    caseInfo,
    evidence,
    score,
    reveal,
    activeWitnessId,
    activeEvidenceId,
  });
  routeStateRef.current = {
    preferences,
    sessionId,
    activeCaseId,
    caseInfo,
    evidence,
    score,
    reveal,
    activeWitnessId,
    activeEvidenceId,
  };

  const syncScreenAndHash = useCallback(
    (
      targetScreen: Screen,
      opts?: {
        caseId?: CaseId | null;
        witnessId?: WitnessId;
        evidenceId?: EvidenceId;
        mode?: 'push' | 'replace';
        scrollTop?: boolean;
      },
    ) => {
      const targetCaseId = opts?.caseId ?? routeStateRef.current.activeCaseId;
      const targetWitnessId = opts?.witnessId ?? routeStateRef.current.activeWitnessId;
      const targetEvidenceId = opts?.evidenceId ?? routeStateRef.current.activeEvidenceId;
      const hash = buildHashForScreen({
        screen: targetScreen,
        caseId: targetCaseId,
        witnessId: targetWitnessId,
        evidenceId: targetEvidenceId,
      });
      setScreen(targetScreen);
      applyHash(hash, opts?.mode ?? 'push');
      if (opts?.scrollTop !== false) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [],
  );

  const refreshCampaign = useCallback(async () => {
    try {
      const res = await gameApi.getCases();
      setCampaignCases(res.cases);
      setProfile(res.profile);
    } catch {
      // non-blocking
    }
  }, []);

  useEffect(() => {
    let active = true;
    gameApi
      .getHealth()
      .then((res) => {
        if (active) setAiConfigured(res.aiConfigured);
      })
      .catch(() => {
        if (active) setAiConfigured(false);
      });

    gameApi
      .getCases()
      .then((res) => {
        if (!active) return;
        setCampaignCases(res.cases);
        setProfile(res.profile);
      })
      .catch(() => {
        // non-blocking
      });

    let storedSessionId: string | null = null;
    try {
      storedSessionId = window.sessionStorage.getItem('un_active_session_id');
    } catch {
      storedSessionId = null;
    }

    const initialParsed = initialParsedRef.current;

    if (storedSessionId) {
      gameApi
        .resumeSession(storedSessionId)
        .then((res) => {
          if (!active || resumeCancelledRef.current) return;

          const fallbackWitnessId = res.caseInfo.witnesses[0]?.id ?? '';
          const fallbackEvidenceId = res.evidence[0]?.id ?? '';

          setSessionId(storedSessionId);
          setActiveCaseId(res.caseId);
          setCaseInfo(res.caseInfo);
          setStatements(res.statements);
          setEvidence(res.evidence);
          setInspectedEvidenceIds(res.inspectedEvidenceIds);
          setInterrogationHistory(res.interrogationHistory);
          setRevealedHints(res.revealedHints);
          setScannerUsed(res.scannerUsed);
          setScannerLinks(res.scannerLinks);
          setFlaggedLieIds(res.submittedLieIds);
          setRationales(res.submittedRationales);
          setGeneralNote(res.generalNote);
          setScore(res.score);
          setReveal(res.reveal);
          setInvestigationState(res.investigationState ?? null);
          setDiscoveredHotspotIds(res.investigationState?.inspectedHotspotIds ?? []);
          setProfile(res.profile);
          setAiConfigured(res.aiConfigured);
          if (res.aiNotice) {
            setInfoNotice(res.aiNotice);
          }

          if (isCaseRoute(initialParsed.route)) {
            const resolved = resolveGuardedRoute({
              route: initialParsed.route,
              routeValid: initialParsed.valid,
              preferences: routeStateRef.current.preferences,
              hasActiveSession: true,
              activeCaseId: res.caseId,
              caseInfo: res.caseInfo,
              evidence: res.evidence,
              hasScore: Boolean(res.score),
              hasReveal: Boolean(res.reveal),
              activeWitnessId: fallbackWitnessId,
              activeEvidenceId: fallbackEvidenceId,
            });
            setActiveWitnessId(resolved.witnessId ?? fallbackWitnessId);
            setActiveEvidenceId(resolved.evidenceId ?? fallbackEvidenceId);
            setScreen(resolved.screen);
            applyHash(resolved.canonicalHash, 'replace');
          } else if (
            initialParsed.route.screen === 'cinematic' &&
            initialParsed.route.isRootEmpty
          ) {
            const landingScreen: Screen =
              res.phase === 'revealed' && res.reveal ? 'results' : 'workspace';
            setActiveWitnessId(fallbackWitnessId);
            setActiveEvidenceId(fallbackEvidenceId);
            setScreen(landingScreen);
            applyHash(
              buildHashForScreen({ screen: landingScreen, caseId: res.caseId }),
              'replace',
            );
          } else {
            // Explicit non-case hash (#/hq, #/classic, #/intro) or reserved auth route.
            const resolved = resolveGuardedRoute({
              route: initialParsed.route,
              routeValid: initialParsed.valid,
              preferences: routeStateRef.current.preferences,
              hasActiveSession: true,
              activeCaseId: res.caseId,
              caseInfo: res.caseInfo,
              evidence: res.evidence,
              hasScore: Boolean(res.score),
              hasReveal: Boolean(res.reveal),
              activeWitnessId: fallbackWitnessId,
              activeEvidenceId: fallbackEvidenceId,
            });
            setActiveWitnessId(fallbackWitnessId);
            setActiveEvidenceId(fallbackEvidenceId);
            setScreen(resolved.screen);
            applyHash(resolved.canonicalHash, 'replace');
          }
        })
        .catch((err: unknown) => {
          if (!active || resumeCancelledRef.current) return;
          const status = err instanceof ApiClientError ? err.status : 0;
          if (shouldClearSessionOnResumeError(status)) {
            try {
              window.sessionStorage.removeItem('un_active_session_id');
            } catch {
              // ignore storage errors
            }
            setSessionId(null);
            if (isCaseRoute(initialParsed.route) || !initialParsed.valid) {
              setScreen('hq');
              applyHash('#/hq', 'replace');
            }
          } else {
            // Transient network or 5xx failure: preserve valid session token cleanly.
            setErrorNotice(
              'Unable to resume your active case right now. Your progress is safe—please refresh in a moment.',
            );
            if (isCaseRoute(initialParsed.route)) {
              setScreen('hq');
            }
          }
        });
    } else if (
      isCaseRoute(initialParsed.route) ||
      initialParsed.route.screen === 'login' ||
      initialParsed.route.screen === 'account' ||
      !initialParsed.valid
    ) {
      // Never auto-start a case from an arbitrary deep link.
      setScreen('hq');
      applyHash('#/hq', 'replace');
    } else if (initialParsed.route.screen === 'cinematic' && initialParsed.route.isRootEmpty) {
      const initialScreen: Screen =
        initialPrefs.hasCompletedMainIntro || initialPrefs.skipIntroOnReturn ? 'hq' : 'cinematic';
      applyHash(buildHashForScreen({ screen: initialScreen }), 'replace');
    }

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHash(window.location.hash);
      const current = routeStateRef.current;

      if (!isCaseRoute(parsed.route)) {
        resumeCancelledRef.current = true;
      }

      const resolved = resolveGuardedRoute({
        route: parsed.route,
        routeValid: parsed.valid,
        preferences: current.preferences,
        hasActiveSession: Boolean(current.sessionId && current.caseInfo),
        activeCaseId: current.caseInfo ? current.activeCaseId : null,
        caseInfo: current.caseInfo,
        evidence: current.evidence,
        hasScore: Boolean(current.score),
        hasReveal: Boolean(current.reveal),
        activeWitnessId: current.activeWitnessId,
        activeEvidenceId: current.activeEvidenceId,
      });

      if (resolved.witnessId) {
        setActiveWitnessId(resolved.witnessId);
      }
      if (resolved.evidenceId) {
        setActiveEvidenceId(resolved.evidenceId);
      }
      setErrorNotice(null);
      setScreen(resolved.screen);
      if (resolved.redirected) {
        applyHash(resolved.canonicalHash, 'replace');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleToggleSkipIntro = useCallback((next: boolean) => {
    setPreferences(saveSkipIntroPreference(next));
  }, []);

  const handleToggleVoiceOver = useCallback((next: boolean) => {
    setPreferences(updatePreferences({ voiceOverEnabled: next }));
  }, []);

  const handleToggleReducedMotion = useCallback((next: boolean) => {
    setPreferences(updatePreferences({ reducedMotionOverride: next }));
  }, []);

  const handleEnterHqFromIntro = useCallback(
    (persistSkip = false) => {
      resumeCancelledRef.current = true;
      setPreferences(
        updatePreferences({
          hasCompletedMainIntro: true,
          ...(persistSkip ? { skipIntroOnReturn: true } : {}),
        }),
      );
      setErrorNotice(null);
      void refreshCampaign();
      syncScreenAndHash('hq');
    },
    [refreshCampaign, syncScreenAndHash],
  );

  const handleNotesChange = useCallback((next: string) => {
    setNotes(next);
    saveNotesDraft(next);
  }, []);

  const handleStartCase = useCallback(
    async (targetCaseId: CaseId = 'case_0427') => {
      if (isStarting) return;
      resumeCancelledRef.current = true;
      setIsStarting(true);
      setStartingCaseId(targetCaseId);
      setErrorNotice(null);
      setInfoNotice(null);

      try {
        const started = await gameApi.startCase(targetCaseId);
        const emptyHistory: Record<WitnessId, InterrogationMessage[]> = {};
        for (const w of started.caseInfo.witnesses) {
          emptyHistory[w.id] = [];
        }

        setSessionId(started.sessionId);
        try {
          window.sessionStorage.setItem('un_active_session_id', started.sessionId);
        } catch {
          // ignore storage errors
        }
        setActiveCaseId(started.caseId);
        setCaseInfo(started.caseInfo);
        setStatements(started.statements);
        setAiConfigured(started.aiConfigured);
        setProfile(started.profile);
        setFlaggedLieIds([]);
        setRationales({});
        setGeneralNote('');
        setRevealedHints([]);
        setScannerUsed(false);
        setScannerLinks([]);
        setScore(null);
        setReveal(null);
        setInterrogationHistory(emptyHistory);
        setInspectedEvidenceIds([]);
        setDiscoveredHotspotIds([]);
        setInvestigationState(started.investigationState ?? null);
        setActiveWitnessId(started.caseInfo.witnesses[0]?.id ?? '');
        setNewlyUnlockedCaseIds([]);

        if (started.aiNotice) {
          setInfoNotice(started.aiNotice);
        }

        const evRes = await gameApi.getEvidence(started.sessionId);
        setEvidence(evRes.evidence);
        setInspectedEvidenceIds(evRes.inspectedEvidenceIds);
        setActiveEvidenceId(evRes.evidence[0]?.id ?? '');

        syncScreenAndHash('intro', { caseId: started.caseId });
      } catch (err) {
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to start a new investigation. Please try again.';
        setErrorNotice(msg);
      } finally {
        setIsStarting(false);
        setStartingCaseId(null);
      }
    },
    [isStarting],
  );

  const handleToggleFlag = useCallback(
    (id: StatementId) => {
      if (score) return;
      setFlaggedLieIds((prev) => {
        if (prev.includes(id)) {
          setRationales((prevRationales) => {
            if (!(id in prevRationales)) return prevRationales;
            const next = { ...prevRationales };
            delete next[id];
            return next;
          });
          return prev.filter((item) => item !== id);
        }
        if (prev.length >= 3) {
          return prev;
        }
        return [...prev, id];
      });
    },
    [score],
  );

  const handleUpdateRationale = useCallback((id: StatementId, next: AccusationRationale) => {
    setRationales((prev) => ({ ...prev, [id]: next }));
  }, []);

  const handleBoardLink = useCallback(
    (statementId: StatementId, evidenceId: EvidenceId | '') => {
      setRationales((prev) => ({
        ...prev,
        [statementId]: {
          evidenceId,
          explanation: prev[statementId]?.explanation ?? '',
        },
      }));
    },
    [],
  );

  const handleDiscoverHotspot = useCallback(
    async (hotspotId: string, evidenceId: EvidenceId) => {
      setDiscoveredHotspotIds((prev) => (prev.includes(hotspotId) ? prev : [...prev, hotspotId]));
      if (!sessionId) return;
      try {
        const res = await gameApi.getEvidence(sessionId, evidenceId);
        setEvidence(res.evidence);
        setInspectedEvidenceIds(res.inspectedEvidenceIds);
      } catch {
        // non-blocking log sync
      }
    },
    [sessionId],
  );

  const handleVisitLocation = useCallback(
    async (locationId: string) => {
      if (!sessionId) return;
      try {
        const res = await gameApi.visitLocation(sessionId, locationId);
        setInvestigationState(res.investigationState);
        setProfile(res.profile);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setErrorNotice(err.message);
        }
      }
    },
    [sessionId],
  );

  const handleInspectHotspot = useCallback(
    async (hotspotId: string, toolId?: DetectiveToolId) => {
      if (!sessionId) return { ok: false, message: 'No active session.' };
      try {
        const res = await gameApi.inspectHotspot(sessionId, { hotspotId, toolId });
        setInvestigationState(res.investigationState);
        setProfile(res.profile);
        setInspectedEvidenceIds(res.inspectedEvidenceIds);
        setDiscoveredHotspotIds((prev) => (prev.includes(hotspotId) ? prev : [...prev, hotspotId]));
        if (res.unlockedLocationIds.length > 0) {
          audioEngine.playSfx('unlock');
        }
        return {
          ok: true,
          message: res.message,
          hiddenDetail: res.hiddenDetail,
          linkedEvidenceId: res.linkedEvidenceId,
          xpAwarded: res.xpAwarded,
        };
      } catch (err) {
        const message = err instanceof ApiClientError ? err.message : 'Could not inspect this object.';
        return { ok: false, message };
      }
    },
    [sessionId],
  );

  const handleDiscoverClue = useCallback(
    async (clueId: string, toolId?: DetectiveToolId) => {
      if (!sessionId) return { ok: false, message: 'No active session.' };
      try {
        const res = await gameApi.discoverClue(sessionId, { clueId, toolId, state: 'collected' });
        setInvestigationState(res.investigationState);
        setProfile(res.profile);
        setInspectedEvidenceIds(res.inspectedEvidenceIds);
        if (res.unlockedLocationIds.length > 0) {
          audioEngine.playSfx('unlock');
        }
        return {
          ok: true,
          message: res.message,
          revealDetail: res.revealDetail,
          xpAwarded: res.xpAwarded,
        };
      } catch (err) {
        const message = err instanceof ApiClientError ? err.message : 'Could not log discovery.';
        return { ok: false, message };
      }
    },
    [sessionId],
  );

  const handleCombineClues = useCallback(
    async (clueA: string, clueB: string) => {
      if (!sessionId) return { ok: false, message: 'No active session.' };
      try {
        const res = await gameApi.combineClues(sessionId, clueA, clueB);
        setInvestigationState(res.investigationState);
        setProfile(res.profile);
        return { ok: true, message: res.message, xpAwarded: res.xpAwarded };
      } catch (err) {
        const message = err instanceof ApiClientError ? err.message : 'Could not combine clues.';
        return { ok: false, message };
      }
    },
    [sessionId],
  );

  const handleSolvePuzzle = useCallback(
    async (payload: { puzzleId: string; selection?: string[]; orderedIds?: string[]; choice?: string }) => {
      if (!sessionId) return { ok: false, solved: false, message: 'No active session.' };
      try {
        const res = await gameApi.solvePuzzle(sessionId, payload);
        setInvestigationState(res.investigationState);
        setProfile(res.profile);
        return { ok: true, solved: res.solved, message: res.message, xpAwarded: res.xpAwarded };
      } catch (err) {
        const message = err instanceof ApiClientError ? err.message : 'That does not align yet.';
        return { ok: false, solved: false, message };
      }
    },
    [sessionId],
  );

  const handleOpenEvidence = useCallback(
    async (id?: EvidenceId) => {
      const targetId = id ?? activeEvidenceId ?? evidence[0]?.id ?? '';
      if (targetId) {
        setActiveEvidenceId(targetId);
      }
      syncScreenAndHash('evidence', {
        caseId: activeCaseId,
        evidenceId: targetId || undefined,
      });

      if (!sessionId) return;
      try {
        const res = await gameApi.getEvidence(sessionId, targetId || undefined);
        setEvidence(res.evidence);
        setInspectedEvidenceIds(res.inspectedEvidenceIds);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setErrorNotice(err.message);
        }
      }
    },
    [activeCaseId, activeEvidenceId, evidence, sessionId, syncScreenAndHash],
  );

  const handleOpenWitness = useCallback(
    (id: WitnessId) => {
      setActiveWitnessId(id);
      syncScreenAndHash('interrogation', { caseId: activeCaseId, witnessId: id });
    },
    [activeCaseId, syncScreenAndHash],
  );

  const handleSelectWitness = useCallback(
    (id: WitnessId) => {
      setActiveWitnessId(id);
      applyHash(
        buildHashForScreen({
          screen: 'interrogation',
          caseId: activeCaseId,
          witnessId: id,
        }),
        'push',
      );
    },
    [activeCaseId],
  );

  const handleAskQuestion = useCallback(
    async (witnessId: WitnessId, question: string, evidenceId?: EvidenceId): Promise<boolean> => {
      if (!sessionId) {
        setErrorNotice('No active investigation session. Start a case first.');
        return false;
      }

      setIsAsking(true);
      setErrorNotice(null);

      try {
        const res = await gameApi.askWitness(sessionId, witnessId, question, evidenceId);
        setInterrogationHistory((prev) => ({
          ...prev,
          [witnessId]: res.history,
        }));
        if (res.aiNotice) {
          setInfoNotice(res.aiNotice);
        }
        return true;
      } catch (err) {
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to reach the witness right now. Please try again.';
        setErrorNotice(msg);
        return false;
      } finally {
        setIsAsking(false);
      }
    },
    [sessionId],
  );

  const handleRetryQuestion = useCallback(
    async (witnessId: WitnessId, question: string, evidenceId?: EvidenceId): Promise<boolean> => {
      if (!sessionId) return false;
      setIsAsking(true);
      setErrorNotice(null);

      try {
        const res = await gameApi.retryWitnessQuestion(sessionId, witnessId, question, evidenceId);
        setInterrogationHistory((prev) => ({
          ...prev,
          [witnessId]: res.history,
        }));
        setProfile((prev) => (prev ? { ...prev, inventory: res.inventory } : prev));
        if (res.aiNotice) {
          setInfoNotice(res.aiNotice);
        }
        return true;
      } catch (err) {
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to press the witness right now.';
        setErrorNotice(msg);
        return false;
      } finally {
        setIsAsking(false);
      }
    },
    [sessionId],
  );

  const handleRequestHint = useCallback(
    async (statementId?: StatementId) => {
      if (!sessionId || isRequestingHint) return;
      setIsRequestingHint(true);
      setErrorNotice(null);

      try {
        const res = await gameApi.requestHint(sessionId, statementId);
        setRevealedHints(res.revealedHints);
        setProfile((prev) => (prev ? { ...prev, inventory: res.inventory } : prev));
      } catch (err) {
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to retrieve a hint right now.';
        setErrorNotice(msg);
      } finally {
        setIsRequestingHint(false);
      }
    },
    [sessionId, isRequestingHint],
  );

  const handleRunScanner = useCallback(async () => {
    if (!sessionId || isScanning) return;
    setIsScanning(true);
    setErrorNotice(null);

    try {
      const res = await gameApi.runScanner(sessionId);
      setScannerUsed(true);
      setScannerLinks(res.links);
      setProfile((prev) => (prev ? { ...prev, inventory: res.inventory } : prev));
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Unable to run Evidence Scanner right now.';
      setErrorNotice(msg);
    } finally {
      setIsScanning(false);
    }
  }, [sessionId, isScanning]);

  const handleSubmitAccusation = useCallback(async () => {
    if (!sessionId || isSubmitting) return;
    setIsSubmitting(true);
    setErrorNotice(null);
    audioEngine.playSfx('stamp');

    try {
      const filteredRationales: Partial<Record<StatementId, AccusationRationale>> = {};
      for (const id of flaggedLieIds) {
        if (rationales[id]) {
          filteredRationales[id] = rationales[id];
        }
      }
      const res = await gameApi.submitAccusation(sessionId, {
        selectedLieIds: flaggedLieIds,
        rationaleByStatement: filteredRationales,
        generalNote,
      });
      setScore(res.score);
      if (res.aiNotice) {
        setInfoNotice(res.aiNotice);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Could not evaluate your accusation. Please try again.';
      setErrorNotice(msg);
    } finally {
      setIsSubmitting(false);
    }
  }, [sessionId, isSubmitting, flaggedLieIds, rationales, generalNote]);

  const handleRevealConfession = useCallback(async () => {
    if (!sessionId || isRevealing) return;
    setIsRevealing(true);
    setErrorNotice(null);

    try {
      const payload = await gameApi.revealCase(sessionId);
      setReveal(payload);
      setScore(payload.score);
      if (payload.rewards) {
        setProfile(payload.rewards.updatedProfile);
        if (payload.rewards.newlyUnlockedCaseIds.length > 0) {
          setNewlyUnlockedCaseIds(payload.rewards.newlyUnlockedCaseIds);
          audioEngine.playSfx('unlock');
        } else if (payload.rewards.passed) {
          audioEngine.playSfx('victory');
        }
      }
      void refreshCampaign();

      const updatedPrefs = recordCompletedCase({
        caseNumber: payload.caseNumber,
        caseTitle: payload.caseTitle,
        score: payload.score.totalScore,
        maxScore: payload.score.maxPossibleScore,
        liesIdentified: payload.score.liesIdentified,
        rankTitle: payload.score.rankTitle,
        completedAt: new Date().toISOString(),
      });
      setPreferences(updatedPrefs);
      syncScreenAndHash('results', { caseId: activeCaseId });
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Unable to unseal the confession right now. Please try again.';
      setErrorNotice(msg);
    } finally {
      setIsRevealing(false);
    }
  }, [activeCaseId, sessionId, isRevealing, refreshCampaign, syncScreenAndHash]);

  const handleNavigate = useCallback(
    (target: Screen) => {
      if (target === 'hq') {
        resumeCancelledRef.current = true;
        void refreshCampaign();
        setErrorNotice(null);
        syncScreenAndHash('hq');
        return;
      }
      if (target === 'cinematic' || target === 'landing') {
        resumeCancelledRef.current = true;
        setErrorNotice(null);
        syncScreenAndHash(target);
        return;
      }
      if (!sessionId || !caseInfo) {
        // Never auto-start a case from route navigation without an active session.
        resumeCancelledRef.current = true;
        setErrorNotice(null);
        syncScreenAndHash('hq', { mode: 'replace' });
        return;
      }
      if (target === 'evidence') {
        void handleOpenEvidence();
        return;
      }
      if (target === 'interrogation') {
        const targetWitness = activeWitnessId || caseInfo.witnesses[0]?.id || '';
        setActiveWitnessId(targetWitness);
        setErrorNotice(null);
        syncScreenAndHash('interrogation', {
          caseId: activeCaseId,
          witnessId: targetWitness || undefined,
        });
        return;
      }
      if (target === 'results' && !reveal && score) {
        void handleRevealConfession();
        return;
      }
      setErrorNotice(null);
      syncScreenAndHash(target, { caseId: activeCaseId });
    },
    [
      activeCaseId,
      activeWitnessId,
      caseInfo,
      sessionId,
      reveal,
      score,
      refreshCampaign,
      handleOpenEvidence,
      handleRevealConfession,
      syncScreenAndHash,
    ],
  );

  // Full-screen cinematic introduction (no TopBar chrome)
  if (screen === 'cinematic') {
    return (
      <CinematicIntro
        skipIntroOnReturn={preferences.skipIntroOnReturn}
        voiceOverEnabled={preferences.voiceOverEnabled}
        reducedMotionOverride={preferences.reducedMotionOverride}
        onToggleSkipOnReturn={handleToggleSkipIntro}
        onToggleVoiceOver={handleToggleVoiceOver}
        onEnterHq={() => handleEnterHqFromIntro(false)}
        onSkip={() => handleEnterHqFromIntro(true)}
        onQuickStartV1={() => {
          setPreferences(updatePreferences({ hasCompletedMainIntro: true }));
          void handleStartCase('case_0427');
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0e0d0c] text-[#f0eae0] flex flex-col">
      <TopBar
        screen={screen}
        hasActiveSession={Boolean(sessionId && caseInfo)}
        hasResults={Boolean(reveal || score)}
        onNavigate={handleNavigate}
        onOpenSettings={() => setSettingsOpen(true)}
        onStartNew={() => void handleStartCase('case_0427')}
        isStarting={isStarting}
      />

      <main className="flex-1">
        {(errorNotice || (screen !== 'landing' && screen !== 'hq' && infoNotice)) && (
          <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-6 lg:px-8">
            {errorNotice && (
              <NoticeBanner
                tone="error"
                message={errorNotice}
                onDismiss={() => setErrorNotice(null)}
              />
            )}
            {screen !== 'landing' && screen !== 'hq' && infoNotice && (
              <NoticeBanner
                tone="info"
                message={infoNotice}
                onDismiss={() => setInfoNotice(null)}
              />
            )}
          </div>
        )}

        {screen === 'hq' && (
          <HeadquartersPage
            cases={campaignCases}
            profile={profile}
            newlyUnlockedCaseIds={newlyUnlockedCaseIds}
            activeSessionCaseInfo={caseInfo}
            hasActiveSession={Boolean(sessionId)}
            isStarting={isStarting}
            startingCaseId={startingCaseId}
            onStartCase={(caseId) => void handleStartCase(caseId)}
            onContinueSession={() => syncScreenAndHash('workspace', { caseId: activeCaseId })}
            onReplayIntro={() => {
              resumeCancelledRef.current = true;
              syncScreenAndHash('cinematic');
            }}
            onOpenArchiveOverview={() => {
              resumeCancelledRef.current = true;
              syncScreenAndHash('landing');
            }}
          />
        )}

        {screen === 'landing' && (
          <LandingPage
            onStartInvestigation={() => void handleStartCase('case_0427')}
            isStarting={isStarting}
            aiConfigured={aiConfigured}
            preferences={preferences}
          />
        )}

        {screen === 'intro' && caseInfo && (
          <CaseIntroPage
            caseInfo={caseInfo}
            voiceOverEnabled={preferences.voiceOverEnabled}
            reducedMotionOverride={preferences.reducedMotionOverride}
            onToggleVoiceOver={handleToggleVoiceOver}
            onStartCase={() => {
              audioEngine.playSfx('open');
              syncScreenAndHash('workspace', { caseId: activeCaseId });
            }}
            onBackToHq={() => handleNavigate('hq')}
          />
        )}

        {screen === 'workspace' && caseInfo && (
          <WorkspacePage
            caseInfo={caseInfo}
            statements={statements}
            flaggedLieIds={flaggedLieIds}
            onToggleFlag={handleToggleFlag}
            evidence={evidence}
            inspectedEvidenceIds={inspectedEvidenceIds}
            discoveredHotspotIds={discoveredHotspotIds}
            interrogationHistory={interrogationHistory}
            notes={notes}
            onNotesChange={handleNotesChange}
            onOpenWitness={handleOpenWitness}
            onOpenEvidence={handleOpenEvidence}
            onNavigate={handleNavigate}
            score={score}
            hintTokens={profile?.inventory.hintTokens ?? 0}
            revealedHints={revealedHints}
            isRequestingHint={isRequestingHint}
            onRequestHint={(stmtId) => void handleRequestHint(stmtId)}
          />
        )}

        {screen === 'scene' && caseInfo?.crimeScene && (
          <CrimeSceneView
            caseNumber={caseInfo.caseNumber}
            caseTitle={caseInfo.caseTitle}
            scene={caseInfo.crimeScene}
            locations={caseInfo.locations}
            investigationState={investigationState}
            evidence={evidence}
            inspectedEvidenceIds={inspectedEvidenceIds}
            discoveredHotspotIds={discoveredHotspotIds}
            onDiscoverHotspot={(hsId, evId) => void handleDiscoverHotspot(hsId, evId)}
            onInspectHotspot={handleInspectHotspot}
            onVisitLocation={handleVisitLocation}
            onDiscoverClue={handleDiscoverClue}
            onCombineClues={handleCombineClues}
            onSolvePuzzle={handleSolvePuzzle}
            onOpenEvidence={(evId) => void handleOpenEvidence(evId)}
            onOpenInterrogation={() =>
              syncScreenAndHash('interrogation', {
                caseId: activeCaseId,
                witnessId: activeWitnessId || caseInfo.witnesses[0]?.id,
              })
            }
            onBack={() => syncScreenAndHash('workspace', { caseId: activeCaseId })}
          />
        )}

        {screen === 'interrogation' && caseInfo && (
          <InterrogationView
            witnesses={caseInfo.witnesses}
            evidence={evidence}
            activeWitnessId={activeWitnessId}
            onSelectWitness={handleSelectWitness}
            history={interrogationHistory}
            unlockedQuestions={investigationState?.unlockedWitnessQuestions ?? []}
            isAsking={isAsking}
            retryTokens={profile?.inventory.retryTokens ?? 0}
            isLocked={Boolean(score)}
            onAskQuestion={handleAskQuestion}
            onRetryQuestion={handleRetryQuestion}
            onBack={() => syncScreenAndHash('workspace', { caseId: activeCaseId })}
          />
        )}

        {screen === 'evidence' && caseInfo && (
          <EvidenceRoomView
            evidence={evidence}
            activeEvidenceId={activeEvidenceId}
            inspectedEvidenceIds={inspectedEvidenceIds}
            witnesses={caseInfo.witnesses}
            onSelectEvidence={handleOpenEvidence}
            onAskRelatedWitness={handleOpenWitness}
            onOpenScene={
              caseInfo.crimeScene
                ? () => syncScreenAndHash('scene', { caseId: activeCaseId })
                : undefined
            }
            onOpenBoard={() => syncScreenAndHash('board', { caseId: activeCaseId })}
            onOpenTimeline={() => syncScreenAndHash('timeline', { caseId: activeCaseId })}
            onBack={() => syncScreenAndHash('workspace', { caseId: activeCaseId })}
          />
        )}

        {screen === 'board' && caseInfo && (
          <EvidenceBoardView
            statements={statements}
            evidence={evidence}
            witnesses={caseInfo.witnesses}
            timelineEvents={caseInfo.timelineEvents}
            flaggedLieIds={flaggedLieIds}
            rationales={rationales}
            onLinkStatementToEvidence={handleBoardLink}
            onToggleFlag={handleToggleFlag}
            scannerLinks={scannerLinks}
            scannerUsed={scannerUsed}
            scannerCharges={profile?.inventory.scannerCharges ?? 0}
            isScanning={isScanning}
            onRunScanner={() => void handleRunScanner()}
            onOpenEvidence={(id) => void handleOpenEvidence(id)}
            onOpenWitness={handleOpenWitness}
            onOpenScene={
              caseInfo.crimeScene
                ? () => syncScreenAndHash('scene', { caseId: activeCaseId })
                : undefined
            }
            onGoToAccusation={() => syncScreenAndHash('accusation', { caseId: activeCaseId })}
            onBack={() => syncScreenAndHash('workspace', { caseId: activeCaseId })}
          />
        )}

        {screen === 'timeline' && caseInfo && (
          <TimelineView
            caseTitle={caseInfo.caseTitle}
            caseNumber={caseInfo.caseNumber}
            events={caseInfo.timelineEvents}
            evidence={evidence}
            statements={statements}
            flaggedLieIds={flaggedLieIds}
            onToggleFlag={handleToggleFlag}
            onOpenEvidence={(id) => void handleOpenEvidence(id)}
            onOpenScene={
              caseInfo.crimeScene
                ? () => syncScreenAndHash('scene', { caseId: activeCaseId })
                : undefined
            }
            onBack={() => syncScreenAndHash('workspace', { caseId: activeCaseId })}
          />
        )}

        {screen === 'accusation' && caseInfo && (
          <AccusationView
            statements={statements}
            evidence={evidence}
            selectedLieIds={flaggedLieIds}
            onToggleLie={handleToggleFlag}
            rationales={rationales}
            onUpdateRationale={handleUpdateRationale}
            generalNote={generalNote}
            onGeneralNoteChange={setGeneralNote}
            isSubmitting={isSubmitting}
            onSubmitAccusation={handleSubmitAccusation}
            score={score}
            isRevealing={isRevealing}
            onRevealConfession={handleRevealConfession}
            onBack={() => syncScreenAndHash('workspace', { caseId: activeCaseId })}
          />
        )}

        {screen === 'results' && reveal && (
          <ResultsPage
            reveal={reveal}
            witnesses={caseInfo?.witnesses}
            onPlayAgain={() => void handleStartCase(activeCaseId)}
            onReturnToHq={() => handleNavigate('hq')}
            onStartNextCase={(nextId) => void handleStartCase(nextId)}
            isRestarting={isStarting}
          />
        )}
      </main>

      {settingsOpen && (
        <SettingsModal
          voiceOverEnabled={preferences.voiceOverEnabled}
          reducedMotionOverride={preferences.reducedMotionOverride}
          onToggleVoiceOver={handleToggleVoiceOver}
          onToggleReducedMotion={handleToggleReducedMotion}
          onReplayMainIntro={() => {
            resumeCancelledRef.current = true;
            syncScreenAndHash('cinematic');
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
