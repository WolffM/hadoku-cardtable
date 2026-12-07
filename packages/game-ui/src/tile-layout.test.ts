/*
 * `./tile-layout.ts`: settling a stack of tiles in a box (`settleStack`), a tile's seeded nudge
 * (`scatter`), the near-square text tile (`squareWidth`) and a slide's path (`slideCrosses`).
 */
import { describe, expect, it } from 'vitest';

import type { Rect } from '@hadoku/ui-shell/motion';

import { HOVER_REACH, scatter, settleStack, slideCrosses, squareWidth, STACK_CORE } from './tile-layout.ts';

describe('scatter and squareWidth', () => {
  it('scatter: the same nudge for the same id on every call, different ones for different ids, never past a fifth of the width or a quarter of the height', () => {
    const tile = { width: 200, height: 100 };
    expect(scatter(-41, tile)).toEqual(scatter(-41, tile));
    const nudges = [-41, -42, -43, 7, 8].map((id) => scatter(id, tile));
    expect(new Set(nudges.map((n) => `${n.dx},${n.dy}`)).size).toBe(nudges.length);
    for (const n of nudges) {
      expect(Math.abs(n.dx)).toBeLessThanOrEqual(40);
      expect(Math.abs(n.dy)).toBeLessThanOrEqual(25);
    }
  });

  it('squareWidth: the width whose height is that width, held between one card and the cap', () => {
    const w = squareWidth(12_000, 54, 14, 60, 300);
    expect(w, 'square: h(w) = fixed + area / text width').toBeCloseTo(54 + 12_000 / (w - 14), 6);
    expect(squareWidth(300, 54, 14, 80, 300), 'a short text: never narrower than a card').toBe(80);
    expect(squareWidth(200_000, 54, 14, 80, 240), 'a very long one: never wider than the cap').toBe(240);
    expect(squareWidth(12_000, 54, 14, 80, 40), 'a cap under a card is a card').toBe(80);
  });
});

