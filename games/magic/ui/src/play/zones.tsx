/*
 * The board's zones: a zone's slot (`ZoneShell`), a hand, a graveyard, an exile or the Command zone as a list
 * (`Zone`), a battlefield in its tiers or its four lanes (`Battlefield`), and someone else's hand as backs
 * (`HiddenHand`). `Board.tsx`'s header has the rules every zone keeps: the canvas is static, so each zone
 * draws its slot whether or not it holds anything; a zone has no panel and no label; a battlefield's rows,
 * piles and `--cols` are the DOM seam the other lanes read. `Board.tsx`'s `PlayerArea` places them in a seat.
 */

import { Fragment, type CSSProperties, type MouseEvent, type ReactNode } from 'react';

import { CardBack } from '../components/CardBack.tsx';
import { CardOnBoard } from './CardOnBoard.tsx';
import type { BoardCard, BoardPlayer } from './board-view.ts';
import { LEAVING_GAP_ATTR, withLeaving, type Departure } from './live/departures.ts';
import { heldHandSlot } from './arrangement-store.ts';
import { pendingFor } from './placement.ts';
import type { BoardInteraction } from './interaction.ts';
import { BOARD_ROWS, cardsIn, cols, drawnRows, group, placeInto, portraitGroup, rowsForLayout, withTucked, type Arrangement, type BoardLayout, type BoardRow, type Pile } from './arrangement.ts';

/** Which side of the table a zone is on. */
export type ZoneOwner = 'you' | 'them';
/** The zones drawn as piles, each of which opens as a `PileView`. */
export type PileZone = 'graveyard' | 'exile' | 'command';
/** A pile's name, as its zone and its viewer say it. */
export const PILE_LABEL: Readonly<Record<PileZone, string>> = { graveyard: 'Graveyard', exile: 'Exile', command: 'Command zone' };

/**
 * Portrait's four lanes, by the test ids the phone specs find them by: the SAME two
 * tiers `layout === 'single'` already draws, named by whose battlefield it is and whether it is the
 * back (lands) tier or the front (everything else) one.
 */
function laneTestId(ownerSide: ZoneOwner, tier: 'front' | 'back'): string {
  const who = ownerSide === 'them' ? 'their' : 'my';
  const what = tier === 'back' ? 'lands' : 'permanents';
  return `lane-${who}-${what}`;
}

const ROW_LABEL: Readonly<Record<(typeof BOARD_ROWS)[number], string>> = {
  lands: 'Lands',
  artifacts: 'Artifacts',
  creatures: 'Creatures',
  other: 'Other',
};

/**
 * One zone's slot. The list is always rendered, empty or not: its box is the
 * zone's box, and an empty zone that drew something else instead (a word, a
 * shorter element, nothing at all) would be a different size from a full one.
 */
