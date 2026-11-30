/**
 * What the table shows right now = the last authoritative payload, plus at most
 * one pick this client has made and the server has not answered yet.
 *
 * ## The pending pick is presentation, not engine
 *
 * This is NOT a draft reducer and must never become one. The engine owns pack
 * passing, pick validation and bot picks; it is a separate package and a
 * separate lane. All this does is hold the card you just clicked so the pool
 * gains it and the pack loses it immediately — the optimistic half of what a
 * real client does, with the reconciling half (the next `DraftView`) supplied
 * by `applyPayload`.
 *
 * The deliberate omission is the giveaway that it is not an engine: after you
 * pick, **the pack you see is empty, not the next pack**. Nothing on this
 * client knows which pack your neighbour is about to pass you, and inventing
 * one would be a lie that renders convincingly. So the pack area says it is
 * waiting, and the wait ends when a payload arrives.
 *
 * ## Why a pick can be rejected here at all
 *
 * The engine rejects an out-of-turn or unknown pick as a value (§B.3), and the
 * UI should not be able to send one in the first place. The same two checks run
 * here so the button is disabled rather than the click being swallowed; the
 * server's answer is still the one that counts.
 */

import { asSeqCursor, cursorOf, meetsNeed, type PickNeed } from '@hadoku/shared';
import { classifySeq, needsResync, type SeqVerdict } from '@wolffm/rooms-protocol';

import type { DraftCard, DraftView } from './types.ts';
import { viewerSeat } from './types.ts';

export interface TableState {
  /** The last payload the server sent. Replaced wholesale, never patched. */
  view: DraftView;
  /** The card clicked since that payload, if any. */
  pending: DraftCard | null;
  /** The second card of a pending pick, for a use that takes one: in the pool beside the first until the server answers. */
  pendingExtra?: DraftCard | null;
  /** The pending card was burned (a format's burn step): it waits in the burn pile, not the pool. */
  pendingBurn?: boolean;
}

/**
 * What a pick carries beside its card: the seat's own face-up cards used with it (the view's `uses`), a
 * second card, and `burn` on a format's burn step, so the server never reads a stale press as the wrong act.
 */
export interface PickOptions {
  use?: string[];
  extra?: string;
  burn?: true;
}

export type PickRejection =
  | { reason: 'spectator' }
  | { reason: 'not-your-turn'; seatId: number }
  | { reason: 'already-picked'; cardId: string }
  | { reason: 'ask-open' }
  | { reason: 'use-needs'; need: PickNeed }
  | { reason: 'not-in-pack'; cardId: string };

export type PickResult =
  | { ok: true; state: TableState }
  | { ok: false; rejection: PickRejection };

export function initialState(view: DraftView): TableState {
  return { view, pending: null };
}

/**
 * The table after a newer payload. A pick in flight stays in flight while that payload still shows its
 * card in this seat's pack: the server answered something else first (a neighbour's pick, a bot's), not
 * this pick, and dropping it would put the card back in the pack for a second press the server refuses.
 */
export function nextTable(prev: TableState | null, view: DraftView): TableState {
  const pending = prev?.pending ?? null;
  if (prev === null || pending === null || prev.view.draftId !== view.draftId || prev.view.epoch !== view.epoch) return initialState(view);
  if (!(viewerSeat(view)?.pack.some((c) => c.cardId === pending.cardId) ?? false)) return initialState(view);
  return {
    view,
    pending,
    ...(prev.pendingExtra === undefined ? {} : { pendingExtra: prev.pendingExtra }),
    ...(prev.pendingBurn === true ? { pendingBurn: true } : {}),
  };
}

/** A format's step, as the view carries it: keep or burn `n`, `done` of them made. */
export type DraftStepView = NonNullable<Extract<DraftView['viewer'], { kind: 'seat' }>['step']>;

/** The step the pack in front of the seat in view is at (the seat's own, or the watched one's); undefined on a round with no steps. */
export function stepOf(view: DraftView): DraftStepView | undefined {
  return view.viewer.kind === 'spectator' ? undefined : view.viewer.step;
}

/** Whether taking a card now burns it: the pack in front of the seat in view is on a burn step. */
export function isBurnStep(view: DraftView): boolean {
  return stepOf(view)?.kind === 'burn';
}

/** The seat a watcher is looking over the shoulder of, or null for anyone else. */
export function watchedSeat(view: DraftView): Extract<DraftView['viewer'], { kind: 'watcher' }> | null {
  return view.viewer.kind === 'watcher' ? view.viewer : null;
}

/** How many cards are in a pack the seat may not look at (`packHidden`); 0 for a pack it sees, or none. */
export function hiddenPackSize(view: DraftView): number {
  return viewerSeat(view)?.packHidden ?? 0;
}

