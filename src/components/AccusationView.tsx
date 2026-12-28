import { useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Flag, Loader2, Lock } from 'lucide-react';
import type {
  AccusationRationale,
  EvidenceId,
  EvidenceItem,
  PublicStatement,
  ScoreBreakdown,
  StatementId,
} from '../types/game';

interface AccusationViewProps {
  statements: PublicStatement[];
  evidence: EvidenceItem[];
  selectedLieIds: StatementId[];
  onToggleLie: (id: StatementId) => void;
  rationales: Partial<Record<StatementId, AccusationRationale>>;
  onUpdateRationale: (id: StatementId, next: AccusationRationale) => void;
  generalNote: string;
  onGeneralNoteChange: (note: string) => void;
  isSubmitting: boolean;
  onSubmitAccusation: () => void;
  score: ScoreBreakdown | null;
  isRevealing: boolean;
  onRevealConfession: () => void;
  onBack: () => void;
}

export function AccusationView({
  statements,
  evidence,
  selectedLieIds,
  onToggleLie,
  rationales,
  onUpdateRationale,
  generalNote,
  onGeneralNoteChange,
  isSubmitting,
  onSubmitAccusation,
  score,
  isRevealing,
  onRevealConfession,
  onBack,
}: AccusationViewProps) {
  const [reviewStep, setReviewStep] = useState(false);

  const selectedStatements = statements.filter((s) => selectedLieIds.includes(s.id));
  const endorsedTrueStatements = statements.filter((s) => !selectedLieIds.includes(s.id));
  const missingExhibitStatements = selectedStatements.filter(
    (s) => !rationales[s.id]?.evidenceId,
  );
  const missingProofIds = missingExhibitStatements.map((s) => s.id).join(', ');

  if (score) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8 animate-fade-in">
        <div className="border archival-rule bg-[#151311] p-7 sm:p-10 text-center">
          <p className="font-mono text-xs tracking-[0.16em] text-[#c6a564]">
            ACCUSATION LOCKED &amp; SCORED
          </p>
          <h1 className="mt-3 font-serif text-4xl sm:text-5xl font-semibold text-[#f0eae0]">
            {score.totalScore} <span className="text-2xl text-[#8c8273]">/ {score.maxPossibleScore}</span>
          </h1>
          <p className="mt-2 font-serif text-xl italic text-[#dbc28c]">{score.rankTitle}</p>
          <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-[#cfc6b8]">
            {score.summaryFeedback}
          </p>

          <dl className="mx-auto mt-8 grid max-w-lg grid-cols-3 gap-4 border-y archival-rule py-5 text-sm">
            <div>
              <dt className="text-xs text-[#8c8273]">Lies Caught</dt>
              <dd className="mt-1 font-mono text-lg text-[#dbc28c] tabular-nums">
                {score.liesIdentified} / {score.totalLies}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[#8c8273]">Truths Kept</dt>
              <dd className="mt-1 font-mono text-lg text-[#f0eae0] tabular-nums">
                {score.truthsIdentified} / {score.totalTruths}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[#8c8273]">Proof Bonuses</dt>
              <dd className="mt-1 font-mono text-lg text-[#dbc28c] tabular-nums">
                +{score.pointsFromEvidence}
              </dd>
            </div>
          </dl>

          <p className="mt-3 font-mono text-xs text-[#a89d8c] tabular-nums">
            Lies +{score.pointsFromLies} · Truths +{score.pointsFromTruths} · Proof +{score.pointsFromEvidence}
          </p>

          <button
            type="button"
            disabled={isRevealing}
            onClick={onRevealConfession}
            className="mt-8 inline-flex items-center gap-2 rounded-sm bg-[#6e1d27] px-7 py-3.5 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-60 cursor-pointer"
          >
            {isRevealing ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{isRevealing ? 'Unsealing Confession…' : 'Unseal Secret Ledger & Confession'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8 animate-fade-in">
      <div className="border-b archival-rule pb-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs text-[#c6a564] hover:text-[#dbc28c] cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to Investigation Workspace</span>
        </button>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
              Formal Accusation
            </h1>
            <p className="mt-1 text-sm text-[#bdb2a0]">
              Identify the exact three lies hidden in the narrator’s summary and attach supporting evidence.
            </p>
          </div>
          <p className="font-mono text-xs text-[#dbc28c] tabular-nums">
            {selectedLieIds.length} / 3 lies selected
          </p>
        </div>
      </div>

      {!reviewStep ? (
        <div className="mt-8 space-y-6">
          <div className="divide-y archival-rule border archival-rule bg-[#151311]">
            {statements.map((stmt) => {
              const selected = selectedLieIds.includes(stmt.id);
              const atLimit = !selected && selectedLieIds.length >= 3;
              const currentRationale = rationales[stmt.id] ?? { evidenceId: '', explanation: '' };

              return (
                <div
                  key={stmt.id}
                  className={`p-5 sm:p-6 ${selected ? 'bg-[#211316]' : 'bg-transparent'}`}
                >
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-xs text-[#c6a564] tabular-nums">
                        {stmt.id} · Statement {stmt.order}
                        {selected && <span className="ml-2 text-[#e39aa4]">· Accused as Lie</span>}
                      </p>
                      <p className="mt-1.5 text-[15px] leading-relaxed text-[#f0eae0]">
                        {stmt.text}
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={atLimit}
                      onClick={() => onToggleLie(stmt.id)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-sm border px-3.5 py-2 text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        selected
                          ? 'border-[#8a2835] bg-[#6e1d27] text-[#f5efe6]'
                          : 'archival-rule bg-[#1b1815] text-[#e0d6c7] hover:border-[#c6a564]/60'
                      }`}
                    >
                      <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{selected ? 'Selected as Lie' : 'Accuse as Lie'}</span>
                    </button>
                  </div>

                  {selected && (
                    <div className="mt-5 grid gap-4 border-t archival-rule pt-4 sm:grid-cols-2">
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor={`ev-${stmt.id}`}
                            className="block text-xs text-[#c6a564]"
                          >
                            Supporting Exhibit (+5 bonus if matched)
                          </label>
                          {currentRationale.evidenceId ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#dbc28c]">
                              <Check className="h-3 w-3" aria-hidden="true" />
                              <span>
                                {evidence.find((e) => e.id === currentRationale.evidenceId)?.catalogCode ?? 'Attached'}
                              </span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#e3b874]">
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              <span>No exhibit selected</span>
                            </span>
                          )}
                        </div>
                        <select
                          id={`ev-${stmt.id}`}
                          value={currentRationale.evidenceId}
                          onChange={(e) =>
                            onUpdateRationale(stmt.id, {
                              ...currentRationale,
                              evidenceId: e.target.value as EvidenceId | '',
                            })
                          }
                          className={`mt-1.5 w-full rounded-sm border bg-[#0e0d0c] px-3 py-2.5 text-sm text-[#f0eae0] focus:border-[#c6a564] ${
                            currentRationale.evidenceId ? 'border-[#c6a564]/50' : 'archival-rule'
                          }`}
                        >
                          <option value="">Select contradicting exhibit…</option>
                          {evidence.map((ev) => (
                            <option key={ev.id} value={ev.id}>
                              {ev.catalogCode} — {ev.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor={`exp-${stmt.id}`}
                          className="block text-xs text-[#c6a564]"
                        >
                          Brief Contradiction Note (optional)
                        </label>
                        <input
                          id={`exp-${stmt.id}`}
                          type="text"
                          maxLength={400}
                          value={currentRationale.explanation}
                          onChange={(e) =>
                            onUpdateRationale(stmt.id, {
                              ...currentRationale,
                              explanation: e.target.value,
                            })
                          }
                          placeholder="State what the evidence actually proves…"
                          className="mt-1.5 w-full rounded-sm border archival-rule bg-[#0e0d0c] px-3 py-2.5 text-sm text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564]"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="border archival-rule bg-[#151311] p-5">
            <label htmlFor="general-accusation-note" className="block text-xs text-[#c6a564]">
              Closing Detective Note (optional)
            </label>
            <textarea
              id="general-accusation-note"
              rows={2}
              maxLength={600}
              value={generalNote}
              onChange={(e) => onGeneralNoteChange(e.target.value)}
              placeholder="Summarize who committed the murder and why the narrator obscured the facts…"
              className="mt-2 w-full rounded-sm border archival-rule bg-[#0e0d0c] p-3 text-sm text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564]"
            />
          </div>

          {missingExhibitStatements.length > 0 && (
            <div
              role="status"
              className="flex items-start gap-3 rounded-sm border border-[#c6a564]/45 bg-[#1e1811] px-4 py-3 text-xs leading-relaxed text-[#ebd7b0]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#c6a564]" aria-hidden="true" />
              <p>
                Missing supporting exhibit on{' '}
                <span className="font-mono font-medium text-[#f5efe6]">{missingProofIds}</span>.
                Attach the matching exhibit to secure each{' '}
                <span className="font-mono text-[#dbc28c]">+5</span> proof bonus (up to{' '}
                <span className="font-mono text-[#dbc28c]">
                  +{missingExhibitStatements.length * 5}
                </span>{' '}
                points).
              </p>
            </div>
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-[#8c8273]">
              {selectedLieIds.length < 3
                ? `Tip: There are exactly 3 lies hidden in the briefing (${3 - selectedLieIds.length} remaining to flag).`
                : missingExhibitStatements.length > 0
                  ? 'All 3 lies selected. Consider attaching supporting exhibits before reviewing.'
                  : 'All 3 lies selected with supporting exhibits attached.'}
            </p>
            <button
              type="button"
              disabled={selectedLieIds.length === 0}
              onClick={() => setReviewStep(true)}
              className="inline-flex items-center justify-center gap-2 rounded-sm bg-[#6e1d27] px-6 py-3 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-45 whitespace-nowrap cursor-pointer"
            >
              <span>Review Accusation</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-8 space-y-6">
          <div className="border archival-rule bg-[#151311] p-6 sm:p-7">
            <div className="flex items-center gap-2 text-xs text-[#c6a564]">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Final Filing Review — Scoring cannot be repeated after submission</span>
            </div>

            {missingExhibitStatements.length > 0 && (
              <div
                role="alert"
                className="mt-5 flex flex-col gap-3 rounded-sm border border-[#c6a564]/50 bg-[#211910] p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-3 text-xs leading-relaxed text-[#f0dec0]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#dbc28c]" aria-hidden="true" />
                  <p>
                    <span className="font-medium text-[#f5efe6]">Supporting evidence missing:</span>{' '}
                    <span className="font-mono text-[#dbc28c]">{missingProofIds}</span>{' '}
                    {missingExhibitStatements.length === 1 ? 'has' : 'have'} no exhibit attached.
                    Submitting without matching proof risks forfeiting{' '}
                    <span className="font-mono font-medium text-[#f5efe6]">
                      +{missingExhibitStatements.length * 5}
                    </span>{' '}
                    proof bonus points.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReviewStep(false)}
                  className="shrink-0 rounded-sm border border-[#c6a564]/60 bg-[#151311] px-3 py-1.5 text-xs font-medium text-[#dbc28c] hover:bg-[#c6a564]/10 whitespace-nowrap cursor-pointer"
                >
                  Attach Exhibits
                </button>
              </div>
            )}

            {selectedLieIds.length < 3 && (
              <p className="mt-4 text-xs text-[#e3b874]">
                Note: You have accused {selectedLieIds.length} of 3 lies. Any remaining unflagged statements will be endorsed as true.
              </p>
            )}

            <div className="mt-6 grid gap-8 md:grid-cols-2">
              <div>
                <h2 className="font-serif text-xl font-medium text-[#e39aa4]">
                  Accused as Lies ({selectedStatements.length})
                </h2>
                <ul className="mt-3 space-y-3">
                  {selectedStatements.map((s) => {
                    const rat = rationales[s.id];
                    const attachedExhibit = evidence.find((e) => e.id === rat?.evidenceId);
                    const evLabel = attachedExhibit
                      ? `${attachedExhibit.catalogCode} — ${attachedExhibit.name}`
                      : null;
                    return (
                      <li key={s.id} className="border archival-rule bg-[#211316] p-3.5 text-sm">
                        <p className="font-mono text-xs text-[#e39aa4]">{s.id}</p>
                        <p className="mt-1 text-[#f0eae0] leading-relaxed">{s.text}</p>
                        {evLabel ? (
                          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-[#dbc28c]">
                            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              Exhibit attached: <span className="font-medium">{evLabel}</span>
                            </span>
                          </p>
                        ) : (
                          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-[#e3b874]">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>No exhibit attached (+0 proof bonus without written proof)</span>
                          </p>
                        )}
                        {rat?.explanation && (
                          <p className="mt-1 text-xs text-[#cfc6b8]">
                            Note: “{rat.explanation}”
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div>
                <h2 className="font-serif text-xl font-medium text-[#dbc28c]">
                  Endorsed as True ({endorsedTrueStatements.length})
                </h2>
                <ul className="mt-3 space-y-3">
                  {endorsedTrueStatements.map((s) => (
                    <li key={s.id} className="border archival-rule bg-[#191613] p-3.5 text-sm">
                      <p className="font-mono text-xs text-[#c6a564]">{s.id}</p>
                      <p className="mt-1 text-[#cfc6b8] leading-relaxed">{s.text}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="mt-8 flex flex-col gap-3 border-t archival-rule pt-6 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setReviewStep(false)}
                className="inline-flex items-center justify-center gap-1.5 rounded-sm border archival-rule px-5 py-3 text-sm text-[#e0d6c7] hover:border-[#c6a564]/60 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>Edit Selection</span>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={onSubmitAccusation}
                className="inline-flex items-center justify-center gap-2 rounded-sm bg-[#6e1d27] px-7 py-3 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-60 cursor-pointer"
              >
                {isSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{isSubmitting ? 'Evaluating Verdict…' : 'Submit Formal Accusation'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
