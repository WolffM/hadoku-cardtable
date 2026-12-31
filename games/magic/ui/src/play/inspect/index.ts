/*
 * The inspector: one card, enlarged — hover on a pointer device, long-press on
 * touch. Wave 20 §D.
 *
 * ## What it shows, and where that comes from
 *
 * A player wants to READ a card before acting on it. The enlarged card is the
 * `CardTile` the seat already drew, CLONED and sized up: art, name, cost, type
 * line, rules text, stat — exactly the face the wire carried. The adapter puts
 * `OracleText`, `Power`/`Toughness` and loyalty on every `DraftCard`
 * (`../adapter.ts`), and `CardTile` renders all of it, so the rules text is
 * not a fetch away — it is already in the tile this module enlarges. No second
 * source of card data exists here, which is also the whole hidden-information
 * story: an opponent's hand arrives as card backs with no tile to clone, so
 * there is nothing to enlarge and no face can leak. The inspector renders only
 * data the seat was sent, by construction.
 *
 * Art is never resolved here. The clone carries the tile's own `<img>` — the
 * URL `CardTile` built through `@hadoku/carddata/art` — so repointing a card's
 * art stays a one-line manifest edit and no host is named in this file.
 *
 * ## The DOM is the only contract
 *
 * Lane A's board and lane C's prompt grids are not imported; they are read, by
 * VALUE (see `../Board.tsx`'s header for the whole contract):
 *
 *   - a board card's `<li>` carries `data-card-id="<forge id>"` (digits), and
 *     the `CardTile` inside it carries its OWN `data-card-id="w<forge id>"` —
 *     the draft's namespace. Matching is on the value: digits mean "a board
 *     card, the tile is inside"; `w<digits>` means "this IS a tile". A bare
 *     `[data-card-id]` selector would confuse the two; nothing here uses one.
 *   - a STACK thumbnail is a tile like any other (`live/placed.ts`'s own
 *     placed-card layer renders the item's `CardTile`, `w<id>`, inside
 *     `[data-placed-spell]` — `Board.tsx`'s old `StackThumb` is gone, wave
 *     59), so hovering it opens this same panel, anchored to its right. Wave
 *     46 had the stack opt out in favour of a big view of its own below the
 *     row; the stack redesign (2026-10-06)
 *     removed that view, because the operator wants ONE expanded view:
 *     *"you can't ever be hovering over more than one thing so just having a
 *     single distinct 'expanded view' i think would be the cleanest."*
 *   - prompt-grid tiles (lane C) carry `data-card-id` on the same terms,
 *     outside the board root entirely — which is why the listeners sit on the
 *     DOCUMENT, not on the board root `mountInspector` was handed.
 *
 * ## Touch is long-press; a pointer device hovers
 *
 * On a touch screen a tap IS the game's gesture (select, answer), so the
 * inspector opens on a LONG PRESS: hold `LONG_PRESS_MS` without moving past
 * `DRAG_SLOP_PX` — a drag or a scroll cancels it before it opens: the same
 * slop the drags use, so the two gestures decide at the same drift. The click that ends a long-press is swallowed, once, in the capture
 * phase: the player asked to read the card, not to select it. An ordinary
 * click that no long-press preceded is never touched.
 *
 * Hover: `pointerover` retargets — the same card does nothing, so there is no
 * flicker — and moving onto anything that is not a card dismisses. While a
 * button is held (lane B's drag) the inspector closes and stays closed: the
 * arrow needs the pointer, not a preview. Escape dismisses, either way,
 * WITHOUT consuming the key: a prompt that also wants Escape still gets it.
 *
 * A press on the card being read puts the preview away too — the player is
 * acting on the card now, not reading it — and so does Escape. Either way the
 * card it was on stays QUIET until the pointer (or the focus) has left it: the
 * operator, 2026-10-10, on clicking a graveyard open with its top card
 * enlarged: *"when expand graveyard/exile is clicked can we dispose the
 * currently expanded card being shown? and also make sure the cursor has to
 * exit the current expand trigger zone before it can trigger a new expand?
 * that way it won't immediately block the view again when the cursor moves
 * slightly."* One rule for every card, not a pile-view case: a press opens
 * the pile view, so the press is what puts the preview away.
 *
 * ## Where it draws, and what it may never cover
 *
 * Only into the screen's top layer (`../../topLayer.ts`) — looked up, never moved —
 * which is `position: absolute; inset: 0; pointer-events: none` over the whole
 * canvas at `--z-zoom` (`../../top-layer.css`): the one layer above
 * everything on the table, the phase rail, the controls and a decision window
 * included (the operator, 2026-10-13: *"the hovering a card expand should render
 * on top of everything else. currently it renders below the phase tracker"*).
 * The panel is absolutely positioned in the layer's own coordinate space, so it is out of flow and
 * cannot move a track: nothing about the canvas layout changes when it
 * appears (`e2e/table-fit.spec.ts` is that proof). This subtree re-enables no
 * pointer-events, so it can never become the element under the pointer —
 * dismiss-on-leave simply works, and no click the game needs is ever blocked.
 *
 * Placement (`placeInspector`, pure, tested on real numbers) keeps the
 * enlarged card inside the board and NEVER over the viewer's own hand: it
 * shrinks to the room above the hand zone before it will ever reach it. It
 * anchors to the hovered card's RIGHT, always: covering the battlefield is
 * the price of reading a card; covering the hand never is. A hand card is
 * the one exception, on both axes (below).
 *
 * While a decision window is open (any `.live__prompt`: a choice, a
 * selection, a payment, a confirm), the panel stands beside THAT instead,
 * to its left first (`placeBesideModal`) — AND clear of the hovered card
 * itself, whichever of the two is in the way: the operator, 2026-10-06, on
 * the window: *"if theres a decision window up like selecting a card from a
 * spell from deck or something else, then the expanded view needs to stack
 * to the left of that decision window"*; the operator again, 2026-10-08, on
 * the card: *"theres an active decision on my screen, and if i hover serum
 * visions it blocks the card itself … let's try to be a bit smarter about
 * where to place the expanded img."* It is the size a hand card enlarges to
 * (`zoomWidth`) and never smaller: where that size has no clean spot, it
 * covers the window before it would shrink, and the hovered card last (the
 * operator, 2026-11-09). An open pile view (`../PileView.tsx`)
 * is such a window too: a card read in it, or on the board while it is open,
 * stands beside it by the same rule, never over the cards it lists — and so
 * is a deck's list in the room's picker, whose lines enlarge through here.
 *
 * ## The other faces, on the wheel
 *
 * A card with more than one face — transformed (Fable of the Mirror-Breaker and Reflection of
 * Kiki-Jiki), modal double-faced, split, an adventure — has its other faces drawn as hidden tiles by
 * its own tile (`../../components/CardTile.tsx`: `data-faces="<key>"` on the tile, its faces under
 * `data-faces-of="<key>"`), wherever that tile is — the board, the stack, a prompt, a pack, a pool,
 * a deck. While the panel is open on such
 * a card, the mouse wheel turns it to the next face down, or back up, and round again (the operator,
 * 2026-10-17: *"mousewheel up/down lets you cycle between other relevant cards"*). The wheel scrolls
 * nothing else meanwhile; on a card with one face it is left alone. A Room is drawn as its two doors
 * (`../Board.tsx`'s `RoomDoors`), each door a tile whose one other face is the other door: the panel
 * opens on the door under the pointer, with its lock state, and the wheel turns to the other. A
 * face-down card its controller may look at is drawn as its back carrying the card under it as its one
 * face (`../HiddenCard.tsx`): the panel opens on that card, and the wheel turns back to the back.
 *
 * ## Staleness, on purpose
 *
 * The clone is a snapshot taken when the gesture opened. If the game moves
 * under an open preview (a counter lands, the card dies) the preview is not
 * refreshed — a hover is over in a glance, and re-cloning on every mutation
 * would flash the image. What IS watched for is the card leaving the DOM
 * entirely, which dismisses rather than leave a panel anchored to nothing.
 */

