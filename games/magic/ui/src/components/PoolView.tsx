/**
 * The picked pool — everything this seat has taken, and only this seat.
 *
 * Piled by the drafter's own sort, chosen in the `CardSortBar` above them (type,
 * mana value, colour or pick order; the operator, after Draft Major #1: one sort
 * and filter for drafting and deck building), and mana value until they choose,
 * which is what a build saved before the bar opens on. Choosing a sort lays the
 * piles out again; a card dragged onto a pile goes where it was let go, and a
 * pick that arrives later goes to its sorted place among the piles as they stand
 * (`deck/cardOrder.ts`'s `arrangePiles`). The arrangement is the build's
 * (`useDraftBuild`), so it is there again after a refresh. The bar's colour
 * filter only hides cards; its counts are the picks outside the sideboard. Colour
 * counts sit above.
 *
 * ## The deck in progress and its sideboard
 *
 * Picks are the deck in progress, and the drafter drags the ones they will not
 * play onto the sideboard pile at the end of the row, or back (the operator,
 * 2026-10-21, Arena-style). The split is not this view's: it is the drafter's
 * one build (`draftBuild`, saved as the pod's deck), which the deck builder
 * opens on. The drag is `deck/dragMove.tsx`'s, the builder's own.
 *
 * A card dragged out of the pack is taken by letting it go here (`packDrag.ts`,
 * the operator, 2026-11-19): over the sideboard it is filed there as it is
 * taken, anywhere else over the picks it joins the deck. While one is in the
 * air (`dropping`) the area it would land in is lit the way a pick dragged
 * between the two is, and the sideboard is drawn even before the first pick.
 *
 * ## Fitted, never scrolled
 *
 * The piles are drawn at the largest card size at which every one fits the
 * box (`cardFit.ts`'s `fitPiles`); a pile taller than the box splits into
 * side-by-side columns under its one heading.
 *
 * Pool cards are not pickable and render without a button, so a stray click on
 * your own pool cannot send anything.
 *
 * ## The shared inspector, without teaching it a second vocabulary
 *
 * `play/inspect/index.ts`'s `TILE_ID` only matches a tile's own `data-card-id`
 * against `w<digits>` — the board's convention for a live Forge id — and this
 * file may not edit that module to add one for a drafted card's real id (`c0`,
 * `c1`, …). So each tile sits inside its own wrapper carrying a synthetic
 * `w<n>` id of this view's own numbering; the tile underneath keeps its real
 * id, which is what `e2e/draft.spec.ts` and `DraftScreen.test.ts` read. The
 * wrapper is display-only and never a key anything picks or saves by. The
 * mount itself is the caller's (`PodScreen.tsx`'s), the same way `DeckEditor`
 * and `DeckPeek` each mount their own.
 *
 * `PackView.tsx`'s pack slots number their own tiles `w0, w1, …` on the SAME
 * screen (`DraftScreen` renders both at once), so this view starts numbering
 * at `POOL_ID_OFFSET` rather than 0 — two different cards sharing one id would
 * make the inspector's own id lookup (`inspectedCardFrom`, by `querySelector`)
 * find whichever the DOM happens to list first. `POOL_ID_OFFSET` is well past
 * any pack size a cube deals (15 is the largest in this repo's recipes).
 *
 * ## A pick is a FLIP, on this view's own tile
 *
 * `recentlyAdded` names the card that just arrived and where its pack slot
 * was; `PoolTile` reads both once, at mount, in a layout effect — see its own
 * header for the mechanics. `DraftScreen.tsx`'s header has the rest.
 */

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

import { DECK_COLORS } from '@hadoku/deck';

import type { DraftCard } from '../draft/types.ts';
import { arrangePiles, CARD_TYPES, DEFAULT_LAYOUT, mvLabel, passesColors, PICK_PILE, placeCard, type CardType, type GroupId, type Layout } from '../deck/cardOrder.ts';
import { DraggableCard, DropArea, useCardSplit, type Area } from '../deck/dragMove.tsx';
import { uiPx } from '@hadoku/ui-shell/settings';
import { nextFrame } from '@hadoku/ui-shell/motion';
import { CardPile, pileChrome } from './CardPile.tsx';
import { CardTile } from './CardTile.tsx';
import { cssPx, fitPiles, useBox } from './cardFit.ts';
import { CardSortBar, TypeIcon } from './CardSortBar.tsx';
import { ColorSymbol, type ColorSymbolId } from './ColorSymbol.tsx';
import { ManaPip } from './ManaPip.tsx';

/** No colour chosen: every pick shows. */
const NO_COLORS: ReadonlySet<ColorSymbolId> = new Set();

/** The largest a pick is drawn, at 100%. */
const MAX_POOL_W = 140;

