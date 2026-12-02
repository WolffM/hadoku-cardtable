/*
 * The board: one game state, drawn.
 *
 * Renders a `BoardView` and nothing else. It has no idea whether the view came
 * from a committed fixture or a live stream — the same split that let the
 * draft's transport be swapped without touching `DraftScreen`. No socket, no
 * protocol, no fold: see `fixtures.ts` → `fold.ts` → `adapter.ts` for how a
 * view is made.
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
 * ## One undivided battlefield by default; four labelled groups as the alternate (item 11)
 *
 * The operator asked, at least three times, for the battlefield NOT to be
 * type-separated by default: *"i said this should be an alternate ui and the
 * real ui should just be a single board, no seperators."* So `single` — cards
 * in one lane, in arrival/placement order — is the `boardLayout` prop's
 * default, and the settings panel is the only way to reach the alternate.
 *
 * The alternate is what wave 26 built and is unchanged: the operator,
 * 2026-09-25, wanted the battlefield's *"ordering random"* fixed by keeping
 * lands, artifacts and creatures apart, so `type-separated` is four groups
 * inside the one fixed slot — lands, artifacts, creatures, and everything else
 * — each with its label and its count, all four always drawn. A card's group
 * is read off its OWN type line (`BoardCard.card.typeLine`, which the adapter
 * already carries); nothing is asked of the engine and no rule is implemented
 * here. `permanentType` resolves an overlap by what the card is used as: an
 * artifact land is a land, an artifact creature is a creature — and it answers
 * the same way whichever layout is on screen, because Forge's own rules (the
 * attack-declare gesture standing down on creatures) still need to know what a
 * card IS even when the board draws no lanes for it. `visualRow` is the one
 * that differs by layout: everything in one bucket by default, `permanentType`
 * in the alternate.
 *
 * In the alternate, the four groups are drawn as LANES ACROSS the slot rather than bands down it, and that
 * was measured, not chosen: the slot is 840 × 130 at 1280×800, where four
 * bands are a 21px card and four lanes are a 100px one. `board.css` has the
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
 * is doing, so `useArrangeDrag` (below) never starts from one — the press
 * always reaches the interaction lane first.
 *
 * ## Stacking: deliberate as well as free
 *
 * The operator, 2026-09-27: *"i dont want these snapping zones… put cards
 * wherever they want… snap above/below each other in any order"*. So a row is a
 * list of PILES rather than a list of cards, and where in a card's box a drop
 * lands says which of three things the player meant — stack on top of it,
 * stack under it, or reorder in front of it (`snapTo`): stacking is the easy
 * case, most of the card's box by WIDTH; reordering is a thin strip at each
 * edge (`snap.ts` has the rule).
 *
 * Forge's own client has this as two preferences — `UI_STACK_CREATURES` and
 * `UI_MAX_STACK_DEPTH` (default `4`, `ForgePreferences.java:93,96`, consumed by
 * `VField.java:33` and `VCardDisplayArea.java:380`). We took the idea and not
 * the implementation: stacking here is per pile rather than per player, it is
 * never automatic, and the depth is not refused — a pile of nine is drawn, with
 * the FAN capped at Forge's four so the offsets stay legible (`card.css`), and
 * EVERY card in the pile — base and fanned alike — is narrowed by that same
 * capped fan: an inline `--pile-fan` set by `CardOnBoard`, not left to
 * `card.css`'s own `:has()` cascade, which only ever reaches the base card —
 * a fanned member left to that cascade draws un-narrowed, its right edge
 * running past the pile's own box and into whatever ancestor's `overflow:
 * auto` (the last resort, `board.css`) is there to catch it. Refusing a drop
 * the player made is worse than a tight fan.
 *
 * ## A seat's furniture is a vertical bar at its side
 *
 * The operator, 2026-09-26: *"use a vertical bar for showing the players
 * health, avatar, name, hand, library. horizontal space is precious"*. So a
 * seat is no longer a wide header strip over its zones: the avatar, the life
 * on it, the name, the mana pool, the hand count and the library count stack in
 * ONE narrow column at the seat's left edge (`board.css`, `--who-w`). The width
 * that header used to spend on empty strip goes to the battlefield, and the
 * 2.5rem of HEIGHT it cost every seat pays for the horizontal lane labels below.
 *
 * **It supersedes the layout of wave 20's face anchoring, not its point.** The
 * operator, 2026-09-25: *"avatar and number looks slick, but confusing which
 * is which"* — so ours still reads as ours. Two things carry that, and both
 * are load-bearing:
 *
 *   - the AVATAR BLOCK sits in the outer track of the bar: the first for the
 *     opponent (the top of the board) and the last for the viewer (the bottom).
 *     The two faces are still as far apart as the canvas allows, which is what
 *     `e2e/table-fit.spec.ts` measures;
 *   - the viewer's seat says so in words — `(you)` beside their name — and in
 *     `data-viewer`, on the seat and on the face.
 *
 * The counts are the other track, so a flag arriving mid-game ("their turn",
 * "priority") grows the track that has room rather than moving the face.
 *
 * ## The table is blocked the way the operator drew it (wave 26 §A)
 *
 * `docs/planning/board-layout-2026-09-27.md` is a spec made by dragging the real
 * regions on a 1280×800 canvas, and four of its rows are this file's:
 *
 *   - **one narrow left column per seat, ~5.6% wide, in TWO cells.** The upper
 *     cell is the portrait, its life, its name, its MANA POOL and its counts
 *     (`.seat__who`, still `[data-player-bar]`); the lower cell is the piles
 *     (`.seat__piles`, the graveyard and exile). The column no longer spans the
 *     seat's height and the old full-height piles COLUMN beside the battlefield
 *     is gone — which is what makes "the graveyard is below the portrait"
 *     (wave 25 §E) fall out of the geometry rather than out of a rule.
 *   - **four rows, hands outermost**: the opponent's hand, their battlefield, the
 *     centre line, your battlefield, your hand. The two battlefields face each
 *     other across the middle and each hand is as far from it as the canvas
 *     allows, which is also what keeps the two faces apart.
 *   - **the right end of every row is RESERVED** (`board.css`, `--right-gutter`).
 *     The phase rail, the controls and the log button are permanent overlays
 *     floating over that end (`live/live.css`, lane B's), so a card may never
 *     come to rest under them. Transient overlays — the stack, a question — just
 *     cover what is beneath.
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
 * (`board.css`), so it reads straight and still cannot be pushed by what the lane
 * holds. `Board.test.ts` greps the stylesheet for `writing-mode` and `rotate` to
 * keep it that way; the one rotation left on the board is a TAPPED CARD, which is
 * a card turned sideways and not a word (`card.css`).
 *
 * ## No prose
 *
 * The operator, 2026-09-24: *"this text is completely unnecessary: 'Stack 0
 * / empty'"*. There is no empty-state text, no hint and no explanation
 * anywhere on this board — and since wave 26 §A a zone shows no label either.
 * When it holds nothing it shows its slot and nothing else. Do not reintroduce a
 * sentence here.
 *
 * ## Cards are `CardTile`
 *
 * Every card on the board is the draft's own `CardTile`, unchanged — our
 * layout, our pips, and art through the art resolver (`draft/cardImage.ts` →
 * `@hadoku/carddata/art`) from the Scryfall id the adapter looked up. No host
 * is named here. A card with no id is the text tile, which is a whole card on
 * its own. The board adds only the state a printed card doesn't have (damage,
 * counters, tapped, attacking, blocking, summoning sickness) — and since wave
 * 28 §A.15 it DRAWS that state rather than writing it:
 * see "A card's state is drawn" below. A stack item draws its source card the
 * same way, from `StackEntry.sourceCard`.
 *
 * ## P/T on the board is the board's badge, not the tile's stat
 *
 * A creature on a battlefield wears `3 / 1` — the current power and what is
 * LEFT of the toughness — in a badge this file draws (`PowerToughness`), because
 * the art covers `CardTile`'s printed `.card__stat` and `CardTile` is not this
 * lane's file. `adapter.ts`'s `boardPT` decides what the numbers mean; this
 * decides what they look like. Buffed is blue, hurt is red, and — settled at
 * dispatch — **colour is never the only signal**: each state also carries a
 * marker glyph, a heavier weight, and the whole thing in words in the badge's
 * accessible name. A card with no printed base draws plain, which is the
 * honest answer and never a guessed buff.
 *
 * ## Tapped is turned sideways, and so is an attacker
 *
 * A tapped card is rotated a quarter turn inside a landscape box of the same
 * width (`card.css`), so it reads as tapped at a glance and still takes no
 * more room than its column. Since wave 28 that is the WHOLE of "tapped" here —
 * the word is gone — and an ATTACKING creature is drawn the same way, which is
 * item 6: *"creatures should tap when they are attacking"*. `data-tapped` and
 * `data-attacking` stay two attributes, because they are two facts; only the
 * drawing is shared — and not for a creature with vigilance (`data-vigilant`),
 * which attacks without tapping.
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
 *     (`gestures/stack.ts`'s `stackItemBox`, lane B's arrows); wave 46 X3
 *     deleted `data-source-card` — the stack opted out of the generic
 *     inspector (`inspect/index.ts`'s own header explains why) rather than
 *     keeping an attribute nothing reads any more.
 *
 *     **`CardTile` draws its own `data-card-id` too, and it is a different
 *     namespace**: the draft's card id, `w<forge id>` (`adapter.ts:317`). So
 *     `[data-card-id="107"]` is this board's card 107 and nothing else, but a
 *     bare `[data-card-id]` or a `closest()` also matches the tile inside it.
 *     Match on the value, not the attribute.
 *
 *   - every player's face carries `data-player-face` and `data-player-id`, and
 *     lives in that seat's `[data-player-bar]` — the vertical bar, which is
 *     NOT a zone and carries no `data-zone`, because the set of zones on this
 *     board is itself asserted;
 *   - every zone carries `data-zone` and `data-owner` (`you`, `them`, or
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
 *     **A battlefield writes `--cols` in three places and `board.css` sizes the
 *     zone from it** (wave 27 §A.1): on `ul.zone__rows`, every pile on that
 *     battlefield; on each lane's `<li>`, that lane's piles; and on the viewer's
 *     own hand list, its cards. The stylesheet cannot take these itself — a lane
 *     is `contain: size`, so nothing in it contributes to its width, and no
 *     selector can sum a count across the four lanes. It replaces the inline
 *     `flex-grow` a lane used to carry, which is now `ceil(--cols / --rows)`
 *     there. A DOM-only probe that adds cards to a lane owes it `--cols`, the
 *     way `e2e/table-fit.spec.ts`'s crowd probe owed it the grow;
 *
 *   - this lane's gesture is `useArrangeDrag`'s press-drag on a
 *     `[data-arrange-card]` `<li>`. A card whose press is an ARRANGEMENT needs
 *     no offer from Forge and sends nothing, which is why it is this gesture
 *     and not the pointer layer's. Nothing here reads, writes or styles
 *     `data-attack-intent`; this lane's own attributes are `data-arrange-card`,
 *     `data-pile-size`, `data-pile-depth`,
 *     `data-attached` and `data-pt*`;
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
 * width at which a card's NAME stops being readable, and no further (§A.1).
 */

import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { COLOR_NAMES } from '@hadoku/shared';

import { CardTile } from '../components/CardTile.tsx';
import type { TileCard } from '../components/faceCrop.ts';
import { colorWordToken, ManaPip } from '../components/ManaPip.tsx';
import { cardImageUrl } from '../draft/cardImage.ts';
import { Avatar } from '@hadoku/game-ui/components/Avatar.tsx';
import { measureEdgeCue } from '@hadoku/game-ui/components/edgeCue.ts';
import { PlayerName } from '@hadoku/game-ui/room/look.tsx';
import {
  boardPT,
  counterGlyph,
  hasKeyword,
  keywordGlyph,
  keywordTags,
  type BoardCard,
  type BoardCardChoice,
  type BoardCardState,
  type BoardCardWaiting,
  type BoardDoor,
  type BoardEmblem,
  type BoardPlayer,
  type BoardView,
  type PoolColor,
  type PTState,
  type StackEntry,
  viewerOf,
} from './adapter.ts';
import { LONG_PRESS_MS, mountInspector } from './inspect/index.ts';
import { mountTips } from './tip/index.ts';
import { CornerMark, copyTip, type StateMark } from './copyMark.tsx';
import { choiceTip, keywordTip, MARK_TIP, SEEN_TIP, stateTip, waitingTip } from './tip/words.ts';
import { eventTarget } from '@hadoku/game-ui/dom.ts';
import { TopLayer } from '@hadoku/game-ui/topLayer.tsx';
import { clickLatch, pastSlop } from './live/gestures/types.ts';
import { installDice } from './live/dice.ts';
import type { ShownRoll } from './live/shown.ts';
import { installNumbers, type Revealed } from './live/numbers.ts';
import { heldValues, type Held } from './live/damage-hold.ts';
import type { PT } from './live/pt-impact.ts';
import { addWork } from './live/work-meter.ts';
import { pinFlight } from './flight.ts';
import { installPlaced } from './live/placed.ts';
import { closeUp, DEPARTURE_MAX_MS, departuresOf, installDepartures, LEAVING_GAP_ATTR, withLeaving, type Departure } from './live/departures.ts';
import { AbilityChip } from './live/AbilityChip.tsx';
import { MatchClock } from './live/Clock.tsx';
import { HiddenCard } from './HiddenCard.tsx';
import { PileView } from './PileView.tsx';
import { useCardMenu } from './card-menu/CardMenu.tsx';
import { CheckMark } from './marks.tsx';
import { Relations } from './Relations.tsx';
import { onCardWidthsChanged } from './card-size.ts';
import { uiPx } from '@hadoku/ui-shell/settings';
import { useRailFit } from './tag-rail.ts';
import { liftGhost, type Ghost } from './lift.ts';
import { observeZoneBoxes, type ZoneBoxes } from './zone-box.ts';
import { UNLOCK_BEAT_MS } from './motion.ts';
import { arrangedFor, heldHandSlot, matchKey, mountBoard, setArranged, setLiveBoard, storeArranged } from './arrangement-store.ts';
import { snapTo, type SlotGeometry, type Snap } from './snap.ts';
import { clearPlacementColumns, drawSnap, dropPlacement, landingDrawnByPlay, pendingFor, readCarriedCast, showPlacementColumns, subscribeCarriedCast, viewerGeometry } from './placement.ts';
import { doomedMark, type BoardInteraction, type HeldTags } from './interaction.ts';
import { BOARD_ROWS, cardsIn, cols, copiesIn, drawnRows, group, handOrder, permanentType, placeInto, portraitGroup, rowsForLayout, unheld, untucked, withMove, withTucked, type ArrangeSlot, type Arrangement, type BoardLayout, type BoardRow, type DropTarget, type Pile } from './arrangement.ts';
import { clampZoom, compactCount, dispatchZoomEvent, portraitLaneFit, usePortraitLayout, ZOOM_RESET_EVENT, ZOOM_STEP_EVENT, type ZoomStepDetail } from './portrait.ts';
import './board.css';
import './card.css';
import './portrait.css';
import '../components/card-back.css';

/** Which side of the table a zone is on. The stack belongs to neither. */
type ZoneOwner = 'you' | 'them' | 'table';
/** The zones drawn as piles, each of which opens as a `PileView`. */
type PileZone = 'graveyard' | 'exile' | 'command';
/** A pile's name, as its zone and its viewer say it. */
const PILE_LABEL: Readonly<Record<PileZone, string>> = { graveyard: 'Graveyard', exile: 'Exile', command: 'Command zone' };

/**
 * Portrait's four lanes (test-id contract, `docs/planning/wave89-2026-11-01.md`): the SAME two
 * tiers `layout === 'single'` already draws, named by whose battlefield it is and whether it is the
 * back (lands) tier or the front (everything else) one.
 */
function laneTestId(ownerSide: ZoneOwner, tier: 'front' | 'back'): string {
  const who = ownerSide === 'them' ? 'their' : 'my';
  const what = tier === 'back' ? 'lands' : 'permanents';
  return `lane-${who}-${what}`;
}

const ROW_LABEL: Readonly<Record<BoardRow, string>> = {
  lands: 'Lands',
  artifacts: 'Artifacts',
  creatures: 'Creatures',
  other: 'Other',
  front: '',
  back: '',
};

/**
 * The drag, as the markup sees it: a marker, present only on the viewer's own
 * side. Every other zone gets `undefined` and renders no drag affordance and
 * no slot box.
 *
 * It carries nothing because nothing in the markup runs the drag any more: the
 * pointer events are `Board`'s own, on `window` (`useArrangeDrag`), and the markup
 * only says WHICH cards are pick-up-able (`data-arrange-card`, never a hand
 * card — see `CardOnBoard`'s `arrangeable`) and which boxes are slots
 * (`data-arrange-slot`, the hand's own included: a cast's placement preview,
 * `viewerGeometry`, still needs it to know a point is OVER the hand, not a
 * legal drop).
 */
interface Arranging {
  readonly enabled: true;
}

const ARRANGING: Arranging = { enabled: true };

