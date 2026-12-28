import { createPortal } from 'react-dom';
import { Check, Lock, MapPin, X } from 'lucide-react';
import { audioEngine } from '../lib/audio';
import type { PublicLocationNode } from '../types/game';

interface LocationMapModalProps {
  caseNumber: string;
  locations: PublicLocationNode[];
  activeLocationId: string;
  clueCountsByLocation: Record<string, { found: number; total: number }>;
  onSelectLocation: (locationId: string) => void;
  onClose: () => void;
}

export function LocationMapModal({
  caseNumber,
  locations,
  activeLocationId,
  clueCountsByLocation,
  onSelectLocation,
  onClose,
}: LocationMapModalProps) {
  const byId = new Map(locations.map((l) => [l.id, l]));

  // Draw each undirected edge once
  const edges: Array<{ from: PublicLocationNode; to: PublicLocationNode; key: string }> = [];
  const seen = new Set<string>();
  for (const loc of locations) {
    for (const targetId of loc.connectedLocationIds) {
      const target = byId.get(targetId);
      if (!target) continue;
      const edgeKey = [loc.id, targetId].sort().join('--');
      if (seen.has(edgeKey)) continue;
      seen.add(edgeKey);
      edges.push({ from: loc, to: target, key: edgeKey });
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[#080706]/88 p-4 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="floorplan-title"
    >
      <div className="w-full max-w-3xl border archival-rule bg-[#141210] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b archival-rule pb-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c6a564]">
              Case {caseNumber} · Site Floor Plan
            </p>
            <h2 id="floorplan-title" className="mt-1 font-serif text-3xl font-semibold text-[#f0eae0]">
              Connected Locations
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close floor plan"
            className="p-1.5 text-[#bdb2a0] hover:text-[#f0eae0] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Architectural Schematic Canvas */}
        <div
          className="relative mt-6 aspect-[16/9] w-full overflow-hidden border archival-rule bg-[#0e0c0b]"
          style={{
            backgroundImage:
              'linear-gradient(rgba(198,165,100,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(198,165,100,0.06) 1px, transparent 1px)',
            backgroundSize: '32px 32px',
          }}
        >
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            {edges.map((edge) => {
              const locked = !edge.from.unlocked || !edge.to.unlocked;
              return (
                <line
                  key={edge.key}
                  x1={`${edge.from.mapX}%`}
                  y1={`${edge.from.mapY}%`}
                  x2={`${edge.to.mapX}%`}
                  y2={`${edge.to.mapY}%`}
                  stroke={locked ? '#6f6659' : '#c6a564'}
                  strokeWidth={locked ? 1.5 : 2}
                  strokeDasharray={locked ? '5 6' : undefined}
                  strokeOpacity={locked ? 0.45 : 0.65}
                />
              );
            })}
          </svg>

          {locations.map((loc) => {
            const active = loc.id === activeLocationId;
            const count = clueCountsByLocation[loc.id];
            return (
              <button
                key={loc.id}
                type="button"
                disabled={!loc.unlocked}
                style={{
                  left: `${loc.mapX}%`,
                  top: `${loc.mapY}%`,
                  transform: 'translate(-50%, -50%)',
                }}
                onClick={() => {
                  audioEngine.playSfx('door');
                  onSelectLocation(loc.id);
                  onClose();
                }}
                className={`group absolute flex w-36 sm:w-44 flex-col border p-3 text-left transition-all cursor-pointer disabled:cursor-not-allowed ${
                  active
                    ? 'border-[#c6a564] bg-[#241b13] text-[#f5efe6] shadow-lg'
                    : loc.unlocked
                      ? 'archival-rule bg-[#171412]/95 text-[#e0d6c7] hover:border-[#c6a564]/65'
                      : 'border-[#4a433b] bg-[#100e0d]/92 text-[#8c8273]'
                }`}
              >
                <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                  <span className={active ? 'text-[#dbc28c]' : 'text-[#c6a564]'}>
                    {loc.unlocked ? (
                      <MapPin className="inline h-3 w-3 mr-1" aria-hidden="true" />
                    ) : (
                      <Lock className="inline h-3 w-3 mr-1" aria-hidden="true" />
                    )}
                    {active ? 'ACTIVE' : loc.unlocked ? (loc.visited ? 'EXPLORED' : 'OPEN') : 'LOCKED'}
                  </span>
                  {loc.unlocked && loc.visited && !active && (
                    <Check className="h-3 w-3 text-[#c6a564]" aria-hidden="true" />
                  )}
                </div>
                <p className="mt-1 font-serif text-base font-medium leading-snug">
                  {loc.shortLabel}
                </p>
                {loc.unlocked && count && count.total > 0 && (
                  <p className="mt-1 font-mono text-[10px] text-[#a89d8c] tabular-nums">
                    Clues {count.found}/{count.total}
                  </p>
                )}
                {!loc.unlocked && loc.unlockHint && (
                  <p className="mt-1 text-[10px] leading-tight text-[#8c8273]">
                    {loc.unlockHint}
                  </p>
                )}
              </button>
            );
          })}
        </div>

        <p className="mt-4 text-xs text-[#8c8273]">
          Click any open room to move directly. Locked areas unseal automatically once their required key clue or analysis puzzle is verified.
        </p>
      </div>
    </div>,
    document.body,
  );
}
