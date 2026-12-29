import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  FileSearch,
  Layers,
  LayoutGrid,
  Link2,
  MessageSquare,
  Search,
  Sparkles,
} from 'lucide-react';
import { audioEngine } from '../lib/audio';
import type {
  AccusationRationale,
  EvidenceId,
  EvidenceIntelligenceSnapshot,
  EvidenceItem,
  InterrogationMessage,
  InvestigationStateSnapshot,
  PublicCaseInfo,
  PublicStatement,
  RevealedHint,
  StatementId,
  WitnessId,
} from '../types/game';

interface ArchiveForgeViewProps {
  caseInfo: PublicCaseInfo;
  statements: PublicStatement[];
  evidence: EvidenceItem[];
  inspectedEvidenceIds: EvidenceId[];
  interrogationHistory: Record<WitnessId, InterrogationMessage[]>;
  revealedHints: RevealedHint[];
  flaggedLieIds: StatementId[];
  rationales: Partial<Record<StatementId, AccusationRationale>>;
  investigationState: InvestigationStateSnapshot | null;
  intelligence: EvidenceIntelligenceSnapshot | null;
  isLoadingIntelligence: boolean;
  onRefreshIntelligence: () => void;
  onCombineClues: (clueA: string, clueB: string) => Promise<void>;
  onOpenEvidence: (id: EvidenceId) => void;
  onOpenWitness: (id: WitnessId) => void;
  onOpenBoard: () => void;
  onBack: () => void;
}

type ArchiveTab = 'overview' | 'exhibits' | 'clues' | 'transcripts' | 'matrix';

const READINESS_BADGE: Record<string, string> = {
  strong: 'border-[#5d7d6e] bg-[#14201b] text-[#a7d2be]',
  partial: 'border-[#c6a564]/60 bg-[#211a10] text-[#ebd29a]',
  unexplored: 'border-[#e8dbc6]/20 bg-[#171412] text-[#8c8273]',
};

