import { describe, expect, it } from 'vitest';
import { AppError } from '../../../src/shared/errors.js';
import { createRateLimiter, type RateLimit } from '../../../src/shared/rate-limit.js';

const LIMIT: RateLimit = { max: 3, windowMs: 60_000, by: 'ip' };

function errorOf(fn: () => void): AppError | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
}

describe('rate limiter (fixed window, clock injected)', () => {
  it('allows max per window, then TOO_MANY_REQUESTS with the seconds left; a new window resets', () => {
    let now = 1_000_000;
    const limiter = createRateLimiter(() => now);
    for (let i = 0; i < 3; i += 1) limiter.hit('POST /x', 'a', LIMIT);

    now += 20_500;
    const over = errorOf(() => limiter.hit('POST /x', 'a', LIMIT));
    expect(over?.code).toBe('TOO_MANY_REQUESTS');
    expect(over?.retryAfterSeconds).toBe(40); // 39.5 s left, rounded up

    now += 39_500; // window over
    expect(errorOf(() => limiter.hit('POST /x', 'a', LIMIT))).toBeNull();
  });

  it('keys and routes are counted apart', () => {
    const limiter = createRateLimiter(() => 0);
    for (let i = 0; i < 3; i += 1) limiter.hit('POST /x', 'a', LIMIT);
    expect(errorOf(() => limiter.hit('POST /x', 'b', LIMIT))).toBeNull();
    expect(errorOf(() => limiter.hit('POST /y', 'a', LIMIT))).toBeNull();
    expect(errorOf(() => limiter.hit('POST /x', 'a', LIMIT))?.code).toBe('TOO_MANY_REQUESTS');
  });

  it('stale windows of one-off clients are swept, live ones keep counting', () => {
    let now = 0;
    const limiter = createRateLimiter(() => now);
    for (let i = 0; i < 3; i += 1)
      limiter.hit('POST /x', 'live', { ...LIMIT, windowMs: 10 * 60_000 });
    for (let i = 0; i < 10_000; i += 1) limiter.hit('POST /x', `once-${i}`, LIMIT);
    now = 2 * 60_000; // the one-off windows are over, "live" is not
    limiter.hit('POST /x', 'trigger-sweep', LIMIT);
    expect(
      errorOf(() => limiter.hit('POST /x', 'live', { ...LIMIT, windowMs: 10 * 60_000 }))?.code,
    ).toBe('TOO_MANY_REQUESTS');
  });
});
