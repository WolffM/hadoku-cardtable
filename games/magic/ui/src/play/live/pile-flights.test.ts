// @vitest-environment jsdom
/* Cards between a library and a pile (`pile-flights.ts`): which cards a frame moved, how a run is timed, and the copies flown. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';

import type { BoardPlayer } from '../board-view.ts';
import { boardCard, boardPlayer, boardView } from '../board-view.testing.ts';
import { LANDING_ATTR } from './departures.ts';
import { boardStage } from '../motion.ts';
import { installNumbers } from './numbers.ts';
import { FLIGHT_ATTR, FLIGHT_MS, flightKind, FLIGHT_STAGGER_MS, installPileFlights, pileFlightsOf, RUN_MAX_FLYERS, RUN_MAX_MS, runTiming, SET_ASIDE_VIEWS, setAsideAfter, type PileFlight } from './pile-flights.ts';

/** The board's stage, attached to the page every test draws on: `Stage.of` finds it from anything there. */
const stage = boardStage();
stage.attach(document.documentElement);

const player = (id: number, libraryIds: number[], graveyard: number[], { battlefield = [] }: { battlefield?: number[] } = {}): BoardPlayer =>
  boardPlayer(id, { isViewer: id === 0, libraryCount: libraryIds.length, libraryIds, battlefield: battlefield.map((c) => boardCard(c)), graveyard: graveyard.map((c) => boardCard(c)) });

describe('pileFlightsOf: out of a library', () => {
  it('finds nothing without a view before', () => {
    expect(pileFlightsOf(null, boardView([player(0, [1, 2], [])]))).toEqual([]);
  });

  it('a card that left a library and is in a graveyard in the same frame is milled, top of the library first', () => {
    const before = boardView([player(0, [10, 11, 12, 13], [5]), player(1, [20, 21], [])]);
    // Forge's graveyard order is its own; the run is the library's order.
    const after = boardView([player(0, [13], [5, 12, 10, 11]), player(1, [20, 21], [])]);
    expect(pileFlightsOf(before, after)).toEqual([
      { cardId: 10, way: 'out', pile: 'graveyard', fromPlayerId: 0, toPlayerId: 0, index: 0 },
      { cardId: 11, way: 'out', pile: 'graveyard', fromPlayerId: 0, toPlayerId: 0, index: 1 },
      { cardId: 12, way: 'out', pile: 'graveyard', fromPlayerId: 0, toPlayerId: 0, index: 2 },
    ]);
  });

  it("the other seat's library is milled the same way", () => {
    const before = boardView([player(0, [10], []), player(1, [20, 21, 22], [])]);
    const after = boardView([player(0, [10], []), player(1, [22], [20, 21])]);
    expect(pileFlightsOf(before, after).map((m) => [m.cardId, m.fromPlayerId, m.toPlayerId])).toEqual([
      [20, 1, 1],
      [21, 1, 1],
    ]);
  });

  it('a card already in a graveyard, a draw, a discard or a permanent dying is no mill', () => {
    const before = boardView([player(0, [10, 11], [5], { battlefield: [7] }), player(1, [], [])]);
    // 10 drawn (to a hand, gone from both), 7 died, 5 was there already.
    const after = boardView([player(0, [11], [5, 7]), player(1, [], [])]);
    expect(pileFlightsOf(before, after)).toEqual([]);
  });

  it('carries the card art id, for the art to decode before it flies', () => {
    const milled = boardCard(10, { card: { scryfallId: 'abc' } });
    const before = boardView([player(0, [10], [])]);
    const after = boardView([{ ...player(0, [], []), graveyard: [milled] }]);
    expect(pileFlightsOf(before, after)[0]?.scryfallId).toBe('abc');
  });

  it('a view with no library ids (no library known) finds nothing', () => {
    const before = boardView([{ ...player(0, [], []), libraryIds: undefined }]);
    expect(pileFlightsOf(before, boardView([player(0, [], [10])]))).toEqual([]);
  });
});

