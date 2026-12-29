import { useEffect, useRef } from 'react';
import { useReducedMotion } from '../lib/motion';

interface RainCanvasProps {
  className?: string;
  density?: number;
}

interface Drop {
  x: number;
  y: number;
  len: number;
  speed: number;
  opacity: number;
  warm: boolean;
}

/**
 * Lightweight 2D canvas atmospheric rain streaks + subtle lower mist.
 * Pauses automatically under reduced motion, when offscreen, or when tab is hidden.
 */
export function RainCanvas({ className = '', density = 92 }: RainCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = 0;
    let height = 0;
    let drops: Drop[] = [];
    let visible = true;
    let running = false;

    const buildDrops = () => {
      const target = width < 768 ? Math.round(density * 0.48) : density;
      drops = Array.from({ length: target }, () => ({
        x: Math.random() * width * 1.25 - width * 0.1,
        y: Math.random() * height,
        len: 14 + Math.random() * 26,
        speed: 480 + Math.random() * 440,
        opacity: 0.08 + Math.random() * 0.2,
        warm: Math.random() > 0.78,
      }));
    };

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      buildDrops();
    };

    const drawStaticMist = () => {
      ctx.clearRect(0, 0, width, height);
      const mist = ctx.createLinearGradient(0, height * 0.65, 0, height);
      mist.addColorStop(0, 'rgba(10, 16, 29, 0)');
      mist.addColorStop(1, 'rgba(10, 16, 29, 0.72)');
      ctx.fillStyle = mist;
      ctx.fillRect(0, height * 0.65, width, height * 0.35);
    };

    resize();
    if (reduced) {
      drawStaticMist();
      return;
    }

    let lastTime = performance.now();
    const angleDx = -0.17;

    const tick = (now: number) => {
      if (!running) return;
      const dt = Math.min(0.05, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      ctx.clearRect(0, 0, width, height);

      // Subtle atmospheric drizzle
      ctx.lineWidth = 1;
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        d.y += d.speed * dt;
        d.x += d.speed * angleDx * dt;
        if (d.y > height + d.len) {
          d.y = -d.len - Math.random() * 80;
          d.x = Math.random() * width * 1.25;
        }
        const grad = ctx.createLinearGradient(d.x, d.y, d.x + d.len * angleDx, d.y + d.len);
        if (d.warm) {
          grad.addColorStop(0, 'rgba(252, 211, 125, 0)');
          grad.addColorStop(1, `rgba(252, 211, 125, ${(d.opacity * 0.9).toFixed(3)})`);
        } else {
          grad.addColorStop(0, 'rgba(163, 179, 201, 0)');
          grad.addColorStop(1, `rgba(186, 230, 253, ${d.opacity.toFixed(3)})`);
        }
        ctx.strokeStyle = grad;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x + d.len * angleDx, d.y + d.len);
        ctx.stroke();
      }

      // Subtle drifting ground mist
      const mistOffset = Math.sin(now * 0.00035) * 40;
      const mistGrad = ctx.createRadialGradient(
        width * 0.5 + mistOffset,
        height * 0.96,
        width * 0.05,
        width * 0.5 + mistOffset,
        height * 0.96,
        width * 0.65,
      );
      mistGrad.addColorStop(0, 'rgba(45, 212, 191, 0.06)');
      mistGrad.addColorStop(0.55, 'rgba(10, 16, 29, 0.25)');
      mistGrad.addColorStop(1, 'rgba(10, 16, 29, 0)');
      ctx.fillStyle = mistGrad;
      ctx.fillRect(0, height * 0.58, width, height * 0.42);

      rafId = window.requestAnimationFrame(tick);
    };

    const start = () => {
      if (running || document.hidden || !visible) return;
      running = true;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const stop = () => {
      running = false;
      window.cancelAnimationFrame(rafId);
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (canvas.parentElement) ro?.observe(canvas.parentElement);

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              visible = entries.some((entry) => entry.isIntersecting);
              if (visible) start();
              else stop();
            },
            { threshold: 0.05 },
          )
        : null;
    io?.observe(canvas);

    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener('visibilitychange', onVisibility);
    start();

    return () => {
      stop();
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [density, reduced]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
    />
  );
}
