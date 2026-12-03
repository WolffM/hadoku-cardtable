/*
 * The player's arrangement, kept: every match's arrangement in memory, this seat's own slots mirrored
 * to `sessionStorage`, and the other seat's rows applied as they arrive. `Board` reads it on every
 * render and writes a drop into it; the gestures lane writes the hand's order (`commitHandMove`) and
 * holds a picked-up hand card's slot open (`holdHandSlot`); `live/arrangement-sync.ts` sends this
 * seat's battlefield rows to the other seat (`onOwnArrangement`) and applies theirs
 * (`applyTheirArrangement`), so each screen draws the other side as it was placed.
 *
 * It outlives a resync: a resync replaces the whole view (a new `seq`, every object again) and may
 * remount `Board`, but the store is keyed by the match and holds card ids, so a new view, a new mount
 * or both redraw the same arrangement. The hand shares the battlefield's slots (one key,
 * `<playerId>:hand`, piles of one) and never leaves this browser, because its order names hidden
 * cards. A write from outside a render wakes every mounted board (`wakeBoards`).
 */
import { flushSync } from 'react-dom';

import { viewerOf, type BoardView } from './board-view.ts';
import { NO_ARRANGEMENT, withHandMove, type Arrangement, type DropTarget } from './arrangement.ts';

/**
 * Every match's arrangement, in the browser and nowhere else — not on the
 * wire, not in the view, not in React state, because a resync may remount the
 * board and React state would go with it. Keyed by the match so two matches in
 * one session do not inherit each other's tidying.
 *
 * A RELOAD must not lose it, and this map
 * alone does, because it is JavaScript memory and a reload starts the page's
 * JavaScript over. `sessionStorage` (below) is the part of this that
 * survives a reload; this map stays the part every render reads, so nothing
 * downstream of `arrangedFor` has to know persistence exists at all.
 */
const ARRANGED = new Map<string, Arrangement>();

/**
 * Which match a view is: its title and its seats. The ids are SORTED, not in
 * the view's order — that order puts the viewer first, and a watcher's viewer
 * changes when it switches sides; a key that changed with it lost every arrangement when
 * the bottom side changed (2026-10-12).
 */
export function matchKey(view: BoardView): string {
  return `${view.title}|${[...view.players.map((p) => p.id)].sort((a, b) => a - b).join(',')}`;
}

/** Forget every match's arrangement. For a test that wants the default grouping. */
export function forgetArrangements(): void {
  ARRANGED.clear();
}

/*
 * ── the arrangement survives a reload ───────────────────────────────────
 *
 * The operator's own ledger item: *"the board arrangement is lost on
 * reload."* Kept PER TAB (`sessionStorage`, not `localStorage`) and keyed by
 * match AND seat: a reload of the same tab sees its own tidying back; a
 * different browser or a different seat does not, which is also why only this
 * viewer's own slots are ever written there (`seatSlice`).
 *
 * `sessionStorage` can throw on read or write — a private window, cleared
 * site data, a blocked third-party context (the same list `sound/mute.ts`
 * documents for `localStorage`) — so every access is inside a `try`/`catch`
 * that falls back to "nothing persisted": a blocked store costs a player
 * their tidying across a reload, never a blank board.
 */

const ARRANGED_SESSION_PREFIX = 'cardtable.play.arranged.v1:';

function arrangedSessionKey(key: string, viewerId: number): string {
  return `${ARRANGED_SESSION_PREFIX}${key}:${viewerId}`;
}

/** This seat's own slots of an arrangement — the only slice `sessionStorage` ever holds. */
function seatSlice(arrangement: Arrangement, viewerId: number): Arrangement {
  const prefix = `${viewerId}:`;
  const out: Record<string, readonly (readonly number[])[]> = {};
  for (const [k, v] of Object.entries(arrangement)) if (k.startsWith(prefix)) out[k] = v;
  return out;
}

/**
 * What `sessionStorage` says this match-and-seat's arrangement was, trusting
 * nothing about its shape — it is this tab's own past write, but a schema can
 * still move under it (`.v1`) and a hand-edited value is not impossible.
 * `null` for "nothing to restore", which is also the answer for anything that
 * fails to parse as the shape this file writes.
 */