describe('pileFlightsOf: into a library', () => {
  /** A seat with a hand: `hand` its cards when the viewer sees it, else null and `handCount` backs. */
  const seat = (id: number, libraryIds: number[], o: { graveyard?: number[]; exile?: number[]; hand?: number[] | null; handCount?: number; battlefield?: number[] } = {}): BoardPlayer =>
    boardPlayer(id, {
      isViewer: id === 0,
      libraryCount: libraryIds.length,
      libraryIds,
      graveyard: (o.graveyard ?? []).map((c) => boardCard(c)),
      exile: (o.exile ?? []).map((c) => boardCard(c)),
      battlefield: (o.battlefield ?? []).map((c) => boardCard(c)),
      hand: o.hand === null ? null : (o.hand ?? []).map((c) => boardCard(c)),
      handCount: o.handCount ?? (o.hand ?? []).length,
    });
  const into = (fs: PileFlight[]): [number, string, number, number][] => fs.filter((f) => f.way === 'in').map((f) => [f.cardId, f.pile, f.fromPlayerId, f.toPlayerId]);

  it('a graveyard shuffled back (Elixir of Immortality) flies from that graveyard, each card in its library order', () => {
    const before = boardView([seat(0, [1, 2], { graveyard: [10, 11] }), seat(1, [3], { hand: null })]);
    const after = boardView([seat(0, [11, 1, 10, 2]), seat(1, [3], { hand: null })]);
    expect(into(pileFlightsOf(before, after))).toEqual([
      [11, 'graveyard', 0, 0],
      [10, 'graveyard', 0, 0],
    ]);
  });

  it('a card out of an exile into a library flies from that exile', () => {
    const before = boardView([seat(0, [1], { exile: [10] }), seat(1, [], { hand: null })]);
    const after = boardView([seat(0, [1, 10]), seat(1, [], { hand: null })]);
    expect(into(pileFlightsOf(before, after))).toEqual([[10, 'exile', 0, 0]]);
  });

  it('the viewer’s own put-back (Brainstorm): the hand cards it saw, flown from the hand', () => {
    const before = boardView([seat(0, [1, 2], { hand: [10, 11, 12] }), seat(1, [], { hand: null })]);
    const after = boardView([seat(0, [12, 10, 1, 2], { hand: [11] }), seat(1, [], { hand: null })]);
    expect(into(pileFlightsOf(before, after))).toEqual([
      [12, 'hand', 0, 0],
      [10, 'hand', 0, 0],
    ]);
  });

  it('the other seat’s put-back: cards it never saw, one of that hand’s backs for each card the hand shrank by', () => {
    const before = boardView([seat(0, [1], { hand: [] }), seat(1, [2, 3], { hand: null, handCount: 5 })]);
    const after = boardView([seat(0, [1], { hand: [] }), seat(1, [40, 41, 2, 3], { hand: null, handCount: 3 })]);
    expect(into(pileFlightsOf(before, after))).toEqual([
      [40, 'hand', 1, 1],
      [41, 'hand', 1, 1],
    ]);
    const one = boardView([seat(0, [1], { hand: [] }), seat(1, [40, 41, 2, 3], { hand: null, handCount: 4 })]);
    expect(into(pileFlightsOf(before, one)), 'no more backs than the hand shrank by').toEqual([[40, 'hand', 1, 1]]);
  });

  it('a mulligan is no put-back: the whole hand going back and a new one drawn in one view flies nothing', () => {
    const before = boardView([seat(0, [1, 2, 3, 4], { hand: [10, 11, 12] }), seat(1, [], { hand: null })]);
    const after = boardView([seat(0, [11, 4, 10, 12], { hand: [1, 2, 3] }), seat(1, [], { hand: null })]);
    expect(into(pileFlightsOf(before, after))).toEqual([]);
  });

  it('a card looked at and kept on top (a scry) never left its library: no flight, from a hidden hand or anywhere', () => {
    const before = boardView([seat(0, [10, 1], { hand: [] }), seat(1, [], { hand: null, handCount: 3 })]);
    const looking = boardView([seat(0, [1], { hand: [] }), seat(1, [], { hand: null, handCount: 3 })]);
    const aside = setAsideAfter(before, looking);
    // The other seat casts a spell from its hand in the same view: its hand shrank, but the card is the library's own.
    const back = boardView([seat(0, [10, 1], { hand: [] }), seat(1, [], { hand: null, handCount: 2 })]);
    expect(into(pileFlightsOf(looking, back, aside))).toEqual([]);
  });

  it('off a battlefield or the stack into a library is not a pile flight: departures and the stack draw those', () => {
    const before = boardView([seat(0, [1], { battlefield: [10] }), seat(1, [], { hand: null })]);
    const after = boardView([seat(0, [10, 1]), seat(1, [], { hand: null })]);
    expect(into(pileFlightsOf(before, after))).toEqual([]);
  });

  it('a card off a library’s top into an exile flies there, as a mill flies to a graveyard', () => {
    const before = boardView([seat(0, [10, 1]), seat(1, [], { hand: null })]);
    const after = boardView([seat(0, [1], { exile: [10] }), seat(1, [], { hand: null })]);
    expect(pileFlightsOf(before, after)).toEqual([{ cardId: 10, way: 'out', pile: 'exile', fromPlayerId: 0, toPlayerId: 0, index: 0 }]);
  });
});

