/*
 * Dialogs the player can move — the operator, 2026-10-25: *"can we actually make all dialogs movable? within
 * reason"*, and *"ideally we remember where the user last moved the dialog and try to appear new dialogs there;
 * if the dialog needs extra space then we give it the default location"*.
 *
 * One mechanism for every floating dialog over the board: the question column's hosts (`.live__prompt`: every
 * ask, yes/no, decision, payment and waiting pop-up), an opened pile (`../PileView.tsx`) and the deck list
 * (`./own-deck.tsx`). Not the control box, the phase rail, the inspector or the settings popout: those have a
 * home the table is laid out around.
 *
 *   - **A press on the body or the header moves it**, once it has travelled `MOVE_SLOP_PX` — under that it is
 *     still a click. A press on anything that answers a press of its own (`OWN_PRESS`: a button, a field, a
 *     card, an ordering list's row) is left to it. One listener on the match's root, so a dialog needs no
 *     wiring of its own to be moved.
 *   - **It moves by `translate`**, never by `left`/`top` or a box of its own: the frame is out of flow already,
 *     and a transform moves nothing else on the table. The frame is what moves (a host, not just its sheet), so
 *     what measures the frame — the inspector standing beside an open window (`../inspect/index.ts`) — follows.
 *   - **It stays on the board**: its drawn box is held inside the match's own (`.live`) while it is dragged,
 *     when the window resizes and when the board does.
 *   - **A question opens centred across the board** (Draft Major #1: a question in the column right of centre
 *     was easy to miss): its drawn box, wherever the stylesheet lays its column out, is moved sideways until its
 *     middle is the board's, and held there as its sheet grows and as the board resizes, until the player moves
 *     it. Only across: its height is the column's, whose foot stays above this seat's hand. A pop-up staged
 *     under the card it targets stays under that card.
 *   - **A question never covers what the player must reach past it** (`KEEP_CLEAR`): a card on the stack, an
 *     open pile's view or the deck list, and a board card it offers. Where its place would cover one, it stands
 *     at the nearest place on the board that covers none (`clearOffset`). A card on the stack is kept clear of
 *     where it comes to rest (`restingBox`), not where its slide there has got to, so a question placed while
 *     it slides is not moved again when it arrives. A centred question is placed again whenever its sheet, the
 *     board, or any of those appears, goes or moves; one at the remembered spot is cleared once, as it opens,
 *     and then left where the player's habit put it. When no place on the board clears them all (a pile's view
 *     as big as the board), it stays at its place over them: it can still be answered, and moved.
 *   - **One spot is remembered**: the place the player last put a question, as a fraction of the board, in this
 *     browser (`SPOT_KEY`). Each question opens there if its drawn box fits there inside the board, and centred
 *     if it does not. A fresh match starts from it too: the spot is the player's habit, not the
 *     match's. An opened pile and the deck list are moved the same way, but they open beside what they show (a
 *     pile's view is sized to the room beside the pile), so they neither read the spot nor write it.
 *   - **A dialog this side asks can open at the press** that asked it (`pointerAt`, `offsetToPoint`): the
 *     board's pointer as it last pressed or moved, the box centred on it (just above it for a finger) and
 *     held on the board.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { pastSlop } from '@hadoku/game-ui/input.ts';
import { perFrame, settlingFrame } from '@hadoku/ui-shell/motion';

import { usePortraitLayout } from '../portrait.ts';
import { restingBox } from './placed.ts';

import './dock.css';

/**
 * Whether the open question offers cards in the viewer's own hand (`LiveBoard.tsx` provides it from
 * Forge's selectables). In portrait the dock then stands on the hand instead of over it (`dock.css`).
 */
export const OffersHandContext = createContext(false);

/** The one place a question was last put: the top-left of its drawn box, as fractions of the board's width and height. */
export interface DialogSpot {
  readonly x: number;
  readonly y: number;
}

export const SPOT_KEY = 'cardtable:dialog-spot';

/** How far a press travels before it is a move rather than a click, in px. */
export const MOVE_SLOP_PX = 4;

/** The gap a moved dialog keeps from the board's edge, in px. */
const EDGE_PX = 4;

/** A question's host: what opens at the remembered spot and writes it. */
const QUESTION = '.live__prompt';

/** Every frame a press can move. */
export const MOVABLE_DIALOG = `${QUESTION}, [data-testid="pile-view"], #own-deck`;