/**
 * A planeswalker's loyalty, drawn the way a creature's power and toughness
 * are: the same badge `PowerToughness` draws below, reusing its classes
 * wholesale (`.board-card__pt`, `.board-card__pt-n`) rather than a new one.
 *
 * `adapter.ts`'s `toBoardCard` already keeps `card.loyalty` CURRENT — a
 * loyalty counter when the battlefield has one, the printed value before it
 * ever does — so there is nothing to compute here. One number, not two, and
 * no `data-pt-state` (plain): a planeswalker comes with no printed base for
 * its loyalty (only `card.power`/`toughness` get a `printed` baseline), so
 * there is nothing to compare the current number against — unlike a creature's buffed/hurt
 * ink, "changing" here means only that the number on the board updates when
 * Forge's own counter does, not that it is coloured by how.
 */
function Loyalty({ entry }: { entry: BoardCard }) {
  const loyalty = Number(entry.card.loyalty);
  if (!Number.isFinite(loyalty)) return null;
  return (
    <span className="board-card__pt" data-pt="loyalty" aria-label={`loyalty ${loyalty}`} data-tip={`Loyalty ${loyalty}`}>
      <span className="board-card__pt-n" data-pt-of="loyalty">
        {loyalty}
      </span>
    </span>
  );
}

/**
 * A creature's power and toughness, as the operator asked for them (#12, #18):
 * *"3 (blue) / 1 (red)"* — the current power, and what is LEFT of the toughness.
 * Damage is drawn here and nowhere else: a 4/5 Tarmogoyf dealt 3 reads `4/2`,
 * the 2 in the danger ink with no marker (the operator, 2026-10-11, *"just show
 * 4/2(red)"*), and its accessible name says the toughness and the damage.
 *
 * `adapter.ts`'s `boardPT` decides what the numbers mean; this draws them. It
 * is the board's own badge rather than the tile's `.card__stat`, because the art
 * covers the tile and the printed stat with it, and because `CardTile` is not
 * this lane's file.
 *
 * A card with no printed base draws PLAIN — no ink, no marker — and never
 * claims a buff it cannot know about.
 *
 * A planeswalker draws its {@link Loyalty} instead — and both, when it is a
 * creature too (Gideon on his own turn): `adapter.ts` sets `card.power` off
 * Forge's current type line, so the badges follow the effect that made it one.
 */
function PowerToughness({ entry }: { entry: BoardCard }) {
  if (entry.card.loyalty === undefined) return <CreaturePT entry={entry} />;
  return (
    <>
      <Loyalty entry={entry} />
      {entry.card.power !== undefined && <CreaturePT entry={entry} />}
    </>
  );
}

/** A creature's damage, and its power and toughness, while a hit that changes them is still on its way to it (`./live/damage-hold.ts`). */
interface BoardHolds {
  readonly damage: Held<number>;
  readonly pt: Held<PT>;
}
const HoldsContext = createContext<BoardHolds | null>(null);
const NO_HOLD = (): (() => void) => () => undefined;

/** What `entry` is drawn with: its damage and its numbers from before a hit still in the air, else Forge's (`./live/damage-hold.ts`). */
function useShown(entry: BoardCard): BoardCard {
  const holds = useContext(HoldsContext);
  const damage = (): number | undefined => holds?.damage.shown(entry.id);
  const pt = (): PT | undefined => holds?.pt.shown(entry.id);
  const heldDamage = useSyncExternalStore(holds?.damage.subscribe ?? NO_HOLD, damage, damage);
  const heldPT = useSyncExternalStore(holds?.pt.subscribe ?? NO_HOLD, pt, pt);
  if (heldDamage === undefined && heldPT === undefined) return entry;
  return {
    ...entry,
    damage: heldDamage ?? entry.damage,
    card: heldPT === undefined ? entry.card : { ...entry.card, power: String(heldPT.power), toughness: String(heldPT.toughness) },
  };
}

function CreaturePT({ entry: forge }: { entry: BoardCard }) {
  const entry = useShown(forge);
  const pt = boardPT(entry);
  /*
   * What each number read before it last changed: a P/T impact rolls that digit out as the new one rolls in, one
   * strip (`card.css`'s `data-pt-was`), so the badge is never empty mid-roll. Kept from the previous render (state
   * set while rendering, React's own pattern for it), so it is the number that was on screen, held ones included.
   */
  const [seen, setSeen] = useState<{ power?: number; toughness?: number; was: { power?: number; toughness?: number } }>(() => ({
    power: pt?.power,
    toughness: pt?.toughness,
    was: {},
  }));
  if (seen.power !== pt?.power || seen.toughness !== pt?.toughness) {
    setSeen({ power: pt?.power, toughness: pt?.toughness, was: { power: seen.power, toughness: seen.toughness } });
  }
  /*
   * No P/T and damage marked anyway — a planeswalker, a damaged non-creature,
   * or a card with no printed base. Wave 28 §A.15:
   * *"Damage is red on the P/T badge, which `boardPT` already half does. Finish
   * it rather than writing `3 damage` beside it."* This is the other half of
   * finishing it: the number goes in the badge's own box, in the badge's own
   * hurt ink and marker, instead of becoming the one chip that outlived the
   * chips.
   */
  if (pt === null) {
    if (entry.damage <= 0) return null;
    return (
      <span
        className="board-card__pt"
        data-pt=""
        data-damage={entry.damage}
        aria-label={`${entry.damage} damage marked`}
        data-tip={`${entry.damage} damage marked`}
      >
        <span className="board-card__pt-n" data-pt-state="hurt" data-pt-of="damage">
          {entry.damage}
        </span>
      </span>
    );
  }
  const say = (what: string, value: number, state: PTState): string =>
    state === 'buffed'
      ? `${what} ${value}, up from ${what === 'power' ? pt.printed?.power : pt.printed?.toughness}`
      : state === 'hurt'
        ? `${what} ${value}, down`
        : state === 'damaged'
          ? `${what} ${value + pt.damage}, ${pt.damage} damage marked`
          : `${what} ${value}`;
  // Keyed by its value: a new number is a new element, so a P/T impact's roll (`card.css`) starts on its first frame.
  const number = (value: number, state: PTState, which: 'power' | 'toughness') => (
    <span
      key={`${which}:${value}`}
      className="board-card__pt-n"
      data-pt-state={state === 'plain' ? undefined : state}
      data-pt-of={which}
      data-pt-was={seen.was[which] !== undefined && seen.was[which] !== value ? seen.was[which] : undefined}
    >
      {value}
    </span>
  );
  const said = `${say('power', pt.power, pt.powerState)}, ${say('toughness', pt.toughness, pt.toughnessState)}`;
  // A plain/plain badge's tip would only read back the two numbers already on
  // it — the operator, 2026-10-27, on exactly that: a 15/15 Wurmcoil Engine's
  // "Power 15, toughness 15" told a sighted hoverer nothing new. Buffed, hurt
  // and damaged all add a fact the badge's ink alone does not carry (what it
  // was before, or how much damage is marked), so those keep the tip.
  const tipped = pt.powerState !== 'plain' || pt.toughnessState !== 'plain';
  return (
    <span
      className="board-card__pt"
      data-pt=""
      /* Damage, on the badge that carries it — the badge itself reads hurt, so a
         damaged creature is visible before anyone reads the two numbers. */
      data-damage={pt.damage > 0 ? pt.damage : undefined}
      aria-label={said}
      data-tip={tipped ? said.charAt(0).toUpperCase() + said.slice(1) : undefined}
    >
      {number(pt.power, pt.powerState, 'power')}
      <span aria-hidden="true">/</span>
      {number(pt.toughness, pt.toughnessState, 'toughness')}
    </span>
  );
}

/*
 * ── a card's state is DRAWN (wave 28 §A.15) ──────────────────────────────
 *
 * The operator, 2026-09-28: *"+1/+1 looks really ugly, we need a better way to
 * show that. actually all the text you have written on the card looks
 * ugly, we need to find a way to handle all of that with effects."*
 *
 * What was here was one function that turned seven states into STRINGS and
 * dropped them on a ~70px tile over real art: `tapped`, `summoning sick`,
 * `attacking`, `blocking`, `3 damage`, `token`, `1 +1/+1`. Every one of them is
 * now a treatment — or, for `token`, nothing at all (the operator, 2026-10-14:
 * "let's just get rid of the token indicator, its noise") — and each treatment
 * is in a DIFFERENT CHANNEL, which is the constraint that made this a design
 * problem rather than a CSS one:
 *
 * | state | channel | why not something else |
 * | --- | --- | --- |
 * | tapped, attacking | a quarter turn (`card.css`) | the convention, and Forge's own. An attacker reads as tapped because that is what the operator asked for in item 6 and because Forge taps it a moment later anyway |
 * | attacking, blocking | an outline in the theme's danger or success (`card.css`) and the combat arrow from it (`live/gestures/install.ts`), nothing in the corner (the operator, 2026-11-18: "just remove the extra attacking and blocking chips. we'll just use the arrows for now") | the arrow already says what it attacks or blocks, which a chip never could |
 * | damage | the P/T badge's own ink (`PowerToughness`) | the number that matters is what is LEFT, and the badge already holds it |
 * | counters | a numbered badge per kind, bottom-left | `+1/+1` is the compact `+3`; a kind the Mana font draws is its glyph, anything else falls back to its name; hovering names it |
 * | summoning sick | a corner mark, a drawn crescent, and nothing over the art (the operator, 2026-10-15: "let's drop the dashed summoning sickness on the art, not needed") | a mark is a shape, so it cannot be confused with any outline |
 *
 * **The three outlines already on a card are not ours to add a fourth to.** The
 * gestures lane draws a solid accent ring for "Forge is offering this"
 * (`card.css`'s `button.board-card__face`) and a dashed accent outline for "you
 * pointed at this as an attacker" (`live/gestures/gestures.css`). So nothing
 * here is an outline and nothing here is drawn in the accent: a player can tell
 * "Forge is offering this" from "this is sick" because the two are not the same
 * KIND of mark, never mind the same hue.
 *
 * **Every treatment has to read over ART, not against a flat tile.** Card art
 * renders in the deployed app; the artless screenshots are an artefact of
 * `e2e/play/browser.ts` aborting off-loopback requests. So the marks sit in
 * opaque capsules on the card's own chrome rather than relying on the tile's
 * background.
 */

/**
 * What a permanent holds (`adapter.ts`'s `holds`: a card exiled with it, an imprint), as chips down
 * its left edge, each the held card's own face, small (Draft Major #1: "show what Agatha's Soul
 * Cauldron and Mimic Vat hold"). A chip is a tile like any other, so hovering it enlarges that card in
 * the one inspector (`inspect/index.ts`); a card this seat may not see is a back. Inside the face, so
 * it turns with a tapped card and a press on it is a press on the card.
 */
function HeldCards({ entry }: { entry: BoardCard }) {
  const holds = entry.holds ?? [];
  if (holds.length === 0) return null;
  return (
    <span className="board-card__held" aria-label={`${entry.card.name} holds`}>
      {holds.map((h) => (
        <span key={h.id} className="board-card__held-card" data-held={h.id}>
          {h.card === null ? <span className="card-back" data-card-back="" aria-hidden="true" /> : <CardTile card={h.card} />}
        </span>
      ))}
    </span>
  );
}

/**
 * The marks a card wears, in a fixed order so two cards in a row read the same
 * way. The word rides along visually hidden (`card.css`): the picture is for
 * the player and the word is for anything that cannot see it, which is the same
 * split the P/T badge makes between its marker glyph and its accessible name.
 * Each is `copyMark.tsx`'s `CornerMark`, the one a copy's tile in a prompt wears too.
 *
 * R15 USED to add a fourth mark here (`changed`, wave 35) — a corner icon
 * reading "changed from X" in its title and accessible word. Wave 53 T drops
 * it: the operator asked again in Playtest 9 for the SAME fact, explicitly as
 * "a pill over the type bar" rather than a corner glyph, so `TypePill` below
 * replaces it rather than running alongside it — one signal for one fact, not
 * two for the same one.
 */
function StateMarks({ entry }: { entry: BoardCard }) {
  const marks: StateMark[] = [];
  if (entry.summoningSick) marks.push('sick');
  if (entry.cantBlock === true) marks.push('cantBlock');
  if (entry.copyOf !== undefined) marks.push('copy');
  if (marks.length === 0) return null;
  return (
    <ul className="board-card__marks" aria-label={`${entry.card.name} status`}>
      {marks.map((mark) => (
        <CornerMark key={mark} mark={mark} tip={mark === 'copy' ? copyTip(entry.copyOf!) : MARK_TIP[mark]} />
      ))}
    </ul>
  );
}

/**
 * What one counter says on a 70px card: a marker per kind, never one for two.
 *
 * The operator: *"Counters are a badge with a number, not `1 +1/+1`. `+1/+1` is the common case
 * and deserves the compact form; a named counter falls back to its name."* So the two P/T counters
 * are a signed number (`+3`, `−1`). The operator, 2026-11-30, on a card wearing several kinds:
 * *"make sure that a creature with multiple different kinds of counters on it has different
 * markers for each of them"*, and *"hovering the counter tells you what it is"*. So a kind the Mana
 * font draws (`adapter.ts`'s `counterGlyph`: charge, time, shield, stun, lore …) is its glyph and
 * its count, and any other kind its count and its name, clipped by the stylesheet. The tip
 * (`counterTip`) and the list's accessible name say each in full.
 */
function CounterFace({ counter }: { counter: { name: string; count: number } }) {
  if (counter.name === '+1/+1') return <span aria-hidden="true">{`+${counter.count}`}</span>;
  if (counter.name === '-1/-1') return <span aria-hidden="true">{`−${counter.count}`}</span>;
  const glyph = counterGlyph(counter.name);
  if (glyph === undefined) return <span aria-hidden="true">{`${counter.count} ${counter.name}`}</span>;
  return (
    <>
      <i className={`ms ms-counter-${glyph} board-card__counter-glyph`} aria-hidden="true" />
      <span aria-hidden="true">{counter.count}</span>
    </>
  );
}

/** What hovering a counter says: its kind as Forge names it, and how many when more than one. */
function counterTip(counter: { name: string; count: number }): string {
  return `${counter.name} counter${counter.count === 1 ? '' : ` ×${counter.count}`}`;
}

const counterKind = (name: string): string => (name === '+1/+1' ? 'plus' : name === '-1/-1' ? 'minus' : 'named');

