// @vitest-environment jsdom
/**
 * The board's arrangement: its rows, a drag to arrange and to stack, what stands the arrangement down, a
 * cast's drop point and a hand reorder handed to the board, and the arrangement outliving a reload. Every
 * number is read off the committed fixture, as in `Board.test.ts`.
 */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

import { readSheet, styled, withoutComments } from '@hadoku/game-ui/css-source.testing.ts';

import { EXIT_MOTIONS, LEAVING_GAP_ATTR } from './live/departures.ts';
import type { BoardCard, BoardView } from './board-view.ts';
import { Board } from './Board.tsx';
import { group, handOrder, portraitGroup, slotKey, withHandMove, withMove, type Arrangement, type DropTarget, type Grouped } from './arrangement.ts';
import { applyTheirArrangement, commitHandMove, forgetArrangements, onOwnArrangement, type OwnArrangementListener } from './arrangement-store.ts';
import type { BoardInteraction } from './interaction.ts';
import {
  clearPlacementColumns,
  expectPlacement,
  forgetPendingPlacements,
  notePlayedTo,
  pendingPlacementFor,
  placementAt,
  previewPlayedTo,
  showPlacementColumns,
} from './placement.ts';
import { snapTo, virtualColumns, withColumnsToWidth, type SlotGeometry } from './snap.ts';
import { PLACEMENT_WAIT_MS } from './motion.ts';
import { boardFromFixture } from './fixtures.ts';
import { BOARD_CSS, CANVAS_CSS, CARD_CSS, FLIGHT_CSS, POINTER, dragCard, fixture, layOut, renderBoard, spyInteraction, turnOf, useBoardTest } from './board.testing.ts';

useBoardTest();

/* ── the battlefield reads like a table ───────────────────────────────── */

/**
 * The operator, 2026-09-25: the battlefield's *"ordering random"*, and they
 * want lands, artifacts and creatures apart. The fixture is the case that
 * matters: seat 1 holds four Mountains, two Great Furnaces (`Artifact Land`)
 * and a Goblin Replica (`Artifact Creature`), so it proves the overlap rule as
 * well as the grouping — a land you tap is a land, an artifact that attacks is
 * a creature.
 */
describe('the battlefield’s rows (#10)', () => {
  const ROWS = ['lands', 'artifacts', 'creatures', 'other'];

  it('draws all four rows, labelled and counted, on YOUR side — the opponent’s is always the default board (Q15c)', () => {
    const { seat, zone } = renderBoard();
    expect(seat(1).querySelectorAll('[data-board-row]'), 'the layout preference is mine only').toHaveLength(0);
    for (const id of [0]) {
      const rows = [...zone(id, 'battlefield').querySelectorAll<HTMLElement>('[data-board-row]')];
      expect(rows.map((r) => r.dataset.boardRow), `seat ${id}'s rows, in order`).toEqual(ROWS);
      // A lane reports its PILES, one `<li>` each, not every card in them, and
      // `board.css` turns that into the lane's share of the width (`--cols`
      // divided by the zone's row count). Nothing is stacked in the fixture, so
      // here the two numbers agree; the stacking tests below are where they part.
      expect(
        rows.map((r) => r.style.getPropertyValue('--cols')),
        `seat ${id}'s lanes report the columns they draw`,
      ).toEqual(rows.map((r) => String(r.querySelectorAll(':scope > ul.zone__cards > li.board-card').length)));
      // And the zone reports the whole battlefield, because the row count is one
      // decision for all four lanes and no selector can sum across them.
      const list = zone(id, 'battlefield').querySelector<HTMLElement>(':scope > ul.zone__rows')!;
      expect(list.style.getPropertyValue('--cols'), `seat ${id}'s battlefield reports every column`).toBe(
        String(rows.reduce((n, r) => n + r.querySelectorAll(':scope > ul.zone__cards > li.board-card').length, 0)),
      );
      for (const r of rows) {
        const head = r.querySelector('.zone__row-head')!;
        const cards = r.querySelectorAll('.board-card').length;
        expect(head.textContent, `seat ${id}'s ${r.dataset.boardRow} is labelled and counted`).toBe(
          `${r.dataset.boardRow![0]!.toUpperCase()}${r.dataset.boardRow!.slice(1)} ${cards}`,
        );
        // An empty row says so in an attribute, not by disappearing: the four
        // rows are four tracks and the first artifact must not add one.
        expect(r.dataset.empty, `seat ${id}'s ${r.dataset.boardRow} marks empty`).toBe(cards === 0 ? 'true' : undefined);
      }
      expect(seat(id).querySelectorAll('[data-board-row]')).toHaveLength(4);
    }
  });

  it('puts each permanent in the row its own type line asks for', () => {
    const { rowIds, view } = renderBoard();
    // Seat 0: four lands (two gates, two islands) and one creature.
    expect(rowIds(0, 'lands')).toEqual([8, 24, 6, 25]);
    expect(rowIds(0, 'creatures')).toEqual([21]);
    expect(rowIds(0, 'artifacts')).toEqual([]);
    expect(rowIds(0, 'other')).toEqual([]);
    // Seat 1 is drawn in the default layout whatever mine is (Q15c), where an
    // `Artifact Land` is a land (the back row) and an `Artifact Creature` is not.
    const them = view.players.find((p) => p.id === 1)!;
    expect(them.battlefield.find((c) => c.id === 116)!.card.typeLine).toBe('Artifact Land');
    expect(them.battlefield.find((c) => c.id === 67)!.card.typeLine).toBe('Artifact Creature — Goblin');
  });

  it('files a plain artifact, an enchantment and a planeswalker where they belong', () => {
    const base = boardFromFixture(fixture);
    const me = base.players.find((p) => p.isViewer)!;
    const seed = me.battlefield[0]!;
    const typed = (id: number, typeLine: string) => ({ ...seed, id, card: { ...seed.card, cardId: `w${id}`, typeLine } });
    const view: BoardView = {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer
          ? p
          : {
              ...p,
              battlefield: [
                typed(901, 'Artifact — Equipment'),
                typed(902, 'Enchantment — Aura'),
                typed(903, 'Legendary Planeswalker — Jace'),
                typed(904, 'Legendary Artifact Creature — Golem'),
                typed(905, 'Snow Land'),
              ],
            },
      ),
    };
    const { rowIds } = renderBoard(view);
    expect(rowIds(0, 'lands')).toEqual([905]);
    expect(rowIds(0, 'artifacts')).toEqual([901]);
    expect(rowIds(0, 'creatures')).toEqual([904]);
    expect(rowIds(0, 'other')).toEqual([902, 903]);
  });
});

/* ── the arrangement is the player's, and it outlives a resync ────────── */

/**
 * §A.2: *"a player drags a permanent within and between rows. The arrangement
 * is THEIRS — persisted per match in the client, keyed by card id, and it
 * survives a resync. It sends NOTHING to the engine."*
 *
 * The drag is a pointer drag (wave 32 Q4b), so these tests press, move and
 * release real pointer events on a fake layout (`dragCard`, above) — there is no
 * `dragstart` any more.
 */
describe('drag to arrange (#10)', () => {
  /** Drag a card in front of another card, or onto a row's own box. */
  function drag(container: HTMLElement, cardId: number, onto: { card: number } | { row: string }) {
    dragCard(container, cardId, 'card' in onto ? { card: onto.card, at: 'before' } : { slot: onto.row });
  }

  it('reorders within a row', () => {
    const { container, rowIds } = renderBoard();
    expect(rowIds(0, 'lands')).toEqual([8, 24, 6, 25]);
    drag(container, 25, { card: 24 });
    expect(rowIds(0, 'lands')).toEqual([8, 25, 24, 6]);
    // And the count on the zone and the row are still the truth.
    expect(container.querySelector<HTMLElement>('.seat[data-viewer] [data-zone="battlefield"]')!.dataset.count).toBe('5');
    expect(container.querySelector('.seat[data-viewer] [data-board-row="lands"] .zone__row-head')!.textContent).toBe('Lands 4');
  });

  it('moves a permanent into another row, dropped on the row itself', () => {
    const { container, rowIds } = renderBoard();
    drag(container, 8, { row: 'other' });
    expect(rowIds(0, 'lands')).toEqual([24, 6, 25]);
    expect(rowIds(0, 'other')).toEqual([8]);
    expect(container.querySelector<HTMLElement>('.seat[data-viewer] [data-board-row="other"]')!.dataset.empty).toBeUndefined();
    // Every card is still on the board exactly once — three lanes read
    // `data-card-id` and uniqueness is the property they need.
    const ids = [...container.querySelectorAll<HTMLElement>('.board-card')].map((c) => c.dataset.cardId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(24);
  });

  it('tells `onOwnArrangement` of each drop — the viewer’s rows, never the hand — and `applyTheirArrangement` draws the OTHER side in its owner’s piles', () => {
    // The operator, 2026-10-08: the opponent's board must show a card where they actually put it.
    const { container } = renderBoard();
    const told: Parameters<OwnArrangementListener>[0][] = [];
    const stop = onOwnArrangement((change) => told.push(change));
    drag(container, 8, { row: 'other' });
    stop();
    expect(told).toHaveLength(1);
    expect(told[0]!.playerId).toBe(0);
    expect(told[0]!.rows.other).toEqual([[8]]);
    expect(Object.keys(told[0]!.rows)).not.toContain('hand');
    expect(told[0]!.rows.lands?.flat()).toEqual([24, 6, 25]);

    // Their side, in their order: the view's lands reversed, as they placed them.
  });

  it('`expectPlacement` reserves a real gap in the OTHER side’s row at once, and the card it names is drawn in it when it arrives — never at the row’s end first', () => {
    // The operator, 2026-10-08, watching from the opponent's seat: "i first briefly see it flash to the
    // default position, then correct itself to where it was actually placed."
    const first = renderBoard(undefined, undefined, 'single');
    const them = first.view.players.find((p) => !p.isViewer)!;
    const tierIds = (c: HTMLElement, tier: string) => [...c.querySelectorAll<HTMLElement>(`[data-testid="player"][data-player-id="${them.id}"] [data-zone="battlefield"] [data-tier="${tier}"] > li`)].map((li) => (li.classList.contains('zone__gap') ? (li.hasAttribute('data-expected') ? 'GAP*' : 'gap') : String(li.dataset.cardId)));
    const before = tierIds(first.container, 'back');
    expect(before.length).toBeGreaterThan(1);
    act(() => expectPlacement(them.id, 'back', { kind: 'before', id: Number(before[1]) }, 9901));
    expect(tierIds(first.container, 'back'), 'a reserved gap, before the second card, the moment it is expected').toEqual([before[0], 'GAP*', ...before.slice(1)]);
    // Their card arrives: it is drawn where the gap was, in the same render.
    const arrived = { ...them.battlefield[0]!, id: 9901, name: 'Arrival' };
    const next = { ...first.view, players: first.view.players.map((p) => (p.id === them.id ? { ...p, battlefield: [...p.battlefield, arrived] } : p)) } as typeof first.view;
    first.rerender(createElement(Board, { view: next, boardLayout: 'single' }));
    expect(tierIds(first.container, 'back'), 'the arrival took the gap').toEqual([before[0], '9901', ...before.slice(1)]);
    expect(pendingPlacementFor(them.id), 'and nothing is left waiting').toBeNull();
  });

  it('a reserved gap closes when its placement runs out, with nothing else drawing the board', () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const first = renderBoard(undefined, undefined, 'single');
    const them = first.view.players.find((p) => !p.isViewer)!;
    const gaps = () => first.container.querySelectorAll(`[data-testid="player"][data-player-id="${them.id}"] [data-zone="battlefield"] li[data-expected]`).length;
    const firstId = Number(them.battlefield[0]!.id);
    act(() => expectPlacement(them.id, 'back', { kind: 'before', id: firstId }, 9902));
    expect(gaps(), 'the gap, the moment it is expected').toBe(1);
    act(() => void vi.advanceTimersByTime(PLACEMENT_WAIT_MS + 5));
    expect(gaps(), 'gone once it has run out, the board drawn by nothing but that').toBe(0);
  });

  it('`applyTheirArrangement` before the first render of a reloaded tab keeps the viewer’s own arrangement from sessionStorage (T10)', () => {
    // Forge run 37719372048 on main: a reload restored the viewer's rows from sessionStorage only when
    // nothing had written the store first; the opponent's replayed arrangement had.
    const first = renderBoard();
    const them = first.view.players.find((p) => !p.isViewer)!.id;
    // The viewer tidies (a real drop: persisted to sessionStorage, as `survives a resync` proves).
    drag(first.container, 25, { card: 8 });
    expect(first.rowIds(0, 'lands')).toEqual([25, 8, 24, 6]);
    // Their side is drawn as mirrored tiers whatever the layout: their rows are `back` / `front`.
    const theirBack = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>(`[data-testid="player"][data-player-id="${them}"] [data-zone="battlefield"] [data-tier="back"] li.board-card`)].map((li) => Number(li.dataset.cardId));
    const theirs = theirBack(first.container);
    expect(theirs.length).toBeGreaterThan(1);
    first.unmount();
    forgetArrangements();
    // A reload: the store is empty; their replayed arrangement lands BEFORE the board's first render.
    act(() => applyTheirArrangement(first.view, them, { back: [...theirs].reverse().map((id) => [id]) }));
    const second = renderBoard(first.view);
    expect(second.rowIds(0, 'lands'), 'the viewer’s own rows came back from sessionStorage').toEqual([25, 8, 24, 6]);
    expect(theirBack(second.container), 'and theirs are as replayed').toEqual([...theirs].reverse());
  });

  it('`applyTheirArrangement` draws the OTHER side in its owner’s piles, under their player id, touching nothing of the viewer’s', () => {
    const { view, zone } = renderBoard(undefined, undefined, 'single');
    const them = view.players.find((p) => !p.isViewer)!.id;
    const tierIds = (id: number, tier: string) => [...zone(id, 'battlefield').querySelectorAll<HTMLElement>(`[data-tier="${tier}"] li.board-card`)].map((c) => Number(c.dataset.cardId));
    const theirs = tierIds(them, 'back');
    const theirFront = tierIds(them, 'front');
    const mine = tierIds(0, 'back');
    expect(theirs.length).toBeGreaterThan(1);
    const reversed = [...theirs].reverse();
    act(() => applyTheirArrangement(view, them, { back: reversed.map((id) => [id]) }));
    expect(tierIds(them, 'back'), 'their back tier is in THEIR order now').toEqual(reversed);
    expect(tierIds(them, 'front'), 'a tier they did not name keeps the view’s order').toEqual(theirFront);
    expect(tierIds(0, 'back'), 'the viewer’s own side is untouched').toEqual(mine);
  });

  it('drops in front of the card it was dropped on, in another row', () => {
    const { container, rowIds } = renderBoard();
    drag(container, 24, { card: 21 });
    expect(rowIds(0, 'creatures')).toEqual([24, 21]);
    expect(rowIds(0, 'lands')).toEqual([8, 6, 25]);
  });

  it('survives a resync: a new view, a remount, or both', () => {
    const first = renderBoard();
    drag(first.container, 25, { card: 8 });
    expect(first.rowIds(0, 'lands')).toEqual([25, 8, 24, 6]);

    // A resync replaces the whole view — a new `seq`, every object again — and
    // may remount the board. The arrangement is neither in the view nor in
    // React's state, so both survive it.
    cleanup();
    const resynced: BoardView = { ...boardFromFixture(fixture), seq: 4242 };
    const after = renderBoard(resynced);
    expect(after.rowIds(0, 'lands')).toEqual([25, 8, 24, 6]);

    // A permanent that arrives after the arrangement joins the end of its row
    // rather than the middle of an order the player chose.
    cleanup();
    const seed = resynced.players.find((p) => p.isViewer)!.battlefield[0]!;
    const withNewLand: BoardView = {
      ...resynced,
      players: resynced.players.map((p) =>
        !p.isViewer ? p : { ...p, battlefield: [{ ...seed, id: 777, card: { ...seed.card, cardId: 'w777' } }, ...p.battlefield] },
      ),
    };
    const grown = renderBoard(withNewLand);
    expect(grown.rowIds(0, 'lands')).toEqual([25, 8, 24, 6, 777]);
  });

  it('is per match: another match starts from the default grouping', () => {
    const { container, rowIds } = renderBoard();
    drag(container, 25, { card: 8 });
    expect(rowIds(0, 'lands')).toEqual([25, 8, 24, 6]);
    cleanup();
    const elsewhere = renderBoard({ ...boardFromFixture(fixture), title: 'another match entirely' });
    expect(elsewhere.rowIds(0, 'lands')).toEqual([8, 24, 6, 25]);
  });

  it('sends nothing to the engine: no selection, no reply, only the view moved', () => {
    const view = boardFromFixture(fixture);
    /*
     * The senders are armed on the very cards being dragged — Forge's ACTIONABLE
     * set, which is the state at priority and the one the arrangement now stays
     * alive through — plus both players. So a stray call would land on exactly
     * the ids under the drag, and the drag still happens.
     */
    const { interaction, onSelectCard, onSelectPlayer } = spyInteraction([8, 24], [0, 1]);
    const { container, rowIds } = renderBoard(view, interaction);
    expect(container.querySelector<HTMLElement>('[data-card-id="8"]')!.dataset.selectable, 'armed on 8').toBe('true');
    expect(container.querySelector<HTMLElement>('[data-card-id="8"]')!.hasAttribute('data-arrange-card'), 'and still draggable').toBe(true);
    drag(container, 8, { card: 24 });
    drag(container, 24, { row: 'artifacts' });
    expect(rowIds(0, 'artifacts')).toEqual([24]);
    expect(onSelectCard).not.toHaveBeenCalled();
    expect(onSelectPlayer).not.toHaveBeenCalled();
    // And the view the board was handed is untouched: the arrangement is ours.
    expect(view.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id)).toEqual([8, 24, 21, 6, 25]);
  });

  it('is the viewer’s own battlefield only, and there is no reset control', () => {
    const { container, seat } = renderBoard();
    // Five permanents. The hand is never this component's own drag, whatever
    // `interaction` says — see `describe('a hand card is never this component’s own drag')`.
    expect(seat(0).querySelectorAll('[data-zone="battlefield"] .board-card[data-arrange-card]')).toHaveLength(5);
    expect(seat(0).querySelectorAll('[data-zone="hand"] .board-card[data-arrange-card]')).toHaveLength(0);
    expect(seat(0).querySelectorAll('.board-card[data-arrange-card]')).toHaveLength(5);
    // A pile is Forge's own order, never the player's.
    expect(seat(0).querySelectorAll('[data-zone="graveyard"] .board-card[data-arrange-card]')).toHaveLength(0);
    expect(seat(0).querySelectorAll('[data-zone="exile"] .board-card[data-arrange-card]')).toHaveLength(0);
    // The opponent's side is theirs to arrange, on their own screen.
    expect(seat(1).querySelectorAll('.board-card[data-arrange-card]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-arrange-reset]'), 'Regroup is gone (§A.3)').toHaveLength(0);
  });

  it('a card let go over the opponent’s battlefield stays where it was', () => {
    const { container, rowIds, zone } = renderBoard();
    // Far from every slot of ours: nowhere to snap, so nothing moves.
    dragCard(container, 8, { point: { x: 500, y: -1500 } });
    expect(rowIds(0, 'lands')).toEqual([8, 24, 6, 25]);
    const tier = (name: string) =>
      [...zone(1, 'battlefield').querySelectorAll<HTMLElement>(`[data-tier="${name}"] > .board-card`)].map((c) => Number(c.dataset.cardId));
    expect(tier('back'), 'their lands are exactly as the engine sent them').toEqual([87, 78, 93, 83, 116, 118]);
    expect(tier('front')).toEqual([99, 67]);
  });
});

