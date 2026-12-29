import { Archive, ArrowRight, Check, Clock, Eye, Flag, LayoutGrid, Lightbulb, Loader2, Search, Users } from 'lucide-react';
import { ASSETS } from '../lib/assets';
import { audioEngine } from '../lib/audio';
import type {
  EvidenceId,
  EvidenceItem,
  InterrogationMessage,
  PublicCaseInfo,
  PublicStatement,
  RevealedHint,
  ScoreBreakdown,
  Screen,
  StatementId,
  WitnessId,
} from '../types/game';
import { SafeImage } from './SafeImage';
import { WitnessPortrait } from './WitnessPortrait';

interface WorkspacePageProps {
  caseInfo: PublicCaseInfo;
  statements: PublicStatement[];
  flaggedLieIds: StatementId[];
  onToggleFlag: (id: StatementId) => void;
  evidence: EvidenceItem[];
  inspectedEvidenceIds: EvidenceId[];
  discoveredHotspotIds: string[];
  interrogationHistory: Record<WitnessId, InterrogationMessage[]>;
  notes: string;
  onNotesChange: (next: string) => void;
  onOpenWitness: (id: WitnessId) => void;
  onOpenEvidence: (id?: EvidenceId) => void;
  onNavigate: (screen: Screen) => void;
  score: ScoreBreakdown | null;
  hintTokens: number;
  revealedHints: RevealedHint[];
  isRequestingHint: boolean;
  onRequestHint: (statementId?: StatementId) => void;
  onOpenCoopRooms?: () => void;
}

