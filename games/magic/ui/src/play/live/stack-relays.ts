/*
 * The stack's relays between screens (`installStackRelays`): this seat's hand on a stack item and the cards its board draws
 * clickable go to the other screens (`forge:placed`, `forge:offered`), and theirs come to `stack-registry.ts`.
 */
import { OFFERED_EVENT, OfferedEchoSchema, PLACED_EVENT, PlacedEchoSchema, PRESENCE_SEND_MS, type PresenceSpot } from '@hadoku/shared';

import { placeSpot, spotOf } from './presence-anchor.ts';
import type { PresenceHost } from './presence.ts';
import { gripStackItem, onOwnClickable, onSpellMoved, setPeerClickable, type Grip } from './stack-registry.ts';
import { throttle } from '@hadoku/game-ui/throttle.ts';

/** What the relays read of `installPresence`'s host. */
export type PlacedHost = Pick<PresenceHost, 'matchId' | 'seat' | 'transport' | 'viewerPlayerId'>;

/**
 * A `forge:placed` replay whose `placeSpot` had no board to place it on yet
 * — module-level, not per-instance: `installPresence` itself remounts
 * several times while a page connects (spectator, then promoted to its
 * seat), and a retry tied to one of those instances' own `live` flag dies
 * with it long before the board ever paints. The NEXT mount picks this up
 * at its own start, so the one-time replay a joiner gets is never lost to
 * a mount it happened to race.
 */
let pendingPlaced: unknown | null = null;

/** Test-only: drop a carried-over replay, so one test's leftover never reaches the next. */
export function forgetPendingPlaced(): void {
  pendingPlaced = null;
}

