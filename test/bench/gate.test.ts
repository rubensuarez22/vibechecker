import { describe, expect, it } from 'vitest';
import { gateFailures, LIMITS, median, recordMaxDelay } from '../../bench/gate.js';

describe('bench median', () => {
  it('takes the middle value of an odd sample, unsorted', () => {
    expect(median([300, 100, 200])).toBe(200);
  });
  it('averages the two middle values of an even sample', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it('rejects an empty sample', () => {
    expect(() => median([])).toThrow();
  });
});

describe('bench gate', () => {
  it('uses the §5.1 targets', () => {
    expect(LIMITS).toEqual({ open: 5000, patch: 1000, block: 50, serve: 50 });
  });
  it('passes at exactly the limits', () => {
    expect(gateFailures({ open: 5000, patch: 1000, block: 50, serve: 50 })).toEqual([]);
  });
  it('fails each target that is exceeded', () => {
    expect(gateFailures({ open: 5001, patch: 1000.5, block: 51, serve: 60 })).toEqual([
      'open 5001 ms > 5000 ms',
      'patch 1001 ms > 1000 ms',
      'exact-merge-max-block 51 ms > 50 ms',
      'snapshot-serve-max-block 60 ms > 50 ms',
    ]);
  });
  it('does not fail on an unavailable block measurement', () => {
    expect(gateFailures({ open: 10, patch: 10, block: null, serve: 10 })).toEqual([]);
  });
  it('fails an exact block that should have been measurable', () => {
    expect(gateFailures({ open: 10, patch: 10, block: 'unmeasurable', serve: 10 }))
      .toEqual(['exact-merge-max-block could not be measured on macOS with swift']);
  });
});

describe('bench recordMaxDelay', () => {
  it('reports the worst lateness of a 10 ms timer', () => {
    const r = recordMaxDelay(10, () => 0);
    r.tick(10); // on time
    r.tick(95); // 75 ms late
    r.tick(108); // 3 ms late
    expect(r.max()).toBe(75);
  });
});
