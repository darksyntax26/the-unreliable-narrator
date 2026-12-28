import {
  Camera,
  FileSearch,
  Fingerprint,
  Flashlight,
  Search,
  Waves,
  X,
} from 'lucide-react';
import { audioEngine } from '../lib/audio';
import type { DetectiveToolId } from '../types/game';

export const TOOL_META: Record<
  DetectiveToolId,
  { label: string; short: string; usage: string; Icon: typeof Search }
> = {
  magnifying_glass: {
    label: 'Magnifying Glass',
    short: 'Magnify',
    usage: 'Reveal micro-details on dials, blades, and ink.',
    Icon: Search,
  },
  evidence_camera: {
    label: 'Evidence Camera',
    short: 'Camera',
    usage: 'Photograph and archive discovered objects into your dossier.',
    Icon: Camera,
  },
  document_analysis: {
    label: 'Document Lab',
    short: 'Doc Lab',
    usage: 'Compare stamps, forged dates, and altered ledgers.',
    Icon: FileSearch,
  },
  uv_flashlight: {
    label: 'UV Flashlight',
    short: 'UV Light',
    usage: 'Sweep dark surfaces to reveal hidden chemical markings.',
    Icon: Flashlight,
  },
  fingerprint_analysis: {
    label: 'Fingerprint Kit',
    short: 'Prints',
    usage: 'Lift latent ridges and cross-match suspect records.',
    Icon: Fingerprint,
  },
  audio_analysis: {
    label: 'Signal Analyzer',
    short: 'Audio Lab',
    usage: 'Inspect magnetic tape splices and timestamp anomalies.',
    Icon: Waves,
  },
};

interface DetectiveToolbeltProps {
  availableTools: DetectiveToolId[];
  activeTool: DetectiveToolId | null;
  onSelectTool: (tool: DetectiveToolId | null) => void;
}

export function DetectiveToolbelt({
  availableTools,
  activeTool,
  onSelectTool,
}: DetectiveToolbeltProps) {
  if (availableTools.length === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-2 border archival-rule bg-[#12100e] px-3 py-2.5"
      role="toolbar"
      aria-label="Detective tools"
    >
      <span className="mr-1 font-mono text-[10px] uppercase tracking-[0.18em] text-[#8c8273]">
        Tools
      </span>

      {availableTools.map((toolId, idx) => {
        const meta = TOOL_META[toolId];
        const Icon = meta.Icon;
        const active = activeTool === toolId;
        return (
          <button
            key={toolId}
            type="button"
            title={`${meta.label} (${idx + 1}) — ${meta.usage}`}
            onClick={() => {
              audioEngine.playSfx(toolId === 'uv_flashlight' ? 'scan' : 'click');
              onSelectTool(active ? null : toolId);
            }}
            className={`inline-flex items-center gap-1.5 border px-3 py-1.5 text-xs font-medium cursor-pointer ${
              active
                ? toolId === 'uv_flashlight'
                  ? 'border-[#8d9be6] bg-[#181c33] text-[#c7d0ff]'
                  : 'border-[#c6a564] bg-[#261d12] text-[#f5efe6]'
                : 'archival-rule bg-[#181513] text-[#cfc6b8] hover:border-[#c6a564]/55 hover:text-[#dbc28c]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{meta.short}</span>
            <span className="hidden sm:inline font-mono text-[9px] opacity-60">{idx + 1}</span>
          </button>
        );
      })}

      {activeTool && (
        <button
          type="button"
          onClick={() => onSelectTool(null)}
          aria-label="Unequip active tool"
          className="ml-auto inline-flex items-center gap-1 text-[11px] text-[#8c8273] hover:text-[#f0eae0] cursor-pointer"
        >
          <X className="h-3 w-3" aria-hidden="true" />
          <span className="hidden sm:inline">Clear</span>
        </button>
      )}
    </div>
  );
}
