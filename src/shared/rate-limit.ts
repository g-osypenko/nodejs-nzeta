import { AppError } from './errors.js';

/**
 * In-process request limits (fixed window). A route declares its limit in its options
 * (`config.rateLimit`); one hook in app.ts applies it. The counts live in this process: with two
 * instances behind a proxy each counts on its own, so the effective limit doubles — acceptable
 * for abuse protection, not for billing.
 */

export interface RateLimit {
  /** Requests allowed per window. */
  max: number;
  windowMs: number;
  /** Who is counted: the client address, or the signed-in user (the address if signed out). */
  by: 'ip' | 'user';
}

export interface RateLimiter {
  /** Counts one request. @throws AppError TOO_MANY_REQUESTS with Retry-After when over the limit. */
  hit(bucket: string, key: string, limit: RateLimit): void;
}

interface Window {
  startedAt: number;
  windowMs: number;
  count: number;
}

/** Stale windows are swept once the map grows past this, so one-off clients do not pile up. */
const SWEEP_AT = 10_000;

export function createRateLimiter(now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, Window>();

  const sweep = (t: number): void => {
    for (const [id, w] of windows) if (t - w.startedAt >= w.windowMs) windows.delete(id);
  };

  return {
    hit(bucket, key, { max, windowMs }): void {
      const t = now();
      if (windows.size >= SWEEP_AT) sweep(t);
      const id = `${bucket} ${key}`;
      let w = windows.get(id);
      if (!w || t - w.startedAt >= windowMs) {
        w = { startedAt: t, windowMs, count: 0 };
        windows.set(id, w);
      }
      if (w.count >= max) {
        const retry = Math.max(1, Math.ceil((w.startedAt + windowMs - t) / 1000));
        throw new AppError(
          'TOO_MANY_REQUESTS',
          'Too many requests, try again later',
          undefined,
          retry,
        );
      }
      w.count += 1;
    },
  };
}
