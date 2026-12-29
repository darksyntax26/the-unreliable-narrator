import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { gsap, MOTION_EASE, useFinePointer, useGSAP, useReducedMotion } from '../lib/motion';
import { SkeletonHandoff } from './ui/SkeletonHandoff';

/**
 * Dual-layer desktop archival reticle cursor (Midnight Rain).
 * - Fine pointers only, disabled on touch and under reduced motion (OS or in-app).
 * - Fades out cleanly over text inputs, textareas, selects, and contenteditable regions
 *   so the crisp native I-beam cursor takes over.
 */
export function CustomCursor({ disabled = false }: { disabled?: boolean }) {
  const dotRef = useRef<HTMLDivElement | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const finePointer = useFinePointer();
  const reduced = useReducedMotion(disabled);
  const enabled = finePointer && !reduced;

  useEffect(() => {
    if (!enabled) return;
    let rafId = 0;
    let targetX = -100;
    let targetY = -100;
    let ringX = -100;
    let ringY = -100;
    let hoveringInteractive = false;
    let overTextField = false;
    let visible = false;

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      targetX = e.clientX;
      targetY = e.clientY;
      visible = true;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      overTextField = Boolean(
        el?.closest('input, textarea, select, [contenteditable="true"]'),
      );
      hoveringInteractive =
        !overTextField &&
        Boolean(el?.closest('button, a, [role="button"], [role="tab"], [role="switch"]'));
    };

    const onLeave = () => {
      visible = false;
    };

    const tick = () => {
      ringX += (targetX - ringX) * 0.2;
      ringY += (targetY - ringY) * 0.2;

      const show = visible && !overTextField;
      if (dotRef.current) {
        dotRef.current.style.opacity = show ? '1' : '0';
        dotRef.current.style.transform = `translate3d(${targetX - 2.5}px, ${targetY - 2.5}px, 0)`;
      }
      if (ringRef.current) {
        const scale = hoveringInteractive ? 1.55 : 1;
        ringRef.current.style.opacity = show ? (hoveringInteractive ? '0.92' : '0.45') : '0';
        ringRef.current.style.transform = `translate3d(${ringX - 15}px, ${ringY - 15}px, 0) scale(${scale})`;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('mouseleave', onLeave);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('mouseleave', onLeave);
      window.cancelAnimationFrame(rafId);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[120] overflow-hidden">
      <div
        ref={ringRef}
        style={{ opacity: 0 }}
        className="fixed left-0 top-0 h-[30px] w-[30px] rounded-full border border-[#2dd4bf]/80 transition-opacity duration-150 will-change-transform"
      />
      <div
        ref={dotRef}
        style={{ opacity: 0 }}
        className="fixed left-0 top-0 h-[5px] w-[5px] rounded-full bg-[#f5b841] transition-opacity duration-150 will-change-transform"
      />
    </div>
  );
}

interface MagneticButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  maxX?: number;
  maxY?: number;
  strength?: number;
}

/**
 * Dual-layer GSAP quickTo magnetic button:
 * - Outer shell leans up to ±8px X / ±6px Y toward pointer (power3.out, 0.35s).
 * - Inner label/icon layer floats further at 1.65x outer offset.
 * - Radial cursor-tracking sheen glides across the face.
 * - Pointerleave snaps back with elastic.out(1, 0.5) (0.55s).
 * - Press detent: scale 0.97.
 * Static on touch devices and when reduced motion is active.
 */
export function MagneticButton({
  children,
  maxX,
  maxY,
  strength,
  className = '',
  style,
  disabled,
  onPointerMove,
  onPointerLeave,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  ...rest
}: MagneticButtonProps) {
  const outerRef = useRef<HTMLButtonElement | null>(null);
  const innerRef = useRef<HTMLSpanElement | null>(null);
  const sheenRef = useRef<HTMLSpanElement | null>(null);
  const finePointer = useFinePointer();
  const reduced = useReducedMotion();
  const active = finePointer && !reduced && !disabled;

  const limitX = maxX ?? (strength ? Math.min(10, Math.max(4, strength)) : 8);
  const limitY = maxY ?? (strength ? Math.min(8, Math.max(3, strength * 0.75)) : 6);

  const quickRefs = useRef<{
    outerX: ((v: number) => gsap.core.Tween) | null;
    outerY: ((v: number) => gsap.core.Tween) | null;
    innerX: ((v: number) => gsap.core.Tween) | null;
    innerY: ((v: number) => gsap.core.Tween) | null;
    sheenX: ((v: number) => gsap.core.Tween) | null;
    sheenY: ((v: number) => gsap.core.Tween) | null;
  }>({
    outerX: null,
    outerY: null,
    innerX: null,
    innerY: null,
    sheenX: null,
    sheenY: null,
  });

  useGSAP(
    () => {
      const outer = outerRef.current;
      const inner = innerRef.current;
      const sheen = sheenRef.current;
      if (!outer || !inner) return;

      if (!active) {
        gsap.set(outer, { x: 0, y: 0, scale: 1 });
        gsap.set(inner, { x: 0, y: 0 });
        if (sheen) gsap.set(sheen, { opacity: 0 });
        quickRefs.current = {
          outerX: null,
          outerY: null,
          innerX: null,
          innerY: null,
          sheenX: null,
          sheenY: null,
        };
        return;
      }

      quickRefs.current = {
        outerX: gsap.quickTo(outer, 'x', { duration: 0.35, ease: 'power3.out' }),
        outerY: gsap.quickTo(outer, 'y', { duration: 0.35, ease: 'power3.out' }),
        innerX: gsap.quickTo(inner, 'x', { duration: 0.35, ease: 'power3.out' }),
        innerY: gsap.quickTo(inner, 'y', { duration: 0.35, ease: 'power3.out' }),
        sheenX: sheen ? gsap.quickTo(sheen, 'x', { duration: 0.25, ease: 'power2.out' }) : null,
        sheenY: sheen ? gsap.quickTo(sheen, 'y', { duration: 0.25, ease: 'power2.out' }) : null,
      };
    },
    { scope: outerRef, dependencies: [active] },
  );

  const snapBack = () => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    const sheen = sheenRef.current;
    if (!outer || !inner) return;
    if (!active) {
      gsap.set([outer, inner], { x: 0, y: 0, scale: 1 });
      return;
    }
    gsap.killTweensOf([outer, inner]);
    gsap.to(outer, {
      x: 0,
      y: 0,
      scale: 1,
      duration: 0.55,
      ease: MOTION_EASE.elasticSnap,
    });
    gsap.to(inner, {
      x: 0,
      y: 0,
      duration: 0.55,
      ease: MOTION_EASE.elasticSnap,
    });
    if (sheen) {
      gsap.to(sheen, { opacity: 0, duration: 0.24, ease: 'power2.out' });
    }
  };

  return (
    <button
      ref={outerRef}
      disabled={disabled}
      {...rest}
      onPointerMove={(e) => {
        onPointerMove?.(e);
        if (!active || e.pointerType !== 'mouse') return;
        const rect = e.currentTarget.getBoundingClientRect();
        const relX = Math.max(-1, Math.min(1, (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)));
        const relY = Math.max(-1, Math.min(1, (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)));
        const ox = relX * limitX;
        const oy = relY * limitY;
        quickRefs.current.outerX?.(ox);
        quickRefs.current.outerY?.(oy);
        quickRefs.current.innerX?.(ox * 0.65);
        quickRefs.current.innerY?.(oy * 0.65);
        if (sheenRef.current) {
          quickRefs.current.sheenX?.(e.clientX - rect.left - 80);
          quickRefs.current.sheenY?.(e.clientY - rect.top - 80);
          gsap.to(sheenRef.current, { opacity: 0.34, duration: 0.18, overwrite: 'auto' });
        }
      }}
      onPointerLeave={(e) => {
        onPointerLeave?.(e);
        snapBack();
      }}
      onPointerDown={(e) => {
        onPointerDown?.(e);
        if (active && outerRef.current) {
          gsap.to(outerRef.current, { scale: 0.97, duration: 0.1, ease: 'power2.out' });
        }
      }}
      onPointerUp={(e) => {
        onPointerUp?.(e);
        if (active && outerRef.current) {
          gsap.to(outerRef.current, { scale: 1, duration: 0.22, ease: 'back.out(1.6)' });
        }
      }}
      onPointerCancel={(e) => {
        onPointerCancel?.(e);
        snapBack();
      }}
      style={style}
      className={`relative overflow-hidden will-change-transform ${className}`}
    >
      <span
        ref={sheenRef}
        aria-hidden="true"
        style={{
          opacity: 0,
          background:
            'radial-gradient(circle, rgba(255,255,255,0.6) 0%, rgba(252,211,125,0.22) 38%, transparent 72%)',
        }}
        className="pointer-events-none absolute left-0 top-0 h-[160px] w-[160px] rounded-full will-change-transform"
      />
      <span
        ref={innerRef}
        className="relative z-10 inline-flex items-center justify-center gap-2 will-change-transform"
      >
        {children}
      </span>
    </button>
  );
}

/**
 * Midnight Rain architectural skeleton handoff placeholder.
 */
export function SkeletonDossier({ rows = 3 }: { rows?: number }) {
  return <SkeletonHandoff ready={false} rows={rows} />;
}
