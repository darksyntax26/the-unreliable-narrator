import type { CompletedCaseSummary } from '../types/game';

const PREFS_KEY = 'unreliable_narrator_prefs_v1';

export interface StoredPreferences {
  bestScore: number;
  casesCompleted: number;
  history: CompletedCaseSummary[];
  notesDraft: string;
  skipIntroOnReturn: boolean;
  hasCompletedMainIntro: boolean;
  voiceOverEnabled: boolean;
  reducedMotionOverride: boolean;
}

const DEFAULT_PREFS: StoredPreferences = {
  bestScore: 0,
  casesCompleted: 0,
  history: [],
  notesDraft: '',
  skipIntroOnReturn: false,
  hasCompletedMainIntro: false,
  voiceOverEnabled: true,
  reducedMotionOverride: false,
};

/**
 * localStorage is used strictly for non-sensitive UI preferences (skip intro, audio,
 * voice-over, reduced-motion), scratchpad notes, and display score history. Progression
 * tokens, unlocks, XP, achievements, and secret ledgers are strictly server-authoritative.
 */
export function loadPreferences(): StoredPreferences {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<StoredPreferences>;
    return {
      bestScore: typeof parsed.bestScore === 'number' ? parsed.bestScore : 0,
      casesCompleted: typeof parsed.casesCompleted === 'number' ? parsed.casesCompleted : 0,
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, 10) : [],
      notesDraft: typeof parsed.notesDraft === 'string' ? parsed.notesDraft : '',
      skipIntroOnReturn: Boolean(parsed.skipIntroOnReturn),
      hasCompletedMainIntro: Boolean(parsed.hasCompletedMainIntro),
      voiceOverEnabled: parsed.voiceOverEnabled !== false,
      reducedMotionOverride: Boolean(parsed.reducedMotionOverride),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function updatePreferences(patch: Partial<StoredPreferences>): StoredPreferences {
  const current = loadPreferences();
  const next: StoredPreferences = { ...current, ...patch };
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function saveNotesDraft(notesDraft: string): void {
  try {
    const current = loadPreferences();
    window.localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        ...current,
        notesDraft: notesDraft.slice(0, 4000),
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function saveSkipIntroPreference(skipIntroOnReturn: boolean): StoredPreferences {
  const current = loadPreferences();
  const next: StoredPreferences = { ...current, skipIntroOnReturn };
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function recordCompletedCase(summary: CompletedCaseSummary): StoredPreferences {
  const current = loadPreferences();
  const next: StoredPreferences = {
    ...current,
    bestScore: Math.max(current.bestScore, summary.score),
    casesCompleted: current.casesCompleted + 1,
    history: [summary, ...current.history].slice(0, 10),
  };
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}
