/**
 * The board's unit-test kit, shared by `Board.test.ts`, `board-arrange.test.ts` and `card-badges.test.ts`:
 * `useBoardTest()` cleans up after every case, `renderBoard` draws the committed fixture's board, `layOut`,
 * `pointFor` and `dragCard` drive a drag in jsdom, `spyInteraction` records what the board answers, and the
 * board's and the card's sheets are read once, in the order `Board.tsx` imports them.
 */

import { afterEach, vi } from 'vitest';
import { stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';
import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';

import { DELTA_TYPE } from '@hadoku/forge-wire';

import { readSheet } from '@hadoku/game-ui/css-source.testing.ts';

import { artFrom, withServerArt } from './art.testing.ts';
import { toBoardView } from './adapter.ts';
import type { BoardView } from './board-view.ts';
import { Board } from './Board.tsx';
import type { BoardLayout } from './arrangement.ts';
import { forgetArrangements } from './arrangement-store.ts';
import type { BoardInteraction } from './interaction.ts';
import { boardFromFixture, loadPackets, PLAY_FIXTURES } from './fixtures.ts';
import { foldPackets, type WireState } from './fold.ts';
import { PAGE_CSS } from '../page-css.testing.ts';

/** Each case starts from a fresh board: call once at a test file's top level. */
export function useBoardTest(): void {
  afterEach(() => {
    cleanup();
    // The arrangement outlives a mount on purpose (it has to survive a resync),
    // so each test starts from the default grouping.
    forgetArrangements();
    // T10 (wave 36): the arrangement is now ALSO in `sessionStorage`, keyed by
    // match and seat — and the fixture's match key is the SAME string across
    // most of this file's tests, so a drag in one test would otherwise
    // rehydrate into the next one the moment it calls `ARRANGED.get` through
    // `sessionStorage` rather than starting from nothing. `forgetArrangements`
    // alone (in-memory only) is what the T10 reload test below depends on NOT
    // also clearing storage mid-test; this is the per-test boundary instead.
    sessionStorage.clear();
  });
}

export const fixture = PLAY_FIXTURES[0]!;

/**
 * Item 11: `Board`'s own default is `single` (the operator's new default,
 * un-bucketed). This FILE's default stays `type-separated`, on purpose — the
 * overwhelming majority of the suite below was written against, and still
 * pins, the four-lane alternate's markup (`data-board-row`, its lanes, its
 * per-row arithmetic), and that markup is not deleted — item 11 says it
 * "survives as the ALTERNATE" and "several tests pin its markup." Passing
 * `boardLayout` explicitly here keeps every one of those tests exercising
 * exactly the alternate they always did, without threading the prop through
 * a few hundred individual call sites. The real DEFAULT — what a caller gets
 * with NO `boardLayout` prop at all — is asserted separately, directly
 * against `<Board view={...} />` with nothing else, in "item 11 — one board by
 * default" below.
 */
export function renderBoard(
  view: BoardView = boardFromFixture(fixture),
  interaction?: BoardInteraction,
  boardLayout: BoardLayout = 'type-separated',
) {
  const utils = render(createElement(Board, { view, interaction, boardLayout }));
  const seat = (id: number) => utils.container.querySelector<HTMLElement>(`[data-testid="player"][data-player-id="${id}"]`)!;
  const zone = (id: number, name: string) => seat(id).querySelector<HTMLElement>(`[data-zone="${name}"]`)!;
  const cardNames = (el: HTMLElement) => [...el.querySelectorAll('.card__name')].map((n) => n.textContent);
  /** A battlefield row, by the name `Board.tsx` puts in `data-board-row`. Alternate-layout only. */
  const row = (id: number, name: string) => zone(id, 'battlefield').querySelector<HTMLElement>(`[data-board-row="${name}"]`)!;
  /** The ids a row draws, in the order it draws them. Alternate-layout only. */
  const rowIds = (id: number, name: string) =>
    [...row(id, name).querySelectorAll<HTMLElement>('.board-card')].map((c) => Number(c.dataset.cardId));
  return { ...utils, view, seat, zone, cardNames, row, rowIds };
}

/* ── the pointer drag, driven in jsdom (wave 32 Q4b) ──────────────────── */

/**
 * jsdom lays nothing out, and the drag snaps by geometry, so a test that drags
 * has to give the board one. `layOut` stamps a fake `getBoundingClientRect` on the
 * viewer's slots (stacked 200px apart, each 1000 × 100) and on the base card of
 * every pile in them (60 × 84, 70px apart), which is all `Board.tsx` reads.
 * `dragCard` then drives the whole gesture the way a pointer does — press, a move
 * past the slop, a move to the target, release — so what is asserted is what the
 * board does with real pointer events, not a call into its internals.
 */
const CARD_W = 60;

const CARD_H = 84;

export function layOut(container: HTMLElement): void {
  const slots = [...container.querySelectorAll<HTMLElement>('.seat[data-viewer] [data-arrange-slot]')];
  slots.forEach((slot, i) => {
    const top = i * 200;
    stubBox(slot, { left: 0, top, width: 1000, height: 100 });
    const list = slot.matches('.zone__cards') ? slot : slot.querySelector<HTMLElement>(':scope > .zone__cards')!;
    // Every column, a gap (Z8) as much as a card: 70px of pitch.
    [...list.querySelectorAll(':scope > li.board-card, :scope > li.zone__gap')].forEach((li, j) => stubBox(li, { left: 10 + j * 70, top: top + 8, width: CARD_W, height: CARD_H }));
  });
}

/** Where to let go: a place on a card (`top` / `bottom` third, left half = `before`, right half = `after`), a whole slot, or a bare point. */
type DragTo =
  | { card: number; at: 'before' | 'after' | 'top' | 'bottom' }
  | { slot: string }
  | { point: { x: number; y: number } };

function pointFor(container: HTMLElement, to: DragTo): { x: number; y: number } {
  if ('point' in to) return to.point;
  if ('slot' in to) {
    // The row's END: just past its last card (within one column's pitch — further right is a column of its own, Z8), or the start of an empty row.
    const slot = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-arrange-slot="${to.slot}"]`)!;
    const box = slot.getBoundingClientRect();
    const last = [...slot.querySelectorAll<HTMLElement>('.zone__cards > li.board-card, :scope > li.board-card')].at(-1);
    const x = last === undefined ? box.left + 20 : last.getBoundingClientRect().right + 12;
    return { x, y: (box.top + box.bottom) / 2 };
  }
  const box = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-card-id="${to.card}"]`)!.getBoundingClientRect();
  const mid = (box.top + box.bottom) / 2;
  if (to.at === 'before') return { x: box.left + 5, y: mid };
  if (to.at === 'after') return { x: box.right - 5, y: mid };
  return { x: box.left + 10, y: to.at === 'top' ? box.top + 10 : box.bottom - 10 };
}