function Counters({
  entry,
  timeFirst = false,
}: {
  entry: BoardCard;
  /**
   * In exile, a suspended card's `Time` counter is the one fact that answers
   * "how long is left" — the operator's own case (Ancestral Vision) — so it
   * leads whatever else is on the card there. `Array.prototype.sort` is
   * stable, so this only moves `Time` counters forward and leaves every other
   * pair in the order Forge sent them.
   */
  timeFirst?: boolean;
}) {
  const counters = entry.counters.filter((c) => c.count !== 0);
  if (counters.length === 0) return null;
  const ordered = timeFirst
    ? [...counters].sort((a, b) => Number(b.name === 'Time') - Number(a.name === 'Time'))
    : counters;
  return (
    <ul
      className="board-card__counters"
      aria-label={`${entry.card.name} counters: ${ordered.map((c) => `${c.count} ${c.name}`).join(', ')}`}
    >
      {ordered.map((c) => (
        <li
          key={c.name}
          className="board-card__counter"
          data-counter={counterKind(c.name)}
          data-kind={c.name}
          data-count={c.count}
          data-tip={counterTip(c)}
        >
          <CounterFace counter={c} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The card's tag rail (`tag-rail.ts`): one row, right-aligned directly above the
 * P/T badge, the first tag nearest the corner, in this order: what a resolved ability left
 * waiting, the state Forge tracks a permanent is in,
 * what was chosen for a permanent, the keywords an effect gives a held card, an eye
 * on a held card the opponent was shown, then each evergreen keyword the card
 * has NOW and was not printed with.
 *
 *   - Held changes (`BoardInteraction.held`), the operator: *"can we display
 *     modified costs on cards in hand using our applied overlay tags? should
 *     apply to anything that modifies anything in hand"*. A granted keyword (a flash,
 *     a storm the card would be cast with) is a tag here; the changed cost is `CostNow`,
 *     over the printed one.
 *
 *   - Choices, the operator, 2026-10-12: *"any card that selects a color or
 *     makes a decision that becomes a permanent thing about it on the
 *     battlefield should recieve a visual indicator."* `adapter.ts`'s
 *     `choices` — every choice property Forge tracks on the card
 *     (`CHOICE_PROPS`) — one tag each; a colour is its mana symbol, anything
 *     else its words.
 *   - States, the operator, 2026-10-21: *"class cards should show their
 *     current level as a pip"*. `adapter.ts`'s `states` (`STATE_PROPS`), one
 *     tag each: a pip per step when Forge's card names the top, the reached
 *     ones filled, else the number in the same count a collapsed mark wears.
 *   - Keywords, the operator: *"a tag on the creature when they gain
 *     flying."* (`keywordTags`).
 *   - Seen, the operator, 2026-10-15: *"much like how we created a pill for
 *     cost reduction in hand, let's also create an 'eye' pill for cards that
 *     have been revealed to your opponent"* (`BoardCard.seenByOpponent`), on a
 *     card in your hand or your library's revealed top.
 *
 * Every tag says on hover (`data-tip`, the board's one tooltip) what it is. A
 * keyword is a glyph chip (`KeywordChip`). The row never wraps, so it can never
 * reach the badge below it; what does not fit the card's width folds into a "+N"
 * chip at its end that says on hover what it holds.
 */
function CardTags({
  entry,
  choices,
  states,
  waiting,
  grants = [],
  seen = false,
}: {
  entry: BoardCard;
  choices: readonly BoardCardChoice[];
  /** What Forge tracks the permanent is in (`BoardCard.states`). */
  states: readonly BoardCardState[];
  waiting: readonly BoardCardWaiting[];
  /** The keywords an effect gives a held card (`HeldTags.grants`), each with its tip. */
  grants?: readonly { readonly word: string; readonly tip: string }[];
  /** Draw the eye: a card of the viewer's the opponent was shown (`BoardCard.seenByOpponent`). */
  seen?: boolean;
}) {
  const keywords = keywordTags(entry.keywords, entry.card.oracleText);
  const waits = sameMarks(waiting, (w) => w.kind).map((group) => ({ kind: group[0]!.kind, count: group.length, tip: listed(group.map(waitingTip)) }));
  /** Each tag: its key, what the "+N" chip says for it, and its chip. */
  const tags: { key: string; said: string; chip: ReactNode }[] = [
    ...waits.map((w) => ({
      key: `effect:${w.kind}`,
      said: w.tip,
      chip: (
        <li key={`effect:${w.kind}`} className="board-card__tag" data-effect={w.kind} data-count={w.count > 1 ? w.count : undefined} data-tip={w.tip}>
          <svg className="board-card__effect-glyph" viewBox="0 0 16 16" focusable="false" aria-hidden="true">
            <path d="M4 1h8v1.5c0 2-1.4 3.6-3 4.5v2c1.6.9 3 2.5 3 4.5V15H4v-1.5c0-2 1.4-3.6 3-4.5V7C5.4 6.1 4 4.5 4 2.5Z" />
          </svg>
          {w.count > 1 && (
            <span className="board-card__tag-count" aria-hidden="true">
              {w.count}
            </span>
          )}
        </li>
      ),
    })),
    ...states.map((state) => ({
      key: `state:${state.kind}`,
      said: stateTip(state),
      chip: (
        <li key={`state:${state.kind}`} className="board-card__tag" data-state={state.kind} data-value={state.value} data-max={state.max} data-tip={stateTip(state)}>
          {state.max === undefined || state.value > state.max ? (
            <span className="board-card__tag-count">{state.value}</span>
          ) : (
            Array.from({ length: state.max }, (_, i) => <span key={i} className="board-card__state-pip" data-filled={i < state.value ? '' : undefined} aria-hidden="true" />)
          )}
        </li>
      ),
    })),
    ...choices.map((choice, i) => ({
      key: `choice:${choice.kind}:${i}`,
      said: choiceTip(choice),
      chip: (
        <li key={`choice:${choice.kind}:${i}`} className="board-card__tag" data-choice={choice.kind} data-tip={choiceTip(choice)}>
          {choice.kind === 'color' ? choice.values.map((word) => <ChoiceWord key={word} word={word} />) : choice.values.join(', ')}
        </li>
      ),
    })),
    ...grants.map((g) => ({ key: `keyword:${g.word}`, said: g.word, chip: <KeywordChip key={`keyword:${g.word}`} word={g.word} tip={g.tip} /> })),
    ...(seen
      ? [
          {
            key: 'seen',
            said: SEEN_TIP,
            chip: (
              <li key="seen" className="board-card__tag" data-seen data-tip={SEEN_TIP}>
                <svg className="board-card__seen-glyph" viewBox="0 0 16 16" focusable="false" aria-hidden="true">
                  <path
                    fillRule="evenodd"
                    d="M8 3C4.4 3 1.6 5.4.5 8c1.1 2.6 3.9 5 7.5 5s6.4-2.4 7.5-5C14.4 5.4 11.6 3 8 3Zm0 1.9a3.1 3.1 0 1 0 0 6.2 3.1 3.1 0 0 0 0-6.2Zm0 1.7a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8Z"
                  />
                </svg>
              </li>
            ),
          },
        ]
      : []),
    ...keywords.map((word) => ({ key: `keyword:${word}`, said: word, chip: <KeywordChip key={`keyword:${word}`} word={word} tip={keywordTip(word, entry.grantedBy?.[word.toLowerCase()])} /> })),
  ];
  const rail = useRef<HTMLUListElement>(null);
  const shown = useRailFit(
    rail,
    tags.map((t) => t.key).join('|'),
  );
  if (tags.length === 0) return null;
  const hidden = shown === null ? [] : tags.slice(Math.max(0, shown));
  return (
    <ul ref={rail} className="board-card__tags" aria-label={`${entry.card.name}: ${tags.map((t) => t.said).join('; ')}`}>
      {(shown === null ? tags : tags.slice(0, Math.max(0, shown))).map((t) => t.chip)}
      {hidden.length > 0 && shown !== -1 && (
        <li className="board-card__tag" data-more={hidden.length} data-tip={hidden.map((t) => t.said).join(', ')}>
          +{hidden.length}
        </li>
      )}
    </ul>
  );
}

/**
 * What a held card costs NOW (`HeldTags.cost`), as pips over the cost printed at the top of the card:
 * the operator, 2026-11-19, *"it should be on top of the manacost at the top of the card"*. At least as
 * wide as the printed cost (`--printed-pips`, `card.css`), so none of it shows beside the one that replaced it.
 */
function CostNow({ entry, cost }: { entry: BoardCard; cost: NonNullable<HeldTags['cost']> }) {
  return (
    <span
      className="board-card__cost"
      data-cost={cost.tokens.join(' ')}
      data-cost-change={cost.change}
      data-tip={cost.tip}
      aria-label={`${entry.card.name} costs ${cost.tokens.join(' ')}`}
      style={{ '--printed-pips': entry.card.manaCost.length } as CSSProperties}
    >
      {/* The capsule already carries its own `data-tip` (why the cost changed);
          a native tooltip on one pip would only repeat the glyph it sits on. */}
      {cost.tokens.map((token, i) => (
        <ManaPip key={`${token}-${i}`} token={token} titled={false} />
      ))}
    </span>
  );
}

/**
 * A keyword tag: its Mana ability glyph in a round chip (`adapter.ts`'s `keywordGlyph`), our own
 * mark where the board already draws one for it (storm, the seat status's), or its first two
 * letters where neither is. The word itself is the tip's and the rail's label's.
 */
function KeywordChip({ word, tip }: { word: string; tip: string }) {
  const glyph = keywordGlyph(word);
  const name = word.toLowerCase();
  return (
    <li className="board-card__tag" data-keyword={name} data-tip={tip}>
      {glyph !== undefined ? (
        <i className={`ms ms-ability-${glyph}`} aria-hidden="true" />
      ) : name === 'storm' ? (
        <StormArt className="board-card__keyword-art" />
      ) : (
        <span aria-hidden="true">{word.slice(0, 2)}</span>
      )}
    </li>
  );
}

/**
 * Storm, drawn: a bolt and two smaller copies trailing it, a spell and its echoes. Ours, as geometry
 * like the library mark; the one storm mark, for the storm count and the storm tag alike.
 */
function StormArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3.45 7.42 0.5 11.41h1.99l-1.04 3.38 3.9-4.42H3.36l1.13-2.95ZM7.63 4.5 4.06 9.33h2.41l-1.26 4.09 4.72-5.35H7.52l1.37-3.57ZM12.69 1.21 8.35 7.09h2.93l-1.53 4.98 5.75-6.51h-2.94l1.66-4.35Z" />
    </svg>
  );
}

/**
 * The operator, 2026-10-20: *"once the white hourglass happens more than once, let's just display it
 * once and show a number next to it that we increment rather than continuing to stack the icon
 * lower."* Marks that draw the same (`key`) are one group, in the order each first appears, so the
 * card wears one mark per kind and a count beside it; Kappa Cannoneer's third "can't be blocked this
 * turn" is a 3, not a third hourglass down the card.
 */
function sameMarks<T>(marks: readonly T[], key: (mark: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const mark of marks) groups.set(key(mark), [...(groups.get(key(mark)) ?? []), mark]);
  return [...groups.values()];
}

/** One line per distinct line, with how many times it was said: what a collapsed mark's tip lists. */
function listed(lines: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, n]) => (n > 1 ? `${line} (×${n})` : line)).join('\n');
}

/** A chosen colour: the Mana font's own symbol (D20), or the word when it names none. */
function ChoiceWord({ word }: { word: string }) {
  const token = colorWordToken(word);
  // The enclosing tag already carries the choice in words as its own `data-tip`.
  return token === null ? <>{word}</> : <ManaPip token={token} titled={false} />;
}

/**
 * R15 (wave 53 T), the operator, Playtest 9: *"cards like 'Magus of the moon'
 * and 'Urborg tomb of yawgmoth' change the types of cards. i need this to be
 * visually indicated by a tag of some kind … put one of our overlay pills
 * over the type bar."*
 *
 * `entry.changedFrom` is `adapter.ts`'s own comparison — the wire's CURRENT
 * `Type` against the PRINTED type line Forge names for it (`PlayBridge.java`'s
 * `printedTypes`) — set only when they disagree, a token's line led by `Token` on either side. The
 * pill's own visible text is the CURRENT type line — Forge's words, read live — so a glance says
 * what the permanent IS now, a token copy drawn with its card's art included;
 * hovering it (its `data-tip`, the board's one tooltip, `tip/index.ts`) says
 * what it was PRINTED as.
 *
 * Positioned over the type bar — roughly where `CardTile`'s own `.card__type`
 * sits, just under the name row — rather than in a free corner: the marks
 * (top-left), the counters (bottom-left) and the P/T badge (bottom-right)
 * with the tag rail above it all stay exactly where they were.
 */
function TypePill({ entry }: { entry: BoardCard }) {
  const changed = entry.changedFrom;
  if (changed == null) return null;
  return (
    <span className="board-card__type-pill" data-tip={`Printed as ${changed.printed}`}>
      {changed.current}
    </span>
  );
}

/**
 * One card, and — when it is the bottom of a pile — everything stacked on it.
 *
 * The pile's own `<li>` IS the bottom card, and the cards above it are a nested
 * list inside it. That shape is load-bearing in two directions:
 *
 *   - a battlefield row still answers `:scope > ul.zone__cards > li.board-card`
 *     with one element per VISUAL column, which is what `e2e/table-fit.spec.ts`
 *     measures a card's width from and what `e2e/play.spec.ts` walks;
 *   - every card keeps its own `data-card-id` at its own depth, unique across
 *     the board, which is what the other three lanes read.
 *
 * A lone card renders exactly the markup it rendered before piles existed: no
 * wrapper, no nested list, no extra attribute. Only a pile of two or more is
 * different, and only inside its own box (`card.css` fans and offsets within
 * one card's width — nothing about a pile changes the slot it is in).
 *
 * **Every card in the pile gets the SAME `--pile-fan`, set inline, from the
 * pile's own size.** `card.css`'s own comment next to
 * `.board-card[data-pile-size]` says every card in a pile is narrowed by the
 * whole fan, but its `:has()` selectors only ever reach the BASE card: the
 * default rule `.board-card { --pile-fan: 0px }` matches every nested pile
 * member too and wins there — custom properties are per-element, and a
 * selector matching the element itself always beats an ancestor's inherited
 * value. Left to that cascade, a fanned member draws at its full,
 * un-narrowed width and runs past the pile's own box. Computing the fan once
 * here and setting it as an inline style on every `<li>` of the pile sidesteps
 * the cascade entirely — inline always wins over a class rule for the same
 * element — so `card.css` needs no change for this.
 */
interface CardOnBoardProps {
  entry: BoardCard;
  interaction: BoardInteraction | undefined;
  arranging?: Arranging;
  /**
   * Which arrangeable slot this card is in: a battlefield row, or `hand`. Absent
   * in a graveyard, in an exile pile and on the opponent's hidden hand — the
   * zones no gesture of this lane starts in.
   */
  slot?: ArrangeSlot;
  /** The whole pile, on its bottom card. Absent for a lone card and for members. */
  pile?: Pile;
  /** How many cards the whole pile holds, base included. Absent for a lone card. */
  pileSize?: number;
  /** 0 for the bottom of a pile, 1 for the card on it, and so on. */
  depth?: number;
  /**
   * This card sits in an exile pile. The operator: *"ancestral visions is a
   * card placed into exile with suspend counters. we need a way to visualize
   * cards in exile with counters on them."* Exile is not a battlefield, so
   * none of the other state marks (summoning sick, attacking, blocking) mean
   * anything there — only the counters do, because a suspended card's time
   * counters are the one fact about it a player needs to see without opening
   * the inspector.
   */
  inExile?: boolean;
  /** The library's top card, drawn under its owner's avatar while the seat may see it — not a permanent. */
  libraryTop?: boolean;
}

/**
 * Everything `CardOnBoard` draws of the interaction for one card: its own facts, and the callbacks it hands on.
 * A board-wide interaction object is new on every commit, and most of what it says is about other cards, so a
 * card compares only this. Anything `CardOnBoard` reads off `interaction` must be in this list, or the card
 * would keep drawing what it said before.
 */
function cardFacts(interaction: BoardInteraction | undefined, id: number): readonly unknown[] {
  if (interaction === undefined) return [];
  return [
    interaction.selectable.has(id),
    interaction.highlighted?.has(id) ?? false,
    interaction.doomAsk?.candidates.has(id) ?? false,
    doomedMark(id, interaction.doomAsk, interaction.doomHover ?? null),
    interaction.damagePreview?.get(id) ?? 0,
    interaction.selectionOpen === true,
    interaction.declaringAttackers === true,
    interaction.castForbidden?.get(id),
    interaction.blockFocus === id,
    interaction.combatReady?.has(id) ?? false,
    interaction.actionable?.has(id) ?? false,
    interaction.refused?.card === id ? interaction.refused.seq % 2 : -1,
    JSON.stringify(interaction.held?.get(id) ?? null),
    interaction.onSelectCard,
    interaction.onRefusedCard,
    interaction.onDoomHover,
  ];
}

const sameFacts = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/**
 * `CardOnBoard`'s memo: a card draws again only when something it draws changed. Its card objects are kept across
 * views when unchanged (`adapter.ts`'s `keepUnchangedCards`), so the cards compare by identity; a pile is a new array
 * every render, so it compares card by card. The interaction is the live board's same object while it says the same
 * (`LiveBoard.tsx`'s `useSame`), and then no card reads its facts at all.
 */
function sameCardProps(a: CardOnBoardProps, b: CardOnBoardProps): boolean {
  const pa = a.pile ?? [a.entry];
  const pb = b.pile ?? [b.entry];
  return (
    a.entry === b.entry &&
    a.arranging === b.arranging &&
    a.slot === b.slot &&
    a.pileSize === b.pileSize &&
    a.depth === b.depth &&
    a.inExile === b.inExile &&
    a.libraryTop === b.libraryTop &&
    (a.pile === undefined) === (b.pile === undefined) &&
    pa.length === pb.length &&
    pa.every((c, i) => c === pb[i]) &&
    (a.interaction === b.interaction || pa.every((c) => sameFacts(cardFacts(a.interaction, c.id), cardFacts(b.interaction, c.id))))
  );
}

/** `card.css`'s `--stack-step` on `.board-card[data-pile-size]`. Keep the two in sync. */
const STACK_STEP = 8;
/** Forge's `UI_MAX_STACK_DEPTH` (4 cards total), less the base card itself. */
const MAX_FAN_DEPTH = 3;


