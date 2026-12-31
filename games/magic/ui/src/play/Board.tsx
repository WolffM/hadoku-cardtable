/*
 * The board: one game state, drawn.
 *
 * Renders a `BoardView` and nothing else. It has no idea whether the view came
 * from a committed fixture or a live stream — the same split that let the
 * draft's transport be swapped without touching `DraftScreen`. No socket, no
 * protocol, no fold: see `fixtures.ts` → `fold.ts` → `adapter.ts` for how a
 * view is made.
 *
 * This file is the `Board`, which lays the seats out, and each seat's
 * `PlayerArea`. The zones are `zones.tsx`, the stack's view and sheet are
 * `stack-view.tsx`, one card is `CardOnBoard.tsx` and its badges `CardBadges.tsx`,
 * a seat's furniture and its bar are `seat.tsx`, a drop and a pile are `snap.ts`,
 * portrait's top band is `PortraitHud.tsx` and its lanes, hand peek and zoom are
 * `portrait.ts`, and the arrangement's drag is `useArrangeDrag.ts`.
 *
 * ## The canvas is static, and that is absolute
 *
 * The operator, 2026-09-24: *"the location for the stack causes the field to
 * change in size. this can never happen. the entire canvas must be fully
 * static at all times."* So the board is a grid of FIXED tracks (`board.css`)
 * and every zone renders its slot whether or not it holds anything:
 *
 *   - a zone's card list is always in the markup, empty or not, so an empty
 *     zone is the same box as a full one;
 *   - a battlefield always draws every row of its layout, both tiers by
 *     default and all four lanes in the alternate, so a player's first
 *     artifact does not add a row to the table;
 *   - an opponent's hidden hand is always its backs strip, zero backs or ten;
 *   - the stack's band is a fixed height, holding nothing or five items —
 *     items overflow by scrolling INSIDE the band;
 *   - the missing-card alert and the overlay root are positioned out of flow,
 *     so neither can push a track when it appears.
 *
 * Nothing here is sized by its content. `Board.test.ts` renders the same view
 * with an empty, a one-item and a five-item stack and holds the structure
 * identical; `e2e/table-fit.spec.ts` measures the real boxes in a browser.
 *
 * ## One undivided battlefield by default; four labelled groups as the alternate
 *
 * The operator asked, at least three times, for the battlefield NOT to be
 * type-separated by default: *"i said this should be an alternate ui and the
 * real ui should just be a single board, no seperators."* So `single` — cards
 * in one lane, in arrival/placement order — is the `boardLayout` prop's
 * default, and the settings panel is the only way to reach the alternate.
 *
 * The alternate keeps lands, artifacts and creatures apart (the operator,
 * 2026-09-25, on the battlefield's *"ordering random"*), so `type-separated`
 * is four groups inside the one fixed slot — lands, artifacts, creatures, and
 * everything else — each with its label and its count, all four always drawn.
 * A card's group is read off its OWN type line (`BoardCard.card.typeLine`,
 * which the adapter already carries); nothing is asked of the engine and no
 * rule is implemented here. `permanentType` resolves an overlap by what the
 * card is used as: an artifact land is a land, an artifact creature is a
 * creature — and it answers the same way whichever layout is on screen,
 * because Forge's own rules (the attack-declare gesture standing down on
 * creatures) still need to know what a card IS even when the board draws no
 * lanes for it. `visualRow` is the one that differs by layout: everything in
 * one bucket by default, `permanentType` in the alternate.
 *
 * In the alternate, the four groups are drawn as LANES ACROSS the slot rather than bands down it, and that
 * was measured, not chosen: the slot is 840 × 130 at 1280×800, where four
 * bands are a 21px card and four lanes are a 100px one. `zones.css` has the
 * arithmetic. The attribute stays `data-board-row` — a row of the table, which
 * is what it is — and which axis the stylesheet draws it on is the
 * stylesheet's business.
 *
 * ## The arrangement is the model's, not this file's
 *
 * Where each permanent sits is `arrangement.ts` (the rows and piles, pure),
 * kept by `arrangement-store.ts` (which also sends this seat's rows to the
 * other seat, `live/arrangement-sync.ts`); a drop's target is `snap.ts`, and a
 * play's reserved column is `placement.ts`. This file draws what they say and
 * writes a drop it caught into the store. The hand's order is the same store's
 * (`<playerId>:hand`), written by the gestures lane (`commitHandMove`).
 *
 * `CardOnBoard` never marks a hand card `data-arrange-card`, whatever Forge
 * is doing, so `useArrangeDrag` never starts from one — the press always
 * reaches the interaction lane first.
 *
 * ## The table is blocked the way the operator drew it
 *
 * `docs/planning/board-layout-2026-09-27.md` is a spec made by dragging the real
 * regions on a 1280×800 canvas, and four of its rows are this file's:
 *
 *   - **one narrow left column per seat, ~5.6% wide, in TWO cells.** The upper
 *     cell is the portrait, its life, its name, its MANA POOL and its counts
 *     (`.seat__who`, still `[data-player-bar]`); the lower cell is the piles
 *     (`.seat__piles`, the graveyard and exile), so "the graveyard is below the
 *     portrait" falls out of the geometry rather than out of a rule.
 *   - **four rows, hands outermost**: the opponent's hand, their battlefield, the
 *     centre line, your battlefield, your hand. The two battlefields face each
 *     other across the middle and each hand is as far from it as the canvas
 *     allows, which is also what keeps the two faces apart.
 *   - **the right end of every row is RESERVED** (`board.css`, `--right-gutter`).
 *     The phase rail, the controls and the log button are permanent overlays
 *     floating over that end (`live/phase-rail.css`, `live/live.css`), so a card may never come to rest
 *     under them. Transient overlays — the stack, a question — just cover what
 *     is beneath.
 *
 * ## No zone panels and no zone labels
 *
 * The operator, asked directly on 2026-09-27: *"yes drop the zone labels too"*,
 * and the panel chrome went with the captions. `ZoneShell` draws neither. What a
 * zone keeps is its accessible name, `data-zone`, `data-owner` and `data-count` —
 * see `ZoneShell` for why each one is not optional.
 *
 * A battlefield's four LANE labels are a different thing and they stay: they name
 * a grouping this file invented, not a zone the table's own shape identifies.
 *
 * ## Every label that is left is horizontal
 *
 * The operator, 2026-09-26: *"vertical words are impossible to read, lets try
 * it differently"*. Nothing on this board is set rotated. A battlefield lane's
 * label is a horizontal strip across the top of its own lane, a FIXED track
 * (`zones.css`), so it reads straight and still cannot be pushed by what the lane
 * holds. `Board.test.ts` greps the stylesheet for `writing-mode` and `rotate` to
 * keep it that way; the one rotation left on the board is a TAPPED CARD, which is
 * a card turned sideways and not a word (`card-badges.css`).
 *
 * ## No prose
 *
 * The operator, 2026-09-24: *"this text is completely unnecessary: 'Stack 0
 * / empty'"*. There is no empty-state text, no hint, no explanation and no zone
 * label anywhere on this board. When a zone holds nothing it shows its slot and
 * nothing else. Do not reintroduce a sentence here.
 *
 * ## What is clickable is Forge's answer, not ours
 *
 * `interaction` carries the ids Forge last sent in `setSelectables`. A card
 * whose id is in that set is a real `<button>` — focusable, Enter/Space work —
 * and calls `onSelectCard`; any other card is inert markup with no handler at
 * all, so there is nothing to call. Players are the same, from
 * `selectablePlayers`: a selectable seat's name and its face are both buttons,
 * and an unselectable one is neither. This file never decides what may be
 * selected: we implement no rules. With no `interaction` every card is inert.
 *
 * ## The DOM is the seam with the interaction and inspector lanes
 *
 * Other lanes draw a targeter arrow and enlarge a card under the pointer; they
 * find things without owning this markup. What is guaranteed here, and pinned
 * by a test:
 *
 *   - every card in a zone carries `data-card-id="<id>"`, and `<id>` is unique
 *     across the board (it also keeps `data-board-card`, the older name, with
 *     the same value — other suites query it). A stack item does NOT carry
 *     `data-card-id`: the card an ability came from is still on its
 *     battlefield, so the id would be there twice and uniqueness is the
 *     property the arrow needs. `data-stack-id` is the item's own id
 *     (`gestures/stack.ts`'s `stackItemBox`, the stack's arrows); the stack
 *     stays out of the generic inspector (`inspect/index.ts`'s own header
 *     explains why).
 *
 *     **`CardTile` draws its own `data-card-id` too, and it is a different
 *     namespace**: the draft's card id, `w<forge id>` (`adapter.ts`'s `faceCard`). So
 *     `[data-card-id="107"]` is this board's card 107 and nothing else, but a
 *     bare `[data-card-id]` or a `closest()` also matches the tile inside it.
 *     Match on the value, not the attribute.
 *
 *   - every player's face carries `data-player-face` and `data-player-id`, and
 *     lives in that seat's `[data-player-bar]` — the vertical bar, which is
 *     NOT a zone and carries no `data-zone`, because the set of zones on this
 *     board is itself asserted;
 *   - every zone carries `data-zone` and `data-owner` (`you` or `them`, and
 *     `table` for the stack, which belongs to no seat);
 *   - a battlefield's rows each carry `data-board-row` (`lands`, `artifacts`,
 *     `creatures`, `other`), in that order, and `data-empty` when the row
 *     holds nothing. A card the viewer may arrange carries `data-arrange-card` —
 *     on their own battlefield only;
 *
 *     **A row's `:scope > ul.zone__cards > li.board-card` children are its
 *     PILES, one per visual column** — the bottom card of each. The cards above
 *     it are `li.board-card` inside that element's own `ul.board-card__pile`,
 *     each with its own `data-card-id` and its `data-pile-depth`. A lone card is
 *     a pile of one and carries neither attribute. So a descendant query for
 *     `[data-card-id="<id>"]` still finds exactly one element anywhere on the
 *     board, and a `:scope >` query still measures one card's box;
 *
 *     **A battlefield writes `--cols` in three places and `zones.css` sizes the
 *     zone from it**: on `ul.zone__rows`, every pile on that battlefield; on
 *     each lane's `<li>`, that lane's piles; and on the viewer's own hand list,
 *     its cards. The stylesheet cannot take these itself — a lane is `contain:
 *     size`, so nothing in it contributes to its width, and no selector can sum
 *     a count across the four lanes. A lane's grow is `ceil(--cols / --rows)`
 *     there. A DOM-only probe that adds cards to a lane owes it `--cols`, the
 *     way `e2e/table-fit.spec.ts`'s crowd probe does;
 *
 *   - the arrangement's gesture is `useArrangeDrag`'s press-drag on a
 *     `[data-arrange-card]` `<li>`. A card whose press is an ARRANGEMENT needs
 *     no offer from Forge and sends nothing, which is why it is this gesture
 *     and not the pointer layer's. Nothing here reads, writes or styles
 *     `data-attack-intent`; the arrangement's own attributes are
 *     `data-arrange-card`, `data-pile-size`, `data-pile-depth`, `data-attached`
 *     and `data-pt*`;
 *
 *     **A card Forge is ASKING ABOUT is never `data-arrange-card`, and that is
 *     the seam, not a detail.** The interaction lane stands down on a press
 *     that starts on one (`live/gestures/install.ts`'s `arrangeable`), so a
 *     card that was both would lose the targeter drag. The condition is
 *     `interaction.selectionOpen && selectable` — an OPEN SELECTION, not merely
 *     Forge's actionable set, whose own docs are on
 *     `BoardInteraction.selectionOpen`;
 *   - `data-board-overlay` is a positioned root covering the canvas exactly,
 *     at the board's top level, for those lanes to render into. This file adds
 *     no pointer handler to it and draws nothing in it;
 *   - `data-board-zoom` is the same box one layer up (`--z-zoom`): the
 *     inspector and the tooltip draw there, above everything on the table —
 *     the phase rail, the controls and a decision window included.
 *
 * The inspector (`inspect/index.ts`) is BOOTED here — one mount effect on the
 * board's root element, disposed on unmount — and that is the whole of this
 * file's involvement with it: it attaches its own listeners, by delegation,
 * and renders into the zoom layer. No handler, prop or markup here is for
 * it.
 *
 * ## Hidden information
 *
 * An opponent's hand arrives as `hand: null` and a count (`adapter.ts`), and is
 * drawn as that many card backs — our own pattern, not Magic's back. There is
 * no card object to render, so no face can leak through here.
 *
 * ## Layout
 *
 * The opponent on top with their hand outermost and their bar's face beside
 * their battlefield, the viewer at the bottom with their hand outermost and their
 * bar's face beside theirs — the two battlefields meeting at the centre line.
 * Page layout is `board.css`; how a single card looks is `card.css`, sized from
 * `--card-w` so the layout can shrink cards per zone — down to `--card-min`, the
 * width at which a card's NAME stops being readable, and no further.
 */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { CardOnBoard } from './CardOnBoard.tsx';