/** The drag's own pointer, so a second `dragCard` is a second press. */
export const POINTER = { pointerId: 1, isPrimary: true, pointerType: 'mouse' } as const;

/**
 * Press `cardId`, move past the slop, move to `to`, and — unless `hold` — let go.
 * With `hold` the drag is left in flight, for a test that reads the ghost and the
 * indicator; `release()` ends it.
 */
export function dragCard(container: HTMLElement, cardId: number, to: DragTo, hold = false): () => void {
  layOut(container);
  const from = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-card-id="${cardId}"]`)!;
  const box = from.getBoundingClientRect();
  const start = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const end = pointFor(container, to);
  fireEvent.pointerDown(from, { ...POINTER, button: 0, clientX: start.x, clientY: start.y });
  fireEvent.pointerMove(window, { ...POINTER, clientX: start.x + 12, clientY: start.y + 12 });
  fireEvent.pointerMove(window, { ...POINTER, clientX: end.x, clientY: end.y });
  const release = () => {
    fireEvent.pointerUp(window, { ...POINTER, clientX: end.x, clientY: end.y });
  };
  if (!hold) release();
  return release;
}

/* ── art ──────────────────────────────────────────────────────────────── */

/** Every card name the raw stream carries, including ones the viewer may not see. */
function namesOnTheWire(): string[] {
  const names = new Set<string>();
  for (const packet of loadPackets(fixture)) {
    for (const obj of Object.values(packet.newObjects)) {
      if (typeof obj !== 'object' || obj._type !== DELTA_TYPE.cardState) continue;
      const name = obj.Name;
      if (typeof name === 'object' && name !== null && name.t === 'str' && typeof name.v === 'string') names.add(name.v);
    }
  }
  return [...names].sort();
}

/**
 * An id for every name on the wire. Uuid-shaped so the resolver accepts them;
 * they are test ids, not real Scryfall ids — nothing is fetched in jsdom.
 */
export const TEST_IDS: ReadonlyMap<string, string> = new Map(
  namesOnTheWire().map((name, i) => [name, `00000000-0000-4000-8000-${(i + 1).toString(16).padStart(12, '0')}`]),
);

export const TEST_ART = artFrom(TEST_IDS);

export function viewWithArt(state: WireState = foldPackets(loadPackets(fixture)).state): BoardView {
  return toBoardView(withServerArt(state, TEST_ART), 27, { viewerPlayerId: fixture.viewerPlayerId });
}

/* ── what Forge says is clickable ──────────────────────────────────────── */

/**
 * `selectionOpen` defaults to FALSE here on purpose: that is the field's own
 * default, and it is the state Forge is in at priority, during a payment and
 * while declaring attackers or blockers — which is most of a game. The tests
 * that care about an open selection pass `true` explicitly.
 */
export function spyInteraction(
  selectable: number[],
  selectablePlayers: number[] = [],
  selectionOpen = false,
  actionable: number[] = [],
  stagedCardId?: number,
  /** `BoardInteraction.highlighted` — ids this seat has already picked, a subset of `selectable`. */
  highlighted: number[] = [],
) {
  const onSelectCard = vi.fn<(id: number) => void>();
  const onSelectPlayer = vi.fn<(id: number) => void>();
  const interaction: BoardInteraction = {
    selectable: new Set(selectable),
    selectablePlayers: new Set(selectablePlayers),
    selectionOpen,
    actionable: new Set(actionable),
    stagedCardId,
    highlighted: new Set(highlighted),
    onSelectCard,
    onSelectPlayer,
  };
  return { interaction, onSelectCard, onSelectPlayer };
}

/* ── the canvas is static ─────────────────────────────────────────────── */

/**
 * The operator, 2026-09-24: *"the location for the stack causes the field to
 * change in size. this can never happen. the entire canvas must be fully
 * static at all times."*
 *
 * jsdom does not lay anything out, so this half of the proof is about the two
 * things a layout is made of that jsdom CAN see: the markup, which must not
 * gain or lose an element as a zone fills, and the stylesheet's tracks, which
 * must be named sizes rather than content. The other half — real boxes, in a
 * browser, on a live match at both window sizes — is
 * `e2e/table-fit.spec.ts`'s "the canvas is static" phase.
 */

/** The board's three sheets, in the order `Board.tsx` imports them. */
export const BOARD_CSS = ['board.css', 'seat.css', 'zones.css'].map((f) => readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', f)).join('\n');

/** The card's three sheets, in the order `Board.tsx` imports them. */
export const CARD_CSS = ['card.css', 'card-badges.css', 'face.css'].map((f) => readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', f)).join('\n');

/** The flight loop's keyframes, sampled from its curves (`flight.test.ts` reads them against those). */
export const FLIGHT_CSS = readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', 'flight.css');

export const MANA_CSS = readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', '../symbols/mana.css');

/** `CardTile`'s own sheet: every card the board draws is one. */
export const TILE_CSS = readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', '../components/CardTile.css');

/**
 * Every sheet a board card is drawn with, on the page the app draws it on (`PAGE_CSS`), for
 * `styled()`: the cascade on a RENDERED element. A test here reads a keyword or compares two elements;
 * it never pins a tuned value, so nudging a size needs no test edit, and where a box lands is
 * `e2e/table-fit.spec.ts`'s. Per test, not file-wide: `card-size.ts` reads computed widths, and the
 * rest of this suite runs with no stylesheet.
 */
export const CANVAS_CSS = `${PAGE_CSS}\n${TILE_CSS}\n${BOARD_CSS}\n${CARD_CSS}`;

/** The turn the cascade gives a card's own face — `rotate` or a `transform` carrying one. */
export function turnOf(css: (el: Element, property: string) => string, boardCard: Element): string {
  const face = boardCard.querySelector(':scope > .board-card__face > .card')!;
  return `${css(face, 'rotate')} ${css(face, 'transform')}`;
}
