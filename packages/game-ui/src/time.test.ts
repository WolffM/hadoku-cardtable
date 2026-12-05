import { describe, expect, it } from 'vitest';

import { mmss } from './time.ts';

describe('mmss', () => {
  it('rounds time spent down: 59.6 seconds is 0:59', () => {
    expect(mmss(59_600, 'down')).toBe('0:59');
    expect(mmss(754_000, 'down')).toBe('12:34');
    expect(mmss(60_000, 'down')).toBe('1:00');
    expect(mmss(999, 'down')).toBe('0:00');
  });

  it('rounds a countdown up, so it reads 0:00 only once the time is gone', () => {
    expect(mmss(59_001, 'up')).toBe('1:00');
    expect(mmss(1, 'up')).toBe('0:01');
    expect(mmss(0, 'up')).toBe('0:00');
  });

  it('reads anything below zero as 0:00', () => {
    expect(mmss(-5, 'up')).toBe('0:00');
    expect(mmss(-1_500, 'down')).toBe('0:00');
  });
});
