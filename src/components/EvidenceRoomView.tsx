import { useState } from 'react';
import { ArrowLeft, Check, Clock, Eye, LayoutGrid, ZoomIn, ZoomOut } from 'lucide-react';
import { audioEngine } from '../lib/audio';
import type { EvidenceId, EvidenceItem, WitnessId, WitnessProfile } from '../types/game';
import { EvidenceVisual } from './EvidenceVisual';

interface EvidenceRoomViewProps {
  evidence: EvidenceItem[];
  activeEvidenceId: EvidenceId;
  inspectedEvidenceIds: EvidenceId[];
  witnesses: WitnessProfile[];
  onSelectEvidence: (id: EvidenceId) => void;
  onAskRelatedWitness: (id: WitnessId) => void;
  onOpenScene?: () => void;
  onOpenBoard?: () => void;
  onOpenTimeline?: () => void;
  onBack: () => void;
}

export function EvidenceRoomView({
  evidence,
  activeEvidenceId,
  inspectedEvidenceIds,
  witnesses,
  onSelectEvidence,
  onAskRelatedWitness,
  onOpenScene,
  onOpenBoard,
  onOpenTimeline,
  onBack,
}: EvidenceRoomViewProps) {
  const [zoomed, setZoomed] = useState(false);

  const activeItem = evidence.find((e) => e.id === activeEvidenceId) ?? evidence[0];
  const witnessName = (id: WitnessId) => witnesses.find((w) => w.id === id)?.name ?? id;

  if (!activeItem) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-16 text-center text-[#bdb2a0]">
        Loading evidence room…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 animate-fade-in">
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
          <h1 className="mt-2 font-serif text-3xl sm:text-4xl font-semibold text-[#f0eae0]">
            Evidence Room
          </h1>
          <p className="mt-1 text-sm text-[#bdb2a0]">
            Inspect all {evidence.length} physical exhibits and archival documents. Toggle magnification to examine close-up details.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onOpenScene && (
            <button
              type="button"
              onClick={onOpenScene}
              className="inline-flex items-center gap-1.5 border archival-rule bg-[#151311] px-3 py-1.5 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Crime Scene</span>
            </button>
          )}
          {onOpenBoard && (
            <button
              type="button"
              onClick={onOpenBoard}
              className="inline-flex items-center gap-1.5 border archival-rule bg-[#151311] px-3 py-1.5 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Board</span>
            </button>
          )}
          {onOpenTimeline && (
            <button
              type="button"
              onClick={onOpenTimeline}
              className="inline-flex items-center gap-1.5 border archival-rule bg-[#151311] px-3 py-1.5 text-xs text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
            >
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Timeline</span>
            </button>
          )}
          <p className="font-mono text-xs text-[#c6a564] tabular-nums ml-1">
            {inspectedEvidenceIds.length} / {evidence.length} logged
          </p>
        </div>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-12 items-start">
        {/* Exhibit List */}
        <div className="lg:col-span-4 space-y-2" role="tablist" aria-label="Evidence exhibits">
          {evidence.map((item) => {
            const active = item.id === activeItem.id;
            const inspected = inspectedEvidenceIds.includes(item.id);
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setZoomed(false);
                  audioEngine.playSfx('paper');
                  onSelectEvidence(item.id);
                }}
                className={`w-full border p-4 text-left cursor-pointer ${
                  active
                    ? 'border-[#c6a564]/70 bg-[#1d1814]'
                    : 'archival-rule bg-[#151311] hover:bg-[#1a1613]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                  <span className="text-[#c6a564]">{item.catalogCode}</span>
                  {inspected && (
                    <span className="inline-flex items-center gap-1 text-[#dbc28c]">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      <span>Logged</span>
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm font-medium text-[#f0eae0]">{item.name}</p>
                <p className="mt-0.5 text-xs text-[#8c8273]">{item.category}</p>
              </button>
            );
          })}
        </div>

        {/* Selected Exhibit Plate & Forensic Notes */}
        <article className="lg:col-span-8 border archival-rule bg-[#151311]">
          <div className="relative overflow-hidden bg-[#100e0d]">
            <div
              className={`transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                zoomed ? 'scale-[1.48] origin-center cursor-zoom-out' : 'scale-100 cursor-zoom-in'
              }`}
              onClick={() => {
                audioEngine.playSfx('click');
                setZoomed((z) => !z);
              }}
            >
              <EvidenceVisual item={activeItem} aspectClass="aspect-[16/10]" />
            </div>

            <button
              type="button"
              onClick={() => {
                audioEngine.playSfx('click');
                setZoomed((z) => !z);
              }}
              className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 border archival-rule bg-[#0e0d0c]/88 px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-[#dbc28c] hover:border-[#c6a564] cursor-pointer"
            >
              {zoomed ? (
                <>
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reset View</span>
                </>
              ) : (
                <>
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Magnify</span>
                </>
              )}
            </button>
          </div>

          <div className="p-6 sm:p-8 space-y-6">
            <div className="border-b archival-rule pb-4">
              <p className="font-mono text-xs tracking-[0.14em] text-[#c6a564] tabular-nums">
                {activeItem.catalogCode} · {activeItem.category} · Logged {activeItem.collectedAt}
              </p>
              <h2 className="mt-1.5 font-serif text-3xl font-semibold text-[#f0eae0]">
                {activeItem.name}
              </h2>
              <p className="mt-1 text-sm text-[#bdb2a0]">{activeItem.locationFound}</p>
            </div>

            <div className="space-y-4 text-sm leading-relaxed text-[#cfc6b8]">
              <p>{activeItem.description}</p>
              <p className="text-[#f0eae0]">{activeItem.forensicObservation}</p>
            </div>

            <div className="border archival-rule bg-[#1b1713] p-5">
              <p className="font-mono text-[11px] tracking-[0.14em] text-[#c6a564]">
                INVESTIGATIVE OBSERVATION
              </p>
              <p className="mt-1.5 font-serif text-lg italic text-[#f0eae0]">
                {activeItem.keyInsight}
              </p>
            </div>

            <dl className="grid gap-4 border-t archival-rule pt-5 sm:grid-cols-2 text-sm">
              {activeItem.details.map((row) => (
                <div key={row.label}>
                  <dt className="text-xs text-[#8c8273]">{row.label}</dt>
                  <dd className="mt-0.5 font-mono text-xs text-[#f0eae0] tabular-nums">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="flex flex-wrap items-center gap-3 border-t archival-rule pt-5 text-xs">
              <span className="text-[#8c8273]">Confront in interrogation:</span>
              {activeItem.relatedWitnessIds.map((wId) => (
                <button
                  key={wId}
                  type="button"
                  onClick={() => onAskRelatedWitness(wId)}
                  className="border archival-rule bg-[#1b1815] px-3 py-1.5 text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
                >
                  Interview {witnessName(wId)}
                </button>
              ))}
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}