export function Zone({
  owner,
  ownerSide,
  zone,
  label,
  cards,
  interaction,
  arranging,
  onOpen,
  portrait = false,
  commanderTaxes,
}: {
  owner: string;
  ownerSide: ZoneOwner;
  zone: string;
  label: string;
  cards: readonly BoardCard[];
  interaction: BoardInteraction | undefined;
  /**
   * A graveyard, an exile or the Command zone only: opens its `PileView`. A click anywhere on the pile does, except
   * on a card Forge offers — that click is the card's own, exactly as everywhere on the board.
   */
  onOpen?: () => void;
  /**
   * Only on the viewer's own HAND — the one `Zone` whose order is the player's. A graveyard and
   * an exile pile are Forge's own order, so no card in them is arrangeable and the list takes no
   * drop. `cards` arrives already in the player's order (`handOrder`).
   */
  arranging?: boolean;
  /**
   * Portrait, where the hand is a scrolling carousel like every lane: only ever passed `true` on the viewer's own hand (`PlayerArea` only renders `Zone` with
   * `zone="hand"` for `player.isViewer`). Gives the hand's own `<ul>` the `lane-my-hand` test id
   * `usePortraitLanes` (`portrait.ts`) finds every lane scroller by, so it gets the identical peek
   * and edge chevrons every board lane already has — not a second scroller.
   */
  portrait?: boolean;
  /** The command zone only: each commander's tax by its id (`seat.tsx`'s `commanderTaxes`), drawn on its card. */
  commanderTaxes?: ReadonlyMap<number, number>;
}) {
  const held = heldHandSlot();
  return (
    <ZoneShell
      owner={owner}
      ownerSide={ownerSide}
      zone={zone}
      label={label}
      count={cards.length}
      canAct={zone !== 'hand' && cards.some((c) => interaction?.actionable?.has(c.id) === true)}
      offers={zone === 'hand' && cards.some((c) => interaction?.selectable.has(c.id) === true)}
      onClick={
        onOpen === undefined || cards.length === 0
          ? undefined
          : (event) => {
              if (event.target instanceof Element && event.target.closest('[data-selectable]') !== null) return;
              onOpen();
            }
      }
    >
      <ul
        className={portrait && zone === 'hand' ? 'zone__cards edge-cue' : 'zone__cards'}
        /*
         * The count `zones.css` sizes this list from — see `Battlefield` below.
         * A HAND only: a graveyard and an exile are piles, sized by their own box
         * and not by a row count, so writing it there would be dead markup.
         */
        style={zone === 'hand' ? ({ '--cols': cards.length } as CSSProperties) : undefined}
        data-arrange-slot={arranging ? 'hand' : undefined}
        data-testid={portrait && zone === 'hand' ? 'lane-my-hand' : undefined}
      >
        {cards.map((c) => (
          <Fragment key={c.id}>
            {zone === 'hand' && held?.cardId === c.id ? <li data-hand-gap="" aria-hidden="true" style={{ height: held.height }} /> : null}
            <CardOnBoard entry={c} interaction={interaction} arranging={arranging} slot={arranging ? 'hand' : undefined} inExile={zone === 'exile'} commanderTax={commanderTaxes?.get(c.id)} />
          </Fragment>
        ))}
      </ul>
    </ZoneShell>
  );
}

/**
 * A zone's slot. **No panel and no caption.**
 *
 * A zone is identified by WHERE IT IS and what is in it — the hand is the row
 * nearest you, the graveyard is the pile under your portrait — which is how a
 * table works and why it needs no captions. So this draws no `<h4>`, no border
 * and no fill; the fill each row still has is its SURFACE (a battlefield is
 * sunken, a hand is raised), which is a different rule and is `zones.css`'s.
 *
 * Two things stay, and neither is cosmetic:
 *
 *   - **the accessible name.** Dropping a visible caption is not dropping the
 *     zone from the accessibility tree, so the `<section>` keeps
 *     `aria-label="<owner> <label>"` and `label` is still a required prop for
 *     exactly that reason;
 *   - **`data-zone`, `data-owner` and `data-count`.** `e2e/play.spec.ts`,
 *     `e2e/table-fit.spec.ts` and `e2e/arrow.spec.ts` locate every card through
 *     `data-zone`, and `data-count` is how a spec reads a zone's size now that
 *     no element writes it out.
 */
export function ZoneShell({
  owner,
  ownerSide,
  zone,
  label,
  count,
  canAct = false,
  offers = false,
  onClick,
  className,
  children,
}: {
  owner: string;
  ownerSide: ZoneOwner;
  zone: string;
  /** Not drawn — the zone's accessible name. See above. */
  label: string;
  count: number;
  /**
   * A pile holding a card Forge offers to be played from it (flashback, a library top under
   * Courser). A library wears the ring on its box; a graveyard or exile pile only says so
   * (`data-can-act`), the ring being on the offered card's own strip (`zones.css`).
   */
  canAct?: boolean;
  /**
   * A card in it is offered for the open pick (`data-offers`): what portrait's hand reads to rise over the focus
   * layer, as an attribute of its own rather than a `:has()` over its cards, which the browser would test again on
   * every change to any card in it.
   */
  offers?: boolean;
  /** A pile's opener — see `Zone`'s `onOpen`. */
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  /** A class the stylesheet keys this zone by besides its own (`zone--backs`). */
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={className === undefined ? `zone zone--${zone}` : `zone zone--${zone} ${className}`}
      onClick={onClick}
      aria-label={`${owner} ${label}`}
      data-zone={zone}
      data-owner={ownerSide}
      data-count={count}
      data-can-act={canAct || undefined}
      data-offers={offers || undefined}
    >
      {children}
    </section>
  );
}