const CardOnBoard = memo(function CardOnBoard({
  entry,
  interaction,
  arranging,
  slot,
  pile,
  /** How many cards the WHOLE pile holds, base included. Absent for a lone card. */
  pileSize,
  depth = 0,
  inExile = false,
  libraryTop = false,
}: CardOnBoardProps) {
  const selectable = interaction !== undefined && interaction.selectable.has(entry.id);
  /** This card is one Forge already marked picked, not merely offered — see `BoardInteraction.highlighted`. */
  const picked = interaction !== undefined && (interaction.highlighted?.has(entry.id) ?? false);
  /** AF397: this card is one the open choice could take — see `BoardInteraction.doomAsk`. */
  const doomCandidate = interaction?.doomAsk?.candidates.has(entry.id) ?? false;
  const doomed = doomedMark(entry.id, interaction?.doomAsk, interaction?.doomHover ?? null);
  const previewed = interaction?.damagePreview?.get(entry.id) ?? 0;
  /*
   * A card Forge is ASKING ABOUT belongs to Forge, and that — not "actionable" —
   * is what the arrangement stands down on.
   *
   * Why it has to stand down at all: the two gestures on this board are not
   * exclusive on their own. The interaction lane starts its targeter drag on
   * `pointerdown` over a card in `interaction.selectable`
   * (`live/gestures/install.ts`), and `useArrangeDrag` ALSO starts from the
   * same press on a `data-arrange-card` — so one press would both rearrange
   * the board and send a `selectCard` on release.
   *
   * Why the condition is `selectionOpen && selectable` and not `selectable`:
   * `selectable` also carries Forge's ACTIONABLE set (`setWeaklySelectable`),
   * which on your own turn is most of your own lands and creatures. Gating on
   * that made the board unarrangeable for most of a game — the opposite of
   * *"i dont want these snapping zones… put cards wherever they want"*, and
   * `e2e/table-fit.spec.ts` red on it: a permanent it dragged between rows was
   * not arrangeable, so the drag never started and the card did not move. An
   * actionable highlight is Forge saying "you could", not "I am asking".
   *
   * So: arranging is what you do with a card Forge is not asking about. Both
   * gestures keep working, and neither has to guess what the other is doing —
   * the attribute the browser reads is the same fact the pointer lane tests.
   */
  const inOpenSelection = selectable && interaction?.selectionOpen === true;
  /*
   * The other lane's gesture that starts on a card of your own: the attack
   * declaration. Forge publishes no open selection for it, so `selectionOpen`
   * cannot cover this and the fact is carried separately — see the field.
   */
  /** A card drawn under its keeper (`withTucked`) is in exile, not a permanent: no battlefield marks. */
  const onBattlefield = slot !== undefined && slot !== 'hand' && entry.tuckedUnder === undefined;
  /** What continuous effects change about this card while it is held (`BoardInteraction.held`). */
  const held = slot === 'hand' ? interaction?.held?.get(entry.id) : undefined;
  /** The one piece of the state layer that also reads off the battlefield — see `inExile`. */
  const showCounters = onBattlefield || inExile;
  const itsAttackToDeclare =
    interaction?.declaringAttackers === true && onBattlefield && permanentType(entry) === 'creatures';
  /**
   * Whether this card may be PICKED UP. Whether a card may be DROPPED ON is a
   * different question and needs no markup: the snap reads every pile's box in the
   * slot, pinned cards included, so a card the player cannot pick up is still a
   * place they can put one.
   *
   * Never a hand card: dragging one out of hand onto the battlefield is how a
   * land or a spell is played, and a press on it — Forge-offered or not — is
   * `live/gestures/install.ts`'s own gesture now, never this component's. A
   * hand card still arranges (the header's "The hand is arranged too" has the
   * argument), just not through this attribute.
   */
  const arrangeable = arranging !== undefined && slot !== undefined && slot !== 'hand' && !inOpenSelection && !itsAttackToDeclare;
  const above = pile === undefined ? [] : pile.slice(1);
  /*
   * The fan every card in the pile is narrowed by, computed ONCE from the
   * pile's own size and set inline on every card of it — base and fanned
   * alike — so `card.css`'s `--pile-fan` cascade (which only ever reached the
   * base card; see this function's own header) cannot leave a member at its
   * full, un-narrowed width. `STACK_STEP`/`MAX_FAN_DEPTH` mirror `card.css`'s
   * `--stack-step: 8px` and Forge's `UI_MAX_STACK_DEPTH` (4 cards: the base
   * plus 3 fanned) exactly — if either changes there, it must change here too.
   */
  const pileFan = pileSize === undefined || pileSize <= 1 ? 0 : Math.min(pileSize - 1, MAX_FAN_DEPTH) * STACK_STEP;
  const copies = pile === undefined ? null : copiesIn(pile);
  const flying = onBattlefield && hasKeyword(entry.keywords, 'flying');
  /** Where in its loop a flyer is (`card.css`'s `--fly-phase`). */
  const flyPhase = flying ? loopPhase(entry.id) : undefined;
  const protection = onBattlefield && entry.hidden !== true ? protectionOf(entry.keywords) : undefined;
  /** An effect forbids casting this held card (`BoardInteraction.castForbidden`): drawn greyed, and its tip says why. */
  const forbidden = onBattlefield ? undefined : interaction?.castForbidden?.get(entry.id);
  /** A Room on the battlefield is drawn as its doors — see `RoomDoors`. */
  const doors = onBattlefield && entry.hidden !== true ? roomDoors(entry) : null;

  return (
    <li
      className="board-card"
      style={
        pileFan > 0 || flyPhase !== undefined || protection !== undefined
          ? ({
              ...(pileFan > 0 && { '--pile-fan': `${pileFan}px` }),
              ...(flyPhase !== undefined && { '--fly-phase': flyPhase.toFixed(4) }),
              ...(protection !== undefined && { '--protection-phase': loopPhase(entry.id).toFixed(4) }),
            } as CSSProperties)
          : undefined
      }
      /*
       * Forge's own `Tapped`, unchanged and still its alone. `data-attacking` is
       * beside it rather than folded into it (item 6: *"creatures should tap when
       * they are attacking"*) because the two are different facts and only the
       * DRAWING is shared — `card.css` turns a card on either, and the gestures
       * lane's `data-attack-intent` still means the third thing, "you pointed at
       * this", which is neither.
       */
      data-tapped={entry.tapped || undefined}
      data-attacking={entry.attacking || undefined}
      /* Attacking does not tap it, so `card.css` does not turn it for attacking. */
      data-vigilant={hasKeyword(entry.keywords, 'vigilance') || undefined}
      /* Loops on the wing (`card.css`): a flyer, by Forge's current keywords. */
      data-flying={flying || undefined}
      data-protection={protection}
      data-blocking={entry.blocking || undefined}
      data-board-card={entry.id}
      data-card-id={entry.id}
      data-selectable={selectable || undefined}
      /* A picked card keeps `data-selectable` too — see `BoardInteraction.highlighted`'s own note. */
      data-picked={picked || undefined}
      data-block-focus={(interaction?.blockFocus === entry.id) || undefined}
      data-combat-ready={(onBattlefield && (interaction?.combatReady?.has(entry.id) ?? false)) || undefined}
      /* Item 16 — see `BoardInteraction.actionable`'s own note. */
      data-can-act={(interaction?.actionable?.has(entry.id) ?? false) || undefined}
      data-library-top={libraryTop || undefined}
      data-only-viewer={(libraryTop && entry.onlyViewer === true) || undefined}
      data-cast-forbidden={forbidden === undefined ? undefined : ''}
      data-tip={forbidden}
      data-refused={interaction?.refused?.card === entry.id ? (interaction.refused.seq % 2 === 0 ? 'even' : 'odd') : undefined}
      /* Forge says this card is attached to something: not the player's doing. */
      data-attached={(entry.attachedToId ?? null) !== null || undefined}
      data-tucked={entry.tuckedUnder}
      data-pile-size={above.length > 0 ? pile!.length : undefined}
      data-pile-depth={depth > 0 ? depth : undefined}
      /*
       * The slot the card is in, on exactly the presses `useArrangeDrag` owns;
       * the gestures layer stands down on it (`live/gestures/install.ts`'s
       * `arrangeable`).
       */
      data-arrange-card={arrangeable ? slot : undefined}
      data-room={doors !== null || undefined}
      data-doomed={doomed}
      /* AF397: a candidate's own board draws `doom.css`'s look from where the seat points — nothing on the wire. */
      onPointerEnter={doomCandidate ? () => interaction?.onDoomHover?.(entry.id) : undefined}
      onPointerLeave={doomCandidate ? () => interaction?.onDoomHover?.(null) : undefined}
    >
      {/*
       * R10 (wave 35), diagnosed: this used to be a `<button>` when `selectable`
       * and a plain `<div>` otherwise. `selectable` folds in `declaredAttackers`
       * (`live/match.ts`), which only counts a just-declared attacker once
       * Forge's `buttons` update shows "Call Back" — a SEPARATE signal from the
       * view's own `Attacking` flag, so there is a real window, between the two
       * arriving, where a creature is `attacking` but not yet (again) selectable.
       * Switching DOM element type (`button` → `div` → `button`) across that
       * window unmounts this whole subtree each time — a fresh `<img>` with
       * nothing painted over the text underneath it for a frame, which is
       * exactly "a flicker of 'Creature' and rules text when a creature taps to
       * attack." The face is now always the same element — a `<button>` — so
       * the window in the data can no longer cause a window in the DOM. The
       * selectable-only styling moved from a `button.board-card__face` tag
       * selector to `.board-card[data-selectable] > .board-card__face` in
       * `card.css`, which was the only thing still keyed off the tag.
       *
       * NOT `disabled` (found live, by lane E's e2e run): a real browser never
       * dispatches pointer events to, or bubbles them past, a `disabled` form
       * control — the HTML spec's own behaviour, which jsdom does not
       * reproduce (every unit test here fired `pointerdown` directly on the
       * element and jsdom delivered it regardless), so this shipped a second
       * regression the first one's own tests could not see: a disabled card's
       * arrange-drag could never START on a real mouse, because
       * `useArrangeDrag`'s board-level listener never saw the press at all.
       * `tabIndex={-1}` keeps the same accessibility outcome (out of the tab
       * order) without touching whether the browser delivers pointer events.
       * An unoffered card's click sends nothing either way: it reaches only
       * `onRefusedCard`, which logs it and says a summoning-sick creature's line.
       */}
      <button
        type="button"
        className="board-card__face"
        tabIndex={selectable ? undefined : -1}
        aria-label={
          selectable
            ? `${picked ? 'Picked, ' : 'Select '}${entry.card.name}${entry.tapped ? ', tapped' : ''}`
            : undefined
        }
        /* The same fact the drawing says, for anything that cannot see the mark. */
        aria-pressed={selectable ? picked : undefined}
        onClick={
          selectable
            ? () => interaction.onSelectCard(entry.id)
            : interaction?.onRefusedCard === undefined
              ? undefined
              : () => interaction.onRefusedCard!(entry.id)
        }
      >
        {/*
         * `liveText`: Forge's live `AbilityText` (`adapter.ts`), shown in
         * place of the printed oracle text when it says something the
         * printed text does not (a Haunt-granted keyword). The inspector
         * clones this exact tile, so this is also the inspector's own text
         * source — nothing else to change there.
         */}
        {entry.hidden === true ? (
          <HiddenCard card={entry.card} />
        ) : doors !== null ? (
          <RoomDoors doors={doors} state={entry.doors!} />
        ) : (
          <CardTile card={entry.card} liveText={entry.abilityText} conditionMet={entry.conditionMet === true} />
        )}
        {/* Over the art, inside the face so it turns with a tapped card (`card.css`). */}
        {protection !== undefined && <span className="board-card__protection" aria-hidden="true" />}
        {onBattlefield && <HeldCards entry={entry} />}
      </button>
      {picked && (
        <span className="board-card__picked" aria-hidden="true" data-tip="Picked">
          <CheckMark className="board-card__picked-art" />
        </span>
      )}
      {onBattlefield && <PowerToughness entry={entry} />}
      {onBattlefield && previewed > 0 && (
        <span className="board-card__damage-preview" data-damage-preview={previewed} aria-label={`${previewed} damage to be dealt`}>
          {previewed}
        </span>
      )}
      {onBattlefield && <StateMarks entry={entry} />}
      {showCounters && <Counters entry={entry} timeFirst={inExile} />}
      {(onBattlefield || slot === 'hand' || (libraryTop && entry.seenByOpponent === true)) && (
        <CardTags
          entry={entry}
          choices={onBattlefield ? (entry.choices ?? []) : []}
          states={onBattlefield ? (entry.states ?? []) : []}
          waiting={onBattlefield ? (entry.waiting ?? []) : []}
          grants={held?.grants}
          seen={(slot === 'hand' || libraryTop) && entry.seenByOpponent === true}
        />
      )}
      {held?.cost !== undefined && <CostNow entry={entry} cost={held.cost} />}
      {onBattlefield && <TypePill entry={entry} />}
      {/*
       * NOT gated on `onBattlefield`: the haunting card's own pill reads on
       * the card itself while it sits in EXILE (Haunt's own zone after it
       * resolves), not on the creature it haunts. `Relations` draws nothing
       * for the common case (no relation at all).
       */}
      <Relations entry={entry} />
      {copies !== null && (
        <span className="board-card__copies" data-copies={copies} data-tip={`${copies} copies of ${entry.card.name}`}>
          ×{copies}
        </span>
      )}
      {above.length > 0 && (
        <ul className="board-card__pile" aria-label={`Stacked on ${entry.card.name}`}>
          {above.map((c, i) => (
            <CardOnBoard
              key={c.id}
              entry={c}
              interaction={interaction}
              arranging={arranging}
              slot={slot}
              pileSize={pileSize}
              depth={i + 1}
            />
          ))}
        </ul>
      )}
    </li>
  );
}, sameCardProps);

/** Where in a loop a card's own motion starts (0–1): from its id, so two never move in step, and the same on both screens. */
function loopPhase(id: number): number {
  return (((id * 0.618034) % 1) + 1) % 1;
}

/**
 * The protection effect a permanent wears (`card.css`'s `[data-protection]`), by Forge's current
 * keywords: one a card, the widest it has — shroud covers hexproof, hexproof covers ward.
 */
function protectionOf(keywords: readonly string[] | undefined): 'shroud' | 'hexproof' | 'ward' | undefined {
  return (['shroud', 'hexproof', 'ward'] as const).find((k) => hasKeyword(keywords, k));
}

/**
 * A Room's two doors as the tiles to draw, left then right — its faces, each cropped to its half of
 * the card and marked with its state (`adapter.ts`'s `BoardCard.doors`). Null for any other card.
 */
function roomDoors(entry: BoardCard): readonly [TileCard, TileCard] | null {
  if (entry.doors === undefined) return null;
  const faces = entry.card.faces ?? [];
  // Each door is a tile of its own, and the other door is the face its wheel turns to.
  const tile = (door: BoardDoor): TileCard | undefined => {
    const face = faces.find((f) => f.name === door.name && f.door !== undefined);
    return face === undefined ? undefined : { ...face, cardId: entry.card.cardId, faces: faces.filter((f) => f !== face) };
  };
  const left = tile(entry.doors[0]);
  const right = tile(entry.doors[1]);
  return left === undefined || right === undefined ? null : [left, right];
}

/**
 * The operator, 2026-10-19: *"cards like 'Walk-In Closet' it's hard to tell whats actually going on.
 * which room was played, which room is active? has the door been unlocked?"* A Room on the battlefield
 * is drawn turned, as its printed card reads: its two doors upright side by side, each its own half of
 * the card's image. A locked door is dimmed under a padlock, an unlocked one full strength under an
 * open door (`CardTile`'s `DoorMark`, so the inspector's enlargement shows the same). A press on the
 * Room is Forge's offer of the card, its unlocks among it, and a choice between two is drawn as these
 * same doors (`prompts/ChoicePrompts.tsx`'s `facedAbilities`).
 *
 * A door that unlocks while drawn plays a beat (`data-unlocking`, `card.css`) for
 * {@link UNLOCK_BEAT_MS}, which the sheet reads as `--unlock-ms`. A door already open when the Room arrives does not: the cast is its own beat.
 */
function RoomDoors({ doors, state }: { doors: readonly [TileCard, TileCard]; state: readonly [BoardDoor, BoardDoor] }) {
  const opening = useUnlockBeat(state);
  return (
    <span className="board-card__doors" style={{ '--unlock-ms': `${UNLOCK_BEAT_MS}ms` } as CSSProperties}>
      {doors.map((door, i) => (
        <span key={door.name} className="board-card__door" data-door-side={i === 0 ? 'left' : 'right'} data-unlocking={opening.has(door.name) || undefined}>
          <CardTile card={door} />
        </span>
      ))}
    </span>
  );
}

/** The doors of `doors` that unlocked since the last draw, for {@link UNLOCK_BEAT_MS}. */
function useUnlockBeat(doors: readonly BoardDoor[]): ReadonlySet<string> {
  const shown = useRef<string | null>(null);
  const [opening, setOpening] = useState<ReadonlySet<string>>(NO_DOORS);
  const key = doors.map((d) => `${d.name}:${d.unlocked ? 1 : 0}`).join('|');
  useEffect(() => {
    const before = shown.current;
    shown.current = key;
    if (before === null) return undefined;
    const was = new Set(before.split('|'));
    const opened = key
      .split('|')
      .filter((door) => door.endsWith(':1') && was.has(`${door.slice(0, -2)}:0`))
      .map((door) => door.slice(0, -2));
    if (opened.length === 0) return undefined;
    setOpening(new Set(opened));
    const timer = window.setTimeout(() => setOpening(NO_DOORS), UNLOCK_BEAT_MS);
    return () => window.clearTimeout(timer);
  }, [key]);
  return opening;
}

const NO_DOORS: ReadonlySet<string> = new Set();

/**
 * One zone's slot. The list is always rendered, empty or not: its box is the
 * zone's box, and an empty zone that drew something else instead (a word, a
 * shorter element, nothing at all) would be a different size from a full one.
 */