describe('flightKind', () => {
  it('names each flight by the header’s table', () => {
    expect(flightKind({ way: 'out', pile: 'graveyard' })).toBe('mill');
    expect(flightKind({ way: 'out', pile: 'exile' })).toBe('library-exile');
    for (const pile of ['hand', 'graveyard', 'exile'] as const) expect(flightKind({ way: 'in', pile })).toBe('into-library');
  });
});

describe('a card set aside out of every zone before its graveyard', () => {
  const hand = (p: BoardPlayer, n: number): BoardPlayer => ({ ...p, handCount: n });

  it("the other screen's surveil: a looked-at card in no zone for a frame, then in the graveyard, is milled", () => {
    // Measured: Notion Rain on the screen that does not know the cards, one of the two in no zone list for a frame.
    const before = boardView([player(0, [10, 11, 12], []), player(1, [], [])]);
    const looking = boardView([player(0, [11, 12], []), player(1, [], [])]);
    const after = boardView([player(0, [12], [10, 11]), player(1, [], [])]);
    expect(pileFlightsOf(looking, after).map((m) => m.cardId)).toEqual([11]);
    const aside = setAsideAfter(before, looking);
    expect([...aside.keys()]).toEqual([10]);
    expect(pileFlightsOf(looking, after, aside).map((m) => [m.cardId, m.fromPlayerId, m.toPlayerId])).toEqual([
      [10, 0, 0],
      [11, 0, 0],
    ]);
    // In a graveyard, it is somewhere: no longer set aside.
    expect(setAsideAfter(looking, after, aside).size).toBe(0);
  });

  it('a card drawn into a hand nobody sees is never set aside, so its discard later is no mill', () => {
    const before = boardView([hand(player(0, [10, 11], []), 3)]);
    const drawn = boardView([hand(player(0, [11], []), 4)]);
    const aside = setAsideAfter(before, drawn);
    expect(aside.size).toBe(0);
    const discarded = boardView([hand(player(0, [11], [10]), 3)]);
    expect(pileFlightsOf(drawn, discarded, aside)).toEqual([]);
  });

  it("a hand that grows forgets its owner's cards set aside: one looked at and taken (Impulse) is no mill when discarded", () => {
    const before = boardView([hand(player(0, [10, 11, 12], []), 3)]);
    const looking = boardView([hand(player(0, [12], []), 3)]);
    const aside = setAsideAfter(before, looking);
    expect([...aside.keys()].sort()).toEqual([10, 11]);
    const taken = boardView([hand(player(0, [12, 11], []), 4)]);
    const after = setAsideAfter(looking, taken, aside);
    expect(after.size).toBe(0);
    expect(pileFlightsOf(taken, boardView([hand(player(0, [12, 11], [10]), 3)]), after)).toEqual([]);
  });

  it('a card put back in a library is no longer set aside, and one in no zone for long is forgotten', () => {
    const before = boardView([player(0, [10, 11], [])]);
    const looking = boardView([player(0, [11], [])]);
    const aside = setAsideAfter(before, looking);
    expect(setAsideAfter(looking, boardView([player(0, [11, 10], [])]), aside).size).toBe(0);
    let carried = aside;
    for (let i = 0; i < SET_ASIDE_VIEWS; i++) carried = setAsideAfter(looking, looking, carried);
    expect(carried.size).toBe(0);
  });
});

