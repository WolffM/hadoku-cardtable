/*
 * Where a pointer is, as the wire carries it between the two boards, and where a point the other board
 * sent is drawn on this one: the board fraction (`spotOf`, `placeSpot`), the anchor to what BOTH boards
 * draw (`anchorOf`, `placeAnchor`), and what this seat's hands are doing, read off the gesture layer's
 * own marks (`handsOf`, `tailOf`, `arrangingOf`). Pure geometry over the board's DOM: `./presence.ts`
 * sends and draws with it, `./gestures/install.ts` reports a release point with `spotOf`.
 */

import type { PresenceAnchor, PresenceMessage, PresenceSpot } from '@hadoku/shared';
import { centre, type Point } from '@hadoku/ui-shell/motion';
import { hitAt, scopeOf } from '@hadoku/game-ui/dom.ts';
import { overlayOf } from './board-dom.ts';
import { CAST_LANDING_ATTR } from './gestures/cast.ts';

const ZONES = ['hand', 'battlefield', 'graveyard', 'exile', 'stack'] as const;
type Zone = (typeof ZONES)[number];
const isZone = (v: string | null): v is Zone => v !== null && (ZONES as readonly string[]).includes(v);

/** The board's own box: the overlay covers the canvas exactly. */
function boardBox(canvas: HTMLElement): DOMRect | null {
  return overlayOf(canvas)?.getBoundingClientRect() ?? null;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * A client point as the wire carries it: a fraction of the WHOLE board, plus
 * whichever zone it falls in as a hint — never a fraction of that zone's own
 * box, which is what used to drift at a seam once the two screens sized a
 * zone differently. Exported for the tests, which prove the mirror with real
 * rectangles.
 */
export function spotOf(canvas: HTMLElement, point: Point): PresenceSpot | null {
  const board = boardBox(canvas);
  if (board === null || board.width === 0 || board.height === 0) return null;
  let zone: Zone | null = null;
  for (const el of canvas.querySelectorAll<HTMLElement>('[data-zone]')) {
    const z = el.getAttribute('data-zone');
    if (!isZone(z)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (point.x < r.left || point.x > r.right || point.y < r.top || point.y > r.bottom) continue;
    zone = z;
    break;
  }
  return { zone, x: clamp01((point.x - board.left) / board.width), y: clamp01((point.y - board.top) / board.height) };
}

/**
 * What a point anchors to inside `frame`: on the battlefield its cards, each named by its id (public
 * there, and drawn by both boards wherever their own layouts put it); in any other zone its slots by
 * index, in the order both boards draw them — a hand's cards or backs.
 */
function slotsOf(frame: HTMLElement, battlefield: boolean): HTMLElement[] {
  return [...frame.querySelectorAll<HTMLElement>(battlefield ? 'li.board-card[data-card-id]' : 'li.board-card, li.card-back')];
}

const ANCHOR_ZONES = ['hand', 'battlefield', 'graveyard', 'exile'] as const;
type AnchorZone = (typeof ANCHOR_ZONES)[number];
const isAnchorZone = (z: string | null): z is AnchorZone => (ANCHOR_ZONES as readonly (string | null)[]).includes(z);
/** `p` is on the box `r`, which has a size: a zone or a row not drawn holds nothing. */
export const inside = (r: DOMRect, p: Point): boolean => r.width > 0 && r.height > 0 && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
const bounded = (v: number): number => Math.max(-50, Math.min(50, v));

/**
 * A client point, anchored to what BOTH boards draw (`@hadoku/shared`'s
 * "Positions are ANCHORED"): the zone it is in and whose; the NEAREST card
 * of the tier or lane under it (of the whole zone between them) — on the
 * battlefield by its id, elsewhere by its index — or, with none, that tier or
 * lane by name; and the offset in units of that card's box — past 0..1
 * between cards, so the other screen's cursor moves continuously instead of
 * snapping onto a card at its edge. Null outside every zone, and over a stack
 * card (placed by the board fraction itself), so the caller's board fraction
 * is all that is sent. Exported for the tests, which prove it against real
 * rectangles.
 */
export function anchorOf(canvas: HTMLElement, point: Point): PresenceAnchor | null {
  if (hitAt(scopeOf(canvas), point.x, point.y)?.closest('[data-placed-spell]')) return null;
  const zoneEl = [...canvas.querySelectorAll<HTMLElement>('[data-zone][data-owner]')].find(
    (el) => isAnchorZone(el.getAttribute('data-zone')) && inside(el.getBoundingClientRect(), point),
  );
  if (zoneEl === undefined) return null;
  const zone = zoneEl.getAttribute('data-zone') as AnchorZone;
  const battlefield = zone === 'battlefield';
  const rowEl = [...zoneEl.querySelectorAll<HTMLElement>('[data-tier], [data-board-row]')].find((el) => inside(el.getBoundingClientRect(), point)) ?? null;
  const row = rowEl === null ? null : (rowEl.getAttribute('data-tier') ?? rowEl.getAttribute('data-board-row'));
  const frame = rowEl ?? zoneEl;
  let nearest: HTMLElement | null = null;
  let item: number | null = null;
  let box = frame.getBoundingClientRect();
  let best = Infinity;
  slotsOf(frame, battlefield).forEach((el, i) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const dx = Math.max(r.left - point.x, 0, point.x - r.right);
    const dy = Math.max(r.top - point.y, 0, point.y - r.bottom);
    if (dx * dx + dy * dy < best) {
      best = dx * dx + dy * dy;
      nearest = el;
      item = i;
      box = r;
    }
  });
  if (box.width === 0 || box.height === 0) return null;
  const card = battlefield && nearest !== null ? Number((nearest as HTMLElement).getAttribute('data-card-id')) : null;
  return {
    zone,
    own: zoneEl.getAttribute('data-owner') === 'you',
    row: card === null && row !== null && /^[a-z]{1,16}$/.test(row) ? row : null,
    card,
    item: card === null ? item : null,
    x: bounded((point.x - box.left) / box.width),
    y: bounded((point.y - box.top) / box.height),
  };
}

/**
 * The anchor resolved on THIS board: the twin zone (the sender's own is this
 * board's "them"); in it the same card by id, wherever this board draws it,
 * or the same tier or lane and slot index; and the same offset in that box
 * with its height mirrored — the seats are drawn mirrored, so their card's
 * bottom edge is at the top here, and a pointer moving down their board moves
 * up this one everywhere, on a card or between cards alike. Kept inside the
 * twin zone (or row). Null when the twin is not drawn here (yet), so the
 * caller falls back to the board fraction.
 *
 * `mirrored: false` is a sender THIS board draws at the bottom, as itself (a watcher's board follows
 * the active player, and so does a replay's): their own zone is this board's "you", and nothing flips.
 */
export function placeAnchor(canvas: HTMLElement, anchor: PresenceAnchor, mirrored = true): Point | null {
  if (anchor === null) return null;
  const zoneEl = canvas.querySelector<HTMLElement>(`[data-zone="${anchor.zone}"][data-owner="${anchor.own === mirrored ? 'them' : 'you'}"]`);
  if (zoneEl === null) return null;
  const frame = anchor.row === null ? zoneEl : zoneEl.querySelector<HTMLElement>(`[data-tier="${anchor.row}"], [data-board-row="${anchor.row}"]`);
  if (frame === null) return null;
  const bounds = frame.getBoundingClientRect();
  const slot =
    anchor.card !== null
      ? frame.querySelector<HTMLElement>(`li.board-card[data-card-id="${anchor.card}"]`)
      : anchor.item === null
        ? frame
        : slotsOf(frame, anchor.zone === 'battlefield')[anchor.item];
  if (slot === undefined || slot === null) return null;
  const r = slot.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return null;
  return {
    x: Math.max(bounds.left, Math.min(bounds.right, r.left + anchor.x * r.width)),
    y: Math.max(bounds.top, Math.min(bounds.bottom, r.top + (mirrored ? 1 - anchor.y : anchor.y) * r.height)),
  };
}

/**
 * The other board's spot, placed on THIS board, in client coordinates: the
 * same fraction across (the columns run the same way on both boards), and the
 * fraction down mirrored — the sender's own side, at the bottom of their
 * board, is drawn at the TOP of this one (their opponent's place), and their
 * opponent's side, at their top, is drawn at this board's bottom (this seat's
 * own place). No zone's box scales it, on either side. `mirrored: false`, as
 * {@link placeAnchor}'s: a sender drawn at the bottom.
 */
export function placeSpot(canvas: HTMLElement, spot: PresenceSpot, mirrored = true): Point | null {
  const board = boardBox(canvas);
  if (board === null) return null;
  return { x: board.left + spot.x * board.width, y: board.top + (mirrored ? 1 - spot.y : spot.y) * board.height };
}

/** A point the other board sent: on the twin of what it is anchored to, or by the board fraction where it is anchored to nothing drawn here. */
export function placePoint(canvas: HTMLElement, spot: PresenceSpot, anchor: PresenceAnchor, mirrored: boolean): Point | null {
  return placeAnchor(canvas, anchor, mirrored) ?? placeSpot(canvas, spot, mirrored);
}

/**
 * The arrow's tail as the wire carries it: the board fraction, and the anchor the pointer gets too —
 * except a parked card's point, which the receiver places by the board fraction, as it does that
 * card's back (`placing.at`), so the tail leaves from the back it draws.
 */
export function tailOf(canvas: HTMLElement, hands: ReturnType<typeof handsOf>): Pick<PresenceMessage, 'from' | 'fromAnchor'> {
  if (hands.from === null) return { from: null, fromAnchor: null };
  return { from: spotOf(canvas, hands.from), fromAnchor: hands.parked === null ? anchorOf(canvas, hands.from) : null };
}

/**
 * A battlefield card of this seat's being rearranged (`Board.tsx`'s own drag:
 * the pressed card carries `data-arrange-dragging`, its ghost follows the
 * pointer), and where the ghost's centre is from the centre of the card's own
 * home box, in units of that box — what the other screen can place against
 * its own drawing of the card. Read, like everything else here, off the DOM
 * the gesture already draws.
 */
export function arrangingOf(canvas: HTMLElement): PresenceMessage['arranging'] {
  const li = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"] [data-arrange-dragging]');
  const ghost = canvas.querySelector<HTMLElement>('.board > [data-arrange-ghost]');
  const id = Number(li?.getAttribute('data-board-card') ?? li?.getAttribute('data-card-id'));
  if (li === null || ghost === null || !Number.isFinite(id)) return null;
  const g = ghost.getBoundingClientRect();
  const home = li.getBoundingClientRect();
  if (g.width === 0 || home.width === 0 || home.height === 0) return null;
  return {
    card: id,
    x: bounded((centre(g).x - centre(home).x) / home.width),
    y: bounded((centre(g).y - centre(home).y) / home.height),
  };
}

/**
 * What this seat's hands are doing, off the gesture layer's own marks — THREE
 * states, and the wire names each one outright, so a parked card never rides
 * the cursor on the other screen:
 *
 *   `held`   — `data-cast-lift="lifted"`: the card follows the pointer.
 *   `parked` — `"parked"` or `"carried"`: let go, waiting (a question, an X, a
 *              target, Forge's own frame), standing at its own box centre. NOT
 *              held: the pointer may go anywhere now — to the pop-up, across
 *              the table — and the card stays put, on both screens.
 *   neither  — nothing lifted, or a card on its way home (`"returning"`).
 *
 * `from` is the arrow's tail and nothing else: only while this seat is aiming
 * — the parked card's centre, or the targeter's own path start. The receiver
 * never derives where a back STANDS from it; `parked` carries that, as
 * `placing.at`, on every message for as long as the card is parked.
 */
export function handsOf(canvas: HTMLElement, aiming: boolean): { held: boolean; parked: Point | null; from: Point | null } {
  /*
   * `settleParkedIfResolved` (`gestures/install.ts`) sets `CAST_LANDING_ATTR` on the real card
   * the same frame it confirms a landing, but the ghost's `CAST_LIFT_ATTR` flips to `'returning'`
   * only on the NEXT frame (`landCastGhost`'s one-frame wait). A tick in that gap would send
   * `placing.at` once more for a card already landing — a second phantom on the other screen,
   * whose `lifted` check guards the same. Checked first, cheaply: never true outside that frame.
   */
  if (canvas.querySelector(`[${CAST_LANDING_ATTR}]`) !== null) return { held: false, parked: null, from: null };
  const standing = canvas.querySelector<HTMLElement>(
    '[data-cast-ghost][data-cast-lift="parked"], [data-cast-lift="parked"], [data-cast-lift="carried"]',
  );
  let parked: Point | null = null;
  if (standing !== null) {
    const p = standing.getBoundingClientRect();
    if (p.width > 0) parked = centre(p);
  }
  const held = standing === null && canvas.querySelector('[data-cast-lift="lifted"]') !== null;
  if (!aiming) return { held, parked, from: null };
  if (parked !== null) return { held, parked, from: parked };
  const tail = canvas.querySelector<SVGPathElement>('[data-testid="targeter"] path');
  const d = tail?.getAttribute('d') ?? null;
  const m = d === null ? null : /^M (-?[\d.]+) (-?[\d.]+)/.exec(d);
  if (m === null) return { held, parked, from: null };
  const board = boardBox(canvas);
  if (board === null) return { held, parked, from: null };
  return { held, parked, from: { x: board.left + Number(m[1]), y: board.top + Number(m[2]) } };
}