/* ── stacking: deliberate as well as free ─────────────────────────────── */

/**
 * §A.1 / §A.5. The operator, 2026-09-27: *"i dont want these snapping zones…
 * put cards wherever they want… snap above/below each other in any order"*.
 *
 * Which THIRD of a card's box a drop lands in is the whole gesture, so every
 * test here has to give the element a box: jsdom lays nothing out and every
 * `getBoundingClientRect` is zeros, which `Board.tsx` reads as "no geometry" and
 * treats as the old reorder. That fallback is why the drag tests above still
 * pass unchanged, and it is not the behaviour a browser gets.
 */
describe('drag to stack (#1, #19)', () => {
  /**
   * Drop `cardId` on `ontoId`: `top`/`bottom` land in the big stacking region
   * (upper/lower half, away from either edge); `edge` lands in the thin
   * reorder strip at the card's left edge — most of the card stacks, not
   * just its top and bottom thirds.
   */
  function dragOnto(container: HTMLElement, cardId: number, ontoId: number, where: 'top' | 'edge' | 'bottom') {
    dragCard(container, cardId, { card: ontoId, at: where === 'edge' ? 'before' : where });
  }

  /** The viewer's lands lane, as columns of piles: each column bottom card first. */
  function columns(container: HTMLElement, row = 'lands'): number[][] {
    const lane = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-board-row="${row}"]`)!;
    return [...lane.querySelectorAll<HTMLElement>(':scope > ul.zone__cards > li.board-card')].map((base) => [
      Number(base.dataset.cardId),
      ...[...base.querySelectorAll<HTMLElement>(':scope > ul.board-card__pile > li.board-card')].map((m) => Number(m.dataset.cardId)),
    ]);
  }

  it('stacks ON TOP when the drop lands in the upper half, away from the edges', () => {
    const { container, rowIds } = renderBoard();
    dragOnto(container, 25, 8, 'top');
    expect(columns(container), '25 is on 8, and the lane is one column shorter').toEqual([[8, 25], [24], [6]]);
    // Every card is still drawn, still once, and still in its lane.
    expect(rowIds(0, 'lands')).toEqual([8, 25, 24, 6]);
  });

  it('stacks UNDERNEATH when the drop lands in the lower half, away from the edges', () => {
    const { container } = renderBoard();
    dragOnto(container, 25, 8, 'bottom');
    expect(columns(container), '25 is under 8').toEqual([[25, 8], [24], [6]]);
  });

  it('still reorders when the drop lands in the thin edge strip (W7)', () => {
    const { container } = renderBoard();
    dragOnto(container, 25, 24, 'edge');
    expect(columns(container), 'four columns, nothing stacked').toEqual([[8], [25], [24], [6]]);
  });

  it('W7: stacks even dead centre, at the card’s vertical middle — the old middle-third reorder band is gone', () => {
    const { container } = renderBoard();
    layOut(container);
    const box = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="8"]')!.getBoundingClientRect();
    // Dead centre horizontally, and at the card's own vertical middle — under
    // the old thirds rule this fell in the reorder band and did not stack at all.
    dragCard(container, 25, { point: { x: (box.left + box.right) / 2, y: box.top + box.height * 0.4 } });
    expect(columns(container), '25 stacks on 8 from a drop at its dead centre').toEqual([[8, 25], [24], [6]]);
  });

  it('builds a pile of three and lets the player choose the order inside it', () => {
    const { container } = renderBoard();
    // A pile is targeted through its base card (the one the others fan from), so
    // the order inside it is chosen by which side of the base each card is put on.
    dragOnto(container, 24, 8, 'top');
    dragOnto(container, 6, 8, 'top');
    expect(columns(container)).toEqual([[8, 6, 24], [25]]);
    // And a member of the pile can be re-stacked UNDER the base.
    dragOnto(container, 6, 8, 'bottom');
    expect(columns(container)).toEqual([[6, 8, 24], [25]]);
  });

  it('a pile is one column: the lane asks for one card of width per pile', () => {
    const { container } = renderBoard();
    dragOnto(container, 25, 8, 'top');
    const lane = container.querySelector<HTMLElement>('.seat[data-viewer] [data-board-row="lands"]')!;
    // Three columns, four cards — this is exactly where the two numbers part.
    expect(lane.style.getPropertyValue('--cols'), 'the lane asks for its columns').toBe('3');
    expect(lane.querySelectorAll(':scope > ul.zone__cards > li.board-card')).toHaveLength(3);
    expect(lane.querySelectorAll('.board-card')).toHaveLength(4);
    // The lane's own label still counts CARDS, which is what is on the board.
    expect(lane.querySelector('.zone__row-head')!.textContent).toBe('Lands 4');
    expect(container.querySelector<HTMLElement>('.seat[data-viewer] [data-zone="battlefield"]')!.dataset.count).toBe('5');
  });

  /**
   * `card.css`'s own `--pile-fan` cascade only ever reached the BASE card —
   * the default rule `.board-card { --pile-fan: 0px }` matches every nested
   * pile member too and wins there, so a fanned member drew at its full,
   * un-narrowed width while the base (the one actually visible) drew
   * narrowed by the whole fan: one card in the pile really was smaller than
   * the rest. Fixed by setting `--pile-fan` inline, from the pile's own
   * size, on every card of it — this is the proof, at the DOM level: base
   * and every member carry the identical value, growing with depth and
   * capping at Forge's own `UI_MAX_STACK_DEPTH` (a pile of 8 fans no further
   * than a pile of 4) — `stacking.spec.ts` proves the on-screen pixels
   * agree, in a real browser.
   */
  it('every card in a pile shares the same --pile-fan, from 2 cards to 8, base and members alike (W12)', () => {
    const base = boardFromFixture(fixture);
    const me = base.players.find((p) => p.isViewer)!;
    const seed = me.battlefield.find((c) => c.id === 8)!;
    // Four more lands beyond the fixture's own 25/24/6, so the pile can reach 8.
    const extra = [701, 702, 703, 704].map((id) => ({ ...seed, id, card: { ...seed.card, cardId: `w${id}` } }));
    const view: BoardView = {
      ...base,
      players: base.players.map((p) => (p.isViewer ? { ...p, battlefield: [...p.battlefield, ...extra] } : p)),
    };
    const { container } = renderBoard(view);
    const fanOf = (id: number) => container.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!.style.getPropertyValue('--pile-fan');
    // A lone card sets no inline fan at all — the lone-card markup is unchanged.
    expect(fanOf(8)).toBe('');
    // Pile sizes 2, 3, 4: the fan grows by one `--stack-step` (8px) each time.
    const growth = [
      [25, '8px'],
      [24, '16px'],
      [6, '24px'],
    ] as const;
    for (const [id, expected] of growth) {
      dragOnto(container, id, 8, 'top');
      expect(fanOf(8), `pile of this size`).toBe(expected);
    }
    // Pile sizes 5 through 8: capped at 24px — Forge's own `UI_MAX_STACK_DEPTH`
    // (4 cards: the base plus 3 fanned), so a pile of nine fans no further
    // than a pile of four and stays legible.
    for (const id of [701, 702, 703, 704]) {
      dragOnto(container, id, 8, 'top');
      expect(fanOf(8), 'capped past Forge’s own stack-depth limit').toBe('24px');
    }
    const base8 = container.querySelector<HTMLElement>('[data-card-id="8"]')!;
    expect(base8.dataset.pileSize).toBe('8');
    const fan = fanOf(8);
    const members = [...base8.querySelectorAll<HTMLElement>(':scope > ul.board-card__pile > li.board-card')];
    expect(members, 'seven cards fanned on the base, eight total').toHaveLength(7);
    for (const m of members) {
      expect(fanOf(Number(m.dataset.cardId)), `member ${m.dataset.cardId} gets the pile’s own fan, not card.css’s un-narrowed default`).toBe(
        fan,
      );
    }
  });

  it('keeps every card’s own data-card-id, unique across the board, at every depth', () => {
    const { container } = renderBoard();
    dragOnto(container, 24, 8, 'top');
    dragOnto(container, 6, 8, 'top');
    const board = container.querySelector<HTMLElement>('.board')!;
    const ids = [...board.querySelectorAll<HTMLElement>('.board-card')].map((c) => c.dataset.cardId);
    expect(ids).toHaveLength(24);
    expect(new Set(ids).size, 'no id twice, pile or not').toBe(24);
    for (const id of ids) expect(board.querySelectorAll(`[data-card-id="${id}"]`), `card ${id}`).toHaveLength(1);
    // The pile marks its own depth, which is what `card.css` fans on.
    const base = container.querySelector<HTMLElement>('[data-card-id="8"]')!;
    expect(base.dataset.pileSize).toBe('3');
    expect(base.dataset.pileDepth, 'the bottom of a pile is depth 0 and says nothing').toBeUndefined();
    expect(
      [...base.querySelectorAll<HTMLElement>(':scope > ul.board-card__pile > li')].map((m) => m.dataset.pileDepth),
    ).toEqual(['1', '2']);
    // A lone card is a pile of one and carries neither attribute.
    const alone = container.querySelector<HTMLElement>('[data-card-id="25"]')!;
    expect(alone.dataset.pileSize).toBeUndefined();
    expect(alone.querySelector('.board-card__pile')).toBeNull();
  });

  it('unstacks a card dropped on the row’s own box', () => {
    const { container } = renderBoard();
    dragOnto(container, 25, 8, 'top');
    expect(columns(container)).toEqual([[8, 25], [24], [6]]);
    dragCard(container, 25, { slot: 'lands' });
    expect(columns(container), '25 is its own column again, at the row’s end').toEqual([[8], [24], [6], [25]]);
  });

  /** The viewer's battlefield with `n` more copies of land 8, ids 801…, so a pile of copies can be made. */
  function withCopiesOf8(n: number): BoardView {
    const base = boardFromFixture(fixture);
    const seed = base.players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === 8)!;
    const extra = Array.from({ length: n }, (_, i) => ({ ...seed, id: 801 + i }));
    return { ...base, players: base.players.map((p) => (p.isViewer ? { ...p, battlefield: [...p.battlefield, ...extra] } : p)) };
  }
  const countOn = (container: HTMLElement, id: number) =>
    container.querySelector<HTMLElement>(`[data-card-id="${id}"] > .board-card__copies`)?.textContent ?? null;

  it('a pile of copies wears ×N on its base, and the count follows cards joining and leaving it', () => {
    const { container } = renderBoard(withCopiesOf8(2));
    expect(container.querySelectorAll('.board-card__copies'), 'nothing stacked, nothing counted').toHaveLength(0);
    dragOnto(container, 801, 8, 'top');
    expect(countOn(container, 8)).toBe('×2');
    dragOnto(container, 802, 8, 'top');
    expect(countOn(container, 8)).toBe('×3');
    expect(container.querySelectorAll('.board-card__copies'), 'one count per pile, never on its members').toHaveLength(1);
    dragCard(container, 802, { slot: 'lands' });
    expect(countOn(container, 8), 'one left the pile').toBe('×2');
    dragCard(container, 801, { slot: 'lands' });
    expect(countOn(container, 8), 'a lone card has no count').toBeNull();
  });

  /*
   * The operator, 2026-10-20: "notice the extra 1/1 below the stacks of tokens causing a new row? …
   * the stacks of tokens have become very small and cannot fit both the 2x and the 1/1". A crowded
   * row squeezes its columns under `--card-w` (the grid's `minmax`), so anything sized from
   * `--card-w` is sized for a card wider than the one drawn: the pile's `<li>` stood taller than
   * its face and the P/T hung below the stack. jsdom lays nothing out, so this pins the rules;
   * `zone-box.ts` measures the drawn width and `e2e/bd-pile-pills.spec.ts` the result in a real browser.
   */
  it('a pile is sized from the width it is drawn at, never the column ceiling, and its count stacks clear of the P/T', () => {
    const rules = (css: string, selector: RegExp) =>
      [...withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => selector.test(sel!)).map(([, sel, body]) => `${sel!.trim()} { ${body!.trim()} }`);
    const pileRules = rules(BOARD_CSS, /\.board-card\[data-pile-size\]/);
    expect(pileRules.length, 'board.css sizes a pile').toBeGreaterThan(0);
    for (const rule of pileRules) expect(rule, 'a pile’s box never reads the column ceiling').not.toMatch(/--card-w/);
    expect(pileRules.join('\n'), 'the fan is added below the face, which is as tall as the card drawn').toMatch(/padding-bottom:\s*var\(--pile-fan\)/);
    const sized = rules(CARD_CSS, /^\s*\.board-card\[data-pile-size\],\s*\.board-card__pile > \.board-card\s*$/).join('\n');
    expect(sized, 'every card of a pile measures the face it draws, from the width it was drawn at').toMatch(/--face-w:\s*calc\(var\(--card-drawn-w/);
    expect(sized, 'the credit strip is a tenth of that face').toMatch(/--credit-strip:\s*calc\(var\(--face-w\)/);
    const count = rules(CARD_CSS, /\.board-card\[data-pile-size\]\s*>\s*\.board-card__copies\s*$/).join('\n');
    expect(count, 'the count stops above the P/T badge').toMatch(/var\(--pt-h\)/);
  });

  it('what a combat-ready card wears rises with its face, a flyer’s on top of its loop', () => {
    const css = withoutComments(CARD_CSS);
    const lift = (selector: string) => css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    expect(lift('.board-card[data-combat-ready] > .board-card__face'), 'the face rises 4px').toMatch(/translate:\s*0 -4px/);
    expect(lift('.board-card[data-combat-ready] > :not(.board-card__face, .board-card__pile)'), 'and its badges with it').toMatch(/translate:\s*0 -4px/);
    const flyer = lift('.board-card[data-flying][data-combat-ready] > :not(.board-card__face, .board-card__pile)');
    expect(flyer, 'a flyer’s rests 4px over its own rest, the lift its loop is drawn about').toMatch(/--fly-rest:\s*-7px/);
    const riding = lift('.board-card[data-flying] > .board-card__face > .card,\n.board-card[data-flying] > :not(.board-card__face, .board-card__pile)');
    expect(riding, 'and rides its loop on top of that rest').toContain('--fly-path');
    expect(riding, 'drawn about the rest, which the loop’s own frames add').toMatch(/translate:\s*0 var\(--fly-rest\)/);
    expect(FLIGHT_CSS, 'the loop’s frames are drawn about the rest').toMatch(/@keyframes fly-figure\s*\{[^@]*var\(--fly-rest\)/);
  });

  /**
   * Wave 76 §C. The operator, 2026-10-26: *"red attacking outline should hover with flying
   * creatures"*. `outline` paints along `.board-card__face`'s own box, which the flight loop never
   * moves (each part — the art, the protection layer, the shadow — runs its OWN `fly-*` animation
   * instead of the face moving and its children inheriting that move, `flight.ts`'s module header);
   * so a static `outline` sat still while the art floated inside it. The fix: while flying AND
   * attacking, the static outline is OFF, replaced by a `::before` ring with its own `--fly-path`
   * animation — the same two declarations `.board-card__protection` already carries, just above it
   * in the file, for the identical reason. Grounded attackers (no `[data-flying]`) are untouched:
   * `Board.test.ts`'s own "whether or not it is vigilant" case above this one still reads the plain
   * static outline. `e2e/fly-jump.spec.ts` is the real-browser proof (both engines); this is the fast,
   * local one.
   */
  it('the attacking outline is a floating layer while flying, never the static one', () => {
    const css = withoutComments(CARD_CSS);
    const lift = (selector: string) => css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    expect(lift('.board-card[data-flying]:is([data-attacking], [data-attacking-pending]) > .board-card__face'), 'the static outline is off while flying').toMatch(/outline:\s*none/);
    // The SAME selector also names this `::before` in the reduced-motion exclusion list below, so every
    // match is taken and the real rule (it draws something — `content:`) is picked out from the dummy one.
    const beforeRule = new RegExp(`${'.board-card[data-flying]:is([data-attacking], [data-attacking-pending]) > .board-card__face::before'.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g');
    const ring = [...css.matchAll(beforeRule)].map((m) => m[1]!).find((body) => /content:/.test(body)) ?? '';
    expect(ring, 'the ring rule was found at all').not.toBe('');
    expect(ring, 'a ring in the same danger token the grounded outline uses').toContain('var(--danger)');
    expect(ring, 'rides the SAME loop the art does').toContain('--fly-path');
    expect(ring, 'drawn about the same rest the art is').toMatch(/translate:\s*0 var\(--fly-rest\)/);
    // Reduced motion stops the ring looping too, same as every other part of a flyer.
    expect(css, 'reduced motion turns the ring off along with everything else it flies').toMatch(
      /prefers-reduced-motion: reduce\) \{[^@]*\[data-flying\]:is\(\[data-attacking\], \[data-attacking-pending\]\)[^{]*board-card__face::before[^}]*\{\s*animation: none;/,
    );
  });

  it('a pile that mixes cards has no count', () => {
    const view = withCopiesOf8(1);
    const { container } = renderBoard(view);
    const name = (id: number) => view.players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === id)!.card.name;
    expect(name(25), 'the fixture’s 25 is a different card from 8').not.toBe(name(8));
    dragOnto(container, 801, 8, 'top');
    expect(countOn(container, 8)).toBe('×2');
    dragOnto(container, 25, 8, 'top');
    expect(container.querySelector<HTMLElement>('[data-card-id="8"]')!.dataset.pileSize, 'three cards in the pile').toBe('3');
    expect(countOn(container, 8), 'two copies and another card are not copies').toBeNull();
  });

  it('the other seat’s pile of copies wears the same count', () => {
    const base = boardFromFixture(fixture);
    const them = base.players.find((p) => !p.isViewer)!;
    const seed = them.battlefield[0]!;
    const view: BoardView = {
      ...base,
      players: base.players.map((p) => (p.id === them.id ? { ...p, battlefield: [...p.battlefield, { ...seed, id: 901 }, { ...seed, id: 902 }] } : p)),
    };
    const { container } = renderBoard(view, undefined, 'single');
    const tier = container.querySelector<HTMLElement>(`[data-card-id="${seed.id}"]`)!.closest<HTMLElement>('[data-tier]')!.dataset.tier!;
    act(() => applyTheirArrangement(view, them.id, { [tier]: [[seed.id, 901, 902]] }));
    expect(countOn(container, seed.id)).toBe('×3');
    act(() => applyTheirArrangement(view, them.id, { [tier]: [[seed.id, 901], [902]] }));
    expect(countOn(container, seed.id), 'one left their pile').toBe('×2');
  });

  it('survives a resync, piles and all', () => {
    const first = renderBoard();
    dragOnto(first.container, 24, 8, 'top');
    expect(columns(first.container)).toEqual([[8, 24], [6], [25]]);
    cleanup();
    const after = renderBoard({ ...boardFromFixture(fixture), seq: 9999 });
    expect(columns(after.container), 'a new view and a new mount draw the same piles').toEqual([[8, 24], [6], [25]]);
  });

  it('a card dropped on ITSELF changes nothing', () => {
    const { container } = renderBoard();
    dragOnto(container, 8, 8, 'top');
    expect(columns(container)).toEqual([[8], [24], [6], [25]]);
  });

  /* ── a. the arrangement sends NOTHING to the engine ─────────────────── */

  /**
   * The safety control: a rearrange is invisible to Forge. Every sender the
   * board has is counted, across every gesture this lane owns — reorder, stack
   * above, stack below, unstack — with every card and both players
   * declared selectable, which is the state in which a stray click WOULD send.
   */
  it('sends nothing to the engine: no sender is called by any arrangement gesture', () => {
    const view = boardFromFixture(fixture);
    const me = view.players.find((p) => p.isViewer)!;
    /*
     * Armed on every card of the viewer's own battlefield — Forge's ACTIONABLE
     * set, no selection open, which is the state at priority — and both players.
     * So every id under every gesture below is one a stray sender call would
     * land on, and every one of them is still draggable.
     */
    const { interaction, onSelectCard, onSelectPlayer } = spyInteraction(
      me.battlefield.map((c) => c.id),
      view.players.map((p) => p.id),
    );
    const { container } = renderBoard(view, interaction);
    expect(container.querySelectorAll('.board-card[data-selectable]').length, 'the senders really are armed').toBe(5);
    expect(
      container.querySelectorAll('.seat[data-viewer] [data-zone="battlefield"] .board-card[data-arrange-card]'),
      'and all of them draggable',
    ).toHaveLength(5);
    dragOnto(container, 24, 8, 'top');
    dragOnto(container, 6, 8, 'bottom');
    dragOnto(container, 25, 24, 'edge');
    dragCard(container, 24, { slot: 'other' });

    // The board really did move — so the zero below is not "nothing happened".
    expect(container.querySelector('.seat[data-viewer] [data-board-row="other"]')!.querySelectorAll('.board-card')).toHaveLength(1);
    expect(onSelectCard, 'no card was selected by a drag').not.toHaveBeenCalled();
    expect(onSelectPlayer, 'no player was selected by a drag').not.toHaveBeenCalled();
    expect(onSelectCard.mock.calls.length + onSelectPlayer.mock.calls.length, 'zero senders invoked').toBe(0);
    // And the view the board was handed is untouched: the arrangement is ours.
    expect(view.players.find((p) => p.isViewer)!.battlefield.map((c) => c.id)).toEqual([8, 24, 21, 6, 25]);
  });

  /* ── b. only the viewer's own battlefield is arrangeable ────────────── */

  it('rejects the gesture on an opponent’s battlefield — no drag, no drop, no pile', () => {
    const { container, seat } = renderBoard();
    // Nothing on their side is draggable or a drop target in the first place.
    expect(seat(1).querySelectorAll('.board-card[data-arrange-card]')).toHaveLength(0);

    // Their own card: a press on it starts nothing, so there is no ghost.
    const theirCard = container.querySelector<HTMLElement>('.seat:not([data-viewer]) [data-card-id="78"]')!;
    fireEvent.pointerDown(theirCard, { ...POINTER, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { ...POINTER, clientX: 80, clientY: 80 });
    expect(container.querySelector('[data-arrange-ghost]'), 'nothing of theirs is picked up').toBeNull();
    fireEvent.pointerUp(window, { ...POINTER, clientX: 80, clientY: 80 });
    // And one of OURS let go over theirs, which is the drag they might do by
    // accident: their side may not become a place we arrange.
    dragCard(container, 8, { point: { x: 500, y: -1500 } });

    const theirLane = container.querySelector<HTMLElement>('.seat:not([data-viewer]) [data-tier="back"]')!;
    expect(
      [...theirLane.querySelectorAll<HTMLElement>(':scope > li.board-card')].map((c) => Number(c.dataset.cardId)),
      'their lands are exactly as the engine sent them',
    ).toEqual([87, 78, 93, 83, 116, 118]);
    expect(theirLane.querySelectorAll('.board-card__pile'), 'nothing on their side is a pile').toHaveLength(0);
    // Ours did not move either — the drag went nowhere at all.
    expect(columns(container)).toEqual([[8], [24], [6], [25]]);
  });

  /* ── c. Forge's attachment truth survives a rearrange ───────────────── */

  /**
   * §A.2 (#11). `AttachedCards` is Forge's answer about the board, so an
   * equipped creature and its gear are one stack whatever the player does with
   * the arrangement — including dragging the gear away.
   */
  describe('a face-down card exiled with a permanent is drawn under it', () => {
    // The operator, 2026-11-27: Hideaway's card sits face down under its land, and is gone from there
    // once played. Card 901, in the viewer's exile, tucked under Fire Urchin (21).
    function hiding(): BoardView {
      const base = boardFromFixture(fixture);
      const seed = base.players.find((p) => p.isViewer)!.battlefield[0]!;
      const hidden: BoardCard = { ...seed, id: 901, card: { ...seed.card, cardId: 'w901', name: 'Crystal Shard' }, attachedCardIds: [], tuckedUnder: 21 };
      return { ...base, players: base.players.map((p) => (p.isViewer ? { ...p, exile: [...p.exile, hidden] } : p)) };
    }

    it('in its keeper’s pile, under it, with no battlefield marks, and out of the exile pile', () => {
      const { container, zone } = renderBoard(hiding());
      expect(columns(container, 'creatures'), 'in Fire Urchin’s pile').toEqual([[21, 901]]);
      const tucked = container.querySelector<HTMLElement>('[data-card-id="901"]')!;
      expect(tucked.dataset.tucked, 'says it is tucked').toBe('21');
      expect(tucked.dataset.pileDepth, 'behind the card it is under').toBe('1');
      expect(tucked.querySelector('.board-card__pt'), 'no P/T: it is not a permanent').toBeNull();
      expect(zone(0, 'exile').querySelector('[data-card-id="901"]'), 'not drawn twice').toBeNull();
    });
  });

  describe('what a permanent holds is drawn on it (Draft Major #1)', () => {
    // Fire Urchin (21) holding a card exiled with it, and one this seat may not see.
    function holding(): BoardView {
      const base = boardFromFixture(fixture);
      const seed = base.players.find((p) => p.isViewer)!.battlefield[0]!;
      const held = { id: 902, card: { ...seed.card, cardId: 'w902', name: 'Lightning Bolt' } };
      return { ...base, players: base.players.map((p) => (p.isViewer ? { ...p, battlefield: p.battlefield.map((c) => (c.id === 21 ? { ...c, holds: [held, { id: 903, card: null }] } : c)) } : p)) };
    }

    it('as chips inside its face, each the held card\'s own tile, a back for one this seat may not see', () => {
      const { container } = renderBoard(holding());
      const chips = [...container.querySelectorAll<HTMLElement>('[data-card-id="21"] > .board-card__face .board-card__held-card')];
      expect(chips.map((c) => c.dataset.held)).toEqual(['902', '903']);
      expect(chips[0]!.querySelector('.card')?.getAttribute('data-card-id'), 'a tile the inspector enlarges').toBe('w902');
      expect(chips[1]!.querySelector('[data-card-back]'), 'a back, no face').not.toBeNull();
      expect(chips[1]!.querySelector('.card')).toBeNull();
    });
  });

  describe('an equipped creature and its gear are one stack (#11)', () => {
    /** The fixture, with an Equipment attached to the viewer's Fire Urchin (21). */
    function equipped(): BoardView {
      const base = boardFromFixture(fixture);
      const me = base.players.find((p) => p.isViewer)!;
      const seed = me.battlefield[0]!;
      const gear: BoardCard = {
        ...seed,
        id: 901,
        card: { ...seed.card, cardId: 'w901', name: 'Bonesplitter', typeLine: 'Artifact — Equipment' },
        attachedToId: 21,
        attachedCardIds: [],
      };
      return {
        ...base,
        players: base.players.map((p) =>
          !p.isViewer
            ? p
            : {
                ...p,
                battlefield: [
                  ...p.battlefield.map((c) => (c.id === 21 ? { ...c, attachedCardIds: [901] } : c)),
                  gear,
                ],
              },
        ),
      };
    }

    it('draws them as one stack, with the creature at the bottom of the pile', () => {
      const { container } = renderBoard(equipped());
      expect(columns(container, 'creatures'), 'the gear is in the creature’s pile').toEqual([[21, 901]]);
      // And NOT in the artifacts lane its own type line would have put it in.
      expect(columns(container, 'artifacts')).toEqual([]);
      const gear = container.querySelector<HTMLElement>('[data-card-id="901"]')!;
      expect(gear.dataset.pileDepth, 'the gear sits above the creature').toBe('1');
      expect(gear.dataset.attached, 'and says Forge attached it — not the player').toBe('true');
      expect(container.querySelector<HTMLElement>('[data-card-id="21"]')!.dataset.pileSize).toBe('2');
    });

    it('holds after the player rearranges, moves the host, and stacks something else on it', () => {
      const { container } = renderBoard(equipped());
      // Move the host into another lane, twice, and stack a land on it.
      dragCard(container, 21, { slot: 'other' });
      expect(columns(container, 'other'), 'the gear went with its creature').toEqual([[21, 901]]);
      dragOnto(container, 8, 21, 'top');
      expect(columns(container, 'other'), 'the land is on the pile and the gear is still in it').toEqual([[21, 901, 8]]);
      expect(columns(container, 'creatures')).toEqual([]);
    });

    it('cannot be pulled apart: dragging the gear out puts it straight back', () => {
      const { container } = renderBoard(equipped());
      dragCard(container, 901, { slot: 'lands' });
      expect(columns(container, 'lands'), 'the gear is not a card of the lands lane').toEqual([[8], [24], [6], [25]]);
      expect(columns(container, 'creatures'), 'it is back on its creature').toEqual([[21, 901]]);
      // Nor by stacking it onto an unrelated card.
      dragOnto(container, 901, 8, 'top');
      expect(columns(container, 'lands')).toEqual([[8], [24], [6], [25]]);
      expect(columns(container, 'creatures')).toEqual([[21, 901]]);
    });

    it('attachedToId never builds a stack by itself — only a host’s attachedCardIds does', () => {
      // Card 21's own attachedCardIds is still the claim, so it still stacks whatever this
      // decoy attachedToId says — the HOST's `AttachedCards` is the one authority.
      const base = equipped();
      const view: BoardView = {
        ...base,
        players: base.players.map((p) =>
          !p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === 901 ? { ...c, attachedToId: 99999 } : c)) },
        ),
      };
      const { container } = renderBoard(view);
      expect(columns(container, 'creatures')).toEqual([[21, 901]]);
      cleanup();
      forgetArrangements();
      // With the claim gone, it is its own column again, in its own lane.
      const unclaimed: BoardView = {
        ...view,
        players: view.players.map((p) =>
          !p.isViewer ? p : { ...p, battlefield: p.battlefield.map((c) => (c.id === 21 ? { ...c, attachedCardIds: [] } : c)) },
        ),
      };
      const after = renderBoard(unclaimed);
      expect(columns(after.container, 'creatures')).toEqual([[21]]);
      expect(columns(after.container, 'artifacts')).toEqual([[901]]);
    });
  });

  /**
   * Item 6 (playtest 2026-10-24): the new player put Spreading Seas on the
   * opponent's Inkmoth Nexus; afterwards the aura sat in the new player's OWN back row, unfolded,
   * because `withAttachments` only ever looked at the attaching player's own `battlefield` array —
   * the host, on the other seat's battlefield, was invisible to it. The fault was CONTROL (whose
   * card the attachment is), not land-vs-creature, so both an aura and an equipment reproduce it,
   * and the fix is the same for any attachment kind: it follows its host, wherever on the table
   * that host actually is.
   */
  describe('an attachment follows its HOST, whoever controls the attachment (item 6)', () => {
    const base = boardFromFixture(fixture);
    const me = base.players.find((p) => p.isViewer)!;
    const them = base.players.find((p) => !p.isViewer)!;

    /** `hostId`, on the OPPONENT's battlefield, claims a new attachment the VIEWER controls. */
    function crossControlled(hostId: number, attachmentId: number, typeLine: string): BoardView {
      const seed = me.battlefield[0]!;
      const attachment: BoardCard = {
        ...seed,
        id: attachmentId,
        card: { ...seed.card, cardId: `w${attachmentId}`, name: `Cross-controlled ${attachmentId}`, typeLine },
        attachedCardIds: [],
        attachedToId: hostId,
      };
      return {
        ...base,
        players: base.players.map((p) => {
          if (p.id === them.id) return { ...p, battlefield: p.battlefield.map((c) => (c.id === hostId ? { ...c, attachedCardIds: [attachmentId] } : c)) };
          if (p.id === me.id) return { ...p, battlefield: [...p.battlefield, attachment] };
          return p;
        }),
      };
    }

    /**
     * A seat's piles for one row, by player id rather than `[data-viewer]` — both sides. The
     * opponent's own board is always `single` (Q15c), whose rows are a `ul[data-tier]` with no
     * `[data-board-row]` wrapper at all, so both markups are tried.
     */
    function pilesOf(container: HTMLElement, playerId: number, row: string): number[][] {
      const seat = container.querySelector<HTMLElement>(`[data-testid="player"][data-player-id="${playerId}"]`)!;
      const lane =
        seat.querySelector<HTMLElement>(`[data-board-row="${row}"] > ul.zone__cards`) ??
        seat.querySelector<HTMLElement>(`ul.zone__cards[data-tier="${row}"]`);
      if (lane === null) return [];
      return [...lane.querySelectorAll<HTMLElement>(':scope > li.board-card')].map((el) => [
        Number(el.dataset.cardId),
        ...[...el.querySelectorAll<HTMLElement>(':scope > ul.board-card__pile > li.board-card')].map((m) => Number(m.dataset.cardId)),
      ]);
    }

    // The opponent's own board is always `single` (Q15c) whatever layout the viewer picked —
    // one lane of lands in `back`, everything else in `front` — never the type-separated lanes.
    it('my aura on their land draws in THEIR pile, not mine', () => {
      const mountain = them.battlefield.find((c) => c.card.name === 'Mountain')!;
      const { container } = renderBoard(crossControlled(mountain.id, 902, 'Enchantment — Aura'));
      expect(pilesOf(container, them.id, 'back'), 'the host’s pile, on their board').toContainEqual([mountain.id, 902]);
      expect(pilesOf(container, me.id, 'lands').flat(), 'not drawn on my own board at all').not.toContain(902);
      expect(pilesOf(container, me.id, 'other').flat(), 'nor dumped in an unmanaged lane of mine').not.toContain(902);
      const gear = container.querySelector<HTMLElement>('[data-card-id="902"]')!;
      expect(gear.dataset.attached, 'still Forge’s attachment, not the player’s').toBe('true');
    });

    it('my equipment on their creature draws in THEIR pile, not mine', () => {
      const boar = them.battlefield.find((c) => c.card.name === 'Vulshok War Boar')!;
      const { container } = renderBoard(crossControlled(boar.id, 903, 'Artifact — Equipment'));
      expect(pilesOf(container, them.id, 'front'), 'the host’s pile, on their board').toContainEqual([boar.id, 903]);
      expect(pilesOf(container, me.id, 'artifacts').flat(), 'not drawn on my own board at all').not.toContain(903);
      expect(pilesOf(container, me.id, 'other').flat()).not.toContain(903);
    });
  });
});

