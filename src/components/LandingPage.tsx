import { ArrowRight } from 'lucide-react';
import { ASSETS } from '../lib/assets';
import type { StoredPreferences } from '../lib/preferences';
import { SafeImage } from './SafeImage';

interface LandingPageProps {
  onStartInvestigation: () => void;
  isStarting: boolean;
  aiConfigured: boolean | null;
  preferences: StoredPreferences;
}

export function LandingPage({
  onStartInvestigation,
  isStarting,
  aiConfigured,
  preferences,
}: LandingPageProps) {
  return (
    <div className="animate-fade-in">
      {/* Cinematic Hero */}
      <section id="overview" className="relative min-h-[600px] lg:min-h-[680px] flex items-end overflow-hidden border-b archival-rule">
        <div className="absolute inset-0">
          <SafeImage
            src={ASSETS.heroCourtyard}
            alt="Nighttime view of Suryagarh Haveli carved sandstone study and courtyard lit by brass lanterns"
            fallbackLabel="Suryagarh Haveli — Night Archive"
            className="h-full w-full object-cover object-center"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0e0d0c] via-[#0e0d0c]/72 to-[#0e0d0c]/30" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0e0d0c]/88 via-[#0e0d0c]/45 to-transparent" />
        </div>

        <div className="relative z-10 mx-auto w-full max-w-6xl px-4 pb-16 pt-28 sm:px-6 lg:px-8 lg:pb-20">
          <div className="max-w-2xl">
            <p className="text-xs tracking-[0.18em] text-[#dbc28c]">
              Case Archive 0427 · Suryagarh Haveli · Interactive Mystery
            </p>
            <h1 className="mt-4 font-serif text-[clamp(2.5rem,5.4vw,4.5rem)] font-semibold leading-[1.04] tracking-tight text-[#f5efe6]">
              The Unreliable Narrator
            </h1>
            <p className="mt-4 font-serif text-xl sm:text-2xl italic text-[#dbc28c]">
              “Every story has a truth. Every narrator has a secret.”
            </p>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-[#cfc6b8]">
              Six sentences summarize a suspicious death inside an old Indian haveli. Three statements
              honor the record; three are deliberate lies planted to protect the truth. Examine the
              physical evidence, press every witness, and expose what the storyteller altered.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-5">
              <button
                type="button"
                onClick={onStartInvestigation}
                disabled={isStarting}
                className="inline-flex items-center gap-2.5 rounded-sm bg-[#6e1d27] px-7 py-3.5 text-sm font-medium tracking-wide text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-60 whitespace-nowrap cursor-pointer"
              >
                <span>{isStarting ? 'Preparing Case File…' : 'Start Investigation'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <a
                href="#how-to-play"
                className="py-2 text-sm text-[#e0d6c7] underline decoration-[#c6a564]/50 underline-offset-4 hover:text-[#dbc28c] whitespace-nowrap"
              >
                How the investigation works
              </a>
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

      {/* How to Play */}
      <section id="how-to-play" className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b archival-rule pb-6">
          <div>
            <p className="text-xs tracking-[0.16em] text-[#c6a564]">Investigation Protocol</p>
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
              Open the narrator’s briefing for Case 0427. Exactly three sentences contain deliberate
              falsehoods about time, weapon, or alibi. Flag every claim you doubt while taking notes.
            </p>
          </div>
          <div>
            <p className="font-mono text-xs text-[#c6a564] tabular-nums">02</p>
            <h3 className="mt-2 font-serif text-2xl font-medium text-[#f0eae0]">
              Cross-Check Evidence &amp; Witnesses
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-[#bdb2a0]">
              Inspect five archived exhibits and interview Priya Menon, Mohan Sharma, and Inspector
              Rao directly. Ask follow-up questions to uncover what each witness really heard and logged.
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

      {/* Featured Case Split */}
      <section id="featured-case" className="border-t archival-rule bg-[#13110f]">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
          <div className="grid gap-10 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-5 overflow-hidden bg-[#1b1815]">
              <SafeImage
                src={ASSETS.evidenceClock}
                alt="Antique wall clock stopped inside Suryagarh Haveli"
                fallbackLabel="Case 0427 — The Haveli Clock"
                className="h-full min-h-[280px] w-full object-cover"
              />
            </div>

            <div className="lg:col-span-7 flex flex-col justify-center">
              <p className="font-mono text-xs tracking-[0.14em] text-[#c6a564]">
                Case 0427 · Old Quarter, Udaipur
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
                  <dt className="text-xs text-[#8c8273]">Briefing Length</dt>
                  <dd className="mt-1 font-mono text-[#f0eae0] tabular-nums">6 statements</dd>
                </div>
                <div>
                  <dt className="text-xs text-[#8c8273]">Hidden Lies</dt>
                  <dd className="mt-1 font-mono text-[#dbc28c] tabular-nums">3 deliberate</dd>
                </div>
                <div>
                  <dt className="text-xs text-[#8c8273]">Witnesses &amp; Exhibits</dt>
                  <dd className="mt-1 font-mono text-[#f0eae0] tabular-nums">3 · 5 logged</dd>
                </div>
              </dl>

              <div className="mt-8">
                <button
                  type="button"
                  onClick={onStartInvestigation}
                  disabled={isStarting}
                  className="inline-flex items-center gap-2 rounded-sm border border-[#c6a564]/60 bg-transparent px-6 py-3 text-sm font-medium text-[#dbc28c] hover:bg-[#c6a564]/10 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                >
                  <span>{isStarting ? 'Opening Dossier…' : 'Open Case 0427'}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Scoring Rules */}
      <section id="scoring-rules" className="border-t archival-rule">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs tracking-[0.16em] text-[#c6a564]">Evaluation Standard</p>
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
            <span>The Unreliable Narrator · Case Archive V1.0</span>
            <span>
              {aiConfigured === true
                ? 'Witness & narration service connected'
                : aiConfigured === false
                  ? 'Archival fallback mode active (no API key configured on server)'
                  : 'Preparing archive connection'}
            </span>
          </footer>
        </div>
      </section>
    </div>
  );
}
