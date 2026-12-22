import { describe, expect, it } from 'vitest';
import { manifestText, plan } from './token-art.ts';

describe('token-art: which framed pictures become rows', () => {
  const known = new Set(['banana', 'c_2_2_pincher', 'b_2_2_zombie']);
  const printed = new Set(['t:b_2_2_zombie']);

  it('uploads a known token nobody printed, and says why it skips every other file', () => {
    expect(plan(['c_2_2_pincher.jpg', 'banana.jpg', 'b_2_2_zombie.jpg', 'kibo.jpg', 'Banana.jpg', 'notes.txt'], known, printed)).toEqual({
      scripts: ['banana', 'c_2_2_pincher'],
      skipped: ['Banana.jpg: no tokenscript named Banana', 'b_2_2_zombie.jpg: t:b_2_2_zombie has a printing of its own', 'kibo.jpg: no tokenscript named kibo'],
    });
  });
});

describe('token-art: the manifest it writes', () => {
  it('sorts the rows by id and keeps the rest of the file, so one new row diffs as one row', () => {
    const text = manifestText({
      version: 1,
      note: 'n',
      entries: { 'b0000000-0000-4000-8000-000000000000': { source: 'cdn', key: 'k2.jpg', token: 't:b' }, 'a0000000-0000-4000-8000-000000000000': { source: 'cdn', key: 'k1.jpg' } },
    });
    expect(Object.keys(JSON.parse(text).entries)).toEqual(['a0000000-0000-4000-8000-000000000000', 'b0000000-0000-4000-8000-000000000000']);
    expect(JSON.parse(text).note).toBe('n');
    expect(text.endsWith('}\n')).toBe(true);
  });
});
