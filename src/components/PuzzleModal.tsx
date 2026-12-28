import { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Check,
  HelpCircle,
  Loader2,
  Lock,
  Volume2,
  X,
} from 'lucide-react';
import { audioEngine } from '../lib/audio';
import type { PublicPuzzleInfo } from '../types/game';

interface PuzzleModalProps {
  puzzle: PublicPuzzleInfo;
  isSubmitting: boolean;
  feedbackError: string | null;
  onSubmit: (payload: {
    puzzleId: string;
    selection?: string[];
    orderedIds?: string[];
    choice?: string;
  }) => Promise<void>;
  onClose: () => void;
}

export function PuzzleModal({
  puzzle,
  isSubmitting,
  feedbackError,
  onSubmit,
  onClose,
}: PuzzleModalProps) {
  const [showHint, setShowHint] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [choice, setChoice] = useState<string>('');
  const [digits, setDigits] = useState<string>(() =>
    puzzle.passcodeLength ? '0'.repeat(puzzle.passcodeLength) : '',
  );
  const [ordered, setOrdered] = useState(() => puzzle.promptItems.map((i) => i.id));

  const itemById = new Map(puzzle.promptItems.map((i) => [i.id, i]));

  const toggleSelect = (id: string) => {
    audioEngine.playSfx('click');
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    audioEngine.playSfx('paper');
    setOrdered((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const handleDigitStep = (idx: number, delta: 1 | -1) => {
    audioEngine.playSfx('tick');
    setDigits((prev) => {
      const arr = prev.split('');
      const current = Number(arr[idx]) || 0;
      arr[idx] = String((current + delta + 10) % 10);
      return arr.join('');
    });
  };

  const handleVerify = async () => {
    if (puzzle.type === 'locked_container' && puzzle.passcodeLength) {
      await onSubmit({ puzzleId: puzzle.id, choice: digits });
    } else if (puzzle.type === 'locked_container' || puzzle.type === 'fingerprint_match') {
      await onSubmit({ puzzleId: puzzle.id, choice });
    } else if (puzzle.type === 'torn_document' || puzzle.type === 'timeline_order') {
      await onSubmit({ puzzleId: puzzle.id, orderedIds: ordered });
    } else {
      await onSubmit({ puzzleId: puzzle.id, selection: selectedIds });
    }
  };

  const playSegmentTone = (bars: number[] | undefined) => {
    audioEngine.unlockAndStartAmbience();
    const avg = bars && bars.length > 0 ? bars.reduce((a, b) => a + b, 0) / bars.length : 40;
    audioEngine.playSfx(avg > 65 ? 'press' : avg < 20 ? 'tock' : 'scan');
  };

  const canSubmit =
    puzzle.solved ||
    (puzzle.type === 'locked_container' && puzzle.passcodeLength
      ? digits.length === puzzle.passcodeLength
      : puzzle.type === 'locked_container' || puzzle.type === 'fingerprint_match'
        ? Boolean(choice)
        : puzzle.type === 'torn_document' || puzzle.type === 'timeline_order'
          ? ordered.length === puzzle.promptItems.length
          : selectedIds.length > 0);

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[#080706]/90 p-4 backdrop-blur-sm animate-fade-in overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="puzzle-modal-title"
    >
      <div className="my-auto w-full max-w-2xl border archival-rule bg-[#141210] p-6 sm:p-7 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b archival-rule pb-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#c6a564]">
              {puzzle.type.replace(/_/g, ' ')}
              {puzzle.requiredTool ? ` · ${puzzle.requiredTool.replace(/_/g, ' ')}` : ''}
            </p>
            <h2 id="puzzle-modal-title" className="mt-1 font-serif text-3xl font-semibold text-[#f0eae0]">
              {puzzle.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close analysis"
            className="p-1.5 text-[#bdb2a0] hover:text-[#f0eae0] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-[#cfc6b8]">{puzzle.objective}</p>

        {/* Solved State */}
        {puzzle.solved && (
          <div className="mt-5 border border-[#c6a564]/55 bg-[#1c1711] p-4 space-y-1.5 animate-fade-in">
            <p className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-[#dbc28c]">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Verified Deduction</span>
            </p>
            <p className="text-sm leading-relaxed text-[#f5efe6]">{puzzle.rewardMessage}</p>
          </div>
        )}

        {/* Puzzle Body */}
        {!puzzle.solved && (
          <div className="mt-5 space-y-4">
            {/* Mechanical Tumbler Lock */}
            {puzzle.type === 'locked_container' && puzzle.passcodeLength ? (
              <div className="flex flex-col items-center gap-4 border archival-rule bg-[#0e0c0b] py-7 px-4">
                <Lock className="h-5 w-5 text-[#c6a564]" aria-hidden="true" />
                {puzzle.passcodeLabel && (
                  <p className="font-mono text-[11px] text-[#bdb2a0]">{puzzle.passcodeLabel}</p>
                )}
                <div className="flex items-center gap-3">
                  {digits.split('').map((d, i) => (
                    <div key={i} className="flex flex-col items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`Increase digit ${i + 1}`}
                        onClick={() => handleDigitStep(i, 1)}
                        className="border archival-rule bg-[#1a1714] px-3 py-1 text-[#dbc28c] hover:border-[#c6a564] cursor-pointer"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <span className="flex h-14 w-12 items-center justify-center border border-[#c6a564]/55 bg-[#191512] font-mono text-2xl font-semibold text-[#f5efe6] tabular-nums">
                        {d}
                      </span>
                      <button
                        type="button"
                        aria-label={`Decrease digit ${i + 1}`}
                        onClick={() => handleDigitStep(i, -1)}
                        className="border archival-rule bg-[#1a1714] px-3 py-1 text-[#dbc28c] hover:border-[#c6a564] cursor-pointer"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Choice-based: Fingerprint Match or Container Key Selection */}
            {(puzzle.type === 'fingerprint_match' ||
              (puzzle.type === 'locked_container' && !puzzle.passcodeLength)) && (
              <div className="grid gap-3 sm:grid-cols-2">
                {puzzle.promptItems.map((item) => {
                  const active = choice === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        audioEngine.playSfx('click');
                        setChoice(item.id);
                      }}
                      className={`border p-4 text-left cursor-pointer ${
                        active
                          ? 'border-[#c6a564] bg-[#241c13] text-[#f5efe6]'
                          : 'archival-rule bg-[#100e0d] text-[#cfc6b8] hover:border-[#c6a564]/50'
                      }`}
                    >
                      <p className="font-mono text-[10px] uppercase tracking-wider text-[#c6a564]">
                        {item.meta || (puzzle.type === 'fingerprint_match' ? 'Ridge Sample' : 'Option')}
                      </p>
                      <p className="mt-1 font-serif text-xl font-medium text-[#f0eae0]">{item.label}</p>
                      {item.detail && (
                        <p className="mt-1.5 text-xs leading-relaxed text-[#bdb2a0]">{item.detail}</p>
                      )}
                      {item.bars && item.bars.length > 0 && (
                        <div className="mt-3 flex h-8 items-end gap-1" aria-hidden="true">
                          {item.bars.map((v, idx) => (
                            <span
                              key={idx}
                              className="flex-1 bg-[#c6a564]/55"
                              style={{ height: `${Math.max(12, Math.min(100, v))}%` }}
                            />
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Ordering: Torn Document & Timeline Order */}
            {(puzzle.type === 'torn_document' || puzzle.type === 'timeline_order') && (
              <ol className="space-y-2.5">
                {ordered.map((id, idx) => {
                  const item = itemById.get(id);
                  if (!item) return null;
                  return (
                    <li
                      key={id}
                      className="flex items-center justify-between gap-3 border archival-rule bg-[#100e0d] p-3.5"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <span className="font-mono text-xs text-[#c6a564] tabular-nums pt-0.5">
                          0{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#f0eae0]">{item.label}</p>
                          {(item.detail || item.meta) && (
                            <p className="mt-0.5 text-xs text-[#8c8273]">
                              {item.detail || item.meta}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          aria-label={`Move ${item.label} up`}
                          onClick={() => moveItem(idx, -1)}
                          className="border archival-rule bg-[#1a1714] p-1.5 text-[#dbc28c] hover:border-[#c6a564] disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === ordered.length - 1}
                          aria-label={`Move ${item.label} down`}
                          onClick={() => moveItem(idx, 1)}
                          className="border archival-rule bg-[#1a1714] p-1.5 text-[#dbc28c] hover:border-[#c6a564] disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {/* Multi-select: Record Diff, Photo Diff, Audio Signal */}
            {(puzzle.type === 'record_diff' ||
              puzzle.type === 'photo_diff' ||
              puzzle.type === 'audio_signal') && (
              <div className="space-y-2.5">
                {puzzle.promptItems.map((item) => {
                  const selected = selectedIds.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      className={`border p-3.5 transition-colors ${
                        selected
                          ? 'border-[#c6a564] bg-[#241c13]'
                          : 'archival-rule bg-[#100e0d] hover:border-[#c6a564]/45'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => toggleSelect(item.id)}
                          className="flex-1 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-[#c6a564]">
                              {item.meta || item.id.toUpperCase()}
                            </span>
                            {selected && (
                              <span className="bg-[#6e1d27] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#f5efe6]">
                                Flagged
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-sm font-medium text-[#f0eae0]">{item.label}</p>
                          {item.detail && (
                            <p className="mt-0.5 text-xs text-[#bdb2a0]">{item.detail}</p>
                          )}
                          {puzzle.type === 'audio_signal' && item.bars && (
                            <div className="mt-3 flex h-10 items-end gap-[3px]" aria-hidden="true">
                              {item.bars.map((v, i) => (
                                <span
                                  key={i}
                                  className={`flex-1 ${
                                    selected ? 'bg-[#dbc28c]' : 'bg-[#608c96]/70'
                                  }`}
                                  style={{ height: `${Math.max(8, Math.min(100, v))}%` }}
                                />
                              ))}
                            </div>
                          )}
                        </button>
                        {puzzle.type === 'audio_signal' && (
                          <button
                            type="button"
                            onClick={() => playSegmentTone(item.bars)}
                            aria-label={`Audition segment ${item.label}`}
                            className="shrink-0 border archival-rule bg-[#191613] p-2 text-[#dbc28c] hover:border-[#c6a564] cursor-pointer"
                          >
                            <Volume2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {feedbackError && !puzzle.solved && (
          <div className="mt-4 border border-[#8a2835] bg-[#261216] px-4 py-3 text-xs text-[#f0b9c0]">
            {feedbackError}
          </div>
        )}

        {showHint && !puzzle.solved && (
          <div className="mt-4 border border-[#c6a564]/45 bg-[#1b1610] px-4 py-3 text-xs text-[#ebd7b0]">
            <span className="font-mono uppercase text-[#c6a564] mr-2">Hint:</span>
            {puzzle.hint}
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t archival-rule pt-4">
          {!puzzle.solved ? (
            <button
              type="button"
              onClick={() => setShowHint((h) => !h)}
              className="inline-flex items-center gap-1.5 text-xs text-[#c6a564] hover:text-[#dbc28c] cursor-pointer"
            >
              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{showHint ? 'Hide Hint' : 'Show Subtle Hint'}</span>
            </button>
          ) : (
            <span className="text-xs text-[#8c8273]">Progress saved to your case profile.</span>
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="border archival-rule bg-[#1a1714] px-4 py-2 text-xs text-[#e0d6c7] hover:border-[#c6a564]/55 cursor-pointer"
            >
              {puzzle.solved ? 'Close' : 'Return'}
            </button>
            {!puzzle.solved && (
              <button
                type="button"
                disabled={!canSubmit || isSubmitting}
                onClick={() => void handleVerify()}
                className="inline-flex items-center gap-2 bg-[#6e1d27] px-5 py-2 text-xs font-medium uppercase tracking-wider text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-45 cursor-pointer"
              >
                {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Verify Analysis</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
