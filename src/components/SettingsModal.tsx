import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Film, Mic, MicOff, Settings, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import { audioEngine, type AudioSettings } from '../lib/audio';

interface SettingsModalProps {
  voiceOverEnabled: boolean;
  reducedMotionOverride: boolean;
  onToggleVoiceOver: (next: boolean) => void;
  onToggleReducedMotion: (next: boolean) => void;
  onReplayMainIntro: () => void;
  onClose: () => void;
}

export function SettingsModal({
  voiceOverEnabled,
  reducedMotionOverride,
  onToggleVoiceOver,
  onToggleReducedMotion,
  onReplayMainIntro,
  onClose,
}: SettingsModalProps) {
  const [audio, setAudio] = useState<AudioSettings>(() => audioEngine.getSettings());

  const handleMuteToggle = () => {
    const nextMuted = !audio.muted;
    if (!nextMuted) audioEngine.unlockAndStartAmbience();
    setAudio(audioEngine.setMuted(nextMuted));
  };

  const handleVolume = (value: number) => {
    audioEngine.unlockAndStartAmbience();
    const updated = audioEngine.setVolume(value);
    setAudio(updated);
    if (value > 0 && updated.muted) {
      setAudio(audioEngine.setMuted(false));
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-[#080706]/86 p-4 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div className="w-full max-w-md border archival-rule bg-[#141210] p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b archival-rule pb-4">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-[#c6a564]" aria-hidden="true" />
            <h2 id="settings-modal-title" className="font-serif text-2xl font-semibold text-[#f0eae0]">
              Settings &amp; Accessibility
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 text-[#bdb2a0] hover:text-[#f0eae0] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-5 text-sm">
          {/* Audio Volume & Mute */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs uppercase tracking-[0.14em] text-[#c6a564] font-mono">
                Ambience &amp; Soundscapes
              </span>
              <button
                type="button"
                onClick={handleMuteToggle}
                className="inline-flex items-center gap-1.5 border archival-rule bg-[#1a1714] px-2.5 py-1 text-xs text-[#dbc28c] hover:border-[#c6a564]/65 cursor-pointer"
              >
                {audio.muted || audio.volume === 0 ? (
                  <>
                    <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Muted</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{Math.round(audio.volume * 100)}%</span>
                  </>
                )}
              </button>
            </div>
            <input
              type="range"
              aria-label="Master audio volume"
              min={0}
              max={1}
              step={0.05}
              value={audio.muted ? 0 : audio.volume}
              onChange={(e) => handleVolume(Number(e.target.value))}
              className="w-full accent-[#c6a564] cursor-pointer"
            />
          </div>

          {/* Voice-Over Toggle */}
          <div className="flex items-center justify-between gap-4 border-t archival-rule pt-4">
            <div>
              <p className="inline-flex items-center gap-1.5 font-medium text-[#f0eae0]">
                {voiceOverEnabled ? (
                  <Mic className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
                ) : (
                  <MicOff className="h-3.5 w-3.5 text-[#8c8273]" aria-hidden="true" />
                )}
                <span>Narrator Voice-Over</span>
              </p>
              <p className="mt-0.5 text-xs text-[#8c8273]">
                Browser speech synthesis during openings (after sound is enabled).
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Narrator Voice-Over"
              aria-checked={voiceOverEnabled}
              onClick={() => {
                if (voiceOverEnabled) audioEngine.stopNarration();
                onToggleVoiceOver(!voiceOverEnabled);
              }}
              className={`border px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider cursor-pointer ${
                voiceOverEnabled
                  ? 'border-[#c6a564] bg-[#241b12] text-[#dbc28c]'
                  : 'archival-rule bg-[#191613] text-[#8c8273]'
              }`}
            >
              {voiceOverEnabled ? 'On' : 'Off'}
            </button>
          </div>

          {/* Reduced Motion Toggle */}
          <div className="flex items-center justify-between gap-4 border-t archival-rule pt-4">
            <div>
              <p className="inline-flex items-center gap-1.5 font-medium text-[#f0eae0]">
                <Sparkles className="h-3.5 w-3.5 text-[#c6a564]" aria-hidden="true" />
                <span>Reduced Motion</span>
              </p>
              <p className="mt-0.5 text-xs text-[#8c8273]">
                Disable cinematic camera pans and jump straight to still frames.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Reduced Motion"
              aria-checked={reducedMotionOverride}
              onClick={() => onToggleReducedMotion(!reducedMotionOverride)}
              className={`border px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider cursor-pointer ${
                reducedMotionOverride
                  ? 'border-[#c6a564] bg-[#241b12] text-[#dbc28c]'
                  : 'archival-rule bg-[#191613] text-[#8c8273]'
              }`}
            >
              {reducedMotionOverride ? 'On' : 'Off'}
            </button>
          </div>

          {/* Replay Main Opening */}
          <div className="border-t archival-rule pt-4">
            <button
              type="button"
              onClick={() => {
                audioEngine.stopNarration();
                onClose();
                onReplayMainIntro();
              }}
              className="flex w-full items-center justify-center gap-2 border border-[#c6a564]/55 bg-[#1e1812] px-4 py-2.5 text-xs font-medium uppercase tracking-[0.1em] text-[#dbc28c] hover:bg-[#c6a564]/15 cursor-pointer"
            >
              <Film className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Replay Main Opening Sequence</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
