/*
 * Where a card about to arrive goes: the placement each seat's play reserves on its battlefield, the
 * placement scaffold and the snap bar a lifted card draws, and the cast the gestures lane carries off
 * the stack. Written from outside React (the gestures lane, `live/presence.ts`) and read by `Board`,
 * which every write wakes (`arrangement-store.ts`'s `wakeBoards`).
 */
import { documentScope } from '@hadoku/game-ui/dom.ts';

import { BOARD_ROWS, SINGLE_ROWS, typeRow, type ArrangeSlot, type BoardRow, type DropTarget } from './arrangement.ts';
import { liveViewer, wakeBoards } from './arrangement-store.ts';
import { cardWidthIn } from './card-size.ts';
import { LEAVING_GAP_ATTR, placeOver } from './live/departures.ts';
import { PLACEMENT_WAIT_MS } from './motion.ts';
import { snapTo, virtualColumns, withColumnsToWidth, type SlotGeometry, type Snap } from './snap.ts';

/** The columns of a row's list a card can be in: its piles and its gaps, never a scaffold column. */
const REAL_COLUMNS = ':scope > li.board-card, :scope > li.zone__gap:not([data-virtual])';
/** Every slot of the viewer's own seat a card can be put in. */
const VIEWER_SLOTS = '.seat[data-viewer] [data-arrange-slot]';

// ── A cast the gestures lane is carrying: its spell stands off the stack ────

/**
 * The card whose own spell the stack does not draw for now, or null.
 *
 * The operator, on dragging a creature out of the hand: *"i dont think we need
 * the stack to appear at all if the opponent doesn't take priority. we can skip
 * the confidant being on the stack."* While the gestures lane holds a played
 * permanent at its release point, that card IS the spell as far as the caster
 * is concerned, and drawing it a second time as a stack thumbnail is the flash
 * they were describing. The gestures lane decides when that stops being true
 * (the opponent is taking their time, something else joined the stack, Forge
 * asks a question) and calls this with null; `Board` only draws what it says.
 *
 * Module-level and written from outside React for the same reason
 * `notePlayedTo` is, but unlike a pending placement this one has to WAKE a
 * mounted `Board` — the stand-in ends on the gestures lane's own clock, with
 * no Forge frame to ride — so it is a store `Board` subscribes to.
 */
let carriedCastId: number | null = null;
const carriedCastListeners = new Set<() => void>();

export function carryCastOffStack(cardId: number | null): void {
  if (carriedCastId === cardId) return;
  carriedCastId = cardId;
  for (const listener of carriedCastListeners) listener();
}

export const readCarriedCast = (): number | null => carriedCastId;

export function subscribeCarriedCast(listener: () => void): () => void {
  carriedCastListeners.add(listener);
  return () => carriedCastListeners.delete(listener);
}

// ── a cast's drop point, remembered until the permanent arrives ─────────

/**
 * A cast's intended battlefield slot, remembered by the card's own (stable)
 * id until Forge actually plays it: the seam with the gestures lane's cast
 * gesture, which otherwise has nowhere to record "where you dropped it" (no
 * hand card is ever `CardOnBoard`'s `data-arrange-card`, because
 * dragging it out of hand is how it is PLAYED). Module-level like the
 * arrangement store: a resync may remount `Board` and a cast in
 * flight must outlive that exactly the same way a rearrange does. Every
 * placement made or given up wakes the mounted boards, so the row draws its
 * gap at once rather than at Forge's reply.
 *
 * Where a card about to arrive on a player's battlefield goes — reserved from
 * the moment it was let go, for EITHER side, and always for the card let go:
 * the viewer's own from `notePlayedTo`, the other seat's from the act's own
 * `forge:placement` (`expectPlacement`). While one waits, the row
 * draws a real gap at that column (`data-expected`), the stand-in — the face
 * for its owner, the back for the opponent — glides into it, and the arrival
 * is drawn in that gap: the same on both screens, by construction.
 */
export interface PendingPlacement {
  readonly cardId: number;
  /** Never `'hand'` — a cast lands on the battlefield by definition; see `notePlayedTo`. */
  readonly slot: BoardRow;
  readonly target: DropTarget;
  readonly expiresAt: number;
}
/** By player id: one card in flight per player at a time, which is what a hand can do. */
const PENDING_PLACEMENTS = new Map<number, PendingPlacement>();

/** The placement waiting for a player, expired or not: `Board` draws its gap and folds it in when the card arrives. */
export const pendingFor = (playerId: number): PendingPlacement | undefined => PENDING_PLACEMENTS.get(playerId);