export function GroupHead({ id }: { id: GroupId }) {
  if (id === 'L') return <i className="ms ms-land" aria-label="lands" />;
  if (/^[WUBRGMC]$/.test(id)) return <ColorSymbol symbol={id as ColorSymbolId} />;
  if ((CARD_TYPES as readonly string[]).includes(id)) return <TypeIcon type={id as CardType} />;
  if (id === 'Other') return <>·</>;
  if (/^P\d+$/.test(id)) return <>{`#${Number(id.slice(1)) * PICK_PILE + 1}`}</>;
  return <>{mvLabel(id)}</>;
}

/** See the header: disjoint from `PackView.tsx`'s `w0..w14`-ish numbering. */
const POOL_ID_OFFSET = 1000;

/**
 * How long a tile's entrance FLIP runs — the one duration `draft.css`'s
 * `pool__tile--enter` transition, this file's own cleanup timer, and
 * `DraftScreen.tsx`'s own (which clears `recentlyAdded` so the NEXT pick can
 * set it again) all read, so the three can never drift apart.
 */
export const POOL_ENTER_MS = 280;

/** The corner of `DOMRect` a FLIP needs — plain numbers, so a test can build one without a real layout. */
export interface PoolEnterRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PoolViewProps {
  cards: readonly DraftCard[];
  /** The drafter a watcher is looking at, or null for the viewer's own pool. */
  owner?: string | null;
  /**
   * The card that just arrived, and where its pack slot was — `null` turns
   * the FLIP off entirely (a snapshot restore, a reduced-motion viewer; see
   * `DraftScreen.tsx`).
   */
  recentlyAdded: { cardId: string; from: PoolEnterRect } | null;
  /** The picks in the sideboard, when the picks are split (a watcher's look at a drafter's split moves nothing); absent draws every pick as one pool. */
  sideboard?: readonly DraftCard[];
  /** Move a pick to the deck or the sideboard, by its `cardId`. Absent: nothing drags. */
  onMove?: (cardId: string, to: Area) => void;
  /** A card dragged out of the pack is in the air, over `over` (null: over neither area). Absent or null: none is. */
  dropping?: { over: Area | null } | null;
  /** How the picks are piled, and where a sort or a drag puts them; absent, the mana-value piles and no sort bar. */
  layout?: Layout;
  onLayout?: (layout: Layout) => void;
}