function readArrangedSession(key: string, viewerId: number): Arrangement | null {
  let raw: string | null;
  try {
    raw = globalThis.sessionStorage?.getItem(arrangedSessionKey(key, viewerId)) ?? null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const prefix = `${viewerId}:`;
    const out: Record<string, readonly (readonly number[])[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      // Never trust a foreign seat's key, even inside this tab's own storage.
      if (!k.startsWith(prefix) || !Array.isArray(v)) continue;
      const piles: number[][] = [];
      for (const pile of v) {
        if (!Array.isArray(pile) || !pile.every((n) => typeof n === 'number')) continue;
        piles.push(pile);
      }
      out[k] = piles;
    }
    return out;
  } catch {
    return null;
  }
}

/** Best-effort write of this seat's own slice. Never throws, never blocks a drop. */
function writeArrangedSession(key: string, viewerId: number, arrangement: Arrangement): void {
  try {
    globalThis.sessionStorage?.setItem(arrangedSessionKey(key, viewerId), JSON.stringify(seatSlice(arrangement, viewerId)));
  } catch {
    // Nothing to do: the tidying holds for this page and is simply not
    // remembered across the next reload.
  }
}

/** The seat's battlefield rows alone — never its hand, whose order names hidden cards. */
function battlefieldRows(arrangement: Arrangement, playerId: number): Record<string, readonly (readonly number[])[]> {
  const out: Record<string, readonly (readonly number[])[]> = {};
  for (const [k, v] of Object.entries(seatSlice(arrangement, playerId))) {
    const slot = k.slice(`${playerId}:`.length);
    if (slot !== 'hand') out[slot] = v;
  }
  return out;
}

export type OwnArrangementListener = (change: { readonly matchKey: string; readonly playerId: number; readonly rows: Record<string, readonly (readonly number[])[]> }) => void;
const OWN_ARRANGEMENT_LISTENERS = new Set<OwnArrangementListener>();
/** Mounted boards, each woken to draw the store again. */
const MOUNTED_BOARDS = new Set<() => void>();

/** A mounted board's own redraw, woken by every write from outside it; returns the unmount. */
export function mountBoard(wake: () => void): () => void {
  MOUNTED_BOARDS.add(wake);
  return () => {
    MOUNTED_BOARDS.delete(wake);
  };
}

/** Every mounted board draws the store, the placements and the held hand slot again. */
export function wakeBoards(): void {
  for (const wake of MOUNTED_BOARDS) wake();
}

/**
 * The viewer's hand card picked up right now, and its height before it was: the hand holds its slot
 * open with an empty `<li data-hand-gap>` in front of it (`Zone`), so the cards after it do not
 * close up under the pointer while it is out of the grid. Written by the gestures lane
 * (`live/gestures/hand.ts`); a card the hand no longer has holds nothing.
 */
let HELD_HAND_SLOT: { readonly cardId: number; readonly height: number } | null = null;

export const heldHandSlot = (): { readonly cardId: number; readonly height: number } | null => HELD_HAND_SLOT;

export function holdHandSlot(slot: { cardId: number; height: number } | null, now = slot !== null): void {
  if (HELD_HAND_SLOT?.cardId === slot?.cardId && HELD_HAND_SLOT?.height === slot?.height) return;
  HELD_HAND_SLOT = slot;
  // `now`: drawn before the next frame, for a caller taking the card out of the row (or putting it
  // back) in the same task, or the cards after it close up for a frame and spring back. Never from
  // a React effect, where a synchronous render is refused.
  if (now) flushSync(wakeBoards);
  else wakeBoards();
}

/**
 * Told of every arrangement this seat makes of its own battlefield (its
 * rows, never its hand) — what `live/arrangement-sync.ts` sends to the other
 * seat, so their screen draws this side as it was placed.
 */
export function onOwnArrangement(listener: OwnArrangementListener): () => void {
  OWN_ARRANGEMENT_LISTENERS.add(listener);
  return () => {
    OWN_ARRANGEMENT_LISTENERS.delete(listener);
  };
}

/**
 * The OTHER seat's arrangement of their battlefield, into this tab's store
 * under their player id — `group()` reads it for any player, so their side
 * draws in their piles from the next frame. Replaces their rows wholesale (a
 * row they no longer name goes back to the view's order); never touches a
 * hand or any other player's rows. Every mounted board is woken.
 */
