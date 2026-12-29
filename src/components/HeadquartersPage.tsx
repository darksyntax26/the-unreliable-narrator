import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Award,
  Check,
  Film,
  Lightbulb,
  Lock,
  Play,
  Radar,
  RotateCcw,
  Star,
  Users,
  X,
} from 'lucide-react';
import { ASSETS } from '../lib/assets';
import { audioEngine } from '../lib/audio';
import type { CampaignCaseSummary, CaseId, PublicCaseInfo, PublicPlayerProfile } from '../types/game';
import { SafeImage } from './SafeImage';

interface HeadquartersPageProps {
  cases: CampaignCaseSummary[];
  profile: PublicPlayerProfile | null;
  newlyUnlockedCaseIds: CaseId[];
  activeSessionCaseInfo: PublicCaseInfo | null;
  hasActiveSession: boolean;
  isStarting: boolean;
  startingCaseId: CaseId | null;
  onStartCase: (caseId: CaseId) => void;
  onContinueSession: () => void;
  onReplayIntro: () => void;
  onOpenArchiveOverview: () => void;
  onOpenCoopRooms?: () => void;
}

const DIFFICULTY_ACCENT: Record<string, string> = {
  Easy: 'text-[#a7d2be] border-[#5d7d6e]/60',
  Medium: 'text-[#ebd29a] border-[#c6a564]/55',
  Hard: 'text-[#ebb491] border-[#b06d44]/60',
  Expert: 'text-[#efa2ad] border-[#8a2835]/70',
  Master: 'text-[#b7c4f5] border-[#6473b8]/70',
  Final: 'text-[#f5efe6] border-[#c6a564] bg-[#36161b]/90',
};