/** Cards still choosable: the pack, minus a pick already sent. A watcher sees the watched seat's pack. */
export function visiblePack(state: TableState): DraftCard[] {
  const watched = watchedSeat(state.view);
  if (watched) return watched.pack;
  const seat = viewerSeat(state.view);
  if (!seat) return [];
  if (state.pending === null) return seat.pack;
  // A step with more to take keeps the pack in front of the seat: the rest of it, less the card in flight.
  const step = seat.step;
  if (step !== undefined && step.done + 1 < step.n) {
    const gone = new Set([state.pending.cardId, state.pendingExtra?.cardId]);
    return seat.pack.filter((c) => !gone.has(c.cardId));
  }
  // After the act that ends a step the rest of the pack is gone, or on to a step this client cannot
  // know: in front of the next seat, or the same pack's next step. See this module's header.
  return [];
}

/** The pool as the player should see it, including a pick in flight; a watcher's, the watched seat's picks. */
export function visiblePool(state: TableState): DraftCard[] {
  const watched = watchedSeat(state.view);
  if (watched) return watched.pool;
  const seat = viewerSeat(state.view);
  if (!seat) return [];
  if (state.pending === null || state.pendingBurn === true) return seat.pool;
  const extra = state.pendingExtra ?? null;
  return extra === null ? [...seat.pool, state.pending] : [...seat.pool, state.pending, extra];
}

/** The cards burned by the seat in view, a burn in flight last; a watcher's, the watched seat's. In no pool. */
export function visibleBurned(state: TableState): DraftCard[] {
  const watched = watchedSeat(state.view);
  if (watched) return watched.burned ?? [];
  const seat = viewerSeat(state.view);
  if (!seat) return [];
  const burned = seat.burned ?? [];
  return state.pending !== null && state.pendingBurn === true ? [...burned, state.pending] : burned;
}

/** True while this client is waiting for the payload that confirms its pick. */
export function isAwaitingConfirmation(state: TableState): boolean {
  return state.pending !== null;
}

/** Whether a pick is legal from this client's point of view. */
export function pickBlockedBy(state: TableState): PickRejection | null {
  const seat = viewerSeat(state.view);
  if (!seat) return { reason: 'spectator' };
  if (state.pending !== null) return { reason: 'already-picked', cardId: state.pending.cardId };
  if ((seat.asks?.length ?? 0) > 0) return { reason: 'ask-open' };
  if (!state.view.waitingOn.includes(seat.seatId)) {
    return { reason: 'not-your-turn', seatId: seat.seatId };
  }
  return null;
}

/**
 * Whether a card may be picked with these of the seat's face-up cards (the
 * view's `uses`, by `with`): a use that needs its pick to be something refuses
 * any other card. The server refuses the same pick; asking here first means an
 * armed use is never dropped from a pick and a pick is never sent to be refused.
 */
export function useBlockedBy(state: TableState, cardId: string, use: readonly string[]): PickRejection | null {
  const seat = viewerSeat(state.view);
  const card = seat?.pack.find((c) => c.cardId === cardId);
  if (!seat || !card) return null;
  const unmet = (seat.uses ?? []).find((u) => u.when === 'pick' && use.includes(u.with) && !meetsNeed(card, u.needs));
  return unmet?.needs === undefined ? null : { reason: 'use-needs', need: unmet.needs };
}

/**
 * Take a card. Returns a rejection as a value — a misclick is not an exception,
 * and the engine's contract says the same thing about the wire.
 */
export function pick(state: TableState, cardId: string, options: PickOptions = {}): PickResult {
  const blocked = pickBlockedBy(state);
  if (blocked) return { ok: false, rejection: blocked };

  const seat = viewerSeat(state.view);
  const card = seat?.pack.find((c) => c.cardId === cardId);
  if (!card) return { ok: false, rejection: { reason: 'not-in-pack', cardId } };
  const offered = (seat?.uses ?? []).filter((u) => u.when === 'pick').map((u) => u.with);
  const unoffered = (options.use ?? []).find((id) => !offered.includes(id));
  if (unoffered !== undefined) return { ok: false, rejection: { reason: 'not-in-pack', cardId: unoffered } };
  const unmet = useBlockedBy(state, cardId, options.use ?? []);
  if (unmet) return { ok: false, rejection: unmet };
  if (seat?.step?.kind === 'burn') return { ok: true, state: { view: state.view, pending: card, pendingBurn: true } };
  if (options.extra === undefined) return { ok: true, state: { view: state.view, pending: card } };

  const second = options.extra === cardId ? undefined : seat?.pack.find((c) => c.cardId === options.extra);
  if (!second) return { ok: false, rejection: { reason: 'not-in-pack', cardId: options.extra } };
  return { ok: true, state: { view: state.view, pending: card, pendingExtra: second } };
}