import { pastSlop } from '@hadoku/game-ui/input.ts';
import { scopeOf } from '@hadoku/game-ui/dom.ts';
import { clampSpan } from '@hadoku/game-ui/popover.ts';
import { topLayerIn } from '@hadoku/game-ui/topLayer.tsx';
import { playRole } from '@hadoku/game-ui/sound/index.ts';
import type { Rect } from '@hadoku/ui-shell/motion';
import './inspect.css';

/** A card's height over its width — the 488 × 680 proportion `card.css` draws. */
export const CARD_TALL = 680 / 488;

/** How wide the enlarged card wants to be, in px: 330 until the operator, 2026-10-22, "increase the size of popout cards by 15%". */
export const PREF_W = 380;

/** Breathing room between the enlarged card and everything it must not touch. */
export const GAP = 8;

/** How long a touch must hold before the press counts as a long-press. */
export const LONG_PRESS_MS = 450;

/**
 * Fired on the card a touch long-press opened the inspector on, bubbling, with where the press was:
 * the same press is the board's context menu on touch (`card-menu/CardMenu.tsx`), so the two decide
 * at the same hold and the same drift instead of each timing its own.
 */
export const CARD_LONG_PRESS = 'cardtable:card-long-press';
export interface CardLongPress {
  readonly x: number;
  readonly y: number;
}

/**
 * One button in the card view's action row (wave 89 §D, Settled 5/6): what the card's own CURRENT
 * legal interaction is — cast or play it out of a cast zone, activate an ambient priority offer, or
 * answer the decision Forge has open (choose it as a target, declare or recall it as an attacker).
 * `../live/gestures/install.ts` is the one place that builds these — it already holds `LiveMatch` and
 * already decides every one of these cases for the mouse gesture this touch tap is replacing, so the
 * verb here is read off that decision, never hand-listed again.
 */
/** A card view's actions, read from the live match each time they are drawn. */
export type CardViewActions = () => readonly CardViewAction[];

export interface CardViewAction {
  readonly verb: 'cast' | 'play' | 'activate' | 'target' | 'attack';
  readonly label: string;
  readonly run: () => void;
}


/** A board id: digits only (`data-card-id`). */
const BOARD_ID = /^\d+$/;
/**
 * A `CardTile`'s own id: `w` then digits — the draft's namespace — or `n` then digits, a card a
 * prompt names that is in no zone (Booster Tutor's pack: `ChoicePrompts.tsx`'s `FacePickPrompt`).
 */
const TILE_ID = /^[wn]\d+$/;

/** The thing being inspected: where the gesture is, and what to enlarge. */
interface InspectTarget {
  /** The element the gesture is on — a board card's `<li>`, a stack item, a tile. */
  card: Element;
  /** The `CardTile` to clone. */
  tile: Element;
  /**
   * The element the gesture is actually on, when it is not the card: a log line's
   * card name (`data-inspect-ids`). The pointer leaving THIS is what dismisses,
   * and the preview is placed beside it.
   */
  trigger?: Element;
  /**
   * The action row (`card-view-action`), when this view was opened by `openCardView`: what the card
   * may do NOW, read again on every `refreshCardView`, so a view opened a moment before Forge's offer
   * arrives gains its Cast when the offer does. Absent for every hover/long-press opened from inside
   * this module — those never know a card's game actions, only its DOM.
   */
  actions?: CardViewActions;
}

