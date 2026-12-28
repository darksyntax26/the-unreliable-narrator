import { useCallback, useEffect, useState } from 'react';
import { AccusationView } from './components/AccusationView';
import { CaseIntroPage } from './components/CaseIntroPage';
import { EvidenceRoomView } from './components/EvidenceRoomView';
import { InterrogationView } from './components/InterrogationView';
import { LandingPage } from './components/LandingPage';
import { NoticeBanner } from './components/NoticeBanner';
import { ResultsPage } from './components/ResultsPage';
import { TopBar } from './components/TopBar';
import { WorkspacePage } from './components/WorkspacePage';
import { ApiClientError, gameApi } from './lib/api';
import { loadPreferences, recordCompletedCase, saveNotesDraft, type StoredPreferences } from './lib/preferences';
import type {
  AccusationRationale,
  EvidenceId,
  EvidenceItem,
  InterrogationMessage,
  PublicCaseInfo,
  PublicStatement,
  RevealPayload,
  ScoreBreakdown,
  Screen,
  StatementId,
  WitnessId,
} from './types/game';

const EMPTY_HISTORY: Record<WitnessId, InterrogationMessage[]> = {
  priya: [],
  mohan: [],
  rao: [],
};

export default function App() {
  const [screen, setScreen] = useState<Screen>('landing');
  const [preferences, setPreferences] = useState<StoredPreferences>(() => loadPreferences());
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);

  // Session token lives strictly in React memory (never persisted in localStorage).
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [caseInfo, setCaseInfo] = useState<PublicCaseInfo | null>(null);
  const [statements, setStatements] = useState<PublicStatement[]>([]);
  const [evidence, setEvidence] = useState<EvidenceItem[]>([]);
  const [inspectedEvidenceIds, setInspectedEvidenceIds] = useState<EvidenceId[]>([]);
  const [activeEvidenceId, setActiveEvidenceId] = useState<EvidenceId>('ev_clock');

  const [activeWitnessId, setActiveWitnessId] = useState<WitnessId>('priya');
  const [interrogationHistory, setInterrogationHistory] =
    useState<Record<WitnessId, InterrogationMessage[]>>(EMPTY_HISTORY);

  const [flaggedLieIds, setFlaggedLieIds] = useState<StatementId[]>([]);
  const [rationales, setRationales] = useState<Partial<Record<StatementId, AccusationRationale>>>({});
  const [generalNote, setGeneralNote] = useState('');
  const [notes, setNotes] = useState<string>(() => loadPreferences().notesDraft);

  const [score, setScore] = useState<ScoreBreakdown | null>(null);
  const [reveal, setReveal] = useState<RevealPayload | null>(null);

  const [isStarting, setIsStarting] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRevealing, setIsRevealing] = useState(false);

  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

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
    return () => {
      active = false;
    };
  }, []);

  const handleNotesChange = useCallback((next: string) => {
    setNotes(next);
    saveNotesDraft(next);
  }, []);

  const handleStartInvestigation = useCallback(async () => {
    if (isStarting) return;
    setIsStarting(true);
    setErrorNotice(null);
    setInfoNotice(null);

    try {
      const started = await gameApi.startCase();
      setSessionId(started.sessionId);
      setCaseInfo(started.caseInfo);
      setStatements(started.statements);
      setAiConfigured(started.aiConfigured);
      setFlaggedLieIds([]);
      setRationales({});
      setGeneralNote('');
      setScore(null);
      setReveal(null);
      setInterrogationHistory({ priya: [], mohan: [], rao: [] });
      setInspectedEvidenceIds([]);
      setActiveEvidenceId('ev_clock');
      setActiveWitnessId('priya');

      if (started.aiNotice) {
        setInfoNotice(started.aiNotice);
      }

      const evRes = await gameApi.getEvidence(started.sessionId);
      setEvidence(evRes.evidence);
      setInspectedEvidenceIds(evRes.inspectedEvidenceIds);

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
    }
  }, [isStarting]);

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

  const handleOpenEvidence = useCallback(
    async (id?: EvidenceId) => {
      const targetId = id ?? activeEvidenceId;
      setActiveEvidenceId(targetId);
      setScreen('evidence');
      window.scrollTo({ top: 0, behavior: 'smooth' });

      if (!sessionId) return;
      try {
        const res = await gameApi.getEvidence(sessionId, targetId);
        setEvidence(res.evidence);
        setInspectedEvidenceIds(res.inspectedEvidenceIds);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setErrorNotice(err.message);
        }
      }
    },
    [activeEvidenceId, sessionId],
  );

  const handleOpenWitness = useCallback((id: WitnessId) => {
    setActiveWitnessId(id);
    setScreen('interrogation');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleAskQuestion = useCallback(
    async (witnessId: WitnessId, question: string): Promise<boolean> => {
      if (!sessionId) {
        setErrorNotice('No active investigation session. Start a new case first.');
        return false;
      }

      setIsAsking(true);
      setErrorNotice(null);

      try {
        const res = await gameApi.askWitness(sessionId, witnessId, question);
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

  const handleSubmitAccusation = useCallback(async () => {
    if (!sessionId || isSubmitting) return;
    setIsSubmitting(true);
    setErrorNotice(null);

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
  }, [sessionId, isRevealing]);

  const handleNavigate = useCallback(
    (target: Screen) => {
      if (target !== 'landing' && !sessionId) {
        void handleStartInvestigation();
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
    [sessionId, reveal, score, handleStartInvestigation, handleOpenEvidence, handleRevealConfession],
  );

  return (
    <div className="min-h-screen bg-[#0e0d0c] text-[#f0eae0] flex flex-col">
      <TopBar
        screen={screen}
        hasActiveSession={Boolean(sessionId)}
        hasResults={Boolean(reveal || score)}
        onNavigate={handleNavigate}
        onStartNew={handleStartInvestigation}
        isStarting={isStarting}
      />

      <main className="flex-1">
        {(errorNotice || (screen !== 'landing' && infoNotice)) && (
          <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-6 lg:px-8">
            {errorNotice && (
              <NoticeBanner
                tone="error"
                message={errorNotice}
                onDismiss={() => setErrorNotice(null)}
              />
            )}
            {screen !== 'landing' && infoNotice && (
              <NoticeBanner
                tone="info"
                message={infoNotice}
                onDismiss={() => setInfoNotice(null)}
              />
            )}
          </div>
        )}

        {screen === 'landing' && (
          <LandingPage
            onStartInvestigation={handleStartInvestigation}
            isStarting={isStarting}
            aiConfigured={aiConfigured}
            preferences={preferences}
          />
        )}

        {screen === 'intro' && caseInfo && (
          <CaseIntroPage
            caseInfo={caseInfo}
            onStartCase={() => {
              setScreen('workspace');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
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
            interrogationHistory={interrogationHistory}
            notes={notes}
            onNotesChange={handleNotesChange}
            onOpenWitness={handleOpenWitness}
            onOpenEvidence={handleOpenEvidence}
            onNavigate={handleNavigate}
            score={score}
          />
        )}

        {screen === 'interrogation' && caseInfo && (
          <InterrogationView
            witnesses={caseInfo.witnesses}
            activeWitnessId={activeWitnessId}
            onSelectWitness={setActiveWitnessId}
            history={interrogationHistory}
            isAsking={isAsking}
            onAskQuestion={handleAskQuestion}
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
            onPlayAgain={handleStartInvestigation}
            isRestarting={isStarting}
          />
        )}
      </main>
    </div>
  );
}