/** What answers a press of its own inside a dialog, so a press there is never a move. */
const OWN_PRESS =
  'button, input, select, textarea, a, label, summary, [role="button"], [role="checkbox"], [role="radio"], [role="slider"], [role="option"], [data-card-id], [data-board-card], [data-dragging], [draggable="true"]';

/** Set on a frame while it stands anywhere but where the stylesheet draws it. */
const MOVED_ATTR = 'data-moved';

/**
 * Set on a question whose place is the board's centre, and kept there: no spot, and the player has not moved it.
 * It stands centred, or at the nearest place clear of `KEEP_CLEAR` when centred would cover something.
 */
const CENTRED_ATTR = 'data-centred';

/** What a question never stands over, besides the board cards it offers: a card on the stack (not one already leaving it) and an open window. */
const KEEP_CLEAR = '[data-placed-spell]:not([data-placed-leaving]), [data-testid="pile-view"], #own-deck';

/** What, appearing, going, moving or leaving the stack, changes what a centred question keeps clear of. */
const CLEAR_CHANGES = '[data-placed-spell], [data-testid="pile-view"], #own-deck';

/** The board cards each open question offers (`QuestionHost`'s `keepClearOf`), read again each time it is placed. */
const offers = new WeakMap<HTMLElement, readonly number[]>();

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The remembered spot, or null: none yet, or storage that throws or holds something else. */
export function readSpot(storage: Pick<Storage, 'getItem'> | null = safeStorage()): DialogSpot | null {
  try {
    const raw = storage?.getItem(SPOT_KEY);
    if (raw == null) return null;
    const spot = JSON.parse(raw) as Partial<DialogSpot>;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
    return ok(spot.x) && ok(spot.y) ? { x: spot.x, y: spot.y } : null;
  } catch {
    return null;
  }
}