export function ArchiveForgeView({
  caseInfo,
  statements,
  evidence,
  inspectedEvidenceIds,
  interrogationHistory,
  revealedHints,
  flaggedLieIds,
  rationales,
  investigationState,
  intelligence,
  isLoadingIntelligence,
  onRefreshIntelligence,
  onCombineClues,
  onOpenEvidence,
  onOpenWitness,
  onOpenBoard,
  onBack,
}: ArchiveForgeViewProps) {
  const [tab, setTab] = useState<ArchiveTab>('overview');
  const [query, setQuery] = useState('');
  const [combiningId, setCombiningId] = useState<string | null>(null);

  const normalizedQuery = query.trim().toLowerCase();

  // Strictly show ONLY discovered/inspected clues (never unrevealed details)
  const revealedClues = useMemo(
    () =>
      (investigationState?.clues ?? []).filter(
        (c) => Boolean(c.revealDetail) && c.state !== 'undiscovered' && c.state !== 'located',
      ),
    [investigationState],
  );

  const filteredExhibits = useMemo(
    () =>
      evidence.filter((ev) => {
        if (!normalizedQuery) return true;
        return `${ev.catalogCode} ${ev.name} ${ev.summary} ${ev.locationFound}`
          .toLowerCase()
          .includes(normalizedQuery);
      }),
    [evidence, normalizedQuery],
  );

  const filteredClues = useMemo(
    () =>
      revealedClues.filter((c) => {
        if (!normalizedQuery) return true;
        return `${c.title} ${c.summary} ${c.revealDetail ?? ''}`
          .toLowerCase()
          .includes(normalizedQuery);
      }),
    [revealedClues, normalizedQuery],
  );

  const totalExchanges = useMemo(
    () =>
      Object.values(interrogationHistory).reduce(
        (acc, msgs) => acc + msgs.filter((m) => m.sender === 'detective').length,
        0,
      ),
    [interrogationHistory],
  );

  const handleCombine = async (id: string, clueA: string, clueB: string) => {
    setCombiningId(id);
    audioEngine.playSfx('evidence');
    try {
      await onCombineClues(clueA, clueB);
      onRefreshIntelligence();
    } finally {
      setCombiningId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 animate-fade-in">
      <div className="flex flex-col gap-4 border-b archival-rule pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs text-[#c6a564] hover:text-[#dbc28c] cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Investigation Workspace</span>
          </button>
          <div className="mt-2 flex items-center gap-2.5">
            <Archive className="h-6 w-6 text-[#c6a564]" aria-hidden="true" />
            <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
              Archive Forge
            </h1>
          </div>
          <p className="mt-1 text-sm text-[#bdb2a0]">
            Structured dossier built strictly from your live discoveries in Case {caseInfo.caseNumber} — {caseInfo.caseTitle}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onRefreshIntelligence}
            disabled={isLoadingIntelligence}
            className="inline-flex items-center gap-1.5 border archival-rule bg-[#151311] px-3.5 py-2 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isLoadingIntelligence ? 'Analysing…' : 'Refresh Analysis'}</span>
          </button>
          <button
            type="button"
            onClick={onOpenBoard}
            className="inline-flex items-center gap-1.5 bg-[#6e1d27] px-4 py-2 text-xs font-medium uppercase tracking-wider text-[#f5efe6] hover:bg-[#8a2835] cursor-pointer"
          >
            <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Evidence Board</span>
          </button>
        </div>
      </div>

      {/* Coverage Strip */}
      <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-5 border archival-rule bg-[#13110f] p-5 text-xs">
        <div>
          <dt className="text-[#8c8273]">Archive Coverage</dt>
          <dd className="mt-1 font-mono text-2xl text-[#dbc28c] tabular-nums">
            {intelligence ? `${intelligence.coveragePercent}%` : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-[#8c8273]">Exhibits Logged</dt>
          <dd className="mt-1 font-mono text-2xl text-[#f0eae0] tabular-nums">
            {inspectedEvidenceIds.length}/{evidence.length}
          </dd>
        </div>
        <div>
          <dt className="text-[#8c8273]">Clues Uncovered</dt>
          <dd className="mt-1 font-mono text-2xl text-[#f0eae0] tabular-nums">
            {revealedClues.length}/{caseInfo.clueCount ?? revealedClues.length}
          </dd>
        </div>
        <div>
          <dt className="text-[#8c8273]">Deductions Linked</dt>
          <dd className="mt-1 font-mono text-2xl text-[#f0eae0] tabular-nums">
            {investigationState?.completedCombinations.length ?? 0}
          </dd>
        </div>
        <div>
          <dt className="text-[#8c8273]">Witness Turns</dt>
          <dd className="mt-1 font-mono text-2xl text-[#f0eae0] tabular-nums">
            {totalExchanges}
          </dd>
        </div>
      </dl>

      {/* Tabs & Search */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b archival-rule pb-3">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Archive Forge sections">
          {(
            [
              ['overview', 'Overview', Layers],
              ['exhibits', 'Exhibits', FileSearch],
              ['clues', 'Clues & Deductions', BookOpen],
              ['transcripts', 'Transcripts', MessageSquare],
              ['matrix', 'Contradiction Matrix', Link2],
            ] as const
          ).map(([key, label, Icon]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  audioEngine.playSfx('click');
                  setTab(key);
                }}
                className={`inline-flex items-center gap-1.5 border px-3 py-2 text-xs font-medium whitespace-nowrap cursor-pointer ${
                  active
                    ? 'border-[#c6a564] bg-[#241c12] text-[#dbc28c]'
                    : 'archival-rule bg-[#141210] text-[#bdb2a0] hover:text-[#f0eae0]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <label className="relative flex items-center">
          <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[#8c8273]" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter discovered records…"
            aria-label="Filter discovered archive records"
            className="w-full sm:w-56 border archival-rule bg-[#0e0d0c] pl-8 pr-3 py-2 text-xs text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564]"
          />
        </label>
      </div>

      {/* Tab Content */}
      <div className="mt-6">
        {tab === 'overview' && (
          <div className="grid gap-6 lg:grid-cols-12">
            <section className="lg:col-span-7 space-y-5">
              {intelligence && (
                <div className="border border-[#c6a564]/45 bg-[#1b1711] p-5">
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#c6a564]">
                    Recommended Investigative Lead
                  </p>
                  <p className="mt-2 font-serif text-xl text-[#f5efe6]">
                    {intelligence.recommendedNextAction}
                  </p>
                </div>
              )}

              {intelligence && intelligence.readyCombinations.length > 0 && (
                <div className="border border-[#5d7d6e]/60 bg-[#14201b] p-5 space-y-3">
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#a7d2be]">
                    Ready Clue Combinations ({intelligence.readyCombinations.length})
                  </p>
                  {intelligence.readyCombinations.map((combo) => (
                    <div
                      key={combo.id}
                      className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border border-[#5d7d6e]/40 bg-[#0f1714] p-3.5 text-xs"
                    >
                      <div>
                        <p className="text-[#f0eae0] font-medium">
                          {combo.clueTitles[0]} + {combo.clueTitles[1]}
                        </p>
                        <p className="mt-0.5 text-[#a7d2be] font-mono text-[10px]">
                          Links toward {combo.linkedStatementIds.join(', ')}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={combiningId === combo.id}
                        onClick={() => handleCombine(combo.id, combo.clueIds[0], combo.clueIds[1])}
                        className="inline-flex shrink-0 items-center gap-1.5 bg-[#5d7d6e] px-3.5 py-2 font-medium text-[#0e0d0c] hover:bg-[#769a88] disabled:opacity-50 cursor-pointer"
                      >
                        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{combiningId === combo.id ? 'Linking…' : 'Combine Clues'}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="border archival-rule bg-[#151311] p-5">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#c6a564]">
                  Active Convergence &amp; Gap Signals
                </p>
                {intelligence && intelligence.contradictionSignals.length > 0 ? (
                  <ul className="mt-3 space-y-2.5 text-xs">
                    {intelligence.contradictionSignals.map((sig) => (
                      <li
                        key={sig.id}
                        className="flex gap-3 border archival-rule bg-[#110f0d] p-3.5"
                      >
                        <AlertTriangle
                          className={`mt-0.5 h-4 w-4 shrink-0 ${
                            sig.severity === 'lead'
                              ? 'text-[#dbc28c]'
                              : sig.severity === 'caution'
                                ? 'text-[#efa2ad]'
                                : 'text-[#8c8273]'
                          }`}
                          aria-hidden="true"
                        />
                        <div>
                          <p className="font-medium text-[#f0eae0]">{sig.title}</p>
                          <p className="mt-0.5 leading-relaxed text-[#bdb2a0]">{sig.detail}</p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {sig.evidenceIds[0] && (
                              <button
                                type="button"
                                onClick={() => onOpenEvidence(sig.evidenceIds[0])}
                                className="text-[11px] text-[#c6a564] underline cursor-pointer"
                              >
                                Open exhibit
                              </button>
                            )}
                            {sig.witnessIds[0] && (
                              <button
                                type="button"
                                onClick={() => onOpenWitness(sig.witnessIds[0])}
                                className="text-[11px] text-[#c6a564] underline cursor-pointer"
                              >
                                Interview witness
                              </button>
                            )}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-[#8c8273]">
                    Continue inspecting exhibits, discovering clues, and interviewing witnesses to populate live cross-reference signals.
                  </p>
                )}
              </div>
            </section>

            <aside className="lg:col-span-5 space-y-5">
              <div className="border archival-rule bg-[#151311] p-5">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#c6a564]">
                  Flagged Suspicions ({flaggedLieIds.length}/3)
                </p>
                {flaggedLieIds.length > 0 ? (
                  <ul className="mt-3 space-y-2.5 text-xs">
                    {statements
                      .filter((s) => flaggedLieIds.includes(s.id))
                      .map((stmt) => {
                        const cited = evidence.find((e) => e.id === rationales[stmt.id]?.evidenceId);
                        return (
                          <li key={stmt.id} className="border border-[#8a2835]/55 bg-[#211316] p-3">
                            <p className="font-mono text-[#e39aa4]">{stmt.id}</p>
                            <p className="mt-1 text-[#f0eae0]">{stmt.text}</p>
                            <p className="mt-1 text-[11px] text-[#c6a564]">
                              {cited ? `Cited: ${cited.catalogCode} — ${cited.name}` : 'No exhibit linked yet'}
                            </p>
                          </li>
                        );
                      })}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-[#8c8273]">
                    No statements flagged yet. Use the Workspace or Evidence Board to mark suspected lies.
                  </p>
                )}
              </div>

              {revealedHints.length > 0 && (
                <div className="border archival-rule bg-[#151311] p-5">
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#c6a564]">
                    Narrator Nudges Logged ({revealedHints.length})
                  </p>
                  <ul className="mt-2.5 space-y-2 text-xs text-[#ebd7b0]">
                    {revealedHints.map((h, idx) => (
                      <li key={`${h.statementId ?? 'h'}-${idx}`} className="border-t archival-rule pt-2 first:border-t-0 first:pt-0">
                        <span className="font-mono text-[#f0eae0] mr-1.5">[{h.statementId ?? 'note'}]</span>
                        {h.hint}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </aside>
          </div>
        )}

        {tab === 'exhibits' && (
          <div className="grid gap-4 md:grid-cols-2">
            {filteredExhibits.map((ev) => {
              const inspected = inspectedEvidenceIds.includes(ev.id);
              return (
                <article key={ev.id} className="border archival-rule bg-[#151311] p-5 flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-center justify-between text-[11px] font-mono">
                      <span className="text-[#c6a564]">{ev.catalogCode} · {ev.category}</span>
                      {inspected ? (
                        <span className="inline-flex items-center gap-1 text-[#a7d2be]">
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Logged</span>
                        </span>
                      ) : (
                        <span className="text-[#8c8273]">Unexamined</span>
                      )}
                    </div>
                    <h2 className="mt-1.5 font-serif text-2xl font-medium text-[#f0eae0]">{ev.name}</h2>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#bdb2a0]">{ev.summary}</p>
                    {inspected && (
                      <p className="mt-3 border-t archival-rule pt-3 font-serif text-sm italic text-[#dbc28c]">
                        {ev.keyInsight}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenEvidence(ev.id)}
                    className="inline-flex items-center gap-1.5 self-start text-xs text-[#dbc28c] hover:text-[#f5efe6] cursor-pointer"
                  >
                    <span>{inspected ? 'Review Exhibit Plate' : 'Inspect Exhibit Now'}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </article>
              );
            })}
          </div>
        )}

        {tab === 'clues' && (
          <div className="space-y-6">
            <section>
              <h2 className="font-serif text-2xl text-[#f0eae0]">Uncovered Clues ({filteredClues.length})</h2>
              {filteredClues.length === 0 ? (
                <p className="mt-2 text-sm text-[#8c8273]">
                  Explore the Crime Scene and apply forensic tools to uncover hidden clues. Undiscovered details remain sealed.
                </p>
              ) : (
                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  {filteredClues.map((clue) => (
                    <article key={clue.id} className="border archival-rule bg-[#151311] p-4">
                      <p className="font-mono text-[10px] uppercase tracking-wider text-[#c6a564]">
                        {clue.category} · {clue.state} · {clue.linkedStatementIds.join(', ')}
                      </p>
                      <h3 className="mt-1 font-serif text-xl text-[#f0eae0]">{clue.title}</h3>
                      <p className="mt-2 text-xs leading-relaxed text-[#cfc6b8]">{clue.revealDetail}</p>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="border-t archival-rule pt-6">
              <h2 className="font-serif text-2xl text-[#f0eae0]">
                Completed Deductions ({investigationState?.completedCombinations.length ?? 0})
              </h2>
              {(investigationState?.completedCombinations.length ?? 0) === 0 ? (
                <p className="mt-2 text-sm text-[#8c8273]">
                  No clue combinations completed yet.
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  {investigationState?.completedCombinations.map((combo) => (
                    <article key={combo.id} className="border border-[#5d7d6e]/55 bg-[#14201b] p-4">
                      <p className="font-mono text-[10px] uppercase tracking-wider text-[#a7d2be]">
                        Verified Link · {combo.linkedStatementIds.join(', ')}
                      </p>
                      <h3 className="mt-1 font-serif text-xl text-[#f5efe6]">{combo.resultTitle}</h3>
                      <p className="mt-1.5 text-xs leading-relaxed text-[#d7e8df]">{combo.resultDetail}</p>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'transcripts' && (
          <div className="space-y-5">
            {caseInfo.witnesses.map((w) => {
              const msgs = (interrogationHistory[w.id] ?? []).filter((m) =>
                normalizedQuery ? m.text.toLowerCase().includes(normalizedQuery) : true,
              );
              return (
                <section key={w.id} className="border archival-rule bg-[#151311] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b archival-rule pb-3">
                    <div>
                      <h2 className="font-serif text-2xl text-[#f0eae0]">{w.name}</h2>
                      <p className="text-xs text-[#8c8273]">{w.role}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenWitness(w.id)}
                      className="inline-flex items-center gap-1.5 border archival-rule bg-[#1b1815] px-3 py-1.5 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
                    >
                      <span>Open Interrogation</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  {msgs.length === 0 ? (
                    <p className="mt-3 text-xs text-[#8c8273]">
                      No matching transcript entries logged with {w.name}.
                    </p>
                  ) : (
                    <ul className="mt-3 space-y-2.5 text-xs">
                      {msgs.slice(-8).map((m) => (
                        <li key={m.id} className="flex gap-2.5">
                          <span className="font-mono text-[#c6a564] shrink-0 w-16">
                            {m.sender === 'detective' ? 'You:' : 'Witness:'}
                          </span>
                          <span className="text-[#e0d6c7] leading-relaxed">{m.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {tab === 'matrix' && (
          <div className="space-y-3">
            <p className="text-xs text-[#bdb2a0]">
              Shows convergence purely from exhibits you have inspected, clues you have uncovered, timeline entries, and witnesses you have interviewed — never reveals hidden verdicts.
            </p>
            <div className="divide-y archival-rule border archival-rule bg-[#151311]">
              {statements.map((stmt) => {
                const info = intelligence?.statementLinks.find((l) => l.statementId === stmt.id);
                const readiness = info?.readiness ?? 'unexplored';
                return (
                  <article key={stmt.id} className="p-5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-[#c6a564]">{stmt.id}</span>
                      <span className={`border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${READINESS_BADGE[readiness]}`}>
                        {readiness}
                      </span>
                    </div>
                    <p className="text-sm text-[#f0eae0]">{stmt.text}</p>
                    <p className="text-xs text-[#bdb2a0] leading-relaxed">
                      {info?.feedback ?? 'Click Refresh Analysis to evaluate discovered evidence coverage.'}
                    </p>
                    {info && (info.discoveredExhibitCodes.length > 0 || info.revealedClueTitles.length > 0 || info.questionedWitnessNames.length > 0) && (
                      <div className="flex flex-wrap gap-2 pt-1 text-[10px] font-mono">
                        {info.discoveredExhibitCodes.map((code) => (
                          <span key={code} className="border archival-rule bg-[#110f0d] px-2 py-0.5 text-[#dbc28c]">
                            {code}
                          </span>
                        ))}
                        {info.revealedClueTitles.map((title) => (
                          <span key={title} className="border border-[#5d7d6e]/50 bg-[#14201b] px-2 py-0.5 text-[#a7d2be]">
                            Clue: {title}
                          </span>
                        ))}
                        {info.questionedWitnessNames.map((name) => (
                          <span key={name} className="border archival-rule bg-[#1a1714] px-2 py-0.5 text-[#e0d6c7]">
                            Witness: {name}
                          </span>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
