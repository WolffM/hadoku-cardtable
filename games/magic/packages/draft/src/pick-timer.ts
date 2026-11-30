/*
 * The draft rope: how long a seat has for one act (a pick, or a burn on a
 * format's burn step), and what it does when the time runs out (the operator, 2026-10-30, wave 83 D3).
 *
 * A per-pick timer, not a total. The times are Wizards' MTR Appendix B, by the
 * cards left in the pack the seat is picking from. The last card has no timer:
 * there is nothing to choose, so the seat takes it at once.
 *
 * Pure, like the rest of the package: the deadline itself is the server's
 * (`games/magic/server/src/room/socket.ts`), which is the only thing that knows what
 * time it is. This file only says how long, and which card.
 */

import type { SeatId } from '@wolffm/rooms-protocol';
import { chooseAct } from './bot.ts';
import { answerDefaults, pick, type PickResult, type DraftState } from './engine.ts';

/** MTR Appendix B: [fewest cards left this row covers, seconds]. Read top-down; the first row at or under wins. */
const MTR_SECONDS: readonly (readonly [number, number])[] = [
  [14, 40],
  [13, 35],
  [12, 30],
  [10, 25],
  [8, 20],
  [7, 15],
  [5, 10],
  [2, 5],
];

/** Seconds for a pick from a pack holding `cardsLeft`, at the table's own speed; null for the last card. */
export function pickSeconds(cardsLeft: number): number | null {
  for (const [atLeast, seconds] of MTR_SECONDS) if (cardsLeft >= atLeast) return seconds;
  return null;
}

/**
 * Milliseconds for one pick: the MTR time divided by the room's speed (2 is
 * twice as fast, 0.5 twice as long). Null when the pick has no timer.
 */
export function pickTimeMs(cardsLeft: number, speed: number): number | null {
  const seconds = pickSeconds(cardsLeft);
  return seconds === null ? null : Math.round((seconds * 1000) / speed);
}

/**
 * The seat's act when its time runs out and it was pointing at no card of
 * its pack (the server's `lean`, `room/socket.ts`, which it acts on first, with
 * no `as`, so a leaned card is burned on a burn step): the card the draft bot
 * would take in its place, or burn on a burn step, from the same per-(seat,
 * pack, act) generator a bot seat uses, so it never depends on when the timer fired.
 */
export function timeoutPick(state: DraftState, seatId: SeatId): PickResult | null {
  // A question the seat left open is answered as a bot would, then the act is made.
  const { state: answered, answered: count } = answerDefaults(state, seatId);
  const card = chooseAct(answered, seatId);
  if (card === null) return count === 0 ? null : { ok: true, state: answered, events: [] };
  return pick(answered, seatId, card.cardId);
}
