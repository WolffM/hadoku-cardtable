import { describe, expect, it } from 'vitest';

import { primerText, readPrimer } from './primer.ts';

describe('readPrimer', () => {
  it('suggests the starting life and the minimum deck size a primer states, in any case', () => {
    expect(readPrimer('- Every player’s Starting Life Total is 7.\n- The MINIMUM DECK SIZE IS 30.')).toEqual({
      text: '- Every player’s Starting Life Total is 7.\n- The MINIMUM DECK SIZE IS 30.',
      startingLife: 7,
      minMain: 30,
    });
  });

  it('suggests nothing a primer does not state in digits, or states out of range', () => {
    expect(readPrimer('starting life total is three; minimum deck size is 0')).toEqual({ text: 'starting life total is three; minimum deck size is 0' });
    expect(readPrimer('starting life total is 1000')).toEqual({ text: 'starting life total is 1000' });
  });

  it('answers at most the schema’s length of text', () => {
    expect(readPrimer('x'.repeat(30_000)).text).toHaveLength(20_000);
  });
});

describe('primerText', () => {
  it('joins the tabs that say something, and is null for a cube with none', () => {
    expect(primerText([{ content: 'one' }, { content: '  ' }, { content: 'two' }, 'junk'])).toBe('one\n\ntwo');
    expect(primerText(undefined)).toBeNull();
    expect(primerText([{ content: '' }])).toBeNull();
  });
});
