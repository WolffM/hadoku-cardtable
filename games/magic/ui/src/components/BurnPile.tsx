/**
 * The cards a seat has burned, and the glyphs a draft step is drawn with.
 *
 * A burn step (a cube's format, `@hadoku/shared`'s `DraftStepSchema`) takes a card out of the draft:
 * it goes to nobody's pool. The seat that burned it, and whoever watches that seat, see it here
 * (`DraftView` `viewer.burned`), dimmed, in a row of its own over the pack (`draft.css`'s
 * `draft__body--burns`), so it is on the first screen at any window; every card opens the one inspector on
 * hover, like any card (the same synthetic `w<n>` id `PoolView` and the pack give their slots). No
 * words: the flame says what the pile is.
 *
 * ## A burn's flight
 *
 * A card the drafter burns flies from its pack slot to the pile and fades out there, where its dimmed
 * tile already lies. The flight is a copy of the card in the screen's top layer (`topLayerOf`), over the
 * pack's cards it crosses, not the pile's own tile (a pick's FLIP into the picks, `PoolView`, moves the
 * real tile). No flight for a viewer who asked for less motion: the screen hands no rect
 * (`recentlyAdded` null), as it does for the picks.
 */

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { DraftStep } from '@hadoku/shared';
import { Icon } from '@wolffm/themes';
import { animate } from '@hadoku/ui-shell/motion';
import { topLayerOf } from '@hadoku/game-ui/topLayer.tsx';

import type { DraftCard } from '../draft/types.ts';
import { CardTile } from './CardTile.tsx';
import type { PoolEnterRect } from './PoolView.tsx';
import './BurnPile.css';

/** A step's glyph: a keep's tick, a burn's flame (the server's random burn shuffles beside it), a pass's arrow. */
export function StepGlyph({ kind }: { kind: DraftStep['kind'] }) {
  if (kind === 'pick') return <Icon name="check" className="step-glyph" />;
  if (kind === 'pass') return <Icon name="arrow-right" className="step-glyph" />;
  return (
    <span className="step-glyph step-glyph--burn">
      <Icon name="fire" />
      {kind === 'burn-random' && <Icon name="shuffle" />}
    </span>
  );
}

/** How long a burn's flight to the pile takes, fading out as it lands. */
export const BURN_FLIGHT_MS = 360;

/** Inspector ids past any the pack (`w0…`) or the pool (`w1000…`, `PoolView`) hands out, so a burned card's never collides with theirs. */
const INSPECT_BASE = 5000;

/** The card just burned and where its pack slot was, or null for no flight. */
export interface BurnArrival {
  cardId: string;
  from: PoolEnterRect;
}

/** The burned card's copy, from its pack slot to its tile in the pile, fading out; gone once it lands. */
function BurnFlight({ card, from, to, onDone }: { card: DraftCard; from: PoolEnterRect; to: Element; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const layer = topLayerOf(to);
  const origin = layer?.getBoundingClientRect() ?? { left: 0, top: 0 };
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const end = to.getBoundingClientRect();
    const scale = from.width > 0 ? end.width / from.width : 1;
    const run = animate(
      el,
      [
        { transform: 'none', opacity: 1 },
        { transform: `translate(${(end.left - from.left).toFixed(1)}px, ${(end.top - from.top).toFixed(1)}px) scale(${scale.toFixed(3)})`, opacity: 0 },
      ],
      { duration: BURN_FLIGHT_MS, easing: 'ease-in', fill: 'forwards' },
    );
    let live = true;
    void run.finished.then(() => {
      if (live) onDone();
    });
    return () => {
      live = false;
      run.cancel();
    };
  }, [from, to, onDone]);
  if (layer === null) return null;
  return createPortal(
    <div
      ref={ref}
      className="burnpile__flight"
      data-testid="draft-burn-flight"
      style={{ left: `${(from.left - origin.left).toFixed(1)}px`, top: `${(from.top - origin.top).toFixed(1)}px`, '--card-w': `${from.width.toFixed(1)}px`, '--card-h': `${from.height.toFixed(1)}px` } as CSSProperties}
    >
      <CardTile card={card} burn />
    </div>,
    layer,
  );
}

export function BurnPile({ cards, recentlyAdded = null }: { cards: readonly DraftCard[]; recentlyAdded?: BurnArrival | null }) {
  const list = useRef<HTMLOListElement>(null);
  const [flight, setFlight] = useState<{ card: DraftCard; from: PoolEnterRect; to: Element } | null>(null);
  // Each arrival flies once: the server's answer redrawing the pile under it does not restart it.
  const flown = useRef<BurnArrival | null>(null);
  useLayoutEffect(() => {
    if (recentlyAdded === null || flown.current === recentlyAdded) return;
    const at = cards.findIndex((c) => c.cardId === recentlyAdded.cardId);
    const to = list.current?.children[at];
    if (at < 0 || to === undefined) return;
    flown.current = recentlyAdded;
    setFlight({ card: cards[at]!, from: recentlyAdded.from, to });
  }, [recentlyAdded, cards]);
  const landed = useRef(() => setFlight(null)).current;
  return (
    <section className="burnpile" data-testid="draft-burned" data-count={cards.length} aria-label="Burned">
      <span className="burnpile__mark" aria-hidden="true">
        <StepGlyph kind="burn" />
        <span className="burnpile__count">{cards.length}</span>
      </span>
      <ol className="burnpile__cards" ref={list}>
        {cards.map((card, i) => (
          <li key={card.cardId} className="burnpile__card" data-testid="draft-burned-card" data-card-id={`w${INSPECT_BASE + i}`}>
            <CardTile card={card} />
          </li>
        ))}
      </ol>
      {flight !== null && <BurnFlight card={flight.card} from={flight.from} to={flight.to} onDone={landed} />}
    </section>
  );
}