import { Battlefield, HiddenHand, PILE_LABEL, Zone, ZoneShell, type PileZone, type ZoneOwner } from './zones.tsx';
import { StackSheet, StackView } from './stack-view.tsx';
import { HoldsContext, type BoardHolds } from './CardBadges.tsx';
import { usePortraitHandPeek, usePortraitLanes, usePortraitLayout, usePortraitZoom } from './portrait.ts';
import { PlayerName } from '@hadoku/game-ui/room/look.tsx';
import { battlefieldEntry, onOwnBattlefield, POISON, poisonOf, type BoardCard, type BoardPlayer, type BoardView, viewerOf } from './board-view.ts';
import { mountInspector } from './inspect/index.ts';
import { mountTips } from './tip/index.ts';
import { TopLayer } from '@hadoku/game-ui/topLayer.tsx';
import { installDice } from './live/dice.ts';
import type { ShownRoll } from './live/shown.ts';
import { installNumbers, type Revealed } from './live/numbers.ts';
import { heldValues } from './live/damage-hold.ts';
import type { PT } from './live/pt-impact.ts';
import { addWork } from './live/work-meter.ts';
import { pinFlight } from './flight.ts';
import { installTurns } from './turn.ts';
import { installPlaced } from './live/placed.ts';
import { closeUp, DEPARTURE_MAX_MS, departuresOf, installDepartures, type Departure } from './live/departures.ts';
import { CommanderMarks, commanderTaxes, LibraryCount, ManaPool, PlayerCounters, PlayerFace, SeatStatus, type SeatCounters } from './seat.tsx';
import { PileView } from './PileView.tsx';
import { useCardMenu } from './card-menu/CardMenu.tsx';
import { observeZoneBoxes, type ZoneBoxes } from './zone-box.ts';
import { arrangedFor, matchKey, mountBoard, setArranged, setLiveBoard, storeArranged } from './arrangement-store.ts';
import { dropPlacement, landingDrawnByPlay, pendingFor, readCarriedCast, subscribeCarriedCast } from './placement.ts';
import type { BoardInteraction } from './interaction.ts';
import { group, handOrder, unheld, untucked, withMove, type ArrangeSlot, type Arrangement, type BoardLayout, type DropTarget } from './arrangement.ts';
import { PortraitHud } from './PortraitHud.tsx';
import { useArrangeDrag } from './useArrangeDrag.ts';
import './board.css';
import './seat.css';
import './zones.css';
import './card.css';
import './card-badges.css';
import './face.css';
import './portrait.css';

