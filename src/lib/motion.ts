import { useEffect, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger, useGSAP);
}

export { gsap, ScrollTrigger, useGSAP };

export const MOTION_DURATION = {
  micro: 0.18,
  panel: 0.34,
  stamp: 0.46,
  reveal: 0.56,
  handoff: 0.42,
} as const;

export const MOTION_EASE = {
  micro: 'power2.out',
  panel: 'power3.out',
  stamp: 'back.out(1.4)',
  elasticSnap: 'elastic.out(1, 0.5)',
  springTilt: 'elastic.out(1, 0.4)',
  toggleSettle: 'back.out(1.6)',
  trailing: 'power2.out',
} as const;

/**
 * Subtle per-case atmospheric mood accents (border / light-pool tint only).
 * Never override semantic clue (amber), forensic (cyan), or suspect (crimson) roles.
 */
export const CASE_MOOD_ACCENT: Record<string, string> = {
  case_0427: '#e0a458',
  case_0428: '#60a5fa',
  case_0429: '#4ade80',
  case_0430: '#fb923c',
  case_0431: '#93c5fd',
  case_0432: '#22d3ee',
  case_0433: '#fb7185',
};

export function getCaseMoodAccent(caseId?: string | null): string {
  if (!caseId) return '#e0a458';
  return CASE_MOOD_ACCENT[caseId] ?? '#e0a458';
}

const REDUCED_MOTION_EVENT = 'un:reduced-motion-change';

export function getSystemReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function getDomReducedMotionOverride(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.dataset.reducedMotion === 'true';
}

export function syncReducedMotionAttr(override: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.reducedMotion = override ? 'true' : 'false';
  window.dispatchEvent(new CustomEvent(REDUCED_MOTION_EVENT, { detail: override }));
}

export function isMotionReduced(override?: boolean): boolean {
  if (override) return true;
  if (getDomReducedMotionOverride()) return true;
  return getSystemReducedMotion();
}

export function isFinePointer(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(pointer: fine)').matches;
}

export function useReducedMotion(explicitOverride?: boolean): boolean {
  const [reduced, setReduced] = useState<boolean>(() => isMotionReduced(explicitOverride));

  useEffect(() => {
    const update = () => setReduced(isMotionReduced(explicitOverride));
    update();
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    mq?.addEventListener?.('change', update);
    window.addEventListener(REDUCED_MOTION_EVENT, update);
    return () => {
      mq?.removeEventListener?.('change', update);
      window.removeEventListener(REDUCED_MOTION_EVENT, update);
    };
  }, [explicitOverride]);

  return reduced;
}

export function useFinePointer(): boolean {
  const [fine, setFine] = useState<boolean>(() => isFinePointer());

  useEffect(() => {
    const update = () => setFine(isFinePointer());
    update();
    const mq = window.matchMedia?.('(pointer: fine)');
    mq?.addEventListener?.('change', update);
    return () => mq?.removeEventListener?.('change', update);
  }, []);

  return fine;
}

export function failOpenReveal(el: HTMLElement | null): void {
  if (!el) return;
  el.style.opacity = '1';
  el.style.clipPath = 'none';
  el.style.transform = '';
}
