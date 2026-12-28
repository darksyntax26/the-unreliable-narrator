import { useState } from 'react';
import { ArrowLeft, Clock, Eye, FileSearch, Flag } from 'lucide-react';
import type { EvidenceId, EvidenceItem, PublicStatement, StatementId, TimelineEvent } from '../types/game';

interface TimelineViewProps {
  caseTitle: string;
  caseNumber: string;
  events: TimelineEvent[];
  evidence: EvidenceItem[];
  statements: PublicStatement[];
  flaggedLieIds: StatementId[];
  onToggleFlag: (id: StatementId) => void;
  onOpenEvidence: (id: EvidenceId) => void;
  onOpenScene?: () => void;
  onBack: () => void;
}

export function TimelineView({
  caseTitle,
  caseNumber,
  events,
  evidence,
  statements,
  flaggedLieIds,
  onToggleFlag,
  onOpenEvidence,
  onOpenScene,
  onBack,
}: TimelineViewProps) {
  const [selectedStmtId, setSelectedStmtId] = useState<StatementId | null>(null);
  const maxMinutes = Math.max(1, ...events.map((e) => e.minutesFromStart));

  const filteredEvents = selectedStmtId
    ? events.filter((evt) => evt.relatedStatementIds.includes(selectedStmtId))
    : events;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8 animate-fade-in">
      <div className="flex flex-col gap-3 border-b archival-rule pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs text-[#c6a564] hover:text-[#dbc28c] cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Investigation Workspace</span>
          </button>
          <p className="mt-2 font-mono text-xs tracking-[0.14em] text-[#c6a564]">
            CASE {caseNumber} · CHRONOLOGY
          </p>
          <h1 className="mt-1 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
            Timeline — {caseTitle}
          </h1>
          <p className="mt-1 text-sm text-[#bdb2a0]">
            Filter logged events by briefing statement to uncover timestamp clashes and alibi windows.
          </p>
        </div>

        {onOpenScene && (
          <button
            type="button"
            onClick={onOpenScene}
            className="inline-flex items-center gap-1.5 border archival-rule bg-[#151311] px-3.5 py-2 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 self-start sm:self-auto cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Inspect Crime Scene</span>
          </button>
        )}
      </div>

      {/* Statement Comparison Filter Strip */}
      <div className="mt-7 border archival-rule bg-[#141210] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c6a564]">
            Compare Against Briefing Statement
          </p>
          {selectedStmtId && (
            <button
              type="button"
              onClick={() => setSelectedStmtId(null)}
              className="text-xs text-[#dbc28c] underline cursor-pointer"
            >
              Show All Events
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {statements.map((s) => {
            const active = selectedStmtId === s.id;
            const flagged = flaggedLieIds.includes(s.id);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedStmtId(active ? null : s.id)}
                className={`border px-3 py-1.5 font-mono text-xs cursor-pointer ${
                  active
                    ? 'border-[#c6a564] bg-[#241c13] text-[#f5efe6]'
                    : flagged
                      ? 'border-[#8a2835]/70 bg-[#211316] text-[#e39aa4]'
                      : 'archival-rule bg-[#1a1714] text-[#bdb2a0] hover:text-[#f0eae0]'
                }`}
              >
                {s.id}
              </button>
            );
          })}
        </div>

        {selectedStmtId && (
          <div className="mt-4 flex flex-col gap-3 border-t archival-rule pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm leading-relaxed text-[#f0eae0]">
              {statements.find((s) => s.id === selectedStmtId)?.text}
            </p>
            <button
              type="button"
              onClick={() => onToggleFlag(selectedStmtId)}
              className={`inline-flex shrink-0 items-center gap-1.5 border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                flaggedLieIds.includes(selectedStmtId)
                  ? 'border-[#8a2835] bg-[#6e1d27] text-[#f5efe6]'
                  : 'archival-rule bg-[#1a1714] text-[#dbc28c]'
              }`}
            >
              <Flag className="h-3 w-3" aria-hidden="true" />
              <span>{flaggedLieIds.includes(selectedStmtId) ? 'Flagged' : 'Flag as Lie'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Horizontal Proportion Track */}
      <div className="mt-6 border archival-rule bg-[#151311] p-5">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#8c8273]">
          Relative Sequence Span
        </p>
        <div className="relative mt-6 h-[3px] bg-[#26201c]">
          {events.map((evt) => {
            const pct = Math.max(0, Math.min(100, (evt.minutesFromStart / maxMinutes) * 100));
            const highlighted = !selectedStmtId || evt.relatedStatementIds.includes(selectedStmtId);
            return (
              <div
                key={evt.id}
                title={`${evt.timeLabel} — ${evt.title}`}
                className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#0e0d0c] transition-all ${
                  highlighted
                    ? 'h-3.5 w-3.5 bg-[#c6a564] z-10'
                    : 'h-2.5 w-2.5 bg-[#5a5248] opacity-55'
                }`}
                style={{ left: `${pct}%` }}
              />
            );
          })}
        </div>
        <div className="mt-3 flex justify-between font-mono text-[11px] text-[#8c8273] tabular-nums">
          <span>{events[0]?.timeLabel ?? ''}</span>
          <span>{events[events.length - 1]?.timeLabel ?? ''}</span>
        </div>
      </div>

      {/* Vertical Chronological Ledger */}
      <ol className="relative mt-8 space-y-5 border-l border-[#c6a564]/30 pl-6 sm:pl-8">
        {filteredEvents.length === 0 ? (
          <li className="border archival-rule bg-[#151311] p-5 text-sm text-[#bdb2a0]">
            No logged events directly cite {selectedStmtId}. Switch back to all events to inspect surrounding timestamps.
          </li>
        ) : (
          filteredEvents.map((evt) => (
            <li key={evt.id} className="relative">
              <span
                className="absolute -left-[31px] sm:-left-[39px] top-5 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[#c6a564] bg-[#0e0d0c]"
                aria-hidden="true"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#c6a564]" />
              </span>

              <article className="border archival-rule bg-[#151311] p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="inline-flex items-center gap-1.5 font-mono text-sm font-medium text-[#dbc28c] tabular-nums">
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{evt.timeLabel}</span>
                  </p>
                  <span className="font-mono text-[11px] text-[#8c8273]">{evt.source}</span>
                </div>

                <h2 className="mt-2 font-serif text-2xl font-medium text-[#f0eae0]">{evt.title}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[#cfc6b8]">{evt.description}</p>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t archival-rule pt-3 text-xs">
                  {evt.relatedEvidenceIds.map((evId) => {
                    const ev = evidence.find((item) => item.id === evId);
                    if (!ev) return null;
                    return (
                      <button
                        key={evId}
                        type="button"
                        onClick={() => onOpenEvidence(evId)}
                        className="inline-flex items-center gap-1.5 border archival-rule bg-[#1b1815] px-2.5 py-1 text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
                      >
                        <FileSearch className="h-3 w-3" aria-hidden="true" />
                        <span>{ev.catalogCode}</span>
                      </button>
                    );
                  })}
                  {evt.relatedStatementIds.map((stId) => {
                    const exists = statements.some((s) => s.id === stId);
                    if (!exists) return null;
                    return (
                      <button
                        key={stId}
                        type="button"
                        onClick={() => setSelectedStmtId(stId)}
                        className="border border-[#8a2835]/40 bg-[#211316] px-2 py-1 font-mono text-[11px] text-[#e39aa4] hover:border-[#c6a564] cursor-pointer"
                      >
                        Ref: {stId}
                      </button>
                    );
                  })}
                </div>
              </article>
            </li>
          ))
        )}
      </ol>
    </div>
  );
}
