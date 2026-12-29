import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Eye, Flag, Link2, Loader2, Radar, Trash2 } from 'lucide-react';
import { audioEngine } from '../lib/audio';
import type {
  AccusationRationale,
  EvidenceId,
  EvidenceIntelligenceSnapshot,
  EvidenceItem,
  PublicStatement,
  ScannerLink,
  StatementId,
  TimelineEvent,
  WitnessId,
  WitnessProfile,
} from '../types/game';

export type TheoryTag = 'unverified' | 'supported' | 'questionable' | 'contradiction';

const THEORY_CYCLE: readonly TheoryTag[] = ['unverified', 'supported', 'questionable', 'contradiction'];
const THEORY_STYLES: Record<TheoryTag, { label: string; color: string; stroke: string }> = {
  unverified: { label: 'Unverified', color: 'border-[#e8dbc6]/25 text-[#bdb2a0]', stroke: '#8c8273' },
  supported: { label: 'Supported', color: 'border-[#5d7d6e] bg-[#14201b] text-[#a7d2be]', stroke: '#5d7d6e' },
  questionable: { label: 'Questionable', color: 'border-[#c6a564] bg-[#211a10] text-[#ebd29a]', stroke: '#c6a564' },
  contradiction: { label: 'Contradiction', color: 'border-[#8a2835] bg-[#261216] text-[#efa2ad]', stroke: '#b03242' },
};

interface EvidenceBoardViewProps {
  statements: PublicStatement[];
  evidence: EvidenceItem[];
  witnesses: WitnessProfile[];
  timelineEvents: TimelineEvent[];
  flaggedLieIds: StatementId[];
  rationales: Partial<Record<StatementId, AccusationRationale>>;
  onLinkStatementToEvidence: (statementId: StatementId, evidenceId: EvidenceId | '') => void;
  onToggleFlag: (id: StatementId) => void;
  scannerLinks: ScannerLink[];
  scannerUsed: boolean;
  scannerCharges: number;
  isScanning: boolean;
  onRunScanner: () => void;
  onOpenEvidence: (id: EvidenceId) => void;
  onOpenWitness: (id: WitnessId) => void;
  onOpenScene?: () => void;
  onOpenArchive?: () => void;
  intelligence?: EvidenceIntelligenceSnapshot | null;
  onGoToAccusation: () => void;
  onBack: () => void;
}

interface LineCoords {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: 'player' | 'scanner';
  stroke: string;
}

