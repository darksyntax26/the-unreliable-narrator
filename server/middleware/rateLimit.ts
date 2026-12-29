import type { Request, Response } from 'express';

interface RateBucket {
  timestamps: number[];
}

const MAX_RATE_BUCKETS = 5000;

export function createIpRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  label: string;
}) {
  const buckets = new Map<string, RateBucket>();

  function pruneExpired(now: number): void {
    const cutoff = now - options.windowMs;
    for (const [key, bucket] of buckets.entries()) {
      const kept = bucket.timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        buckets.delete(key);
      } else {
        bucket.timestamps = kept;
      }
    }
    if (buckets.size > MAX_RATE_BUCKETS) {
      const excess = buckets.size - MAX_RATE_BUCKETS;
      const keys = buckets.keys();
      for (let i = 0; i < excess; i += 1) {
        const oldest = keys.next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
    }
  }

  return (req: Request, res: Response, next: () => void): void => {
    const now = Date.now();
    if (buckets.size > MAX_RATE_BUCKETS / 2) {
      pruneExpired(now);
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const cutoff = now - options.windowMs;
    const current = buckets.get(clientIp);
    const activeTimestamps = current ? current.timestamps.filter((ts) => ts > cutoff) : [];

    if (activeTimestamps.length >= options.maxRequests) {
      const oldestInWindow = activeTimestamps[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestInWindow + options.windowMs - now) / 1000),
      );
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Too many ${options.label} requests. Please wait ${retryAfterSeconds}s and try again.`,
        retryAfterSeconds,
      });
      return;
    }

    activeTimestamps.push(now);
    buckets.set(clientIp, { timestamps: activeTimestamps });
    next();
  };
}
