/* The kit's geometry: `centre` is a box's middle, `inside` counts the edges, `rel` measures from another box. */
import { describe, expect, it } from 'vitest';

import { centre, inside, rel } from './box.ts';

const domRect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

describe('the box geometry', () => {
  it('centre is the middle of the box, not its corner', () => {
    expect(centre({ left: 10, top: 20, width: 100, height: 40 })).toEqual({ x: 60, y: 40 });
    expect(centre(domRect(-30, 5, 10, 0))).toEqual({ x: -25, y: 5 });
  });

  it('inside counts the edges and nothing past them', () => {
    const r = { left: 0, top: 0, right: 10, bottom: 20 };
    expect(inside(r, { x: 5, y: 5 })).toBe(true);
    expect(inside(r, { x: 0, y: 0 })).toBe(true);
    expect(inside(r, { x: 10, y: 20 })).toBe(true);
    expect(inside(r, { x: 10.5, y: 5 })).toBe(false);
    expect(inside(r, { x: 5, y: -1 })).toBe(false);
  });

  it('rel is a box measured from another', () => {
    expect(rel(domRect(110, 220, 30, 40), domRect(100, 200, 500, 500))).toEqual({ left: 10, top: 20, width: 30, height: 40 });
  });
});
