/*
 * Projecting engine state into the per-recipient envelope.
 *
 * **This is where hidden information is enforced.** Not in the UI, and not by a
 * filter applied on the way out of a broadcast — here, by building each
 * recipient's payload from their own slice and nothing else.
 *
 * The envelope makes the guarantee structural rather than procedural: the
 * `spectator` arm of `ViewerView` has no card fields at all, and `DraftSeatView`
 * carries `pickedCount` — a number — instead of the picks. A seat's cards go
 * only under `viewer`: to the seat itself, or to a person holding no seat who
 * chose to watch it (`watcherView`). The one exception is a card drafted face
 * up (`actions/`), which every payload carries under its seat's `faceUp`
 * because the card itself makes it public. A seat's burned cards travel the
 * same way as its pool: `viewer.burned`, to the seat and its watcher; everyone
 * else is sent the count (`burnedCount`). So a drafter is never sent another
 * seat's hidden cards anywhere on a payload. Leaking one requires adding
 * a field, which a reviewer sees, rather than forgetting a filter, which nobody
 * sees. `games/magic/ui/src/draft/hiddenInfo.ts` then walks whole serialised payloads
 * and fails if a card-shaped object appears anywhere but `viewer.pack`,
 * `viewer.pool`, a seat's `faceUp`, the public `log`, and the seat's own
 * `asks` and `seen`.
 *
 * ## Built one recipient at a time, on purpose
 *
 * `viewFor(state, seatId)` is shaped to be the body of
 * `emitPerRecipient(io, room, 'draft', (client) => viewFor(state, seatOf(...)))`
 * — `@wolffm/rooms-server`'s per-recipient emit, which exists precisely because
 * "broadcast one payload and let clients ignore what is not theirs" is not
 * privacy. Wiring that up is a later wave's job; producing a payload that can be
 * driven that way is this one's.
 */

import { seatRows, type SeatId, type SeatOccupant } from '@wolffm/rooms-protocol';
import type { DraftSeatView, DraftView } from '@hadoku/shared';
import type { ViewerView } from '@hadoku/shared';
import {
  asksOf,
  directionFor,
  isBlind,
  packOf,
  pickNumberOf,
  picksPerRound,
  podPickNumber,
  queueDepth,
  roundSize,
  stepOf,
  usesOf,
  waitingOn,
  type DraftState,
} from './engine.ts';

/** One row as `seatRows` hands it over: a seat that exists, occupied or not. */
type SeatRow = { id: SeatId; occupant: SeatOccupant | null };

/**
 * The public row for one seat — everything everyone may know, nothing more.
 *
 * Takes the row rather than a bare id so the occupant is whatever `seatRows`
 * decided it was. A padded row and a vacant one are then the same thing here,
 * which is the point: nothing downstream has to know which it was looking at.
 */
function seatView(state: DraftState, row: SeatRow): DraftSeatView {
  const { id, occupant } = row;
  return {
    id,
    occupant,
    displayName: state.displayNames[id] ?? `Seat ${id}`,
    ...(state.avatarIds[id] === undefined ? {} : { avatarId: state.avatarIds[id] }),
    // Optional index on purpose. A row is a SEAT, and the engine only has a
    // pool for a seat it dealt to, so a row can legitimately have no pool
    // entry — a padded seat nobody has taken, or a seat the table carries past
    // what was dealt. `viewFor` below has always guarded the same index; this
    // was the one place that did not, and it threw rather than reporting zero.
    pickedCount: state.pools[id]?.length ?? 0,
    ...((state.burned[id]?.length ?? 0) === 0 ? {} : { burnedCount: state.burned[id]!.length }),
    queueDepth: queueDepth(state, id),
    ...faceUpOf(state, id),
    ...heldForOf(state, row),
  };
}

/**
 * Whom the table is holding an empty seat for: the reservation a dropped drafter's release left on it, while it
 * lasts. Read, not `reservationFor`, which would delete a lapsed one from the table it was only asked about.
 */
function heldForOf(state: DraftState, row: SeatRow): Pick<DraftSeatView, 'heldFor'> {
  const held = row.occupant === null ? state.table.reservations[row.id] : undefined;
  return held !== undefined && held.expiresAt > Date.now() ? { heldFor: held.participantId } : {};
}

/** The seat's face-up cards, the one public part of its pool; no field at all for a seat with none. */
function faceUpOf(state: DraftState, id: SeatId): Pick<DraftSeatView, 'faceUp'> {
  const ids = state.faceUp[id] ?? [];
  if (ids.length === 0) return {};
  return { faceUp: (state.pools[id] ?? []).filter((c) => ids.includes(c.cardId)) };
}

/** How many of the public log's latest lines a payload carries. */
const LOG_LINES = 40;

/**
 * What the seat itself is sent beside its pack and pool: the face-up cards it
 * can use, the questions open in front of it, and what cards have shown it
 * alone. A pack it may not look at travels as a count.
 */