describe('runTiming', () => {
  it('one to three cards: full flights, one by one', () => {
    expect(runTiming(1)).toEqual({ flightMs: FLIGHT_MS, starts: [0], totalMs: FLIGHT_MS });
    const three = runTiming(3);
    expect(three.flightMs).toBe(FLIGHT_MS);
    expect(three.starts).toEqual([0, FLIGHT_STAGGER_MS, 2 * FLIGHT_STAGGER_MS]);
    expect(three.totalMs).toBeLessThanOrEqual(RUN_MAX_MS);
  });

  it('a big mill is a riffle: it ends in about a second, never ten full flights', () => {
    for (const n of [10, 13, 30, 60]) {
      const t = runTiming(n);
      expect(t.flightMs).toBeLessThan(FLIGHT_MS);
      expect(t.totalMs).toBeLessThanOrEqual(RUN_MAX_MS);
      expect(t.totalMs).toBeGreaterThan(RUN_MAX_MS * 0.8);
      const flown = t.starts.filter((s) => s !== null);
      expect(flown.length).toBe(Math.min(n, RUN_MAX_FLYERS));
      // The first and last card of the run both fly, and in order.
      expect(t.starts[0]).toBe(0);
      expect(t.starts[n - 1]).not.toBeNull();
      expect([...flown].sort((a, b) => a! - b!)).toEqual(flown);
    }
  });

  it('nothing to mill takes no time', () => {
    expect(runTiming(0).totalMs).toBe(0);
  });
});

