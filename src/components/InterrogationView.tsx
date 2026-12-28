import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Loader2, Send } from 'lucide-react';
import { ASSETS } from '../lib/assets';
import type { InterrogationMessage, WitnessId, WitnessProfile } from '../types/game';
import { SafeImage } from './SafeImage';

interface InterrogationViewProps {
  witnesses: WitnessProfile[];
  activeWitnessId: WitnessId;
  onSelectWitness: (id: WitnessId) => void;
  history: Record<WitnessId, InterrogationMessage[]>;
  isAsking: boolean;
  onAskQuestion: (witnessId: WitnessId, question: string) => Promise<boolean>;
  onBack: () => void;
}

export function InterrogationView({
  witnesses,
  activeWitnessId,
  onSelectWitness,
  history,
  isAsking,
  onAskQuestion,
  onBack,
}: InterrogationViewProps) {
  const [question, setQuestion] = useState('');
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const activeWitness = witnesses.find((w) => w.id === activeWitnessId) ?? witnesses[0];
  const messages = history[activeWitness.id] ?? [];

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length, isAsking]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || isAsking) return;
    const ok = await onAskQuestion(activeWitness.id, trimmed);
    if (ok) {
      setQuestion('');
    }
  };

  const handleSuggested = async (prompt: string) => {
    if (isAsking) return;
    const ok = await onAskQuestion(activeWitness.id, prompt);
    if (ok) {
      setQuestion('');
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
            Question each resident directly. Replies remain grounded in their established knowledge.
          </p>
        </div>

        {/* Witness Selector Tabs */}
        <div
          className="flex flex-wrap gap-1 rounded-sm border archival-rule bg-[#151311] p-1"
          role="tablist"
          aria-label="Select witness"
        >
          {witnesses.map((w) => {
            const active = w.id === activeWitness.id;
            return (
              <button
                key={w.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectWitness(w.id)}
                className={`rounded-sm px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#6e1d27] text-[#f5efe6]'
                    : 'text-[#bdb2a0] hover:bg-[#1f1b18] hover:text-[#f0eae0]'
                }`}
              >
                {w.name.split(' ')[0] === 'Inspector' ? 'Inspector Rao' : w.name.split(' ')[0]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-12 items-start">
        {/* Left: Witness Profile */}
        <aside className="lg:col-span-4 border archival-rule bg-[#151311]">
          <div className="overflow-hidden bg-[#100f0d]">
            <SafeImage
              src={ASSETS.witnesses[activeWitness.id]}
              alt={`Portrait of ${activeWitness.name}`}
              fallbackLabel={activeWitness.name}
              className="aspect-square w-full object-cover object-top"
            />
          </div>

          <div className="p-5 sm:p-6">
            <p className="font-mono text-[11px] tracking-[0.14em] text-[#c6a564]">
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
                <dt className="text-[#8c8273]">Location During Crime</dt>
                <dd className="mt-0.5 text-[#f0eae0]">{activeWitness.locationDuringCrime}</dd>
              </div>
              <div>
                <dt className="text-[#8c8273]">Demeanor</dt>
                <dd className="mt-0.5 text-[#bdb2a0]">{activeWitness.demeanor}</dd>
              </div>
            </dl>

            <div className="mt-5 border-t archival-rule pt-4">
              <p className="text-xs text-[#c6a564]">Suggested Lines of Inquiry</p>
              <div className="mt-2.5 space-y-2">
                {activeWitness.suggestedQuestions.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={isAsking}
                    onClick={() => handleSuggested(prompt)}
                    className="w-full rounded-sm border archival-rule bg-[#1b1815] px-3 py-2 text-left text-xs leading-snug text-[#e0d6c7] hover:border-[#c6a564]/50 hover:text-[#dbc28c] disabled:opacity-50 cursor-pointer"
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
          className="lg:col-span-8 flex min-h-[540px] flex-col border archival-rule bg-[#151311]"
          aria-label={`Interrogation transcript with ${activeWitness.name}`}
        >
          <div className="flex items-center justify-between border-b archival-rule px-5 py-3.5 text-xs">
            <span className="font-mono text-[#c6a564]">
              INTERVIEW TRANSCRIPT · {activeWitness.name.toUpperCase()}
            </span>
            <span className="font-mono text-[#8c8273] tabular-nums">
              {messages.filter((m) => m.sender === 'detective').length} questions logged
            </span>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto p-5 sm:p-6 max-h-[520px]">
            {messages.length === 0 ? (
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center">
                <p className="font-serif text-2xl italic text-[#dbc28c]">
                  {activeWitness.name} is seated across the table.
                </p>
                <p className="mt-2 max-w-md text-sm text-[#bdb2a0]">
                  Ask a direct question about timings, the wall clock, the weapon, or other residents—or select a suggested line of inquiry on the left.
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={msg.sender === 'detective' ? 'pl-8 sm:pl-16' : 'pr-4 sm:pr-12'}
                >
                  <div className="flex items-center gap-2 text-[11px] text-[#8c8273]">
                    <span className={msg.sender === 'detective' ? 'text-[#dbc28c]' : 'text-[#c6a564]'}>
                      {msg.sender === 'detective' ? 'You (Detective)' : activeWitness.name}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{msg.timestamp}</span>
                  </div>
                  <div
                    className={`mt-1.5 rounded-sm border px-4 py-3 text-sm leading-relaxed ${
                      msg.sender === 'detective'
                        ? 'border-[#6e1d27]/60 bg-[#231417] text-[#f5efe6]'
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

          <form onSubmit={handleSubmit} className="border-t archival-rule bg-[#12100e] p-4 sm:p-5">
            <label htmlFor="interrogation-input" className="sr-only">
              Ask {activeWitness.name} a question
            </label>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                id="interrogation-input"
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={320}
                disabled={isAsking}
                placeholder={`Ask ${activeWitness.name} about the night of October 14…`}
                className="flex-1 rounded-sm border archival-rule bg-[#0e0d0c] px-4 py-3 text-sm text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564] disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isAsking || question.trim().length < 3}
                className="inline-flex items-center justify-center gap-2 rounded-sm bg-[#6e1d27] px-5 py-3 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>Ask Question</span>
              </button>
            </div>
            <p className="mt-2 text-[11px] text-[#8c8273]">
              Follow-up questions preserve prior context during this session.
            </p>
          </form>
        </section>
      </div>
    </div>
  );
}