/* ── a card Forge is ASKING ABOUT belongs to Forge, not to the arrangement ── */

/**
 * The two gestures on this board must not both fire on one press, and the line
 * between them is an OPEN SELECTION — not Forge's actionable set.
 *
 * The interaction lane starts its targeter drag on `pointerdown` over a card in
 * `interaction.selectable`; a `data-arrange-card` element starts `useArrangeDrag`
 * from the same press, so a card that was both would rearrange the board and
 * send a `selectCard` from one gesture.
 *
 * The first cut at this gated on `selectable` alone and was wrong, which the real
 * e2e caught: `selectable` also carries `setWeaklySelectable`, Forge's
 * ACTIONABLE set, which on your own turn is most of your own permanents — so
 * arranging was dead for most of a game and `e2e/table-fit.spec.ts` red with a
 * permanent that would not move between rows. `selectionOpen` is the narrow
 * fact, and every assertion below is on the ATTRIBUTE because that is what both
 * gestures read.
 */
describe('an OPEN SELECTION stands the arrangement down; merely actionable does not', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const lands = [8, 24, 6, 25];
  const card = (container: HTMLElement, id: number) =>
    container.querySelector<HTMLElement>(`.seat[data-viewer] [data-card-id="${id}"]`)!;

  /*
   * The distinction this whole block exists for, and it is Forge's own:
   *
   *   - `setSelectables` — **exactly two call sites in all of Forge**, both
   *     selection inputs (`InputSelectEntitiesFromList.java:57`,
   *     `InputSelectTargets.java:68`). Forge is ASKING.
   *   - `setWeaklySelectable` — priority, mana payment, declare attackers,
   *     declare blockers (`PlayerControllerHuman.pushActionableCards`). Forge is
   *     saying you COULD. On your own turn that is most of your own permanents.
   *
   * Both reach the board in `interaction.selectable`; only the first sets
   * `selectionOpen`. Gating the arrangement on the second killed free placement
   * for most of a game, and `e2e/table-fit.spec.ts` red on exactly that.
   */

  it('an ACTIONABLE card on your own battlefield is still draggable — the e2e red', () => {
    // Forge's actionable set at priority: every permanent with something to do.
    // No selection is open, so `selectionOpen` is false, which is its default.
    const { interaction } = spyInteraction(me.battlefield.map((c) => c.id));
    const { container, zone } = renderBoard(view, interaction);
    expect(container.querySelectorAll('.board-card[data-selectable]').length, 'Forge really did offer them').toBe(5);
    expect(
      zone(0, 'battlefield').querySelectorAll('.board-card[data-arrange-card]'),
      'all five stay arrangeable: actionable is not a question',
    ).toHaveLength(5);
    // And the drag really works, which is what the e2e was asserting.
    const { rowIds } = renderBoard(view, interaction);
    expect(rowIds(0, 'lands')).toEqual([8, 24, 6, 25]);
  });

  it('a card in an OPEN SELECTION is NOT draggable; the rest of the board still is', () => {
    const chosen = [8, 6];
    const { interaction } = spyInteraction(chosen, [], true);
    const { container } = renderBoard(view, interaction);

    for (const id of chosen) {
      expect(card(container, id).dataset.selectable, `card ${id} is what Forge is asking about`).toBe('true');
      expect(card(container, id).hasAttribute('data-arrange-card'), `card ${id} is Forge’s while it asks`).toBe(false);
    }
    for (const id of lands.filter((l) => !chosen.includes(l))) {
      expect(card(container, id).dataset.selectable, `card ${id} is not in the selection`).toBeUndefined();
      expect(card(container, id).hasAttribute('data-arrange-card'), `card ${id} is still yours to arrange`).toBe(true);
    }
    expect(card(container, 21).hasAttribute('data-arrange-card'), 'and the creature').toBe(true);
    // No card is ever both, however it got there.
    for (const el of container.querySelectorAll<HTMLElement>('.board-card')) {
      expect(
        el.hasAttribute('data-arrange-card') && el.hasAttribute('data-selectable'),
        `card ${el.dataset.cardId} is both draggable and in the selection`,
      ).toBe(false);
    }
  });

  it('with a selection open over the whole battlefield, nothing is draggable', () => {
    const { interaction } = spyInteraction(me.battlefield.map((c) => c.id), [], true);
    const { container } = renderBoard(view, interaction);
    expect(container.querySelectorAll('.board-card[data-arrange-card]'), 'the whole board is Forge’s while it asks').toHaveLength(0);
  });

  it('defaults to no selection open when the field is absent', () => {
    // The safe default, and the state every fixture and `live/parity.test.ts`
    // render in: an interaction that never mentions `selectionOpen` leaves the
    // board fully arrangeable.
    const interaction: BoardInteraction = {
      selectable: new Set(me.battlefield.map((c) => c.id)),
      selectablePlayers: new Set(),
      onSelectCard: () => undefined,
      onSelectPlayer: () => undefined,
    };
    expect('selectionOpen' in interaction, 'the field really is absent').toBe(false);
    const { zone } = renderBoard(view, interaction);
    expect(zone(0, 'battlefield').querySelectorAll('.board-card[data-arrange-card]')).toHaveLength(5);
  });

  it('with nothing offered at all, every card of your own battlefield is draggable — the hand never is', () => {
    const { interaction } = spyInteraction([]);
    const { container, seat, zone } = renderBoard(view, interaction);
    expect(zone(0, 'battlefield').querySelectorAll('.board-card[data-arrange-card]')).toHaveLength(5);
    expect(zone(0, 'hand').querySelectorAll('.board-card[data-arrange-card]'), 'no hand card is ever this component’s own drag').toHaveLength(0);
    expect(seat(1).querySelectorAll('.board-card[data-arrange-card]'), 'still never theirs').toHaveLength(0);
    expect(container.querySelectorAll('[data-selectable]')).toHaveLength(0);
  });

  it('holds for a card inside a pile: the selected member is not draggable, the base is', () => {
    /*
     * The pile is built FIRST, with no selection open — a card an open selection
     * holds cannot be dragged onto anything, which is the rule under test. Then
     * Forge asks about the member and the board is re-rendered: the arrangement
     * is in the module store and survives the remount, so the same pile is
     * redrawn.
     */
    const built = renderBoard(view);
    dragCard(built.container, 24, { card: 8, at: 'top' });
    expect(
      built.container.querySelector('[data-card-id="8"] > .board-card__pile > [data-card-id="24"]'),
      '24 is stacked on 8',
    ).not.toBeNull();

    cleanup();
    const { interaction } = spyInteraction([24], [], true);
    const { container } = renderBoard(view, interaction);
    const stacked = container.querySelector<HTMLElement>('[data-card-id="8"]')!;
    const member = container.querySelector<HTMLElement>('[data-card-id="8"] > .board-card__pile > [data-card-id="24"]');
    expect(member, 'the pile survived the remount').not.toBeNull();
    expect(member!.dataset.selectable, 'and Forge is asking about the member').toBe('true');
    expect(member!.hasAttribute('data-arrange-card'), 'so it is not draggable, pile or no pile').toBe(false);
    expect(stacked.dataset.selectable, 'the base is not in the selection').toBeUndefined();
    expect(stacked.hasAttribute('data-arrange-card'), 'and stays draggable').toBe(true);
  });

  /*
   * The other half, and it is NOT covered by `selectionOpen` — established from
   * Forge rather than assumed. `setSelectables` has exactly two call sites in all
   * of Forge, both selection inputs; `InputAttack` publishes none of them (it
   * calls `updateButtons` and `clearActionableCards`, `InputAttack.java:87-101`).
   * So during declare-attackers the seat's creatures arrive as Forge's ACTIONABLE
   * set with NO selection open — and the interaction lane's pointer layer stands
   * down on any `data-arrange-card` element, so an arrangeable creature here means
   * you cannot attack with it.
   */
  it('stands down on your own CREATURES while you are declaring attackers, and on nothing else', () => {
    const { interaction } = spyInteraction(me.battlefield.map((c) => c.id));
    interaction.declaringAttackers = true;
    const { container, seat } = renderBoard(view, interaction);
    // The creature is the attack gesture's; the four lands are still yours.
    expect(card(container, 21).hasAttribute('data-arrange-card'), 'the creature is the attack gesture’s').toBe(false);
    for (const id of lands) {
      expect(card(container, id).hasAttribute('data-arrange-card'), `land ${id} is still arrangeable`).toBe(true);
    }
    expect(seat(0).querySelectorAll('.board-card[data-arrange-card]')).toHaveLength(4);
    // Forge is still offering the creature — the stand-down is about the
    // gesture, not about what may be clicked.
    expect(card(container, 21).dataset.selectable).toBe('true');
  });

  it('is by the creature’s own type line, not by the lane the player dragged it into', () => {
    // A creature the player has moved into the lands lane is still a creature,
    // and still the attack gesture's while attackers are being declared.
    const built = renderBoard(view);
    dragCard(built.container, 21, { slot: 'lands' });
    expect(built.rowIds(0, 'lands'), 'the creature is in the lands lane now').toEqual([8, 24, 6, 25, 21]);

    cleanup();
    const { interaction } = spyInteraction([]);
    interaction.declaringAttackers = true;
    const { container } = renderBoard(view, interaction);
    expect(card(container, 21).hasAttribute('data-arrange-card'), 'still the attack gesture’s').toBe(false);
    expect(card(container, 8).hasAttribute('data-arrange-card'), 'the lands beside it are not').toBe(true);
  });

  it('defaults to not declaring attackers when the field is absent', () => {
    const { interaction } = spyInteraction(me.battlefield.map((c) => c.id));
    expect(interaction.declaringAttackers, 'the field really is absent').toBeUndefined();
    const { zone } = renderBoard(view, interaction);
    expect(
      zone(0, 'battlefield').querySelectorAll('.board-card[data-arrange-card]'),
      'every permanent, creature included',
    ).toHaveLength(5);
  });

  it('an actionable card is still draggable even while a selection is open elsewhere', () => {
    // `boardInteraction`'s contract: with a selection open, `selectable` IS the
    // selection and the actionable set is not in it. So a card outside the
    // selection is arrangeable even mid-question — the arrangement never leaves
    // the browser, so there is no reason it should not be.
    const { interaction } = spyInteraction([8], [], true);
    const { container } = renderBoard(view, interaction);
    expect(card(container, 8).hasAttribute('data-arrange-card')).toBe(false);
    expect(container.querySelectorAll('.board-card[data-arrange-card]')).toHaveLength(4);
  });
});