function Zone({
  owner,
  ownerSide,
  zone,
  label,
  cards,
  interaction,
  arranging,
  onOpen,
  portrait = false,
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
   * Present only on the viewer's own HAND — the one `Zone` whose order is the
   * player's. A graveyard and an exile pile are Forge's own order and get
   * `undefined`, so no card in them is arrangeable and the list takes no drop.
   * `cards` arrives already in the player's order (`handOrder`).
   */
  arranging?: Arranging;
  /**
   * Portrait (the operator, after the look artifact: "use a similar scrolling carousel" for the
   * hand): only ever passed `true` on the viewer's own hand (`PlayerArea` only renders `Zone` with
   * `zone="hand"` for `player.isViewer`). Gives the hand's own `<ul>` the `lane-my-hand` test id
   * `usePortraitLanes` (`Board.tsx`) finds every lane scroller by, so it gets the identical peek
   * and edge chevrons every board lane already has — not a second scroller.
   */
  portrait?: boolean;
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
         * The count `board.css` sizes this list from — see `Battlefield` below.
         * A HAND only: a graveyard and an exile are piles, sized by their own box
         * and not by a row count, so writing it there would be dead markup.
         */
        style={zone === 'hand' ? ({ '--cols': cards.length } as CSSProperties) : undefined}
        data-arrange-slot={arranging === undefined ? undefined : 'hand'}
        data-testid={portrait && zone === 'hand' ? 'lane-my-hand' : undefined}
      >
        {cards.map((c) => (
          <Fragment key={c.id}>
            {zone === 'hand' && held?.cardId === c.id ? <li data-hand-gap="" aria-hidden="true" style={{ height: held.height }} /> : null}
            <CardOnBoard entry={c} interaction={interaction} arranging={arranging} slot={arranging === undefined ? undefined : 'hand'} inExile={zone === 'exile'} />
          </Fragment>
        ))}
      </ul>
    </ZoneShell>
  );
}

/**
 * A zone's slot. **No panel and no caption** — wave 26 §A.3.
 *
 * The operator, 2026-09-27, asked directly: *"yes drop the zone labels too"*, and
 * the panel chrome went with them (`docs/planning/board-layout-2026-09-27.md`).
 * A zone is identified by WHERE IT IS and what is in it — the hand is the row
 * nearest you, the graveyard is the pile under your portrait — which is how a
 * table works and why it needs no captions. So this draws no `<h4>`, no border
 * and no fill; the fill each row still has is its SURFACE (a battlefield is
 * sunken, a hand is raised), which is a different instruction of the operator's
 * and is `board.css`'s.
 *
 * Two things survive the deletion and neither is cosmetic:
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
function ZoneShell({
  owner,
  ownerSide,
  zone,
  label,
  count,
  canAct = false,
  onClick,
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
   * (`data-can-act`), the ring being on the offered card's own strip (`board.css`).
   */
  canAct?: boolean;
  /** A pile's opener — see `Zone`'s `onOpen`. */
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  return (
    <section
      className={`zone zone--${zone}`}
      onClick={onClick}
      aria-label={`${owner} ${label}`}
      data-zone={zone}
      data-owner={ownerSide}
      data-count={count}
      data-can-act={canAct || undefined}
    >
      {children}
    </section>
  );
}

/**
 * A battlefield. By DEFAULT (`layout === 'single'`, item 11) it is one
 * undivided lane: every permanent in placement order, no type sections, no
 * lane labels. As the ALTERNATE (`type-separated`) it is four labelled rows
 * in the same fixed slot, all four always drawn — wave 26's markup, unchanged,
 * for the tests and the operator's own choice that still want it.
 *
 * Both are the default ordering plus the player's own arrangement on top of
 * it; `arranging` is present only on the viewer's own side.
 */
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

function Battlefield({
  player,
  ownerSide,
  interaction,
  arranging,
  arranged,
  layout,
  leaving = NOTHING_LEAVING,
  foreign = NOTHING_FOREIGN,
  portrait = false,
}: {
  player: BoardPlayer;
  ownerSide: ZoneOwner;
  interaction: BoardInteraction | undefined;
  arranging: Arranging | undefined;
  arranged: Arrangement;
  layout: BoardLayout;
  /** This battlefield's permanents still drawn leaving (`live/departures.ts`): their places are kept as gaps. */
  leaving?: readonly Departure[];
  /** Every OTHER player's battlefield, for `group()` alone (item 6: an attachment follows its host, not its controller). */
  foreign?: readonly BoardCard[];
  /**
   * Portrait (Settled 3): `layout` is always `'single'` here (`Board` forces
   * it), and each of the two tiers becomes its own sideways-scrolling lane —
   * `lane-their-lands`/`lane-their-permanents`/`lane-my-permanents`/
   * `lane-my-lands` (the test-id contract) — rather than the desktop's
   * vertical stack. No markup here changes shape; only the tier's own
   * `data-testid` (the contract's id) and the wrapping `.zone__tiers`'
   * `data-portrait-lanes` (`portraitLanesIn`, below, finds every lane by it
   * without re-querying `data-tier` itself) are added.
   */
  portrait?: boolean;
}) {
  const leavingIds = new Set(leaving.map((d) => d.cardId));
  const present = withLeaving(withTucked(player.battlefield, player.exile), leaving);
  const grouped = drawnRows(portrait === true ? portraitGroup(present, foreign) : group(present, player.id, arranged, layout, foreign), layout);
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

  if (layout === 'single') {
    /*
     * Two tiers, back (lands) and front (everything else), each its own list and
     * each a slot a card may be put in even while it is empty. The viewer's front
     * tier is the upper one — towards the centre line — and the opponent's is the
     * mirror: their back row is on top and their front row nearest the middle.
     * `--cols` is the busier tier's, so a land under a creature is the same width.
     */
    const tiers: readonly ('front' | 'back')[] = ownerSide === 'them' ? ['back', 'front'] : ['front', 'back'];
    return (
      <ZoneShell
        owner={player.name}
        ownerSide={ownerSide}
        zone="battlefield"
        label="Battlefield"
        count={player.battlefield.length}
      >
        {/*
         * No row wrapper and no `data-board-row` anywhere — that absence is what
         * `Board.test.ts` reads as "the default has no type sections". A tier is
         * not a type section: it is `data-arrange-slot`, and where a card goes by
         * default rather than a bucket it is confined to.
         */}
        <div className="zone__tiers" data-tiers={ownerSide === 'them' ? 'mirrored' : undefined} data-portrait-lanes={portrait || undefined}>
          {tiers.map((tier) => (
            <ul
              key={tier}
              className={portrait ? 'zone__cards edge-cue' : 'zone__cards'}
              data-tier={tier}
              data-testid={portrait ? laneTestId(ownerSide, tier) : undefined}
              /* Portrait folds an empty lane and sizes a sparse or crowded one by it (`portrait.css`, `measurePortraitLane`). */
              data-count={portrait ? rows[tier].length : undefined}
              style={{ '--cols': cols(rows, layout) } as CSSProperties}
              data-arrange-slot={arranging === undefined ? undefined : tier}
            >
              {rows[tier].map((pile, i) => pileItem(pile, tier, i))}
            </ul>
          ))}
        </div>
      </ZoneShell>
    );
  }

  return (
    <ZoneShell
      owner={player.name}
      ownerSide={ownerSide}
      zone="battlefield"
      label="Battlefield"
      count={player.battlefield.length}
    >
      {/*
       * `--cols` is the count `board.css` cannot take for itself: a lane is
       * `contain: size`, so nothing inside it contributes to its width, and the
       * zone-wide row count has to be summed across the four lanes, which no
       * selector can do. The stylesheet turns these two numbers into the row
       * count and each lane's share — see `.zone__rows` there.
       */}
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
            data-arrange-slot={arranging === undefined ? undefined : row}
          >
            <h5 className="zone__row-head">
              {ROW_LABEL[row]} <span className="zone__count">{cardsIn(rows[row])}</span>
            </h5>
            <ul className="zone__cards">
              {rows[row].map((pile, i) => pileItem(pile, row, i))}
            </ul>
          </li>
        ))}
      </ul>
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
 * Item 12: *"opponents hand should show like real card backs."* A back is a
 * CARD, so it is drawn as one — a card's proportion, a card's radius, a bordered
 * field with an inset panel inside it and a mark in the middle of that panel
 * (`card.css`). What it is NOT is Magic's own back: that is WotC art and this
 * repo draws none of it (CLAUDE.md). Ours is a pattern we made, which is the
 * same trade `PlayerFace` makes against an avatar and `CardTile` makes against a
 * card frame.
 *
 * Not always the opponent's (2026-10-12): a watcher holds no hand, so this is
 * drawn on the viewer's side too — face up where its wire names the card,
 * which since 2026-10-28 is every hand card. `ownerSide` is the seat's, like every other zone of it —
 * `[data-owner="them"]` is how the presence layer finds the OTHER seat's hand,
 * and a strip at the bottom claiming to be theirs would be found first — and
 * `zone--backs` is what the stylesheet sizes the strip by on either side
 * (`board.css`), never the side it happens to be on.
 */
function HiddenHand({ player, ownerSide, interaction }: { player: BoardPlayer; ownerSide: ZoneOwner; interaction: BoardInteraction | undefined }) {
  return (
    <section
      className="zone zone--hand zone--backs"
      aria-label={`${player.name} Hand`}
      data-zone="hand"
      data-owner={ownerSide}
      data-count={player.handCount}
    >
      <ul className="card-backs" style={{ '--cols': player.handCount } as CSSProperties}>
        {Array.from({ length: player.handCount }, (_, i) => {
          const shown = player.handShown?.[i] ?? null;
          return shown === null ? (
            <li key={`back-${i}`} className="card-back" data-card-back="" aria-hidden="true" />
          ) : (
            <CardOnBoard key={shown.id} entry={shown} interaction={interaction} />
          );
        })}
      </ul>
    </section>
  );
}

/**
 * A player, as a thing you can point at: our own drawn mark with their life on
 * it. Arena's affordance, none of its art — shapes in an inline `<svg>`, no
 * image, no asset, and no WotC mark anywhere near it.
 *
 * It is a `<button>` exactly when Forge says the player may be selected, the
 * same rule the cards follow, and it carries `data-player-face` so the
 * interaction lane can anchor an arrow on it without reading this file.
 *
 * It sits at the OUTER end of its seat's vertical bar — the top of the board
 * for the opponent, the bottom for the viewer (`board.css`) — because the
 * operator could not tell the two apart when both were in the centre band.
 *
 * The badge on the mark is the seat's one life total: `data-testid="life"` is
 * here and nowhere else, so the number a seat shows is the number the avatar
 * shows. `e2e/play.spec.ts` reads it inside `[data-testid="player"]` and
 * compares it to the view, so its text is the number and nothing else.
 *
 * Poison is drawn beside it, and nowhere else (the operator, 2026-10-15: *"show
 * poison counters next to the life total when they happen … center justified
 * within two split columns … instead of P can we show a skull and bones
 * icon?"*): while the seat has any, `.face__vitals` splits into two equal
 * columns, life then `PoisonMark`, each centred in its own; with none, life is
 * alone and centred under the mark as before.
 *
 * ## The ring: who Forge is waiting on
 *
 * `.seat__ring` is the ring itself — an element that exists on every face,
 * always, drawn over the avatar's own box, lit by `card.css` exactly while
 * its ANCESTOR `<section data-testid="player">` (`PlayerArea`, below) carries
 * `data-priority`: the seat Forge is waiting on to act (the operator,
 * 2026-10-13: *"the circle around the avatar should indicate priority"*).
 * Whose turn it is is the seat's own edge light and the other side's shade
 * (`data-active`, `board.css`), never a ring. Both hooks are the section's, so an e2e spec
 * selects them without reaching into this component's own markup.
 */
function PlayerFace({ player, interaction, poison: drawPoison = true }: { player: BoardPlayer; interaction: BoardInteraction | undefined; poison?: boolean }) {
  const selectable = interaction !== undefined && interaction.selectablePlayers.has(player.id);
  const emblems = player.emblems ?? [];
  /** Poison beside the life; a portrait chip hangs it under the chip with the other marks instead. */
  const poison = drawPoison ? poisonOf(player) : 0;
  const mark = (
    <>
      {/* The watchparty character, or our mark: a seat with no face is worse than a generic face. */}
      <Avatar id={player.avatarId} look={player.look} fallback="mark" className="face__art face__avatar" data-testid="seat-avatar" />
      {/*
       * The ring itself: always in the markup, over the avatar's own box, drawn
       * only while `card.css` sees a `data-priority` ancestor. Decorative —
       * the fact is said in words on the seat's own `aria-label`/section, not
       * here — so it is `aria-hidden` and `pointer-events: none`.
       */}
      <span className="seat__ring" aria-hidden="true" />
      <span className="face__vitals" data-poisoned={poison > 0 || undefined}>
        <span className="face__life" data-testid="life">
          {player.life}
        </span>
        {poison > 0 && <PoisonMark count={poison} />}
      </span>
      {player.clock !== undefined && <MatchClock clock={player.clock} grace={player.clock.grace === true} />}
    </>
  );
  return (
    <div
      className="face"
      data-player-face=""
      data-avatar={player.avatarId === undefined ? undefined : player.avatarId}
      data-player-id={player.id}
      data-viewer={player.isViewer || undefined}
      data-lost={player.hasLost || undefined}
      data-selectable={selectable || undefined}
    >
      {selectable ? (
        <button
          type="button"
          className="face__hit"
          aria-label={`Select ${player.name}`}
          onClick={() => interaction.onSelectPlayer(player.id)}
        >
          {mark}
        </button>
      ) : (
        <div className="face__hit">{mark}</div>
      )}
      {emblems.length === 0 ? null : <SeatEmblems emblems={emblems} />}
      <PlayerName name={player.name} className="face__name" />
    </div>
  );
}

/** The counter Forge names poison (`CounterEnumType.POISON`), the one player counter drawn on the face rather than the counts line. */
const POISON = 'Poison';

/** Forge's `GameRules.poisonCountersToLose` for a two-player game. */
export const POISON_TO_LOSE = 10;

/** How many poison counters the seat has; 0 for none. */
export function poisonOf(player: BoardPlayer): number {
  return player.counters?.find((c) => c.name === POISON)?.count ?? 0;
}

/**
 * A seat's poison, beside its life: a skull and crossbones we draw, as geometry like the hand and
 * library marks, and the count. The words are in the tip and the accessible name.
 */
function PoisonMark({ count }: { count: number }) {
  const said = `${count} poison`;
  return (
    <span className="face__poison" data-testid="poison" data-poison={count} data-tip={said} role="img" aria-label={said}>
      <svg className="face__poison-art" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path
          fillRule="evenodd"
          d="M8 1C5.5 1 3.6 2.8 3.6 5.2c0 1.4.6 2.5 1.6 3.2v1.5h5.6V8.4c1-.7 1.6-1.8 1.6-3.2C12.4 2.8 10.5 1 8 1ZM6.2 4.4a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm3.6 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4ZM8 6.9l.7 1.2H7.3Z"
        />
        <path d="m2.4 10.9.5-1.2 10.7 4.2-.5 1.2Z" />
        <path d="m13.6 10.9-.5-1.2-10.7 4.2.5 1.2Z" />
        <circle cx="2.2" cy="10.4" r="1" />
        <circle cx="13.8" cy="10.4" r="1" />
        <circle cx="2.2" cy="15" r="1" />
        <circle cx="13.8" cy="15" r="1" />
      </svg>
      <span aria-hidden="true">{count}</span>
    </span>
  );
}

/** One medallion: its source's art, or the drawn mark when there is none or it fails to load. */
function EmblemMedallion({ emblem, slot }: { emblem: BoardEmblem; slot: number }) {
  const [broken, setBroken] = useState(false);
  const art = cardImageUrl(emblem.scryfallId);
  return (
    <span className="face__emblem" data-emblem={emblem.id} data-slot={slot}>
      {art === null || broken ? (
        <svg className="face__emblem-mark" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8 6.4 6.4Z" />
        </svg>
      ) : (
        <img className="face__emblem-art" src={art} alt="" aria-hidden="true" onError={() => setBroken(true)} />
      )}
    </span>
  );
}

/** The medallions one avatar has room for around it (`card.css`'s `.face__emblem` slots). */
const EMBLEM_SLOTS = 4;

/** The emblems that get a medallion of their own: all of them while they fit, else all but the slot that counts the rest. */
function medallionsOf(emblems: readonly BoardEmblem[]): readonly BoardEmblem[] {
  return emblems.length > EMBLEM_SLOTS ? emblems.slice(0, EMBLEM_SLOTS - 1) : emblems;
}

/**
 * A player's emblems, as medallions around their avatar — the operator, 2026-10-14: *"i need a
 * visual for emblems. let's make it so they go around the player's avatar and hovering the players
 * avatar shows all their emblems."* One medallion per emblem in fixed slots outside the priority
 * ring (`card.css`), so an emblem arriving moves nothing; past the slots, the last one counts the
 * rest. A medallion shows its source's art cropped to the illustration, else a drawn emblem mark.
 *
 * Hovering the avatar (a medallion is part of it) enlarges every emblem as its trigger's own chip
 * (`AbilityChip`) — the operator, 2026-10-21: *"we already have the emblem card chip for the
 * trigger, we can just use that. and when hovering over the player, then we display the card
 * chips."* The chips are drawn here, hidden, for the inspector to enlarge (`inspect/`'s
 * `EMBLEM_CHIPS`): the one expanded view, as a stack item's chip is.
 */
function SeatEmblems({ emblems }: { emblems: readonly BoardEmblem[] }) {
  const shown = medallionsOf(emblems);
  const rest = emblems.length - shown.length;
  return (
    <>
      <span className="face__emblems" data-emblems={emblems.length} role="img" aria-label={emblems.map((e) => `${e.card.name}: ${e.text}`).join('\n')}>
        {shown.map((e, slot) => (
          <EmblemMedallion key={e.id} emblem={e} slot={slot} />
        ))}
        {rest === 0 ? null : (
          <span className="face__emblem face__emblem--more" data-emblem-more="" data-slot={EMBLEM_SLOTS - 1}>
            +{rest}
          </span>
        )}
      </span>
      <div hidden data-emblem-chips="">
        {emblems.map((e) => (
          <AbilityChip key={e.id} source={e.card} name={e.card.name} text={e.text} />
        ))}
      </div>
    </>
  );
}

