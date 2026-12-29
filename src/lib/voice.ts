/**
 * Zero-dependency Web Speech API helper for optional Voice Interrogation.
 * Text-based gameplay remains fully functional when speech APIs or microphone permissions are unavailable.
 */

export type VoiceRecognitionState =
  | 'idle'
  | 'listening'
  | 'processing'
  | 'success'
  | 'error'
  | 'unsupported';

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return Boolean(getSpeechRecognitionCtor());
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function mapVoiceErrorMessage(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow mic access in your browser or continue typing below.';
    case 'audio-capture':
      return 'No microphone was detected. Connect a mic or continue typing your question.';
    case 'no-speech':
      return 'No speech was detected. Try speaking clearly closer to your microphone, or type your question.';
    case 'network':
      return 'Speech recognition network error. Text interrogation continues normally.';
    case 'aborted':
      return 'Listening stopped.';
    default:
      return 'Voice input could not complete. Continue typing your question below.';
  }
}

export interface VoiceSessionController {
  start(): boolean;
  stop(): void;
  abort(): void;
}

export function createVoiceInputController(callbacks: {
  lang?: string;
  onStateChange: (state: VoiceRecognitionState, message?: string) => void;
  onTranscript: (text: string, isFinal: boolean) => void;
}): VoiceSessionController {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    return {
      start() {
        callbacks.onStateChange(
          'unsupported',
          'Voice input is not supported in this browser. Continue typing your question normally.',
        );
        return false;
      },
      stop() {},
      abort() {},
    };
  }

  let recognition: SpeechRecognitionInstanceLike | null = null;
  let finalBuffer = '';
  let hadError = false;

  return {
    start() {
      if (recognition) {
        try {
          recognition.abort();
        } catch {
          // ignore
        }
        recognition = null;
      }
      finalBuffer = '';
      hadError = false;

      const instance = new Ctor();
      instance.lang = callbacks.lang ?? 'en-IN';
      instance.continuous = false;
      instance.interimResults = true;
      instance.maxAlternatives = 1;

      instance.onstart = () => {
        callbacks.onStateChange('listening', 'Listening… speak your question clearly.');
      };

      instance.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const chunk = result?.[0]?.transcript ?? '';
          if (result?.isFinal) {
            finalBuffer = `${finalBuffer} ${chunk}`.trim();
          } else {
            interim = `${interim} ${chunk}`.trim();
          }
        }
        const combined = `${finalBuffer} ${interim}`.trim();
        if (combined) {
          callbacks.onTranscript(combined.slice(0, 320), Boolean(finalBuffer && !interim));
        }
      };

      instance.onerror = (event) => {
        hadError = true;
        if (event.error === 'aborted') {
          callbacks.onStateChange('idle');
          return;
        }
        callbacks.onStateChange('error', mapVoiceErrorMessage(event.error));
      };

      instance.onend = () => {
        recognition = null;
        if (hadError) return;
        if (finalBuffer.trim()) {
          callbacks.onStateChange('success', 'Recognized question ready — review or edit before sending.');
        } else {
          callbacks.onStateChange('idle');
        }
      };

      recognition = instance;
      try {
        instance.start();
        callbacks.onStateChange('processing', 'Starting microphone…');
        return true;
      } catch {
        recognition = null;
        callbacks.onStateChange('error', 'Unable to start microphone input. Text interrogation remains ready.');
        return false;
      }
    },
    stop() {
      if (!recognition) return;
      callbacks.onStateChange('processing', 'Processing transcript…');
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    },
    abort() {
      if (!recognition) return;
      const current = recognition;
      recognition = null;
      try {
        current.abort();
      } catch {
        // ignore
      }
      callbacks.onStateChange('idle');
    },
  };
}

let activeSpeakingId: string | null = null;

function witnessPitchOffset(witnessId: string): number {
  let hash = 0;
  for (let i = 0; i < witnessId.length; i += 1) {
    hash = (hash * 31 + witnessId.charCodeAt(i)) % 100;
  }
  return 0.86 + (hash / 100) * 0.24;
}

export function speakWitnessReply(params: {
  messageId: string;
  witnessId: string;
  text: string;
  onStart?: () => void;
  onEnd?: () => void;
}): boolean {
  if (!isSpeechSynthesisSupported()) return false;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(params.text);
    utterance.rate = 0.94;
    utterance.pitch = witnessPitchOffset(params.witnessId);
    utterance.lang = 'en-IN';
    activeSpeakingId = params.messageId;
    utterance.onstart = () => params.onStart?.();
    utterance.onend = () => {
      if (activeSpeakingId === params.messageId) activeSpeakingId = null;
      params.onEnd?.();
    };
    utterance.onerror = () => {
      if (activeSpeakingId === params.messageId) activeSpeakingId = null;
      params.onEnd?.();
    };
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

export function stopWitnessSpeech(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    activeSpeakingId = null;
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}