/** Forget every pending placement. For a test that wants a clean slate, the same reason `forgetArrangements` exists. */
export function forgetPendingPlacements(): void {
  PENDING_PLACEMENTS.clear();
  for (const timer of EXPIRES.values()) clearTimeout(timer);
  EXPIRES.clear();
}

/** By player id: the wake due when that player's placement runs out. */
const EXPIRES = new Map<number, ReturnType<typeof setTimeout>>();

/**
 * Every mounted board draws again once `playerId`'s placement has run out, so its gap closes then and not at
 * whatever next draws the board. Renewed in the meantime, it waits for the new end.
 */
function wakeAtExpiry(playerId: number): void {
  clearTimeout(EXPIRES.get(playerId));
  EXPIRES.delete(playerId);
  const p = PENDING_PLACEMENTS.get(playerId);
  if (p === undefined) return;
  const timer = setTimeout(
    () => {
      EXPIRES.delete(playerId);
      const now = PENDING_PLACEMENTS.get(playerId);
      if (now === undefined) return;
      if (now.expiresAt >= Date.now()) wakeAtExpiry(playerId);
      else wakeBoards();
    },
    Math.max(0, p.expiresAt - Date.now()) + 1,
  );
  EXPIRES.set(playerId, timer);
}

/**
 * A battlefield row's column pitch — a card's width plus the gap after it —
 * read off any two neighbouring columns on the same battlefield, or one card
 * and the row's own gap. Null with no card drawn on that battlefield at all.
 */
function columnPitch(slotEl: HTMLElement): number | null {
  const field = slotEl.closest<HTMLElement>('[data-zone="battlefield"]');
  if (field === null) return null;
  // Two neighbouring columns measure the pitch exactly; one card and the list's own gap only estimate it.
  // No card at all (the first permanent of the game): a probe column, laid out by the grid's own
  // `grid-auto-columns`, is the width — otherwise the pitch is unknown, the column is 0, and the
  // first played card lands at the row's left whatever the release (a regression).
  let estimate: number | null = null;
  let lists = 0;
  for (const list of field.querySelectorAll<HTMLElement>('.zone__cards')) {
    lists += 1;
    const items = list.querySelectorAll<HTMLElement>(REAL_COLUMNS);
    if (items.length >= 2) {
      const a = items[0]!.getBoundingClientRect();
      const b = items[1]!.getBoundingClientRect();
      if (b.left > a.left) return b.left - a.left;
    }
    if (items.length === 1 && estimate === null) {
      const a = items[0]!.getBoundingClientRect();
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      if (a.width > 0) estimate = a.width + gap;
    }
  }
  if (estimate === null && lists > 0) {
    const list = field.querySelector<HTMLElement>('.zone__cards')!;
    const width = cardWidthIn(list);
    const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
    if (width !== null) estimate = width + gap;
  }
  return estimate;
}

/**
 * Every slot of the viewer's seat under `root`, read straight from the live DOM — all zones, so the snap can tell which
 * one the pointer is really over. `root` is the board for an arrange drag, the page for a cast's release
 * (`notePlayedTo`/`previewPlayedTo`), which is not an arrange gesture and has no board of its own to read it from.
 */
export function viewerGeometry(root: ParentNode): SlotGeometry[] {
  return [...root.querySelectorAll<HTMLElement>(VIEWER_SLOTS)].map((el) => {
    const piles = [...(cardsOf(el)?.querySelectorAll<HTMLElement>(REAL_COLUMNS) ?? [])].map((li) => ({
      id: li.classList.contains('zone__gap') ? null : Number(li.dataset.cardId),
      box: li.getBoundingClientRect(),
      size: li.dataset.pileSize === undefined ? 1 : Number(li.dataset.pileSize),
    }));
    return withColumnsToWidth({ slot: el.getAttribute('data-arrange-slot') as ArrangeSlot, box: el.getBoundingClientRect(), piles, step: columnPitch(el) });
  });
}

/**
 * The seam with the gestures lane's cast gesture (`live/gestures/cast.ts`):
 * where a cast's release said the resulting permanent should land. Called
 * exactly once per cast, at the release — before Forge has replied, so the
 * card is not on the battlefield yet. `placementAt` reads the column: the slot
 * under `point` on the viewer's own battlefield, else — `point` null, a release
 * anywhere else, or one that hits no slot — the next free space of the row
 * `typeLine` goes to. Without a type line either, it records nothing.
 *
 * `cardId` is the HAND card's own id, which IS the battlefield id it
 * arrives/sits under: Forge's `TrackableObject.id` is `final` and no code
 * path on a zone change reconstructs a `Card` (only token CREATION does, and
 * a token is never cast from a hand) — checked against
 * `forge/forge-game/src/main/java/forge/trackable/TrackableObject.java` and
 * the zone-change paths, not assumed.
 */