export function PoolView({ cards, recentlyAdded, owner = null, sideboard, onMove, dropping = null, layout = DEFAULT_LAYOUT, onLayout }: PoolViewProps) {
  const counts = DECK_COLORS.map(
    (c) => [c, cards.filter((card) => card.colors.includes(c)).length] as const,
  );
  const [measure, box, curve] = useBox<HTMLDivElement>();
  const [colors, setColors] = useState<ReadonlySet<ColorSymbolId>>(NO_COLORS);

  const side = new Set((sideboard ?? []).map((c) => c.cardId));
  const main = cards.filter((c) => !side.has(c.cardId));
  // The whole pool takes a drop: a pick let go anywhere off its own area moves to the other, and one let go on a pile goes there.
  const split = useCardSplit(
    (cardId, to) => onMove?.(cardId, to),
    onLayout === undefined ? undefined : (cardId, pile, before) => onLayout(placeCard(main, layout, cardId, pile, before)),
  );
  const over = split.over ?? dropping?.over ?? null;

  const groups = arrangePiles(main, layout);
  const piles = sideboard === undefined ? groups : [...groups, ['side', [...sideboard]] as [GroupId, DraftCard[]]];
  // Fitted to every pick, not the ones a filter leaves, so a filter never resizes the cards.
  const shown = colors.size === 0 ? piles : piles.map(([id, pile]): [GroupId, DraftCard[]] => [id, pile.filter((c) => passesColors(c, colors))]);
  const shownMain = shown.slice(0, groups.length);
  const shownSide = shown[groups.length]?.[1] ?? [];
  const measured = box.width > 0 && box.height > 0;
  // The gap between piles and what a pile adds to its cards, as the stylesheet draws them (at the UI scale).
  const fit = measured
    ? fitPiles(
        piles.map(([, pile]) => pile.length),
        { width: box.width, height: box.height - pileChrome(curve) },
        cssPx(curve, 'column-gap', 12),
        uiPx(MAX_POOL_W, curve),
      )
    : null;
  const style = fit === null ? undefined : ({ '--cw': `${fit.cardW.toFixed(1)}px` } as CSSProperties);

  // The synthetic inspector id is a running count over every tile this view
  // draws, in the ORDER THEY RENDER — not a index derived from `cards`, which
  // would collide once a bucket skips the first few indices.
  let tileAt = POOL_ID_OFFSET;
  const pile = (id: GroupId, bucket: readonly DraftCard[], at: number, from: Area) => (
    <CardPile
      key={id}
      testid={id === 'side' ? 'pool-side' : `pool-bucket-${id}`}
      head={id === 'side' ? 'Sideboard' : <GroupHead id={id} />}
      items={bucket}
      cols={fit?.cols[at] ?? 1}
      render={(card) => (
        <PoolTile
          key={card.cardId}
          card={card}
          tileId={`w${tileAt++}`}
          enterFrom={card.cardId === recentlyAdded?.cardId ? recentlyAdded.from : null}
          from={onMove === undefined ? null : from}
          pile={id === 'side' || onLayout === undefined ? null : id}
        />
      )}
    />
  );
  /** A pile the filter emptied is not drawn; its place in the fit is kept. */
  const drawn = (id: GroupId, bucket: readonly DraftCard[], at: number) => (bucket.length === 0 && colors.size > 0 ? null : pile(id, bucket, at, 'deck'));

  return (
    <section className="pool" data-testid="pool" aria-label="Your picked pool" data-pick-drop="" {...(onMove === undefined ? {} : split.handlers)}>
      <header className="pool__head">
        <h2 className="pool__title">
          {owner === null ? 'Your pool' : `${owner}'s pool`} <span data-testid="pool-count">{cards.length}</span>
        </h2>
        <div className="pool__colors">
          {counts.map(([color, n]) => (
            <span
              key={color}
              className={n === 0 ? 'pool__color pool__color--none' : 'pool__color'}
              data-testid={`pool-color-${color}`}
            >
              <ManaPip token={color} />
              <span className="pool__color-n">{n}</span>
            </span>
          ))}
        </div>
        {onLayout !== undefined && (
          <CardSortBar sort={layout.sort} onSort={(sort) => onLayout({ sort, piles: null })} colors={colors} onColors={setColors} counted={main} />
        )}
      </header>

      {cards.length === 0 && (onMove === undefined || dropping === null) ? (
        <p className="pool__note">Nothing picked yet.</p>
      ) : (
        <div className="pool__curve" ref={measure} style={style}>
          {sideboard === undefined ? (
            shownMain.map(([id, bucket], at) => drawn(id, bucket, at))
          ) : (
            <>
              <DropArea area="deck" over={over} className="pool__main" testid="pool-main">
                {shownMain.map(([id, bucket], at) => drawn(id, bucket, at))}
              </DropArea>
              <DropArea area="pool" over={over} className="pool__sideboard" testid="pool-sideboard">
                {pile('side', shownSide, groups.length, 'pool')}
              </DropArea>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One pool tile, and the FLIP that plays once if it just arrived.
 *
 * `enterFrom` is read in a LAYOUT effect — before the browser paints the tile
 * where it now sits — so the FIRST frame ever painted already shows the
 * INVERTED position: transform set to slide it back to the pack slot's rect,
 * transition off. The next frame (`nextFrame`, with the frame's writes, after that paint
 * has had a chance to happen) turns the transition back on and clears the
 * transform, so the browser PLAYs the move from there to here. A card is
 * never visible at its real position without having been asked to animate
 * into it first.
 *
 * It plays when `enterFrom` changes to a rect, and only then: the `null` that
 * clears `DraftScreen`'s own state after `POOL_ENTER_MS` plays nothing. A run
 * that was cleaned up and runs again (StrictMode mounts every effect twice in
 * development) plays again from the top, so the flight is the same in dev.
 * `pool__tile--enter` carries the transition and lets a click through the
 * tile in flight (`draft.css`); nothing reads the class once React drops it
 * on the state-driven re-render.
 */
function PoolTile({ card, tileId, enterFrom, from, pile }: { card: DraftCard; tileId: string; enterFrom: PoolEnterRect | null; from: Area | null; pile: GroupId | null }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [entering, setEntering] = useState(enterFrom !== null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || enterFrom === null) return;
    // Its cleanup cleared it; a run after a cleanup (StrictMode's second) needs it back.
    setEntering(true);

    // Measured where it lies, not wherever a transition has it: a cleaned-up run (StrictMode's
    // first) leaves it sliding home, and a rect read mid-slide inverts by next to nothing.
    el.style.transition = 'none';
    el.style.transform = 'none';
    const to = el.getBoundingClientRect();
    const dx = enterFrom.left - to.left;
    const dy = enterFrom.top - to.top;
    const scale = to.width > 0 ? enterFrom.width / to.width : 1;

    el.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    // Force the browser to commit the line above before the next one asks it
    // to animate away from it — without this the two writes coalesce into one
    // frame and nothing ever appears to move.
    void el.getBoundingClientRect();

    const stop = nextFrame(() => {
      el.style.transition = '';
      el.style.transform = '';
    });
    const timer = setTimeout(() => setEntering(false), POOL_ENTER_MS);
    // Cut short (the arrival cleared before this frame or timer ran — a
    // loaded browser, or a remount late in the window), the tile still ends
    // at its own place: left inverted, it sits over the pack slot and takes
    // the next pick's click.
    return () => {
      stop();
      clearTimeout(timer);
      el.style.transition = '';
      el.style.transform = '';
      setEntering(false);
    };
  }, [enterFrom]);

  return (
    <DraggableCard ref={ref} className={entering ? 'pool__tile pool__tile--enter' : 'pool__tile'} data-card-id={tileId} from={from} dragKey={card.cardId} pile={pile}>
      <CardTile card={card} />
    </DraggableCard>
  );
}