export function installStackRelays(options: {
  canvas: HTMLElement;
  host: PlacedHost;
  /** False once the presence that installed these is disposed: nothing is drawn or sent after. */
  isLive: () => boolean;
  /** Whether `seat`'s player is the one this board draws at the bottom (`presence.ts`'s own reading). */
  drawnAtBottom: (seat: number) => boolean;
  /** Whose release an echo from `seat` is (`presence.ts`'s own reading). */
  ownerOf: (seat: number) => number | null;
}): { dispose(): void } {
  const { canvas, host, isLive, drawnAtBottom, ownerOf } = options;

  /**
   * Another seat's hand took hold of a stack item, moved it or let
   * go — any item, theirs or this seat's own — so this screen's copy follows,
   * with the server's word on who holds it (`holders`). `gripStackItem`
   * registers the item fresh when this screen has no point for it (a JOINER's
   * replay, after a reload) and just moves it otherwise.
   *
   * A replay can reach this BEFORE the board itself has ever rendered (the
   * match is still "Connecting…" when `forge:join`'s ack carries it) —
   * `placeSpot` has no board box to place it on yet. Retried for up to a second
   * (the connect-to-board-painted window measured against a real stack,
   * generously bounded), rather than dropped: a joiner has no later message
   * to fall back on.
   */
  function onPlaced(payload: unknown, retryDeadline = Date.now() + 1000): void {
    if (!isLive()) return;
    const parsed = PlacedEchoSchema.safeParse(payload);
    if (!parsed.success || parsed.data.matchId !== host.matchId || parsed.data.seat === host.seat) return;
    // The sender's own side drawn at the bottom (a watcher's, a replay's acting player) is not mirrored.
    const at = placeSpot(canvas, parsed.data.at, !drawnAtBottom(parsed.data.seat));
    if (at === null) {
      // The board has not painted yet: retried within this mount, and carried past its dispose for the next (`pendingPlaced`).
      pendingPlaced = payload;
      if (Date.now() < retryDeadline) setTimeout(() => onPlaced(payload, retryDeadline), 50);
      return;
    }
    if (pendingPlaced === payload) pendingPlaced = null;
    // Whose the item is, for one this screen has no record of yet: the sender's, as before either seat could drag.
    const owner = ownerOf(parsed.data.seat);
    const itemSide = owner !== null && owner === (host.viewerPlayerId?.() ?? null) ? 'you' : 'them';
    const handOf = (seat: number): string => (seat === host.seat ? 'you' : `seat:${seat}`);
    gripStackItem(parsed.data.spell, handOf(parsed.data.seat), at, parsed.data.grip ?? 'move', itemSide, parsed.data.holders?.map(handOf));
  }

  /**
   * This seat's hand on a stack item (`stack-registry.ts`'s `gripStackItem`, `gestures/install.ts`'s drag —
   * any item, either seat's): tell the other screens where it took hold, moved and let go. Only this
   * screen's own hand is ever told on, so a move relayed from the other seat never bounces back out.
   * Throttled to `PRESENCE_SEND_MS` like the pointer, the latest point of each id winning, and its
   * grip kept: a pick-up or a let-go is never lost behind a move, since the server keeps who holds
   * what by them. Every message is a full repaint of the stack layer on the other screen, which
   * eases between them (`stack-registry.ts`'s `drawnPoint`), and one per pointer event outruns
   * that screen's frames: the chip lags there.
   */
  const placedDue = new Map<number, { at: PresenceSpot; grip: Grip }>();
  const placedSend = throttle(PRESENCE_SEND_MS, () => {
    for (const [spell, { at, grip }] of placedDue) host.transport.emit(PLACED_EVENT, { matchId: host.matchId, type: 'placed', spell, at, grip });
    placedDue.clear();
  });
  const unwatchSpellMoved = onSpellMoved((id, at, grip) => {
    if (!isLive() || host.seat === null) return;
    const spot = spotOf(canvas, at);
    if (spot === null) return;
    // A let-go wins over anything before it in the window; a pick-up over the moves after it.
    const pending = placedDue.get(id)?.grip;
    placedDue.set(id, { at: spot, grip: grip === 'drop' || pending === undefined ? grip : pending === 'grab' ? 'grab' : grip });
    // A let-go goes at once: the other screen's hand is off it the moment this one is.
    if (grip === 'drop') placedSend.flush();
    else placedSend.soon();
  });

  /**
   * The battlefield cards this board draws clickable go to the other screens, and theirs come to
   * `placed.ts`, so the chips on every screen keep clear of what either player can click
   * (`@hadoku/shared`'s `offered.ts`). At most one goes every `PRESENCE_SEND_MS`, so a burst of
   * prompts never meets the server's cap, and it carries every card drawn clickable since the last
   * one: a target pressed at once is clickable for less than the window, and a latest-wins send
   * dropped it, so the other screen slid a chip across it. The other screen keeps them clear
   * for the turn either way (`placed.ts`'s `clickable`).
   */
  let offeredDue: readonly number[] | null = null;
  const offeredSend = throttle(PRESENCE_SEND_MS, () => {
    if (offeredDue === null) return false;
    host.transport.emit(OFFERED_EVENT, { matchId: host.matchId, type: 'offered', cards: [...offeredDue] });
    offeredDue = null;
  });
  const unwatchOwnClickable = onOwnClickable((cards) => {
    if (!isLive() || host.seat === null) return;
    offeredDue = offeredDue === null ? cards : [...new Set([...offeredDue, ...cards])];
    offeredSend.soon();
  });
  function onOffered(payload: unknown): void {
    if (!isLive()) return;
    const parsed = OfferedEchoSchema.safeParse(payload);
    if (!parsed.success || parsed.data.matchId !== host.matchId || parsed.data.seat === host.seat) return;
    setPeerClickable(parsed.data.seat, parsed.data.cards);
  }

  host.transport.on(PLACED_EVENT, onPlaced);
  host.transport.on(OFFERED_EVENT, onOffered);
  // A replay an EARLIER mount of this module received and could not yet place (the board had not
  // painted) — this mount gets its own fresh attempt, since the server only ever sends it once.
  if (pendingPlaced !== null) onPlaced(pendingPlaced);

  return {
    dispose() {
      unwatchSpellMoved();
      unwatchOwnClickable();
      offeredSend.cancel();
      placedSend.cancel();
    },
  };
}
