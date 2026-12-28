import { useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { audioEngine, type AudioSettings } from '../lib/audio';

interface AudioControlsProps {
  compact?: boolean;
}

export function AudioControls({ compact = false }: AudioControlsProps) {
  const [settings, setSettings] = useState<AudioSettings>(() => audioEngine.getSettings());
  const [open, setOpen] = useState(false);

  const toggleMute = () => {
    const nextMuted = !settings.muted;
    if (!nextMuted) {
      audioEngine.unlockAndStartAmbience();
    }
    const next = audioEngine.setMuted(nextMuted);
    setSettings(next);
  };

  const handleVolumeChange = (value: number) => {
    audioEngine.unlockAndStartAmbience();
    const next = audioEngine.setVolume(value);
    setSettings(next);
    if (value > 0 && next.muted) {
      setSettings(audioEngine.setMuted(false));
    }
  };

  return (
    <div className="relative flex items-center gap-1.5">
      <button
        type="button"
        onClick={toggleMute}
        aria-label={settings.muted ? 'Unmute audio' : 'Mute audio'}
        className="inline-flex h-9 w-9 items-center justify-center rounded-sm border archival-rule bg-[#151311]/90 text-[#dbc28c] hover:border-[#c6a564]/60 cursor-pointer"
      >
        {settings.muted || settings.volume === 0 ? (
          <VolumeX className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Volume2 className="h-4 w-4" aria-hidden="true" />
        )}
      </button>

      {!compact && (
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          aria-label="Adjust audio volume"
          className="hidden sm:inline-flex h-9 items-center rounded-sm border archival-rule bg-[#151311]/90 px-2.5 font-mono text-[11px] text-[#bdb2a0] hover:border-[#c6a564]/60 hover:text-[#f0eae0] tabular-nums cursor-pointer"
        >
          {settings.muted ? 'OFF' : `${Math.round(settings.volume * 100)}%`}
        </button>
      )}

      {open && (
        <div className="absolute right-0 top-11 z-50 w-44 rounded-sm border archival-rule bg-[#151311] p-3 shadow-xl">
          <label htmlFor="audio-volume-slider" className="flex justify-between text-[11px] text-[#c6a564]">
            <span>Ambience &amp; SFX</span>
            <span className="font-mono tabular-nums">
              {settings.muted ? 'Muted' : `${Math.round(settings.volume * 100)}%`}
            </span>
          </label>
          <input
            id="audio-volume-slider"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.muted ? 0 : settings.volume}
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
            className="mt-2 w-full accent-[#c6a564] cursor-pointer"
          />
        </div>
      )}
    </div>
  );
}