/**
 * A name somewhere that is not a card — a log line's — points at cards with
 * `data-inspect-ids="<id>,<id>"`: the forge ids of every card of that name the
 * seat was sent. There is no second hover surface; the name resolves to a tile
 * ALREADY DRAWN on the board and that tile is what is enlarged.
 */
const INSPECT_IDS = 'data-inspect-ids';

/**
 * An ability on the stack is drawn as a chip (`../live/AbilityChip.tsx`), not a tile: hovering
 * it enlarges the chip itself — the ability's whole text, its source's art and name. The operator,
 * 2026-10-10: "lets also allow hovering them just like cards to see an expanded view."
 */
const ABILITY_CHIP = 'data-ability-chip';

/**
 * A player's avatar (`data-player-face`) is not a card, but one with emblems holds each as its
 * trigger's chip, drawn hidden (`../Board.tsx`'s `SeatEmblems`): hovering the avatar enlarges that
 * column of chips. The operator, 2026-10-21: "when hovering over the player, then we display the
 * card chips." An avatar without emblems enlarges nothing.
 */
const PLAYER_FACE = 'data-player-face';
const EMBLEM_CHIPS = 'data-emblem-chips';

/**
 * A window the panel stands beside, never on: a decision pop-up that asks something (the "waiting for
 * the other player" pop-up asks nothing, and the empty-stack pass, `data-pass`, is up at every priority
 * stop: standing beside it would move every hover on every turn), an open pile view, a deck's list
 * in the picker (`../../screens/DeckPeek.tsx`), or the mana ring round a tapped land (its
 * `data-ring-extent` box: the land under the pointer is hovered as the ring opens on it).
 */
export const OPEN_WINDOW =
  '.live__prompt:not(:has([data-testid="live-waiting-pop"])):not([data-pass]), [data-testid="pile-view"], [data-testid="deck-peek"], [data-ring-extent]';