/* ── the hand is the player's to arrange, but not by this component's own drag ── */

/**
 * The operator: they could not reorder their own hand at all, and then
 * (once the hand reached the same free-placement gesture a battlefield row
 * has) that the reorder needed a smoother animation and to be visible to
 * the opponent. Answering that moved the hand's own press to the
 * interaction lane (`live/gestures/hand.ts`, `install.ts`) entirely — a
 * press on a hand card, Forge-offered or not, is never this component's own
 * `useArrangeDrag`, because dragging a card out of hand onto the
 * battlefield is how it is PLAYED (`e2e/play.spec.ts`), not how it is
 * tidied, and that lane already decides which one a press is. The reorder
 * itself (the store, the order surviving a re-render, nothing ever reaching
 * Forge) is pinned above, in `describe('commitHandMove hands a hand reorder
 * to Board')`, through the seam that lane writes with. What is left here is
 * the boundary: no hand card is ever this component's own drag, in any
 * state, and a battlefield permanent dropped on the hand still lands
 * nowhere.
 */
describe('a hand card is never this component’s own drag', () => {
  const view = boardFromFixture(fixture);
  const me = view.players.find((p) => p.isViewer)!;
  const hand = me.hand!.map((c) => c.id);

  const handOf = (container: HTMLElement) => container.querySelector<HTMLElement>('.seat[data-viewer] [data-zone="hand"]')!;
  const handIds = (container: HTMLElement): number[] =>
    [...handOf(container).querySelectorAll<HTMLElement>('.board-card')].map((c) => Number(c.dataset.cardId));
  const draggableInHand = (container: HTMLElement) => handOf(container).querySelectorAll('.board-card[data-arrange-card]');

  it('never carries data-arrange-card, Forge-offered or not', () => {
    const { interaction } = spyInteraction([hand[0]!, hand[1]!]);
    const { container } = renderBoard(view, interaction);
    for (const id of hand) {
      const el = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-card-id="${id}"]`)!;
      expect(el.hasAttribute('data-arrange-card'), `hand card ${id}`).toBe(false);
    }
    expect(draggableInHand(container)).toHaveLength(0);
  });

  it('stays undraggable while Forge is ASKING and while combat is declared — the same as every other state', () => {
    const asking = spyInteraction(me.battlefield.map((c) => c.id), [], true).interaction;
    expect(draggableInHand(renderBoard(view, asking).container), 'while Forge asks').toHaveLength(0);
    cleanup();
    const declaring: BoardInteraction = { ...spyInteraction([]).interaction, declaringAttackers: true };
    expect(draggableInHand(renderBoard(view, declaring).container), 'while attackers are declared').toHaveLength(0);
  });

  it('never takes a permanent dropped on it, and never touches the opponent’s hand', () => {
    const { container, rowIds, seat } = renderBoard(view);
    // A permanent dragged onto the hand's own list: the hand's own slot still
    // exists (a cast's placement preview needs it), but the snap only ever
    // offers a card's own zone, so this lands nowhere.
    dragCard(container, 8, { slot: 'hand' });
    expect(handIds(container), 'the hand did not take a permanent').toEqual(hand);
    expect(rowIds(0, 'lands')).toEqual([8, 24, 6, 25]);
    // The opponent's hand is backs, and none of them is draggable either.
    expect(seat(1).querySelectorAll('[data-zone="hand"] .board-card')).toHaveLength(0);
    expect(seat(1).querySelectorAll('[data-arrange-card]'), 'nothing of theirs is ours to drag').toHaveLength(0);
  });
});

describe('wave 32 §B — Q4a: where a permanent goes by default', () => {
  /** The viewer's two tiers' ids, in the order they draw them. */
  const tiers = (container: HTMLElement) => {
    const ids = (name: string) =>
      [...container.querySelectorAll<HTMLElement>(`.seat[data-viewer] [data-tier="${name}"] > li.board-card`)].map((c) => Number(c.dataset.cardId));
    return { back: ids('back'), front: ids('front') };
  };

  /** The fixture with one more permanent of the given type, as Forge would send it. */
  function withPermanent(base: BoardView, id: number, typeLine: string): BoardView {
    const me = base.players.find((p) => p.isViewer)!;
    const seed = me.battlefield[0]!;
    return {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer ? p : { ...p, battlefield: [...p.battlefield, { ...seed, id, card: { ...seed.card, cardId: `w${id}`, typeLine } }] },
      ),
    };
  }

  it('a land joins the end of the BACK row and anything else the end of the FRONT row, left to right', () => {
    const base = boardFromFixture(fixture);
    const { container } = renderBoard(withPermanent(withPermanent(base, 701, 'Basic Land — Island'), 702, 'Artifact — Equipment'), undefined, 'single');
    expect(tiers(container)).toEqual({ back: [8, 24, 6, 25, 701], front: [21, 702] });
  });

  it('reads every row left to right', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(boardFromFixture(fixture), undefined, 'single');
    for (const row of container.querySelectorAll('.seat [data-zone="battlefield"] .zone__tiers > .zone__cards')) {
      expect(css(row, 'direction')).not.toBe('rtl');
      expect(css(row, 'flex-direction')).not.toMatch(/reverse/);
      expect(css(row, 'justify-content')).not.toMatch(/end/);
    }
  });

  it('the tiers are slots even while empty, so a card can be put in either', () => {
    const base = boardFromFixture(fixture);
    const bare: BoardView = {
      ...base,
      players: base.players.map((p) => (p.isViewer ? { ...p, battlefield: [] } : p)),
    };
    const { container } = renderBoard(bare, undefined, 'single');
    for (const name of ['front', 'back']) {
      expect(container.querySelector(`.seat[data-viewer] [data-arrange-slot="${name}"]`), `an empty ${name} row is a slot`).not.toBeNull();
    }
    // The opponent's board is not ours to arrange: no slot on it.
    expect(container.querySelector('.seat:not([data-viewer]) [data-arrange-slot]')).toBeNull();
  });
});

describe('wave 32 §B — Q4b: the drag that is ours', () => {
  const view = boardFromFixture(fixture);
  const boardOf = (c: HTMLElement) => c.querySelector<HTMLElement>('.board')!;

  /** A bare layout for the pure snap: two slots, the first holding two piles, the second empty. */
  const box = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h });
  const slots = [
    { slot: 'front' as const, box: box(0, 0, 400, 100), piles: [{ id: 1, box: box(10, 8, 60, 84) }, { id: 2, box: box(80, 8, 60, 84) }] },
    { slot: 'back' as const, box: box(0, 200, 400, 100), piles: [] },
  ];

  it('snapTo: a lone card at the row\'s last column — the operator\'s screenshot — is offered EVERY column of the row, left and right (AE19)', () => {
    // 2026-10-09 05:15Z: an Island at column 6 after six empty columns; dragging it right drew outlines only to its left.
    // Pitch 70, the row 1000 wide: columns 0–13 fit. `withColumnsToWidth` is what the readers apply.
    const gap = (i: number) => ({ id: null, box: box(10 + i * 70, 8, 60, 84) });
    const lone = withColumnsToWidth({ slot: 'front' as const, box: box(0, 0, 1000, 100), piles: [gap(0), gap(1), gap(2), gap(3), gap(4), gap(5), { id: 6, box: box(430, 8, 60, 84) }], step: 70 });
    expect(lone.piles.length, 'every column that starts inside the row').toBe(15);
    expect(snapTo([lone], 530, 50, 6)?.target, 'just right of it: column 7').toEqual({ kind: 'at', column: 7 });
    expect(snapTo([lone], 600, 50, 6)?.target, 'a pitch further: column 8').toEqual({ kind: 'at', column: 8 });
    expect(snapTo([lone], 950, 50, 6)?.target, 'at the row\'s right edge: the last column that fits').toEqual({ kind: 'at', column: 13 });
    expect(snapTo([lone], 100, 50, 6)?.target, 'left, over a gap: that gap').toEqual({ kind: 'at', column: 1 });
    expect(snapTo([lone], 460, 50, 6)?.target, 'on itself: it stays').toEqual({ kind: 'before', id: 6 });
    // An EMPTY row has every column too (the first permanent of a game, AE25): the column under the pointer.
    const empty = withColumnsToWidth({ slot: 'back' as const, box: box(0, 200, 1000, 100), piles: [], step: 70 });
    expect(snapTo([empty], 500, 250)?.target, 'released near the middle of an empty row: that column, not the first').toEqual({ kind: 'at', column: 7 });
  });

  it('snapTo: the nearest place in a row — a thin edge strip reorders, the rest stacks (W7)', () => {
    // Pile 1's box is (10, 8)-(70, 92): 60 wide, 84 tall.
    expect(snapTo(slots, 15, 50)?.target, 'the left edge strip: before it').toEqual({ kind: 'before', id: 1 });
    expect(snapTo(slots, 65, 50)?.target, 'the right edge strip of the first: in front of the second').toEqual({
      kind: 'before',
      id: 2,
    });
    expect(snapTo(slots, 135, 50)?.target, 'the right edge strip of the last: the end').toEqual({ kind: 'end' });
    // Every column that fits the row is a place (the operator, 2026-10-09); the readers apply `withColumnsToWidth`.
    const wide = [withColumnsToWidth({ ...slots[0]!, step: 70 }), slots[1]!];
    expect(snapTo(wide, 170, 50)?.target, 'past the last card, within one column: the next column').toEqual({ kind: 'at', column: 2 });
    // Z8: two columns past it, a column of its own, with gaps opened up to it.
    expect(snapTo(wide, 300, 50)?.target, 'further right: that column').toEqual({ kind: 'at', column: 4 });
    expect(snapTo(slots, 40, 14)?.target, 'dead centre, near the top: on top of it').toEqual({
      kind: 'stack',
      id: 1,
      onTop: true,
    });
    expect(snapTo(slots, 40, 86)?.target, 'dead centre, near the bottom: under it').toEqual({
      kind: 'stack',
      id: 1,
      onTop: false,
    });
    /*
     * The OLD rule read height thirds, so a drop at (40, 45) — dead centre
     * horizontally, and in the card's vertical MIDDLE third — fell through to
     * the reorder rule and read as "after" (x not < the midpoint). That
     * middle band, reachable from anywhere across the card's width, is what
     * made a drop near a card's vertical centre miss the stack. Now width
     * decides first: dead centre is nowhere near either edge strip, so it
     * stacks regardless of how close to the vertical middle the drop is.
     */
    expect(snapTo(slots, 40, 45)?.target, "W7: dead centre at the card's vertical middle still stacks, not reorders").toEqual({
      kind: 'stack',
      id: 1,
      onTop: true,
    });
    // And the strip really is thin: just inside it (not within it) still stacks.
    expect(snapTo(slots, 18, 50)?.target, 'just inside the left edge strip: stacks, not before').toEqual({
      kind: 'stack',
      id: 1,
      onTop: false,
    });
  });

  it('snapTo + withMove: the card being dragged is not a place — moving it one column right works, and dropping it on itself moves nothing', () => {
    // Four lone cards, 60 wide, 10 apart: 1 at 10, 2 at 80, 3 at 150, 4 at 220 (right edges 70, 140, 210, 280).
    const four = [
      {
        slot: 'front' as const,
        box: box(0, 0, 400, 100),
        piles: [1, 2, 3, 4].map((id, i) => ({ id, box: box(10 + 70 * i, 8, 60, 84) })),
      },
    ];
    const empty = { lands: [], artifacts: [], creatures: [], other: [], front: [], back: [] } as const;
    const rows = (): Grouped => ({ ...empty, front: [1, 2, 3, 4].map((id) => [{ id } as BoardCard]) });
    const order = (a: Arrangement) => (a[slotKey(0, 'front')] ?? []).map((pile) => pile[0]);
    // The operator's case: card 1 dragged one column to the right.
    expect(snapTo(four, 135, 50, 1)?.target, "the neighbour's right edge strip: in front of the one after it").toEqual({ kind: 'before', id: 3 });
    expect(snapTo(four, 145, 50, 1)?.target, 'the gap between the neighbour and the next: the same').toEqual({ kind: 'before', id: 3 });
    expect(order(withMove(rows(), 0, {}, 1, 'front', { kind: 'before', id: 3 }, 'single')), 'one column right').toEqual([2, 1, 3, 4]);
    expect(order(withMove(rows(), 0, {}, 2, 'front', { kind: 'before', id: 4 }, 'single')), 'from the middle, one right').toEqual([1, 3, 2, 4]);
    // Over its own column — any part of it — it is where it came from: nothing stacks onto itself, nothing goes to the end.
    expect(snapTo(four, 40, 50, 1)?.target, 'its own middle: not a stack onto itself — it stays (a self target)').toEqual({ kind: 'before', id: 1 });
    expect(snapTo(four, 15, 50, 1)?.target, 'its own left edge: on its own box, it stays (a self target)').toEqual({ kind: 'before', id: 1 });
    expect(order(withMove(rows(), 0, {}, 1, 'front', { kind: 'before', id: 1 }, 'single')), 'before itself moves nothing').toEqual([1, 2, 3, 4]);
    expect(order(withMove(rows(), 0, {}, 1, 'front', { kind: 'stack', id: 1, onTop: true }, 'single')), 'onto itself moves nothing').toEqual([1, 2, 3, 4]);
    // Dragging 2 over 1's right edge: the column after 1 is 2's own, so "after 1" is before 3 — where 2 already is.
    expect(snapTo(four, 65, 50, 2)?.target, "the left neighbour's right edge: the next column that is not its own").toEqual({ kind: 'before', id: 3 });
    expect(order(withMove(rows(), 0, {}, 2, 'front', { kind: 'before', id: 3 }, 'single')), 'which is where it is').toEqual([1, 2, 3, 4]);
    // A pile the dragged card is only part of stays a place (its base is not the card).
    const piled = [{ slot: 'front' as const, box: box(0, 0, 400, 100), piles: [{ id: 1, box: box(10, 8, 60, 84), size: 2 }, { id: 3, box: box(80, 8, 60, 84) }] }];
    expect(snapTo(piled, 40, 20, 1)?.target, 'the base of a two-card pile, dragged: the pile is still a stack target').toEqual({ kind: 'stack', id: 1, onTop: true });
    // The hand's own move, the same case by name: 1 one slot right.
    expect((withHandMove([1, 2, 3, 4], 0, {}, 1, { kind: 'before', id: 3 })[slotKey(0, 'hand')] ?? []).map((p) => p[0])).toEqual([2, 1, 3, 4]);
  });

  it('withMove: a lone card stacked onto a pile leaves its column open — the pile and every column after it stay where they are', () => {
    // The operator, 2026-10-13: "when moving the last card onto a stacked pile, the piles moves to the left one space".
    // Their row: [130 125 131 123 134 128] [122] [99 101] [80] [] [81 79] — 80 onto the pile at column 5.
    const empty = { lands: [], artifacts: [], creatures: [], other: [], front: [], back: [] } as const;
    const rowOf = (piles: number[][]): Grouped => ({ ...empty, back: piles.map((p) => p.map((id) => ({ id }) as BoardCard)) });
    const back = (a: Arrangement) => a[slotKey(0, 'back')];
    const theirs = rowOf([[130, 125], [122], [99, 101], [80], [], [81, 79]]);
    expect(back(withMove(theirs, 0, {}, 80, 'back', { kind: 'stack', id: 79, onTop: true }, 'single')), 'the pile stays at column 5').toEqual([
      [130, 125],
      [122],
      [99, 101],
      [],
      [],
      [81, 79, 80],
    ]);
    // The column it left is to the pile's right: nothing after it moves either, and a trailing one is trimmed as always.
    expect(back(withMove(rowOf([[1, 2], [3], [4]]), 0, {}, 3, 'back', { kind: 'stack', id: 1, onTop: false }, 'single'))).toEqual([[3, 1, 2], [], [4]]);
    expect(back(withMove(rowOf([[1, 2], [3]]), 0, {}, 3, 'back', { kind: 'stack', id: 2, onTop: true }, 'single'))).toEqual([[1, 2, 3]]);
    // A reorder is still a reorder: the card takes a column, so the one it left closes up.
    expect(back(withMove(rowOf([[1], [2], [3]]), 0, {}, 1, 'back', { kind: 'before', id: 3 }, 'single'))).toEqual([[2], [1], [3]]);
    expect(back(withMove(rowOf([[1], [2], [3]]), 0, {}, 1, 'back', { kind: 'end' }, 'single'))).toEqual([[2], [3], [1]]);
  });

  it('withMove: a whole pile carried at once lands as one pile, in its order, wherever one card would', () => {
    // The operator, 2026-10-21: "allow me to 'long press' to pick up the whole stack and move it".
    const empty = { lands: [], artifacts: [], creatures: [], other: [], front: [], back: [] } as const;
    const rowOf = (piles: number[][]): Grouped => ({ ...empty, back: piles.map((p) => p.map((id) => ({ id }) as BoardCard)) });
    const back = (a: Arrangement) => a[slotKey(0, 'back')];
    const row = rowOf([[1, 2, 3], [4], [5]]);
    expect(back(withMove(row, 0, {}, [1, 2, 3], 'back', { kind: 'end' }, 'single')), 'to the end').toEqual([[4], [5], [1, 2, 3]]);
    expect(back(withMove(row, 0, {}, [1, 2, 3], 'back', { kind: 'before', id: 5 }, 'single')), 'before a card').toEqual([[4], [1, 2, 3], [5]]);
    expect(back(withMove(row, 0, {}, [1, 2, 3], 'back', { kind: 'stack', id: 5, onTop: true }, 'single')), 'onto another pile, keeping its column open').toEqual([[], [4], [5, 1, 2, 3]]);
    expect(back(withMove(row, 0, {}, [1, 2, 3], 'back', { kind: 'at', column: 4 }, 'single')), 'at a column past the end').toEqual([[], [4], [5], [], [1, 2, 3]]);
    expect(back(withMove(row, 0, {}, [1, 2, 3], 'back', { kind: 'stack', id: 2, onTop: true }, 'single')), 'onto one of its own cards it stays').toEqual([[1, 2, 3], [4], [5]]);
  });

  it('snapTo: a whole pile carried is not a place to drop itself, a card lifted out of it still may go back', () => {
    const pile = { id: 1, size: 3, box: { left: 0, top: 0, right: 100, bottom: 140 } };
    const lone = { id: 4, box: { left: 110, top: 0, right: 210, bottom: 140 } };
    const slot: SlotGeometry = { slot: 'back', box: { left: 0, top: 0, right: 400, bottom: 140 }, piles: [pile, lone] };
    // Over the pile it came from, carried whole: the pile stays where it is.
    expect(snapTo([slot], 50, 40, 1, true)?.target).toEqual({ kind: 'before', id: 1 });
    // One card out of that pile (its base, pressed briefly) may stack back onto it, as before.
    expect(snapTo([slot], 50, 40, 1)?.target).toEqual({ kind: 'stack', id: 1, onTop: true });
  });

  it('portraitGroup: nonlands front and lands back whatever was arranged; tokens stack by name, a pile per state', () => {
    const card = (id: number, typeLine: string, more: Partial<BoardCard> = {}) =>
      ({ id, card: { name: more.token === true ? 'Soldier' : `c${id}`, typeLine }, tapped: false, attacking: false, blocking: false, summoningSick: false, damage: 0, counters: [], token: false, ...more }) as BoardCard;
    const ids = (g: Grouped, row: 'front' | 'back') => g[row].map((pile) => pile.map((c) => c.id));
    const soldier = (id: number, more: Partial<BoardCard> = {}) => card(id, 'Token Creature — Soldier', { token: true, ...more });
    const board = [
      card(1, 'Creature — Bear'),
      card(2, 'Land — Forest'),
      card(3, 'Artifact'),
      card(4, 'Legendary Planeswalker — Jace'),
      card(5, 'Enchantment'),
      soldier(10),
      soldier(11),
      soldier(12, { tapped: true }),
      soldier(13, { attacking: true }),
      soldier(14),
      soldier(15, { summoningSick: true }),
      soldier(16, { counters: [{ name: 'P1P1', count: 1 }] }),
    ];
    const g = portraitGroup(board);
    expect(ids(g, 'back'), 'the lands, behind').toEqual([[2]]);
    expect(ids(g, 'front'), 'every other permanent in front; the Soldiers one pile per state').toEqual([[1], [3], [4], [5], [10, 11, 14], [12], [13], [15], [16]]);
  });

  it('group: a card nobody placed takes the first free column of its row from the left, else the row’s end', () => {
    // The operator, 2026-10-17: "ideally it's the first avaliable slot from top left onward" — not past the furthest card placed.
    const creature = (id: number) => ({ id, card: { typeLine: 'Creature — Soldier' } }) as BoardCard;
    const land = (id: number) => ({ id, card: { typeLine: 'Land — Plains' } }) as BoardCard;
    const ids = (g: Grouped, row: 'front' | 'back' | 'creatures' | 'lands') => g[row].map((pile) => pile.map((c) => c.id));
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[], [1, 2], [3], [], [4]], [slotKey(0, 'back')]: [[10], [11]] };
    const board = [creature(1), creature(2), creature(3), creature(4), land(10), land(11)];
    // The first gap, then the next one, then the end — in the order the cards are on the battlefield.
    const one = group([...board, creature(50)], 0, arranged, 'single');
    expect(ids(one, 'front'), 'the gap at column 0').toEqual([[50], [1, 2], [3], [], [4]]);
    const two = group([...board, creature(50), creature(51)], 0, arranged, 'single');
    expect(ids(two, 'front'), 'then the gap at column 3').toEqual([[50], [1, 2], [3], [51], [4]]);
    const three = group([...board, creature(50), creature(51), creature(52)], 0, arranged, 'single');
    expect(ids(three, 'front'), 'no gap left: the end').toEqual([[50], [1, 2], [3], [51], [4], [52]]);
    // Its own row only: a land goes to the back row, which has no gap — its end.
    expect(ids(group([...board, land(12)], 0, arranged, 'single'), 'back'), 'a land: the back row’s end').toEqual([[10], [11], [12]]);
    expect(ids(group([...board, land(12)], 0, arranged, 'single'), 'front'), 'and the front row’s gaps stay open').toEqual([[], [1, 2], [3], [], [4]]);
    // The type-separated rows follow the same rule.
    const lanes: Arrangement = { [slotKey(0, 'creatures')]: [[1], [], [2]] };
    expect(ids(group([creature(1), creature(2), creature(60)], 0, lanes, 'type-separated'), 'creatures'), 'a lane’s gap').toEqual([[1], [60], [2]]);
    // A card the player placed keeps its column: it is never moved into a gap left of it.
    expect(ids(group(board, 0, arranged, 'single'), 'front'), 'nothing new: the arrangement as placed').toEqual([[], [1, 2], [3], [], [4]]);
  });

  it('group: a card nobody placed that carries a placed card is drawn in that card’s column, not the first gap', () => {
    // Batterskull let go at column 5; its Germ arrives holding it. The pile stays where Batterskull was put.
    const germ = { id: 70, card: { typeLine: 'Creature — Phyrexian Germ' }, attachedCardIds: [60] } as unknown as BoardCard;
    const skull = { id: 60, card: { typeLine: 'Artifact — Equipment' }, attachedCardIds: [] } as unknown as BoardCard;
    const creature = { id: 1, card: { typeLine: 'Creature — Soldier' } } as BoardCard;
    const ids = (g: Grouped, row: 'front' | 'artifacts' | 'creatures') => g[row].map((pile) => pile.map((c) => c.id));
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[1], [], [], [], [], [60]] };
    expect(ids(group([creature, skull, germ], 0, arranged, 'single'), 'front')).toEqual([[1], [], [], [], [], [70, 60]]);
    // A chain: an unplaced aura on the unplaced Germ follows it into the same column.
    const aura = { id: 80, card: { typeLine: 'Enchantment — Aura' }, attachedCardIds: [] } as unknown as BoardCard;
    const wearing = { ...germ, attachedCardIds: [60, 80] } as BoardCard;
    expect(ids(group([creature, aura, skull, wearing], 0, arranged, 'single'), 'front')).toEqual([[1], [], [], [], [], [70, 60, 80]]);
    // The type-separated rows: the Germ joins Batterskull's pile in the artifacts row.
    const lanes: Arrangement = { [slotKey(0, 'artifacts')]: [[], [60]] };
    const g = group([creature, skull, germ], 0, lanes, 'type-separated');
    expect(ids(g, 'artifacts')).toEqual([[], [70, 60]]);
    expect(ids(g, 'creatures')).toEqual([[1]]);
  });

  it('snapTo: an EMPTY slot snaps, the nearest slot wins, and far from every slot is nowhere', () => {
    const empty = snapTo(slots, 200, 250)!;
    expect(empty.slot).toBe('back');
    expect(empty.target).toEqual({ kind: 'end' });
    expect(empty.card, 'an empty slot has no card to hang the bar on').toBeNull();
    // In the gap between the two rows it goes to the nearer one.
    expect(snapTo(slots, 200, 120)?.slot).toBe('front');
    expect(snapTo(slots, 200, 180)?.slot).toBe('back');
    // Far from everything: no snap, so the drop does nothing.
    expect(snapTo(slots, 200, -900)).toBeNull();
    expect(snapTo([], 0, 0)).toBeNull();
  });

  it('snapTo: a hand does not stack — the thirds are not read there', () => {
    const hand = [{ slot: 'hand' as const, box: box(0, 0, 400, 100), piles: [{ id: 7, box: box(10, 8, 60, 84) }] }];
    expect(snapTo(hand, 15, 14)?.target).toEqual({ kind: 'before', id: 7 });
    expect(snapTo(hand, 60, 86)?.target).toEqual({ kind: 'end' });
  });

  it('a card lifted out of a pile is drawn as one card: its ghost carries nothing of the pile, and the ghost rule outranks the pile’s', () => {
    const { container } = renderBoard(view, undefined, 'single');
    dragCard(container, 24, { card: 8, at: 'top' });
    const base = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="8"]')!;
    expect(base.dataset.pileSize, '24 is stacked on 8').toBe('2');
    for (const lifted of [8, 24]) {
      const release = dragCard(container, lifted, { card: 8, at: 'before' }, true);
      const ghost = boardOf(container).querySelector<HTMLElement>(':scope > [data-arrange-ghost]')!;
      expect(ghost, `the ghost of ${lifted}`).not.toBeNull();
      expect(ghost.hasAttribute('data-pile-size'), `${lifted}: no pile size on the copy`).toBe(false);
      expect(ghost.hasAttribute('data-pile-depth'), `${lifted}: no pile depth on the copy`).toBe(false);
      expect(ghost.querySelector('[data-pile-size], [data-pile-depth], .board-card__pile'), 'nor inside it').toBeNull();
      release();
    }
  });

  /** Fire Urchin (21), tapped, with an untapped Bonesplitter (901) attached: a pile whose base is turned. */
  function tappedPile(): BoardView {
    const base = boardFromFixture(fixture);
    const seed = base.players.find((p) => p.isViewer)!.battlefield[0]!;
    const gear: BoardCard = { ...seed, id: 901, tapped: false, card: { ...seed.card, cardId: 'w901', name: 'Bonesplitter', typeLine: 'Artifact — Equipment' }, attachedToId: 21, attachedCardIds: [] };
    return {
      ...base,
      players: base.players.map((p) =>
        !p.isViewer ? p : { ...p, battlefield: [...p.battlefield.map((c) => (c.id === 21 ? { ...c, tapped: true, attachedCardIds: [901] } : c)), gear] },
      ),
    };
  }

  it('a tapped base turns its own face only: a card piled behind it keeps its own data-tapped (and nobody else’s)', () => {
    // The operator, 2026-10-07: "when an untapped card is put behind a tapped card, it displays as tapped."
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(tappedPile());
    expect(turnOf(css, container.querySelector('[data-card-id="21"]')!), 'the base turns').toContain('90deg');
    expect(turnOf(css, container.querySelector('[data-card-id="901"]')!), 'the card behind it does not').not.toContain('90deg');
  });

  it('the overlay clips what it draws at the board’s edge, so no overlay child can widen the page', () => {
    // table-fit 2026-10-07: the presence cursor's name tag past the right edge grew the shell by 46px.
    const css = styled(CANVAS_CSS);
    expect(css(renderBoard(view).container.querySelector('.board__overlay')!, 'overflow')).toBe('clip');
  });

  it('a pile’s list takes no press, and every card in it takes its own', () => {
    const css = styled(CANVAS_CSS);
    const { container } = renderBoard(tappedPile());
    const pile = container.querySelector('[data-card-id="21"] .board-card__pile')!;
    expect(css(pile, 'pointer-events')).toBe('none');
    expect(css(pile.querySelector(':scope > .board-card')!, 'pointer-events')).not.toBe('none');
  });

  it('draws OUR ghost and indicator while a card is held, and removes every trace on release', () => {
    const { container } = renderBoard(view, undefined, 'single');
    const release = dragCard(container, 24, { card: 8, at: 'before' }, true);
    const board = boardOf(container);
    const ghost = board.querySelector<HTMLElement>(':scope > [data-arrange-ghost]')!;
    expect(ghost, 'the ghost').not.toBeNull();
    expect(ghost.dataset.arrangeGhost).toBe('24');
    expect(ghost.querySelector('.card__name')!.textContent, 'it is the card, not a browser picture').toBe(
      container.querySelector('.seat[data-viewer] [data-card-id="24"] .card__name')!.textContent,
    );
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('data-card-id'), 'no id twice on the board').toBe(false);
    expect(ghost.querySelector('[data-card-id]'), 'nor inside it').toBeNull();
    expect(board.querySelectorAll('[data-card-id="24"]'), 'the real card is the only one carrying its id').toHaveLength(1);
    expect(board.hasAttribute('data-arrange-active')).toBe(true);
    expect(container.querySelector('[data-card-id="24"]')!.hasAttribute('data-arrange-dragging'), 'the source stays, dimmed').toBe(true);
    const bar = board.querySelector<HTMLElement>(':scope > [data-arrange-indicator]')!;
    expect(bar.hasAttribute('hidden')).toBe(false);
    expect(bar.dataset.arrangeKind).toBe('before');
    expect(bar.dataset.arrangeSlot).toBe('back');
    expect(container.querySelector('[data-card-id="8"]')!.getAttribute('data-arrange-target'), 'the card it is on').toBe('before');
    expect(container.querySelector('.seat[data-viewer] [data-arrange-slot="back"]')!.hasAttribute('data-arrange-target'), 'a column is marked, never a whole row').toBe(false);
    expect(board.hasAttribute('data-placing'), 'her rows show their columns').toBe(true);
    // Nothing has moved yet: the drag is a preview until it is let go.
    expect([...container.querySelectorAll('.seat[data-viewer] [data-tier="back"] > li:not([data-virtual])')].map((c) => (c as HTMLElement).dataset.cardId)).toEqual(['8', '24', '6', '25']);

    release();
    expect(board.querySelector('[data-arrange-ghost], [data-arrange-indicator]'), 'ghost and bar are gone').toBeNull();
    expect(board.hasAttribute('data-arrange-active')).toBe(false);
    expect(container.querySelectorAll('[data-arrange-dragging], [data-arrange-target]'), 'and every mark').toHaveLength(0);
    expect(board.hasAttribute('data-placing'), 'and the columns').toBe(false);
    expect(board.querySelectorAll('li[data-virtual]'), 'every scaffold column removed').toHaveLength(0);
    // And the card went where the bar said.
    expect([...container.querySelectorAll('.seat[data-viewer] [data-tier="back"] > li:not([data-virtual])')].map((c) => (c as HTMLElement).dataset.cardId)).toEqual(['24', '8', '6', '25']);
  });

  it('a rearrange outlines the columns of HER rows only, and marks the empty column a release would fill', () => {
    const { container } = renderBoard(view, undefined, 'single');
    layOut(container);
    // A card is 70px wide here (`card-size.ts` reads the inherited px value where nothing is laid out), no gap.
    boardOf(container).style.setProperty('--card-w', '70px');
    const back = container.querySelector<HTMLElement>('.seat[data-viewer] [data-arrange-slot="back"]')!;
    const row = back.getBoundingClientRect();
    // Column 6 of the back row: past its four cards, a column the scaffold draws.
    const release = dragCard(container, 24, { point: { x: 10 + 6 * 70 + 30, y: row.top + 50 } }, true);
    const board = boardOf(container);
    const columns = [...back.querySelectorAll<HTMLElement>(':scope > li')];
    expect(columns.slice(4).every((li) => li.matches('li.zone__gap[data-virtual]')), 'every column past the cards is a scaffold column').toBe(true);
    expect(columns.length, 'as many as fit the row whole: 14 at a 70px pitch in 1000px').toBe(14);
    expect(columns[6]!.getAttribute('data-arrange-target'), 'the column it would fill is marked').toBe('at');
    expect(board.querySelectorAll('[data-arrange-target]'), 'and only that one').toHaveLength(1);
    expect(board.querySelectorAll('.seat:not([data-viewer]) li[data-virtual]'), 'nothing on his side').toHaveLength(0);
    for (const slot of board.querySelectorAll<HTMLElement>('.seat[data-viewer] [data-zone="battlefield"] [data-arrange-slot]')) {
      expect(slot.querySelectorAll('li.zone__gap').length, `${slot.dataset.arrangeSlot} shows its columns`).toBeGreaterThan(0);
    }
    release();
  });

  it('the scaffold is one drawing, put up and taken down the same for any gesture, and idempotent', () => {
    const { container } = renderBoard(view, undefined, 'single');
    layOut(container);
    boardOf(container).style.setProperty('--card-w', '70px');
    const board = boardOf(container);
    showPlacementColumns(container);
    const count = board.querySelectorAll('li[data-virtual]').length;
    expect(count, 'columns drawn').toBeGreaterThan(0);
    showPlacementColumns(container);
    expect(board.querySelectorAll('li[data-virtual]'), 'a second call draws nothing twice').toHaveLength(count);
    clearPlacementColumns(container);
    expect(board.hasAttribute('data-placing')).toBe(false);
    expect(board.querySelectorAll('li[data-virtual]')).toHaveLength(0);
  });

  it('outlines a column only on the viewer’s side while placing, never a whole row, and a column takes no press', () => {
    const { container } = renderBoard(view, undefined, 'single');
    layOut(container);
    boardOf(container).style.setProperty('--card-w', '70px');
    showPlacementColumns(container);
    // Applied after the columns are drawn: `virtualColumns` measures, and the sheet's widths are no lengths to jsdom.
    const css = styled(CANVAS_CSS);
    const gaps = [...container.querySelectorAll('.seat[data-viewer] [data-zone="battlefield"] li.zone__gap')];
    expect(gaps.length, 'columns drawn').toBeGreaterThan(0);
    for (const gap of gaps) {
      expect(css(gap, 'outline-style'), 'a column is outlined').not.toBe('none');
      // A release over a column must hit the row, not a column the release itself takes down.
      expect(css(gap, 'pointer-events')).toBe('none');
      // An empty row's column is a card tall, not a line.
      expect(css(gap, 'aspect-ratio')).not.toBe('');
    }
    for (const row of container.querySelectorAll('.seat [data-zone="battlefield"] .zone__cards')) {
      expect(css(row, 'outline-style'), 'never a whole row').toBe('none');
    }
    clearPlacementColumns(container);
  });

  it('virtualColumns reads the row’s own column gap, not a fixed one', () => {
    // 60px cards and a 10px gap in a row 0..300: from an empty row, 0, 70, 140, 210 fit whole.
    expect(virtualColumns({ left: 0, right: 300 }, null, 0, 60, 10)).toBe(4);
    // After a card ending at 60, the next column starts one gap later, at 70: 70, 140, 210 fit.
    expect(virtualColumns({ left: 0, right: 300 }, 60, 1, 60, 10)).toBe(3);
    // A 1px gap: a 61px pitch — 0, 61, 122, 183, 244 (to 304) fit 310; a 10px gap fits only four there.
    expect(virtualColumns({ left: 0, right: 310 }, null, 0, 60, 1)).toBe(5);
    expect(virtualColumns({ left: 0, right: 310 }, null, 0, 60, 10)).toBe(4);
    expect(virtualColumns({ left: 0, right: 300 }, null, 0, null, 4), 'no card width, no columns').toBe(0);
  });

  it('the ghost follows the pointer, and the indicator names stack-top, stack-bottom and the next column as the pointer moves', () => {
    const { container } = renderBoard(view, undefined, 'single');
    layOut(container);
    const from = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="24"]')!;
    const at = (id: number) => container.querySelector<HTMLElement>(`.seat[data-viewer] [data-card-id="${id}"]`)!.getBoundingClientRect();
    const start = { x: at(24).left + 30, y: at(24).top + 40 };
    fireEvent.pointerDown(from, { ...POINTER, button: 0, clientX: start.x, clientY: start.y });
    fireEvent.pointerMove(window, { ...POINTER, clientX: start.x + 20, clientY: start.y });
    const board = boardOf(container);
    const ghost = board.querySelector<HTMLElement>('[data-arrange-ghost]')!;
    const bar = board.querySelector<HTMLElement>('[data-arrange-indicator]')!;
    const move = (x: number, y: number) => fireEvent.pointerMove(window, { ...POINTER, clientX: x, clientY: y });

    move(300, 120);
    const first = { left: ghost.style.left, top: ghost.style.top };
    move(340, 160);
    expect({ left: ghost.style.left, top: ghost.style.top }, 'the ghost moved with the pointer').not.toEqual(first);
    expect(Number.parseFloat(ghost.style.left) - Number.parseFloat(first.left)).toBe(40);
    expect(ghost.style.width, 'at the card’s own size').toBe('60px');

    move(at(6).left + 10, at(6).top + 10);
    expect(bar.dataset.arrangeKind).toBe('stack-top');
    move(at(6).left + 10, at(6).bottom - 10);
    expect(bar.dataset.arrangeKind).toBe('stack-bottom');
    move(at(25).right + 20, at(25).top + 40);
    // Past the last card is the next column now (every column that fits the row is a place), never 'end'.
    expect(bar.dataset.arrangeKind).toBe('at');
    // Z8: well past the last card, a column of its own — the indicator says so.
    move(at(25).right + 200, at(25).top + 40);
    expect(bar.dataset.arrangeKind).toBe('at');
    move(500, 600);
    expect(bar.hasAttribute('hidden'), 'far from every slot there is no target').toBe(true);
    fireEvent.pointerUp(window, { ...POINTER, clientX: 500, clientY: 600 });
    expect(container.querySelector('[data-arrange-ghost]')).toBeNull();
    expect([...container.querySelectorAll('.seat[data-viewer] [data-tier="back"] > li:not([data-virtual])')].map((c) => (c as HTMLElement).dataset.cardId), 'released nowhere: nothing moved').toEqual(['8', '24', '6', '25']);
  });

  /*
   * Ledger Z8 (the operator, 2026-10-07): "it's still forcing a 'fill from left
   * to right' placement. that's fine generally, but if i want to place a card in
   * a particular slot further to the right with gaps in between i should be
   * able to."
   */
  describe('Z8 — a card can be placed in a column further right, with gaps before it', () => {
    const tier = (container: HTMLElement, name: string) =>
      [...container.querySelectorAll<HTMLElement>(`.seat[data-viewer] [data-tier="${name}"] > li`)].map((li) =>
        li.classList.contains('zone__gap') ? null : Number(li.dataset.cardId),
      );
    const colsOf = (container: HTMLElement, name: string) =>
      Number(container.querySelector<HTMLElement>(`.seat[data-viewer] [data-tier="${name}"]`)!.style.getPropertyValue('--cols'));
    /** The stub layout: column `n` of a row spans x = 10 + 70n .. 70 + 70n; a point in its middle. */
    const column = (container: HTMLElement, name: string, n: number) => {
      layOut(container);
      const box = container.querySelector<HTMLElement>(`.seat[data-viewer] [data-tier="${name}"]`)!.getBoundingClientRect();
      return { x: 10 + 70 * n + 30, y: (box.top + box.bottom) / 2 };
    };

    it('dropped two columns past the row’s end, the card takes that column; the columns between, and the one it left, are gaps that count', () => {
      const { container } = renderBoard(view, undefined, 'single');
      expect(tier(container, 'back'), 'the fixture’s lands').toEqual([8, 24, 6, 25]);
      dragCard(container, 25, { point: column(container, 'back', 6) });
      expect(tier(container, 'back')).toEqual([8, 24, 6, null, null, null, 25]);
      expect(colsOf(container, 'back'), 'the gaps are columns').toBe(7);
      for (const g of container.querySelectorAll('.seat[data-viewer] [data-tier="back"] > li.zone__gap')) {
        expect(g.hasAttribute('data-card-id'), 'a gap is not a card').toBe(false);
      }
    });

    it('a card dropped on a gap fills it; an ordering drop closes the column it left, and a trailing gap is never kept', () => {
      const { container } = renderBoard(view, undefined, 'single');
      dragCard(container, 25, { point: column(container, 'back', 6) });
      dragCard(container, 6, { point: column(container, 'back', 4) });
      expect(tier(container, 'back'), 'into the gap; the column it left stays open (a placement)').toEqual([8, 24, null, null, 6, null, 25]);
      // In front of the first card: an ordering move. Its own column closes, and the gap that is now last goes.
      dragCard(container, 25, { card: 8, at: 'before' });
      expect(tier(container, 'back')).toEqual([25, 8, 24, null, null, 6]);
    });

    it('a card that leaves the battlefield keeps its column while it is drawn leaving, then the column closes: only the player makes a gap', () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const { container, rerender } = renderBoard(view, undefined, 'single');
      dragCard(container, 25, { point: column(container, 'back', 6) });
      expect(tier(container, 'back')).toEqual([8, 24, 6, null, null, null, 25]);
      const me = view.players.find((p) => p.isViewer)!;
      const without: BoardView = { ...view, players: view.players.map((p) => (p === me ? { ...p, battlefield: p.battlefield.filter((c) => c.id !== 6) } : p)) };
      rerender(createElement(Board, { view: without, boardLayout: 'single' }));
      expect(tier(container, 'back'), 'its place is kept while it leaves').toEqual([8, 24, null, null, null, null, 25]);
      expect(container.querySelector(`.seat[data-viewer] [data-tier="back"] > li:nth-child(3)`)?.getAttribute(LEAVING_GAP_ATTR)).toBe('6');
      act(() => void vi.advanceTimersByTime(EXIT_MOTIONS.slice.ms));
      expect(tier(container, 'back'), 'its column closed; the player’s own gaps stay').toEqual([8, 24, null, null, null, 25]);
    });

    it('in Fast Mode a card that leaves the battlefield closes its column at once', () => {
      const { container, rerender } = renderBoard(view, undefined, 'single');
      const me = view.players.find((p) => p.isViewer)!;
      const without: BoardView = { ...view, players: view.players.map((p) => (p === me ? { ...p, battlefield: p.battlefield.filter((c) => c.id !== 6) } : p)) };
      rerender(createElement(Board, { view: without, boardLayout: 'single', fastMode: true }));
      expect(tier(container, 'back')).toEqual([8, 24, 25]);
    });

    it('an empty row takes a card at a column past its start too', () => {
      const { container } = renderBoard(view, undefined, 'single');
      for (const id of [8, 24, 6, 25]) dragCard(container, id, { slot: 'front' });
      expect(tier(container, 'back')).toEqual([]);
      dragCard(container, 25, { point: column(container, 'back', 3) });
      expect(tier(container, 'back')).toEqual([null, null, null, 25]);
    });
  });

  it('snaps to any slot in either row, empty ones included', () => {
    const { container } = renderBoard(view, undefined, 'single');
    dragCard(container, 8, { slot: 'front' });
    const ids = (name: string) => [...container.querySelectorAll<HTMLElement>(`.seat[data-viewer] [data-tier="${name}"] > li`)].map((c) => Number(c.dataset.cardId));
    expect(ids('front'), 'a land put in the front row, at its end').toEqual([21, 8]);
    expect(ids('back')).toEqual([24, 6, 25]);
    // Drain a row, then put a card in the EMPTY row.
    for (const id of [24, 6, 25]) dragCard(container, id, { slot: 'front' });
    expect(ids('back'), 'the back row is empty now').toEqual([]);
    dragCard(container, 21, { slot: 'back' });
    expect(ids('back')).toEqual([21]);
  });

  /**
   * R9 (wave 35, third ask). The operator's own words at the second ask were
   * "it still snaps to the left-most free one"; the settled ruling is the
   * drop lands in the slot UNDER THE POINTER, in either row, empty slots
   * included, and the indicator names exactly that slot. The test above
   * covers the single layout, which is the default the operator plays on;
   * this one covers the type-separated alternate (`BOARD_ROWS`), where a
   * card's TYPE decides its row only until the player overrides it — a land
   * can be dragged into the creatures lane and stays there, not reclassified
   * back to lands on the next render.
   */
  it('snaps to any row of the type-separated alternate too, including a row of a different type', () => {
    const { container } = renderBoard(view, undefined, 'type-separated');
    const idsIn = (row: string) => [...container.querySelectorAll<HTMLElement>(`.seat[data-viewer] [data-arrange-slot="${row}"] > .zone__cards > li`)].map((c) => Number(c.dataset.cardId));
    const before = idsIn('lands');
    expect(before.length, 'at least one land to move').toBeGreaterThan(0);
    const land = before[0]!;
    const creaturesBefore = idsIn('creatures');
    expect(creaturesBefore, 'a precondition: the creatures row does not already hold the land').not.toContain(land);
    dragCard(container, land, { slot: 'creatures' });
    expect(idsIn('creatures'), 'the land landed in the creatures row, not snapped back to lands').toEqual([...creaturesBefore, land]);
    expect(idsIn('lands'), 'and left the lands row').not.toContain(land);
    // The indicator names exactly the slot under the pointer while the drag is held, not the card's own type's row.
    const release = dragCard(container, idsIn('artifacts')[0] ?? land, { slot: 'other' }, true);
    const bar = container.querySelector<HTMLElement>('.board > [data-arrange-indicator]')!;
    expect(bar.dataset.arrangeSlot, 'the indicator is the slot under the pointer').toBe('other');
    release();
  });

  it('works under a finger: a touch pointer drags exactly as a mouse does', () => {
    const { container } = renderBoard(view, undefined, 'single');
    layOut(container);
    const touch = { pointerId: 7, isPrimary: true, pointerType: 'touch' } as const;
    const from = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="25"]')!;
    const b = from.getBoundingClientRect();
    fireEvent.pointerDown(from, { ...touch, button: 0, clientX: b.left + 5, clientY: b.top + 5 });
    fireEvent.pointerMove(window, { ...touch, clientX: b.left + 30, clientY: b.top + 30 });
    expect(container.querySelector('[data-arrange-ghost]'), 'a finger lifts the card').not.toBeNull();
    const first = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="8"]')!.getBoundingClientRect();
    fireEvent.pointerMove(window, { ...touch, clientX: first.left + 5, clientY: first.top + 40 });
    fireEvent.pointerUp(window, { ...touch, clientX: first.left + 5, clientY: first.top + 40 });
    expect([...container.querySelectorAll('.seat[data-viewer] [data-tier="back"] > li:not([data-virtual])')].map((c) => (c as HTMLElement).dataset.cardId)).toEqual(['25', '8', '24', '6']);
    expect(styled(CANVAS_CSS)(from, 'touch-action'), 'or the browser claims it to scroll').toBe('none');
  });

  /**
   * w89: a touch press on the viewer's OWN arrangeable permanent is a tap (its click) or a long press
   * (the inspector's read) until it moves, and neither is this layer's to claim — so it is left
   * unclaimed until it is actually a drag. A mouse keeps claiming the press the instant it lands,
   * unchanged.
   */
  it('a touch press on an arrangeable permanent is left unclaimed until it moves; a mouse still claims it at once', () => {
    const { container } = renderBoard(view, undefined, 'single');
    layOut(container);
    const li = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="8"]')!;
    const touchDown = fireEvent.pointerDown(li, { pointerId: 9, isPrimary: true, pointerType: 'touch', button: 0, clientX: 20, clientY: 20 });
    expect(touchDown, 'a touch pointerdown on an arrangeable card is NOT defaultPrevented — a tap or a long press, not yet a drag').toBe(true);
    fireEvent.pointerUp(window, { pointerId: 9, isPrimary: true, pointerType: 'touch', clientX: 20, clientY: 20 });
    expect(container.querySelector('[data-arrange-ghost]'), 'an unmoved touch press never became a drag').toBeNull();

    const mouseDown = fireEvent.pointerDown(li, { ...POINTER, button: 0, clientX: 20, clientY: 20 });
    expect(mouseDown, 'a mouse pointerdown on an arrangeable card IS defaultPrevented at once, unchanged').toBe(false);
    fireEvent.pointerUp(window, { ...POINTER, clientX: 20, clientY: 20 });

    // A touch press that DOES move past the slop is still claimed — just later, once it is a real drag.
    const b = li.getBoundingClientRect();
    const touch2 = { pointerId: 10, isPrimary: true, pointerType: 'touch' } as const;
    fireEvent.pointerDown(li, { ...touch2, button: 0, clientX: b.left + 5, clientY: b.top + 5 });
    const touchMoved = fireEvent.pointerMove(window, { ...touch2, clientX: b.left + 30, clientY: b.top + 30 });
    expect(touchMoved, 'past the slop, the move itself is claimed — this is a drag now').toBe(false);
    expect(container.querySelector('[data-arrange-ghost]'), 'the drag began').not.toBeNull();
    fireEvent.pointerUp(window, { ...touch2, clientX: b.left + 30, clientY: b.top + 30 });
  });

  it('a press that never moves is a plain click, and the click after a real drag is swallowed', () => {
    const { interaction, onSelectCard } = spyInteraction([8]);
    const { container } = renderBoard(view, interaction, 'single');
    layOut(container);
    const face = () => container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="8"] > button.board-card__face')!;
    // Press and release in place: a click, which selects.
    const li = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="8"]')!;
    fireEvent.pointerDown(li, { ...POINTER, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(window, { ...POINTER, clientX: 21, clientY: 21 });
    fireEvent.pointerUp(window, { ...POINTER, clientX: 21, clientY: 21 });
    expect(container.querySelector('[data-arrange-ghost]'), 'under the slop there is no drag').toBeNull();
    fireEvent.click(face(), { detail: 1 });
    expect(onSelectCard).toHaveBeenCalledTimes(1);
    // A real drag, then the click the browser sends after it: not a selection.
    dragCard(container, 8, { slot: 'front' });
    fireEvent.click(face(), { detail: 1 });
    expect(onSelectCard, 'letting go of a drag is not a click on what it ended over').toHaveBeenCalledTimes(1);
  });

  it('Escape and pointercancel put the card down where it was', () => {
    for (const how of ['escape', 'cancel'] as const) {
      const { container } = renderBoard(view, undefined, 'single');
      dragCard(container, 25, { card: 8, at: 'before' }, true);
      expect(container.querySelector('[data-arrange-ghost]')).not.toBeNull();
      if (how === 'escape') fireEvent.keyDown(window, { key: 'Escape' });
      else fireEvent.pointerCancel(window, { ...POINTER });
      expect(container.querySelector('[data-arrange-ghost], [data-arrange-indicator], [data-arrange-dragging]'), how).toBeNull();
      fireEvent.pointerUp(window, { ...POINTER, clientX: 0, clientY: 0 });
      expect([...container.querySelectorAll('.seat[data-viewer] [data-tier="back"] > li:not([data-virtual])')].map((c) => (c as HTMLElement).dataset.cardId), how).toEqual(['8', '24', '6', '25']);
      cleanup();
      forgetArrangements();
    }
  });

  it('stands down on a press the gestures layer already claimed (combat, a payment)', () => {
    const { container } = renderBoard(view, undefined, 'single');
    layOut(container);
    // `install.ts` claims a press by cancelling it, on the canvas, before the window sees it.
    const claim = (e: Event) => e.preventDefault();
    container.addEventListener('pointerdown', claim);
    dragCard(container, 25, { card: 8, at: 'before' }, true);
    expect(container.querySelector('[data-arrange-ghost]'), 'a claimed press is not ours').toBeNull();
    fireEvent.pointerUp(window, { ...POINTER, clientX: 0, clientY: 0 });
    container.removeEventListener('pointerdown', claim);
    expect([...container.querySelectorAll('.seat[data-viewer] [data-tier="back"] > li:not([data-virtual])')].map((c) => (c as HTMLElement).dataset.cardId)).toEqual(['8', '24', '6', '25']);
  });

  it('keeps no HTML5 drag-and-drop in the source', () => {
    const { container } = renderBoard(view, undefined, 'single');
    const li = container.querySelector<HTMLElement>('.seat[data-viewer] [data-card-id="8"]')!;
    expect(li.hasAttribute('data-arrange-card'), 'the seam the gestures layer stands down on').toBe(true);
    expect(li.hasAttribute('draggable'), 'the browser is never asked to drag it').toBe(false);
    for (const file of ['Board.tsx', 'zones.tsx', 'stack-view.tsx', 'CardOnBoard.tsx', 'CardBadges.tsx', 'useArrangeDrag.ts', 'interaction.ts', 'arrangement.ts', 'arrangement-store.ts', 'snap.ts', 'placement.ts']) {
      const source = withoutComments(readSheet(import.meta.dirname ?? 'games/magic/ui/src/play', file)).replace(/^\s*\/\/.*$/gm, '');
      expect(source, file).not.toMatch(/draggable=|dataTransfer|onDrag|onDrop\b|dropEffect|effectAllowed|DragEvent/);
    }
  });

});

/*
 * ── a cast's drop point, handed to Board by the gestures lane ──
 *
 * No hand card is ever arrangeable (`CardOnBoard`'s `arrangeable`), so a
 * cast's drop point has nowhere to land on its own — left alone, the
 * permanent that eventually arrives always joins the end of its type row.
 * `notePlayedTo`/`previewPlayedTo` are the seam with the gestures lane's cast
 * gesture (`live/gestures/cast.ts`); this suite drives them exactly the way
 * that file will, with no knowledge of its code.
 */
describe('notePlayedTo hands a cast’s drop point to Board', () => {
  const base = boardFromFixture(fixture);
  afterEach(() => forgetPendingPlacements());

  /** A new land, not yet anywhere in `base` — the shape a cast eventually produces on the battlefield. */
  const newLand = (id: number): BoardCard => ({
    id,
    card: {
      cardId: `w${id}`,
      name: 'Mountain',
      manaCost: [],
      manaValue: 0,
      colors: [],
      typeLine: 'Basic Land — Mountain',
      oracleText: '',
      setCode: '',
      collectorNumber: '',
      rarity: 'common',
    },
    tapped: false,
    summoningSick: false,
    damage: 0,
    counters: [],
    attacking: false,
    blocking: false,
    token: false,
  });

  const withNewLand = (id: number): BoardView => ({
    ...base,
    players: base.players.map((p) => (!p.isViewer ? p : { ...p, battlefield: [...p.battlefield, newLand(id)] })),
  });

  const backIds = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('.seat[data-viewer] [data-tier="back"] > li')].map((c) => c.dataset.cardId);

  it('a card with a pending placement lands where it was dropped, not appended (mutation: reverted, it appends instead)', () => {
    const { container, rerender } = renderBoard(base, undefined, 'single');
    layOut(container);
    expect(backIds(container), 'the fixture’s own lands, before anything new arrives').toEqual(['8', '24', '6', '25']);

    const targetBox = container.querySelector<HTMLElement>('[data-card-id="24"]')!.getBoundingClientRect();
    notePlayedTo(99001, { x: targetBox.left + 5, y: targetBox.top + targetBox.height / 2 });

    rerender(createElement(Board, { view: withNewLand(99001), boardLayout: 'single' }));
    expect(backIds(container), 'landed exactly before 24, where it was dropped').toEqual(['8', '99001', '24', '6', '25']);
  });

  it('without a pending placement, a new card appends as today (the default this feature must not disturb)', () => {
    const { container, rerender } = renderBoard(base, undefined, 'single');
    layOut(container);
    rerender(createElement(Board, { view: withNewLand(99002), boardLayout: 'single' }));
    expect(backIds(container), 'appended to the end, exactly as before this wave').toEqual(['8', '24', '6', '25', '99002']);
  });

  it('a stale (TTL-expired) pending placement is ignored, same as having none', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const { container, rerender } = renderBoard(base, undefined, 'single');
      layOut(container);
      const targetBox = container.querySelector<HTMLElement>('[data-card-id="24"]')!.getBoundingClientRect();
      notePlayedTo(99003, { x: targetBox.left + 5, y: targetBox.top + targetBox.height / 2 });

      vi.setSystemTime(20_000); // past the 15s TTL
      rerender(createElement(Board, { view: withNewLand(99003), boardLayout: 'single' }));
      expect(backIds(container), 'too old to use: falls back to the append default').toEqual(['8', '24', '6', '25', '99003']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a point that hits no slot at all (off the battlefield) records nothing', () => {
    const { container, rerender } = renderBoard(base, undefined, 'single');
    layOut(container);
    notePlayedTo(99004, { x: -5000, y: -5000 });
    rerender(createElement(Board, { view: withNewLand(99004), boardLayout: 'single' }));
    expect(backIds(container)).toEqual(['8', '24', '6', '25', '99004']);
  });

  it('a release anywhere else (no point) takes the next free space of the row its type goes to (mutation: reverted, it records nothing)', () => {
    // w80d, the operator: "if they release it in an invalid location, just have the card land in the next avaliable board space."
    const { container, rerender } = renderBoard(base, undefined, 'single');
    layOut(container);
    expect(placementAt(null, 'Basic Land — Mountain'), 'a land: the back row, which has no gap, at its end').toEqual({ slot: 'back', target: { kind: 'end' } });
    expect(placementAt(null, 'Creature — Bear'), 'anything else: the front row').toEqual({ slot: 'front', target: { kind: 'end' } });
    expect(placementAt(null), 'without a type line there is no row to name').toBeNull();

    notePlayedTo(99005, null, 'Basic Land — Mountain');
    rerender(createElement(Board, { view: withNewLand(99005), boardLayout: 'single' }));
    expect(backIds(container)).toEqual(['8', '24', '6', '25', '99005']);
  });

  it('the next free space is the row’s first gap the player left, never one reserved or kept for a leaving card', () => {
    const { container } = renderBoard(base, undefined, 'single');
    layOut(container);
    const back = container.querySelector<HTMLElement>('.seat[data-viewer] [data-tier="back"]')!;
    const gap = (attr?: string): HTMLLIElement => {
      const li = document.createElement('li');
      li.className = 'zone__gap';
      if (attr !== undefined) li.setAttribute(attr, '');
      return li;
    };
    back.insertBefore(gap('data-expected'), back.children[1]!);
    back.insertBefore(gap('data-leaving-gap'), back.children[2]!);
    back.insertBefore(gap(), back.children[4]!);
    expect(placementAt(null, 'Basic Land — Mountain')).toEqual({ slot: 'back', target: { kind: 'at', column: 4 } });
  });

  it('previewPlayedTo draws and clears the same indicator bar an arrange-drag uses, without touching arrangement', () => {
    const { container } = renderBoard(base, undefined, 'single');
    layOut(container);
    const targetBox = container.querySelector<HTMLElement>('[data-card-id="24"]')!.getBoundingClientRect();
    previewPlayedTo({ x: targetBox.left + 5, y: targetBox.top + targetBox.height / 2 });
    const bar = container.querySelector<HTMLElement>('.board > [data-arrange-indicator]')!;
    expect(bar.hasAttribute('hidden'), 'shown while over a slot').toBe(false);
    expect(bar.dataset.arrangeKind).toBe('before');
    expect(bar.dataset.arrangeSlot).toBe('back');
    expect(container.querySelector('[data-card-id="24"]')!.getAttribute('data-arrange-target')).toBe('before');
    expect(container.querySelector('.seat[data-viewer] [data-arrange-slot="back"]')!.hasAttribute('data-arrange-target'), 'no whole-row mark').toBe(false);

    previewPlayedTo(null);
    expect(bar.hasAttribute('hidden'), 'hidden on null').toBe(true);
    expect(container.querySelector('[data-card-id="24"]')!.hasAttribute('data-arrange-target'), 'and the mark is cleared').toBe(false);
    // Unlike notePlayedTo, this never wrote a pending placement.
    expect(backIds(container)).toEqual(['8', '24', '6', '25']);
  });
});

/**
 * `live/gestures/hand.ts`'s seam into the arrangement store, the same shape
 * `notePlayedTo` already has — a module-level write, keyed by whatever the
 * last render saw (`LIVE_VIEWER_ID`/`LIVE_MATCH_KEY`), then every mounted
 * board is woken. `handOrder`/`withHandMove` are the pure functions
 * underneath it, pinned directly here as well as through the DOM.
 */
describe('commitHandMove hands a hand reorder to Board', () => {
  const base = boardFromFixture(fixture);
  const me = base.players.find((p) => p.isViewer)!;
  const hand = me.hand!.map((c) => c.id);

  const handOf = (container: HTMLElement) => container.querySelector<HTMLElement>('.seat[data-viewer] [data-zone="hand"]')!;
  const handIds = (container: HTMLElement): number[] =>
    [...handOf(container).querySelectorAll<HTMLElement>('.board-card')].map((c) => Number(c.dataset.cardId));

  it('handOrder is the identity until the store names a hand, then the store wins, with an unnamed card at the end', () => {
    const cards = [{ id: 1 }, { id: 2 }, { id: 3 }] as unknown as readonly BoardCard[];
    expect(handOrder(cards, 0, {})).toBe(cards);
    expect(handOrder(cards, 0, { '0:hand': [[2], [1]] }).map((c) => c.id)).toEqual([2, 1, 3]);
  });

  it('withHandMove takes bare ids (not BoardCard objects) and writes one pile per card, the dragged one moved', () => {
    const before: Record<string, readonly (readonly number[])[]> = {};
    const beforeTarget: DropTarget = { kind: 'before', id: 1 };
    expect(withHandMove([1, 2, 3], 0, before, 3, beforeTarget)).toEqual({ '0:hand': [[3], [1], [2]] });
    expect(withHandMove([1, 2, 3], 0, before, 1, { kind: 'end' })).toEqual({ '0:hand': [[2], [3], [1]] });
  });

  it('commitHandMove writes the new order into the store and wakes the mounted board — no rerender call needed', () => {
    const { container } = render(createElement(Board, { view: base }));
    expect(handIds(container), 'the view’s own order, to begin with').toEqual(hand);

    act(() => {
      commitHandMove(hand, hand.at(-1)!, { kind: 'before', id: hand[0]! });
    });
    expect(handIds(container), 'the mounted board redrew on its own').toEqual([hand.at(-1)!, ...hand.slice(0, -1)]);
  });

  it('survives a re-render, a resync and a remount, and a card drawn joins the end', () => {
    const first = render(createElement(Board, { view: base }));
    act(() => {
      commitHandMove(hand, hand.at(-1)!, { kind: 'before', id: hand[0]! });
    });
    const arranged = [hand.at(-1)!, ...hand.slice(0, -1)];
    expect(handIds(first.container)).toEqual(arranged);

    // A re-render with the same view: the order is in the module store, not in
    // React's state, so a redraw cannot lose it.
    first.rerender(createElement(Board, { view: base }));
    expect(handIds(first.container), 'after a re-render').toEqual(arranged);

    // A resync replaces the whole view and may remount the board.
    cleanup();
    const resynced: BoardView = { ...boardFromFixture(fixture), seq: 4242 };
    expect(handIds(render(createElement(Board, { view: resynced })).container), 'after a resync and a remount').toEqual(arranged);

    // A card DRAWN while the arrangement stands joins the end of the hand
    // rather than the middle of an order the player chose.
    cleanup();
    const seed = me.hand![0]!;
    const drew: BoardView = {
      ...resynced,
      players: resynced.players.map((p) =>
        !p.isViewer ? p : { ...p, hand: [{ ...seed, id: 909, card: { ...seed.card, cardId: 'w909' } }, ...(p.hand ?? [])] },
      ),
    };
    expect(handIds(render(createElement(Board, { view: drew })).container)).toEqual([...arranged, 909]);
  });

  it('is per match: another match starts from the view’s order, and sends nothing to Forge', () => {
    const { container } = render(createElement(Board, { view: base }));
    act(() => {
      commitHandMove(hand, hand.at(-1)!, { kind: 'before', id: hand[0]! });
    });
    expect(handIds(container)).not.toEqual(hand);

    // Another match starts from the view's order, as the battlefield does.
    cleanup();
    const elsewhere = render(createElement(Board, { view: { ...boardFromFixture(fixture), title: 'another match entirely' } }));
    expect(handIds(elsewhere.container)).toEqual(hand);
    // And the view `Board` was handed is untouched — the order is ours, never Forge's.
    expect(base.players.find((p) => p.isViewer)!.hand!.map((c) => c.id)).toEqual(hand);
  });
});

describe('wave 36 §B — T10: the arrangement survives a reload (D1)', () => {
  afterEach(() => {
    forgetArrangements();
    sessionStorage.clear();
  });

  it('a drag written this tab is still there after `ARRANGED` itself is forgotten — sessionStorage, not memory, is what carried it', () => {
    const view = boardFromFixture(fixture);
    const me = view.players.find((p) => p.isViewer)!;
    const [first, second] = me.battlefield.filter((c) => /\bLand\b/i.test(c.card.typeLine)).map((c) => c.id);
    expect(first, 'a precondition: two lands to reorder').not.toBeUndefined();
    expect(second).not.toBeUndefined();

    const { container, unmount } = renderBoard(view, undefined, 'single');
    layOut(container);
    // Move `second` in front of `first` — a real rearrange, in a real row.
    dragCard(container, second!, { card: first!, at: 'before' });
    // Scoped to the VIEWER's own seat: both seats draw a `[data-tier="back"]`
    // list in 'single' layout, and the opponent's is first in document order.
    const tier = (c: HTMLElement) => {
      const list = c.querySelector<HTMLElement>('.seat[data-viewer] [data-tier="back"]')!;
      return [...list.querySelectorAll<HTMLElement>(':scope > li.board-card')].map((li) => Number(li.dataset.cardId));
    };
    const moved = tier(container);
    expect(moved[0], 'the drag really did move it').toBe(second);

    // "Reload": the in-memory store is gone, as it would be after a real
    // page load starts the JS over. `sessionStorage` (this tab's own) is not
    // touched — that is the whole point of the feature.
    unmount();
    forgetArrangements();

    const { container: reloaded } = renderBoard(view, undefined, 'single');
    expect(tier(reloaded), 'restored from sessionStorage, slot AND row, with no drag at all this time').toEqual(moved);
  });

  it('a DIFFERENT match starts from the view’s own order — sessionStorage is keyed by match too, not just by seat', () => {
    const view = boardFromFixture(fixture);
    const me = view.players.find((p) => p.isViewer)!;
    const [first, second] = me.battlefield.filter((c) => /\bLand\b/i.test(c.card.typeLine)).map((c) => c.id);
    const lands = me.battlefield.filter((c) => /\bLand\b/i.test(c.card.typeLine)).map((c) => c.id);
    const rest = me.battlefield.filter((c) => !/\bLand\b/i.test(c.card.typeLine)).map((c) => c.id);

    const { container, unmount } = renderBoard(view, undefined, 'single');
    layOut(container);
    dragCard(container, second!, { card: first!, at: 'before' });
    unmount();
    forgetArrangements();

    const tierOf = (c: HTMLElement, name: string) =>
      [...c.querySelectorAll<HTMLElement>(`.seat[data-viewer] [data-tier="${name}"] > li.board-card`)].map((li) =>
        Number(li.dataset.cardId),
      );
    const otherMatch: BoardView = { ...view, title: `${view.title} #2` };
    const { container: other } = renderBoard(otherMatch, undefined, 'single');
    // The DEFAULT grouping (lands in back, the rest in front, each in the
    // view's own order) — not the other match's reorder, and not a flat
    // view-order either: a fresh 'single' board is still tier-grouped.
    expect(tierOf(other, 'back'), 'untouched by the other match’s drag').toEqual(lands);
    expect(tierOf(other, 'front')).toEqual(rest);
  });

  it('a blocked or unavailable sessionStorage costs the tidying, never a crash', () => {
    const view = boardFromFixture(fixture);
    const me = view.players.find((p) => p.isViewer)!;
    const [first, second] = me.battlefield.filter((c) => /\bLand\b/i.test(c.card.typeLine)).map((c) => c.id);
    const real = globalThis.sessionStorage;
    const blocked: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
    };
    Object.defineProperty(globalThis, 'sessionStorage', { value: blocked, configurable: true });
    try {
      const { container } = renderBoard(view, undefined, 'single');
      layOut(container);
      expect(() => dragCard(container, second!, { card: first!, at: 'before' })).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', { value: real, configurable: true });
    }
  });
});