/**
 * A battlefield. By DEFAULT (`layout === 'single'`) it is one
 * undivided lane: every permanent in placement order, no type sections, no
 * lane labels. As the ALTERNATE (`type-separated`) it is four labelled rows
 * in the same fixed slot, all four always drawn, for the tests and the
 * players that still want it.
 *
 * Both are the default ordering plus the player's own arrangement on top of
 * it; `arranging` is true only on the viewer's own side.
 */
export function Battlefield({
  player,
  ownerSide,
  interaction,
  arranging,
  arranged,
  layout,
  leaving,
  foreign,
  portrait,
}: {
  player: BoardPlayer;
  ownerSide: ZoneOwner;
  interaction: BoardInteraction | undefined;
  arranging: boolean;
  arranged: Arrangement;
  layout: BoardLayout;
  /** This battlefield's permanents still drawn leaving (`live/departures.ts`): their places are kept as gaps. */
  leaving: readonly Departure[];
  /** Every OTHER player's battlefield, for `group()` alone: an attachment follows its host, not its controller. */
  foreign: readonly BoardCard[];
  /**
   * Portrait: `layout` is always `'single'` here (`Board` forces
   * it), and each of the two tiers becomes its own sideways-scrolling lane —
   * `lane-their-lands`/`lane-their-permanents`/`lane-my-permanents`/
   * `lane-my-lands` (the test-id contract) — rather than the desktop's
   * vertical stack. No markup here changes shape; only the tier's own
   * `data-testid`, the contract's id, is added (`portrait.ts`'s `portraitLanesIn` finds every lane by it).
   */
  portrait: boolean;
}) {
  const leavingIds = new Set(leaving.map((d) => d.cardId));
  const present = withLeaving(withTucked(player.battlefield, player.exile), leaving);
  const grouped = drawnRows(portrait ? portraitGroup(present, foreign) : group(present, player.id, arranged, layout, foreign), layout);
  const pending = pendingFor(player.id);
  // A waiting placement holds its column open as a gap; one onto a pile holds nothing.
  const expected =
    pending === undefined || pending.expiresAt < Date.now() || pending.target.kind === 'stack' || !rowsForLayout(layout).includes(pending.slot)
      ? null
      : { slot: pending.slot, ...placeInto(grouped[pending.slot], pending.target, [], (c) => c.id) };
  const rows = expected === null ? grouped : { ...grouped, [expected.slot]: expected.row };
  const isExpectedGap = (row: BoardRow, i: number): boolean => expected?.slot === row && expected.index === i;
  /** One column: a gap the player left, the place a leaving card keeps, or a pile — less any card of it that is leaving. */
  const pileItem = (whole: Pile, row: BoardRow, i: number) => {
    if (whole.length === 0) {
      return <li key={`gap-${i}`} className="zone__gap" data-gap="" data-expected={isExpectedGap(row, i) ? '' : undefined} aria-hidden="true" />;
    }
    const pile = whole.filter((c) => !leavingIds.has(c.id));
    if (pile.length === 0) {
      const id = whole[0]!.id;
      return <li key={`leaving-${id}`} className="zone__gap" data-gap="" {...{ [LEAVING_GAP_ATTR]: id }} aria-hidden="true" />;
    }
    return (
      <CardOnBoard key={pile[0]!.id} entry={pile[0]!} interaction={interaction} arranging={arranging} slot={row} pile={pile} pileSize={pile.length} />
    );
  };
  /*
   * Two tiers, back (lands) and front (everything else), each its own list and
   * each a slot a card may be put in even while it is empty. The viewer's front
   * tier is the upper one — towards the centre line — and the opponent's is the
   * mirror: their back row is on top and their front row nearest the middle.
   * `--cols` is the busier tier's, so a land under a creature is the same width.
   */
  const tiers: readonly ('front' | 'back')[] = ownerSide === 'them' ? ['back', 'front'] : ['front', 'back'];

  return (
    <ZoneShell owner={player.name} ownerSide={ownerSide} zone="battlefield" label="Battlefield" count={player.battlefield.length}>
      {layout === 'single' ? (
        /*
         * No row wrapper and no `data-board-row` anywhere — that absence is what
         * `Board.test.ts` reads as "the default has no type sections". A tier is
         * not a type section: it is `data-arrange-slot`, and where a card goes by
         * default rather than a bucket it is confined to.
         */
        <div className="zone__tiers">
          {tiers.map((tier) => (
            <ul
              key={tier}
              className={portrait ? 'zone__cards edge-cue' : 'zone__cards'}
              data-tier={tier}
              data-testid={portrait ? laneTestId(ownerSide, tier) : undefined}
              /* Portrait folds an empty lane and sizes a sparse or crowded one by it (`portrait.css`, `measurePortraitLane`). */
              data-count={portrait ? rows[tier].length : undefined}
              style={{ '--cols': cols(rows, layout) } as CSSProperties}
              data-arrange-slot={arranging ? tier : undefined}
            >
              {rows[tier].map((pile, i) => pileItem(pile, tier, i))}
            </ul>
          ))}
        </div>
      ) : (
        /*
         * `--cols` is the count `zones.css` cannot take for itself: a lane is
         * `contain: size`, so nothing inside it contributes to its width, and the
         * zone-wide row count has to be summed across the four lanes, which no
         * selector can do. The stylesheet turns these two numbers into the row
         * count and each lane's share — see `.zone__rows` there.
         */
        <ul className="zone__rows" style={{ '--cols': cols(rows, layout) } as CSSProperties}>
          {BOARD_ROWS.map((row) => (
            <li
              key={row}
              className="zone__row"
              data-board-row={row}
              data-empty={rows[row].length === 0 || undefined}
              /*
               * A lane's share of the battlefield's width is how many COLUMNS it
               * draws, and that is `ceil(piles / rows)` — the stylesheet divides,
               * because only it knows how many rows the zone settled on. A stack
               * takes one card's width, which is the whole point of stacking, so
               * this is the PILE count and not the card count. A lane holding
               * nothing takes its label's width and the stylesheet decides that,
               * not this number.
               */
              style={{ '--cols': rows[row].length } as CSSProperties}
              data-arrange-slot={arranging ? row : undefined}
            >
              <h5 className="zone__row-head">
                {ROW_LABEL[row]} <span className="zone__count">{cardsIn(rows[row])}</span>
              </h5>
              <ul className="zone__cards">{rows[row].map((pile, i) => pileItem(pile, row, i))}</ul>
            </li>
          ))}
        </ul>
      )}
    </ZoneShell>
  );
}

