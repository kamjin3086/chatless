import { describe, expect, it } from 'vitest';
import { shouldSkipModelFetch } from '@/lib/provider/modelFetchPolicy';

/**
 * The throttle is all that is left of the fetch policy since #273 took the
 * automatic refreshes away: which provider gets pulled, and when, is the caller's
 * decision, and `force` is how a caller says it asked the user first.
 */
describe('shouldSkipModelFetch', () => {
  const now = 1_000_000;

  it('never skips when force is true', () => {
    expect(
      shouldSkipModelFetch(now - 1, now, { force: true, minIntervalMs: 60_000 }),
    ).toBe(false);
  });

  it('does not skip without a prior fetch or interval', () => {
    expect(shouldSkipModelFetch(undefined, now, { minIntervalMs: 60_000 })).toBe(
      false,
    );
    expect(shouldSkipModelFetch(now - 1, now)).toBe(false);
    expect(shouldSkipModelFetch(now - 1, now, { minIntervalMs: 0 })).toBe(false);
  });

  it('skips only within the interval', () => {
    expect(
      shouldSkipModelFetch(now - 1_000, now, { minIntervalMs: 60_000 }),
    ).toBe(true);
    expect(
      shouldSkipModelFetch(now - 61_000, now, { minIntervalMs: 60_000 }),
    ).toBe(false);
  });
});