describe('settleStack: the stack bumps, spreads and piles (the operator, 2026-10-30)', () => {
  const board = { left: 0, top: 0, right: 1600, bottom: 1000 };
  const card = { width: 116, height: 161 };
  const chip = { width: 150, height: 150 };
  type P = { x: number; y: number };
  /** The largest share of one box another covers, for boxes `w` × `h` centred on `at`. */
  const worstOverlap = (at: readonly P[], w: number, h: number): number => {
    let worst = 0;
    for (let i = 0; i < at.length; i++) {
      for (let j = i + 1; j < at.length; j++) {
        const ox = Math.max(0, w - Math.abs(at[i]!.x - at[j]!.x));
        const oy = Math.max(0, h - Math.abs(at[i]!.y - at[j]!.y));
        worst = Math.max(worst, (ox * oy) / (w * h));
      }
    }
    return worst;
  };
  const inside = (at: readonly P[], w: number, h: number, b = board): boolean =>
    at.every((p) => p.x - w / 2 >= b.left - 0.01 && p.x + w / 2 <= b.right + 0.01 && p.y - h / 2 >= b.top - 0.01 && p.y + h / 2 <= b.bottom + 0.01);
  const at = (n: number, want: P, size = card, seed = 1): { want: P; width: number; height: number; seed: number }[] =>
    Array.from({ length: n }, (_, i) => ({ want, ...size, seed: seed + i }));

  it('collides on the inner half of a card\'s area only: cards released at one point bump to touching cores, overlapping at their edges', () => {
    const spots = settleStack(at(6, { x: 800, y: 420 }), board);
    expect(STACK_CORE ** 2, 'the core is half the card\'s area').toBeCloseTo(0.5);
    expect(worstOverlap(spots, card.width * STACK_CORE - 0.5, card.height * STACK_CORE - 0.5), 'no two cores overlap').toBe(0);
    expect(worstOverlap(spots, card.width, card.height), 'whole cards do: the edges are free to touch').toBeGreaterThan(0);
    expect(inside(spots, card.width, card.height)).toBe(true);
  });

  it('ten triggers on a board with room for four pile on top of each other: every one is placed, inside the board, none dropped or shrunk', () => {
    const small = { left: 0, top: 0, right: 420, bottom: 340 };
    const spots = settleStack(at(10, { x: 200, y: 170 }, chip), small);
    expect(spots).toHaveLength(10);
    expect(spots.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    expect(inside(spots, chip.width, chip.height, small)).toBe(true);
    expect(worstOverlap(spots, chip.width * STACK_CORE, chip.height * STACK_CORE), 'out of room: cores pile').toBeGreaterThan(0);
    expect(new Set(spots.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`)).size, 'piled where the pile is thinnest, never all on one spot').toBeGreaterThan(4);
  });

  it('the spread is seeded by each item: the same items always settle the same way, other items another way', () => {
    const asks = at(9, { x: 800, y: 420 }, card, 40);
    expect(settleStack(asks, board)).toEqual(settleStack(asks, board));
    expect(settleStack(at(9, { x: 800, y: 420 }, card, 90), board)).not.toEqual(settleStack(asks, board));
  });

  it('a bumped card leaves along a turned push, not along the grid', () => {
    const turned = [3, 4, 5, 6, 7, 8].map((seed) => {
      // Top first: the newer card, released just right of the older one, is the one that bumps.
      const [second] = settleStack([{ want: { x: 830, y: 420 }, ...card, seed }, { want: { x: 800, y: 420 }, ...card, seed: 1 }], board);
      const angle = Math.atan2(second!.y - 420, second!.x - 800);
      return Math.round((angle * 180) / Math.PI);
    });
    expect(new Set(turned).size, 'each seed turns it its own way').toBeGreaterThan(3);
    expect(turned.every((deg) => Math.abs(deg) <= 25), 'about the straight push, no further than the jitter').toBe(true);
    expect(turned.filter((deg) => deg !== 0).length, 'off the axis').toBeGreaterThan(3);
  });

  it('never covers the control box: a card asked onto it, and every card bumped toward it, stays clear', () => {
    const control = { left: 1400, top: 600, right: 1590, bottom: 700 };
    const clear = (p: P, size = card): boolean =>
      p.x + size.width / 2 <= control.left || p.x - size.width / 2 >= control.right || p.y + size.height / 2 <= control.top || p.y - size.height / 2 >= control.bottom;
    const onIt = settleStack([{ want: { x: 1490, y: 650 }, ...card, seed: 1 }], board, [control]);
    expect(clear(onIt[0]!), `asked onto it: moved off (${JSON.stringify(onIt[0])})`).toBe(true);
    const crowd = settleStack(at(12, { x: 1350, y: 620 }, chip), board, [control]);
    expect(crowd.filter((p) => !clear(p, chip)), 'twelve chips beside it').toEqual([]);
  });

  it('a pinned card stands exactly where it asked; the others bump off it', () => {
    const spots = settleStack([{ want: { x: 800, y: 420 }, ...card, seed: 1, pinned: true }, { want: { x: 800, y: 420 }, ...card, seed: 2 }], board);
    expect(spots[0]).toEqual({ x: 800, y: 420 });
    expect(worstOverlap(spots, card.width * STACK_CORE - 0.5, card.height * STACK_CORE - 0.5)).toBe(0);
  });

  it('cards already clear of each other stay where they asked', () => {
    const asks = [{ want: { x: 300, y: 300 }, ...card, seed: 1 }, { want: { x: 900, y: 600 }, ...card, seed: 2 }];
    expect(settleStack(asks, board)).toEqual(asks.map((a) => a.want));
  });

  /** How much of `box` a `size` box centred on `p`, grown by the hover's reach, covers. */
  const covered = (p: P, size: { width: number; height: number }, box: Rect): number => {
    const w = Math.min(p.x + size.width / 2 + HOVER_REACH, box.right) - Math.max(p.x - size.width / 2 - HOVER_REACH, box.left);
    const h = Math.min(p.y + size.height / 2 + HOVER_REACH, box.bottom) - Math.max(p.y - size.height / 2 - HOVER_REACH, box.top);
    return w > 0 && h > 0 ? w * h : 0;
  };

  it('a chip never covers a card the viewer can click, hover and all: asked onto one, it moves clear; anything else stays where it asked', () => {
    const nomads = { left: 740, top: 360, right: 856, bottom: 521 };
    const [chipAt] = settleStack([{ want: { x: 800, y: 440 }, ...chip, seed: 1, yields: true }], board, [], [nomads]);
    expect(covered(chipAt!, chip, nomads), `moved off it (${JSON.stringify(chipAt)})`).toBe(0);
    expect(Math.hypot(chipAt!.x - 800, chipAt!.y - 440), 'to the nearest clear spot, not across the table').toBeLessThan(chip.width + card.width);
    const [spellAt] = settleStack([{ want: { x: 800, y: 440 }, ...card, seed: 1 }], board, [], [nomads]);
    expect(spellAt, 'a card a player put down stays where they put it').toEqual({ x: 800, y: 440 });
  });

  it('ten chips round two clickable cards: they pile on each other before one covers either', () => {
    const small = { left: 0, top: 0, right: 900, bottom: 420 };
    const cards = [
      { left: 60, top: 120, right: 176, bottom: 281 },
      { left: 190, top: 120, right: 306, bottom: 281 },
    ];
    const asks = Array.from({ length: 10 }, (_, i) => ({ want: { x: 250, y: 200 }, ...chip, seed: 30 + i, yields: true }));
    const spots = settleStack(asks, small, [], cards);
    expect(spots.filter((p) => cards.some((c) => covered(p, chip, c) > 0)), 'none covers a clickable card').toEqual([]);
    expect(inside(spots, chip.width, chip.height, small)).toBe(true);
    expect(worstOverlap(spots, chip.width * STACK_CORE, chip.height * STACK_CORE), 'out of clear room: the chips pile').toBeGreaterThan(0);
  });

  it('a slide between two clear spots can still cut across a clickable card: its whole path is tested, hover reach and overshoot included', () => {
    const land = { left: 300, top: 300, right: 416, bottom: 461 };
    const size = { w: 120, h: 120 };
    // Both ends clear of the land by more than the reach; the straight line between them runs through it.
    expect(slideCrosses({ x: 220, y: 200 }, { x: 500, y: 560 }, size.w, size.h, [land]), 'through it').toBe(true);
    // The Underground Sea frame of claw run 41524219782: the corner clipped by a few px on the way past.
    expect(slideCrosses({ x: 220, y: 200 }, { x: 560, y: 200 }, size.w, size.h, [land]), 'past its top edge, 40 px clear').toBe(false);
    expect(slideCrosses({ x: 220, y: 300 - 60 - HOVER_REACH + 4 }, { x: 560, y: 300 - 60 - HOVER_REACH + 4 }, size.w, size.h, [land]), 'within the reach of its top edge').toBe(true);
    // Toward it, stopping short: the easing's overshoot carries it 2% further.
    expect(slideCrosses({ x: 0, y: 380 }, { x: 300 - 60 - HOVER_REACH - 1, y: 380 }, size.w, size.h, [land]), 'overshoot into it').toBe(true);
    expect(slideCrosses({ x: 200, y: 380 }, { x: 200, y: 380 }, size.w, size.h, [land]), 'standing still, clear').toBe(false);
  });

  it('a chip let go just below a card, sliding up and away past its corner, crosses it', () => {
    // A frame from a claw run: a 117 px chip whose box went from 346,357 to 538,320 clipped a 97×136 card at 334,211 by 3 × 15 px on its way.
    const card130 = { left: 334, top: 211, right: 334 + 97, bottom: 211 + 136 };
    const centre = (left: number, top: number): P => ({ x: left + 117 / 2, y: top + 117 / 2 });
    expect(slideCrosses(centre(346, 357), centre(538, 320), 117, 117, [card130]), 'the corner it clipped').toBe(true);
    expect(slideCrosses(centre(416, 344), centre(416, 344), 117, 117, [card130]), 'the frame it was drawn over the card at').toBe(true);
  });

  it('with no clear room anywhere, a chip covers as little of what can be clicked as it can', () => {
    const small = { left: 0, top: 0, right: 400, bottom: 300 };
    const wall = { left: 0, top: 0, right: 400, bottom: 220 };
    const [p] = settleStack([{ want: { x: 200, y: 100 }, ...chip, seed: 1, yields: true }], small, [], [wall]);
    // The lowest it fits is 219; the search steps a tenth of the chip's core at a time.
    expect(p!.y, 'as low as it fits, within one step of the search').toBeGreaterThan(small.bottom - 6 - chip.height / 2 - 11);
    expect(covered(p!, chip, wall), 'covering less than where it asked').toBeLessThan(covered({ x: 200, y: 100 }, chip, wall));
  });
});
