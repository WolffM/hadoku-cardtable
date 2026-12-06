import { useEffect, useRef, type RefObject } from 'react';

import { nextFrame } from '@hadoku/ui-shell/motion';
import { opponentOf, viewerOf, type BoardView } from '../board-view.ts';
import type { BoardLayout } from '../arrangement.ts';
import { installArrangementSync } from './arrangement-sync.ts';
import { overlayOf } from './board-dom.ts';
import { clearAutoTargetArrows, drawAutoTargetArrows } from './gestures/arrow.ts';
import { combatArrows } from './gestures/auto-targets.ts';
import { castLandingWeight } from './gestures/cast.ts';
import { installGestures } from './gestures/index.ts';
import { blockArrows } from './gestures/install.ts';
import { stackAsk } from './gestures/stack.ts';
import { playerIdOfSeat, subscribe, viewerPlayerIdOf } from './match.ts';
import { reportClient } from './match-reports.ts';
import type { LiveMatch } from './match-types.ts';
import { reportStackDrags } from './placed.ts';
import { installPresence, type Side } from './presence.ts';
import { RAMMING_ATTR } from './ram.ts';

/** The spells on the stack of the side drawn at the bottom (`'you'`) or the top (`'them'`), by their cards' ids: what `presence.ts` hands a stand-in over to. */
function stackCardsOf(view: BoardView, side: Side): number[] {
  const bottom = viewerOf(view)?.name ?? null;
  return view.stack.filter((item) => !item.isAbility && item.sourceCardId !== null && (item.controllerName === bottom) === (side === 'you')).map((item) => item.sourceCardId!);
}

/**
 * A window that cannot act still sees the combat:
 * the lasting attack and block arrows, from the same producers into the same reconciler the gesture layer
 * paints a seat's with (`./gestures/`), on every frame and every ram, with no pointer layer under them. A
 * creature that has set off at what it hit draws none, as on a seat's screen. Returns the uninstall.
 */
function watchCombat(canvas: HTMLElement, match: LiveMatch): () => void {
  const rammed = new Set<number>();
  let owed: (() => void) | null = null;
  const paint = (): void => {
    owed = null;
    const overlay = overlayOf(canvas);
    if ((match.view?.combat ?? []).length === 0) rammed.clear();
    if (overlay !== null) drawAutoTargetArrows(overlay, [...combatArrows(canvas, match, rammed), ...blockArrows(canvas, match, rammed)]);
  };
  const soon = (): void => {
    owed ??= nextFrame(paint);
  };
  const unsubscribe = subscribe(match, soon);
  const rams = new MutationObserver((records) => {
    for (const r of records) if (r.target instanceof Element && r.target.hasAttribute(RAMMING_ATTR)) rammed.add(Number(r.target.getAttribute('data-board-card')));
    soon();
  });
  rams.observe(canvas, { subtree: true, attributes: true, attributeFilter: [RAMMING_ATTR] });
  paint();
  return () => {
    unsubscribe();
    rams.disconnect();
    owed?.();
    clearAutoTargetArrows(overlayOf(canvas));
  };
}

/**
 * The pointer belongs to the gesture layer. Dragging a card, box-drawing over attackers, the targeter
 * arrow: none of it is in `LiveBoard`. It lives in `./gestures/` — framework-free, delegated from the
 * board's own root — and the board's whole part in it is the effect here that installs it on the canvas
 * and disposes it when the match handle changes (`installGestures`, `GestureHandle`). The seam is the
 * element, not a prop — the gesture layer is handed `.live` itself and finds the board, the cards and the
 * overlay root under it. So nothing here knows what a drop means, and nothing there knows React. No
 * `onChange`: the board redraws off `match.revision`, and the arrow is drawn in the overlay by the gesture
 * layer itself, so there is nothing for a callback to do.
 *
 * The arrangement both seats see and the other seat's presence are installed on the same element.
 */
export function useBoardLayers(match: LiveMatch, acts: boolean, rootRef: RefObject<HTMLElement | null>, boardLayout: BoardLayout): void {
  useEffect(() => {
    const canvas = rootRef.current;
    if (canvas === null) return undefined;
    // A watcher's pointer belongs to nobody: no drag, no box, no aim. The combat it watches is drawn all the same.
    if (!acts) return watchCombat(canvas, match);
    // Read through a ref, so toggling Fast Mode mid-match does not tear the layer down mid-gesture.
    const handle = installGestures({ canvas, match, report: (kind, data) => reportClient(match, kind, data) });
    return () => handle.dispose();
  }, [match, acts]);
  useEffect(() => {
    if (!acts) return undefined;
    return reportStackDrags((data) => reportClient(match, 'drag', data));
  }, [match, acts]);

  /*
   * The other seat's presence (`presence.ts`): their pointer, a
   * card back while they hold one, their arrow while they aim — and this
   * seat's own, sent to them. A watcher is shown it and sends nothing (its
   * `seat` is null).
   */
  // Where each seat put its battlefield cards, both ways (`arrangement-sync.ts`).
  const boardLayoutNow = useRef(boardLayout);
  boardLayoutNow.current = boardLayout;
  useEffect(() => {
    const handle = installArrangementSync({
      matchId: match.matchId,
      get seat() {
        return acts ? match.seat : null;
      },
      playerOfSeat: (seat) => playerIdOfSeat(match, seat),
      transport: match.transport,
      view: () => match.view,
      layout: () => boardLayoutNow.current,
      watch: (onChange) => subscribe(match, onChange),
    });
    return () => handle.dispose();
  }, [match, acts]);

  useEffect(() => {
    const canvas = rootRef.current;
    if (canvas === null) return undefined;
    const handle = installPresence({
      canvas,
      host: {
        matchId: match.matchId,
        get seat() {
          return acts ? match.seat : null;
        },
        transport: match.transport,
        nameOfSeat: (seat) => {
          const id = playerIdOfSeat(match, seat);
          // Before `forge:seats` names the seat, a seated board hears only the other seat.
          return (id === null ? opponentOf(match.view) : match.view?.players.find((p) => p.id === id))?.name ?? null;
        },
        theirPlayerId: () => opponentOf(match.view)?.id ?? null,
        playerOfSeat: (seat) => playerIdOfSeat(match, seat),
        viewerPlayerId: () => viewerPlayerIdOf(match),
        activePlayerId: () => match.view?.activePlayerId ?? null,
        // `from` (the arrow's tail) is sent only while this seat is actually aiming — the
        // same condition `paint()` (`gestures/install.ts`) already uses for its own arrow.
        aiming: () => match.selectables !== null || stackAsk(match) !== null,
        watch: (onChange) => subscribe(match, onChange),
        cardsOf: (side) => {
          const view = match.view;
          if (view === null) return [];
          return [...view.players.filter((p) => p.isViewer === (side === 'you')).flatMap((p) => p.battlefield.map((c) => c.id)), ...stackCardsOf(view, side)];
        },
        stackCardsOf: (side) => (match.view === null ? [] : stackCardsOf(match.view, side)),
        landingWeightOf: (cardId) => castLandingWeight(match.view, cardId),
        // A watcher sends no presence of its own, so it has none to report on.
        report: acts ? (kind, data) => reportClient(match, kind, data) : undefined,
      },
    });
    return () => handle.dispose();
  }, [match, acts]);
}
