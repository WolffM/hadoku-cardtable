import { describe, expect, it } from 'vitest';

import { dragKind, DRAG_SLOP } from './packDrag.ts';

describe('dragKind — when a press on the pack stops being a click', () => {
  const card = { pan: true, lift: true };

  it('the slop is 8 px', () => {
    expect(DRAG_SLOP).toBe(8);
  });

  it('7 px away, any way: still a click', () => {
    expect(dragKind(7, 0, card)).toBeNull();
    expect(dragKind(0, -7, card)).toBeNull();
  });

  it('exactly 8 px away: a drag, a pan sideways and a lift upward', () => {
    expect(dragKind(8, 0, card)).toBe('pan');
    expect(dragKind(0, -8, card)).toBe('lift');
  });

  it('measures the distance, not either axis: 6 across and 6 up is past', () => {
    expect(dragKind(6, -6, card)).toBe('lift');
    expect(dragKind(6, -6, { pan: false, lift: false })).toBe('none');
  });
});