describe('installPileFlights: out of a library', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function board(ids: number[]): HTMLElement {
    const canvas = document.createElement('div');
    canvas.innerHTML = `
      <div data-board-overlay=""></div>
      <section class="seat" data-testid="player" data-player-id="0"><div data-player-face="" data-player-id="0"></div><span data-testid="library-count"></span>
        <section data-zone="graveyard">${ids.map((id) => `<li class="board-card" data-board-card="${id}"></li>`).join('')}</section>
      </section>`;
    document.body.append(canvas);
    return canvas;
  }
  const mills = (ids: number[]): PileFlight[] => ids.map((cardId, index) => ({ cardId, way: 'out', pile: 'graveyard', fromPlayerId: 0, toPlayerId: 0, index }));
  const pile = (canvas: HTMLElement, id: number): HTMLElement => canvas.querySelector<HTMLElement>(`[data-board-card="${id}"]`)!;

  it('hides the milled cards on the pile at once, flies a copy of each, and shows each as it lands', () => {
    vi.useFakeTimers();
    const canvas = board([1, 2]);
    const handle = installPileFlights(canvas, () => false);
    const ends = handle.fly(mills([1, 2]), 100);
    expect(ends).toBe(100 + runTiming(2).totalMs);
    expect(pile(canvas, 1).hasAttribute(LANDING_ATTR)).toBe(true);
    expect(pile(canvas, 2).hasAttribute(LANDING_ATTR)).toBe(true);
    vi.advanceTimersByTime(100);
    const flying = canvas.querySelectorAll(`[${FLIGHT_ATTR}]`);
    expect([...flying].map((f) => f.getAttribute(FLIGHT_ATTR))).toEqual(['1']);
    // A copy: nothing finds it as the board's card.
    expect(flying[0]!.querySelector('[data-board-card]')).toBeNull();
    vi.advanceTimersByTime(FLIGHT_STAGGER_MS);
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length).toBe(2);
    vi.advanceTimersByTime(FLIGHT_MS - FLIGHT_STAGGER_MS);
    expect(pile(canvas, 1).hasAttribute(LANDING_ATTR)).toBe(false);
    expect(pile(canvas, 2).hasAttribute(LANDING_ATTR)).toBe(true);
    vi.advanceTimersByTime(FLIGHT_STAGGER_MS);
    expect(pile(canvas, 2).hasAttribute(LANDING_ATTR)).toBe(false);
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length).toBe(0);
    handle.dispose();
  });

  it('a big mill flies at most a riffle of copies, and every card is on the pile when it ends', () => {
    vi.useFakeTimers();
    const ids = Array.from({ length: 20 }, (_, i) => i + 1);
    const canvas = board(ids);
    const handle = installPileFlights(canvas, () => false);
    const ends = handle.fly(mills(ids), 0);
    let most = 0;
    for (let t = 0; t <= ends; t += 10) {
      most = Math.max(most, canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length);
      vi.advanceTimersByTime(10);
    }
    expect(most).toBeLessThanOrEqual(RUN_MAX_FLYERS);
    expect(ids.filter((id) => pile(canvas, id).hasAttribute(LANDING_ATTR))).toEqual([]);
    handle.dispose();
  });

  it('reduced motion: no flight, each card fades in on the pile', () => {
    vi.useFakeTimers();
    const canvas = board([1, 2, 3]);
    const handle = installPileFlights(canvas, () => true);
    const ends = handle.fly(mills([1, 2, 3]), 0);
    vi.advanceTimersByTime(1);
    expect(pile(canvas, 1).hasAttribute('data-pile-fade')).toBe(true);
    vi.advanceTimersByTime(ends);
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length).toBe(0);
    expect([1, 2, 3].filter((id) => pile(canvas, id).hasAttribute(LANDING_ATTR))).toEqual([]);
    handle.dispose();
  });

  it('dispose shows every card still hidden and takes every copy down', () => {
    vi.useFakeTimers();
    const canvas = board([1, 2]);
    const handle = installPileFlights(canvas, () => false);
    handle.fly(mills([1, 2]), 0);
    vi.advanceTimersByTime(10);
    handle.dispose();
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length).toBe(0);
    expect(pile(canvas, 1).hasAttribute(LANDING_ATTR)).toBe(false);
  });
});