/** No battlefield card is leaving: one array, so a seat with none draws the same every time. */
const NOTHING_LEAVING: readonly Departure[] = [];

/** How often a departure past `DEPARTURE_MAX_MS` whose exit is still to come is looked at again. */
const DEPARTURE_RECHECK_MS = 250;

/** A permanent drawn leaving, and when it started to. */
interface Leaving {
  readonly departure: Departure;
  readonly at: number;
}

/** The cards still drawn leaving once `cardId`'s place has closed, each after it one place nearer the front of its row (`closeUp`). */
function placeClosed(leaving: ReadonlyMap<number, Leaving>, cardId: number): ReadonlyMap<number, Leaving> {
  const gone = leaving.get(cardId);
  if (gone === undefined) return leaving;
  const rest = [...leaving.values()].filter((l) => l.departure.cardId !== cardId);
  const moved = closeUp(rest.map((l) => l.departure), gone.departure);
  return new Map(rest.map((l, i) => [l.departure.cardId, { ...l, departure: moved[i]! }]));
}

const NOTHING_HELD: ReadonlySet<number> = new Set();

const NOTHING_FOREIGN: readonly BoardCard[] = [];

/** A seat's player counters, for its face and its counts line or its portrait chip: poison apart, and only the other kinds that are not nought. */
function playerCounters(player: BoardPlayer): SeatCounters {
  return { poison: poisonOf(player), others: (player.counters ?? []).filter((c) => c.count !== 0 && c.name !== POISON) };
}

/** The seat column's library count, drawn as one of its counts. */
const SEAT_LIBRARY = { open: 'seat__count seat__count--open', flat: 'seat__count', art: 'seat__count-art' } as const;