export function EvidenceBoardView({
  statements,
  evidence,
  witnesses,
  timelineEvents,
  flaggedLieIds,
  rationales,
  onLinkStatementToEvidence,
  onToggleFlag,
  scannerLinks,
  scannerUsed,
  scannerCharges,
  isScanning,
  onRunScanner,
  onOpenEvidence,
  onOpenWitness,
  onOpenScene,
  onOpenArchive,
  intelligence = null,
  onGoToAccusation,
  onBack,
}: EvidenceBoardViewProps) {
  const [selectedStmtId, setSelectedStmtId] = useState<StatementId | null>(null);
  const [theoryTags, setTheoryTags] = useState<Partial<Record<StatementId, TheoryTag>>>({});
  const [lines, setLines] = useState<LineCoords[]>([]);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const stmtRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const evRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Neutral spoiler-free check: returns true if case timeline logs both the statement & exhibit together.
  const sharesTimelineEvent = useCallback(
    (stmtId: StatementId, evId: EvidenceId) =>
      timelineEvents.some(
        (evt) => evt.relatedStatementIds.includes(stmtId) && evt.relatedEvidenceIds.includes(evId),
      ),
    [timelineEvents],
  );

  const recomputeLines = useCallback(() => {
    const container = boardRef.current;
    if (!container) return;
    const base = container.getBoundingClientRect();
    if (base.width < 768) {
      setLines([]);
      return;
    }

    const next: LineCoords[] = [];

    for (const scan of scannerLinks) {
      const sEl = stmtRefs.current[scan.statementId];
      const eEl = evRefs.current[scan.evidenceId];
      if (!sEl || !eEl) continue;
      const sr = sEl.getBoundingClientRect();
      const er = eEl.getBoundingClientRect();
      next.push({
        id: `scan-${scan.statementId}-${scan.evidenceId}`,
        x1: sr.right - base.left,
        y1: sr.top + sr.height / 2 - base.top,
        x2: er.left - base.left,
        y2: er.top + er.height / 2 - base.top,
        kind: 'scanner',
        stroke: '#c6a564',
      });
    }

    for (const stmt of statements) {
      const evId = rationales[stmt.id]?.evidenceId;
      if (!evId) continue;
      const sEl = stmtRefs.current[stmt.id];
      const eEl = evRefs.current[evId];
      if (!sEl || !eEl) continue;
      const sr = sEl.getBoundingClientRect();
      const er = eEl.getBoundingClientRect();
      const tag = theoryTags[stmt.id] ?? (flaggedLieIds.includes(stmt.id) ? 'contradiction' : 'unverified');
      next.push({
        id: `pin-${stmt.id}-${evId}`,
        x1: sr.right - base.left,
        y1: sr.top + sr.height / 2 - base.top,
        x2: er.left - base.left,
        y2: er.top + er.height / 2 - base.top,
        kind: 'player',
        stroke: THEORY_STYLES[tag].stroke,
      });
    }

    setLines(next);
  }, [statements, rationales, scannerLinks, theoryTags, flaggedLieIds]);

  useLayoutEffect(() => {
    recomputeLines();
  }, [recomputeLines]);

  useEffect(() => {
    window.addEventListener('resize', recomputeLines);
    return () => window.removeEventListener('resize', recomputeLines);
  }, [recomputeLines]);

  const handleSelectEvidence = (evId: EvidenceId) => {
    if (!selectedStmtId) {
      onOpenEvidence(evId);
      return;
    }
    audioEngine.playSfx('evidence');
    onLinkStatementToEvidence(selectedStmtId, evId);
    setSelectedStmtId(null);
  };

  const cycleTheory = (stmtId: StatementId) => {
    audioEngine.playSfx('click');
    setTheoryTags((prev) => {
      const current = prev[stmtId] ?? (flaggedLieIds.includes(stmtId) ? 'contradiction' : 'unverified');
      const next = THEORY_CYCLE[(THEORY_CYCLE.indexOf(current) + 1) % THEORY_CYCLE.length];
      return { ...prev, [stmtId]: next };
    });
  };

  const scannedEvidenceIds = new Set(scannerLinks.map((l) => l.evidenceId));
  const scannedStatementIds = new Set(scannerLinks.map((l) => l.statementId));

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
          <h1 className="mt-2 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
            Investigation Board
          </h1>
          <p className="mt-1 text-sm text-[#bdb2a0]">
            Pin statements to exhibits, label your own deduction status (Supported / Questionable / Contradiction), and sync straight to Formal Accusation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onOpenScene && (
            <button
              type="button"
              onClick={onOpenScene}
              className="inline-flex items-center gap-1.5 border archival-rule bg-[#151311] px-3.5 py-2.5 text-xs text-[#e0d6c7] hover:border-[#c6a564]/60 cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
              <span>Crime Scene</span>
            </button>
          )}
          {onOpenArchive && (
            <button
              type="button"
              onClick={onOpenArchive}
              className="inline-flex items-center gap-1.5 border archival-rule bg-[#151311] px-3.5 py-2.5 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
            >
              <Link2 className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
              <span>Archive Forge</span>
            </button>
          )}
          <button
            type="button"
            disabled={isScanning || (!scannerUsed && scannerCharges <= 0)}
            onClick={() => {
              audioEngine.playSfx('scan');
              onRunScanner();
            }}
            className="inline-flex items-center gap-2 border border-[#c6a564]/60 bg-[#1e1911] px-4 py-2.5 text-xs font-medium text-[#dbc28c] hover:bg-[#c6a564]/15 disabled:opacity-45 cursor-pointer"
          >
            {isScanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Radar className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {scannerUsed
                ? 'Scanner Active'
                : `Run Scanner (${scannerCharges} left)`}
            </span>
          </button>

          <button
            type="button"
            onClick={onGoToAccusation}
            className="inline-flex items-center gap-2 bg-[#6e1d27] px-4 py-2.5 text-xs font-medium uppercase tracking-wider text-[#f5efe6] hover:bg-[#8a2835] cursor-pointer"
          >
            <span>Accusation</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {intelligence && (
        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border archival-rule bg-[#161310] px-4 py-3 text-xs">
          <p className="text-[#cfc6b8]">
            <span className="font-mono text-[#c6a564] mr-2">
              {intelligence.coveragePercent}% COVERAGE
            </span>
            {intelligence.recommendedNextAction}
          </p>
          {intelligence.readyCombinations.length > 0 && onOpenArchive && (
            <button
              type="button"
              onClick={onOpenArchive}
              className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-[#a7d2be] underline cursor-pointer"
            >
              {intelligence.readyCombinations.length} clue pair ready
            </button>
          )}
        </div>
      )}

      {selectedStmtId && (
        <div className="mt-5 flex items-center justify-between border border-[#c6a564]/50 bg-[#1f1811] px-4 py-3 text-xs text-[#ebd7b0]">
          <p className="inline-flex items-center gap-2">
            <Link2 className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
            <span>
              Connecting <span className="font-mono font-semibold text-[#f5efe6]">{selectedStmtId}</span> — click any exhibit on the right to pin the thread.
            </span>
          </p>
          <button
            type="button"
            onClick={() => setSelectedStmtId(null)}
            className="text-[#dbc28c] underline cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Slate Board */}
      <div
        ref={boardRef}
        className="relative mt-7 border archival-rule bg-[#12100e] p-5 sm:p-7"
        style={{
          backgroundImage: 'radial-gradient(rgba(198,165,100,0.08) 1px, transparent 1px)',
          backgroundSize: '26px 26px',
        }}
      >
        <svg
          className="pointer-events-none absolute inset-0 hidden md:block h-full w-full"
          aria-hidden="true"
        >
          {lines.map((line) => {
            const dx = Math.abs(line.x2 - line.x1) * 0.45;
            const d = `M ${line.x1} ${line.y1} C ${line.x1 + dx} ${line.y1}, ${line.x2 - dx} ${line.y2}, ${line.x2} ${line.y2}`;
            return (
              <path
                key={line.id}
                d={d}
                fill="none"
                stroke={line.stroke}
                strokeWidth={line.kind === 'player' ? 2.2 : 1.5}
                strokeDasharray={line.kind === 'scanner' ? '5 6' : undefined}
                strokeOpacity={line.kind === 'player' ? 0.92 : 0.65}
              />
            );
          })}
        </svg>

        <div className="relative z-10 grid gap-8 md:grid-cols-12 items-start">
          {/* Left: Statements S1–S6 */}
          <div className="md:col-span-6 space-y-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#c6a564]">
              Narrator Statements (Pin &amp; Rate Theory)
            </p>
            {statements.map((stmt) => {
              const linkedEvId = rationales[stmt.id]?.evidenceId;
              const linkedEv = evidence.find((e) => e.id === linkedEvId);
              const isSelected = selectedStmtId === stmt.id;
              const isFlagged = flaggedLieIds.includes(stmt.id);
              const scanHit = scannerUsed && scannedStatementIds.has(stmt.id);
              const theory = theoryTags[stmt.id] ?? (isFlagged ? 'contradiction' : 'unverified');
              const overlapsTimeline = linkedEvId ? sharesTimelineEvent(stmt.id, linkedEvId) : false;
              const stmtIntel = intelligence?.statementLinks.find((l) => l.statementId === stmt.id);
              const noPublicOverlap =
                Boolean(linkedEvId) &&
                Boolean(stmtIntel) &&
                !overlapsTimeline &&
                !(stmtIntel?.discoveredExhibitIds.includes(linkedEvId!) ?? false);

              return (
                <div
                  key={stmt.id}
                  ref={(el) => {
                    stmtRefs.current[stmt.id] = el;
                  }}
                  className={`border p-4 transition-colors ${
                    isSelected
                      ? 'border-[#c6a564] bg-[#241c13]'
                      : isFlagged
                        ? 'border-[#8a2835]/70 bg-[#211316]'
                        : scanHit
                          ? 'border-[#c6a564]/45 bg-[#1b1712]'
                          : 'archival-rule bg-[#171412]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-[#c6a564]">{stmt.id}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleFlag(stmt.id)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                          isFlagged
                            ? 'bg-[#6e1d27] text-[#f5efe6]'
                            : 'border archival-rule text-[#bdb2a0] hover:text-[#dbc28c]'
                        }`}
                      >
                        <Flag className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>{isFlagged ? 'Flagged' : 'Flag'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedStmtId(isSelected ? null : stmt.id)}
                        className="inline-flex items-center gap-1 border border-[#c6a564]/45 bg-[#141210] px-2 py-0.5 text-[10px] text-[#dbc28c] hover:bg-[#c6a564]/15 cursor-pointer"
                      >
                        <Link2 className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>{isSelected ? 'Picking…' : 'Pin'}</span>
                      </button>
                    </div>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#f0eae0]">{stmt.text}</p>

                  {linkedEv && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t archival-rule pt-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[#f0eae0]">
                          <span className="font-mono text-[#c6a564]">{linkedEv.catalogCode}</span> · {linkedEv.name}
                        </span>
                        {overlapsTimeline && (
                          <span className="border archival-rule bg-[#12100e] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#a89d8c]">
                            Shared event
                          </span>
                        )}
                        {noPublicOverlap && (
                          <span className="border border-[#c6a564]/45 bg-[#211a10] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#ebd29a]">
                            Check link
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => cycleTheory(stmt.id)}
                          title="Click to cycle your personal assessment"
                          className={`border px-2 py-0.5 font-mono text-[10px] cursor-pointer ${THEORY_STYLES[theory].color}`}
                        >
                          {THEORY_STYLES[theory].label}
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove link from ${stmt.id}`}
                          onClick={() => onLinkStatementToEvidence(stmt.id, '')}
                          className="text-[#8c8273] hover:text-[#f0eae0] cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Right: Exhibits & Related Witnesses */}
          <div className="md:col-span-5 md:col-start-8 space-y-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#c6a564]">
              Case Exhibits ({selectedStmtId ? 'Click to Pin' : 'Click to Inspect'})
            </p>
            {evidence.map((ev) => {
              const scanHit = scannerUsed && scannedEvidenceIds.has(ev.id);
              const linkedWitnesses = ev.relatedWitnessIds
                .map((id) => witnesses.find((w) => w.id === id))
                .filter((w): w is WitnessProfile => Boolean(w));

              return (
                <div
                  key={ev.id}
                  ref={(el) => {
                    evRefs.current[ev.id] = el;
                  }}
                  className={`border transition-colors ${
                    selectedStmtId
                      ? 'border-[#c6a564]/65 bg-[#1e1812]'
                      : scanHit
                        ? 'border-[#c6a564]/50 bg-[#1c1712]'
                        : 'archival-rule bg-[#171412]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectEvidence(ev.id)}
                    className="w-full p-4 text-left hover:bg-[#221c16] cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-[#c6a564]">{ev.catalogCode}</span>
                      {scanHit && (
                        <span className="font-mono text-[10px] uppercase text-[#dbc28c]">
                          Scanner Lead
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm font-medium text-[#f0eae0]">{ev.name}</p>
                    <p className="mt-1 text-xs leading-relaxed text-[#bdb2a0]">{ev.summary}</p>
                  </button>
                  {linkedWitnesses.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 border-t archival-rule px-4 py-2 text-[10px]">
                      <span className="text-[#8c8273]">Witnesses:</span>
                      {linkedWitnesses.map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => onOpenWitness(w.id)}
                          className="text-[#dbc28c] underline decoration-[#c6a564]/40 underline-offset-2 hover:text-[#f5efe6] cursor-pointer"
                        >
                          {w.name.split(' ')[0]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Scanner clues list when active */}
      {scannerUsed && scannerLinks.length > 0 && (
        <section className="mt-7 border border-[#c6a564]/40 bg-[#1a1611] p-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#c6a564]">
            Evidence Scanner Cross-Reference Leads
          </p>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {scannerLinks.map((link) => {
              const ev = evidence.find((e) => e.id === link.evidenceId);
              return (
                <li key={`${link.statementId}-${link.evidenceId}`} className="border archival-rule bg-[#12100e] p-3.5 text-xs">
                  <p className="font-mono text-[#dbc28c]">
                    {link.statementId} ↔ {ev?.catalogCode ?? link.evidenceId}
                  </p>
                  <p className="mt-1 leading-relaxed text-[#cfc6b8]">{link.clue}</p>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
