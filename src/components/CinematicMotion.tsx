import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';

function prefersFinePointerNoReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  const fine = window.matchMedia('(pointer: fine)').matches;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return fine && !reduced;
}

/**
 * Dual-layer desktop archival reticle cursor.
 * Automatically disabled on touch devices and when prefers-reduced-motion is active.
 */
export function CustomCursor({ disabled = false }: { disabled?: boolean }) {
  const dotRef = useRef<HTMLDivElement | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (disabled) {
      setEnabled(false);
      return;
    }
    const update = () => setEnabled(prefersFinePointerNoReducedMotion());
    update();
    const mqFine = window.matchMedia?.('(pointer: fine)');
    const mqReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    mqFine?.addEventListener?.('change', update);
    mqReduced?.addEventListener?.('change', update);
    return () => {
      mqFine?.removeEventListener?.('change', update);
      mqReduced?.removeEventListener?.('change', update);
    };
  }, [disabled]);

  useEffect(() => {
    if (!enabled) return;
    let rafId = 0;
    let targetX = -100;
    let targetY = -100;
    let ringX = -100;
    let ringY = -100;
    let hoveringInteractive = false;
    let visible = false;

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      targetX = e.clientX;
      targetY = e.clientY;
      visible = true;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      hoveringInteractive = Boolean(
        el?.closest('button, a, [role="button"], [role="tab"], input, select, textarea'),
      );
    };

    const onLeave = () => {
      visible = false;
    };

    const tick = () => {
      ringX += (targetX - ringX) * 0.18;
      ringY += (targetY - ringY) * 0.18;

      if (dotRef.current) {
        dotRef.current.style.opacity = visible ? '1' : '0';
        dotRef.current.style.transform = `translate3d(${targetX - 3}px, ${targetY - 3}px, 0)`;
      }
      if (ringRef.current) {
        const scale = hoveringInteractive ? 1.65 : 1;
        ringRef.current.style.opacity = visible ? (hoveringInteractive ? '0.9' : '0.45') : '0';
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
        className="fixed left-0 top-0 h-[30px] w-[30px] rounded-full border border-[#c6a564] transition-[opacity] duration-150 will-change-transform"
      />
      <div
        ref={dotRef}
        style={{ opacity: 0 }}
        className="fixed left-0 top-0 h-[6px] w-[6px] rounded-full bg-[#dbc28c] transition-[opacity] duration-150 will-change-transform"
      />
    </div>
  );
}

interface MagneticButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  strength?: number;
}

/**
 * Subtle pointer-reactive magnetic button for hero CTAs.
 * Completely static on touch devices and under prefers-reduced-motion.
 */
export function MagneticButton({
  children,
  strength = 6,
  className = '',
  style,
  onPointerMove,
  onPointerLeave,
  ...rest
}: MagneticButtonProps) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  return (
    <button
      {...rest}
      onPointerMove={(e) => {
        onPointerMove?.(e);
        if (rest.disabled || e.pointerType !== 'mouse' || !prefersFinePointerNoReducedMotion()) {
          return;
        }
        const rect = e.currentTarget.getBoundingClientRect();
        const relX = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
        const relY = (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
        setOffset({
          x: Math.max(-strength, Math.min(strength, relX * strength)),
          y: Math.max(-strength, Math.min(strength, relY * strength)),
        });
      }}
      onPointerLeave={(e) => {
        onPointerLeave?.(e);
        setOffset({ x: 0, y: 0 });
      }}
      style={{
        ...style,
        transform:
          offset.x !== 0 || offset.y !== 0
            ? `translate3d(${offset.x.toFixed(1)}px, ${offset.y.toFixed(1)}px, 0)`
            : undefined,
      }}
      className={className}
    >
      {children}
    </button>
  );
}

/**
 * Archival skeleton handoff placeholder for loading transitions.
 */
export function SkeletonDossier({ rows = 3 }: { rows?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading archival dossier"
      className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8 space-y-5"
    >
      <div className="h-6 w-48 rounded-sm skeleton-shimmer" />
      <div className="h-12 w-2/3 max-w-md rounded-sm skeleton-shimmer" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 pt-4">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="h-44 border archival-rule skeleton-shimmer" />
        ))}
      </div>
    </div>
  );
}
