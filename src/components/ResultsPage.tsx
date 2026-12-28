import { ArrowRight, Award, Check, Compass, Lightbulb, Radar, RotateCcw, Sparkles, X } from 'lucide-react';
import type { CaseId, RevealPayload, WitnessProfile } from '../types/game';
import { WitnessPortrait } from './WitnessPortrait';

interface ResultsPageProps {
  reveal: RevealPayload;
  witnesses?: WitnessProfile[];
  onPlayAgain: () => void;
  onReturnToHq?: () => void;
  onStartNextCase?: (caseId: CaseId) => void;
  isRestarting: boolean;
}

export function ResultsPage({
  reveal,
  witnesses = [],
  onPlayAgain,
  onReturnToHq,
  onStartNextCase,
  isRestarting,
}: ResultsPageProps) {
  const { score, rewards } = reveal;
  const culpritProfile =
    witnesses.find((w) => w.name === reveal.culprit.name) ?? {
      id: reveal.culprit.name.toLowerCase().replace(/\s+/g, '_'),
      name: reveal.culprit.name,
      role: reveal.culprit.role,
      locationDuringCrime: '',
      shortBio: '',
      demeanor: '',
      suggestedQuestions: [],
      portraitStyle: reveal.caseNumber === '0427' ? ('photo' as const) : ('dossier' as const),
      accentHue: '#8a2835',
    };

  const nextUnlockedId = rewards?.newlyUnlockedCaseIds?.[0] ?? null;

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8 animate-fade-in">
      {/* Header & Final Score */}
      <div className="border-b archival-rule pb-8 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="font-mono text-xs tracking-[0.16em] text-[#c6a564] tabular-nums">
            LEVEL 0{reveal.levelNumber} · {reveal.difficulty.toUpperCase()} · CASE {reveal.caseNumber} · FINAL RECORD UNSEALED
          </p>
          <h1 className="mt-2 font-serif text-4xl sm:text-5xl font-semibold text-[#f0eae0]">
            {reveal.caseTitle}
          </h1>
          <p className="mt-2 font-serif text-xl italic text-[#dbc28c]">{score.rankTitle}</p>
        </div>

        <div className="text-left md:text-right">
          <p className="text-xs text-[#8c8273]">Authoritative Score</p>
          <p className="font-mono text-4xl font-semibold text-[#f0eae0] tabular-nums">
            {score.totalScore}
            <span className="text-xl text-[#8c8273]"> / {score.maxPossibleScore}</span>
          </p>
          <p className="mt-1 font-mono text-xs text-[#c6a564] tabular-nums">
            Lies +{score.pointsFromLies} · Truths +{score.pointsFromTruths} · Proof +{score.pointsFromEvidence}
          </p>
        </div>
      </div>

      {/* V2 Campaign Rewards & Progression Summary */}
      {rewards && (
        <section
          className={`mt-8 border p-6 sm:p-7 ${
            rewards.passed
              ? 'border-[#c6a564]/55 bg-[#1b1711]'
              : 'border-[#8a2835]/50 bg-[#1e1214]'
          }`}
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#c6a564]">
                {rewards.passed
                  ? rewards.alreadyClaimed
                    ? 'Rewards Already Claimed For This Session'
                    : rewards.firstClear
                      ? 'Case Cleared · Campaign Rewards Granted'
                      : 'Replay Cleared · Completion XP Granted'
                  : 'Threshold Not Met (Need 2+ of 3 Lies)'}
              </p>
              <p className="mt-1 text-sm text-[#f0eae0]">
                {rewards.passed
                  ? `Career Rank: ${rewards.updatedProfile.careerRank.title} (${rewards.updatedProfile.xp} XP total)`
                  : 'No rewards or next-level unlock granted on an incomplete attempt. Revisit the exhibits and try again.'}
              </p>
            </div>
            {rewards.xpEarned > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-sm border border-[#c6a564]/50 bg-[#141210] px-4 py-2 font-mono text-sm font-semibold text-[#dbc28c] tabular-nums">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>+{rewards.xpEarned} XP</span>
              </div>
            )}
          </div>

          {rewards.passed && (
            <div className="mt-5 grid gap-3 sm:grid-cols-3 border-t archival-rule pt-4 text-xs">
              <div className="inline-flex items-center gap-2 text-[#f0eae0]">
                <Lightbulb className="h-4 w-4 text-[#c6a564]" aria-hidden="true" />
                <span>
                  Hint Tokens:{' '}
                  <span className="font-mono text-[#dbc28c]">
                    +{rewards.tokensEarned.hintTokens}
                  </span>{' '}
                  (now {rewards.updatedProfile.inventory.hintTokens})
                </span>
              </div>
              <div className="inline-flex items-center gap-2 text-[#f0eae0]">
                <Radar className="h-4 w-4 text-[#c6a564]" aria-hidden="true" />
                <span>
                  Scanner Charges:{' '}
                  <span className="font-mono text-[#dbc28c]">
                    +{rewards.tokensEarned.scannerCharges}
                  </span>{' '}
                  (now {rewards.updatedProfile.inventory.scannerCharges})
                </span>
              </div>
              <div className="inline-flex items-center gap-2 text-[#f0eae0]">
                <RotateCcw className="h-4 w-4 text-[#c6a564]" aria-hidden="true" />
                <span>
                  Retry Tokens:{' '}
                  <span className="font-mono text-[#dbc28c]">
                    +{rewards.tokensEarned.retryTokens}
                  </span>{' '}
                  (now {rewards.updatedProfile.inventory.retryTokens})
                </span>
              </div>
            </div>
          )}

          {rewards.newlyUnlockedAchievements.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2 border-t archival-rule pt-4">
              {rewards.newlyUnlockedAchievements.map((ach) => (
                <span
                  key={ach.id}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-[#c6a564]/50 bg-[#141210] px-3 py-1.5 text-xs text-[#dbc28c]"
                >
                  <Award className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Achievement: {ach.title}</span>
                </span>
              ))}
            </div>
          )}

          {nextUnlockedId && onStartNextCase && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[#c6a564] bg-[#241c11] px-4 py-3 animate-unlock-pulse">
              <p className="text-xs font-medium text-[#f5efe6]">
                Next campaign investigation unlocked! Ready to advance from Investigation HQ.
              </p>
              <button
                type="button"
                disabled={isRestarting}
                onClick={() => onStartNextCase(nextUnlockedId)}
                className="inline-flex items-center gap-1.5 rounded-sm bg-[#c6a564] px-4 py-1.5 text-xs font-semibold text-[#0e0d0c] hover:bg-[#dbc28c] cursor-pointer"
              >
                <span>Open Next Case</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </section>
      )}

      {/* Narrator's Confession */}
      <section className="mt-10 border archival-rule bg-[#171312] p-7 sm:p-10">
        <p className="font-mono text-xs tracking-[0.16em] text-[#c6a564]">
          THE NARRATOR’S CONFESSION
        </p>
        <blockquote className="mt-4 font-serif text-xl sm:text-2xl italic leading-relaxed text-[#f2ece1]">
          “{reveal.confession}”
        </blockquote>
        <p className="mt-5 text-sm leading-relaxed text-[#bdb2a0]">{score.summaryFeedback}</p>
      </section>

      {/* The Culprit & Resolution */}
      <section className="mt-10 grid gap-6 border archival-rule bg-[#151311] p-6 sm:grid-cols-12 items-center">
        <div className="sm:col-span-3 overflow-hidden bg-[#100f0d]">
          <WitnessPortrait
            witness={culpritProfile}
            className="aspect-square w-full object-cover object-top"
          />
        </div>
        <div className="sm:col-span-9">
          <p className="font-mono text-xs tracking-[0.14em] text-[#e39aa4]">
            RESPONSIBLE PARTY · {reveal.culprit.role.toUpperCase()}
          </p>
          <h2 className="mt-1 font-serif text-3xl font-semibold text-[#f0eae0]">
            {reveal.culprit.name}
          </h2>
          <p className="mt-2 text-sm text-[#dbc28c]">{reveal.culprit.motive}</p>
          <p className="mt-3 text-sm leading-relaxed text-[#cfc6b8]">
            {reveal.caseResolutionSummary}
          </p>
        </div>
      </section>

      {/* Three Deliberate Lies Revealed */}
      <section className="mt-12">
        <div className="border-b archival-rule pb-3">
          <h2 className="font-serif text-3xl font-semibold text-[#f0eae0]">
            The Three Deliberate Lies
          </h2>
          <p className="mt-1 text-sm text-[#bdb2a0]">
            Authoritative secret lie ledger released after your accusation filing.
          </p>
        </div>

        <div className="mt-6 space-y-5">
          {reveal.lieLedger.map((entry) => (
            <article key={entry.statementId} className="border archival-rule bg-[#151311] p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono text-[#c6a564] tabular-nums">
                  Lie #{entry.lieOrder} · {entry.statementId}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    entry.playerCaughtLie ? 'text-[#dbc28c]' : 'text-[#e39aa4]'
                  }`}
                >
                  {entry.playerCaughtLie ? (
                    <>
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        Exposed (+10) ·{' '}
                        {entry.evidenceBonusEarned ? 'Proof bonus (+5)' : 'No proof bonus (+0)'}
                      </span>
                    </>
                  ) : (
                    <>
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Missed (0)</span>
                    </>
                  )}
                </span>
              </div>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div>
                  <p className="text-[11px] text-[#e39aa4]">False Statement</p>
                  <p className="mt-1 text-sm leading-relaxed text-[#cfc6b8] line-through decoration-[#8a2835]/80">
                    {entry.falseStatement}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#dbc28c]">Verified Truth</p>
                  <p className="mt-1 text-sm leading-relaxed text-[#f0eae0]">
                    {entry.correctFact}
                  </p>
                </div>
              </div>

              <p className="mt-4 border-t archival-rule pt-3 text-xs leading-relaxed text-[#bdb2a0]">
                {entry.explanation} Supporting exhibits:{' '}
                <span className="text-[#f0eae0]">
                  {entry.supportingEvidenceLabels.join(', ')}
                </span>
                . {entry.relevantWitnessSummary}
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* Three Accurate Statements */}
      <section className="mt-12">
        <div className="border-b archival-rule pb-3">
          <h2 className="font-serif text-3xl font-semibold text-[#f0eae0]">
            The Three Truthful Statements
          </h2>
        </div>

        <div className="mt-6 divide-y archival-rule border archival-rule bg-[#151311]">
          {reveal.trueStatements.map((stmt) => (
            <div key={stmt.statementId} className="p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono text-[#c6a564] tabular-nums">{stmt.statementId}</span>
                <span className={stmt.playerMarkedTrue ? 'text-[#dbc28c]' : 'text-[#e39aa4]'}>
                  {stmt.playerMarkedTrue ? 'Correctly preserved (+5)' : 'Falsely accused (0)'}
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-[#f0eae0]">{stmt.text}</p>
              <p className="mt-1.5 text-xs text-[#8c8273]">{stmt.verificationNote}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Statement-by-Statement Judge Evaluation */}
      <section className="mt-12">
        <h2 className="font-serif text-2xl font-semibold text-[#f0eae0]">
          Judge’s Scoring Breakdown
        </h2>
        <div className="mt-4 overflow-x-auto border archival-rule bg-[#151311]">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="border-b archival-rule bg-[#1a1714] text-[#c6a564]">
              <tr>
                <th className="px-4 py-3 font-medium">ID</th>
                <th className="px-4 py-3 font-medium">Your Call</th>
                <th className="px-4 py-3 font-medium">Outcome</th>
                <th className="px-4 py-3 font-medium">Cited Exhibit</th>
                <th className="px-4 py-3 font-medium text-right">Base Points</th>
                <th className="px-4 py-3 font-medium text-right">Proof Bonus</th>
                <th className="px-4 py-3 font-medium text-right">Total</th>
                <th className="px-4 py-3 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y archival-rule text-[#cfc6b8]">
              {score.statementEvaluations.map((ev) => (
                <tr key={ev.statementId}>
                  <td className="px-4 py-3 font-mono text-[#f0eae0] tabular-nums whitespace-nowrap">
                    {ev.statementId}
                  </td>
                  <td className="px-4 py-3 capitalize whitespace-nowrap">{ev.playerVerdict}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {ev.verdictCorrect ? (
                      <span className="text-[#dbc28c]">Correct</span>
                    ) : (
                      <span className="text-[#e39aa4]">Incorrect</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[#bdb2a0]">
                    {ev.submittedEvidenceLabel ? (
                      <span className={ev.evidenceBonusAwarded ? 'text-[#dbc28c]' : 'text-[#e3b874]'}>
                        {ev.submittedEvidenceLabel}
                      </span>
                    ) : ev.playerVerdict === 'lie' ? (
                      <span className="text-[#8c8273]">None cited</span>
                    ) : (
                      <span className="text-[#6f6659]">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-right text-[#f0eae0] tabular-nums whitespace-nowrap">
                    +{ev.pointsAwarded}
                  </td>
                  <td
                    className={`px-4 py-3 font-mono text-right tabular-nums whitespace-nowrap ${
                      ev.evidenceBonusPoints > 0 ? 'text-[#dbc28c]' : 'text-[#8c8273]'
                    }`}
                  >
                    +{ev.evidenceBonusPoints}
                  </td>
                  <td className="px-4 py-3 font-mono text-right text-[#f0eae0] tabular-nums whitespace-nowrap">
                    +{ev.pointsAwarded + ev.evidenceBonusPoints}
                  </td>
                  <td className="px-4 py-3 leading-relaxed">{ev.judgeFeedback}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t archival-rule bg-[#1a1714] font-mono text-xs text-[#f0eae0]">
              <tr>
                <td colSpan={4} className="px-4 py-3 text-[#c6a564]">
                  FINAL TOTAL ({score.rankTitle})
                </td>
                <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                  +{score.pointsFromLies + score.pointsFromTruths}
                </td>
                <td className="px-4 py-3 text-right text-[#dbc28c] tabular-nums whitespace-nowrap">
                  +{score.pointsFromEvidence}
                </td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums whitespace-nowrap">
                  {score.totalScore} / {score.maxPossibleScore}
                </td>
                <td className="px-4 py-3 font-sans text-[#bdb2a0]">
                  Lies +{score.pointsFromLies} · Truths +{score.pointsFromTruths} · Proof +{score.pointsFromEvidence}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Actions */}
      <div className="mt-12 flex flex-col items-center justify-between gap-4 border-t archival-rule pt-8 sm:flex-row">
        {onReturnToHq ? (
          <button
            type="button"
            onClick={onReturnToHq}
            className="inline-flex items-center gap-2 rounded-sm border archival-rule bg-[#151311] px-6 py-3 text-sm text-[#e0d6c7] hover:border-[#c6a564]/60 cursor-pointer"
          >
            <Compass className="h-4 w-4 text-[#c6a564]" aria-hidden="true" />
            <span>Investigation HQ</span>
          </button>
        ) : (
          <p className="text-sm text-[#bdb2a0]">Ready for another investigation?</p>
        )}

        <button
          type="button"
          disabled={isRestarting}
          onClick={onPlayAgain}
          className="inline-flex items-center gap-2 rounded-sm bg-[#6e1d27] px-7 py-3 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-60 whitespace-nowrap cursor-pointer"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          <span>{isRestarting ? 'Resetting Case…' : 'Replay This Case'}</span>
        </button>
      </div>
    </div>
  );
}