function PlayerArea({
  player,
  interaction,
  arranging,
  arranged,
  layout,
  leaving,
  foreign,
  held,
  onOpenPile,
  onOpenDeck,
  portrait,
}: {
  player: BoardPlayer;
  interaction: BoardInteraction | undefined;
  arranging: boolean;
  arranged: Arrangement;
  layout: BoardLayout;
  leaving: readonly Departure[];
  /** Every OTHER player's battlefield, threaded to `Battlefield` (item 6: an attachment follows its host). */
  foreign: readonly BoardCard[];
  /** Cards still on their way to a pile (`Board`'s `held`): left out of the graveyard and exile until they arrive. */
  held: ReadonlySet<number>;
  onOpenPile: (zone: PileZone) => void;
  onOpenDeck?: (from: Element) => void;
  /**
   * Portrait (Settled 2, 3): the seat's own furniture — avatar, life, counts,
   * piles — moves into `PortraitHud.tsx`, which renders the SAME
   * `PlayerFace` for this player instead, so `.seat__side` is left out of the
   * tree entirely rather than drawn twice (Settled 9: never a second
   * component rendering a seat).
   */
  portrait: boolean;
}) {
  const selectable = interaction !== undefined && interaction.selectablePlayers.has(player.id);
  const counted = playerCounters(player);
  const side: ZoneOwner = player.isViewer ? 'you' : 'them';
  /*
   * No visible `(you)` (the operator): the seat's own name is
   * what the table shows. Ours from theirs still rests on the seat's end of the
   * canvas, `data-viewer` and the brighter ink — and the SECTION's accessible
   * name below still says `(you)`, because a screen reader has none of those.
   */
  const name = <PlayerName name={player.name} />;
  return (
    <section
      className="seat"
      data-testid="player"
      data-player-id={player.id}
      data-viewer={player.isViewer || undefined}
      data-selectable={selectable || undefined}
      // The active side's edge light and the other's shade (`seat.css`'s `.seat[data-active]`),
      // and the ring of the seat Forge is waiting on (`face.css`'s `.seat[data-priority]`).
      data-active={player.isActive || undefined}
      data-priority={player.hasPriority || undefined}
      aria-label={player.isViewer ? `${player.name} (you)` : player.name}
    >
      {/*
       * The seat's furniture, in the upper cell of its narrow left column: the
       * avatar with its life, the name, its status, the counts, then the mana pool — and,
       * on the viewer's side, the one control on this board that is ours.
       *
       * A column in this order (`seat.css`'s `.seat__who`), with the avatar block at
       * the seat's OUTER end so the two faces stay at opposite ends of the canvas and
       * nothing arriving mid-game moves one. Only the pool keeps its room while empty;
       * the status and the counts take what they draw, the graveyard the rest.
       *
       * The column's LOWER cell is `.seat__piles`, beside the hand — so for the
       * viewer the portrait is above and the graveyard below it, which is the
       * operator's own geometry (`board-layout-2026-09-27.md`).
       */}
      {!portrait && (
        <div className="seat__side">
          <div className="seat__who" data-player-bar="">
            <div className="seat__ident">
              <PlayerFace player={player} interaction={interaction} poison={counted.poison} />
              <h3 className="seat__name">
                {selectable ? (
                  <button
                    type="button"
                    className="seat__select"
                    aria-label={`Select ${player.name}`}
                    onClick={() => interaction.onSelectPlayer(player.id)}
                  >
                    {name}
                  </button>
                ) : (
                  name
                )}
              </h3>
            </div>
            <SeatStatus player={player} />
            {/*
             * The library's count (`LibraryCount`) and the player counters. The hand's count is gone (the
             * operator, 2026-10-17: *"Hand count should be gone, instead let's allow the deck count number to
             * be slightly bigger and the deck icon to be three stacked trapazoids"*): a hand is drawn card by
             * card, backs included, so it counts itself. `library-count` is the one handle anything has on the
             * number.
             */}
            <div className="seat__counts">
              <LibraryCount player={player} onOpenDeck={onOpenDeck} look={SEAT_LIBRARY} shown={player.libraryCount} data-testid="library-count" />
              <PlayerCounters counters={counted.others} />
              <CommanderMarks player={player} />
            </div>
            <ManaPool player={player} interaction={interaction} />
          </div>
          {player.libraryTop !== undefined && (
            /*
             * The library's top cards this screen knows, top first — revealed (Goblin Guide, Dark
             * Confidant), standing revealed (Courser of Kruphix), or looked at and kept there (a fate
             * seal, a scry) — under its owner's avatar (the operator, 2026-10-13: "when top of deck is
             * revealed put it below the avatar"), in the seat's own column: under it on yours, the
             * mirror on theirs. The top card whole, each under it a strip behind it. Not a permanent
             * and not arranged; a land Forge offers from the top is played from here like a hand card
             * (`live/gestures/cast.ts`).
             */
            <ZoneShell
              owner={player.name}
              ownerSide={side}
              zone="library"
              label="Library"
              count={player.libraryCount}
              canAct={interaction?.actionable?.has(player.libraryTop[0]!.id) === true}
            >
              <ul className="zone__cards">
                {/* Keyed: the next top is another card, never this element reused with the last one's gesture styles. */}
                {player.libraryTop.map((entry) => (
                  <CardOnBoard key={entry.id} entry={entry} interaction={interaction} libraryTop />
                ))}
              </ul>
            </ZoneShell>
          )}
          {/*
           * The piles, in the REST of the seat's one left column — under the avatar and
           * the counts, with everything they leave. The opponent's column
           * is the vertical mirror (`seat.css`, `column-reverse`): exile strip,
           * graveyard, counts, avatar nearest the centre. Graveyard first: it is the
           * one that fills up, and the one that gets the space.
           */}
          <div className="seat__piles">
            <Zone
              owner={player.name}
              ownerSide={side}
              zone="graveyard"
              label="Graveyard"
              cards={unheld(player.graveyard, held)}
              interaction={interaction}
              onOpen={() => onOpenPile('graveyard')}
            />
            <Zone
              owner={player.name}
              ownerSide={side}
              zone="exile"
              label="Exile"
              cards={unheld(untucked(player.exile), held)}
              interaction={interaction}
              onOpen={() => onOpenPile('exile')}
            />
          </div>
        </div>
      )}

      <Battlefield
        player={player}
        ownerSide={side}
        interaction={interaction}
        arranging={arranging}
        arranged={arranged}
        layout={layout}
        leaving={leaving}
        foreign={foreign}
        portrait={portrait}
      />
      {/*
       * Portrait (Settled 2, 3): the opponent's hand gets no lane at all — the chip already says
       * its count — and the hand stays the viewer's own bottom row. Omitted from the render
       * entirely rather than hidden by CSS: a `display: none` zone still carries its DESKTOP
       * `--zone-w`/`--zone-h` box (`zone-box.ts`), which `e2e/play/board.ts`'s `resizeWindow`
       * polls against every `ZONE_BOXES` element's live computed size and never converges for one
       * that collapsed to a negative box under a now-inert `--right-gutter` padding — not a
       * portrait bug, a reason to leave the node out rather than paint over it.
       */}
      {(!portrait || player.isViewer) &&
        (player.hand !== null ? (
          <Zone
            owner={player.name}
            ownerSide={side}
            zone="hand"
            label="Hand"
            /*
             * The player's own order, and the view's for anyone who has not
             * moved a card — MINUS the one card staged in `.staging` right now
             * (item 17.2). It is drawn there instead, not also here: two copies
             * of one `data-card-id` would break every lane that queries it by
             * value, this file's own invariant included.
             */
            cards={handOrder(player.hand, player.id, arranged).filter((c) => c.id !== interaction?.stagedCardId)}
            interaction={interaction}
            arranging={arranging}
            portrait={portrait}
          />
        ) : (
          <HiddenHand player={player} ownerSide={side} interaction={interaction} />
        ))}
      {/*
       * The Command zone: the initiative, the monarch, a dungeon, a commander — every card there
       * but an emblem, which is a medallion on the face. At the end of the hand row, the board's
       * bottom right on yours and the mirror on theirs (the operator, 2026-10-22: "for command zone
       * i guess we need a place for that. maybe by default we use the bottom right of the board?").
       * Drawn only while it holds a card, and the hand alone gives it room (`seat.css`). Its cards
       * overlap past two cards' width, and a click opens them all as a pile, as a graveyard does (the
       * operator, 2026-10-22: "ideally it is expandable just liky gy/exile").
       *
       * Portrait has no lane for it: the zone is a button on the seat's chip (`PortraitHud.tsx`), which
       * opens the same pile. Left out of the render here entirely, same reasoning as the hand above.
       */}
      {!portrait && player.command !== undefined && player.command.length > 0 && (
        <Zone owner={player.name} ownerSide={side} zone="command" label={PILE_LABEL.command} cards={player.command} interaction={interaction} onOpen={() => onOpenPile('command')} commanderTaxes={commanderTaxes(player)} />
      )}
    </section>
  );
}

/** Every box `seat.css` and `zones.css` size cards from, measured (`zone-box.ts`) — the boxes a render added, from that render's own commit. */
function useZoneBoxes(root: { readonly current: HTMLElement | null }): void {
  const boxes = useRef<ZoneBoxes | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (boxes.current === undefined) boxes.current = observeZoneBoxes();
    if (root.current !== null) boxes.current?.sync(root.current);
  });
  useEffect(
    () => () => {
      boxes.current?.disconnect();
      boxes.current = undefined;
    },
    [],
  );
}