export function HeadquartersPage({
  cases,
  profile,
  newlyUnlockedCaseIds,
  activeSessionCaseInfo,
  hasActiveSession,
  isStarting,
  startingCaseId,
  onStartCase,
  onContinueSession,
  onReplayIntro,
  onOpenArchiveOverview,
  onOpenCoopRooms,
}: HeadquartersPageProps) {
  const [achievementsOpen, setAchievementsOpen] = useState(false);

  useEffect(() => {
    if (!achievementsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAchievementsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [achievementsOpen]);

  const unlockedCount = profile?.achievements.filter((a) => a.unlocked).length ?? 0;
  const totalAchievements = profile?.achievements.length ?? 8;
  const totalAttempts = cases.reduce((acc, c) => acc + c.attempts, 0);
  const perfectCount = profile?.perfectCaseIds.length ?? 0;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 animate-fade-in">
      {/* Command Centre Hero */}
      <section className="relative overflow-hidden border-y archival-rule bg-[#12100e]">
        <div className="absolute inset-0">
          <SafeImage
            src={ASSETS.hqArchiveHero}
            alt="Detective Archive Command Centre"
            fallbackLabel="Investigation Headquarters"
            className="h-full w-full object-cover object-center opacity-40"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0c0b0a]/96 via-[#0c0b0a]/82 to-[#0c0b0a]/62" />
        </div>

        <div className="relative z-10 p-6 sm:p-9 lg:p-11">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#c6a564]">
                Investigation Headquarters · Archival Division
              </p>
              <h1 className="mt-2 font-serif text-4xl sm:text-5xl font-semibold tracking-tight text-[#f5efe6]">
                Command Room
              </h1>
              <p className="mt-2.5 max-w-xl text-sm leading-relaxed text-[#cfc6b8]">
                Six official statements. Three deliberate lies. Explore connected rooms, deploy forensic tools, and expose two or more lies to unseal the next dossier.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {hasActiveSession && activeSessionCaseInfo && (
                <button
                  type="button"
                  onClick={() => {
                    audioEngine.playSfx('open');
                    onContinueSession();
                  }}
                  className="inline-flex items-center gap-2 bg-[#6e1d27] px-5 py-2.5 text-xs font-medium uppercase tracking-wider text-[#f5efe6] hover:bg-[#8a2835] cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Continue Case {activeSessionCaseInfo.caseNumber}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  audioEngine.playSfx('click');
                  setAchievementsOpen(true);
                }}
                className="inline-flex items-center gap-2 border archival-rule bg-[#141210]/88 px-4 py-2.5 text-xs font-medium text-[#dbc28c] hover:border-[#c6a564]/65 cursor-pointer"
              >
                <Award className="h-4 w-4" aria-hidden="true" />
                <span>Honors ({unlockedCount}/{totalAchievements})</span>
              </button>
              {onOpenCoopRooms && (
                <button
                  type="button"
                  onClick={() => {
                    audioEngine.playSfx('click');
                    onOpenCoopRooms();
                  }}
                  className="inline-flex items-center gap-1.5 border archival-rule bg-[#141210]/88 px-3.5 py-2.5 text-xs text-[#dbc28c] hover:border-[#c6a564]/65 cursor-pointer"
                >
                  <Users className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Co-op Rooms</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  audioEngine.playSfx('click');
                  onReplayIntro();
                }}
                className="inline-flex items-center gap-1.5 border archival-rule bg-[#141210]/88 px-3.5 py-2.5 text-xs text-[#e0d6c7] hover:border-[#c6a564]/65 cursor-pointer"
              >
                <Film className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Replay Intro</span>
              </button>
            </div>
          </div>

          {/* Investigator Record Strip (editorial hairline dividers — no SaaS card bloat) */}
          {profile && (
            <div className="mt-9 grid gap-7 border-t archival-rule pt-6 lg:grid-cols-12 items-end">
              <div className="lg:col-span-5">
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#8c8273]">
                      Career Rank · Tier {profile.careerRank.level}
                    </p>
                    <p className="mt-1 font-serif text-2xl font-medium text-[#dbc28c]">
                      {profile.careerRank.title}
                    </p>
                  </div>
                  <p className="font-mono text-xs text-[#f0eae0] tabular-nums">
                    {profile.xp} XP
                    {profile.careerRank.nextRankXp !== null && (
                      <span className="text-[#8c8273]"> / {profile.careerRank.nextRankXp}</span>
                    )}
                  </p>
                </div>
                <div className="mt-3 h-[3px] w-full bg-[#2a241f]">
                  <div
                    className="h-full bg-[#c6a564] transition-all duration-500"
                    style={{ width: `${profile.careerRank.progressPercent}%` }}
                  />
                </div>
              </div>

              <dl className="lg:col-span-7 grid grid-cols-3 sm:grid-cols-6 gap-4 text-xs lg:border-l archival-rule lg:pl-7">
                <div>
                  <dt className="text-[#8c8273]">Closed</dt>
                  <dd className="mt-1 font-mono text-lg text-[#f0eae0] tabular-nums">
                    {profile.totalCasesCompleted}/{cases.length}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#8c8273]">Perfect</dt>
                  <dd className="mt-1 font-mono text-lg text-[#dbc28c] tabular-nums">
                    {perfectCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#8c8273]">Started</dt>
                  <dd className="mt-1 font-mono text-lg text-[#f0eae0] tabular-nums">
                    {totalAttempts}
                  </dd>
                </div>
                <div>
                  <dt className="inline-flex items-center gap-1 text-[#c6a564]">
                    <Lightbulb className="h-3 w-3" aria-hidden="true" />
                    <span>Hints</span>
                  </dt>
                  <dd className="mt-1 font-mono text-lg text-[#f0eae0] tabular-nums">
                    {profile.inventory.hintTokens}
                  </dd>
                </div>
                <div>
                  <dt className="inline-flex items-center gap-1 text-[#c6a564]">
                    <Radar className="h-3 w-3" aria-hidden="true" />
                    <span>Scan</span>
                  </dt>
                  <dd className="mt-1 font-mono text-lg text-[#f0eae0] tabular-nums">
                    {profile.inventory.scannerCharges}
                  </dd>
                </div>
                <div>
                  <dt className="inline-flex items-center gap-1 text-[#c6a564]">
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>Retry</span>
                  </dt>
                  <dd className="mt-1 font-mono text-lg text-[#f0eae0] tabular-nums">
                    {profile.inventory.retryTokens}
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </div>
      </section>

      {/* Campaign Dossier Selection */}
      <section className="mt-12" aria-labelledby="campaign-heading">
        <div className="flex flex-col gap-2 border-b archival-rule pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c6a564]">
              Active &amp; Sealed Files
            </p>
            <h2 id="campaign-heading" className="mt-1 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
              Case Files
            </h2>
          </div>
          <button
            type="button"
            onClick={onOpenArchiveOverview}
            className="text-xs text-[#c6a564] underline decoration-[#c6a564]/40 underline-offset-4 hover:text-[#dbc28c] self-start sm:self-auto cursor-pointer"
          >
            Classic Case 0427 Overview (V1)
          </button>
        </div>

        <div className="mt-8 grid gap-7 md:grid-cols-2 lg:grid-cols-2">
          {cases.map((mission) => {
            const isJustUnlocked = newlyUnlockedCaseIds.includes(mission.caseId);
            const isLoadingThis = isStarting && startingCaseId === mission.caseId;
            const coverSrc = ASSETS.caseCovers[mission.coverAssetKey] ?? ASSETS.heroCourtyard;
            const reqCase = mission.unlockRequiresCaseId
              ? cases.find((c) => c.caseId === mission.unlockRequiresCaseId)
              : null;
            const isFinale = mission.levelNumber === 7;

            return (
              <article
                key={mission.caseId}
                className={`group flex flex-col border bg-[#13110f] transition-colors ${
                  isFinale ? 'md:col-span-2 ' : ''
                }${
                  isJustUnlocked
                    ? 'border-[#c6a564] animate-unlock-pulse'
                    : mission.unlocked
                      ? isFinale
                        ? 'border-[#c6a564]/55 hover:border-[#c6a564]'
                        : 'archival-rule hover:border-[#c6a564]/55'
                      : 'archival-rule opacity-82'
                }`}
              >
                <div className="relative aspect-[16/9] overflow-hidden bg-[#0c0b0a]">
                  <SafeImage
                    src={coverSrc}
                    alt={mission.unlocked ? mission.caseTitle : 'Sealed dossier'}
                    fallbackLabel={mission.caseTitle}
                    className={`h-full w-full object-cover transition-transform duration-700 ${
                      mission.unlocked
                        ? 'group-hover:scale-[1.03]'
                        : 'grayscale brightness-[0.30] contrast-110 blur-[1px]'
                    }`}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#13110f] via-[#13110f]/20 to-transparent" />

                  <div className="absolute left-4 right-4 top-4 flex items-center justify-between gap-2">
                    <span className="border border-[#e8dbc6]/22 bg-[#0c0b0a]/86 px-2.5 py-1 font-mono text-[10px] tracking-[0.14em] text-[#f0eae0] tabular-nums">
                      LEVEL 0{mission.levelNumber} · CASE {mission.caseNumber}
                    </span>
                    <span
                      className={`border bg-[#0c0b0a]/82 px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider ${
                        DIFFICULTY_ACCENT[mission.difficulty] ?? DIFFICULTY_ACCENT.Easy
                      }`}
                    >
                      {mission.difficulty}
                    </span>
                  </div>

                  {!mission.unlocked && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#080706]/42 px-6 text-center">
                      <Lock className="h-6 w-6 text-[#c6a564]" aria-hidden="true" />
                      <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.2em] text-[#e0d6c7]">
                        Sealed File
                      </p>
                      <p className="mt-1 text-xs text-[#bdb2a0]">
                        Close Level 0{reqCase?.levelNumber ?? mission.levelNumber - 1} (2+ lies) to unseal
                      </p>
                    </div>
                  )}

                  {mission.completed && (
                    <div className="absolute bottom-3 right-4 inline-flex items-center gap-1.5 border border-[#c6a564]/65 bg-[#0c0b0a]/90 px-2.5 py-1 text-[11px] text-[#dbc28c]">
                      {mission.perfectCleared ? (
                        <Star className="h-3.5 w-3.5 fill-[#c6a564] text-[#c6a564]" aria-hidden="true" />
                      ) : (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span className="font-mono">
                        {mission.perfectCleared ? '60/60 VERIFIED' : `CLEARED · ${mission.bestScore}/60`}
                      </span>
                    </div>
                  )}

                  {isJustUnlocked && !mission.completed && (
                    <div className="absolute bottom-3 right-4 bg-[#c6a564] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#0e0d0c]">
                      Unsealed
                    </div>
                  )}
                </div>

                <div className="flex flex-1 flex-col p-6">
                  <p className="font-mono text-[11px] text-[#8c8273]">
                    {mission.unlocked ? mission.location : 'Location classified until prerequisite cleared'}
                  </p>
                  <h3 className="mt-1.5 font-serif text-3xl font-semibold text-[#f0eae0]">
                    {mission.caseTitle}
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#cfc6b8] line-clamp-2">
                    {mission.unlocked
                      ? mission.briefDescription
                      : 'Complete the preceding investigation to break the archive seal and inspect this dossier.'}
                  </p>

                  <dl className="mt-5 grid grid-cols-3 gap-3 border-y archival-rule py-3 text-xs">
                    <div>
                      <dt className="text-[#8c8273]">Exhibits</dt>
                      <dd className="mt-0.5 font-mono text-[#f0eae0] tabular-nums">{mission.exhibitCount}</dd>
                    </div>
                    <div>
                      <dt className="text-[#8c8273]">Witnesses</dt>
                      <dd className="mt-0.5 font-mono text-[#f0eae0] tabular-nums">{mission.witnessCount}</dd>
                    </div>
                    <div>
                      <dt className="text-[#8c8273]">Record</dt>
                      <dd className="mt-0.5 font-mono text-[#dbc28c] tabular-nums">
                        {mission.attempts > 0 ? `${mission.bestScore} / 60` : 'Unopened'}
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-5 flex items-center justify-between gap-4">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#8c8273]">
                      {mission.unlocked ? `${mission.objectives.length} objectives · 3 lies` : 'Restricted'}
                    </span>
                    <button
                      type="button"
                      disabled={!mission.unlocked || isStarting}
                      onClick={() => {
                        audioEngine.unlockAndStartAmbience();
                        audioEngine.playSfx('open');
                        onStartCase(mission.caseId);
                      }}
                      className={`inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium uppercase tracking-[0.08em] whitespace-nowrap cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
                        mission.unlocked
                          ? 'bg-[#6e1d27] text-[#f5efe6] hover:bg-[#8a2835]'
                          : 'border archival-rule bg-[#191614] text-[#8c8273]'
                      }`}
                    >
                      {mission.unlocked ? (
                        <>
                          <span>
                            {isLoadingThis
                              ? 'Unsealing…'
                              : mission.completed
                                ? 'Replay File'
                                : 'Open Dossier'}
                          </span>
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </>
                      ) : (
                        <>
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Locked</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Honors / Achievements Modal */}
      {achievementsOpen && profile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#080706]/84 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="achievements-modal-title"
        >
          <div className="w-full max-w-lg border archival-rule bg-[#141210] p-6 shadow-2xl animate-fade-in">
            <div className="flex items-center justify-between border-b archival-rule pb-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c6a564]">
                  Archival Service Record
                </p>
                <h2 id="achievements-modal-title" className="mt-1 font-serif text-2xl font-semibold text-[#f0eae0]">
                  Honors ({unlockedCount} / {totalAchievements})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAchievementsOpen(false)}
                aria-label="Close honors"
                className="p-1.5 text-[#bdb2a0] hover:text-[#f0eae0] cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <ul className="mt-4 divide-y archival-rule">
              {profile.achievements.map((ach) => (
                <li
                  key={ach.id}
                  className={`flex items-start gap-3.5 py-3.5 ${ach.unlocked ? '' : 'opacity-55'}`}
                >
                  <div
                    className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center border ${
                      ach.unlocked
                        ? 'border-[#c6a564] bg-[#c6a564]/15 text-[#dbc28c]'
                        : 'archival-rule bg-[#191614] text-[#6f6659]'
                    }`}
                  >
                    {ach.unlocked ? (
                      <Award className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </div>
                  <div>
                    <p className={`text-sm font-medium ${ach.unlocked ? 'text-[#f0eae0]' : 'text-[#bdb2a0]'}`}>
                      {ach.title}
                    </p>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#8c8273]">
                      {ach.description}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
