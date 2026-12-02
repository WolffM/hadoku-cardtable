import { describe, expect, it } from 'vitest';

import { CONSTRUCTED_MODE_LABELS, CONSTRUCTED_MODES, currentMode, eraLabel, FREE_PICK, picksOwnDeck, RoomModeSchema } from './room-modes.ts';

describe('Free play', () => {
  it('is a Constructed mode with a name of its own', () => {
    expect(CONSTRUCTED_MODES).toContain('freeplay');
    expect(Object.keys(CONSTRUCTED_MODE_LABELS).sort()).toEqual([...CONSTRUCTED_MODES].sort());
    expect(CONSTRUCTED_MODE_LABELS.freeplay).toBe('Free play');
  });

  it('has no options: none sent reads as none, and any sent is refused', () => {
    expect(RoomModeSchema.parse({ mode: 'freeplay' })).toEqual({ mode: 'freeplay', modeOptions: {} });
    expect(RoomModeSchema.safeParse({ mode: 'freeplay', modeOptions: { pool: 'full' } }).success).toBe(false);
  });

  it('is, with Classic, a mode whose players each choose their own deck', () => {
    expect(CONSTRUCTED_MODES.filter((m) => picksOwnDeck(m))).toEqual(['classic', 'freeplay']);
    expect(picksOwnDeck(null)).toBe(false);
  });

  it('is what a Classic room on Free pick’s pool, from before it was a mode, reads as; nothing else changes', () => {
    expect(currentMode({ mode: 'classic', modeOptions: {} }, FREE_PICK)).toEqual({ mode: 'freeplay', modeOptions: {} });
    expect(currentMode({ mode: 'classic', modeOptions: {} }, '2011-07-15')).toEqual({ mode: 'classic', modeOptions: {} });
    expect(currentMode({ mode: 'random', modeOptions: { pool: 'full' } }, FREE_PICK)).toEqual({ mode: 'random', modeOptions: { pool: 'full' } });
    expect(currentMode({ mode: null, modeOptions: null }, FREE_PICK)).toEqual({ mode: null, modeOptions: null });
  });
});

describe('eraLabel', () => {
  it('reads a Modern/Legacy/Vintage era id as its family and year', () => {
    expect(eraLabel('legacy-2011-07-15')).toBe('Legacy 2011');
    expect(eraLabel('vintage-2002-07-01')).toBe('Vintage 2002');
    expect(eraLabel('modern-2011-07-15')).toBe('Modern 2011');
  });

  it('reads a bare date as a Standard era', () => {
    expect(eraLabel('2018-07-13')).toBe('Standard 2018');
  });

  it('returns anything it does not recognise unchanged', () => {
    expect(eraLabel('free')).toBe('free');
    expect(eraLabel('')).toBe('');
    expect(eraLabel('Vintage Cube')).toBe('Vintage Cube');
  });
});