function rectOf(r: DOMRect): Rect {
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/**
 * The board card `<li>` that owns a tile, when there is one — read by VALUE,
 * walking the parents. So that hovering the tile, its text, or the `<li>`'s
 * own edge is ONE target: crossing that edge must not dismiss-and-reopen the
 * panel over the same card.
 */
function ownerBoardCard(tile: Element): Element | null {
  for (let p = tile.parentElement; p !== null; p = p.parentElement) {
    const id = p.getAttribute('data-card-id');
    if (id !== null && BOARD_ID.test(id)) return p;
  }
  return null;
}

/**
 * The card a pointer event is on, or null. Walks up from the event's target
 * reading each element's `data-card-id` and testing the VALUE — never a bare
 * attribute match, which would confuse a `CardTile`'s own `w<id>` with the
 * board card around it. The stack is no longer a source here at all (wave 46
 * X3: `Board.tsx`'s own `StackView` draws its peek directly, never through
 * this module) — `data-source-card` is gone, and nothing replaces it.
 *
 * Null for anything that is not a card with a face to enlarge: an opponent's
 * card backs, a player's face. That null is the hidden-information control:
 * there is nothing to show because the seat was sent nothing to show.
 */
function inspectedCardFrom(node: EventTarget | null, root: ParentNode): InspectTarget | null {
  let el = node instanceof Element ? node : null;
  while (el !== null) {
    // A name, before a card: the first of its ids with a tile on the page. A
    // card with no tile drawn (it is in a zone the board shows as a count, or
    // it is hidden from this seat) enlarges nothing — the log does not get a
    // surface of its own to make up for it.
    const named = el.getAttribute(INSPECT_IDS);
    if (named !== null) {
      for (const id of named.split(',')) {
        const owner = BOARD_ID.test(id) ? root.querySelector(`[data-card-id="${id}"]`) : null;
        const tile = owner?.querySelector('.card') ?? null;
        if (owner !== null && tile !== null) return { card: owner, tile, trigger: el };
      }
      return null;
    }
    // An ability's chip on the stack (`live/placed.ts`): its own text, enlarged — a chip read like a card.
    if (el.hasAttribute(ABILITY_CHIP)) return { card: el.closest('[data-placed-spell]') ?? el, tile: el };
    if (el.hasAttribute(PLAYER_FACE)) {
      const chips = el.querySelector(`[${EMBLEM_CHIPS}]`);
      return chips === null ? null : { card: el, tile: chips, trigger: el };
    }
    const id = el.getAttribute('data-card-id');
    if (id !== null && TILE_ID.test(id)) {
      // The tile itself — or a wrapper carrying the tile's own id.
      const tile = el.classList.contains('card') ? el : el.querySelector('.card');
      if (tile !== null) return { card: ownerBoardCard(tile) ?? el, tile };
    } else if (id !== null && BOARD_ID.test(id)) {
      // A board card, or a prompt-grid tile: the face is inside.
      const tile = el.querySelector('.card');
      if (tile !== null) return { card: el, tile };
    }
    el = el.parentElement;
  }
  return null;
}

/**
 * Where the enlarged card goes, in client coordinates (the caller subtracts
 * the zoom layer's origin — the layer covers the canvas exactly, so its box is
 * the board's box). Pure, and every caller-visible "never" lives here:
 *
 *   - never over the viewer's own hand: the panel's bottom stays a `GAP`
 *     above the hand zone's top, or the board's bottom when there is no hand
 *     zone to read — except a HAND card itself, which anchors to its own top
 *     instead (below), and so never needs this clamp;
 *   - never outside the board: past the board's right edge it stands on the
 *     card's LEFT when there is room there (the stack redesign, 2026-10-06:
 *     a thumbnail in the stack's column, at 59-84% across, was being covered
 *     by its own enlargement), and otherwise clamps at that edge, shifting
 *     as little as needed; it clamps at the board's top;
 *   - never bigger than the room above the hand: it shrinks first.
 *
 * ## Horizontal and vertical anchor
 *
 * The panel opens on the hovered card's RIGHT — `left = hover.right + GAP`.
 * Only when that runs past the board's right edge does it go to the card's
 * left (`hover.left - GAP - width`), and only when it fits there; a board too
 * narrow for either side shifts it left exactly as far as it must to stay
 * inside, over the card.
 *
 * A HAND card is the one exception, on BOTH axes. Its panel's bottom-LEFT
 * corner sits exactly on the card's own top-left corner — `left = hover.left`,
 * `top = hover.top - height`, no `GAP` between them, because the hand row is
 * what the panel is standing on. It still grows up and to the right from
 * there; the right-edge and top clamps below apply to it exactly as they do
 * to every other case.
 *
 * ## Telling a hand card apart from everything else
 *
 * `floorTop` is the hand zone's own top — correct as the one thing the panel
 * must never cross for a battlefield card or a stack item, both always well
 * above it. But a HAND card's own top sits BELOW `floorTop` (the zone's box
 * includes the padding above the row), so testing `hover.top` against
 * `hand.top` — not just checking `hand !== null` — is what tells a hand card
 * apart from everything else, and it is what the anchor above keys off of.
 * Two different hand cards (even fanned to different heights) anchor to two
 * different pixels, because each uses its OWN `hover.top`, never the zone's.
 */
export function placeInspector(
  hover: Rect,
  board: Rect,
  hand: Rect | null,
  tall: number = CARD_TALL,
): { left: number; top: number; width: number } {
  const floorTop = hand !== null ? Math.min(hand.top, board.bottom) : board.bottom;
  const ceilingTop = board.top;
  const width = zoomWidth(board, hand, tall);
  const height = width * tall;

  // A hand card: see the doc comment above for why `hover.top` (not
  // `hand.top`) is the test. Its corner anchor is exact — no GAP — because it
  // stands on the card.
  const isHandCard = hand !== null && hover.top >= hand.top;

  let left = isHandCard ? hover.left : hover.right + GAP;
  let top = isHandCard ? hover.top - height : clampSpan(hover.top, height, ceilingTop, floorTop, GAP);

  // Past the board's right edge: to the card's LEFT when it fits there (a
  // stack thumbnail sits in a column at 59-84% of the board, and shifting the
  // panel left as little as needed laid it over the thumbnail), else shifted
  // left as little as needed. The board's top is the other edge an anchor
  // above can cross.
  if (!isHandCard && left + width > board.right - GAP) {
    const leftOfCard = hover.left - GAP - width;
    left = leftOfCard >= board.left + GAP ? leftOfCard : board.right - GAP - width;
  } else if (left + width > board.right - GAP) {
    left = board.right - GAP - width;
  }
  if (top < ceilingTop + GAP) top = ceilingTop + GAP;

  return { left, top, width };
}

/**
 * How wide the enlarged card is: the preferred width, or less when the board cannot hold it — the
 * room above the viewer's hand, and the board's own width. The one size every enlargement takes, a
 * hand card's and a card read beside a decision alike: the operator, 2026-11-09, on hovering Ponder's
 * cards, *"the hovered card should become the same size that cards do when hovered in hand"*.
 */
export function zoomWidth(board: Rect, hand: Rect | null, tall: number = CARD_TALL): number {
  const floorTop = hand !== null ? Math.min(hand.top, board.bottom) : board.bottom;
  const availableHeight = Math.max(0, floorTop - GAP - (board.top + GAP));
  return Math.max(0, Math.min(PREF_W, availableHeight / tall, board.right - board.left - 2 * GAP));
}

/**
 * Where the enlarged card goes when the hovered card is INSIDE a pop-up (a
 * `.live__prompt`: a choice grid, a selection, a reveal), or when a decision
 * pop-up is open elsewhere while a BOARD card is hovered. Client coordinates.
 * `modal` is the window as drawn (`windowRect`), never its host's larger box.
 *
 * The operator, 2026-10-06, on a three-card "put into hand" choice: the
 * enlarged view drew under the pop-up, and *"in situations like these, the
 * expanded card view needs to display to the left of the popout modal"*. The
 * operator again, 2026-10-08, on hovering Serum Visions with a decision open
 * elsewhere: *"the expanded version doesn't cover the thing that is being
 * hovered"*. And 2026-11-09: the card is the size a hand card enlarges to,
 * always — *"if the card cannot fit, then it's allowed to cover other things on
 * the screen, including the decision box"*.
 *
 * So `width` is fixed (`zoomWidth`) and never shrinks. Four candidates, in this
 * order — the first that fits the area and touches neither `modal` nor `hover` wins:
 *
 *   1. the pop-up's LEFT, a `GAP` clear of it, top level with the hovered card;
 *   2. the pop-up's RIGHT, the same;
 *   3. ABOVE the hovered card, a `GAP` clear of it, left edge level with it;
 *   4. BELOW the hovered card, the same.
 *
 * None fits clean: beside the hovered card itself (its left, its right, above,
 * below), each slid inside the area, and the one covering least of the hovered
 * card wins, then least of the pop-up, ties broken by that order.
 */
export function placeBesideModal(
  hover: Rect,
  modal: Rect,
  area: Rect,
  width: number = PREF_W,
  tall: number = CARD_TALL,
): { left: number; top: number; width: number } {
  const w = Math.max(0, Math.min(width, area.right - area.left - 2 * GAP, (area.bottom - area.top - 2 * GAP) / tall));
  const h = w * tall;
  const vClamp = (top: number): number => Math.min(Math.max(top, area.top + GAP), Math.max(area.top + GAP, area.bottom - GAP - h));
  const hClamp = (left: number): number => Math.min(Math.max(left, area.left + GAP), Math.max(area.left + GAP, area.right - GAP - w));

  const overlap = (s: { left: number; top: number }, r: Rect): number =>
    Math.max(0, Math.min(s.left + w, r.right) - Math.max(s.left, r.left)) * Math.max(0, Math.min(s.top + h, r.bottom) - Math.max(s.top, r.top));
  const EPS = 1e-9;
  const inside = (s: { left: number; top: number }): boolean =>
    s.left >= area.left + GAP - EPS && s.left + w <= area.right - GAP + EPS && s.top >= area.top + GAP - EPS && s.top + h <= area.bottom - GAP + EPS;

  const clean = [
    { left: modal.left - GAP - w, top: vClamp(hover.top) },
    { left: modal.right + GAP, top: vClamp(hover.top) },
    { left: hClamp(hover.left), top: hover.top - GAP - h },
    { left: hClamp(hover.left), top: hover.bottom + GAP },
  ].find((s) => inside(s) && overlap(s, modal) <= EPS && overlap(s, hover) <= EPS);
  if (clean !== undefined) return { ...clean, width: w };

  const covering = [
    { left: hClamp(hover.left - GAP - w), top: vClamp(hover.top) },
    { left: hClamp(hover.right + GAP), top: vClamp(hover.top) },
    { left: hClamp(hover.left), top: vClamp(hover.top - GAP - h) },
    { left: hClamp(hover.left), top: vClamp(hover.bottom + GAP) },
  ];
  let best = covering[0]!;
  for (const s of covering.slice(1)) {
    const dHover = overlap(s, hover) - overlap(best, hover);
    if (dHover < -EPS || (Math.abs(dHover) <= EPS && overlap(s, modal) < overlap(best, modal) - EPS)) best = s;
  }
  return { ...best, width: w };
}

/**
 * The box a window is drawn in. A question's host (`.live__prompt`) is a column larger than the
 * sheet it centres (Ponder's spans from the seats' avatars to the phase rail), so standing beside the
 * host stood the card a screen away from the question, squeezed into the strip left of it: the
 * host's drawn children are the window.
 */
function windowRect(el: Element): Rect {
  if (!el.matches('.live__prompt')) return rectOf(el.getBoundingClientRect());
  let box: Rect | null = null;
  for (const child of el.children) {
    const r = child.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    box =
      box === null
        ? rectOf(r)
        : { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.right), bottom: Math.max(box.bottom, r.bottom) };
  }
  return box ?? rectOf(el.getBoundingClientRect());
}