export function notePlayedTo(cardId: number, point: { x: number; y: number } | null, typeLine: string | null = null): void {
  const at = placementAt(point, typeLine);
  const viewerId = liveViewer();
  if (at !== null && viewerId !== null) expectPlacement(viewerId, at.slot, at.target, cardId);
}

/**
 * The column a release at `point` (client coordinates, over the viewer's own battlefield) means, or — with
 * `point` null, or a point that hits no slot — the next free space of the row a `typeLine` card goes to.
 * The operator, 2026-10-28: "if they release it in an invalid location, just have the card land in the next
 * avaliable board space."
 */
export function placementAt(point: { x: number; y: number } | null, typeLine: string | null = null): { slot: BoardRow; target: DropTarget } | null {
  const snap = point === null ? null : snapTo(viewerGeometry(documentScope()), point.x, point.y);
  // A cast lands ON THE BATTLEFIELD by definition — 'hand' is in the same
  // geometry list (the hand is arrangeable too) but is never a meaningful
  // target for "where a newly played permanent goes".
  if (snap !== null && snap.slot !== 'hand') return { slot: snap.slot, target: snap.target };
  return typeLine === null ? null : nextFreeSpace(typeLine);
}

/**
 * Where `group()` puts an arrival nobody placed — the first free column of its row, else the row's end —
 * read off the viewer's rows as drawn, so the act can carry it and both screens glide to the same column.
 * Null when the board draws no arrangeable rows.
 */
function nextFreeSpace(typeLine: string): { slot: BoardRow; target: DropTarget } | null {
  const rows = [...documentScope().querySelectorAll<HTMLElement>(`.board ${VIEWER_SLOTS}`)];
  const type = typeRow(typeLine);
  const slot: BoardRow = rows.some((el) => el.getAttribute('data-arrange-slot') === 'front') ? (type === 'lands' ? 'back' : 'front') : type;
  const row = rows.find((el) => el.getAttribute('data-arrange-slot') === slot);
  if (row === undefined) return null;
  const columns = [...(cardsOf(row)?.querySelectorAll<HTMLElement>(REAL_COLUMNS) ?? [])];
  // A gap the player left; never one a leaving card keeps, or one already reserved for another card.
  const free = columns.findIndex((li) => li.matches(`.zone__gap:not([data-expected]):not([${LEAVING_GAP_ATTR}])`));
  return { slot, target: free === -1 ? { kind: 'end' } : { kind: 'at', column: free } };
}

/**
 * A seat let `cardId` go at this column of its battlefield (this screen's own
 * release, `notePlayedTo`, or the other seat's act's `forge:placement`): that
 * card is placed there when it arrives, and the row shows the gap until it does.
 */
export function expectPlacement(playerId: number, slot: string, target: DropTarget, cardId: number): void {
  if (!([...BOARD_ROWS, ...SINGLE_ROWS] as readonly string[]).includes(slot)) return;
  PENDING_PLACEMENTS.set(playerId, { cardId, slot: slot as BoardRow, target, expiresAt: Date.now() + PLACEMENT_WAIT_MS });
  wakeAtExpiry(playerId);
  wakeBoards();
}

/** Their card `cardId` is still parked on their screen (a target, a payment): its column keeps waiting — see `PLACEMENT_WAIT_MS`. */
export function renewPlacement(playerId: number, cardId: number): void {
  const p = PENDING_PLACEMENTS.get(playerId);
  if (p !== undefined && p.cardId === cardId && p.expiresAt >= Date.now()) PENDING_PLACEMENTS.set(playerId, { ...p, expiresAt: Date.now() + PLACEMENT_WAIT_MS });
}

/** The placement waiting for `cardId`, whoever's it is, waits `PLACEMENT_WAIT_MS` from now: false when none does. */
export function holdPlacementOf(cardId: number): boolean {
  const now = Date.now();
  for (const [playerId, p] of PENDING_PLACEMENTS) {
    if (p.cardId !== cardId || p.expiresAt < now) continue;
    PENDING_PLACEMENTS.set(playerId, { ...p, expiresAt: now + PLACEMENT_WAIT_MS });
    return true;
  }
  return false;
}

