import { useCallback, useEffect, useState } from 'react';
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
  const [preferences, setPreferences] = useState<StoredPreferences>(initialPrefs);
  const [screen, setScreen] = useState<Screen>(
    initialPrefs.hasCompletedMainIntro || initialPrefs.skipIntroOnReturn ? 'hq' : 'cinematic',
  );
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

    if (storedSessionId) {
      gameApi
        .resumeSession(storedSessionId)
        .then((res) => {
          if (!active) return;
          setSessionId(storedSessionId);
          setActiveCaseId(res.caseId);
          setCaseInfo(res.caseInfo);
          setStatements(res.statements);
          setEvidence(res.evidence);
          setInspectedEvidenceIds(res.inspectedEvidenceIds);
          setActiveEvidenceId(res.evidence[0]?.id ?? '');
          setInterrogationHistory(res.interrogationHistory);
          setActiveWitnessId(res.caseInfo.witnesses[0]?.id ?? '');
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
          setScreen(res.phase === 'revealed' && res.reveal ? 'results' : 'workspace');
        })
        .catch(() => {
          if (!active) return;
          try {
            window.sessionStorage.removeItem('un_active_session_id');
          } catch {
            // ignore storage errors
          }
          setSessionId(null);
        });
    }

    return () => {
      active = false;
    };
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
      setPreferences(
        updatePreferences({
          hasCompletedMainIntro: true,
          ...(persistSkip ? { skipIntroOnReturn: true } : {}),
        }),
      );
      setErrorNotice(null);
      void refreshCampaign();
      setScreen('hq');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [refreshCampaign],
  );

  const handleNotesChange = useCallback((next: string) => {
    setNotes(next);
    saveNotesDraft(next);
  }, []);

  const handleStartCase = useCallback(
    async (targetCaseId: CaseId = 'case_0427') => {
      if (isStarting) return;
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

        setScreen('intro');
        window.scrollTo({ top: 0, behavior: 'smooth' });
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
      setScreen('evidence');
      window.scrollTo({ top: 0, behavior: 'smooth' });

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
    [activeEvidenceId, evidence, sessionId],
  );

  const handleOpenWitness = useCallback((id: WitnessId) => {
    setActiveWitnessId(id);
    setScreen('interrogation');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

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
      setScreen('results');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Unable to unseal the confession right now. Please try again.';
      setErrorNotice(msg);
    } finally {
      setIsRevealing(false);
    }
  }, [sessionId, isRevealing, refreshCampaign]);

  const handleNavigate = useCallback(
    (target: Screen) => {
      if (target === 'hq') {
        void refreshCampaign();
        setErrorNotice(null);
        setScreen('hq');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (target === 'cinematic' || target === 'landing') {
        setErrorNotice(null);
        setScreen(target);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (!sessionId) {
        void handleStartCase('case_0427');
        return;
      }
      if (target === 'evidence') {
        void handleOpenEvidence();
        return;
      }
      if (target === 'results' && !reveal && score) {
        void handleRevealConfession();
        return;
      }
      setErrorNotice(null);
      setScreen(target);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [sessionId, reveal, score, refreshCampaign, handleStartCase, handleOpenEvidence, handleRevealConfession],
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
        hasActiveSession={Boolean(sessionId)}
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
            onContinueSession={() => setScreen('workspace')}
            onReplayIntro={() => setScreen('cinematic')}
            onOpenArchiveOverview={() => setScreen('landing')}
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
              setScreen('workspace');
              window.scrollTo({ top: 0, behavior: 'smooth' });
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
            onOpenInterrogation={() => setScreen('interrogation')}
            onBack={() => setScreen('workspace')}
          />
        )}

        {screen === 'interrogation' && caseInfo && (
          <InterrogationView
            witnesses={caseInfo.witnesses}
            evidence={evidence}
            activeWitnessId={activeWitnessId}
            onSelectWitness={setActiveWitnessId}
            history={interrogationHistory}
            unlockedQuestions={investigationState?.unlockedWitnessQuestions ?? []}
            isAsking={isAsking}
            retryTokens={profile?.inventory.retryTokens ?? 0}
            isLocked={Boolean(score)}
            onAskQuestion={handleAskQuestion}
            onRetryQuestion={handleRetryQuestion}
            onBack={() => setScreen('workspace')}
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
            onOpenScene={caseInfo.crimeScene ? () => setScreen('scene') : undefined}
            onOpenBoard={() => setScreen('board')}
            onOpenTimeline={() => setScreen('timeline')}
            onBack={() => setScreen('workspace')}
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
            onOpenScene={caseInfo.crimeScene ? () => setScreen('scene') : undefined}
            onGoToAccusation={() => setScreen('accusation')}
            onBack={() => setScreen('workspace')}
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
            onOpenScene={caseInfo.crimeScene ? () => setScreen('scene') : undefined}
            onBack={() => setScreen('workspace')}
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
            onBack={() => setScreen('workspace')}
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
          onReplayMainIntro={() => setScreen('cinematic')}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