/**
 * What the table decided to do with an inbound payload.
 *
 * A verdict rather than a bare state, because three of the four answers need
 * the CALLER to do something the table cannot do for itself: a gap and an epoch
 * change both need a full snapshot fetched, and only whatever owns the
 * transport can ask for one.
 */
export type PayloadVerdict = SeqVerdict | 'other-draft';

export interface PayloadDecision {
  verdict: PayloadVerdict;
  /** What to render next. Referentially the SAME object when nothing applied. */
  state: TableState;
  /** Whether `state` is a new view. False means the payload was dropped. */
  applied: boolean;
  /** Whether the caller must now ask the server for a full snapshot. */
  resync: boolean;
}

/**
 * Classify an authoritative payload against what the table is showing, and say
 * what to do about it.
 *
 * ## Why this is not a `seq` comparison, which is what it used to be
 *
 * The first cut read:
 *
 *     if (next.seq <= state.view.seq) return state;
 *
 * That is the epoch-blind bug `@wolffm/rooms-protocol`'s `resync.d.ts` was
 * written about, sitting in the UI. A server restart keeps the draft id and
 * starts `seq` again from 1, so a table holding seq 20 would read every payload
 * of the new incarnation as stale and sit there discarding live events for the
 * rest of the draft — a screen that is frozen while the server is perfectly
 * healthy. Our own P6 requirement ("a 45-minute draft survives a server
 * restart") is exactly the case it got wrong.
 *
 * `classifySeq` compares the epoch FIRST and never does arithmetic across two
 * of them, which is the whole reason the envelope carries one
 * (`@hadoku/shared`'s `draft.ts` header).
 *
 * ## The four answers, and why `duplicate` and `gap` differ
 *
 *  - `ok` — the next payload. Adopt it and drop any pending pick.
 *  - `duplicate` — already seen. Drop it, and ask for NOTHING. Retransmits
 *    arrive in bursts and a client that resynced on "anything that isn't ok"
 *    answers a burst with a request storm. `needsResync` is what gets this
 *    right; `verdict !== 'ok'` is the bug it exists to prevent, and it is not
 *    spelled that way here either.
 *  - `gap` — payloads were missed, so this one cannot be applied on top of what
 *    we have: the pack it describes is several picks ahead of the pool we hold.
 *    Drop it and resync. This matches `socket.ts`'s driver exactly, on purpose
 *    — two components that disagree about a gap is how a pool goes wrong.
 *  - `epoch-change` — a different incarnation. Everything local is about a
 *    draft that no longer exists, so the new payload is adopted (it is the only
 *    truthful thing on hand) AND a refetch is asked for.
 *
 * A payload for a DIFFERENT DRAFT is not a sequencing question at all — the
 * cursors are not comparable — so it short-circuits and switches outright.
 */
export function decidePayload(state: TableState, next: DraftView): PayloadDecision {
  if (next.draftId !== state.view.draftId) {
    return {
      verdict: 'other-draft',
      state: { view: next, pending: null },
      applied: true,
      resync: false,
    };
  }

  const verdict = classifySeq(asSeqCursor(cursorOf(state.view)), asSeqCursor(cursorOf(next)));
  const resync = needsResync(verdict);
  const adopt = verdict === 'ok' || verdict === 'epoch-change';

  return {
    verdict,
    state: adopt ? { view: next, pending: null } : state,
    applied: adopt,
    resync,
  };
}

/**
 * Adopt a newer authoritative payload, dropping any pending pick.
 *
 * The state half of `decidePayload`, kept because callers that have no
 * transport to resync over — the fixture stream — genuinely have nothing to do
 * with the verdict. Anything holding a socket should call `decidePayload` and
 * act on `resync`.
 */
export function applyPayload(state: TableState, next: DraftView): TableState {
  return decidePayload(state, next).state;
}

/** A human-readable reason, for the status line. */
export function explainRejection(rejection: PickRejection): string {
  switch (rejection.reason) {
    case 'spectator':
      return 'Spectators do not pick.';
    case 'not-your-turn':
      return `Seat ${rejection.seatId} has already picked this pack.`;
    case 'already-picked':
      return 'That pick is still in flight.';
    case 'ask-open':
      return 'Answer first.';
    case 'use-needs':
      return `Not a ${rejection.need} card.`;
    case 'not-in-pack':
      return 'That card is not in this pack.';
  }
}

/**
 * Whether this seat's draft is over: the server's word (`DraftView.complete`), never a count. A pool's size
 * does not say: a format's burns keep cards out of every pool, and a card may add picks, take cards away
 * or ask a seat something after its last pick. Identical to `socket.ts`'s `isComplete`, deliberately: the
 * screen must reach the same conclusion as the driver.
 *
 * A spectator is never complete — they have no pool and no picks.
 */
export function isDraftComplete(state: TableState): boolean {
  return viewerSeat(state.view) !== null && state.view.complete === true;
}
