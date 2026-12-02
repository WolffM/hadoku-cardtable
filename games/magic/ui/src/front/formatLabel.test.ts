import { describe, expect, it } from 'vitest';

import { formatEraYear } from './formatLabel.ts';

describe('formatEraYear', () => {
  it('reads every era id shape as its year alone', () => {
    expect(formatEraYear('legacy-2011-07-15')).toBe('2011');
    expect(formatEraYear('vintage-2002-07-01')).toBe('2002');
    expect(formatEraYear('modern-2025-06-30')).toBe('2025');
    expect(formatEraYear('1995-07-01')).toBe('1995');
  });

  it('returns anything it does not recognise unchanged', () => {
    expect(formatEraYear('free')).toBe('free');
    expect(formatEraYear('')).toBe('');
  });
});