export function applyTheirArrangement(view: BoardView, playerId: number, rows: Record<string, readonly (readonly number[])[]>): void {
  const key = matchKey(view);
  const prefix = `${playerId}:`;
  const next: Record<string, readonly (readonly number[])[]> = {};
  // On the viewer's HYDRATED arrangement: a replay of theirs can arrive before this tab's board has
  // read its own rows back from `sessionStorage` (a reload), and a store written first would be
  // taken for the hydrated one — the viewer's own tidying lost.
  const base = arrangedFor(key, viewerOf(view)?.id);
  for (const [k, v] of Object.entries(base)) if (!k.startsWith(prefix) || k === `${prefix}hand`) next[k] = v;
  for (const [slot, piles] of Object.entries(rows)) if (slot !== 'hand') next[`${prefix}${slot}`] = piles;
  ARRANGED.set(key, next);
  wakeBoards();
}

/** Every write of this seat's own arrangement goes through here, so persistence cannot be forgotten at one call site. */
export function setArranged(key: string, viewerId: number, next: Arrangement): void {
  ARRANGED.set(key, next);
  writeArrangedSession(key, viewerId, next);
  const rows = battlefieldRows(next, viewerId);
  for (const listener of OWN_ARRANGEMENT_LISTENERS) listener({ matchKey: key, playerId: viewerId, rows });
}

/**
 * This match-and-seat's arrangement, hydrating `ARRANGED` from
 * `sessionStorage` the first time this TAB sees it (a real reload starts
 * `ARRANGED` empty; a resync-remount within the same tab does not, and the
 * `ARRANGED.get` below is what keeps that case free of a redundant parse).
 * With no viewer identified there is no seat's storage to key by, so the
 * in-memory store alone answers.
 */
export function arrangedFor(key: string, viewerId: number | undefined): Arrangement {
  const cached = ARRANGED.get(key);
  if (cached !== undefined || viewerId === undefined) return cached ?? NO_ARRANGEMENT;
  const restored = readArrangedSession(key, viewerId);
  if (restored === null) return NO_ARRANGEMENT;
  ARRANGED.set(key, restored);
  return restored;
}

/** A match's arrangement as drawn, written without persisting it: a placement folded into another seat's rows. */
export function storeArranged(key: string, next: Arrangement): void {
  ARRANGED.set(key, next);
}

/** The viewer of the live board, so `notePlayedTo` can key its placement by player. */
let LIVE_VIEWER_ID: number | null = null;
/** This render's own `matchKey(view)`, beside `LIVE_VIEWER_ID` for the same reason: `commitHandMove`'s seam into `ARRANGED` has no render of its own to read it from. */
let LIVE_MATCH_KEY: string | null = null;

/** What the live board's last render drew: its viewer (none for a spectator) and its match. */
export function setLiveBoard(viewerId: number | null, key: string): void {
  LIVE_VIEWER_ID = viewerId;
  LIVE_MATCH_KEY = key;
}

/** The live board's viewer, or null before a render or for a spectator. */
export const liveViewer = (): number | null => LIVE_VIEWER_ID;

/**
 * A hand reorder committed from OUTSIDE React — `live/gestures/hand.ts`'s own
 * seam into the arrangement store, the same shape `notePlayedTo` already uses
 * for a cast's landing spot: a dumb write into the module-level store, keyed
 * by the match and seat this render last saw (`LIVE_MATCH_KEY`/`LIVE_VIEWER_ID`,
 * refreshed every render beside each other), then every mounted board is woken.
 * A spectator, or a render that has not happened yet, has nothing to key by and
 * the call is a no-op.
 */
export function commitHandMove(orderedIds: readonly number[], cardId: number, target: DropTarget): void {
  if (LIVE_VIEWER_ID === null || LIVE_MATCH_KEY === null) return;
  const key = LIVE_MATCH_KEY;
  const viewerId = LIVE_VIEWER_ID;
  setArranged(key, viewerId, withHandMove(orderedIds, viewerId, arrangedFor(key, viewerId), cardId, target));
  wakeBoards();
}
