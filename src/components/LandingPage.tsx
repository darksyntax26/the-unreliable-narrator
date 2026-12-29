import { useState } from 'react';
import { ArrowRight, Compass, Eye, FileSearch, Mic, Scale } from 'lucide-react';
import { ASSETS } from '../lib/assets';
import type { StoredPreferences } from '../lib/preferences';
import { MagneticButton } from './CinematicMotion';
import { SafeImage } from './SafeImage';

interface LandingPageProps {
  onStartInvestigation: () => void;
  onOpenCampaign?: () => void;
  isStarting: boolean;
  aiConfigured: boolean | null;
  preferences: StoredPreferences;
}

const CHAPTERS = [
  { id: 'chapter-1', label: 'I · Premise' },
  { id: 'chapter-2', label: 'II · The Briefing' },
  { id: 'chapter-3', label: 'III · Protocol' },
  { id: 'chapter-4', label: 'IV · Case 0427' },
  { id: 'chapter-5', label: 'V · The Standard' },
] as const;

export function LandingPage({
  onStartInvestigation,
  onOpenCampaign,
  isStarting,
  aiConfigured,
  preferences,
}: LandingPageProps) {
  const [activeChapter, setActiveChapter] = useState<number>(0);

  const scrollToChapter = (index: number) => {
    setActiveChapter(index);
    const id = CHAPTERS[index]?.id;
    if (!id || typeof document === 'undefined') return;
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="animate-fade-in relative">
      {/* Sliding Chapter Option Pills */}
      <nav
        aria-label="Story chapters"
        className="sticky top-16 z-30 border-b archival-rule bg-[#0e0d0c]/88 backdrop-blur-md"
      >
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2 sm:px-6 lg:px-8 overflow-x-auto">
          <div className="relative inline-flex items-center gap-1 bg-[#151311] p-1 border archival-rule">
            {CHAPTERS.map((chap, idx) => {
              const active = idx === activeChapter;
              return (
                <button
                  key={chap.id}
                  type="button"
                  onClick={() => scrollToChapter(idx)}
                  className={`relative px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#6e1d27] text-[#f5efe6]'
                      : 'text-[#bdb2a0] hover:text-[#dbc28c]'
                  }`}
                >
                  {chap.label}
                </button>
              );
            })}
          </div>
          {onOpenCampaign && (
            <button
              type="button"
              onClick={onOpenCampaign}
              className="hidden sm:inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-[#c6a564] hover:text-[#dbc28c] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              <span>7-Case Campaign HQ</span>
            </button>
          )}
        </div>
      </nav>

      {/* Chapter I — Premise Hero */}
      <section
        id="chapter-1"
        onPointerEnter={() => setActiveChapter(0)}
        className="relative min-h-[580px] lg:min-h-[660px] flex items-end overflow-hidden border-b archival-rule"
      >
        <div className="absolute inset-0">
          <SafeImage
            src={ASSETS.heroCourtyard}
            alt="Nighttime view of Suryagarh Haveli carved sandstone study and courtyard lit by brass lanterns"
            fallbackLabel="Suryagarh Haveli — Night Archive"
            className="h-full w-full object-cover object-center animate-ken-burns"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0e0d0c] via-[#0e0d0c]/72 to-[#0e0d0c]/30" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0e0d0c]/90 via-[#0e0d0c]/48 to-transparent" />
          <div className="film-grain pointer-events-none absolute inset-0 opacity-[0.04]" />
        </div>

        <div className="relative z-10 mx-auto w-full max-w-6xl px-4 pb-16 pt-24 sm:px-6 lg:px-8 lg:pb-20">
          <div className="max-w-2xl">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-[#dbc28c]">
              Chapter I · Case Archive 0427 · Interactive AI Mystery
            </p>
            <h1 className="mt-4 font-serif text-[clamp(2.6rem,5.6vw,4.7rem)] font-semibold leading-[1.03] tracking-tight text-[#f5efe6] animate-title-rise">
              The Unreliable Narrator
            </h1>
            <p className="mt-4 font-serif text-xl sm:text-2xl italic text-[#dbc28c]">
              “Every story has a truth. Every narrator has a secret.”
            </p>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-[#cfc6b8]">
              Six statements summarize a suspicious death inside an old Indian haveli. Three honor
              the archival record; three are deliberate lies planted to protect the truth. Here, the
              narrator itself is your biggest suspect.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-4">
              <MagneticButton
                type="button"
                onClick={onStartInvestigation}
                disabled={isStarting}
                className="inline-flex items-center gap-2.5 rounded-sm bg-[#6e1d27] px-7 py-3.5 text-sm font-medium tracking-wide text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-60 whitespace-nowrap cursor-pointer shadow-lg"
              >
                <span>{isStarting ? 'Preparing Case File…' : 'Start Investigation'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </MagneticButton>
              {onOpenCampaign && (
                <button
                  type="button"
                  onClick={onOpenCampaign}
                  className="rounded-sm border border-[#c6a564]/55 px-5 py-3.5 text-sm text-[#dbc28c] hover:bg-[#c6a564]/10 whitespace-nowrap cursor-pointer"
                >
                  Open Campaign HQ
                </button>
              )}
            </div>

            {preferences.casesCompleted > 0 && (
              <p className="mt-6 font-mono text-xs text-[#a89d8c] tabular-nums">
                Previous best: {preferences.bestScore}/60 · {preferences.casesCompleted}{' '}
                {preferences.casesCompleted === 1 ? 'case closed' : 'cases closed'}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Chapter II — The Six Statements */}
      <section
        id="chapter-2"
        onPointerEnter={() => setActiveChapter(1)}
        className="border-b archival-rule bg-[#12100e]"
      >
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#c6a564]">
              Chapter II · The Briefing Mechanic
            </p>
            <h2 className="mt-2 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
              Three Truths. Three Calculated Lies.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#bdb2a0]">
              Every campaign dossier opens with six crisp narrator sentences locked to a deterministic
              server-side ledger. Even live Gemini narration can never invent facts or reveal which
              three claims were falsified until your accusation is sealed.
            </p>
          </div>

          <div className="mt-10 grid gap-5 md:grid-cols-3">
            <div className="border archival-rule bg-[#161411] p-6 dossier-card-glow">
              <Eye className="h-5 w-5 text-[#c6a564]" aria-hidden="true" />
              <h3 className="mt-3 font-serif text-2xl text-[#f0eae0]">Explore Real Rooms</h3>
              <p className="mt-2 text-xs leading-relaxed text-[#bdb2a0]">
                Zoom into 2.5D crime scenes, apply forensic tools (UV, fingerprint, audio, document), and solve mechanical locks to uncover sealed clues.
              </p>
            </div>
            <div className="border archival-rule bg-[#161411] p-6 dossier-card-glow">
              <Mic className="h-5 w-5 text-[#c6a564]" aria-hidden="true" />
              <h3 className="mt-3 font-serif text-2xl text-[#f0eae0]">Interrogate &amp; Confront</h3>
              <p className="mt-2 text-xs leading-relaxed text-[#bdb2a0]">
                Question knowledge-locked witnesses by text or optional microphone input, present physical exhibits directly, and press under heightened scrutiny.
              </p>
            </div>
            <div className="border archival-rule bg-[#161411] p-6 dossier-card-glow">
              <FileSearch className="h-5 w-5 text-[#c6a564]" aria-hidden="true" />
              <h3 className="mt-3 font-serif text-2xl text-[#f0eae0]">Archive Forge &amp; Graph</h3>
              <p className="mt-2 text-xs leading-relaxed text-[#bdb2a0]">
                Synthesize uncovered clues, run deterministic Evidence Intelligence, and pin contradictions straight into your formal accusation filing.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Chapter III — Investigation Protocol */}
      <section
        id="chapter-3"
        onPointerEnter={() => setActiveChapter(2)}
        className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b archival-rule pb-6">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#c6a564]">
              Chapter III · Investigation Protocol
            </p>
            <h2 className="mt-1.5 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
              How to Play
            </h2>
          </div>
          <p className="max-w-md text-sm text-[#bdb2a0]">
            Every contradiction is grounded in verifiable logs, objects, and sworn testimony—never guesswork.
          </p>
        </div>

        <div className="mt-10 grid gap-10 md:grid-cols-3">
          <div>
            <p className="font-mono text-xs text-[#c6a564] tabular-nums">01</p>
            <h3 className="mt-2 font-serif text-2xl font-medium text-[#f0eae0]">
              Read the Six Statements
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-[#bdb2a0]">
              Open the narrator’s briefing for any of the seven cases. Exactly three sentences contain
              deliberate falsehoods about time, weapon, or alibi. Flag every claim you doubt.
            </p>
          </div>
          <div>
            <p className="font-mono text-xs text-[#c6a564] tabular-nums">02</p>
            <h3 className="mt-2 font-serif text-2xl font-medium text-[#f0eae0]">
              Cross-Check Evidence &amp; Witnesses
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-[#bdb2a0]">
              Inspect physical exhibits, uncover hidden clues, and interview witnesses directly. Ask
              adaptive follow-up questions to uncover what each witness really heard and logged.
            </p>
          </div>
          <div>
            <p className="font-mono text-xs text-[#c6a564] tabular-nums">03</p>
            <h3 className="mt-2 font-serif text-2xl font-medium text-[#f0eae0]">
              Accuse &amp; Unseal the Confession
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-[#bdb2a0]">
              Submit the three statements you judge false, pair each with supporting evidence, and lock
              your verdict. Only then does the server unseal the ledger and the narrator’s confession.
            </p>
          </div>
        </div>
      </section>

      {/* Chapter IV — Featured Dossier */}
      <section
        id="chapter-4"
        onPointerEnter={() => setActiveChapter(3)}
        className="border-t archival-rule bg-[#13110f]"
      >
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="grid gap-10 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-5 overflow-hidden bg-[#1b1815] border archival-rule">
              <SafeImage
                src={ASSETS.evidenceClock}
                alt="Antique wall clock stopped inside Suryagarh Haveli"
                fallbackLabel="Case 0427 — The Haveli Clock"
                className="h-full min-h-[280px] w-full object-cover transition-transform duration-700 hover:scale-[1.03]"
              />
            </div>

            <div className="lg:col-span-7 flex flex-col justify-center">
              <p className="font-mono text-xs tracking-[0.16em] text-[#c6a564]">
                Chapter IV · Case 0427 · Old Quarter, Udaipur
              </p>
              <h2 className="mt-2 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
                The Haveli Clock
              </h2>
              <p className="mt-4 text-base leading-relaxed text-[#cfc6b8] max-w-xl">
                Retired archivist Devraj Malhotra lies dead inside his ground-floor study during an
                October squall. The wall clock ceased ticking, the kitchen latch clicked twice in the
                dark, and someone edited the official story before it reached your desk.
              </p>

              <dl className="mt-8 grid grid-cols-2 sm:grid-cols-3 gap-6 border-y archival-rule py-5 text-sm">
                <div>
                  <dt className="text-xs text-[#8c8273]">Campaign Depth</dt>
                  <dd className="mt-1 font-mono text-[#f0eae0] tabular-nums">7 linked cases</dd>
                </div>
                <div>
                  <dt className="text-xs text-[#8c8273]">Hidden Lies</dt>
                  <dd className="mt-1 font-mono text-[#dbc28c] tabular-nums">3 per dossier</dd>
                </div>
                <div>
                  <dt className="text-xs text-[#8c8273]">Case 0427 Files</dt>
                  <dd className="mt-1 font-mono text-[#f0eae0] tabular-nums">3 witnesses · 5 exhibits</dd>
                </div>
              </dl>

              <div className="mt-8">
                <MagneticButton
                  type="button"
                  onClick={onStartInvestigation}
                  disabled={isStarting}
                  className="inline-flex items-center gap-2 rounded-sm border border-[#c6a564]/60 bg-transparent px-6 py-3 text-sm font-medium text-[#dbc28c] hover:bg-[#c6a564]/10 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                >
                  <span>{isStarting ? 'Opening Dossier…' : 'Open Case 0427'}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </MagneticButton>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Chapter V — The Archival Standard */}
      <section
        id="chapter-5"
        onPointerEnter={() => setActiveChapter(4)}
        className="border-t archival-rule"
      >
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#c6a564] inline-flex items-center gap-1.5">
                <Scale className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Chapter V · Evaluation Standard</span>
              </p>
              <h2 className="mt-1 font-serif text-3xl font-semibold text-[#f0eae0]">
                Server-Verified Scoring
              </h2>
            </div>
            <p className="font-mono text-xs text-[#8c8273] tabular-nums">
              Maximum Score: 60 points
            </p>
          </div>

          <div className="mt-8 grid gap-px bg-[#e8dbc6]/12 sm:grid-cols-2 lg:grid-cols-4 border archival-rule">
            <div className="bg-[#0e0d0c] p-6">
              <p className="font-mono text-2xl font-medium text-[#dbc28c] tabular-nums">+10</p>
              <p className="mt-2 text-sm font-medium text-[#f0eae0]">Lie Exposed</p>
              <p className="mt-1 text-xs leading-relaxed text-[#8c8273]">
                Awarded for each deliberate lie correctly flagged in your final accusation.
              </p>
            </div>
            <div className="bg-[#0e0d0c] p-6">
              <p className="font-mono text-2xl font-medium text-[#f0eae0] tabular-nums">+5</p>
              <p className="mt-2 text-sm font-medium text-[#f0eae0]">Truth Preserved</p>
              <p className="mt-1 text-xs leading-relaxed text-[#8c8273]">
                Awarded for each accurate statement you leave unaccused and confirm as true.
              </p>
            </div>
            <div className="bg-[#0e0d0c] p-6">
              <p className="font-mono text-2xl font-medium text-[#dbc28c] tabular-nums">+5</p>
              <p className="mt-2 text-sm font-medium text-[#f0eae0]">Evidence Proof Bonus</p>
              <p className="mt-1 text-xs leading-relaxed text-[#8c8273]">
                Earned when a caught lie is backed by matching exhibit citation or contradiction.
              </p>
            </div>
            <div className="bg-[#0e0d0c] p-6">
              <p className="font-mono text-2xl font-medium text-[#8c8273] tabular-nums">0</p>
              <p className="mt-2 text-sm font-medium text-[#f0eae0]">False Accusation</p>
              <p className="mt-1 text-xs leading-relaxed text-[#8c8273]">
                Every statement is scored strictly once on the backend; duplicate filing is blocked.
              </p>
            </div>
          </div>

          <footer className="mt-14 flex flex-col gap-3 border-t archival-rule pt-6 text-xs text-[#8c8273] sm:flex-row sm:items-center sm:justify-between">
            <span>The Unreliable Narrator · V3 Archive Edition</span>
            <span>
              {aiConfigured === true
                ? 'Live Gemini witness & narration service connected'
                : aiConfigured === false
                  ? 'Deterministic archival mode active (no API key configured)'
                  : 'Preparing archive connection'}
            </span>
          </footer>
        </div>
      </section>
    </div>
  );
}