describe('installPileFlights: into a library', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  /** One seat (the viewer's, player 0) with its hand and graveyard drawn, and the other's hidden hand of `backs`. */
  function table(hand: number[], graveyard: number[], backs: number): HTMLElement {
    const canvas = document.createElement('div');
    const cards = (ids: number[]): string => ids.map((id) => `<li class="board-card" data-board-card="${id}"><span class="art">${id}</span></li>`).join('');
    canvas.innerHTML = `
      <div data-board-overlay=""></div>
      <section class="seat" data-testid="player" data-player-id="0"><div data-player-face="" data-player-id="0" data-viewer=""></div>
        <span data-testid="library-count">30</span>
        <section data-zone="hand" data-owner="you">${cards(hand)}</section>
        <section data-zone="graveyard" data-owner="you">${cards(graveyard)}</section>
      </section>
      <section class="seat" data-testid="player" data-player-id="1"><div data-player-face="" data-player-id="1"></div>
        <span data-testid="library-count">30</span>
        <section data-zone="hand" data-owner="them"><ul class="card-backs">${'<li class="card-back"></li>'.repeat(backs)}</ul></section>
      </section>`;
    document.body.append(canvas);
    const at = (sel: string, box: { left: number; top: number; width: number; height: number }): void => {
      for (const el of canvas.querySelectorAll(sel)) stubBox(el as HTMLElement, box);
    };
    at('[data-board-overlay]', { left: 0, top: 0, width: 1000, height: 800 });
    at('[data-player-id="0"] [data-testid="library-count"]', { left: 20, top: 700, width: 40, height: 40 });
    at('[data-player-id="1"] [data-testid="library-count"]', { left: 20, top: 20, width: 40, height: 40 });
    at('[data-zone="hand"][data-owner="you"]', { left: 300, top: 680, width: 400, height: 100 });
    at('[data-zone="graveyard"]', { left: 800, top: 680, width: 60, height: 84 });
    at('[data-zone="hand"][data-owner="them"]', { left: 300, top: 20, width: 400, height: 100 });
    at('[data-board-card], .card-back', { left: 0, top: 0, width: 60, height: 84 });
    return canvas;
  }
  const view = (): ReturnType<typeof boardView> => boardView([boardPlayer(0, { isViewer: true }), boardPlayer(1, { hand: null, handCount: 2 })]);
  const flight = (cardId: number, pile: 'hand' | 'graveyard', from: number, to = from): PileFlight => ({ cardId, way: 'in', pile, fromPlayerId: from, toPlayerId: to, index: 0 });
  const copies = (canvas: HTMLElement): HTMLElement[] => [...canvas.querySelectorAll<HTMLElement>(`[${FLIGHT_ATTR}]`)];

  it('a hand card put back: a copy of it as it was drawn, set off over the middle of the hand and flown into the library’s count, hiding nothing', () => {
    vi.useFakeTimers();
    const canvas = table([10, 11], [], 0);
    const handle = installPileFlights(canvas, () => false);
    handle.snapshot(view());
    // The commit that put it back has taken it out of the hand.
    canvas.querySelector('[data-board-card="10"]')!.remove();
    const ends = handle.fly([flight(10, 'hand', 0)], 0);
    const [copy, ...more] = copies(canvas);
    expect(more).toEqual([]);
    expect(copy!.dataset.flight).toBe('into-library');
    expect(copy!.querySelector('.art')?.textContent, 'the card as it was drawn').toBe('10');
    expect(copy!.querySelector('[data-board-card]'), 'a copy nothing finds as the board’s card').toBeNull();
    // Over the hand's middle (500, 730), aimed at the count's (40, 720).
    expect(copy!.style.left).toBe('470px');
    expect(copy!.style.getPropertyValue('--to-x')).toBe('-460px');
    expect(Number.parseFloat(copy!.style.getPropertyValue('--to-scale'))).toBeCloseTo(40 / 60);
    expect(canvas.querySelectorAll(`[${LANDING_ATTR}]`), 'the count is never hidden').toHaveLength(0);
    vi.advanceTimersByTime(ends);
    expect(copies(canvas)).toEqual([]);
    handle.dispose();
  });

  it('a graveyard card shuffled back flies from the graveyard into its library', () => {
    vi.useFakeTimers();
    const canvas = table([], [20], 0);
    const handle = installPileFlights(canvas, () => false);
    handle.snapshot(view());
    canvas.querySelector('[data-board-card="20"]')!.remove();
    handle.fly([flight(20, 'graveyard', 0)], 0);
    const [copy] = copies(canvas);
    expect(copy!.querySelector('.art')?.textContent).toBe('20');
    expect(copy!.style.getPropertyValue('--to-y')).toBe(`${720 - 722}px`);
    handle.dispose();
  });

  it('the other seat’s put-back flies as one of its hand’s backs, into its own library', () => {
    vi.useFakeTimers();
    const canvas = table([], [], 2);
    const handle = installPileFlights(canvas, () => false);
    handle.snapshot(view());
    handle.fly([flight(40, 'hand', 1)], 0);
    const [copy] = copies(canvas);
    expect(copy!.querySelector('.card-back'), 'a back: this screen never saw the card').not.toBeNull();
    // From their hand's middle (500, 70) to their count (40, 40).
    expect(copy!.style.getPropertyValue('--to-x')).toBe('-460px');
    expect(copy!.style.getPropertyValue('--to-y')).toBe('-30px');
    handle.dispose();
  });

  it('reduced motion: nothing flies', () => {
    vi.useFakeTimers();
    const canvas = table([10], [], 0);
    const handle = installPileFlights(canvas, () => true);
    handle.snapshot(view());
    handle.fly([flight(10, 'hand', 0)], 0);
    expect(copies(canvas)).toEqual([]);
    handle.dispose();
  });
});

