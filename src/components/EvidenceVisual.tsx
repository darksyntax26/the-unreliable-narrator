import { ASSETS } from '../lib/assets';
import type { EvidenceItem } from '../types/game';
import { SafeImage } from './SafeImage';

interface EvidenceVisualProps {
  item: EvidenceItem;
  aspectClass?: string;
}

export function EvidenceVisual({ item, aspectClass = 'aspect-[4/3]' }: EvidenceVisualProps) {
  if (item.visualType === 'photo_clock') {
    return (
      <div className={`relative w-full overflow-hidden bg-[#10192b] ${aspectClass}`}>
        <SafeImage
          src={ASSETS.evidenceClock}
          alt="Antique brass and rosewood wall clock stopped at 9:40 PM"
          fallbackLabel="Exhibit A — Clock Stopped at 9:40 PM"
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  if (item.visualType === 'photo_opener') {
    return (
      <div className={`relative w-full overflow-hidden bg-[#10192b] ${aspectClass}`}>
        <SafeImage
          src={ASSETS.evidenceOpener}
          alt="Engraved solid brass letter opener on dark slate"
          fallbackLabel="Exhibit B — Brass Letter Opener"
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  if (item.visualType === 'doc_call_log') {
    return (
      <div className={`flex flex-col justify-between bg-[#17233a] p-5 sm:p-6 ${aspectClass}`}>
        <div className="flex items-start justify-between gap-4 border-b archival-rule pb-3">
          <div>
            <p className="font-mono text-[11px] tracking-[0.14em] text-[#f5b841]">
              UDAIPUR TELECOM EXCHANGE
            </p>
            <p className="mt-0.5 font-serif text-lg text-[#f1f5f9]">Trunk Call Slip · Ext #04</p>
          </div>
          <span className="font-mono text-xs text-[#64748b] tabular-nums">14 OCT</span>
        </div>

        <div className="my-auto space-y-2.5 py-4 font-mono text-xs tabular-nums">
          <div className="flex items-center justify-between border-b border-dashed archival-rule pb-1.5">
            <span className="text-[#64748b]">Line Origin</span>
            <span className="text-[#f1f5f9]">Upper Guest Suite</span>
          </div>
          <div className="flex items-center justify-between border-b border-dashed archival-rule pb-1.5">
            <span className="text-[#64748b]">Connected</span>
            <span className="text-[#fcd37d]">21:28 (9:28 PM)</span>
          </div>
          <div className="flex items-center justify-between border-b border-dashed archival-rule pb-1.5">
            <span className="text-[#64748b]">Disconnected</span>
            <span className="text-[#fcd37d]">22:04 (10:04 PM)</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#64748b]">Duration</span>
            <span className="text-[#f1f5f9]">36 min · Unbroken</span>
          </div>
        </div>

        <div className="flex items-center justify-between border-t archival-rule pt-3 text-xs text-[#a3b3c9]">
          <span>Recipient: Meera Kulkarni, Jaipur</span>
          <span className="font-mono text-[11px] text-[#f5b841]">VERIFIED</span>
        </div>
      </div>
    );
  }

  // Case 0427 original kitchen log plate preserved identically when no custom header supplied
  if (item.visualType === 'doc_kitchen_log' && !item.documentHeader) {
    return (
      <div className={`flex flex-col justify-between bg-[#17233a] p-5 sm:p-6 ${aspectClass}`}>
        <div className="flex items-start justify-between gap-4 border-b archival-rule pb-3">
          <div>
            <p className="font-mono text-[11px] tracking-[0.14em] text-[#f5b841]">
              SURYAGARH SERVICE ARCH
            </p>
            <p className="mt-0.5 font-serif text-lg text-[#f1f5f9]">Latch Counter Register</p>
          </div>
          <span className="font-mono text-xs text-[#64748b] tabular-nums">WING B</span>
        </div>

        <div className="my-auto space-y-2.5 py-4 font-mono text-xs tabular-nums">
          <div className="flex items-center justify-between border-b border-dashed archival-rule pb-1.5">
            <span className="text-[#64748b]">9:18 PM</span>
            <span className="text-[#f1f5f9]">Tea tray cleared · Mohan</span>
          </div>
          <div className="flex items-center justify-between border-b border-dashed archival-rule pb-1.5">
            <span className="text-[#fcd37d]">9:34 PM</span>
            <span className="text-[#fcd37d]">Door opened → Study hall</span>
          </div>
          <div className="flex items-center justify-between border-b border-dashed archival-rule pb-1.5">
            <span className="text-[#fcd37d]">9:46 PM</span>
            <span className="text-[#fcd37d]">Door closed ← Study hall</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#64748b]">Absence</span>
            <span className="text-[#f1f5f9]">12 min unscheduled</span>
          </div>
        </div>

        <div className="flex items-center justify-between border-t archival-rule pt-3 text-xs text-[#a3b3c9]">
          <span>Note: Sink cotton towel missing</span>
          <span className="font-mono text-[11px] text-[#f5b841]">LOGGED</span>
        </div>
      </div>
    );
  }

  // Case 0427 original witness statements plate preserved identically
  if (item.visualType === 'doc_statements' && !item.documentHeader) {
    return (
      <div className={`flex flex-col justify-between bg-[#17233a] p-5 sm:p-6 ${aspectClass}`}>
        <div className="flex items-start justify-between gap-4 border-b archival-rule pb-3">
          <div>
            <p className="font-mono text-[11px] tracking-[0.14em] text-[#f5b841]">
              FIELD LEDGER · RAO
            </p>
            <p className="mt-0.5 font-serif text-lg text-[#f1f5f9]">Sworn Initial Statements</p>
          </div>
          <span className="font-mono text-xs text-[#64748b] tabular-nums">9:58 PM</span>
        </div>

        <div className="my-auto space-y-3 py-4 text-xs leading-relaxed">
          <div className="border-b border-dashed archival-rule pb-2">
            <p className="font-mono text-[11px] text-[#f5b841]">P. MENON</p>
            <p className="mt-0.5 text-[#f1f5f9]">
              “On the Jaipur line throughout. Heard one muted thud before 9:41.”
            </p>
          </div>
          <div className="border-b border-dashed archival-rule pb-2">
            <p className="font-mono text-[11px] text-[#f5b841]">M. SHARMA</p>
            <p className="mt-0.5 text-[#f1f5f9]">
              “Never left the stove after 9:15. Master never spoke harshly to me.”
            </p>
          </div>
          <div>
            <p className="font-mono text-[11px] text-[#64748b]">DESK BLOTTER</p>
            <p className="mt-0.5 text-[#a3b3c9]">
              Draft dismissal letter citing missing estate ledger folios.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between border-t archival-rule pt-3 text-xs text-[#a3b3c9]">
          <span>Countersigned at Courtyard Veranda</span>
          <span className="font-mono text-[11px] text-[#f5b841]">FILED</span>
        </div>
      </div>
    );
  }

  // Reusable archival document plate for V2 campaign exhibits (forensic, manifest, telemetry, dossier, ledger)
  const accentBg =
    item.visualType === 'doc_forensic'
      ? 'bg-[#171522]'
      : item.visualType === 'doc_telemetry'
        ? 'bg-[#0e1d28]'
        : item.visualType === 'doc_dossier'
          ? 'bg-[#171522]'
          : 'bg-[#17233a]';

  return (
    <div className={`flex flex-col justify-between p-5 sm:p-6 ${accentBg} ${aspectClass}`}>
      <div className="flex items-start justify-between gap-4 border-b archival-rule pb-3">
        <div>
          <p className="font-mono text-[11px] tracking-[0.14em] text-[#f5b841]">
            {item.documentHeader || item.category.toUpperCase()}
          </p>
          <p className="mt-0.5 font-serif text-lg text-[#f1f5f9]">
            {item.documentSubheader || item.name}
          </p>
        </div>
        <span className="font-mono text-xs text-[#64748b] tabular-nums">{item.catalogCode}</span>
      </div>

      <div className="my-auto space-y-2.5 py-4 font-mono text-xs tabular-nums">
        {item.details.slice(0, 4).map((row, idx) => (
          <div
            key={row.label}
            className={`flex items-center justify-between gap-3 ${
              idx < item.details.length - 1 ? 'border-b border-dashed archival-rule pb-1.5' : ''
            }`}
          >
            <span className="text-[#64748b]">{row.label}</span>
            <span className="text-right text-[#f1f5f9]">{row.value}</span>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-3 border-t archival-rule pt-3 text-xs text-[#a3b3c9]">
        <span className="truncate">{item.locationFound}</span>
        <span className="shrink-0 font-mono text-[11px] text-[#f5b841]">
          {item.documentBadge || 'VERIFIED'}
        </span>
      </div>
    </div>
  );
}
