/*
 * Held versus empty, read off the seat row's own `heldFor`.
 *
 * The payloads are the committed fixtures, mutated the way the server mutates them on a drop: `occupant` to
 * null, `heldFor` the dropped drafter's id while the table holds the seat, and gone when the hold runs out.
 * The name is kept either way, so a seat's name says nothing about whether it is held.
 */

import { describe, expect, it } from 'vitest';

import { loadFixtures } from './fixtures.ts';
import { seatStatus, tallySeats } from './seatStatus.ts';
import type { DraftSeatView, DraftView } from './types.ts';

const spectator = (): DraftView => {
  const view = loadFixtures().find((v) => v.viewer.kind === 'spectator');
  if (!view) throw new Error('expected a spectator fixture');
  return view;
};

const humanAt = (view: DraftView): number => {
  const at = view.seats.findIndex((s) => s.occupant?.kind === 'human');
  if (at < 0) throw new Error('expected the fixture to hold a human');
  return at;
};

/** What `releaseSeat(room, pid)` does to a seat row while the hold lasts: unseat, keep the name, hold it for them. */
function drop(seat: DraftSeatView): DraftSeatView {
  if (seat.occupant?.kind !== 'human') throw new Error('only a person drops');
  return { ...seat, occupant: null, heldFor: seat.occupant.participantId };
}

/** The same row once the hold ran out: still named, held for nobody. */
function lapse(seat: DraftSeatView): DraftSeatView {
  const { heldFor: _gone, ...rest } = seat;
  return rest;
}

describe('what a seat is', () => {
  it('reads a live human and a bot straight off the occupant', () => {
    const view = spectator();
    const human = view.seats.find((s) => s.occupant?.kind === 'human');
    const bot = view.seats.find((s) => s.occupant?.kind === 'bot');
    if (!human || !bot) throw new Error('expected the fixture to hold both');
    expect(seatStatus(human)).toBe('human');
    expect(seatStatus(bot)).toBe('bot');
  });

  it('a seat the table holds for the drafter who dropped is HELD', () => {
    const view = spectator();
    expect(seatStatus(drop(view.seats[humanAt(view)]))).toBe('held');
  });

  it('once the hold runs out it is EMPTY, though it kept its name', () => {
    const view = spectator();
    const seat = view.seats[humanAt(view)];
    const lapsed = lapse(drop(seat));
    expect(lapsed.displayName).toBe(seat.displayName);
    expect(seatStatus(lapsed)).toBe('empty');
  });
});

describe('the room bar’s tally', () => {
  it('counts a person the table holds a seat for (the builder, a reload) among the people, not as an open chair', () => {
    const view = spectator();
    const human = humanAt(view);
    const before = tallySeats(view.seats);
    const seats = view.seats.map((s, i) => (i === human ? drop(s) : s));
    expect(tallySeats(seats)).toEqual(before);
  });

  it('counts a chair held for nobody as open', () => {
    const view = spectator();
    const human = humanAt(view);
    const seats = view.seats.map((s, i) => (i === human ? lapse(drop(s)) : s));
    expect(tallySeats(seats).open).toBe(tallySeats(view.seats).open + 1);
  });
});