/**
 * Item 17.2 — the operator: *"when playing a card, it should get put in the
 * 'decision area' and the arrow should draw from there."*
 *
 * The SAME footprint `live/live.css`'s `.live__prompt` takes (`board.css`
 * places this one, in the same column, `--live-col-x` / `--live-col-w`) —
 * never both at once, because `LiveBoard.tsx` only sets `stagedCardId` while
 * NEITHER an ask nor a payment is showing, so one box serves both rather than
 * a third floating thing.
 *
 * Drawn through `CardOnBoard` itself, not a bespoke tile: the card Forge is
 * asking about here is exactly as selectable (or not) as it would have been
 * in the hand, and reusing it is what keeps `data-can-act`, the tapped state
 * and the selectable button all correct with no second copy of that logic.
 * No `slot` and no `arranging`, so it is never arrangeable here — moving it
 * back into the hand is Forge's answer to the question, not a rearrangement.
 */
function StagingArea({ card, interaction }: { card: BoardCard; interaction: BoardInteraction | undefined }) {
  return (
    <div className="staging" data-testid="staging">
      <ul className="staging__list" aria-label="Playing">
        <CardOnBoard entry={card} interaction={interaction} />
      </ul>
    </div>
  );
}

/** No rolls: one array, so a board given none draws the same as one given an empty list. */
const NO_ROLLS: readonly ShownRoll[] = [];

/*
 * Drawn again only when a prop changes or a store it reads wakes it (`mountBoard`): the room's own
 * commits (a bar, a prompt line, a seat's presence) are most of a match's messages and change nothing here,
 * and each one drawn again ran every layout effect below — the placed cards, the numbers, the departures
 * — each measuring the page.
 */
