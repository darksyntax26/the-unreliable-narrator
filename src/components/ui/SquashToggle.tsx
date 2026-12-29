import { useEffect, useRef } from 'react';
import { gsap, MOTION_EASE, useGSAP, useReducedMotion } from '../../lib/motion';

interface SquashToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  id?: string;
  accent?: 'cyan' | 'amber';
  className?: string;
}

const TRAVEL_PX = 22;

/**
 * Tactile pill switch with three-stage GSAP squash-and-stretch physics:
 *   0-110ms: launch stretch (scaleX 1.42, scaleY 0.76) anchored toward travel edge
 * 110-210ms: landing squash (scaleX 0.88, scaleY 1.12)
 * 210-310ms: elastic settle back to circle (back.out(1.6))
 */
export function SquashToggle({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  id,
  accent = 'cyan',
  className = '',
}: SquashToggleProps) {
  const trackRef = useRef<HTMLButtonElement | null>(null);
  const knobRef = useRef<HTMLSpanElement | null>(null);
  const prevCheckedRef = useRef<boolean>(checked);
  const isFirstMountRef = useRef<boolean>(true);
  const reduced = useReducedMotion();

  const { contextSafe } = useGSAP(() => {
    const knob = knobRef.current;
    if (!knob) return;
    gsap.set(knob, {
      x: checked ? TRAVEL_PX : 0,
      scaleX: 1,
      scaleY: 1,
      transformOrigin: 'center center',
    });
  }, { scope: trackRef });

  const animateToggle = contextSafe((nextChecked: boolean, prevChecked: boolean) => {
    const knob = knobRef.current;
    if (!knob) return;
    gsap.killTweensOf(knob);
    const targetX = nextChecked ? TRAVEL_PX : 0;

    if (reduced || nextChecked === prevChecked) {
      gsap.set(knob, {
        x: targetX,
        scaleX: 1,
        scaleY: 1,
        transformOrigin: 'center center',
      });
      return;
    }

    const movingRight = nextChecked;
    const origin = movingRight ? 'left center' : 'right center';

    try {
      const tl = gsap.timeline({
        onInterrupt: () => {
          gsap.set(knob, { x: targetX, scaleX: 1, scaleY: 1, transformOrigin: 'center center' });
        },
      });
      tl.set(knob, { transformOrigin: origin })
        .to(knob, {
          x: movingRight ? targetX * 0.62 : TRAVEL_PX * 0.38,
          scaleX: 1.42,
          scaleY: 0.76,
          duration: 0.11,
          ease: 'power2.out',
        })
        .to(knob, {
          x: targetX,
          scaleX: 0.88,
          scaleY: 1.12,
          duration: 0.1,
          ease: 'power3.inOut',
          transformOrigin: movingRight ? 'right center' : 'left center',
        })
        .to(knob, {
          scaleX: 1,
          scaleY: 1,
          duration: 0.1,
          ease: MOTION_EASE.toggleSettle,
          transformOrigin: 'center center',
        });
    } catch {
      gsap.set(knob, { x: targetX, scaleX: 1, scaleY: 1, transformOrigin: 'center center' });
    }
  });

  useEffect(() => {
    if (isFirstMountRef.current) {
      isFirstMountRef.current = false;
      prevCheckedRef.current = checked;
      return;
    }
    const prev = prevCheckedRef.current;
    prevCheckedRef.current = checked;
    animateToggle(checked, prev);
  }, [checked, animateToggle]);

  const activeTrack =
    accent === 'amber'
      ? 'border-[#f5b841]/70 bg-[#f5b841]/20'
      : 'border-[#2dd4bf]/70 bg-[#2dd4bf]/20';
  const activeKnob = accent === 'amber' ? 'bg-[#fcd37d]' : 'bg-[#5eead4]';

  return (
    <button
      ref={trackRef}
      id={id}
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex h-7 w-[50px] shrink-0 items-center rounded-full border p-[3px] cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? activeTrack : 'border-[var(--color-rule-strong)] bg-[#0a101d]'
      } ${className}`}
    >
      <span
        ref={knobRef}
        aria-hidden="true"
        className={`pointer-events-none block h-5 w-5 rounded-full will-change-transform ${
          checked ? activeKnob : 'bg-[#64748b]'
        }`}
      />
      <span className="sr-only">{checked ? 'On' : 'Off'}</span>
    </button>
  );
}
