/*
 * What a seat in the pod is: a person, a bot, a seat the table is holding for a person who dropped, or a free
 * chair.
 *
 * A dropping drafter's seat is released with `unseatParticipant(table, pid, { hold: true })` and reserved
 * against everyone else for a TTL, so a refresh returns them to the seat they were in
 * (`games/magic/server/src/room/draftRooms.ts`, `releaseSeat` and `leaveDraftRoom`). The seat row says so
 * itself: `heldFor` is set exactly while that hold lasts (`games/magic/packages/draft/src/view.ts`), and the
 * server sends the pod a new view when the hold starts, when the drafter returns, and when it runs out.
 */

import type { DraftSeatView } from './types.ts';

export type SeatStatus =
  /** A connected person. */
  | 'human'
  /** A bot filling the pod. */
  | 'bot'
  /** Nobody in the chair, and the table is holding it for the person who dropped. */
  | 'held'
  /** A free chair. */
  | 'empty';

/** Status of one seat, off its occupant and the table's hold. */
export function seatStatus(seat: DraftSeatView): SeatStatus {
  if (seat.occupant !== null) return seat.occupant.kind;
  return seat.heldFor === undefined ? 'empty' : 'held';
}

/**
 * Who is at the table, as the room's bar counts it: people, bots, and free chairs. A held seat is a person's
 * (they stepped away: to the builder once their draft is done, or a reload), never an open chair.
 */
export function tallySeats(seats: readonly DraftSeatView[]): { humans: number; bots: number; open: number } {
  const status = seats.map(seatStatus);
  return {
    humans: status.filter((s) => s === 'human' || s === 'held').length,
    bots: status.filter((s) => s === 'bot').length,
    open: status.filter((s) => s === 'empty').length,
  };
}