/** The ends of a play that leave nothing to arrive in the column its release reserved. */
const ENDS_WITHOUT_CARD = [
  // Home to the hand: a cancel, a park Forge never answered, a question about the card itself, Forge giving it back.
  'cancel',
  'floated-unanswered',
  'offered',
  'settled',
  'home',
  // Countered into a graveyard.
  'elsewhere',
  // The other seat's clocks giving up on it.
  'grace',
  'timeout',
  // The game ended before it arrived.
  'game-over',
] as const;
/** The ends that leave the column waiting: the card took it, or the play only moved on — onto the stack, behind the seat's next cast, off a screen that went away. */
type EndWithCardStillComing = 'landed' | 'drawn' | 'spell' | 'placement' | 'next-play' | 'disposed' | 'dispose';
/** How a play of a permanent stops being followed — the viewer's own park (`gestures/install.ts`) or the other seat's wait (`live/presence.ts`). */
export type PlayEnd = (typeof ENDS_WITHOUT_CARD)[number] | EndWithCardStillComing;
const WITHOUT_CARD: ReadonlySet<PlayEnd> = new Set(ENDS_WITHOUT_CARD);

/**
 * Either seat's play of `cardId` ended `how`. One that ended without its card gives up its column and the row
 * closes the gap; any other keeps it waiting until the card arrives or the clock runs out.
 */
export function endPlacement(playerId: number, cardId: number, how: PlayEnd): void {
  if (WITHOUT_CARD.has(how) && PENDING_PLACEMENTS.get(playerId)?.cardId === cardId) dropPlacement(playerId);
}

/** `playerId`'s placement stops waiting, and every mounted row redraws without its gap. */
export function dropPlacement(playerId: number): void {
  PENDING_PLACEMENTS.delete(playerId);
  wakeAtExpiry(playerId);
  wakeBoards();
}

/**
 * The card this screen's own play lands itself (`live/gestures/install.ts`'s park, ended `'landed'`), for as long
 * as the board has not yet seen it arrive: the board's own arrivals (`live/numbers.ts`) leave it to that
 * landing. A pending placement (above) says the same for a while; this outlives
 * it, as the park does, however long the card sat on the stack.
 */
let ownLanding: number | null = null;

/** This screen's play now lands `id` itself (null: none does). */
export function claimOwnLanding(id: number | null): void {
  ownLanding = id;
}

/** True, once, when this screen's own play lands `id` itself: the board is drawing the view that brings it. */
function takeOwnLanding(id: number): boolean {
  if (ownLanding !== id) return false;
  ownLanding = null;
  return true;
}

/**
 * A card whose arrival a seat's play draws itself (`live/gestures/cast.ts`'s `landCastGhost`): a placement
 * still waiting for it — this screen's own release or the other seat's echo — or this screen's own play
 * landing it after its placement stopped waiting. `live/numbers.ts` draws every other arrival.
 */
export function landingDrawnByPlay(cardId: number): boolean {
  const own = takeOwnLanding(cardId);
  const now = Date.now();
  return own || [...PENDING_PLACEMENTS.values()].some((p) => p.cardId === cardId && p.expiresAt >= now);
}

/** The placement waiting for a player, if one is (tests, and the stand-ins' clean-up). */
export function pendingPlacementFor(playerId: number): { cardId: number; slot: BoardRow; target: DropTarget } | null {
  const p = PENDING_PLACEMENTS.get(playerId);
  return p === undefined || p.expiresAt < Date.now() ? null : { cardId: p.cardId, slot: p.slot, target: p.target };
}

/** The board a root holds (or is): the gestures layer's canvas sits around it, an arrange-drag's root is it. */
function boardIn(root: ParentNode): HTMLElement | null {
  return root instanceof HTMLElement && root.matches('.board') ? root : root.querySelector<HTMLElement>('.board');
}

/** The `<ul>` of cards a slot element holds (a tier is its own list, a lane holds one). */
function cardsOf(slotEl: HTMLElement): HTMLElement | null {
  return slotEl.matches('.zone__cards') ? slotEl : slotEl.querySelector<HTMLElement>(':scope > .zone__cards');
}

/**
 * The placement scaffold — the one thing drawn while a card the viewer moves could land on their
 * battlefield, a rearrange and a permanent carried out of the hand alike: every column of every one of
 * the VIEWER's rows (`zones.css`, `[data-placing]`) — the gaps a row holds, and one empty column for each
 * more that fits the row whole. The other seat's rows are never part of it: no card of theirs is ours to
 * place. Idempotent, so a gesture may call it on every move.
 */