/**
 * The seat's STATUS zone, between its name and its library mark — the operator, 2026-10-19: *"when a
 * player has extra turns, this kind of thing should be visible somewhere around their portrait.
 * let's make a special zone between their name and the deck symbol for this type of information. by
 * default that zone is empty, but when things like storm counters are being tracked or extra turns,
 * then it'd be good to show it there."* What the game is tracking about this player right now, one
 * chip each: a drawn mark and a number, the words in the tip and the accessible name.
 *
 * It takes no room while it is empty (the operator, 2026-10-22: "reclaim the other space if its not
 * used"), so the deck mark sits under the name; a chip arriving moves the counts and the graveyard's
 * top down a line, never a face (`board.css`'s `.seat__who`). The tracks it holds:
 *
 *   - the storm count (`BoardPlayer.storm`): your own seat only, only while your hand holds a Storm
 *     card, printed or given (the operator, 2026-10-14; Ral, Crackling Wit's emblem, 2026-11-28) — it was the last medallion round the avatar until this zone;
 *   - the extra turns to come (`extraTurns`), on any seat: a Time Walk resolving is public;
 *   - the mark that this turn IS an extra one (`extraTurn`), on the seat whose turn it is.
 */
function SeatStatus({ player }: { player: BoardPlayer }) {
  const { storm, extraTurns, extraTurn } = player;
  const turns = (n: number): string => `${n} extra ${n === 1 ? 'turn' : 'turns'}`;
  const items = [storm !== undefined, extraTurn === true, extraTurns !== undefined].filter(Boolean).length;
  return (
    <div className="seat__status" data-seat-status="" data-items={items}>
      {extraTurn === true && (
        <span className="seat__chip seat__chip--now" data-testid="extra-turn-now" data-tip="Extra turn" role="img" aria-label="Extra turn">
          <ExtraTurnArt />
        </span>
      )}
      {extraTurns !== undefined && (
        <span className="seat__chip" data-testid="extra-turns" data-extra-turns={extraTurns} data-tip={turns(extraTurns)} role="img" aria-label={turns(extraTurns)}>
          <ExtraTurnArt />
          <span aria-hidden="true">{extraTurns}</span>
        </span>
      )}
      {storm !== undefined && (
        <span className="seat__chip" data-testid="storm-count" data-storm={storm} data-tip={`Storm ${storm}`} role="img" aria-label={`Storm ${storm}`}>
          <StormArt className="seat__chip-art" />
          <span aria-hidden="true">{storm}</span>
        </span>
      )}
    </div>
  );
}

/** An extra turn, drawn: a turn arrow come round on itself. Ours, as geometry like the library mark. */
function ExtraTurnArt() {
  return (
    <svg className="seat__chip-art" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 2a6 6 0 1 0 5.7 7.9l-1.9-.6A4 4 0 1 1 8 4c1 0 1.9.4 2.6 1L9 6.5h5V1.5l-1.9 1.9A6 6 0 0 0 8 2Z" />
    </svg>
  );
}

/**
 * A seat's FLOATING MANA, beside its own portrait — wave 26 §A.6.
 *
 * Nothing in this UI drew the pool at all before this wave, and that was the
 * actual defect behind the operator's report: *"if i tap the lands first then add
 * mana to my pool, that should also work to pay for the spell"*. It does work —
 * Forge owns the pool and applies it before asking for the rest — so what was
 * broken was that a player could not SEE what they were holding.
 *
 * It is read off `PlayerView.Mana` by `adapter.ts` (which owns the byte→colour
 * mapping and the reason it is not the obvious one) and drawn for EVERY seat,
 * because a mana pool is public information in Magic — unlike a hand, there is
 * nothing to hide here.
 *
 * Each entry is the Mana font's symbol and a count, on a chip that carries no
 * colour of its own (`board.css`). Colour is never the only signal: `data-mana`
 * carries the letter, the symbol is the colour's own glyph, and the whole pool
 * is in the list's accessible name in words.
 *
 * Its track is a FIXED one (`--mana-h`, `board.css`), so mana arriving mid-turn
 * cannot move the portrait above it — the same rule every other track here
 * obeys. An empty pool draws an empty list in that same box.
 */
const MANA_WORD: Readonly<Record<PoolColor, string>> = { ...COLOR_NAMES, C: 'colourless' };

function ManaPool({ player, interaction }: { player: BoardPlayer; interaction?: BoardInteraction }) {
  const pool = player.manaPool ?? [];
  const total = pool.reduce((n, m) => n + m.count, 0);
  const said = pool.map((m) => `${m.count} ${MANA_WORD[m.color]}`).join(', ');
  // Mana that pays the open payment is the player's to press (operator, 2026-10-22); when the pool
  // pays it more than one way the pool wears the can-act outline too (operator, 2026-10-21).
  const pays = player.isViewer ? (interaction?.poolPays ?? []) : [];
  const choice = player.isViewer && interaction?.poolChoice === true;
  return (
    <ul
      className="seat__mana"
      data-mana-pool=""
      data-mana-total={total}
      data-pool-pays={choice ? '' : undefined}
      aria-label={total === 0 ? `${player.name} mana pool` : `${player.name} mana pool: ${said}`}
    >
      {pool.map((m) => {
        const pressable = pays.includes(m.color);
        return (
          <li
            key={m.color}
            className="seat__mana-pip"
            data-mana={m.color}
            data-mana-count={m.count}
            data-pool-pay={pressable ? '' : undefined}
            role={pressable ? 'button' : undefined}
            tabIndex={pressable ? 0 : undefined}
            aria-label={pressable ? `Pay with ${MANA_WORD[m.color]}` : undefined}
            onClick={pressable ? () => interaction?.onPayFromPool?.(m.color) : undefined}
          >
            {/* The Mana font's own symbol (D20), never the letter (operator,
                2026-10-06: "instead of showing 'U1' can we show the actual mana
                symbol"). The list's own label already says it in words. */}
            <span className="seat__mana-symbol" aria-hidden="true">
              <ManaPip token={m.color} />
            </span>
            <span aria-hidden="true">
              {m.count}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The known player-counter names abbreviate to a short, DISTINCT glyph — never
 * the same first letter twice — so a seat shows them on the one line
 * `--counts-h` has room for without widening the track (wave 34 §B, below).
 * "XP" for experience is the common-usage shorthand. Poison is not here: it is
 * drawn beside the life total (`PoisonMark`).
 */
const PLAYER_COUNTER_ABBREV: Readonly<Record<string, string>> = {
  Energy: 'E',
  Experience: 'XP',
};

/** Any OTHER name Forge ever puts on a player falls back to its own initial, capitalised. */
function playerCounterAbbrev(name: string): string {
  return PLAYER_COUNTER_ABBREV[name] ?? name.slice(0, 1).toUpperCase();
}

/**
 * Player-level counters — energy, experience, and anything else Forge tracks on
 * the PLAYER rather than a card (wave 33 item 4) — except poison, which is
 * drawn beside the life total (`PoisonMark`).
 *
 * Read off `BoardPlayer.counters`, which `adapter.ts` fills from the SAME wire
 * property a card's own counters use (`GameEntityView.Counters`, shared by
 * `PlayerView` and `CardView`). Drawn beside the seat's hand/library counts —
 * the same track, the same size — and only when non-zero: a seat with none of
 * these shows nothing here, the same contract every other optional mark on
 * this board keeps.
 *
 * Wave 34 §B: the glyph is a short abbreviation (`E7`, `XP2`), not the
 * word (`7 energy`). `e2e/table-fit.spec.ts`'s Q9/Q2 column check measures
 * the gap between the HAND/LIBRARY marks' own rendered box and the graveyard
 * — so a longer word, taking a line of its own, moved the graveyard
 * (measured: 46.3px of "nothing but a pile's own margin", GAP_MAX 32). The
 * word, in full, is still here: in `data-tip` for a pointer and `aria-label` for
 * everything else — nothing about the counter's MEANING is abbreviated, only
 * its glyph.
 */
function PlayerCounters({ player }: { player: BoardPlayer }) {
  const counters = (player.counters ?? []).filter((c) => c.count !== 0 && c.name !== POISON);
  if (counters.length === 0) return null;
  return (
    <>
      {counters.map((c) => (
        <span
          key={c.name}
          className="seat__counter"
          data-counter={c.name.toLowerCase()}
          data-tip={`${c.count} ${c.name.toLowerCase()}`}
          aria-label={`${c.count} ${c.name.toLowerCase()}`}
        >
          {playerCounterAbbrev(c.name)}
          {c.count}
        </span>
      ))}
    </>
  );
}

function PlayerArea({
  player,
  interaction,
  arranging,
  arranged,
  layout,
  leaving,
  foreign = NOTHING_FOREIGN,
  held,
  onOpenPile,
  onOpenDeck,
  portrait = false,
}: {
  player: BoardPlayer;
  interaction: BoardInteraction | undefined;
  arranging: Arranging | undefined;
  arranged: Arrangement;
  layout: BoardLayout;
  leaving: readonly Departure[];
  /** Every OTHER player's battlefield, threaded to `Battlefield` (item 6: an attachment follows its host). */
  foreign?: readonly BoardCard[];
  /** Cards still on their way to a pile (`Board`'s `held`): left out of the graveyard and exile until they arrive. */
  held: ReadonlySet<number>;
  onOpenPile: (zone: PileZone) => void;
  onOpenDeck?: (from: Element) => void;
  /**
   * Portrait (Settled 2, 3): the seat's own furniture — avatar, life, counts,
   * piles — moves into `Board`'s `PortraitHud`, which renders the SAME
   * `PlayerFace` for this player instead, so `.seat__side` is left out of the
   * tree entirely rather than drawn twice (Settled 9: never a second
   * component rendering a seat).
   */
  portrait?: boolean;
}) {
  const selectable = interaction !== undefined && interaction.selectablePlayers.has(player.id);
  const libraryMark = (
    <>
      <LibraryArt className="seat__count-art" />
      <span aria-hidden="true">{player.libraryCount}</span>
    </>
  );
  const side: ZoneOwner = player.isViewer ? 'you' : 'them';
  /*
   * No visible `(you)` (wave 31 §A.1, the operator's P3): the seat's own name is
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
      // The active side's edge light and the other's shade (`board.css`'s `.seat[data-active]`),
      // and the ring of the seat Forge is waiting on (`card.css`'s `.seat[data-priority]`).
      data-active={player.isActive || undefined}
      data-priority={player.hasPriority || undefined}
      aria-label={player.isViewer ? `${player.name} (you)` : player.name}
    >
      {/*
       * The seat's furniture, in the upper cell of its narrow left column: the
       * avatar with its life, the name, its status, the counts, then the mana pool — and,
       * on the viewer's side, the one control on this board that is ours.
       *
       * A column in this order (`board.css`'s `.seat__who`), with the avatar block at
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
              <PlayerFace player={player} interaction={interaction} />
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
             * The library's count, as a MARK rather than a word (item 10: *"can we get
             * symbols to display hand/deck size instead of words?"*). The hand's count is
             * gone (the operator, 2026-10-17: *"Hand count should be gone, instead let's
             * allow the deck count number to be slightly bigger and the deck icon to be
             * three stacked trapazoids"*) — a hand is drawn card by card, backs included,
             * so it counts itself. Ours, drawn here as geometry like the player mark: no
             * font to miss the glyph, no WotC symbol anywhere near it.
             *
             * `library-count` is the one handle anything has on the number, and it carries
             * the word in its accessible name: the mark is for the eye, the label for
             * everything else.
             */}
            <div className="seat__counts">
              {player.isViewer && onOpenDeck !== undefined ? (
                /* Your own opens your deck list (the operator, 2026-10-17: "Clicking on deck icon should let you open your deck list"). */
                <button
                  type="button"
                  className="seat__count seat__count--open"
                  data-testid="library-count"
                  aria-label={`library ${player.libraryCount}`}
                  aria-haspopup="dialog"
                  onClick={(event) => onOpenDeck(event.currentTarget)}
                >
                  {libraryMark}
                </button>
              ) : (
                <span className="seat__count" data-testid="library-count" aria-label={`library ${player.libraryCount}`}>
                  {libraryMark}
                </span>
              )}
              <PlayerCounters player={player} />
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
           * the counts, with everything they leave (wave 32 Q9). The opponent's column
           * is the vertical mirror (`board.css`, `column-reverse`): exile strip,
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
       * Drawn only while it holds a card, and the hand alone gives it room (`board.css`). Its cards
       * overlap past two cards' width, and a click opens them all as a pile, as a graveyard does (the
       * operator, 2026-10-22: "ideally it is expandable just liky gy/exile").
       *
       * Out of this wave's scope in portrait (closing note): no lane has room for it, and the
       * Settled list names none. Left out of the render entirely, same reasoning as the hand above.
       */}
      {!portrait && player.command !== undefined && player.command.length > 0 && (
        <Zone owner={player.name} ownerSide={side} zone="command" label={PILE_LABEL.command} cards={player.command} interaction={interaction} onOpen={() => onOpenPile('command')} />
      )}
    </section>
  );
}

/**
 * The drag that is ours (wave 32 Q4b). The operator: *"it still has the basic
 * 'html picture drag' ghost. we should have our own proper ghost and target
 * indicator when something wants to snap to a nearby card slot,"* and *"i should
 * have complete freedom about what card slot i can drag cards to."*
 *
 * Pointer events on `window`, no HTML5 drag: so there is no browser ghost to
 * suppress, and touch works because a finger is a pointer. The sequence:
 *
 *   1. `pointerdown` on a card carrying `data-arrange-card`, **after** the gestures
 *      layer has had it. That layer claims a press by cancelling it
 *      (`install.ts: claim`) — in combat declaration and a mana payment, where a
 *      permanent's press is Forge's answer — and a press already claimed is not
 *      ours. Otherwise we cancel it ourselves, so the press selects no text. A
 *      press that never moves stays a plain click.
 *   2. `pointermove` past `DRAG_SLOP_PX`: the drag begins. The card's `<li>` is
 *      dimmed in place (`data-arrange-dragging`), a clone of it — the GHOST,
 *      `data-arrange-ghost`, stripped of every id so card ids stay unique — is
 *      drawn lifted under the pointer, and from then on every move re-snaps.
 *   3. Each move finds the nearest slot of the card's own zone and the nearest
 *      place in it (`snapTo`, which counts empty slots), and draws the INDICATOR
 *      bar there (`data-arrange-indicator`, `data-arrange-kind`) and lights the
 *      slot and card it is on (`data-arrange-target`).
 *   4. `pointerup` commits to the snap; `pointercancel` and Escape do not. The
 *      `click` that follows a real drag is swallowed once (`clickLatch`).
 *
 * A press held still for `LONG_PRESS_MS` on a card of a pile picks up the WHOLE pile (the operator,
 * 2026-10-21: *"when i have cards stacked, allow me to 'long press' to pick up the whole stack and
 * move it"*): the drag begins right there, its ghost is the pile as drawn, and the release puts every
 * card of it down together, in its order (`withMove` takes the pile's ids). A press that moves before
 * then is the one card under it, as before. Not on touch: there a long press is the inspector's and
 * the card menu's (`inspect/index.ts`'s `CARD_LONG_PRESS`).
 *
 * Nothing is sent to Forge. Everything it draws is removed again on every exit.
 */

/**
 * Portrait's lanes (Settled 3): a sliver of the next card and an edge cue show there is more. The
 * cue is the edge fade with a chevron in it, `‹` or `›`, pointing the way the lane scrolls (the
 * operator, 2026-11-02: "i would prefer if there was a '>' or '<' for which direction the extra cards
 * are so i know what direction to scroll in"). It is the platform's edge cue (`edgeCue.ts`, which the
 * pod's seats and bracket draw too): a lane has the class `edge-cue` in portrait only, and
 * `measureEdgeCue` toggles its two edges; `portrait.css` gives it the lane's padding and gap.
 */
/** `portrait.css`'s `--portrait-peek`, and the rise a permanents lane reserves (`--portrait-rise`: 6% of the card's height plus 10px). */
const PORTRAIT_PEEK_PX = 22;
const PORTRAIT_RISE = 0.06;
const PORTRAIT_RISE_PX = 10;
/** A raised hand's padding above and below its cards (`portrait.css`'s raised `padding-top` and its foot). */
const PORTRAIT_HAND_UP_PAD_PX = 20;

function measurePortraitLane(lane: HTMLUListElement): void {
  // `portrait.css`'s own `--card-w` reads this directly: the lane's own visible content width,
  // measured here rather than through a CSS size container (see that file's doc for the two
  // container-query attempts this replaced, and why both resolved to the wrong number).
  const laneW = `${lane.clientWidth}px`;
  if (lane.style.getPropertyValue('--portrait-lane-w') !== laneW) lane.style.setProperty('--portrait-lane-w', laneW);
  const piles = lane.querySelectorAll(':scope > li.board-card').length;
  /*
   * A permanents lane scales that card by `--portrait-lane-k` and wraps by `data-rows`
   * (`portraitLaneFit`): bigger while it holds three piles or fewer, two rows from five. The fit reads
   * the lane's own box, which never depends on the scale (`portrait.css` sizes the lane by the
   * unscaled card), so writing it cannot move what it measured. The hand never wraps: it is one row
   * that scrolls (the operator, 2026-11-06, of a hand drawn in two rows: "it seems like it wants to
   * allow scrolling left/right but the hand is being displayed in two rows which is unexpected").
   */
  const style = getComputedStyle(lane);
  const zoom = Number.parseFloat(style.getPropertyValue('--portrait-zoom')) || 1;
  const pad = Number.parseFloat(style.paddingLeft) || 0;
  const gap = Number.parseFloat(style.columnGap) || 0;
  const peek = uiPx(PORTRAIT_PEEK_PX, lane);
  const cw0 = ((lane.clientWidth - 2 * pad - 2 * gap - peek) / 3) * zoom;
  if (lane.dataset.testid?.endsWith('-permanents') === true) {
    const rise = (cw0 * 88 * PORTRAIT_RISE) / 63 + uiPx(PORTRAIT_RISE_PX, lane);
    const fit = portraitLaneFit({ width: lane.clientWidth, height: lane.clientHeight, pad, gap, peek, rise, zoom, count: piles });
    const k = fit.k.toFixed(3);
    if (lane.style.getPropertyValue('--portrait-lane-k') !== k) lane.style.setProperty('--portrait-lane-k', k);
    if (lane.dataset.rows !== String(fit.rows)) lane.dataset.rows = String(fit.rows);
  } else if (lane.dataset.testid === 'lane-my-hand') {
    /*
     * The raised hand's height, `portrait.css`'s and the dock's (a question about the hand stands on it):
     * one card's height and its padding. Measured off the lane, not read back from a CSS length (the UI
     * scale's `calc(…)` parses to NaN).
     */
    const upH = `${Math.round((cw0 * 88) / 63 + uiPx(PORTRAIT_HAND_UP_PAD_PX, lane))}px`;
    if (document.documentElement.style.getPropertyValue('--portrait-hand-up-h') !== upH) document.documentElement.style.setProperty('--portrait-hand-up-h', upH);
  }
  measureEdgeCue(lane);
}

/**
 * Every lane scroller under `root` — the four board lanes AND the hand (the operator: "use a
 * similar scrolling carousel" for the hand too) — found by the SAME `data-testid` the contract
 * table already names, so adding the hand here needed no second query and no second installer.
 */
function portraitLanesIn(root: HTMLElement): HTMLUListElement[] {
  return [...root.querySelectorAll<HTMLUListElement>('[data-testid^="lane-"]')];
}

/** Removes the scroll listener of every lane in `listened` that is not one of `kept`. */
function letGoOfLanes(listened: Map<HTMLUListElement, () => void>, kept: ReadonlySet<HTMLUListElement>): void {
  for (const [lane, onScroll] of listened) {
    if (kept.has(lane)) continue;
    lane.removeEventListener('scroll', onScroll);
    listened.delete(lane);
  }
}

function usePortraitLanes(root: { readonly current: HTMLElement | null }, enabled: boolean): void {
  /** Each lane listened to, with its scroll listener: a lane that left the board, or every lane once portrait is off, is let go. */
  const attached = useRef(new Map<HTMLUListElement, () => void>());
  // Re-measured after every commit the board makes while portrait is on — a card arriving or
  // leaving changes a lane's own scrollWidth without resizing the lane's own box, so nothing a
  // ResizeObserver watches fires for it on its own.
  useLayoutEffect(() => {
    const el = root.current;
    const lanes = el === null || !enabled ? [] : portraitLanesIn(el);
    letGoOfLanes(attached.current, new Set(lanes));
    for (const lane of lanes) {
      if (!attached.current.has(lane)) {
        const onScroll = (): void => measurePortraitLane(lane);
        attached.current.set(lane, onScroll);
        lane.addEventListener('scroll', onScroll, { passive: true });
      }
      measurePortraitLane(lane);
    }
  });
  useLayoutEffect(() => {
    const listened = attached.current;
    return () => letGoOfLanes(listened, new Set());
  }, []);
  useEffect(() => {
    if (!enabled) return undefined;
    const onResize = (): void => {
      const el = root.current;
      if (el === null) return;
      for (const lane of portraitLanesIn(el)) measurePortraitLane(lane);
    };
    window.addEventListener('resize', onResize);
    // A card width that moved without a commit or a window resize (a zoom, the UI scale).
    const unsubscribe = onCardWidthsChanged(onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      unsubscribe();
    };
  }, [root, enabled]);
}

/**
 * Portrait's hand: a 46px peek of its cards' tops that rises over the board's lower lanes on a touch
 * (the operator, 2026-11-05, Mockup 2). The touch that raises it is the hand's alone — no card reads,
 * plays or lifts from it — so a tap on the peek raises the hand and nothing else; the cards answer
 * the touches after it. A press anywhere else on the board lowers it again and does whatever it does
 * there. A question about the hand (`asked`: the opening Keep/Mulligan, a card in hand to pick) raises
 * it as it opens. Returns whether it is raised; `Board` writes that as `data-hand-raised`.
 */
function usePortraitHandPeek(root: { readonly current: HTMLElement | null }, enabled: boolean, asked: boolean): boolean {
  const [raised, setRaised] = useState(false);
  const raisedNow = useRef(raised);
  raisedNow.current = raised;
  useEffect(() => {
    if (enabled && asked) setRaised(true);
  }, [enabled, asked]);
  useEffect(() => {
    const board = root.current;
    if (board === null || !enabled) return undefined;
    let swallowClick = false;
    const inHand = (target: EventTarget | null): boolean => target instanceof Element && target.closest('[data-testid="lane-my-hand"]') !== null;
    const onDown = (event: PointerEvent): void => {
      swallowClick = false;
      if (inHand(event.target)) {
        if (raisedNow.current) return;
        event.stopPropagation();
        swallowClick = true;
        setRaised(true);
        return;
      }
      if (raisedNow.current) setRaised(false);
    };
    const onClick = (event: Event): void => {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopPropagation();
      event.preventDefault();
    };
    board.addEventListener('pointerdown', onDown, true);
    board.addEventListener('click', onClick, true);
    return () => {
      board.removeEventListener('pointerdown', onDown, true);
      board.removeEventListener('click', onClick, true);
    };
  }, [root, enabled]);
  return enabled && raised;
}

/**
 * Portrait's zoom (Settled 4, §A.5): pinch and double-tap-on-empty-table, both through the prototype's
 * own `zoomTo` — the pointer's (or the two fingers' midpoint's) fraction along the board's own scroll
 * and each lane's own scroll is held fixed across the zoom, so the card under the gesture stays under
 * it. `--portrait-zoom` lives on the board element itself (an inline style beats the root token for
 * everything under it), and every change is told to `window` via `dispatchZoomEvent` — B's `zoom-pill`
 * listens for `cardtable:zoom` rather than reading the CSS variable, which script cannot observe.
 */
function currentPortraitZoom(board: HTMLElement): number {
  const read = Number.parseFloat(getComputedStyle(board).getPropertyValue('--portrait-zoom'));
  return Number.isFinite(read) && read > 0 ? read : 1;
}

function zoomPortraitTo(board: HTMLElement, lanes: readonly HTMLUListElement[], zoom: number, cx: number, cy: number): void {
  const z = clampZoom(zoom);
  const boardScrollHeight = board.scrollHeight || 1;
  const fy = (board.scrollTop + cy) / boardScrollHeight;
  const laneFx = lanes.map((lane) => ({ lane, fx: (lane.scrollLeft + cx) / (lane.scrollWidth || 1) }));
  board.style.setProperty('--portrait-zoom', z.toFixed(3));
  // Zoomed in, the board is taller than the screen and scrolls up and down (`portrait.css`).
  board.toggleAttribute('data-zoomed', z > 1.001);
  board.scrollTop = fy * board.scrollHeight - cy;
  for (const { lane, fx } of laneFx) lane.scrollLeft = fx * lane.scrollWidth - cx;
  for (const lane of lanes) measurePortraitLane(lane);
  dispatchZoomEvent(z);
}

function usePortraitZoom(root: { readonly current: HTMLElement | null }, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const board = root.current;
    if (board === null) return undefined;
    let pinch: { d: number; z: number; cx: number; cy: number } | null = null;
    const onTouchStart = (event: TouchEvent): void => {
      if (event.touches.length !== 2) return;
      const [a, b] = event.touches;
      if (a === undefined || b === undefined) return;
      const rect = board.getBoundingClientRect();
      pinch = {
        d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        z: currentPortraitZoom(board),
        cx: (a.clientX + b.clientX) / 2 - rect.left,
        cy: (a.clientY + b.clientY) / 2 - rect.top,
      };
    };
    const onTouchMove = (event: TouchEvent): void => {
      if (pinch === null || event.touches.length !== 2) return;
      const [a, b] = event.touches;
      if (a === undefined || b === undefined) return;
      event.preventDefault();
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      zoomPortraitTo(board, portraitLanesIn(board), (pinch.z * d) / pinch.d, pinch.cx, pinch.cy);
    };
    const onTouchEnd = (event: TouchEvent): void => {
      if (event.touches.length < 2) pinch = null;
    };
    let lastTap = 0;
    const onClick = (event: globalThis.MouseEvent): void => {
      const target = eventTarget(event);
      if (target instanceof Element && target.closest('.board-card, button, .seat-chip, [data-player-face]') !== null) return;
      const now = Date.now();
      if (now - lastTap < 320) {
        const rect = board.getBoundingClientRect();
        const z = currentPortraitZoom(board);
        zoomPortraitTo(board, portraitLanesIn(board), z > 1.2 ? 1 : 1.7, event.clientX - rect.left, event.clientY - rect.top);
        lastTap = 0;
      } else {
        lastTap = now;
      }
    };
    /*
     * B's `zoom-pill` asks for 1× by dispatching `ZOOM_RESET_EVENT` on `window` (`portrait.ts`'s
     * doc) rather than writing the board's zoom itself — answered the same way the pinch/double-tap
     * gestures above are, anchored on the board's own centre so nothing jumps.
     */
    const onZoomReset = (): void => {
      const rect = board.getBoundingClientRect();
      zoomPortraitTo(board, portraitLanesIn(board), 1, rect.width / 2, rect.height / 2);
    };
    // The ⋯ sheet's − and +: the same centre-anchored zoom, by a step.
    const onZoomStep = (event: Event): void => {
      const by = (event as CustomEvent<ZoomStepDetail>).detail?.by;
      if (typeof by !== 'number' || !Number.isFinite(by)) return;
      const rect = board.getBoundingClientRect();
      zoomPortraitTo(board, portraitLanesIn(board), currentPortraitZoom(board) + by, rect.width / 2, rect.height / 2);
    };
    board.addEventListener('touchstart', onTouchStart, { passive: true });
    board.addEventListener('touchmove', onTouchMove, { passive: false });
    board.addEventListener('touchend', onTouchEnd);
    board.addEventListener('click', onClick);
    window.addEventListener(ZOOM_RESET_EVENT, onZoomReset);
    window.addEventListener(ZOOM_STEP_EVENT, onZoomStep);
    return () => {
      board.removeEventListener('touchstart', onTouchStart);
      board.removeEventListener('touchmove', onTouchMove);
      board.removeEventListener('touchend', onTouchEnd);
      board.removeEventListener('click', onClick);
      window.removeEventListener(ZOOM_RESET_EVENT, onZoomReset);
      window.removeEventListener(ZOOM_STEP_EVENT, onZoomStep);
    };
  }, [root, enabled]);
}