describe('the board draws a mill from the frame that made it (`numbers.ts`)', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it("a frame in which the other seat's library went into their graveyard flies those cards, and hides them on the pile until they land", () => {
    vi.useFakeTimers();
    const canvas = document.createElement('div');
    const draw = (graveyard: number[]): void => {
      canvas.innerHTML = `
        <div data-board-overlay=""></div>
        <section class="seat" data-testid="player" data-player-id="1"><div data-player-face="" data-player-id="1"></div><span data-testid="library-count"></span>
          <section data-zone="graveyard">${graveyard.map((id) => `<li class="board-card" data-board-card="${id}"></li>`).join('')}</section>
        </section>`;
    };
    document.body.append(canvas);
    draw([]);
    const numbers = installNumbers(canvas);
    numbers.notify(boardView([player(0, [1], []), player(1, [20, 21, 22], [])]));
    draw([20, 21]);
    numbers.notify(boardView([player(0, [1], []), player(1, [22], [20, 21])]));
    const hidden = (): string[] => [...canvas.querySelectorAll(`[${LANDING_ATTR}]`)].map((el) => el.getAttribute('data-board-card')!);
    expect(hidden()).toEqual(['20', '21']);
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length).toBe(1);
    // Nothing waits on a mill: the other seat's next frame (`pace.ts`) is not held for it.
    let unlocked = false;
    stage.whenUnlocked(() => (unlocked = true));
    expect(unlocked).toBe(true);
    vi.advanceTimersByTime(runTiming(2).totalMs + 1);
    expect(hidden()).toEqual([]);
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length).toBe(0);
    numbers.dispose();
  });

  it('a frame in which the viewer put hand cards back (Brainstorm) flies a copy of each, as drawn the commit before, into the library', () => {
    vi.useFakeTimers();
    const canvas = document.createElement('div');
    const draw = (hand: number[]): void => {
      canvas.innerHTML = `
        <div data-board-overlay=""></div>
        <section class="seat" data-testid="player" data-player-id="0"><div data-player-face="" data-player-id="0" data-viewer=""></div><span data-testid="library-count"></span>
          <section data-zone="hand">${hand.map((id) => `<li class="board-card" data-board-card="${id}"><i>${id}</i></li>`).join('')}</section>
        </section>`;
    };
    document.body.append(canvas);
    const seat = (libraryIds: number[], hand: number[]): BoardPlayer => ({ ...player(0, libraryIds, []), hand: hand.map((c) => boardCard(c)), handCount: hand.length });
    draw([10, 11, 12]);
    const numbers = installNumbers(canvas);
    const before = boardView([seat([1], [10, 11, 12]), player(1, [], [])]);
    numbers.notify(before);
    numbers.noteStack(before);
    draw([11]);
    numbers.notify(boardView([seat([12, 10, 1], [11]), player(1, [], [])]));
    const flown = [...canvas.querySelectorAll<HTMLElement>(`[${FLIGHT_ATTR}]`)];
    expect(flown.map((f) => [f.getAttribute(FLIGHT_ATTR), f.dataset.flight, f.querySelector('i')?.textContent])).toEqual([['12', 'into-library', '12']]);
    vi.advanceTimersByTime(FLIGHT_STAGGER_MS);
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length, 'the second one a beat later').toBe(2);
    vi.advanceTimersByTime(runTiming(2).totalMs);
    expect(canvas.querySelectorAll(`[${FLIGHT_ATTR}]`).length).toBe(0);
    numbers.dispose();
  });
});
