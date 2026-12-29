import { useEffect, useRef, useState, type ReactNode } from 'react';
import { failOpenReveal, gsap, MOTION_DURATION, useGSAP, useReducedMotion } from '../../lib/motion';

interface SkeletonHandoffProps {
  ready?: boolean;
  rows?: number;
  skeleton?: ReactNode;
  children?: ReactNode;
  className?: string;
}

function DefaultSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading archival dossier"
      className="mx-auto max-w-5xl space-y-5 px-4 py-10 sm:px-6 lg:px-8"
    >
      <div className="h-4 w-40 rounded-sm skeleton-shimmer" />
      <div className="h-11 w-2/3 max-w-md rounded-sm skeleton-shimmer" />
      <div className="grid gap-4 pt-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="h-40 border border-[var(--color-rule)] skeleton-shimmer" />
        ))}
      </div>
    </div>
  );
}

/**
 * Shimmer-reveals-content handoff wrapper.
 * While `ready` is false, renders an architectural Midnight Rain skeleton.
 * When `ready` flips true, keeps the skeleton mounted over the real UI for 420ms
 * and sweeps a bright leading-edge beam left-to-right synchronized with `clip-path`.
 * Always fails open so content is guaranteed visible if GSAP throws or stalls.
 */
export function SkeletonHandoff({
  ready = false,
  rows = 3,
  skeleton,
  children,
  className = '',
}: SkeletonHandoffProps) {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const beamRef = useRef<HTMLDivElement | null>(null);
  const reduced = useReducedMotion();

  const [showOverlay, setShowOverlay] = useState<boolean>(!ready || !children);
  const hasWipedRef = useRef<boolean>(false);
  const wasLoadingRef = useRef<boolean>(!ready);

  useEffect(() => {
    if (!children) {
      setShowOverlay(true);
      wasLoadingRef.current = true;
      return;
    }
    if (!ready) {
      hasWipedRef.current = false;
      wasLoadingRef.current = true;
      setShowOverlay(true);
      return;
    }
    if (reduced || !wasLoadingRef.current) {
      setShowOverlay(false);
      failOpenReveal(contentRef.current);
      return;
    }
    setShowOverlay(true);
  }, [ready, reduced, children]);

  useGSAP(
    () => {
      if (!children || !ready || !showOverlay || reduced || hasWipedRef.current) {
        if (ready && children) failOpenReveal(contentRef.current);
        return;
      }

      const contentEl = contentRef.current;
      const overlayEl = overlayRef.current;
      const beamEl = beamRef.current;
      if (!contentEl || !overlayEl || !beamEl) {
        setShowOverlay(false);
        return;
      }

      hasWipedRef.current = true;

      // Fail-open guard in case timeline is interrupted or background tab throttles
      const safetyTimer = window.setTimeout(() => {
        failOpenReveal(contentEl);
        setShowOverlay(false);
      }, 680);

      try {
        gsap.set(contentEl, { clipPath: 'inset(0 100% 0 0)', opacity: 1 });
        gsap.set(overlayEl, { opacity: 1 });
        gsap.set(beamEl, { xPercent: -10, opacity: 1 });

        const progress = { p: 0 };
        const tl = gsap.timeline({
          onComplete: () => {
            window.clearTimeout(safetyTimer);
            failOpenReveal(contentEl);
            setShowOverlay(false);
          },
          onInterrupt: () => {
            window.clearTimeout(safetyTimer);
            failOpenReveal(contentEl);
            setShowOverlay(false);
          },
        });

        tl.to(progress, {
          p: 100,
          duration: MOTION_DURATION.handoff,
          ease: 'power2.inOut',
          onUpdate: () => {
            const pct = progress.p;
            contentEl.style.clipPath = `inset(0 ${(100 - pct).toFixed(2)}% 0 0)`;
            beamEl.style.left = `${pct.toFixed(2)}%`;
          },
        }).to(
          overlayEl,
          {
            opacity: 0,
            duration: 0.16,
            ease: 'power1.out',
          },
          '-=0.14',
        );

        return () => {
          window.clearTimeout(safetyTimer);
          failOpenReveal(contentEl);
        };
      } catch {
        window.clearTimeout(safetyTimer);
        failOpenReveal(contentEl);
        setShowOverlay(false);
      }
    },
    { scope: scopeRef, dependencies: [ready, showOverlay, reduced, Boolean(children)] },
  );

  if (!children) {
    return <div className={className}>{skeleton ?? <DefaultSkeleton rows={rows} />}</div>;
  }

  return (
    <div ref={scopeRef} className={`relative ${className}`}>
      <div
        ref={contentRef}
        className="w-full"
        style={!ready ? { opacity: 0, pointerEvents: 'none' } : { opacity: 1 }}
      >
        {children}
      </div>

      {showOverlay && (
        <div
          ref={overlayRef}
          className="pointer-events-none absolute inset-0 z-20 overflow-hidden bg-[#0a101d]/95"
        >
          {skeleton ?? <DefaultSkeleton rows={rows} />}
          <div
            ref={beamRef}
            aria-hidden="true"
            style={{
              left: '0%',
              background:
                'linear-gradient(90deg, transparent 0%, rgba(45,212,191,0.55) 45%, rgba(252,211,125,0.85) 55%, transparent 100%)',
            }}
            className="pointer-events-none absolute inset-y-0 w-10 -translate-x-1/2 opacity-0 will-change-transform"
          />
        </div>
      )}
    </div>
  );
}