export const Board = memo(function Board({
  view,
  interaction: rawInteraction,
  boardLayout = 'single',
  onOpenDeck,
  onEffect,
  revealed,
  rolls = NO_ROLLS,
  onRoll,
  fastMode = false,
  handAsked = false,
}: {
  view: BoardView;
  /** The last reveal this seat was shown (`live/match.ts`'s `revealed`): its beat comes before what it causes (`live/numbers.ts`). */
  revealed?: Revealed | null;
  /** The die rolls this seat was told of (`live/match.ts`'s `rolls`): each is drawn once, tumbling from its card (`live/dice.ts`). */
  rolls?: readonly ShownRoll[];
  /** Told of each roll as its die is thrown, once. */
  onRoll?: (roll: ShownRoll) => void;
  /** Fast Mode (`live/prefs.ts`): nothing that left the battlefield is drawn leaving, and a resolution does not blink first. */
  fastMode?: boolean;
  /** The open question is about the hand (the opening Keep/Mulligan): portrait raises the hand for it (`usePortraitHandPeek`). */
  handAsked?: boolean;
  interaction?: BoardInteraction;
  /** What each view's change was drawn as (`live/numbers.ts`'s beats) — the seat's `effect` client event. */
  onEffect?: (data: Record<string, string | number | boolean>) => void;
  /** The viewer's own library count opens their deck list: `LiveBoard` fetches it. */
  onOpenDeck?: (from: Element) => void;
  /**
   * Item 11. `single` — one undivided battlefield — is the default; the
   * settings panel is the only place that reads a stored preference and
   * passes `type-separated` here. A test that wants the alternate passes it
   * explicitly, which is also how the alternate's own pinned markup keeps
   * being exercised without becoming the default.
   */
  boardLayout?: BoardLayout;
}) {
  // The render's cost, to its layout effects (`live/work-meter.ts`): read again in the last layout effect below.
  const renderBegan = performance.now();
  /*
   * The portrait switch (Settled 1, `portrait.ts`): mounting the hook is what
   * installs it, so every other lane's `:root[data-layout="portrait"]` CSS is
   * live from `Board`'s very first mount. The boolean itself drives the
   * portrait-only restructuring below.
   */
  const portrait = usePortraitLayout();
  /** Portrait's stack sheet (Settled 2): open/closed, toggled by `PortraitHud`'s own stack chip. */
  const [stackSheetOpen, setStackSheetOpen] = useState(false);
  /*
   * What portrait's stack chip and list count: the stack the board DRAWS, which is `view.stack` and
   * the triggers still waiting to go on it (`live/placed.ts` draws both as chips) — at promo-valakut's
   * first Valakut target question the board shows ten triggers while Forge has put none on the stack.
   */
  const stackShown = useMemo(() => [...view.stack, ...(view.pendingTriggers ?? [])], [view.stack, view.pendingTriggers]);
  /*
   * Which `doomAsk` candidate the seat points at, local to this board — the wire has no
   * concept of a mouse, and a stale hover from a PREVIOUS ask (a different choice, different
   * candidates) must never survive into this one, so it is read back through `doomAsk.candidates`
   * rather than reset on every ask change.
   */
  const [doomHoverRaw, setDoomHover] = useState<number | null>(null);
  const doomHover = doomHoverRaw !== null && (rawInteraction?.doomAsk?.candidates.has(doomHoverRaw) ?? false) ? doomHoverRaw : null;
  const interaction: BoardInteraction | undefined = useMemo(
    () => (rawInteraction === undefined ? undefined : { ...rawInteraction, doomHover, onDoomHover: setDoomHover }),
    [rawInteraction, doomHover],
  );
  const viewer = viewerOf(view);
  const others = view.players.filter((p) => !p.isViewer);
  /** Every battlefield card belonging to a player OTHER than `id` (item 6: a cross-controlled attachment's host). */
  const foreignBattlefieldOf = (id: number): readonly BoardCard[] =>
    view.players.length <= 1 ? NOTHING_FOREIGN : view.players.filter((p) => p.id !== id).flatMap((p) => p.battlefield);
  // `data-carried`'s own bookkeeping only now (`StackView`'s own note): a played card standing in
  // for its own spell, in the gap before `live/placed.ts` takes over drawing it at that point.
  // The third argument is the same reading: a statically rendered board (`live/parity.test.ts`) has no gesture layer, and so carries nothing.
  const carriedCast = useSyncExternalStore(subscribeCarriedCast, readCarriedCast, readCarriedCast);
  const carried = carriedCast !== null && view.stack.some((item) => !item.isAbility && item.sourceCardId === carriedCast) ? 1 : 0;
  /*
   * Item 17.2's staged card, found once here rather than in `PlayerArea`: it
   * can only ever be the viewer's own (`BoardInteraction.stagedCardId`'s own
   * note), and `PlayerArea` only needs to know WHICH id to leave out of the
   * hand it draws, not the card itself.
   */
  const staged =
    interaction?.stagedCardId === undefined
      ? undefined
      : viewer?.hand?.find((c) => c.id === interaction.stagedCardId);

  /*
   * The one pile opened in a `PileView`, if any — this screen's alone. Shown only while that pile
   * still has cards, and toggled against what is SHOWN, so a pile that emptied under an open view
   * opens again on the next click.
   */
  const [openPile, setOpenPile] = useState<{ playerId: number; zone: PileZone } | null>(null);
  const closePile = useCallback(() => setOpenPile(null), []);
  /** A selection made in the view closes it, then answers exactly as the board's own click does. */
  // Stable while the board's own is, so a memoised card in the pile does not draw again for it (`sameCardProps`).
  const selectCard = interaction?.onSelectCard;
  const selectFromPile = useCallback(
    (id: number) => {
      setOpenPile(null);
      selectCard?.(id);
    },
    [selectCard],
  );
  const pileInteraction: BoardInteraction | undefined = useMemo(
    () => (interaction === undefined ? undefined : { ...interaction, onSelectCard: selectFromPile }),
    [interaction, selectFromPile],
  );

  /*
   * The inspector, booted and nothing more: it attaches its own listeners by
   * delegation and draws into the overlay root. One mount, one dispose.
   */
  const root = useRef<HTMLElement>(null);
  /** A creature's damage and its P/T while a hit is on its way to it (`./live/damage-hold.ts`), drawn by its P/T badge. */
  const [holds] = useState<BoardHolds>(() => ({ damage: heldValues<number>(), pt: heldValues<PT>() }));
  useEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    return mountInspector(el);
  }, []);
  /* The marks' tooltip (`tip/index.ts`), booted the same way. */
  useEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    return mountTips(el);
  }, []);

  /*
   * Floating life/damage numbers (`live/numbers.ts`), booted the same way:
   * one mount, into the same root, disposed on unmount. What it draws comes
   * from `notify`, called below on every `view` this component receives —
   * the module diffs it against the one before and spawns whatever changed.
   */
  const numbers = useRef<ReturnType<typeof installNumbers> | null>(null);
  const reportEffect = useRef(onEffect);
  reportEffect.current = onEffect;
  const fastNow = useRef(fastMode);
  fastNow.current = fastMode;
  /*
   * What left a battlefield is drawn leaving (`live/departures.ts`): its row keeps its place
   * (`leaving`, below — the same diff `numbers` makes), a copy of it plays its exit motion over that
   * place at the beat `numbers` gives it, and then the place closes. Layout effects, all three of
   * these, and in this order: `numbers` decides the beats (and when a resolving spell may fade, which
   * `placed` reads below), and `departures` is told what each card looked like only after.
   */
  const departures = useRef<ReturnType<typeof installDepartures> | null>(null);
  const [shown, setShown] = useState<{ view: BoardView; leaving: ReadonlyMap<number, Leaving> }>(() => ({
    view,
    leaving: new Map(),
  }));
  let leaving = shown.leaving;
  if (shown.view !== view) {
    let next: ReadonlyMap<number, Leaving> = leaving;
    for (const id of leaving.keys()) if (battlefieldEntry(view, id) !== undefined) next = placeClosed(next, id);
    // Indexed as the battlefield is drawn, with the places still kept: a wipe Forge sends in two views keeps every gap where its card stood.
    const gone = fastMode ? [] : departuresOf(shown.view, view, [...next.values()].map((l) => l.departure));
    if (gone.length > 0) next = new Map([...next, ...gone.map((departure) => [departure.cardId, { departure, at: Date.now() }] as const)]);
    // Read here, while the DOM is still the last commit's: the one commit that draws a departure reads boxes.
    if (gone.length > 0) departures.current?.capture();
    leaving = next;
    setShown({ view, leaving: next });
  }
  const departed = useCallback((cardId: number) => {
    setShown((s) => (s.leaving.has(cardId) ? { ...s, leaving: placeClosed(s.leaving, cardId) } : s));
  }, []);
  // A departure whose beat never came — nothing drew it — gives its place back all the same; one still to be drawn keeps it (`holds`).
  useEffect(() => {
    if (leaving.size === 0) return undefined;
    let timer: ReturnType<typeof setTimeout>;
    const check = (): void => {
      let next = Infinity;
      for (const [id, l] of leaving) {
        const left = l.at + DEPARTURE_MAX_MS - Date.now();
        if (left > 0) next = Math.min(next, left);
        else if (departures.current?.holds(id) === true) next = Math.min(next, DEPARTURE_RECHECK_MS);
        else departed(id);
      }
      if (next !== Infinity) timer = setTimeout(check, next);
    };
    timer = setTimeout(check, Math.max(0, Math.min(...[...leaving.values()].map((l) => l.at)) + DEPARTURE_MAX_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [leaving, departed]);
  const leavingOn = (playerId: number): readonly Departure[] => {
    const out = [...leaving.values()].filter((l) => l.departure.playerId === playerId).map((l) => l.departure);
    return out.length === 0 ? NOTHING_LEAVING : out;
  };
  /*
   * A card still drawn on its way to a pile — a permanent leaving the battlefield, a resolved spell
   * waiting on the stack while its effects play (`live/placed.ts`'s `onHolding`) — is in no pile yet:
   * it shows up there, and the pile's count goes up, once its motion is over (the operator,
   * 2026-10-16: "make sure all these animations can finish before the card show up in the gy/exile
   * zones").
   */
  const [spellsHeld, setSpellsHeld] = useState<ReadonlySet<number>>(NOTHING_HELD);
  const held = leaving.size === 0 && spellsHeld.size === 0 ? NOTHING_HELD : new Set([...leaving.keys(), ...spellsHeld]);
  const pileOwner = openPile === null ? undefined : view.players.find((p) => p.id === openPile.playerId);
  const pileCards = pileOwner === undefined || openPile === null ? [] : unheld(pileOwner[openPile.zone] ?? [], held);
  const shownPile = pileCards.length > 0 ? openPile : null;
  const openPileOf = (playerId: number) => (zone: PileZone) =>
    setOpenPile(shownPile?.playerId === playerId && shownPile.zone === zone ? null : { playerId, zone });
  useLayoutEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    const handle = installDepartures(el, { onDone: departed, report: (data) => reportEffect.current?.(data) });
    departures.current = handle;
    return () => {
      departures.current = null;
      handle.dispose();
    };
  }, [departed]);
  useLayoutEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    const handle = installNumbers(el, {
      report: (data) => reportEffect.current?.(data),
      fastMode: () => fastNow.current,
      leave: (batch) => departures.current?.leave(batch),
      strike: (cardId) => departures.current?.strike(cardId),
      holdDamage: (cardId, damage) => holds.damage.hold(cardId, damage),
      releaseDamage: (cardId) => holds.damage.release(cardId),
      holdPT: (cardId, pt) => holds.pt.hold(cardId, pt),
      releasePT: (cardId) => holds.pt.release(cardId),
      landingDrawn: landingDrawnByPlay,
    });
    numbers.current = handle;
    return () => {
      numbers.current = null;
      handle.dispose();
      holds.damage.clear();
      holds.pt.clear();
    };
  }, [holds]);
  /* A die roll (`live/dice.ts`), booted the same way: drawn once per roll, over the view drawn with it. */
  const dice = useRef<ReturnType<typeof installDice> | null>(null);
  const reportRoll = useRef(onRoll);
  reportRoll.current = onRoll;
  useLayoutEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    const handle = installDice(el, { onThrow: (roll) => reportRoll.current?.(roll) });
    dice.current = handle;
    return () => {
      dice.current = null;
      handle.dispose();
    };
  }, []);
  useLayoutEffect(() => {
    dice.current?.notify(rolls, view);
  }, [rolls, view]);
  // A flyer's every part on one clock, however late it was mounted (`./flight.ts`).
  useLayoutEffect(() => (root.current === null ? undefined : pinFlight(root.current)), []);
  // A card's quarter turn, eased on the compositor as its state changes (`./turn.ts`).
  useLayoutEffect(() => (root.current === null ? undefined : installTurns(root.current)), []);
  useLayoutEffect(() => {
    numbers.current?.notify(view, revealed ?? undefined);
  }, [view, revealed]);
  // Every render, after every layout effect above: the board's own share of a slow stretch.
  useLayoutEffect(() => addWork('board', performance.now() - renderBegan));

  /*
   * The placed-cards layer (`live/placed.ts`), booted the same way as the
   * inspector and the numbers: one mount into the same root, disposed on
   * unmount. `notify` runs on every `view` this component receives and on
   * every `interaction` change — Q18's own case, a spell on the stack that is
   * ALSO one of Forge's `setSelectables` by its own card id — mirroring
   * `installNumbers` exactly, one layer down. Layout effects, so the layer
   * repaints with the board in one frame: a spell that resolved onto the
   * battlefield was drawn on the stack AND in its row for a painted frame in
   * between (w67-shaman, the other screen's frame sheet).
   */
  const placed = useRef<ReturnType<typeof installPlaced> | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    const handle = installPlaced(el, { onHolding: setSpellsHeld });
    placed.current = handle;
    return () => {
      placed.current = null;
      handle.dispose();
    };
  }, []);
  useLayoutEffect(() => {
    placed.current?.notify(
      view,
      interaction === undefined ? undefined : { isSelectable: (cardId) => interaction.selectable.has(cardId), onSelect: interaction.onSelectCard },
    );
  }, [view, interaction]);
  // Last, every commit: where the stack is drawn now and how each battlefield card is, for the next commit's beats and departures.
  useLayoutEffect(() => {
    numbers.current?.noteStack(view);
    departures.current?.snapshot();
  });

  /*
   * The player's arrangement, out of the module store rather than React state
   * — a resync may remount this component and the arrangement must outlive
   * that. `redraw` is what a drag does: the store is the truth, so all a
   * handler has to do is change it and ask for a frame.
   */
  const key = matchKey(view);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => mountBoard(redraw), []);
  // T10: hydrated from `sessionStorage` the first time this tab sees this
  // match-and-seat (a real reload, not merely a resync-remount). There is no
  // viewer to key a seat's own storage by when none is identified, so that
  // case reads the in-memory store alone, exactly as it always did.
  const arranged = arrangedFor(key, viewer?.id);
  /**
   * One drop, applied — a BATTLEFIELD rearrange only: `useArrangeDrag`
   * never starts from a hand card (`CardOnBoard`'s `arrangeable`
   * excludes every one of them), so `slot` here is never `'hand'`. The
   * hand's own reorder is `commitHandMove`'s seam instead, written from
   * `live/gestures/install.ts`.
   *
   * Everything a drop does is here: it writes the store and asks for a
   * frame. It sends NOTHING — there is no sender in this scope, no ask, no
   * reply; a rearrange is invisible to Forge by construction. The commit
   * also checks that the carried card is actually on the viewer's own
   * battlefield (the snap itself only offers a card's own zone, so this is
   * the second lock, not the first) — moving a card between zones is
   * Forge's, never ours.
   */
  const commit = (cardIds: readonly number[], slot: ArrangeSlot, target: DropTarget): void => {
    if (viewer === undefined) return;
    if ('id' in target && cardIds.includes(target.id)) return;
    // Never reached — `slot` narrows `withMove`'s own `BoardRow` for the type checker, the
    // runtime fact being that `useArrangeDrag` never starts a drag from a hand card at all.
    if (slot === 'hand') return;
    if (!cardIds.every((id) => onOwnBattlefield(view, id))) return;
    setArranged(
      key,
      viewer.id,
      withMove(group(viewer.battlefield, viewer.id, arranged, boardLayout, foreignBattlefieldOf(viewer.id)), viewer.id, arranged, cardIds, slot, target, boardLayout),
    );
    redraw();
  };
  useArrangeDrag(root, viewer !== undefined, commit);
  const cardMenu = useCardMenu(
    root,
    viewer === undefined
      ? null
      : {
          cards: viewer.battlefield,
          playerId: viewer.id,
          arranged,
          layout: boardLayout,
          commit: (next) => {
            setArranged(key, viewer.id, next);
            redraw();
          },
        },
  );
  useZoneBoxes(root);
  usePortraitLanes(root, portrait);
  usePortraitZoom(root, portrait);
  const handCards = viewer?.hand ?? null;
  const handRaised = usePortraitHandPeek(
    root,
    portrait,
    handAsked || (interaction?.selectionOpen === true && handCards !== null && handCards.some((c) => interaction.selectable.has(c.id))),
  );

  /*
   * Fold in any PENDING placement (`placement.ts`) for a card a
   * battlefield currently shows — synchronously before paint
   * (`useLayoutEffect`, not `useEffect`), so there is no append-then-snap
   * flash: by the time the browser paints this frame, the card is already
   * where the cast's drop point said it should be. A placement is made
   * before Forge's reply adds the card, and the change to `view` that
   * reply brings re-runs this effect. A card with no pending placement,
   * or a stale (TTL-expired) one, is left alone — `group()`'s own default
   * for an arrival (the first free column of its row, else the row's end).
   */
  setLiveBoard(viewer?.id ?? null, key);
  useLayoutEffect(() => {
    const now = Date.now();
    let next = arranged;
    let ownChanged = false;
    for (const player of view.players) {
      const pending = pendingFor(player.id);
      if (pending === undefined) continue;
      // A placement takes its card whenever it is on the battlefield — already there, or arriving
      // later: the message is the authority, whichever came first.
      const entry = pending.expiresAt < now ? undefined : battlefieldEntry(view, pending.cardId);
      const card = entry?.player.id === player.id ? entry.card : undefined;
      if (card !== undefined) {
        next = withMove(
          group(player.battlefield, player.id, next, boardLayout, foreignBattlefieldOf(player.id)),
          player.id,
          next,
          card.id,
          pending.slot,
          pending.target,
          boardLayout,
        );
        if (player.id === viewer?.id) ownChanged = true;
      }
      if (card !== undefined || pending.expiresAt < now) dropPlacement(player.id);
    }
    if (next !== arranged) {
      if (ownChanged && viewer !== undefined) setArranged(key, viewer.id, next);
      else storeArranged(key, next);
    }
  }, [view, viewer, arranged, key, boardLayout]);

  /*
   * Focus lighting (the operator, 2026-10-24): while Forge asks this seat to pick — an open selection
   * (a target, so every targeting arrow; a sacrifice; a discard) or a combat declaration — one dark
   * layer covers the table and only what can be picked rises over it (`board.css`). Never at an ordinary priority stop, where
   * castable cards are clickable but nothing is asked.
   */
  const focus = interaction?.selectionOpen === true || (interaction?.combatReady?.size ?? 0) > 0;

  /*
   * Portrait's one opponent (Settled 2's single HUD row: "the opponent is on
   * the left, you on the right"). Multiplayer portrait is out of this wave's
   * scope — see the closing note; `others[0]` is the only one the HUD and the
   * lane geometry below know about, same as the prototype itself.
   */
  const portraitOpponent = others[0];

  return (
    <HoldsContext.Provider value={holds}>
      <section
        className="board"
        aria-label="Game board"
        ref={root}
        data-focus={focus || undefined}
        data-hand-raised={handRaised || undefined}
        /* Some seat's turn: the others are shaded (`seat.css`). */
        data-turn-held={view.players.some((p) => p.isActive) || undefined}
        /* The result screen never redraws, but a flyer's loop (`card-badges.css`) keeps running regardless — paused the same way reduced motion already is. */
        data-game-over={view.gameOver || undefined}
      >
        {portrait && portraitOpponent !== undefined && viewer !== undefined && (
          <PortraitHud
            opponent={portraitOpponent}
            viewer={viewer}
            interaction={interaction}
            counted={{ opp: playerCounters(portraitOpponent), me: playerCounters(viewer) }}
            stackCount={stackShown.length}
            stackOpen={stackSheetOpen && stackShown.length > 0}
            onToggleStack={() => setStackSheetOpen((open) => !open)}
            onOpenPile={(playerId, zone) => openPileOf(playerId)(zone)}
            onOpenDeck={onOpenDeck}
          />
        )}
        {portrait && stackSheetOpen && stackShown.length > 0 && <StackSheet items={stackShown} onClose={() => setStackSheetOpen(false)} />}
        <div className="board__opponents">
          {others.map((p) => (
            <PlayerArea
              key={p.id}
              player={p}
              interaction={interaction}
              arranging={false}
              arranged={arranged}
              /* Mine only (Q15c): the opponent's board is always the default one. */
              layout="single"
              leaving={leavingOn(p.id)}
              foreign={foreignBattlefieldOf(p.id)}
              held={held}
              onOpenPile={openPileOf(p.id)}
              portrait={portrait}
            />
          ))}
        </div>

        {/*
         * The old stack band's column. `data-question` is the whole of items 7
         * and 13 on this side: ROOMY by default, compact while a question
         * stands in front of it (`board.css` reads it) — still true, because
         * `live/placed.ts`'s default spot (decision a) is this column's own
         * centre, so a question narrowing it moves where an unplaced spell
         * lands too. `StackView` itself draws nothing here: every
         * item is a card, at a point, in the overlay — see `live/placed.ts`.
         */}
        <div
          className="board__mid"
          data-testid="board-mid"
          data-question={interaction?.questionOpen === true || undefined}
        >
          <StackView count={view.stack.length} carried={carried} />
        </div>

        {staged !== undefined && <StagingArea card={staged} interaction={interaction} />}

        {viewer !== undefined && (
          <PlayerArea
            player={viewer}
            interaction={interaction}
            arranging
            arranged={arranged}
            /* Portrait fixes the four-lane geometry (Settled 3) whatever the settings panel's own choice is. */
            layout={portrait ? 'single' : boardLayout}
            leaving={leavingOn(viewer.id)}
            foreign={foreignBattlefieldOf(viewer.id)}
            held={held}
            onOpenPile={openPileOf(viewer.id)}
            onOpenDeck={onOpenDeck}
            portrait={portrait}
          />
        )}

        {/*
         * Out of flow: the missing-card alert may appear mid-game and a track
         * that appears is exactly what the static rule forbids.
         *
         * No game-over banner here: `LiveBoard` draws a full result screen over
         * the board when `view.gameOver`, as
         * `<section data-testid="game-result" class="board__over">`, styled
         * entirely in `live/series/result.css`. `Board` itself draws no game-over text and
         * owns no `.board__over` rule — see `Board.test.ts`'s
         * "the turn bar is deleted" describe block.
         */}
        {view.missingCardIds.length > 0 && (
          <p className="board__warn" role="alert">
            {view.missingCardIds.length} card(s) named by a zone never arrived: {view.missingCardIds.join(', ')}
          </p>
        )}
        <div className="board__overlay" data-board-overlay="">
          {cardMenu}
          {shownPile !== null && pileOwner !== undefined && (
            <PileView
              ownerSide={pileOwner.isViewer ? 'you' : 'them'}
              zone={shownPile.zone}
              label={PILE_LABEL[shownPile.zone]}
              count={pileCards.length}
              onClose={closePile}
            >
              {/* Newest first — and before them every card Forge offers from the pile, however deep it lies. */}
              {[...pileCards]
                .reverse()
                .sort((a, b) => Number(interaction?.actionable?.has(b.id) === true) - Number(interaction?.actionable?.has(a.id) === true))
                .map((c) => (
                <CardOnBoard key={c.id} entry={c} interaction={pileInteraction} inExile={shownPile.zone === 'exile'} commanderTax={shownPile.zone === 'command' ? commanderTaxes(pileOwner).get(c.id) : undefined} />
              ))}
            </PileView>
          )}
        </div>
        <TopLayer clip />
      </section>
    </HoldsContext.Provider>
  );
});
