import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Flag, Loader2, LogOut, Radio, Send, Users, X } from 'lucide-react';
import { ApiClientError, roomApi } from '../lib/api';
import type {
  CoopRoomSnapshot,
  StatementId,
  WitnessProfile,
} from '../types/game';

interface CoopRoomModalProps {
  sessionId: string | null;
  caseNumber: string | null;
  witnesses: WitnessProfile[];
  defaultDisplayName?: string;
  onClose: () => void;
}

const STATEMENTS: StatementId[] = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];

export function CoopRoomModal({
  sessionId,
  caseNumber,
  witnesses,
  defaultDisplayName,
  onClose,
}: CoopRoomModalProps) {
  const [displayName, setDisplayName] = useState(defaultDisplayName ?? '');
  const [joinCode, setJoinCode] = useState('');
  const [room, setRoom] = useState<CoopRoomSnapshot | null>(null);
  const [sseStatus, setSseStatus] = useState<'offline' | 'live' | 'reconnecting'>('offline');
  const [notesDraft, setNotesDraft] = useState('');
  const [askText, setAskText] = useState('');
  const [selectedWitnessId, setSelectedWitnessId] = useState(witnesses[0]?.id ?? 'priya');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    if (!room?.roomCode) {
      setSseStatus('offline');
      return;
    }

    const es = new EventSource(`/api/rooms/${encodeURIComponent(room.roomCode)}/events`);
    eventSourceRef.current = es;

    es.onopen = () => setSseStatus('live');
    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data) as { type?: string; room?: CoopRoomSnapshot };
        if (parsed.type === 'snapshot' && parsed.room) {
          setRoom(parsed.room);
          setNotesDraft(parsed.room.sharedNotes);
        }
      } catch {
        // ignore malformed heartbeat
      }
    };
    es.onerror = () => setSseStatus('reconnecting');

    return () => {
      es.close();
      eventSourceRef.current = null;
    };
  }, [room?.roomCode]);

  const handleCreate = async () => {
    if (!sessionId) {
      setError('Start a campaign case first before opening a private co-op room.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await roomApi.createRoom(sessionId, displayName.trim() || undefined);
      setRoom(res.room);
      setNotesDraft(res.room.sharedNotes);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create room.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoin = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length !== 6) {
      setError('Enter a valid 6-character room code.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await roomApi.joinRoom(cleaned, displayName.trim() || undefined);
      setRoom(res.room);
      setNotesDraft(res.room.sharedNotes);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to join room.');
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async (patch: { sharedFlags?: StatementId[]; sharedNotes?: string }) => {
    if (!room) return;
    setBusy(true);
    setError(null);
    try {
      const res = await roomApi.syncRoom(room.roomCode, {
        expectedVersion: room.version,
        ...patch,
      });
      setRoom(res.room);
      setNotesDraft(res.room.sharedNotes);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        const refreshed = await roomApi.getRoom(room.roomCode).catch(() => null);
        if (refreshed) {
          setRoom(refreshed.room);
          setNotesDraft(refreshed.room.sharedNotes);
        }
        setError('Another investigator updated the board first. Latest shared state loaded.');
      } else {
        setError(err instanceof ApiClientError ? err.message : 'Unable to sync changes.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSharedFlag = (stmtId: StatementId) => {
    if (!room) return;
    const exists = room.sharedFlags.includes(stmtId);
    const next = exists
      ? room.sharedFlags.filter((id) => id !== stmtId)
      : room.sharedFlags.length < 3
        ? [...room.sharedFlags, stmtId]
        : room.sharedFlags;
    void handleSync({ sharedFlags: next });
  };

  const handleAsk = async (e: FormEvent) => {
    e.preventDefault();
    if (!room || askText.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const res = await roomApi.askInRoom(room.roomCode, {
        witnessId: selectedWitnessId,
        question: askText.trim(),
      });
      setRoom(res.room);
      setAskText('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to ask witness.');
    } finally {
      setBusy(false);
    }
  };

  const handleLeave = async () => {
    if (!room) return;
    eventSourceRef.current?.close();
    await roomApi.leaveRoom(room.roomCode).catch(() => {});
    setRoom(null);
    setSseStatus('offline');
  };

  const handleCopyCode = () => {
    if (!room) return;
    void navigator.clipboard?.writeText(room.roomCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[96] flex items-center justify-center bg-[#080706]/88 p-4 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="coop-room-title"
    >
      <div className="w-full max-w-2xl max-h-[88vh] overflow-y-auto border archival-rule bg-[#141210] p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b archival-rule pb-4">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#c6a564]" aria-hidden="true" />
            <h2 id="coop-room-title" className="font-serif text-2xl font-semibold text-[#f0eae0]">
              Private Co-op Room
            </h2>
            {room && (
              <span
                className={`ml-2 inline-flex items-center gap-1 border px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider ${
                  sseStatus === 'live'
                    ? 'border-[#5d7d6e] bg-[#14201b] text-[#a7d2be]'
                    : sseStatus === 'reconnecting'
                      ? 'border-[#c6a564]/60 bg-[#211a10] text-[#ebd29a]'
                      : 'archival-rule text-[#8c8273]'
                }`}
              >
                <Radio className="h-2.5 w-2.5" aria-hidden="true" />
                {sseStatus}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close co-op room"
            className="p-1.5 text-[#bdb2a0] hover:text-[#f0eae0] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <p className="mt-4 border border-[#8a2835]/60 bg-[#231417] px-3 py-2 text-xs text-[#efa2ad]">
            {error}
          </p>
        )}

        {!room ? (
          <div className="mt-5 space-y-6 text-sm">
            <div>
              <label htmlFor="coop-name" className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#c6a564]">
                Display Name in Room
              </label>
              <input
                id="coop-name"
                type="text"
                maxLength={40}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Lead Investigator"
                className="mt-1.5 w-full border archival-rule bg-[#0e0d0c] px-3 py-2.5 text-sm text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564]"
              />
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              <div className="border archival-rule bg-[#181512] p-4 space-y-3">
                <p className="font-serif text-xl text-[#f0eae0]">Host Private Room</p>
                <p className="text-xs leading-relaxed text-[#bdb2a0]">
                  {sessionId && caseNumber
                    ? `Generate a secure 6-character code for Case ${caseNumber} (up to 4 investigators).`
                    : 'Open any case first to host a private room bound to that dossier.'}
                </p>
                <button
                  type="button"
                  disabled={busy || !sessionId}
                  onClick={() => void handleCreate()}
                  className="w-full bg-[#6e1d27] px-4 py-2.5 text-xs font-medium uppercase tracking-wider text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-45 cursor-pointer"
                >
                  {busy ? 'Creating…' : 'Create Private Room'}
                </button>
              </div>

              <form onSubmit={handleJoin} className="border archival-rule bg-[#181512] p-4 space-y-3">
                <p className="font-serif text-xl text-[#f0eae0]">Join by Code</p>
                <input
                  type="text"
                  maxLength={6}
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="ABC234"
                  aria-label="Room code"
                  className="w-full border archival-rule bg-[#0e0d0c] px-3 py-2 font-mono text-sm uppercase tracking-[0.2em] text-[#dbc28c] placeholder:text-[#6f6659] focus:border-[#c6a564]"
                />
                <button
                  type="submit"
                  disabled={busy || joinCode.trim().length !== 6}
                  className="w-full border border-[#c6a564]/60 bg-[#1e1812] px-4 py-2.5 text-xs font-medium uppercase tracking-wider text-[#dbc28c] hover:bg-[#c6a564]/15 disabled:opacity-45 cursor-pointer"
                >
                  {busy ? 'Joining…' : 'Join Room'}
                </button>
              </form>
            </div>
            <p className="text-[11px] text-[#8c8273]">
              Real-time updates stream directly over Server-Sent Events (local / single-instance server). Room state is protected by membership checks and optimistic concurrency versioning.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            {/* Header code & members */}
            <div className="flex flex-wrap items-center justify-between gap-3 border archival-rule bg-[#181512] p-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#8c8273]">
                  Case {room.caseNumber} · Version {room.version}
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <span className="font-mono text-2xl font-semibold tracking-[0.22em] text-[#dbc28c]">
                    {room.roomCode}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="inline-flex items-center gap-1 border archival-rule bg-[#110f0d] px-2 py-1 text-[10px] text-[#e0d6c7] hover:border-[#c6a564] cursor-pointer"
                  >
                    {copied ? <Check className="h-3 w-3 text-[#a7d2be]" /> : <Copy className="h-3 w-3" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleLeave()}
                className="inline-flex items-center gap-1.5 border archival-rule px-3 py-1.5 text-xs text-[#bdb2a0] hover:text-[#f0eae0] cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Leave</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              {room.members.map((m, i) => (
                <span
                  key={`${m.displayName}-${i}`}
                  className="inline-flex items-center gap-2 border archival-rule bg-[#191613] px-2.5 py-1"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${m.connected ? 'bg-[#6fb596]' : 'bg-[#6f6659]'}`}
                    aria-hidden="true"
                  />
                  <span className="text-[#f0eae0]">{m.displayName}</span>
                  <span className="font-mono text-[9px] uppercase text-[#8c8273]">
                    {m.role}{m.isYou ? ' · you' : ''}
                  </span>
                </span>
              ))}
            </div>

            {/* Shared flags */}
            <div className="space-y-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#c6a564]">
                Shared Suspected Lies ({room.sharedFlags.length}/3)
              </p>
              <div className="flex flex-wrap gap-1.5">
                {STATEMENTS.map((stmtId) => {
                  const active = room.sharedFlags.includes(stmtId);
                  return (
                    <button
                      key={stmtId}
                      type="button"
                      disabled={busy}
                      onClick={() => handleToggleSharedFlag(stmtId)}
                      className={`inline-flex items-center gap-1 border px-3 py-1.5 font-mono text-xs cursor-pointer ${
                        active
                          ? 'border-[#8a2835] bg-[#6e1d27] text-[#f5efe6]'
                          : 'archival-rule bg-[#181512] text-[#bdb2a0] hover:border-[#c6a564]/60'
                      }`}
                    >
                      <Flag className="h-3 w-3" aria-hidden="true" />
                      <span>{stmtId}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Shared deduction notes */}
            <div className="space-y-2">
              <label htmlFor="coop-notes" className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[#c6a564]">
                Shared Case Notes
              </label>
              <textarea
                id="coop-notes"
                rows={3}
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                maxLength={1200}
                placeholder="Share contradictions, timestamps, and deduction theories…"
                className="w-full border archival-rule bg-[#0e0d0c] p-3 text-xs text-[#f0eae0] placeholder:text-[#6f6659] focus:border-[#c6a564]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSync({ sharedNotes: notesDraft })}
                className="inline-flex items-center gap-1.5 border border-[#c6a564]/55 bg-[#1e1812] px-3.5 py-1.5 text-xs text-[#dbc28c] hover:bg-[#c6a564]/15 cursor-pointer"
              >
                {busy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                <span>Sync Notes</span>
              </button>
            </div>

            {/* Collaborative interrogation */}
            {witnesses.length > 0 && (
              <form onSubmit={handleAsk} className="space-y-2 border-t archival-rule pt-4">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#c6a564]">
                  Collaborative Witness Inquiry
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <select
                    value={selectedWitnessId}
                    onChange={(e) => setSelectedWitnessId(e.target.value)}
                    aria-label="Select witness"
                    className="border archival-rule bg-[#0e0d0c] px-3 py-2 text-xs text-[#f0eae0]"
                  >
                    {witnesses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={askText}
                    onChange={(e) => setAskText(e.target.value)}
                    placeholder="Ask together in this room…"
                    className="flex-1 border archival-rule bg-[#0e0d0c] px-3 py-2 text-xs text-[#f0eae0] placeholder:text-[#6f6659]"
                  />
                  <button
                    type="submit"
                    disabled={busy || askText.trim().length < 3}
                    className="inline-flex items-center justify-center gap-1.5 bg-[#6e1d27] px-4 py-2 text-xs text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-45 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Ask</span>
                  </button>
                </div>
                {room.recentTranscript.length > 0 && (
                  <ul className="mt-2 max-h-36 overflow-y-auto space-y-1.5 border archival-rule bg-[#100e0c] p-3 text-xs">
                    {room.recentTranscript.slice(-6).map((m) => (
                      <li key={m.id}>
                        <span className="font-mono text-[#c6a564] mr-1.5">
                          {m.sender === 'detective' ? 'Team:' : `${m.witnessId}:`}
                        </span>
                        <span className="text-[#e0d6c7]">{m.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </form>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
