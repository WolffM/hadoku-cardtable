import { describe, expect, it } from 'vitest';

import { PlacedEchoSchema, PlacedSchema } from './placed.ts';

const at = { zone: 'stack' as const, x: 0.3, y: 0.4 };
const move = { matchId: 'm-1', type: 'placed' as const, spell: 48, at };

describe('PlacedSchema', () => {
  it('takes a stack item’s own id', () => {
    const parsed = PlacedSchema.safeParse(move);
    expect(parsed.success).toBe(true);
  });

  /*
   * A WAITING trigger's chip is a stack item on both screens before Forge has put it on the stack,
   * and its id is its ability's negated (`games/magic/ui/src/play/adapter.ts`'s `id: -t.id`, read
   * back by `play/live/placed.ts`'s `id < 0` when the item it becomes takes the chip over). A press
   * picks up ANY `[data-placed-spell]` (`play/live/gestures/install.ts`), so a drag of one of those
   * chips has to cross like every other stack item's: prod refused 27 of them in two seconds
   * (`placed-malformed`, "Too small: expected number to be >=0"), and the other screen never moved.
   */
  it('takes a waiting trigger’s chip, whose id is negative', () => {
    const parsed = PlacedSchema.safeParse({ ...move, spell: -1301 });
    expect(parsed.success, 'a waiting trigger’s chip crosses like any other stack item').toBe(true);
    expect(PlacedSchema.safeParse({ ...move, spell: -1301, grip: 'grab' }).success, 'and so does a grip on one').toBe(true);
  });

  it('refuses an id that is no item’s, a point off the board, and an unknown field', () => {
    expect(PlacedSchema.safeParse({ ...move, spell: 1.5 }).success, 'an id is a whole number').toBe(false);
    expect(PlacedSchema.safeParse({ ...move, spell: Number.NaN }).success, 'and a number').toBe(false);
    expect(PlacedSchema.safeParse({ ...move, at: { ...at, x: -0.2 } }).success, 'a point is a fraction of the board').toBe(false);
    expect(PlacedSchema.safeParse({ ...move, nudge: 1 }).success, 'nothing else rides along').toBe(false);
  });

  it('stamps the echo with the seat and the hands holding it, negative ids included', () => {
    const parsed = PlacedEchoSchema.safeParse({ ...move, spell: -1301, seat: 1, holders: [0, 1] });
    expect(parsed.success).toBe(true);
  });
});