function ownOnly(state: DraftState, seatId: SeatId): Partial<Extract<ViewerView, { kind: 'seat' }>> {
  if (seatId >= state.seatCount) return {};
  const uses = usesOf(state, seatId);
  const asks = asksOf(state, seatId).map(({ id, source, title, options, cards }) => ({
    id,
    source,
    title,
    ...(options === undefined ? {} : { options }),
    ...(cards === undefined ? {} : { cards }),
  }));
  const seen = state.seen[seatId] ?? [];
  const hidden = isBlind(state, seatId) ? packOf(state, seatId).length : 0;
  return {
    ...(uses.length === 0 ? {} : { uses }),
    ...(asks.length === 0 ? {} : { asks }),
    ...(seen.length === 0 ? {} : { seen }),
    ...(hidden === 0 ? {} : { pack: [], packHidden: hidden }),
  };
}

/** The part of a payload that is the same for everybody but the pick, which is the viewed seat's. */
function common(state: DraftState, seatId: SeatId | null): Omit<DraftView, 'viewer'> {
  return {
    draftId: state.draftId,
    epoch: state.epoch,
    seq: state.seq,
    packNumber: state.packNumber,
    pickNumber: seatId !== null && seatId < state.seatCount ? pickNumberOf(state, seatId) : podPickNumber(state),
    packCount: state.packCount,
    packSize: roundSize(state),
    ...(state.roundSteps[state.packNumber - 1] == null ? {} : { picksPerRound: picksPerRound(state) }),
    passDirection: directionFor(state.packNumber),
    capacity: state.table.capacity,
    // `seatRows` and not `Array.from({ length: ... })`. A seat table GROWS with
    // arrivals rather than being pre-allocated, so rendering it verbatim draws
    // a four-seat pod holding two players as a two-seat pod; and a hand-rolled
    // loop to `capacity` is one `seats.length > capacity` away from dropping an
    // occupied seat out of the view entirely. The package owns that loop
    // (`@wolffm/rooms-protocol` `seatRows`) so every bounded-table renderer
    // gets the same answer, and `apps/server` asserts row-for-row agreement
    // with it on the wire.
    seats: seatRows(state.table).map((row) => seatView(state, row)),
    waitingOn: waitingOn(state),
    ...(state.log.length === 0 ? {} : { log: state.log.slice(-LOG_LINES) }),
    complete: state.status === 'complete',
  };
}

/**
 * The viewed seat's step and burn pile, for the seat itself and for whoever watches it: the step of
 * the pack in front of it (none in a round with no steps), and the cards it burned (none for none).
 */
function stepAndBurns(state: DraftState, seatId: SeatId): Pick<Extract<ViewerView, { kind: 'seat' }>, 'step' | 'burned'> {
  const step = seatId < state.seatCount ? stepOf(state, seatId) : null;
  const burned = state.burned[seatId] ?? [];
  return { ...(step === null ? {} : { step }), ...(burned.length === 0 ? {} : { burned: burned.slice() }) };
}

/**
 * The payload for one seated player.
 *
 * `pack` and `pool` are copied, so a caller that mutates what it was handed
 * cannot reach back into engine state.
 */
export function viewFor(state: DraftState, seatId: SeatId): DraftView {
  return {
    ...common(state, seatId),
    viewer: {
      kind: 'seat',
      seatId,
      pack: packOf(state, seatId).slice(),
      pool: state.pools[seatId]?.slice() ?? [],
      ...ownOnly(state, seatId),
      ...stepAndBurns(state, seatId),
    },
  };
}

/**
 * The payload for a spectator looking over one drafter's shoulder: that seat's
 * pack and picks, under the watcher arm, so nothing that acts for a seat acts
 * for them. Only a person holding no seat is ever sent one (`draftRooms.ts`).
 */
export function watcherView(state: DraftState, seatId: SeatId): DraftView {
  return {
    ...common(state, seatId),
    viewer: {
      kind: 'watcher',
      seatId,
      pack: isBlind(state, seatId) ? [] : packOf(state, seatId).slice(),
      pool: state.pools[seatId]?.slice() ?? [],
      ...stepAndBurns(state, seatId),
    },
  };
}

/** The payload for someone watching nobody's draft. Carries no cards, structurally. */
export function spectatorView(state: DraftState): DraftView {
  return { ...common(state, null), viewer: { kind: 'spectator' } };
}

/**
 * Every seated player's payload, keyed by seat.
 *
 * Useful for tests that need to assert across all of them at once — for
 * example, that no two seats were handed the same card object.
 */
export function viewsForAllSeats(state: DraftState): Map<SeatId, DraftView> {
  const out = new Map<SeatId, DraftView>();
  for (let s = 0; s < state.seatCount; s++) out.set(s, viewFor(state, s));
  return out;
}