export function WorkspacePage({
  caseInfo,
  statements,
  flaggedLieIds,
  onToggleFlag,
  evidence,
  inspectedEvidenceIds,
  discoveredHotspotIds,
  interrogationHistory,
  notes,
  onNotesChange,
  onOpenWitness,
  onOpenEvidence,
  onNavigate,
  score,
  hintTokens,
  revealedHints,
  isRequestingHint,
  onRequestHint,
  onOpenCoopRooms,
}: WorkspacePageProps) {
  const witnessesInterviewed = caseInfo.witnesses.filter((w) =>
    (interrogationHistory[w.id] ?? []).some((m) => m.sender === 'detective'),
  ).length;

  const isLocked = Boolean(score);
  const allHintsUsed = revealedHints.length >= 3;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 animate-fade-in">
      {/* Header & Progress */}
      <div className="flex flex-col gap-4 border-b archival-rule pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="font-mono text-xs tracking-[0.14em] text-[#c6a564] tabular-nums">
            LEVEL 0{caseInfo.levelNumber} · {caseInfo.difficulty.toUpperCase()} · CASE {caseInfo.caseNumber}
          </p>
          <h1 className="mt-1 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
            {caseInfo.caseTitle}
          </h1>
          <p className="mt-1 text-sm text-[#bdb2a0]">{caseInfo.location}</p>
        </div>

        <dl className="grid grid-cols-2 gap-6 sm:grid-cols-4 text-sm">
          <div>
            <dt className="text-xs text-[#8c8273]">Flagged Lies</dt>
            <dd className="mt-0.5 font-mono text-[#dbc28c] tabular-nums">
              {flaggedLieIds.length} / 3
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#8c8273]">Exhibits Inspected</dt>
            <dd className="mt-0.5 font-mono text-[#f0eae0] tabular-nums">
              {inspectedEvidenceIds.length} / {evidence.length || 5}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#8c8273]">Witnesses Asked</dt>
            <dd className="mt-0.5 font-mono text-[#f0eae0] tabular-nums">
              {witnessesInterviewed} / {caseInfo.witnesses.length}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#8c8273]">Score Status</dt>
            <dd className="mt-0.5 font-mono text-[#f0eae0] tabular-nums">
              {score ? `${score.totalScore} / ${score.maxPossibleScore}` : 'Pending'}
            </dd>
          </div>
        </dl>
      </div>

      {/* Interactive Crime Scene Entry Banner */}
      {caseInfo.crimeScene && (
        <button
          type="button"
          onClick={() => {
            audioEngine.playSfx('door');
            onNavigate('scene');
          }}
          className="group relative mt-6 flex w-full overflow-hidden border archival-rule bg-[#12100e] text-left hover:border-[#c6a564]/65 cursor-pointer"
        >
          <div className="absolute inset-0">
            <SafeImage
              src={ASSETS.crimeScenes[caseInfo.crimeScene.imageKey] ?? ASSETS.caseCovers[caseInfo.coverAssetKey] ?? ASSETS.heroCourtyard}
              alt={caseInfo.crimeScene.roomTitle}
              className="h-full w-full object-cover object-center opacity-45 transition-transform duration-700 group-hover:scale-[1.03]"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0e0d0c]/95 via-[#0e0d0c]/75 to-transparent" />
          </div>
          <div className="relative z-10 flex w-full flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c6a564]">
                Interactive 2.5D Crime Scene ·{' '}
                {
                  caseInfo.crimeScene.hotspots.filter(
                    (h) =>
                      discoveredHotspotIds.includes(h.id) ||
                      inspectedEvidenceIds.includes(h.linkedEvidenceId),
                  ).length
                }{' '}
                / {caseInfo.crimeScene.hotspots.length} Examined
              </p>
              <p className="mt-1 font-serif text-2xl sm:text-3xl font-semibold text-[#f5efe6]">
                {caseInfo.crimeScene.roomTitle}
              </p>
              <p className="mt-1 text-xs text-[#cfc6b8]">
                Click real objects inside the room, zoom in for close-up traces, and log exhibits directly to your dossier.
              </p>
            </div>
            <span className="inline-flex shrink-0 items-center gap-2 bg-[#6e1d27] px-5 py-2.5 text-xs font-medium uppercase tracking-wider text-[#f5efe6] group-hover:bg-[#8a2835] self-start sm:self-center">
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Enter Scene</span>
            </span>
          </div>
        </button>
      )}

      {/* Investigation Tool Strip */}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => {
            audioEngine.playSfx('click');
            onNavigate('board');
          }}
          className="inline-flex items-center gap-2 rounded-sm border archival-rule bg-[#151311] px-3.5 py-2 text-xs text-[#e0d6c7] hover:border-[#c6a564]/60 hover:text-[#dbc28c] cursor-pointer"
        >
          <LayoutGrid className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
          <span>Evidence Board</span>
        </button>

        <button
          type="button"
          onClick={() => {
            audioEngine.playSfx('click');
            onNavigate('archive');
          }}
          className="inline-flex items-center gap-2 rounded-sm border archival-rule bg-[#151311] px-3.5 py-2 text-xs text-[#e0d6c7] hover:border-[#c6a564]/60 hover:text-[#dbc28c] cursor-pointer"
        >
          <Archive className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
          <span>Archive Forge</span>
        </button>

        <button
          type="button"
          onClick={() => {
            audioEngine.playSfx('click');
            onNavigate('timeline');
          }}
          className="inline-flex items-center gap-2 rounded-sm border archival-rule bg-[#151311] px-3.5 py-2 text-xs text-[#e0d6c7] hover:border-[#c6a564]/60 hover:text-[#dbc28c] cursor-pointer"
        >
          <Clock className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
          <span>Case Timeline ({caseInfo.timelineEvents.length})</span>
        </button>

        {onOpenCoopRooms && (
          <button
            type="button"
            onClick={() => {
              audioEngine.playSfx('click');
              onOpenCoopRooms();
            }}
            className="inline-flex items-center gap-2 rounded-sm border archival-rule bg-[#151311] px-3.5 py-2 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
          >
            <Users className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
            <span>Co-op Room</span>
          </button>
        )}

        {!isLocked && (
          <button
            type="button"
            disabled={isRequestingHint || hintTokens <= 0 || allHintsUsed}
            onClick={() => {
              audioEngine.playSfx('hint');
              onRequestHint(flaggedLieIds[0]);
            }}
            className="inline-flex items-center gap-2 rounded-sm border border-[#c6a564]/50 bg-[#1e1911] px-3.5 py-2 text-xs font-medium text-[#dbc28c] hover:bg-[#c6a564]/15 disabled:opacity-45 cursor-pointer"
          >
            {isRequestingHint ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {isRequestingHint
                ? 'Consulting dossier…'
                : allHintsUsed
                  ? 'All Hints Revealed'
                  : `Use Hint Token (${hintTokens} left)`}
            </span>
          </button>
        )}
      </div>

      {/* Revealed Directional Hints */}
      {revealedHints.length > 0 && (
        <section className="mt-5 border border-[#c6a564]/40 bg-[#1a1611] p-4 sm:p-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#c6a564]">
            Revealed Directional Hints ({revealedHints.length} / 3)
          </p>
          <ul className="mt-2.5 space-y-2 text-xs leading-relaxed text-[#ebd7b0]">
            {revealedHints.map((h, i) => (
              <li key={`${h.statementId ?? 'h'}-${i}`} className="flex gap-2.5">
                <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#c6a564]" aria-hidden="true" />
                <span>
                  {h.statementId && (
                    <span className="mr-1.5 font-mono text-[#f5efe6]">[{h.statementId}]</span>
                  )}
                  {h.stage && (
                    <span className="mr-1.5 rounded-sm border border-[#c6a564]/35 bg-[#241c12] px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-[#c6a564]">
                      {h.stage}
                    </span>
                  )}
                  {h.hint}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Main 2-column investigation layout */}
      <div className="mt-8 grid gap-8 lg:grid-cols-12 items-start">
        {/* Left: Six Narrator Statements */}
        <section className="lg:col-span-8 space-y-6" aria-labelledby="statements-heading">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="statements-heading" className="font-serif text-2xl sm:text-3xl font-medium text-[#f0eae0]">
                The Six Narrator Statements
              </h2>
              <p className="mt-1 text-sm text-[#bdb2a0]">
                Exactly three sentences contain deliberate lies. Flag suspected lies to carry them into your accusation.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(score ? 'results' : 'accusation')}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#dbc28c] hover:text-[#f0eae0] whitespace-nowrap cursor-pointer"
            >
              <span>{score ? 'Open Verdict & Confession' : 'Proceed to Accusation'}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="divide-y archival-rule border archival-rule bg-[#151311]">
            {statements.map((stmt) => {
              const isFlagged = flaggedLieIds.includes(stmt.id);
              const atLimit = !isFlagged && flaggedLieIds.length >= 3;

              return (
                <article
                  key={stmt.id}
                  className={`p-5 sm:p-6 transition-colors ${
                    isFlagged ? 'bg-[#211316]' : 'bg-transparent hover:bg-[#191613]'
                  }`}
                >
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-3 text-xs text-[#8c8273]">
                        <span className="font-mono text-[#c6a564] tabular-nums">{stmt.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>Statement {stmt.order} of 6</span>
                        {isFlagged && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-[#e39aa4]">Flagged as suspected lie</span>
                          </>
                        )}
                      </div>
                      <p className="mt-2.5 text-[15px] leading-relaxed text-[#f0eae0]">
                        {stmt.text}
                      </p>
                    </div>

                    <div className="shrink-0 sm:pt-1">
                      <button
                        type="button"
                        disabled={isLocked || atLimit}
                        onClick={() => {
                          audioEngine.playSfx('click');
                          onToggleFlag(stmt.id);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-sm border px-3.5 py-2 text-xs font-medium whitespace-nowrap cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
                          isFlagged
                            ? 'border-[#8a2835] bg-[#6e1d27] text-[#f5efe6] hover:bg-[#8a2835]'
                            : 'archival-rule bg-[#1b1815] text-[#e0d6c7] hover:border-[#c6a564]/60 hover:text-[#dbc28c]'
                        }`}
                      >
                        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{isFlagged ? 'Suspected Lie' : 'Flag as Lie'}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Evidence Room Summary */}
          <div className="pt-4">
            <div className="flex items-end justify-between border-b archival-rule pb-3">
              <div>
                <h2 className="font-serif text-2xl font-medium text-[#f0eae0]">Evidence Room</h2>
                <p className="text-xs text-[#8c8273]">
                  {evidence.length} logged exhibits for Case {caseInfo.caseNumber}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenEvidence()}
                className="text-sm text-[#dbc28c] hover:text-[#f0eae0] whitespace-nowrap cursor-pointer"
              >
                Open Full Room
              </button>
            </div>

            <div className="mt-4 divide-y archival-rule border archival-rule bg-[#151311]">
              {evidence.map((item) => {
                const inspected = inspectedEvidenceIds.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      audioEngine.playSfx('evidence');
                      onOpenEvidence(item.id);
                    }}
                    className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left hover:bg-[#1b1815] cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] text-[#c6a564] tabular-nums">
                        {item.catalogCode} · {item.category}
                      </p>
                      <p className="mt-0.5 text-sm font-medium text-[#f0eae0] truncate">
                        {item.name}
                      </p>
                      <p className="mt-0.5 text-xs text-[#8c8273] line-clamp-1">{item.summary}</p>
                    </div>
                    <div className="shrink-0 flex items-center gap-2 text-xs">
                      {inspected ? (
                        <span className="inline-flex items-center gap-1 text-[#dbc28c]">
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Reviewed</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[#bdb2a0]">
                          <Search className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Inspect</span>
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Right: Witnesses, Notes & Accusation Card */}
        <aside className="lg:col-span-4 space-y-6">
          {/* Accusation Readiness */}
          <div className="border archival-rule bg-[#181312] p-5">
            <p className="font-mono text-[11px] tracking-[0.14em] text-[#c6a564]">
              {score ? 'VERDICT RECORDED' : 'ACCUSATION PANEL'}
            </p>
            <h2 className="mt-1.5 font-serif text-2xl font-medium text-[#f0eae0]">
              {score
                ? `Score: ${score.totalScore} / ${score.maxPossibleScore}`
                : `${flaggedLieIds.length} of 3 Lies Flagged`}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#bdb2a0]">
              {score
                ? `Ranked ${score.rankTitle}. Open the results screen to review all three revealed lies, rewards, and confession.`
                : flaggedLieIds.length > 0
                  ? `Currently suspecting: ${flaggedLieIds.slice().sort().join(', ')}. Attach supporting exhibits before submitting.`
                  : 'Flag up to three statements you believe are false, link proof on the board or accusation panel, and submit.'}
            </p>
            <button
              type="button"
              onClick={() => onNavigate(score ? 'results' : 'accusation')}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-sm bg-[#6e1d27] px-4 py-2.5 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] cursor-pointer"
            >
              <span>{score ? 'View Confession & Breakdown' : 'Open Accusation Panel'}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Witnesses */}
          <div className="border archival-rule bg-[#151311] p-5">
            <div className="flex items-center justify-between border-b archival-rule pb-3">
              <h2 className="font-serif text-xl font-medium text-[#f0eae0]">Witnesses</h2>
              <span className="text-xs text-[#8c8273]">Select to interrogate</span>
            </div>

            <div className="mt-3 divide-y archival-rule">
              {caseInfo.witnesses.map((witness) => {
                const askedCount = (interrogationHistory[witness.id] ?? []).filter(
                  (m) => m.sender === 'detective',
                ).length;

                return (
                  <button
                    key={witness.id}
                    type="button"
                    onClick={() => onOpenWitness(witness.id)}
                    className="flex w-full items-center gap-3.5 py-3 text-left hover:opacity-90 cursor-pointer"
                  >
                    <WitnessPortrait
                      witness={witness}
                      size="thumb"
                      className="h-12 w-12 shrink-0 rounded-sm object-cover object-top"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-[#f0eae0] truncate">{witness.name}</p>
                      <p className="text-xs text-[#8c8273] truncate">{witness.role}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-[#c6a564] tabular-nums">
                        {askedCount === 0
                          ? 'Not yet questioned'
                          : `${askedCount} ${askedCount === 1 ? 'question' : 'questions'} asked`}
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[#8c8273]" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Detective Scratchpad Notes */}
          <div className="border archival-rule bg-[#151311] p-5">
            <div className="flex items-center justify-between">
              <label htmlFor="detective-notes" className="font-serif text-xl font-medium text-[#f0eae0]">
                Investigation Notes
              </label>
              <span className="text-[11px] text-[#8c8273]">Saved locally</span>
            </div>
            <textarea
              id="detective-notes"
              value={notes}
              onChange={(e) => onNotesChange(e.target.value)}
              rows={6}
              placeholder="Record contradictions, exact timestamps, witness slips, and exhibit references…"
              className="mt-3 w-full resize-y rounded-sm border archival-rule bg-[#0f0e0c] p-3 text-sm leading-relaxed text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564]"
            />
          </div>

          {/* Brief Case Reminder */}
          <div className="border archival-rule bg-[#151311] p-5 text-xs leading-relaxed text-[#bdb2a0]">
            <p className="font-mono text-[11px] tracking-[0.14em] text-[#c6a564]">CASE FILE</p>
            <p className="mt-2">
              Subject: <span className="text-[#f0eae0]">{caseInfo.victim.name}</span> ·{' '}
              {caseInfo.victim.occupation}.
            </p>
            <p className="mt-1">
              Key time: <span className="font-mono text-[#dbc28c] tabular-nums">{caseInfo.victim.timeOfDeathLabel}</span>.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