/** Every box `board.css` sizes cards from, measured (`zone-box.ts`) — the boxes a render added, from that render's own commit. */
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

function useArrangeDrag(
  root: { readonly current: HTMLElement | null },
  enabled: boolean,
  commit: (cardIds: readonly number[], slot: ArrangeSlot, target: DropTarget) => void,
): void {
  /** Always the latest `commit`: the listeners are installed once and must not go stale. */
  const latest = useRef(commit);
  latest.current = commit;
  /** Counts the board's commits: a drag's slots, measured once, are measured again after the board draws anything new. */
  const drawn = useRef(0);
  useLayoutEffect(() => void (drawn.current += 1));

  useEffect(() => {
    const board = root.current;
    if (board === null || !enabled) return undefined;

    interface Press {
      readonly pointerId: number;
      /** The card pressed; once a long press has taken its pile, the pile's bottom card. */
      li: HTMLElement;
      cardId: number;
      /** Every card of the pile a long press picked up, bottom first; null for one card. */
      pile: readonly number[] | null;
      /** The long press's timer, while it may still fire. */
      hold: ReturnType<typeof setTimeout> | null;
      readonly slot: ArrangeSlot;
      readonly x: number;
      readonly y: number;
      ghost: Ghost | null;
      indicator: HTMLElement | null;
      snap: Snap | null;
      marked: Element[];
      /** The viewer's slots as measured for this drag, at commit `at` (`drawn`): a move reads boxes only when the board has moved. */
      slots: { readonly at: number; readonly all: SlotGeometry[] } | null;
    }
    let press: Press | null = null;
    /** A scroll or a resize under a drag moves every box it measured. */
    const remeasure = (): void => {
      if (press !== null) press.slots = null;
    };
    const clicks = clickLatch();


    const draw = (p: Press, x: number, y: number): void => {
      p.ghost?.move({ x, y });
      if (p.slots?.at !== drawn.current) p.slots = { at: drawn.current, all: viewerGeometry(board) };
      const found = snapTo(p.slots.all, x, y, p.cardId, p.pile !== null);
      /*
       * `p.slot` is never `'hand'` (no hand card is ever arrangeable, so this
       * drag never starts from one) — a permanent dropped over the hand is
       * nowhere, same as it always was: playing a card out of a hand is
       * Forge's, never ours.
       */
      const snap = found !== null && found.slot !== 'hand' ? found : null;
      p.snap = snap;
      if (p.indicator !== null) p.marked = drawSnap(board, p.indicator, snap, p.marked);
    };

    /** The press has moved far enough to be a drag: draw the ghost and the indicator. */
    const begin = (p: Press, x: number, y: number): void => {
      const ghost = liftGhost(p.li, board, { x: p.x, y: p.y }, String(p.cardId));
      if (p.pile === null) {
        // A card lifted out of a pile is one card: neither the pile nor its count travels with it.
        for (const el of ghost.el.querySelectorAll(':scope > .board-card__pile, :scope > .board-card__copies')) el.remove();
      } else {
        // The whole pile travels, drawn as it was: the copy gets back the pile marks `liftGhost` strips.
        ghost.el.setAttribute('data-pile-size', p.li.dataset.pileSize ?? String(p.pile.length));
        const above = (el: Element) => [...el.querySelectorAll<HTMLElement>(':scope > .board-card__pile > li.board-card')];
        const depths = above(p.li).map((li) => li.dataset.pileDepth ?? '');
        above(ghost.el).forEach((li, i) => li.setAttribute('data-pile-depth', depths[i] ?? ''));
      }
      const indicator = document.createElement('div');
      indicator.setAttribute('data-arrange-indicator', '');
      indicator.setAttribute('aria-hidden', 'true');
      indicator.setAttribute('hidden', '');
      board.append(indicator);
      p.ghost = ghost;
      p.indicator = indicator;
      p.li.setAttribute('data-arrange-dragging', '');
      board.setAttribute('data-arrange-active', '');
      showPlacementColumns(board);
      draw(p, x, y);
    };

    const end = (): void => {
      const p = press;
      press = null;
      window.removeEventListener('keydown', onKey, true);
      if (p === null) return;
      if (p.hold !== null) clearTimeout(p.hold);
      for (const el of p.marked) el.removeAttribute('data-arrange-target');
      p.ghost?.remove();
      p.indicator?.remove();
      p.li.removeAttribute('data-arrange-dragging');
      board.removeAttribute('data-arrange-active');
      clearPlacementColumns(board);
    };

    const onDown = (event: PointerEvent): void => {
      clicks.reset();
      if (press !== null || event.button !== 0 || !event.isPrimary) return;
      // Claimed by the gestures layer: combat declaration, a payment. Not ours.
      if (event.defaultPrevented) return;
      const target = eventTarget(event);
      if (!(target instanceof Element) || !board.contains(target)) return;
      const li = target.closest<HTMLElement>('li.board-card');
      const slot = li?.getAttribute('data-arrange-card');
      if (li === null || li === undefined || slot === null || slot === undefined) return;
      /*
       * Mouse: claimed here, the instant the press lands — unchanged (Settled 5: "a mouse keeps
       * today's behaviour exactly"), so a real browser never starts a text selection under a drag
       * that is about to begin.
       *
       * Touch: NOT claimed here. A touch press on a permanent is a tap (the card's own click, as a
       * mouse's is) or a long press (the inspector's read, `inspect/index.ts`) until it moves, and
       * neither is this gesture's. The claim moves to `onMove`, below, once a touch press has
       * actually moved past the drag slop — at that point it is not a tap by definition, and this is
       * the only code that rearranges a battlefield permanent by a drag, touch included.
       */
      if (event.pointerType !== 'touch' && event.cancelable) event.preventDefault();
      const p: Press = {
        pointerId: event.pointerId,
        li,
        cardId: Number(li.dataset.cardId),
        pile: null,
        hold: null,
        slot: slot as ArrangeSlot,
        x: event.clientX,
        y: event.clientY,
        ghost: null,
        indicator: null,
        snap: null,
        marked: [],
        slots: null,
      };
      press = p;
      // The pile this card is in: its bottom card is the row's own `<li>`, the rest are in that card's `.board-card__pile`.
      const base = li.parentElement?.classList.contains('board-card__pile') === true ? li.parentElement.closest<HTMLElement>('li.board-card') : li;
      if (event.pointerType !== 'touch' && base?.dataset.pileSize !== undefined) {
        p.hold = setTimeout(() => {
          p.hold = null;
          if (press !== p || p.ghost !== null) return;
          p.li = base;
          p.cardId = Number(base.dataset.cardId);
          p.pile = [base, ...base.querySelectorAll<HTMLElement>(':scope > .board-card__pile > li.board-card')].map((el) => Number(el.dataset.cardId));
          begin(p, p.x, p.y);
        }, LONG_PRESS_MS);
      }
      window.addEventListener('keydown', onKey, true);
    };

    const onMove = (event: PointerEvent): void => {
      const p = press;
      if (p === null || event.pointerId !== p.pointerId) return;
      if (p.ghost === null) {
        if (!pastSlop(p, { x: event.clientX, y: event.clientY })) return;
        if (p.hold !== null) clearTimeout(p.hold);
        p.hold = null;
        // Touch's own claim (`onDown`'s doc): past the slop is the moment a touch press stops being
        // a tap or a long press, so this is where it is claimed.
        if (event.pointerType === 'touch' && event.cancelable) event.preventDefault();
        begin(p, event.clientX, event.clientY);
        return;
      }
      draw(p, event.clientX, event.clientY);
    };

    const onUp = (event: PointerEvent): void => {
      const p = press;
      if (p === null || event.pointerId !== p.pointerId) return;
      const dragged = p.ghost !== null;
      if (dragged) draw(p, event.clientX, event.clientY);
      const snap = p.snap;
      end();
      if (!dragged) return;
      // The release of a real drag is not a click on what it ended over.
      clicks.arm('arrange-drag');
      if (snap !== null) latest.current(p.pile ?? [p.cardId], snap.slot, snap.target);
    };

    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') end();
    }

    const onCancel = (event: PointerEvent): void => {
      if (press !== null && event.pointerId === press.pointerId) end();
    };

    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('click', clicks.swallow, true);
    window.addEventListener('scroll', remeasure, true);
    window.addEventListener('resize', remeasure);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('click', clicks.swallow, true);
      window.removeEventListener('scroll', remeasure, true);
      window.removeEventListener('resize', remeasure);
      end();
    };
  }, [root, enabled]);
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