/**
 * The enlargement: a clone of a tile the seat already drew. Stripped of the ids other code queries by
 * value (`live/LiveBoard.tsx`'s `cardBox`, the e2e suites) — it is presentation, not a card the DOM
 * can address.
 */
function enlarged(tile: Element): HTMLElement {
  const clone = tile.cloneNode(true) as HTMLElement;
  clone.removeAttribute('data-card-id');
  clone.removeAttribute('data-testid');
  clone.removeAttribute('data-faces');
  // An avatar's emblem chips are drawn hidden, for this.
  clone.removeAttribute('hidden');
  const art = clone.querySelector('img');
  if (art !== null) art.setAttribute('loading', 'eager');
  return clone;
}

/**
 * One live instance per root: mounting the same `root` again tears the prior
 * instance down FIRST (its listeners off, its panel gone) before the new one
 * attaches. Without this, two mounts on one root stack independent
 * `document` listener sets, and disposing the newer one leaves the older
 * one's listeners — and whatever it shows — live. Keyed by identity, so
 * distinct roots (or a root's node recycled after a prior one was GC'd) never
 * collide.
 */
const activeMounts = new WeakMap<ParentNode, () => void>();

/**
 * Whether a hover may open the card view right now: never in portrait (`../portrait.ts`'s switch,
 * `data-layout` on the document's root). There the view is a full-screen sheet (`inspect.css`), so a
 * hover-opened one covers the very pointer that opened it; Chromium's parked mouse pointer then got a
 * `pointerover` on the sheet, which closed it, and one on the card beneath, which opened it again,
 * every ~35ms (measured in real portrait). A long press that landed on one of those sheets closed it
 * instead of reading the card. In portrait, reading is touch's: a tap on a hand card, a long press.
 */
function hoverOff(): boolean {
  return document.documentElement.dataset.layout === 'portrait';
}

/**
 * The mounted instance's own `openOn`, keyed exactly as `activeMounts` is — one external API per
 * root, torn down and replaced on the same terms. `../live/gestures/install.ts` is the one caller:
 * a touch tap that must read instead of act looks the card up, builds its actions off `LiveMatch`,
 * and hands both here, outside the pointer gesture `show`/`dismiss` otherwise run on alone.
 */
const activeApis = new WeakMap<ParentNode, { open: (card: number | Element, actions: CardViewActions) => boolean; refresh: () => void }>();

const actionsKey = (actions: readonly CardViewAction[]): string => actions.map((a) => `${a.verb}:${a.label}`).join('|');

/**
 * Open the card view on a card already drawn under `root`, from OUTSIDE this module's own pointer
 * gestures (wave 89 §D's touch read-tap: Settled 5's ambient tap, Settled 6's in-decision long-press,
 * both decided in `../live/gestures/install.ts`, which holds the `LiveMatch` this module never does).
 * A no-op, returning false, when nothing is mounted on `root` or the card has no tile drawn — hidden
 * information, or it already left — the same "nothing to show" this module already treats as final
 * everywhere else. `card` is a board card's id, or an element drawn on the board (a stack item, which
 * has no board card of its own): that one is read as a hover over its face reads it.
 */