/** Remember `spot`. Storage that throws (a private window, a full quota) keeps nothing, and the move still stands. */
export function writeSpot(spot: DialogSpot, storage: Pick<Storage, 'setItem'> | null = safeStorage()): boolean {
  try {
    storage?.setItem(SPOT_KEY, JSON.stringify(spot));
    return storage !== null;
  } catch {
    return false;
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The offset that keeps `drawn` (a box at offset zero) inside `board`, nearest to `want`. A box wider or taller
 * than the board keeps its top-left corner on the board.
 */
export function clampOffset(want: { x: number; y: number }, drawn: Box, board: Box, edge = EDGE_PX): { x: number; y: number } {
  const axis = (d: number, lo: number, hi: number, boardLo: number, boardHi: number): number => {
    const min = boardLo + edge - lo;
    const max = boardHi - edge - hi;
    return max < min ? min : Math.min(max, Math.max(min, d));
  };
  return { x: axis(want.x, drawn.left, drawn.right, board.left, board.right), y: axis(want.y, drawn.top, drawn.bottom, board.top, board.bottom) };
}

/**
 * The offset that opens `drawn` (a box at offset zero) at a press: centred on `point`, or — with `above` set,
 * for a finger, which would cover a box centred under it — centred across it with its bottom `above` px over
 * it. Held on `board` by `clampOffset`.
 */
export function offsetToPoint(point: { x: number; y: number }, drawn: Box, board: Box, above: number | null = null, edge = EDGE_PX): { x: number; y: number } {
  const x = point.x - (drawn.left + drawn.right) / 2;
  const y = above === null ? point.y - (drawn.top + drawn.bottom) / 2 : point.y - above - drawn.bottom;
  return clampOffset({ x, y }, drawn, board, edge);
}

/** The offset that centres `drawn` (a box at offset zero) across `board`, held on it across. Only across: its height is the stylesheet's. */
export function offsetToCentre(drawn: Box, board: Box, edge = EDGE_PX): { x: number; y: number } {
  return { x: clampOffset({ x: (board.left + board.right - drawn.left - drawn.right) / 2, y: 0 }, drawn, board, edge).x, y: 0 };
}

/**
 * The offset that puts `drawn` (a box at offset zero) at `spot` on `board`, or null when it does not fit there
 * whole: it needs more room than that spot allows, so it opens centred instead.
 */
export function offsetToSpot(spot: DialogSpot, drawn: Box, board: Box, edge = EDGE_PX): { x: number; y: number } | null {
  const left = board.left + spot.x * (board.right - board.left);
  const top = board.top + spot.y * (board.bottom - board.top);
  const fits = left + (drawn.right - drawn.left) <= board.right - edge + 0.5 && top + (drawn.bottom - drawn.top) <= board.bottom - edge + 0.5;
  return fits ? { x: left - drawn.left, y: top - drawn.top } : null;
}

/**
 * The offset nearest `want` that keeps `drawn` (a box at offset zero) on `board` and off every box in `clear`,
 * or `want` itself when it covers none — a question must never be drawn over a card it offers, a card on the
 * stack or an open window (`KEEP_CLEAR`), or the player presses the dialog where they meant the card. Tried
 * beside each box to clear, on all four sides, nearest first; when none fits, `want` (the player can still
 * answer in the dialog, and move it).
 */
export function clearOffset(want: { x: number; y: number }, drawn: Box, board: Box, clear: readonly Box[], edge = EDGE_PX): { x: number; y: number } {
  const at = (o: { x: number; y: number }): Box => ({ left: drawn.left + o.x, top: drawn.top + o.y, right: drawn.right + o.x, bottom: drawn.bottom + o.y });
  const covers = (b: Box): boolean => clear.some((c) => b.left < c.right && c.left < b.right && b.top < c.bottom && c.top < b.bottom);
  const onBoard = (b: Box): boolean => b.left >= board.left + edge - 0.5 && b.right <= board.right - edge + 0.5 && b.top >= board.top + edge - 0.5 && b.bottom <= board.bottom - edge + 0.5;
  if (!covers(at(want))) return want;
  const w = drawn.right - drawn.left;
  const h = drawn.bottom - drawn.top;
  const candidates: { x: number; y: number }[] = [];
  for (const c of clear) {
    const x = { left: c.left - edge - w - drawn.left, right: c.right + edge - drawn.left };
    const y = { above: c.top - edge - h - drawn.top, below: c.bottom + edge - drawn.top };
    candidates.push({ x: x.left, y: want.y }, { x: x.right, y: want.y }, { x: want.x, y: y.above }, { x: want.x, y: y.below });
  }
  const fits = candidates.map((o) => clampOffset(o, drawn, board, edge)).filter((o) => onBoard(at(o)) && !covers(at(o)));
  if (fits.length === 0) return want;
  const far = (o: { x: number; y: number }): number => Math.hypot(o.x - want.x, o.y - want.y);
  return fits.reduce((best, o) => (far(o) < far(best) ? o : best));
}

/** The spot a box drawn at `drawn` stands at on `board`. */
export function spotOf(drawn: Box, board: Box): DialogSpot {
  const frac = (n: number) => Math.min(1, Math.max(0, n));
  return { x: frac((drawn.left - board.left) / (board.right - board.left)), y: frac((drawn.top - board.top) / (board.bottom - board.top)) };
}

/**
 * What `frame` keeps clear of on `board`, in client px: the board cards it offers, every card on the stack (where it
 * comes to rest) and every open window.
 */
function clearBoxes(frame: HTMLElement, board: HTMLElement): Box[] {
  const offered = (offers.get(frame) ?? []).map((id) => board.querySelector<HTMLElement>(`[data-board-card="${id}"]`));
  return [...offered, ...board.querySelectorAll<HTMLElement>(KEEP_CLEAR)].flatMap((el) => {
    if (el === null || frame.contains(el)) return [];
    const r = (el.hasAttribute('data-placed-spell') ? restingBox(el) : null) ?? el.getBoundingClientRect();
    return r.right <= r.left || r.bottom <= r.top ? [] : [{ left: r.left, top: r.top, right: r.right, bottom: r.bottom }];
  });
}

/** The frame's current offset: what `translate` holds, in px. */
function offsetOf(frame: HTMLElement): { x: number; y: number } {
  const [x = '0', y = '0'] = frame.style.translate.split(/\s+/);
  return { x: Number.parseFloat(x) || 0, y: Number.parseFloat(y) || 0 };
}

function setOffset(frame: HTMLElement, at: { x: number; y: number } | null): void {
  if (at === null || (Math.abs(at.x) < 0.5 && Math.abs(at.y) < 0.5)) {
    frame.style.removeProperty('translate');
    frame.removeAttribute(MOVED_ATTR);
    return;
  }
  frame.style.translate = `${Math.round(at.x)}px ${Math.round(at.y)}px`;
  frame.setAttribute(MOVED_ATTR, '');
}

/**
 * What the player sees of a frame, in client px: a question's host is a pointer-transparent column around its
 * sheet, so the box that is drawn is its children's; any other frame is its own box.
 */
function drawnBox(frame: HTMLElement): Box | null {
  const parts = frame.matches(QUESTION) ? Array.from(frame.children, (c) => c.getBoundingClientRect()) : [frame.getBoundingClientRect()];
  const seen = parts.filter((r) => r.width > 0 && r.height > 0);
  if (seen.length === 0) return null;
  return {
    left: Math.min(...seen.map((r) => r.left)),
    top: Math.min(...seen.map((r) => r.top)),
    right: Math.max(...seen.map((r) => r.right)),
    bottom: Math.max(...seen.map((r) => r.bottom)),
  };
}

/** `box` with the frame's current offset taken out: where the stylesheet draws it. */
function atRest(box: Box, by: { x: number; y: number }): Box {
  return { left: box.left - by.x, top: box.top - by.y, right: box.right - by.x, bottom: box.bottom - by.y };
}

function boardOf(frame: Element): HTMLElement | null {
  return frame.closest<HTMLElement>('.live');
}

/**
 * Hold a moved frame on the board, and a centred question centred and clear of `KEEP_CLEAR`, as they are drawn
 * now. A frame where the stylesheet draws it reads nothing: every box read here lays the page out.
 */
function keepOnBoard(frame: HTMLElement): void {
  keepOnBoardRead(frame)?.();
}

/** {@link keepOnBoard}'s reads, returning its write: null when it writes nothing. */
function keepOnBoardRead(frame: HTMLElement): (() => void) | null {
  const centred = frame.hasAttribute(CENTRED_ATTR);
  if (!centred && !frame.hasAttribute(MOVED_ATTR)) return null;
  const board = boardOf(frame);
  const drawn = drawnBox(frame);
  if (board === null || drawn === null) return null;
  const by = offsetOf(frame);
  const rest = atRest(drawn, by);
  const room = board.getBoundingClientRect();
  const at = centred ? clearOffset(offsetToCentre(rest, room), rest, room, clearBoxes(frame, board)) : clampOffset(by, rest, room);
  return () => setOffset(frame, at);
}

/**
 * Open a question at the remembered spot when it fits there, centred when it does not, and in either case clear
 * of `KEEP_CLEAR` and of the board cards it offers. False while its sheet has no size yet (a prompt that lays
 * itself out after its first commit), so the caller tries again once it has one: measured empty, every question
 * would fit anywhere.
 */
function openAtSpot(frame: HTMLElement, keepClearOf: readonly number[] = []): boolean {
  offers.set(frame, keepClearOf);
  // Its default box read where it is drawn now, less its offset: every read before the one write.
  const seen = drawnBox(frame);
  const boardEl = seen === null ? null : boardOf(frame);
  if (seen === null || boardEl === null) {
    setOffset(frame, null);
    frame.removeAttribute(CENTRED_ATTR);
    return seen !== null;
  }
  const drawn = atRest(seen, offsetOf(frame));
  const board = boardEl.getBoundingClientRect();
  const spot = readSpot();
  const atSpot = spot === null ? null : offsetToSpot(spot, drawn, board);
  setOffset(frame, clearOffset(atSpot ?? offsetToCentre(drawn, board), drawn, board, clearBoxes(frame, boardEl)));
  frame.toggleAttribute(CENTRED_ATTR, atSpot === null);
  return true;
}

/** The top of a question's drawn element where the stylesheet draws it: a moved question leaves the stack where it was. */
export function restingTop(el: Element): number {
  const frame = el.closest<HTMLElement>(QUESTION);
  return el.getBoundingClientRect().top - (frame === null ? 0 : offsetOf(frame).y);
}

/*
 * ── wave 89 §C: the decision dock (Settled 6) ───────────────────────────────────────────────────────
 *
 * In portrait every question's host — `QuestionHost` below, the one mechanism for all fourteen asks, the
 * selection pop-up, the payment window, the bar decision and the waits — stops floating over the board and
 * docks over the hand, above the action bar, instead: `dock.css` repositions `.live__prompt` under
 * `:root[data-layout="portrait"]`, each rule written specific enough to outrank every one of `live.css`'s
 * own `.live__prompt` variants, so nothing here is edited there (the blast-radius table's own rule).
 *
 * `data-mode` (`dock`/`full`/`min`) is the only thing a rule in `dock.css` reads — never which prompt is
 * open (RULES "no hardcoded fixes", Settled 6's own wording). The expand control exists only while the
 * docked sheet is actually clipping something: `hasOverflow` walks the host's own descendants with no
 * prompt-shape knowledge in it at all, so a sheet nobody has imagined yet needs nothing taught to it either.
 *
 * `usePortraitLayout` is lane A's own (`../portrait.ts`) — this file used to carry a second,
 * `MutationObserver`-based copy of the same idea and was told to drop it once A's landed, so this is
 * the one place in the tree that reads the switch besides `Board.tsx` itself.
 */

/** A decision's three sizes (Settled 6): docked over the hand, full for a search that cannot fit docked, or shrunk to a pill. */
export type DockMode = 'dock' | 'full' | 'min';

/** How far a swipe on the dock's handle travels before it changes the mode, in px (the approved prototype's own threshold). */
const SWIPE_SLOP_PX = 30;

/**
 * Whether the docked sheet holds more than it shows: the host itself, or any scroller inside it
 * (`overflow-y: auto | scroll`) with more to scroll to. A generic probe, not a prompt-shape special case:
 * it walks every descendant rather than knowing `.prompt__body` from `.confirm`'s own flat body apart, so
 * the rule that decides "does this one need the expand button" never learns a prompt's method. An
 * element that clips on purpose (`overflow: hidden` — a card tile's own face and caption) is not
 * something more room would reveal, so it never asks for the expand.
 */
function hasOverflow(root: HTMLElement): boolean {
  if (root.scrollHeight > root.clientHeight + 1) return true;
  for (const el of root.querySelectorAll('*')) {
    if (el.scrollHeight > el.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

/**
 * The pill's own label: whatever the sheet inside is already saying (its title or its message), read
 * rather than invented — the lane adds no words of its own (RULES "no explanatory UI text").
 */
function dockLabel(root: HTMLElement): string {
  const said = root.querySelector('.prompt__title, .confirm__message');
  const text = said?.textContent?.trim().replace(/\s+/g, ' ');
  return text === undefined || text === '' ? 'Decision' : text;
}

/**
 * The dock's own state: which of the three sizes it is drawn at, and whether its sheet currently overflows
 * the docked height — measured, per Settled 6, with a `ResizeObserver` on the host itself, re-run only
 * while docked (a sheet already grown to `full` or shrunk to `min` is not what the measurement asks about).
 * A fresh host (almost always a fresh mount for a new question — see `QuestionHost`'s own header) starts docked.
 */
function useDock(frameRef: RefObject<HTMLDivElement | null>, active: boolean): { mode: DockMode; overflow: boolean; label: string; setMode: (mode: DockMode) => void } {
  const [mode, setMode] = useState<DockMode>('dock');
  const [overflow, setOverflow] = useState(false);
  const [label, setLabel] = useState('Decision');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // Whether this host's first measurement has happened yet: a sheet that already overflows the
  // moment it opens (Scapeshift's library search) opens `full` outright, with no visible flash of the
  // docked size first — see `measure` below. A sheet that only grows PAST the docked height later
  // (after the player has already started with it docked) gets the expand control instead: snapping it
  // to full under a finger already mid-pick would be the surprise, not the help.
  const settled = useRef(false);
  useLayoutEffect(() => {
    settled.current = false;
  }, [active]);
  useLayoutEffect(() => {
    // Read fresh here, never from a value captured at render time: the ref is only attached once this
    // render commits, after the function component itself already ran with the previous (or no) node.
    const frame = frameRef.current;
    if (active && mode === 'min' && frame !== null) setLabel(dockLabel(frame));
  }, [active, mode, frameRef]);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!active || frame === null) return undefined;
    const measure = (): void => {
      if (modeRef.current !== 'dock') return;
      const over = hasOverflow(frame);
      if (over && !settled.current) {
        settled.current = true;
        setMode('full');
        return;
      }
      settled.current = true;
      setOverflow(over);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const grown = new ResizeObserver(measure);
    const watch = (): void => {
      grown.disconnect();
      grown.observe(frame);
      for (const child of frame.children) grown.observe(child);
    };
    watch();
    // A sheet that mounts after the host (a prompt behind its own boundary) is watched once it is there.
    const added =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(() => {
            watch();
            measure();
          });
    added?.observe(frame, { childList: true, subtree: true });
    return () => {
      grown.disconnect();
      added?.disconnect();
    };
  }, [active, frameRef]);
  return { mode, overflow, label, setMode };
}

/**
 * The dock's handle: the strip a swipe moves it by (drawn as nothing), and its own controls — expand (only while `overflow`
 * says the docked sheet is clipping something), shrink back from full, and minimize to a pill. The swipe
 * mirrors the approved prototype exactly: up grows to full (only when that is allowed), down steps the
 * dock down one size at a time (full → dock → min), and the "–" button jumps straight to the pill.
 */
function DockHandle({ mode, overflow, onFull, onDock, onMin }: { mode: DockMode; overflow: boolean; onFull: () => void; onDock: () => void; onMin: () => void }) {
  const from = useRef<{ y: number; id: number } | null>(null);
  // Window-level, like `installDialogMover`'s own drag: a swipe that drifts past the handle's own 40px
  // strip (easy, on a phone) must still end the gesture.
  useEffect(() => {
    const onUp = (event: PointerEvent): void => {
      if (from.current === null || event.pointerId !== from.current.id) return;
      const dy = event.clientY - from.current.y;
      from.current = null;
      if (dy < -SWIPE_SLOP_PX) {
        if (mode === 'full' || overflow) onFull();
      } else if (dy > SWIPE_SLOP_PX) {
        if (mode === 'full') onDock();
        else onMin();
      }
    };
    const onCancel = (): void => {
      from.current = null;
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [mode, overflow, onFull, onDock, onMin]);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.target instanceof Element && event.target.closest('button') !== null) return;
    from.current = { y: event.clientY, id: event.pointerId };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // jsdom (unit tests) and a pointer the browser no longer tracks both lack this — the window
      // listener above still gets the `pointerup` either way.
    }
  };
  return (
    <div className="dock__handle" data-testid="decision-dock-handle" onPointerDown={onPointerDown}>
      <span className="dock__controls">
        {mode === 'dock' && overflow && (
          <button type="button" className="dock__ctl" data-testid="decision-expand" aria-label="Expand" onClick={onFull} />
        )}
        {mode === 'full' && <button type="button" className="dock__ctl dock__ctl-shrink" aria-label="Shrink" onClick={onDock} />}
        <button type="button" className="dock__ctl dock__ctl-min" data-testid="decision-minimize" aria-label="Minimize" onClick={onMin} />
      </span>
    </div>
  );
}

/**
 * A question's host, in the question column: `live.css`'s `.live__prompt`. On a desktop or landscape table
 * it opens at the remembered spot, or centred, and holds itself on the board as its sheet grows. `spot="staged"` (the
 * pop-up under a card staged for its target) opens where the stylesheet draws it whatever is remembered, since it belongs
 * under that card; the host opens afresh whenever `spot` changes.
 *
 * In portrait (Settled 6) it docks instead — see the module section above — and the remembered-spot
 * mechanism does not apply at all: a dock has one place, not a habit to remember.
 */
export function QuestionHost({
  spot,
  keepClearOf,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { spot?: string; keepClearOf?: readonly number[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const clearKey = keepClearOf === undefined ? '' : [...keepClearOf].sort((a, b) => a - b).join(',');
  const portrait = usePortraitLayout();
  useLayoutEffect(() => {
    const frame = ref.current;
    if (frame === null) return undefined;
    if (portrait || spot === 'staged') {
      setOffset(frame, null);
      frame.removeAttribute(CENTRED_ATTR);
      return undefined;
    }
    const clear = clearKey === '' ? [] : clearKey.split(',').map(Number);
    let opened = openAtSpot(frame, clear);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const grown = new ResizeObserver(() => {
      if (opened) keepOnBoard(frame);
      else opened = openAtSpot(frame, clear);
    });
    const watch = (): void => {
      for (const child of frame.children) grown.observe(child);
    };
    watch();
    // A sheet that mounts after the host (a prompt behind its own boundary) is watched once it is there.
    const added = new MutationObserver(watch);
    added.observe(frame, { childList: true });
    return () => {
      grown.disconnect();
      added.disconnect();
    };
  }, [spot, clearKey, portrait]);
  const { mode, overflow, label, setMode } = useDock(ref, portrait);
  const offersHand = useContext(OffersHandContext);
  /*
   * Portrait's `keepClearOf`: the dock stands on the bottom edge unless it covers a board card it offers
   * there and the top edge, under the band, covers none. Where both edges cover some (a choice on each
   * side), it stays at the bottom, over the viewer's own side: the sheet's tiles still offer every card.
   * Decided once per question, at the bottom edge, where every dock first draws.
   */
  const [edge, setEdge] = useState<'bottom' | 'top'>('bottom');
  useLayoutEffect(() => {
    setEdge('bottom');
  }, [clearKey]);
  useLayoutEffect(() => {
    const frame = ref.current;
    const dock = frame?.parentElement;
    if (!portrait || clearKey === '' || edge !== 'bottom' || mode !== 'dock' || frame === null || dock === null || dock === undefined) return;
    const board = boardOf(frame);
    const at = dock.getBoundingClientRect();
    // At the top it would stand under the band and its phase line, as tall as it is now.
    const under = Math.max(board?.querySelector('.portrait-hud')?.getBoundingClientRect().bottom ?? 0, document.querySelector('[data-testid="live-phases"]')?.getBoundingClientRect().bottom ?? 0);
    const choices = clearKey.split(',').flatMap((id) => {
      const r = board?.querySelector(`[data-board-card="${id}"]`)?.getBoundingClientRect();
      return r === undefined || r.height === 0 ? [] : [r];
    });
    const covers = (top: number, bottom: number): number => choices.filter((r) => r.bottom > top && r.top < bottom).length;
    if (covers(at.top, at.bottom) > 0 && covers(under, under + at.height) === 0) setEdge('top');
  });
  if (!portrait) {
    return (
      <div ref={ref} className="live__prompt" {...rest}>
        {children}
      </div>
    );
  }
  return (
    // The wrapper carries the Test-ID contract's own identity (`decision-dock`, `data-mode`); the host
    // inside keeps the testid its OWN caller gave it, unchanged — `pick-drawn` (`LiveBoard.tsx`) and
    // every existing reader of `live-decision-host`/`live-selection-host`/… still finds it. Only this
    // wrapper is portrait-only: the desktop return above never grows one.
    <div
      className="dock"
      data-testid="decision-dock"
      data-mode={mode}
      data-clear={offersHand ? 'hand' : undefined}
      data-edge={edge === 'top' ? 'top' : undefined}
      // How many controls stand on the sheet's first row (`dock.css` keeps that row clear of them).
      style={{ '--dock-ctl-n': 1 + (mode === 'full' || (mode === 'dock' && overflow) ? 1 : 0) } as CSSProperties}
    >
      <div ref={ref} className="live__prompt" {...rest}>
        {mode !== 'min' && (
          <DockHandle mode={mode} overflow={overflow} onFull={() => setMode('full')} onDock={() => setMode('dock')} onMin={() => setMode('min')} />
        )}
        {children}
        {mode === 'min' && (
          <button type="button" className="dock__pill" data-testid="decision-pill" onClick={() => setMode('dock')}>
            <span>{label}</span>
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Let the player move every dialog drawn inside `root` (the match's `.live`). Returns the uninstall.
 */
/** Where a press was, in client px, and whether a finger (or a pen) made it: a hand covers what is under it. */
export interface PressPoint {
  readonly x: number;
  readonly y: number;
  readonly finger: boolean;
}

/** Each board's pointer, as it last pressed or moved over it. */
const pointers = new WeakMap<Element, PressPoint>();

/**
 * Where the pointer last pressed or moved on the board `el` stands on, or null when it has not yet: what a
 * dialog this side opens opens at. A press's own `pointerdown` comes before its click, so a dialog a click
 * opens reads that press; one a key opens reads where the pointer rests.
 */
export function pointerAt(el: Element): PressPoint | null {
  const board = boardOf(el);
  return board === null ? null : (pointers.get(board) ?? null);
}

export function installDialogMover(root: HTMLElement): () => void {
  const seen = (event: PointerEvent): void => {
    pointers.set(root, { x: event.clientX, y: event.clientY, finger: event.pointerType === 'touch' || event.pointerType === 'pen' });
  };
  let press: { frame: HTMLElement; id: number; from: { x: number; y: number }; by: { x: number; y: number }; rest: Box; moved: boolean } | null = null;

  const replaceCentred = (): void => {
    for (const frame of root.querySelectorAll<HTMLElement>(`[${CENTRED_ATTR}]`)) keepOnBoard(frame);
  };
  /*
   * What the observer below sees changed is placed again in the next frame's read phase, with every other
   * reader's one layout, not a layout of its own after each commit's writes (placed cards, departures, a
   * commit's own markup): before that frame is painted, so it is drawn where it was. Writes the frame made
   * itself are read at once, since the next frame would place it a frame late.
   */
  const centredSoon = perFrame(() => {
    const writes = Array.from(root.querySelectorAll<HTMLElement>(`[${CENTRED_ATTR}]`), keepOnBoardRead);
    return () => {
      for (const write of writes) write?.();
    };
  });
  const replaceCentredSoon = (): void => (settlingFrame() ? replaceCentred() : centredSoon.soon());

  /*
   * What a centred question keeps clear of appeared, went, left the stack or moved (`placed.ts` moves a card by its
   * style). Not while one is held: a card on the stack under the player's hand (`data-placed-held`) or a window
   * being dragged here is placed again once it is let go.
   */
  const isClearChange = (node: Node): boolean => node instanceof Element && (node.matches(CLEAR_CHANGES) || node.querySelector(CLEAR_CHANGES) !== null);
  const clearChanged = new MutationObserver((records) => {
    if (press?.moved === true) return;
    const changed = records.some((r) =>
      r.type === 'attributes'
        ? r.target instanceof Element && r.target.matches(CLEAR_CHANGES) && !(r.attributeName === 'style' && r.target.hasAttribute('data-placed-held'))
        : [...r.addedNodes, ...r.removedNodes].some(isClearChange),
    );
    if (changed) replaceCentredSoon();
  });
  clearChanged.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'data-placed-leaving', 'data-placed-held'] });

  const onDown = (event: PointerEvent): void => {
    if (event.button !== 0 || event.defaultPrevented || !(event.target instanceof Element)) return;
    const frame = event.target.closest<HTMLElement>(MOVABLE_DIALOG);
    if (frame === null || !root.contains(frame)) return;
    // In portrait a question's host docks (Settled 6); its own handle swipes it between sizes, and a
    // free drag would only fight that. A pile's view and the deck list still drag — portrait has no
    // other place for either of them yet.
    if (frame.matches(QUESTION) && document.documentElement.dataset.layout === 'portrait') return;
    const own = event.target.closest(OWN_PRESS);
    if (own !== null && frame.contains(own)) return;
    // A press on a scrollbar scrolls.
    const t = event.target;
    if (t instanceof HTMLElement && t.clientWidth > 0 && event.offsetX > t.clientWidth) return;
    const drawn = drawnBox(frame);
    if (drawn === null) return;
    const by = offsetOf(frame);
    press = { frame, id: event.pointerId, from: { x: event.clientX, y: event.clientY }, by, rest: atRest(drawn, by), moved: false };
  };

  const onMove = (event: PointerEvent): void => {
    if (press === null || event.pointerId !== press.id) return;
    const dx = event.clientX - press.from.x;
    const dy = event.clientY - press.from.y;
    if (!press.moved) {
      if (!pastSlop(press.from, { x: event.clientX, y: event.clientY }, MOVE_SLOP_PX)) return;
      press.moved = true;
      press.frame.setAttribute('data-moving', '');
      press.frame.removeAttribute(CENTRED_ATTR);
      try {
        press.frame.setPointerCapture(event.pointerId);
      } catch {
        // A pointer the browser no longer tracks: the window listeners still follow it.
      }
    }
    event.preventDefault();
    setOffset(press.frame, clampOffset({ x: press.by.x + dx, y: press.by.y + dy }, press.rest, root.getBoundingClientRect()));
  };

  const onUp = (event: PointerEvent): void => {
    if (press === null || event.pointerId !== press.id) return;
    const { frame, moved } = press;
    press = null;
    frame.removeAttribute('data-moving');
    if (!moved) return;
    const drawn = drawnBox(frame);
    if (frame.matches(QUESTION) && drawn !== null) writeSpot(spotOf(drawn, root.getBoundingClientRect()));
    // A pile's view or the deck list put down somewhere else: a centred question keeps clear of where it now is.
    else replaceCentred();
  };

  // A press on text already selected would start the browser's own drag of it, which cancels the pointer.
  const onDragStart = (event: DragEvent): void => {
    if (press !== null) event.preventDefault();
  };

  const reclamp = (): void => {
    for (const frame of root.querySelectorAll<HTMLElement>(`[${MOVED_ATTR}], [${CENTRED_ATTR}]`)) keepOnBoard(frame);
  };

  root.addEventListener('pointerdown', seen, { capture: true, passive: true });
  root.addEventListener('pointermove', seen, { passive: true });
  root.addEventListener('pointerdown', onDown);
  root.addEventListener('dragstart', onDragStart);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reclamp);
  resized?.observe(root);
  return () => {
    root.removeEventListener('pointerdown', seen, { capture: true });
    root.removeEventListener('pointermove', seen);
    pointers.delete(root);
    root.removeEventListener('pointerdown', onDown);
    root.removeEventListener('dragstart', onDragStart);
    clearChanged.disconnect();
    centredSoon.cancel();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    resized?.disconnect();
  };
}