/**
 * Someone else's hand: a count, drawn as that many backs — except a card this
 * screen was shown and still knows (`BoardPlayer.handShown`: a Thoughtseize's
 * look, a revealed top card drawn), which is drawn face up in its place. The
 * strip is always in the markup so the slot is one height at nought backs and
 * at ten.
 *
 * A back is a real card's back, and a CARD, so it is drawn as one — a card's proportion, a card's radius, a bordered
 * field with an inset panel inside it and a mark in the middle of that panel
 * (`components/card-back.css`). What it is NOT is Magic's own back: that is WotC art and this
 * repo draws none of it (CLAUDE.md). Ours is a pattern we made, which is the
 * same trade `PlayerFace` makes against an avatar and `CardTile` makes against a
 * card frame.
 *
 * Not always the opponent's: a watcher holds no hand, so this is
 * drawn on the viewer's side too — face up where its wire names the card,
 * which for a watcher is every hand card. `ownerSide` is the seat's, like every other zone of it —
 * `[data-owner="them"]` is how the presence layer finds the OTHER seat's hand,
 * and a strip at the bottom claiming to be theirs would be found first — and
 * `zone--backs` is what the stylesheet sizes the strip by on either side
 * (`zones.css`), never the side it happens to be on.
 */
export function HiddenHand({ player, ownerSide, interaction }: { player: BoardPlayer; ownerSide: ZoneOwner; interaction: BoardInteraction | undefined }) {
  return (
    <ZoneShell owner={player.name} ownerSide={ownerSide} zone="hand" label="Hand" count={player.handCount} className="zone--backs">
      <ul className="card-backs" style={{ '--cols': player.handCount } as CSSProperties}>
        {Array.from({ length: player.handCount }, (_, i) => {
          const shown = player.handShown?.[i] ?? null;
          return shown === null ? (
            <CardBack key={`back-${i}`} as="li" faceDown />
          ) : (
            <CardOnBoard key={shown.id} entry={shown} interaction={interaction} />
          );
        })}
      </ul>
    </ZoneShell>
  );
}