export function showPlacementColumns(root: ParentNode): void {
  const board = boardIn(root);
  if (board === null || board.hasAttribute('data-placing')) return;
  board.setAttribute('data-placing', '');
  for (const el of board.querySelectorAll<HTMLElement>('.seat[data-viewer] [data-zone="battlefield"] [data-arrange-slot]')) {
    const list = cardsOf(el);
    if (list === null) continue;
    const items = list.querySelectorAll<HTMLElement>(':scope > li.board-card, :scope > li.zone__gap');
    const last = items.length === 0 ? null : items[items.length - 1]!.getBoundingClientRect().right;
    const box = list.getBoundingClientRect();
    const style = getComputedStyle(list);
    const row = { left: box.left + (Number.parseFloat(style.paddingLeft) || 0), right: box.right - (Number.parseFloat(style.paddingRight) || 0) };
    const n = virtualColumns(row, last, items.length, cardWidthIn(list), Number.parseFloat(style.columnGap) || 0);
    for (let i = 0; i < n; i += 1) {
      const li = document.createElement('li');
      li.className = 'zone__gap';
      li.setAttribute('data-gap', '');
      li.setAttribute('data-virtual', '');
      li.setAttribute('aria-hidden', 'true');
      list.append(li);
    }
  }
}

/** The scaffold off again: a release, a cancel, or the carried card back over the hand. */
export function clearPlacementColumns(root: ParentNode): void {
  const board = boardIn(root);
  if (board === null) return;
  board.removeAttribute('data-placing');
  for (const li of board.querySelectorAll('li.zone__gap[data-virtual]')) li.remove();
}

/**
 * The column a snap lands in, as drawn: the gap or scaffold column it fills (`at`, and `end` where the
 * row has room past its last card), else the card it goes before or onto.
 */
function snapColumn(board: HTMLElement, snap: Snap): Element | null {
  const slotEl = [...board.querySelectorAll<HTMLElement>(VIEWER_SLOTS)].find((el) => el.getAttribute('data-arrange-slot') === snap.slot);
  const list = slotEl === undefined ? null : cardsOf(slotEl);
  if (list !== null && snap.target.kind === 'at') return list.querySelectorAll(':scope > li.board-card, :scope > li.zone__gap')[snap.target.column] ?? null;
  const past = list !== null && snap.target.kind === 'end' ? list.querySelector(':scope > li.zone__gap[data-virtual]') : null;
  if (past !== null) return past;
  return snap.card === null ? null : board.querySelector(`.seat[data-viewer] li.board-card[data-card-id="${snap.card}"]`);
}

/**
 * Where a release would land, drawn: the indicator bar at the snap and its column marked
 * (`data-arrange-target`); `null` hides both. Returns what it marked, for the next call to clear.
 */
export function drawSnap(board: HTMLElement, bar: HTMLElement, snap: Snap | null, marked: readonly Element[]): Element[] {
  for (const el of marked) el.removeAttribute('data-arrange-target');
  if (snap === null || snap.slot === 'hand') {
    bar.setAttribute('hidden', '');
    return [];
  }
  const box = board.getBoundingClientRect();
  bar.removeAttribute('hidden');
  bar.setAttribute('data-arrange-kind', snap.kind);
  bar.setAttribute('data-arrange-slot', snap.slot);
  placeOver(bar, snap.bar, box, { sized: true });
  const column = snapColumn(board, snap);
  if (column === null) return [];
  column.setAttribute('data-arrange-target', snap.kind);
  return [column];
}

/**
 * The cast gesture's half of the placement preview (`live/gestures/install.ts`): call on every pointer
 * move while a castable card is lifted over the battlefield; `null` clears it (release, Escape, leaving
 * the battlefield). The same indicator bar and column mark an arrange-drag draws (`drawSnap`), on the
 * scaffold the gesture put up (`showPlacementColumns`, via `cast.ts`'s drop cues). The bar is created
 * once and reused, and re-parented if `Board` itself remounted since the last call.
 */
let previewEl: HTMLElement | null = null;
let previewMarked: Element[] = [];
export function previewPlayedTo(point: { x: number; y: number } | null): void {
  const board = documentScope().querySelector<HTMLElement>('.board');
  if (board === null) return;
  if (previewEl === null) {
    previewEl = document.createElement('div');
    previewEl.setAttribute('data-arrange-indicator', '');
    previewEl.setAttribute('aria-hidden', 'true');
    previewEl.setAttribute('hidden', '');
  }
  if (!board.contains(previewEl)) board.append(previewEl);
  previewMarked = drawSnap(board, previewEl, point === null ? null : snapTo(viewerGeometry(documentScope()), point.x, point.y), previewMarked);
}
