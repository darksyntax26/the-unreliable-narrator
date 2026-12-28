import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, FileSearch, Loader2, RotateCcw, Send, X } from 'lucide-react';
import { audioEngine } from '../lib/audio';
import type { EvidenceId, EvidenceItem, InterrogationMessage, WitnessId, WitnessProfile } from '../types/game';
import { WitnessPortrait } from './WitnessPortrait';

interface InterrogationViewProps {
  witnesses: WitnessProfile[];
  evidence: EvidenceItem[];
  activeWitnessId: WitnessId;
  onSelectWitness: (id: WitnessId) => void;
  history: Record<WitnessId, InterrogationMessage[]>;
  unlockedQuestions?: Array<{ witnessId: WitnessId; question: string; sourceClueTitle: string }>;
  isAsking: boolean;
  retryTokens: number;
  isLocked: boolean;
  onAskQuestion: (witnessId: WitnessId, question: string, evidenceId?: EvidenceId) => Promise<boolean>;
  onRetryQuestion: (witnessId: WitnessId, question: string, evidenceId?: EvidenceId) => Promise<boolean>;
  onBack: () => void;
}

export function InterrogationView({
  witnesses,
  evidence,
  activeWitnessId,
  onSelectWitness,
  history,
  unlockedQuestions = [],
  isAsking,
  retryTokens,
  isLocked,
  onAskQuestion,
  onRetryQuestion,
  onBack,
}: InterrogationViewProps) {
  const [question, setQuestion] = useState('');
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<EvidenceId | ''>('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const activeWitness = witnesses.find((w) => w.id === activeWitnessId) ?? witnesses[0];
  const messages = history[activeWitness.id] ?? [];
  const selectedExhibit = selectedEvidenceId
    ? evidence.find((e) => e.id === selectedEvidenceId)
    : undefined;

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length, isAsking]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    const fallbackConfront = selectedExhibit
      ? `Can you explain ${selectedExhibit.catalogCode} (${selectedExhibit.name})?`
      : '';
    const finalQuestion = trimmed.length >= 3 ? trimmed : fallbackConfront;
    if (!finalQuestion || isAsking) return;
    audioEngine.playSfx(selectedExhibit ? 'evidence' : 'click');
    const ok = await onAskQuestion(
      activeWitness.id,
      finalQuestion,
      selectedEvidenceId || undefined,
    );
    if (ok) {
      setQuestion('');
      setSelectedEvidenceId('');
      setPickerOpen(false);
    }
  };

  const handleSuggested = async (prompt: string) => {
    if (isAsking) return;
    audioEngine.playSfx('click');
    const ok = await onAskQuestion(
      activeWitness.id,
      prompt,
      selectedEvidenceId || undefined,
    );
    if (ok) {
      setQuestion('');
      setSelectedEvidenceId('');
      setPickerOpen(false);
    }
  };

  const handlePressWitness = async () => {
    const trimmed = question.trim();
    const fallbackPrompt = selectedExhibit
      ? `Explain what ${selectedExhibit.catalogCode} (${selectedExhibit.name}) proves about your account!`
      : activeWitness.suggestedQuestions[0] ?? 'Tell me the exact facts you are hiding.';
    const targetQuestion = trimmed.length >= 3 ? trimmed : fallbackPrompt;
    if (isAsking || retryTokens <= 0 || isLocked) return;
    audioEngine.playSfx('press');
    const ok = await onRetryQuestion(
      activeWitness.id,
      targetQuestion,
      selectedEvidenceId || undefined,
    );
    if (ok) {
      setQuestion('');
      setSelectedEvidenceId('');
      setPickerOpen(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 animate-fade-in">
      <div className="flex flex-col gap-4 border-b archival-rule pb-5 sm:flex-row sm:items-end sm:justify-between">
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
            Witness Interrogation
          </h1>
          <p className="mt-1 text-sm text-[#bdb2a0]">
            Ask freeform questions, confront witnesses directly with physical exhibits, or press under scrutiny.
          </p>
        </div>

        {/* Witness Selector Tabs */}
        <div
          className="flex flex-wrap gap-1 border archival-rule bg-[#151311] p-1"
          role="tablist"
          aria-label="Select witness"
        >
          {witnesses.map((w) => {
            const active = w.id === activeWitness.id;
            const shortLabel = w.name.split(' ')[0] === 'Inspector'
              ? 'Inspector Rao'
              : w.name.split(' ')[0] === 'Captain'
                ? 'Capt. Nair'
                : w.name.split(' ')[0] === 'Dr.'
                  ? `Dr. ${w.name.split(' ')[2] || w.name.split(' ')[1]}`
                  : w.name.split(' ')[0];
            return (
              <button
                key={w.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectWitness(w.id)}
                className={`px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#6e1d27] text-[#f5efe6]'
                    : 'text-[#bdb2a0] hover:bg-[#1f1b18] hover:text-[#f0eae0]'
                }`}
              >
                {shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-12 items-start">
        {/* Left: Witness Profile */}
        <aside className="lg:col-span-4 border archival-rule bg-[#151311]">
          <div className="overflow-hidden bg-[#100f0d]">
            <WitnessPortrait
              witness={activeWitness}
              className="aspect-square w-full object-cover object-top"
            />
          </div>

          <div className="p-5 sm:p-6">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c6a564]">
              {activeWitness.role}
            </p>
            <h2 className="mt-1 font-serif text-2xl font-semibold text-[#f0eae0]">
              {activeWitness.name}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#cfc6b8]">
              {activeWitness.shortBio}
            </p>

            <dl className="mt-5 space-y-3 border-t archival-rule pt-4 text-xs">
              <div>
                <dt className="text-[#8c8273]">Location During Event</dt>
                <dd className="mt-0.5 text-[#f0eae0]">{activeWitness.locationDuringCrime}</dd>
              </div>
              <div>
                <dt className="text-[#8c8273]">Demeanor</dt>
                <dd className="mt-0.5 text-[#bdb2a0]">{activeWitness.demeanor}</dd>
              </div>
            </dl>

            <div className="mt-5 border-t archival-rule pt-4">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#c6a564]">
                Suggested Inquiries
              </p>
              <div className="mt-2.5 space-y-2">
                {unlockedQuestions
                  .filter((uq) => uq.witnessId === activeWitness.id)
                  .map((uq) => (
                    <button
                      key={`clue-${uq.question}`}
                      type="button"
                      disabled={isAsking}
                      onClick={() => handleSuggested(uq.question)}
                      className="w-full border border-[#c6a564]/60 bg-[#221a11] px-3 py-2 text-left text-xs leading-snug text-[#f5efe6] hover:bg-[#2e2316] disabled:opacity-50 cursor-pointer"
                    >
                      <span className="block font-mono text-[9px] uppercase tracking-wider text-[#c6a564] mb-0.5">
                        Unlocked via {uq.sourceClueTitle}
                      </span>
                      {uq.question}
                    </button>
                  ))}
                {activeWitness.suggestedQuestions.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={isAsking}
                    onClick={() => handleSuggested(prompt)}
                    className="w-full border archival-rule bg-[#1b1815] px-3 py-2 text-left text-xs leading-snug text-[#e0d6c7] hover:border-[#c6a564]/50 hover:text-[#dbc28c] disabled:opacity-50 cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </aside>

        {/* Right: Interrogation Transcript */}
        <section
          className="lg:col-span-8 flex min-h-[560px] flex-col border archival-rule bg-[#151311]"
          aria-label={`Interrogation transcript with ${activeWitness.name}`}
        >
          <div className="flex items-center justify-between border-b archival-rule px-5 py-3.5 text-xs">
            <span className="font-mono text-[#c6a564]">
              INTERVIEW TRANSCRIPT · {activeWitness.name.toUpperCase()}
            </span>
            <span className="font-mono text-[#8c8273] tabular-nums">
              {(() => {
                const count = messages.filter((m) => m.sender === 'detective').length;
                return `${count} ${count === 1 ? 'exchange' : 'exchanges'} logged`;
              })()}
            </span>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto p-5 sm:p-6 max-h-[520px]">
            {messages.length === 0 ? (
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center">
                <p className="font-serif text-2xl italic text-[#dbc28c]">
                  {activeWitness.name} is seated across the table.
                </p>
                <p className="mt-2 max-w-md text-sm text-[#bdb2a0]">
                  Ask a direct question, click <span className="text-[#f0eae0]">Present Exhibit</span> to confront them with physical proof, or spend a Retry token to press harder.
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={msg.sender === 'detective' ? 'pl-8 sm:pl-16' : 'pr-4 sm:pr-12'}
                >
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#8c8273]">
                    <span className={msg.sender === 'detective' ? 'text-[#dbc28c]' : 'text-[#c6a564]'}>
                      {msg.sender === 'detective' ? 'You (Detective)' : activeWitness.name}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{msg.timestamp}</span>
                    {msg.confrontedEvidenceLabel && msg.sender === 'detective' && (
                      <span className="border border-[#c6a564]/45 bg-[#1e1811] px-1.5 py-0.5 font-mono text-[10px] text-[#dbc28c]">
                        EVIDENCE: {msg.confrontedEvidenceLabel.split('—')[0].trim()}
                      </span>
                    )}
                    {msg.pressured && (
                      <span className="border border-[#8a2835]/60 bg-[#231417] px-1.5 py-0.5 font-mono text-[10px] text-[#e39aa4]">
                        PRESSED
                      </span>
                    )}
                  </div>
                  <div
                    className={`mt-1.5 border px-4 py-3 text-sm leading-relaxed ${
                      msg.sender === 'detective'
                        ? msg.pressured
                          ? 'border-[#c6a564]/55 bg-[#241b12] text-[#f5efe6]'
                          : 'border-[#6e1d27]/60 bg-[#231417] text-[#f5efe6]'
                        : 'archival-rule bg-[#1b1815] text-[#f0eae0] font-serif text-[17px] leading-relaxed'
                    }`}
                  >
                    {msg.text}
                  </div>
                </div>
              ))
            )}

            {isAsking && (
              <div className="flex items-center gap-2.5 text-sm text-[#c6a564]">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{activeWitness.name} is considering your question…</span>
              </div>
            )}
            <div ref={transcriptEndRef} />
          </div>

          <form onSubmit={handleSubmit} className="border-t archival-rule bg-[#110f0d] p-4 sm:p-5 space-y-3">
            {/* Evidence Confrontation Picker */}
            {pickerOpen && (
              <div className="border border-[#c6a564]/45 bg-[#181410] p-3 animate-fade-in">
                <div className="flex items-center justify-between text-[11px] text-[#c6a564] mb-2">
                  <span className="font-mono uppercase tracking-wider">Present Exhibit During Question</span>
                  <button
                    type="button"
                    onClick={() => setPickerOpen(false)}
                    className="text-[#8c8273] hover:text-[#f0eae0] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {evidence.map((ev) => {
                    const active = selectedEvidenceId === ev.id;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => {
                          setSelectedEvidenceId(active ? '' : ev.id);
                          setPickerOpen(false);
                        }}
                        className={`flex items-center gap-2 border px-2.5 py-2 text-left text-xs cursor-pointer ${
                          active
                            ? 'border-[#c6a564] bg-[#241c12] text-[#f5efe6]'
                            : 'archival-rule bg-[#12100e] text-[#cfc6b8] hover:border-[#c6a564]/50'
                        }`}
                      >
                        <span className="font-mono text-[10px] text-[#c6a564] shrink-0">
                          {ev.catalogCode}
                        </span>
                        <span className="truncate">{ev.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedExhibit && (
              <div className="flex items-center justify-between gap-2 border border-[#c6a564]/50 bg-[#1d1710] px-3 py-2 text-xs text-[#dbc28c]">
                <span className="inline-flex items-center gap-2">
                  <FileSearch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Confronting with <span className="font-mono text-[#f5efe6]">{selectedExhibit.catalogCode}</span> — {selectedExhibit.name}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label="Remove confronted exhibit"
                  onClick={() => setSelectedEvidenceId('')}
                  className="text-[#bdb2a0] hover:text-[#f0eae0] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <label htmlFor="interrogation-input" className="sr-only">
              Ask {activeWitness.name} a question
            </label>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                disabled={isAsking}
                onClick={() => setPickerOpen((o) => !o)}
                className={`inline-flex items-center justify-center gap-1.5 border px-3.5 py-3 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedExhibit || pickerOpen
                    ? 'border-[#c6a564] bg-[#241c12] text-[#dbc28c]'
                    : 'archival-rule bg-[#191613] text-[#e0d6c7] hover:border-[#c6a564]/55'
                }`}
              >
                <FileSearch className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Present Exhibit</span>
              </button>

              <input
                id="interrogation-input"
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={320}
                disabled={isAsking}
                placeholder={
                  selectedExhibit
                    ? `Confront ${activeWitness.name} about ${selectedExhibit.catalogCode}…`
                    : `Ask ${activeWitness.name} a question…`
                }
                className="flex-1 border archival-rule bg-[#0e0d0c] px-4 py-3 text-sm text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564] disabled:opacity-60"
              />

              <button
                type="submit"
                disabled={isAsking || (!selectedExhibit && question.trim().length < 3)}
                className="inline-flex items-center justify-center gap-2 bg-[#6e1d27] px-5 py-3 text-xs font-medium uppercase tracking-wider text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Ask</span>
              </button>

              <button
                type="button"
                disabled={isAsking || retryTokens <= 0 || isLocked}
                onClick={handlePressWitness}
                title="Spend 1 Interrogation Retry token to press witness under scrutiny"
                className="inline-flex items-center justify-center gap-1.5 border border-[#c6a564]/55 bg-[#1e1911] px-4 py-3 text-xs font-medium text-[#dbc28c] hover:bg-[#c6a564]/15 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Press ({retryTokens})</span>
              </button>
            </div>
            <p className="text-[11px] text-[#8c8273]">
              Witnesses respond strictly within their own knowledge. Present exhibits to test contradictions or use Press for heightened scrutiny.
            </p>
          </form>
        </section>
      </div>
    </div>
  );
}