export function openCardView(root: ParentNode, card: number | Element, actions: CardViewActions = () => []): boolean {
  return activeApis.get(root)?.open(card, actions) ?? false;
}

/** Redraw the open view's action row when what its card may do has changed. The caller's paint runs it. */
export function refreshCardView(root: ParentNode): void {
  activeApis.get(root)?.refresh();
}

/**
 * Boot the inspector on a board. `root` is the board lane A mounted; the only
 * thing looked up inside it is the zoom layer (and the viewer's hand zone,
 * for placement) — every card is found through the document, because prompt
 * grids render outside the board. Returns the dispose: listeners off, panel
 * gone. Idempotent — including across a re-mount that already superseded it.
 */
export function mountInspector(root: ParentNode): () => void {
  activeMounts.get(root)?.();

  // The document, or the shadow root the board is in when embedded (D21). Hover
  // and focus inside a shadow tree never reach `document` — a pointerover whose
  // target and relatedTarget both retarget to the host is not dispatched past
  // the shadow root — so the listeners go where the cards are.
  const scope = root instanceof Node ? scopeOf(root) : document;

  let current: InspectTarget | null = null;
  let panel: HTMLElement | null = null;
  /** The faces the open panel can show — the hovered tile first — and which one it shows. */
  let faces: Element[] = [];
  let faceAt = 0;
  let watcher: MutationObserver | null = null;
  /** The open window the panel was placed beside (`OPEN_WINDOW`), or null. */
  let beside: Element | null = null;

  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pressAnchor: { x: number; y: number } | null = null;
  let pressing: InspectTarget | null = null;
  /** The card whose release-click a touch long-press just opened; swallowed once. */
  let swallowClickIn: Element | null = null;
  /** The card a press or Escape put the preview away on: it opens nothing until the pointer or focus leaves it. */
  let quiet: Element | null = null;
  /**
   * Whether a touch opened the panel that is up (a tap's `openOn`, or a long-press). A touch-opened
   * panel is the touch's to close — a tap elsewhere, a second tap on its card, Escape — never the
   * mouse hover's: a touch screen still keeps a mouse pointer, parked wherever it last was, and the
   * browser re-targets it with a fresh `pointerover` whenever the layout under it changes. The
   * portrait sheet (`inspect.css`, full-screen) appearing under that parked pointer is exactly such
   * a change, and it closed the panel in the same frame it opened.
   */
  let byTouch = false;
  /** What the open view's action row shows (`actionsKey`), so a refresh redraws only on a change. */
  let drawnActions = '';

  const layer = (): HTMLElement | null => topLayerIn(root);

  /** The viewer's own hand — the one zone the panel may never cover. */
  const handRect = (): Rect | null => {
    const hand = root.querySelector('[data-zone="hand"][data-owner="you"]');
    return hand === null ? null : rectOf(hand.getBoundingClientRect());
  };

  function dismiss(): void {
    byTouch = false;
    if (panel !== null) panel.remove();
    panel = null;
    current = null;
    faces = [];
    faceAt = 0;
    watcher?.disconnect();
    watcher = null;
  }

  /** Dismiss, and keep the card the preview was on quiet until it is left. */
  function putAway(): void {
    if (current === null) return;
    quiet = current.trigger ?? current.card;
    dismiss();
  }

  /** Whether `node` is inside the quiet card. */
  const inQuiet = (node: EventTarget | null): boolean => quiet !== null && node instanceof Node && quiet.contains(node);

  /** The open view's action row, as `target.actions` reads now; replaces any row already drawn. */
  function drawActions(el: HTMLElement, target: InspectTarget): void {
    el.querySelector(':scope > .inspect__actions')?.remove();
    const actions = target.actions?.() ?? [];
    drawnActions = actionsKey(actions);
    if (actions.length > 0) {
      const row = document.createElement('div');
      row.className = 'inspect__actions';
      for (const action of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'inspect__action';
        button.dataset.testid = 'card-view-action';
        button.dataset.verb = action.verb;
        button.textContent = action.label;
        // A press here is the view's own, never the gesture layer's: without this, the SAME
        // `pointerdown` bubbles to `../live/gestures/install.ts`'s canvas-level listener (it is
        // bubble-phase, so the button's own handlers run first, but the event still reaches
        // canvas right after) and, while a selection is open, that layer reads "a press on the
        // table" and starts its own click-targeting drag from wherever the button happens to sit.
        button.addEventListener('pointerdown', (event) => event.stopPropagation());
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          putAway();
          action.run();
        });
        row.appendChild(button);
      }
      el.appendChild(row);
    }
  }

  /** `refreshCardView`: the row again, only when the actions it would show are not the ones shown. */
  function refreshActions(): void {
    if (panel === null || current?.actions === undefined) return;
    if (actionsKey(current.actions()) !== drawnActions) drawActions(panel, current);
  }

  function show(target: InspectTarget): void {
    const host = layer();
    if (host === null) return;
    if (current !== null && current.card === target.card && current.trigger === target.trigger) return;
    dismiss();
    current = target;

    faces = [target.tile, ...otherFacesOf(target.tile)];
    // A face-down card with its card under it (a manifest, to its controller) opens on that card: the
    // back is what the table already shows (the operator, 2026-12-30: "hovering it should show the real
    // card underneath, shouldn't have to do mousewheel"). The wheel still turns back to it.
    faceAt = faces.length > 1 && target.tile.hasAttribute('data-card-back') ? 1 : 0;
    const clone = enlarged(faces[faceAt]!);

    const hoverR = rectOf((target.trigger ?? target.tile).getBoundingClientRect());
    // A window is open: the panel stands beside it, on it only where nothing else holds a whole card — the hovered
    // card's own window when it is in one; otherwise the one that is open
    // (`OPEN_WINDOW`). Never for a card in the viewer's own hand: that one
    // enlarges above the hand whatever is on screen (the operator, 2026-10-07:
    // "this type of hover expand should not be affected by whats on the screen").
    const inHand = target.card.closest('[data-zone="hand"][data-owner="you"]') !== null;
    const windowNow = (): Element | null => target.tile.closest(OPEN_WINDOW) ?? (inHand ? null : scope.querySelector(OPEN_WINDOW));
    const modal = windowNow();
    beside = modal;
    const hostR = rectOf(host.getBoundingClientRect());

    const el = document.createElement('div');
    el.className = 'inspect';
    el.dataset.inspect = '';
    // The test-id contract's own name for this element (wave 89, Settled 5/6):
    // the one expanded card view, however it was opened — hover, long-press, or
    // `openCardView`'s touch read-tap.
    el.dataset.testid = 'card-view';
    // A visual enlargement of content already in the accessibility tree; the
    // tile underneath stays the readable one. Not a dialog, not a status
    // UNLESS it carries an action row, which is real buttons a touch tap must
    // reach — see `.inspect__actions`'s own `pointer-events: auto` in
    // `inspect.css`; the enlargement itself stays inert either way.
    el.setAttribute('aria-hidden', 'true');
    // A press that reaches the panel itself — only portrait's full-screen sheet takes one
    // (`inspect.css`); elsewhere it is `pointer-events: none` but for its action row — is the view's
    // own scrim: it closes the view and goes no further. The table under the sheet never hears it,
    // so `../live/gestures/install.ts` does not read it as a stray press on empty table, which
    // cancels a cast parked waiting for its target.
    el.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      dismiss();
    });
    el.appendChild(clone);
    drawActions(el, target);
    // A card is a card's proportion at any width. Anything else — a chip, an avatar's column of
    // emblem chips — is as tall as its text: laid out at the preferred width and measured, placed by
    // that, and scaled down whole if it must shrink, so its text never re-wraps taller than measured.
    const isCard = target.tile.classList.contains('card');
    let tall = CARD_TALL;
    if (!isCard) {
      el.style.width = `${PREF_W}px`;
      el.style.visibility = 'hidden';
      host.appendChild(el);
      const measured = el.getBoundingClientRect().height;
      if (measured > 0) tall = measured / PREF_W;
    }
    const spot =
      modal !== null
        ? placeBesideModal(hoverR, windowRect(modal), hostR, zoomWidth(hostR, handRect(), tall), tall)
        : placeInspector(hoverR, hostR, handRect(), tall);
    el.style.left = `${spot.left - hostR.left}px`;
    el.style.top = `${spot.top - hostR.top}px`;
    if (isCard) {
      el.style.width = `${spot.width}px`;
    } else {
      if (spot.width < PREF_W) el.style.transform = `scale(${spot.width / PREF_W})`;
      el.style.visibility = '';
    }
    host.appendChild(el);
    panel = el;

    // A card can leave the DOM under an open preview (it died, the zone
    // emptied). Watch for that while open — and only while open.
    // And a window that opens or closes under it (a mana ring on the land's own press): the panel stands
    // beside what is open now.
    watcher = new MutationObserver(() => {
      if (current === null) return;
      if (!current.card.isConnected || current.trigger?.isConnected === false) {
        dismiss();
        return;
      }
      if (windowNow() === beside) return;
      const again = current;
      const touched = byTouch;
      dismiss();
      show(again);
      byTouch = touched;
    });
    watcher.observe(scope, { childList: true, subtree: true });
  }

  /** The wheel over an open panel with faces to turn: the next face down, or back up, and round. */
  function onWheel(event: WheelEvent): void {
    if (panel === null || faces.length < 2 || event.deltaY === 0) return;
    event.preventDefault();
    faceAt = (faceAt + (event.deltaY > 0 ? 1 : -1) + faces.length) % faces.length;
    panel.replaceChildren(enlarged(faces[faceAt]!));
  }

  /** A card's other faces, as its tile drew them (`CardTile`'s `data-faces`). */
  function otherFacesOf(tile: Element): Element[] {
    const key = tile.getAttribute('data-faces');
    if (key === null) return [];
    const drawn = scope.querySelector(`[data-faces-of="${key}"]`);
    return drawn === null ? [] : [...drawn.querySelectorAll('.card')];
  }

  function onPointerOver(event: PointerEvent): void {
    if (event.pointerType === 'touch' || byTouch || hoverOff()) return;
    // A held button is lane B's drag (or a selection): the pointer is spoken
    // for, and the arrow does not share the canvas with a preview.
    if (event.buttons !== 0) {
      dismiss();
      return;
    }
    if (inQuiet(event.target)) return;
    quiet = null;
    const target = inspectedCardFrom(event.target, root);
    if (target === null) {
      dismiss();
      return;
    }
    show(target);
  }

  function onPointerOut(event: PointerEvent): void {
    if (event.pointerType === 'touch') return;
    // Out of the quiet card — including out of the window, where no pointerover follows.
    if (inQuiet(event.target) && !inQuiet(event.relatedTarget)) quiet = null;
    if (current === null || byTouch) return;
    const zone = current.trigger ?? current.card;
    if (!(event.target instanceof Node) || !zone.contains(event.target)) return;
    const to = event.relatedTarget;
    if (to instanceof Node && zone.contains(to)) return;
    // Off the card — including out of the window entirely, where there is no
    // next element to pointerover. Usually the pointerover on the next
    // element got here first; this is the case where nothing follows.
    dismiss();
  }

  // The keyboard gets what the pointer gets: a card name in the log is a tab
  // stop, and focusing it shows the card the same way hovering it does.
  function onFocusIn(event: FocusEvent): void {
    // The press that put a log name's preview away also focuses it.
    if (inQuiet(event.target)) return;
    const target = inspectedCardFrom(event.target, root);
    if (target?.trigger !== undefined) show(target);
  }

  function onFocusOut(event: FocusEvent): void {
    if (event.target === quiet) quiet = null;
    if (current?.trigger !== undefined && event.target === current.trigger) dismiss();
  }

  function onPointerDown(event: PointerEvent): void {
    swallowClickIn = null;
    if (event.pointerType !== 'touch') {
      // A real mouse press is the one thing the mouse may do to a touch-opened panel: close it.
      if (byTouch) dismiss();
      else if (current !== null && event.target instanceof Node && (current.trigger ?? current.card).contains(event.target)) putAway();
      return;
    }
    cancelPress();
    const target = inspectedCardFrom(event.target, root);
    // A tap anywhere the game is not showing a card closes the preview — and
    // a second press on the card it enlarged toggles it off.
    if (target === null || (current !== null && current.card === target.card && current.trigger === target.trigger)) {
      dismiss();
      return;
    }
    pressAnchor = { x: event.clientX, y: event.clientY };
    pressing = target;
    pressTimer = setTimeout(() => {
      pressTimer = null;
      if (pressing === null || pressAnchor === null) return;
      const opened = pressing;
      const detail: CardLongPress = pressAnchor;
      pressing = null;
      pressAnchor = null;
      playRole('ui.inspect');
      show(opened);
      byTouch = true;
      swallowClickIn = opened.card;
      opened.card.dispatchEvent(new CustomEvent(CARD_LONG_PRESS, { bubbles: true, detail }));
    }, LONG_PRESS_MS);
  }

  function onPointerMove(event: PointerEvent): void {
    if (pressTimer === null || pressAnchor === null) return;
    if (pastSlop(pressAnchor, { x: event.clientX, y: event.clientY })) cancelPress();
  }

  /** The release that ends a long-press KEEPS the preview open; a tap elsewhere or Escape closes it. */
  function onPointerUpOrCancel(): void {
    cancelPress();
  }

  function onClickCapture(event: MouseEvent): void {
    if (swallowClickIn === null) return;
    const inCard = event.target instanceof Node && swallowClickIn.contains(event.target);
    swallowClickIn = null;
    if (!inCard) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onContextMenu(event: MouseEvent): void {
    // A mobile long-press also summons the platform's own menu; while this
    // long-press is ours, it does not get to. A desktop right-click is never
    // touched — `swallowClickIn` is only ever set by a touch long-press.
    if (swallowClickIn === null) return;
    if (event.target instanceof Node && swallowClickIn.contains(event.target)) event.preventDefault();
  }

  function onKeyDown(event: KeyboardEvent): void {
    // Dismiss and let the key go: a prompt that wants Escape still gets it.
    if (event.key === 'Escape' && panel !== null) putAway();
  }

  function cancelPress(): void {
    if (pressTimer !== null) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
    pressing = null;
    pressAnchor = null;
  }

  /**
   * `openCardView`'s own implementation: find the card's tile by id, exactly as a direct hover on it
   * would, and show it with the given actions. Always a fresh `show` — never the dedupe `show` itself
   * applies to a re-hover of the same card — because the caller may be handing back the SAME card with
   * a DIFFERENT action (Forge's offer moved on since the last tap).
   */
  function openOn(card: number | Element, actions: CardViewActions): boolean {
    let target: InspectTarget | null;
    if (typeof card === 'number') {
      const owner = scope.querySelector(`[data-card-id="${card}"]`);
      const tile = owner?.querySelector('.card') ?? null;
      target = owner === null || tile === null ? null : { card: owner, tile };
    } else {
      target = inspectedCardFrom(card.querySelector(`.card, [${ABILITY_CHIP}]`) ?? card, scope);
    }
    if (target === null) return false;
    cancelPress();
    dismiss();
    quiet = null;
    show({ ...target, actions });
    byTouch = true;
    return true;
  }

  const listeners: [string, EventListener, boolean][] = [
    ['pointerover', onPointerOver as EventListener, false],
    ['pointerout', onPointerOut as EventListener, false],
    ['focusin', onFocusIn as EventListener, false],
    ['focusout', onFocusOut as EventListener, false],
    ['pointerdown', onPointerDown as EventListener, false],
    ['pointermove', onPointerMove as EventListener, false],
    ['pointerup', onPointerUpOrCancel, false],
    ['pointercancel', onPointerUpOrCancel, false],
    ['click', onClickCapture as EventListener, true],
    ['contextmenu', onContextMenu as EventListener, false],
    ['keydown', onKeyDown as EventListener, false],
  ];
  for (const [type, listener, capture] of listeners) scope.addEventListener(type, listener, capture);
  // Not passive: the wheel that turns a face must not also scroll the page under it.
  scope.addEventListener('wheel', onWheel as EventListener, { passive: false });

  const dispose = (): void => {
    cancelPress();
    dismiss();
    for (const [type, listener, capture] of listeners) scope.removeEventListener(type, listener, capture);
    scope.removeEventListener('wheel', onWheel as EventListener);
    // Only clear the registry if nothing has re-mounted this root since:
    // a superseded instance's own (stale) dispose must stay a harmless no-op.
    if (activeMounts.get(root) === dispose) activeMounts.delete(root);
    if (activeApis.get(root) === api) activeApis.delete(root);
  };
  const api = { open: openOn, refresh: refreshActions };
  activeMounts.set(root, dispose);
  activeApis.set(root, api);
  return dispose;
}