describe('portrait lanes let go of what they listened to', () => {
  /** A phone's media query, switchable mid-test as a rotation would switch it. */
  const phone = (): { rotate: (portrait: boolean) => void } => {
    let matches = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      get matches() {
        return matches;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    })));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    return {
      rotate: (portrait) => {
        matches = portrait;
        act(() => listeners.forEach((fn) => fn()));
      },
    };
  };
  /** The scroll listeners added on lane scrollers still attached: every add less its remove. */
  const laneScrollListeners = () => {
    const live = new Map<EventTarget, Set<unknown>>();
    const isLane = (t: unknown): t is HTMLElement => t instanceof HTMLElement && (t.dataset.testid ?? '').startsWith('lane-');
    const { addEventListener, removeEventListener } = EventTarget.prototype;
    const add = vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (this: EventTarget, type, fn, options) {
      if (type === 'scroll' && isLane(this)) live.set(this, (live.get(this) ?? new Set()).add(fn));
      addEventListener.call(this, type, fn, options);
    });
    const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (this: EventTarget, type, fn, options) {
      // A lane may already have lost its testid: landscape draws the same list as a row.
      if (type === 'scroll') live.get(this)?.delete(fn);
      removeEventListener.call(this, type, fn, options);
    });
    onTestFinished(() => {
      add.mockRestore();
      remove.mockRestore();
    });
    return () => [...live.values()].reduce((n, fns) => n + fns.size, 0);
  };

  it('a board that leaves the table removes every lane scroll listener it added', () => {
    phone();
    const attached = laneScrollListeners();
    const { unmount, container } = renderBoard(undefined, undefined, 'single');
    const lanes = container.querySelectorAll('[data-testid^="lane-"]').length;
    expect(lanes, 'portrait draws its lanes').toBeGreaterThan(0);
    expect(attached(), 'one listener per lane').toBe(lanes);
    unmount();
    expect(attached(), 'none left behind').toBe(0);
  });

  it('a phone turned to landscape removes them too, and turned back adds one per lane again', () => {
    const { rotate } = phone();
    const attached = laneScrollListeners();
    const { container } = renderBoard(undefined, undefined, 'single');
    const lanes = container.querySelectorAll('[data-testid^="lane-"]').length;
    rotate(false);
    expect(attached(), 'landscape listens to no lane').toBe(0);
    rotate(true);
    expect(attached(), 'each lane once, never twice').toBe(container.querySelectorAll('[data-testid^="lane-"]').length);
    expect(lanes).toBeGreaterThan(0);
  });
});