/**
 * The stack's own zone — a NON-VISUAL anchor now (wave 59 §S: the placed-cards
 * layer, `live/placed.ts`, draws every item as a card at a point, both seats',
 * replacing the thumbnail row and the lone band outright). What used to be
 * read off the row — "is anything on the stack", "how many" — is still read
 * off this element, because nothing else names the fact: `data-count` is
 * every item Forge's own stack holds (`view.stack.length`); `data-carried` is
 * how many of those a played card is ALSO currently standing in for, in the
 * gap between its release and the moment `live/placed.ts` takes over drawing
 * it at that same point (`carryCastOffStack`, `gestures/install.ts`) — kept
 * for the readers that still check it (`e2e/played-card.spec.ts`), though
 * nothing visual depends on it any more: every item is drawn once, by
 * `placed.ts`, whether or not a played card is also standing in for it.
 *
 * `data-zone`/`data-owner="table"` is the whole of what makes this a zone at
 * all — no label, no box, nothing drawn (`board.css` keeps it invisible).
 */
/** No rolls: one array, so a board given none draws the same as one given an empty list. */
const NO_ROLLS: readonly ShownRoll[] = [];

function StackView({ count, carried }: { count: number; carried: number }) {
  return <section className="stack" aria-label="Stack" data-zone="stack" data-owner="table" data-count={count} data-carried={carried > 0 ? carried : undefined} />;
}

/**
 * Portrait's seat chip (test-id contract: `seat-chip-<me|opp>`), in the top band, as two lines beside a
 * 36px avatar (the operator, 2026-11-05: "A two lines looks best"): life and name, then the graveyard,
 * exile and library buttons in that order on both chips. The hand's count is a badge on the avatar.
 * Poison, the other player counters and the monarch or the initiative hang off the chip's bottom edge
 * in one pill, beside the floating mana. Reuses `PlayerFace` rather than drawing a second avatar/life
 * (Settled 9): `PlayerArea` leaves `.seat__side` out of the tree in portrait, so this is the only place
 * either face is rendered there, and its `.face` stays the tap/target surface Forge's targeting uses.
 *
 * Graveyard and exile open the board's pile viewer. The library opens your own deck list; the
 * opponent's is a count and nothing more.
 */
function SeatChip({
  player,
  side,
  interaction,
  onOpenPile,
  onOpenDeck,
}: {
  player: BoardPlayer;
  side: 'me' | 'opp';
  interaction: BoardInteraction | undefined;
  onOpenPile: (playerId: number, zone: PileZone) => void;
  onOpenDeck: ((from: Element) => void) | undefined;
}) {
  const handCount = player.isViewer && player.hand !== null ? player.hand.length : player.handCount;
  const poison = poisonOf(player);
  const designations = designationsOf(player);
  const counters = (player.counters ?? []).some((c) => c.count !== 0 && c.name !== POISON);
  const marks = poison > 0 || counters || designations.length > 0;
  const pool = (player.manaPool ?? []).length > 0;
  const pile = (zone: 'graveyard' | 'exile', count: number, art: ReactNode) => (
    <button type="button" className="seat-chip__zone" data-count={zone} data-owner={side === 'me' ? 'you' : 'them'} aria-label={`${zone} ${count}`} onClick={() => onOpenPile(player.id, zone)}>
      {art}
      <span aria-hidden="true">{compactCount(count)}</span>
    </button>
  );
  const library = (
    <>
      <LibraryArt className="seat-chip__zone-art" />
      <span aria-hidden="true">{compactCount(player.libraryCount)}</span>
    </>
  );
  return (
    <div
      className="seat-chip"
      data-testid={`seat-chip-${side}`}
      data-active={player.isActive || undefined}
      /* `card.css`'s priority ring is scoped to `.seat[data-priority] .seat__ring`; the chip carries
         the same fact itself (`portrait.css` restyles the ring from here instead), since in portrait
         `PlayerFace` is no longer inside a `.seat` at all (Settled 9's note above). */
      data-priority={player.hasPriority || undefined}
    >
      <PlayerFace player={player} interaction={interaction} poison={false} />
      <span className="seat-chip__hand" data-count="hand" aria-label={`hand ${handCount}`}>
        <HandArt className="seat-chip__hand-art" />
        <span aria-hidden="true">{compactCount(handCount)}</span>
      </span>
      <span className="seat-chip__zones">
        {pile('graveyard', player.graveyard.length, <GraveyardArt className="seat-chip__zone-art" />)}
        {pile('exile', untucked(player.exile).length, <ExileArt className="seat-chip__zone-art" />)}
        {player.isViewer && onOpenDeck !== undefined ? (
          <button
            type="button"
            className="seat-chip__zone"
            data-count="library"
            aria-label={`library ${player.libraryCount}`}
            aria-haspopup="dialog"
            onClick={(event) => onOpenDeck(event.currentTarget)}
          >
            {library}
          </button>
        ) : (
          <span className="seat-chip__zone seat-chip__zone--flat" data-count="library" aria-label={`library ${player.libraryCount}`}>
            {library}
          </span>
        )}
      </span>
      {(marks || pool) && (
        <span className="seat-chip__hang">
          {marks && (
            <span className="seat-chip__marks">
              {poison > 0 && <PoisonMark count={poison} />}
              <PlayerCounters player={player} />
              {designations.map((d) => (
                <span key={d} className="seat-chip__designation" data-designation={d} data-tip={DESIGNATION_WORD[d]} role="img" aria-label={DESIGNATION_WORD[d]}>
                  {d === 'monarch' ? <MonarchArt /> : <InitiativeArt />}
                </span>
              ))}
            </span>
          )}
          {pool && <ManaPool player={player} interaction={interaction} />}
        </span>
      )}
    </div>
  );
}

/** The two designations a chip draws, by the Command-zone card Forge keeps for each (`Player.java`'s `createMonarchEffect`, `createInitiativeEffect`). */
type Designation = 'monarch' | 'initiative';
const DESIGNATION_CARD: Readonly<Record<string, Designation>> = { 'The Monarch': 'monarch', 'The Initiative': 'initiative' };
const DESIGNATION_WORD: Readonly<Record<Designation, string>> = { monarch: 'The monarch', initiative: 'The initiative' };

/** Which of the two this player holds, monarch first. */
export function designationsOf(player: BoardPlayer): Designation[] {
  const held = new Set((player.command ?? []).flatMap((c) => DESIGNATION_CARD[c.card.name] ?? []));
  return (['monarch', 'initiative'] as const).filter((d) => held.has(d));
}

/*
 * The zone and seat glyphs, ours, drawn as geometry: no font to miss a glyph, no WotC symbol near any
 * of them. Each is `aria-hidden`; the words are on the control that draws it.
 */
function HandArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3 4.5 8.2 2.6l3 8.4-5.2 1.9zM9.5 2.2h3.6v9h-1.5V3.7H9.5z" />
    </svg>
  );
}

/** Three stacked trapezoids (the operator, 2026-10-17). */
function LibraryArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4.6 1.6h6.8l2.4 3.4H2.2Z" />
      <path d="M4.6 6.2h6.8l2.4 3.4H2.2Z" />
      <path d="M4.6 10.8h6.8l2.4 3.4H2.2Z" />
    </svg>
  );
}

function GraveyardArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4 14V7a4 4 0 0 1 8 0v7z" />
    </svg>
  );
}

/** A ring around a diamond. */
function ExileArt({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path fillRule="evenodd" d="M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Zm0 2a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z" />
      <path d="M8 5.6 10.4 8 8 10.4 5.6 8Z" />
    </svg>
  );
}

function MonarchArt() {
  return (
    <svg className="seat-chip__designation-art" viewBox="0 0 16 14" aria-hidden="true" focusable="false">
      <path d="M1 3.5 4.6 7 8 1.5 11.4 7 15 3.5 13.6 12H2.4Z" />
    </svg>
  );
}

function InitiativeArt() {
  return (
    <svg className="seat-chip__designation-art" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 1 14 3.5V8c0 3.4-2.6 6-6 7-3.4-1-6-3.6-6-7V3.5Z" />
    </svg>
  );
}

/**
 * Portrait's top band (test-id contract: `portrait-hud`): both chips in one row, the stack chip
 * between them while the stack holds anything (Settled 2). B's `.live__phases` lands in the second
 * row this band reserves (`--portrait-phase-h`, `portrait.css`) — nothing here renders it; B's own
 * file positions it against that token.
 *
 * The chip is a button: tapping it opens `StackSheet` (below), `Board`'s own overlay panel.
 */
function PortraitHud({
  opponent,
  viewer,
  interaction,
  stackCount,
  stackOpen,
  onToggleStack,
  onOpenPile,
  onOpenDeck,
}: {
  opponent: BoardPlayer;
  viewer: BoardPlayer;
  interaction: BoardInteraction | undefined;
  stackCount: number;
  stackOpen: boolean;
  onToggleStack: () => void;
  onOpenPile: (playerId: number, zone: PileZone) => void;
  onOpenDeck: ((from: Element) => void) | undefined;
}) {
  return (
    <header className="portrait-hud" data-testid="portrait-hud">
      <div className="portrait-hud__row">
        <SeatChip player={opponent} side="opp" interaction={interaction} onOpenPile={onOpenPile} onOpenDeck={undefined} />
        {stackCount > 0 && (
          <button
            type="button"
            className="portrait-hud__stack"
            data-testid="stack-chip"
            aria-haspopup="true"
            aria-expanded={stackOpen}
            aria-label={`Stack, ${stackCount}`}
            onClick={onToggleStack}
          >
            {stackCount}
          </button>
        )}
        <SeatChip player={viewer} side="me" interaction={interaction} onOpenPile={onOpenPile} onOpenDeck={onOpenDeck} />
      </div>
    </header>
  );
}

/** One row of {@link StackSheet}: its own display name, and how many stack items share it. */
/** Exported for `Board.test.ts` only. */
export interface StackGroup {
  key: string;
  label: string;
  count: number;
}

/**
 * Settled 2: "Identical items group into one row with ×N." The same grouping concept
 * `copiesIn`/`sameCard` use for a battlefield pile's own ×N (above), adapted to the stack: two items
 * are the same row when they are both abilities or both spells, share a source card (or neither has
 * one), and share Forge's own stack text. That text is identical for every one of ten untargeted
 * Valakut triggers — the scenario Settled 2 was written against — and starts to differ the moment
 * any one of them is given a target, which is correct: they are no longer identical once that
 * happens. Order preserved: `items` is already top-of-stack-first (`placed.ts`'s own `drawArrows`
 * reads it the same way), so is this.
 */
export function groupedStack(items: readonly StackEntry[]): readonly StackGroup[] {
  const order: string[] = [];
  const byKey = new Map<string, StackGroup>();
  for (const item of items) {
    const key = `${item.isAbility}:${item.sourceCardId ?? `id:${item.id}`}:${item.description}`;
    const existing = byKey.get(key);
    if (existing !== undefined) {
      existing.count += 1;
      continue;
    }
    byKey.set(key, { key, label: item.sourceName ?? item.description, count: 1 });
    order.push(key);
  }
  return order.map((key) => byKey.get(key)!);
}

/**
 * Portrait's stack list (Settled 2: "Tapping it opens the stack list"), anchored under the stack
 * chip that opens it. Read-only — there is nothing here to answer, only what is on the stack right
 * now and what is waiting to go on it (`Board`'s `stackShown`), so the list redraws itself on every
 * change without this component doing anything about it.
 */
function StackSheet({ items, onClose }: { items: readonly StackEntry[]; onClose: () => void }) {
  const groups = groupedStack(items);
  return (
    <div className="stack-sheet" data-testid="stack-sheet" role="dialog" aria-label="Stack">
      <div className="stack-sheet__head">
        <h3 className="stack-sheet__title">Stack</h3>
        <button type="button" className="stack-sheet__close" aria-label="Close" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <ul className="stack-sheet__rows">
        {groups.map((g) => (
          <li key={g.key} className="stack-sheet__row" data-testid="stack-sheet-row">
            <span className="stack-sheet__name">{g.label}</span>
            {g.count > 1 && (
              <span className="stack-sheet__count" aria-label={`${g.count} copies`}>
                ×{g.count}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Board({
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
   * AF397: which `doomAsk` candidate the seat points at, local to this board — the wire has no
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
      : (viewer?.hand?.find((c) => c.id === interaction.stagedCardId) ?? undefined);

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
    for (const id of leaving.keys()) if (view.players.some((p) => p.battlefield.some((c) => c.id === id))) next = placeClosed(next, id);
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
  useLayoutEffect(() => {
    numbers.current?.notify(view, revealed ?? undefined);
  }, [view, revealed]);
  // Every render, after every layout effect above: the board's own share of a slow stretch.
  useLayoutEffect(() => addWork('board', performance.now() - renderBegan));

  /*
   * The placed-cards layer (`live/placed.ts`, §S), booted the same way as the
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
   * One drop, applied — a BATTLEFIELD rearrange only: `useArrangeDrag`,
   * below, never starts from a hand card (`CardOnBoard`'s `arrangeable`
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
    if (!cardIds.every((id) => viewer.battlefield.some((c) => c.id === id))) return;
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
      const card = pending.expiresAt < now ? undefined : player.battlefield.find((c) => c.id === pending.cardId);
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

  const arranging: Arranging | undefined = viewer === undefined ? undefined : ARRANGING;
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
        data-portrait={portrait || undefined}
        data-hand-raised={(portrait && handRaised) || undefined}
        /* The result screen never redraws, but a flyer's loop (`card.css`) keeps running regardless — paused the same way reduced motion already is. */
        data-game-over={view.gameOver || undefined}
      >
        {portrait && portraitOpponent !== undefined && viewer !== undefined && (
          <PortraitHud
            opponent={portraitOpponent}
            viewer={viewer}
            interaction={interaction}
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
              arranging={undefined}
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
         * lands too. `StackView` itself draws nothing here any more (§S): every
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
            arranging={arranging}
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
         * The old `game over` banner (`.board__over`) that used to render here
         * is GONE (wave 35, R16, the manager's ruling on seam 4 in
         * `docs/planning/wave35-2026-10-02.md`): `LiveBoard` (lane L) now draws
         * a full result screen over the board when `view.gameOver`, as
         * `<section data-testid="game-result" class="board__over">`, styled
         * entirely in `live.css`. `Board` itself draws no game-over text and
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
                <CardOnBoard key={c.id} entry={c} interaction={pileInteraction} inExile={shownPile.zone === 'exile'} />
              ))}
            </PileView>
          )}
        </div>
        <TopLayer clip />
      </section>
    </HoldsContext.Provider>
  );
}
