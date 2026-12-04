// @vitest-environment jsdom
/*
 * The draft's picks (the operator, 2026-10-21): "choose between CMC vs color
 * sorting during drafting"; "allow dragging from picks to sideboard (and
 * retain these choices when deck building starts)"; "grid mode cannot have a
 * scroll bar".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeRect } from '@hadoku/game-ui/fake-layout.testing.ts';
import { createElement, useMemo } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { cardRequestOf } from '@hadoku/deck';

import poolData from '../draft/pool.json';
import { dckTextOf } from '../draft/deckFromPool.ts';
import type { DraftCard } from '../draft/types.ts';
import { DeckEditor } from '../deck/DeckEditor.tsx';
import type { DeckStoreClient } from '../deck/deckStore.ts';
import { useDraftBuild } from '../deck/useDraftBuild.ts';
import { PoolView } from './PoolView.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PICKS: DraftCard[] = (poolData as { cards: DraftCard[] }).cards.filter((_, i) => i % 11 === 0).slice(0, 45);

/** A stand-in `DataTransfer`: jsdom has none. */
function dataTransfer() {
  const data = new Map<string, string>();
  return {
    effectAllowed: '',
    dropEffect: '',
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    get types() {
      return [...data.keys()];
    },
  };
}

function drag(tile: HTMLElement, onto: HTMLElement): void {
  const dt = dataTransfer();
  const source = tile.closest('[draggable="true"]')!;
  fireEvent.dragStart(source, { dataTransfer: dt });
  fireEvent.dragOver(onto, { dataTransfer: dt });
  fireEvent.drop(onto, { dataTransfer: dt });
  fireEvent.dragEnd(source, { dataTransfer: dt });
}

const names = (el: HTMLElement): string[] => within(el).queryAllByTestId('card').map((c) => c.querySelector('.card__name')!.textContent!);

function Picks({ store, settled = true, picks = PICKS }: { store: DeckStoreClient | null; settled?: boolean; picks?: readonly DraftCard[] }) {
  const build = useDraftBuild('pod', picks, useMemo(() => (store === null ? null : { podId: 'r-pod', client: store }), [store]), settled);
  return createElement(PoolView, { cards: picks, recentlyAdded: null, sideboard: build.sideboard, onMove: build.move, layout: build.layout, onLayout: build.arrange });
}

// The operator, 2026-11-07: "cards are split by color and by CMC, i think just CMC would be fine."
describe('the picks: grouped by mana value alone', () => {
  it('draws one pile per mana value in order, the lands last, and offers no colour grouping', () => {
    render(createElement(Picks, { store: null }));
    const buckets = [...document.querySelectorAll('[data-testid^="pool-bucket-"]')].map((b) => b.getAttribute('data-testid')!.slice('pool-bucket-'.length));
    expect(buckets.length).toBeGreaterThan(1);
    expect(buckets.every((g) => /^[0-6L]$/.test(g))).toBe(true);
    const numbered = buckets.filter((g) => g !== 'L').map(Number);
    expect(numbered).toEqual([...numbered].sort((x, y) => x - y));
    if (buckets.includes('L')) expect(buckets.at(-1)).toBe('L');
    // Every pile holds only its own mana value; the last holds that and higher.
    for (const g of buckets.filter((b) => b !== 'L')) {
      for (const name of names(screen.getByTestId(`pool-bucket-${g}`))) {
        const mv = PICKS.find((c) => c.name === name)!.manaValue;
        if (g === '6') expect(mv).toBeGreaterThanOrEqual(6);
        else expect(mv).toBe(Number(g));
      }
    }
    expect(screen.queryByTestId('pool-sort-mv')).toBeNull();
    expect(screen.queryByTestId('pool-sort-color')).toBeNull();
  });
});

describe('the picks: the deck in progress and its sideboard', () => {
  it('drags a pick to the sideboard and back, and only from the other side', () => {
    render(createElement(Picks, { store: null }));
    const side = screen.getByTestId('pool-sideboard');
    expect(names(side)).toEqual([]);
    const first = within(screen.getByTestId('pool-main')).getAllByTestId('card')[0]!;
    const name = first.querySelector('.card__name')!.textContent!;
    drag(first, side);
    expect(names(screen.getByTestId('pool-side'))).toEqual([name]);
    expect(names(screen.getByTestId('pool-main'))).not.toContain(name);
    // Dropped back on its own side: nothing moves.
    drag(within(screen.getByTestId('pool-side')).getByTestId('card'), screen.getByTestId('pool-sideboard'));
    expect(names(screen.getByTestId('pool-side'))).toEqual([name]);
    drag(within(screen.getByTestId('pool-side')).getByTestId('card'), screen.getByTestId('pool-main'));
    expect(names(screen.getByTestId('pool-side'))).toEqual([]);
  });

  it('saves a move made while a pick is on its way only once the server has the pick: a save naming it sooner is refused', async () => {
    const store: DeckStoreClient = {
      mine: vi.fn(async () => ({ pool: PICKS, deck: null })),
      save: vi.fn(async (_pod: string, dck: string) => ({ ok: true as const, deck: dck })),
    };
    const { rerender } = render(createElement(Picks, { store, settled: false }));
    await act(async () => undefined);
    const card = within(screen.getByTestId('pool-main')).getAllByTestId('card')[0]!;
    const name = card.querySelector('.card__name')!.textContent!;
    drag(card, screen.getByTestId('pool-sideboard'));
    // Shown at once; sent later.
    expect(names(screen.getByTestId('pool-side'))).toEqual([name]);
    expect(store.save).not.toHaveBeenCalled();
    rerender(createElement(Picks, { store, settled: true }));
    await act(async () => undefined);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(vi.mocked(store.save).mock.calls[0]![1]).toContain(name);
  });

  it('keeps the sideboard when deck building starts: the builder opens on the same saved build', async () => {
    let saved: string | null = null;
    const store: DeckStoreClient = {
      mine: vi.fn(async () => ({ pool: PICKS, deck: saved })),
      save: vi.fn(async (_pod: string, dck: string) => {
        saved = dck;
        return { ok: true as const, deck: dck };
      }),
    };
    render(createElement(Picks, { store }));
    await act(async () => undefined);
    const card = within(screen.getByTestId('pool-main')).getAllByTestId('card')[3]!;
    const name = card.querySelector('.card__name')!.textContent!;
    drag(card, screen.getByTestId('pool-sideboard'));
    await waitFor(() => expect(store.save).toHaveBeenCalledTimes(1));
    expect((store.save as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe('r-pod');
    cleanup();

    // The draft ends: the builder opens on what `GET …/mine` holds.
    render(createElement(DeckEditor, { mode: 'limited', draftId: 'r-pod', pool: PICKS, savedDeck: saved }));
    expect(names(screen.getByTestId('side-grid'))).toEqual([name]);
    expect(screen.getByTestId('main-count').textContent).toBe(String(PICKS.length - 1));
  });

  // The operator, 2026-10-21: "i am not able to drag cards back out of the side-board in drafting view".
  it('drags a sideboarded pick back out anywhere off the sideboard: it leaves the sideboard and the save stops naming it', async () => {
    let saved: string | null = null;
    const store: DeckStoreClient = {
      mine: vi.fn(async () => ({ pool: PICKS, deck: saved })),
      save: vi.fn(async (_pod: string, dck: string) => {
        saved = dck;
        return { ok: true as const, deck: dck };
      }),
    };
    render(createElement(Picks, { store }));
    await act(async () => undefined);
    const card = within(screen.getByTestId('pool-main')).getAllByTestId('card')[2]!;
    const name = card.querySelector('.card__name')!.textContent!;
    drag(card, screen.getByTestId('pool-sideboard'));
    await waitFor(() => expect(saved).toContain(name));

    // Out of the sideboard onto the picks' open row, beside the piles; then out onto the pool's heading.
    drag(within(screen.getByTestId('pool-side')).getByTestId('card'), document.querySelector<HTMLElement>('.pool__curve')!);
    expect(names(screen.getByTestId('pool-side'))).toEqual([]);
    expect(names(screen.getByTestId('pool-main'))).toContain(name);
    await waitFor(() => expect(store.save).toHaveBeenCalledTimes(2));
    expect(saved).not.toContain(name);

    drag(within(screen.getByTestId('pool-main')).getAllByTestId('card')[0]!, screen.getByTestId('pool-sideboard'));
    drag(within(screen.getByTestId('pool-side')).getByTestId('card'), screen.getByTestId('pool-count'));
    expect(names(screen.getByTestId('pool-side'))).toEqual([]);

    // A pick dropped off the picks, beside the sideboard, still goes to the sideboard: the move is the same both ways.
    drag(within(screen.getByTestId('pool-main')).getAllByTestId('card')[0]!, document.querySelector<HTMLElement>('.pool__curve')!);
    expect(names(screen.getByTestId('pool-side'))).toHaveLength(1);
  });

  it('a watcher’s view of someone else’s picks drags nothing', () => {
    render(createElement(PoolView, { cards: PICKS, recentlyAdded: null, owner: 'bob' }));
    expect(document.querySelector('[draggable="true"]')).toBeNull();
    expect(screen.queryByTestId('pool-sideboard')).toBeNull();
  });

  // Draft Major #1: a draft spectator saw every pick as the deck, the drafter's sideboard in it.
  it('a watcher sees the watched seat’s saved sideboard, read with each pick, and moves nothing', async () => {
    const side = PICKS[4]!;
    const store: DeckStoreClient = {
      mine: vi.fn(async () => null),
      seatDeck: vi.fn(async () => ({ pool: PICKS, deck: dckTextOf({ name: 'bob', main: [], sideboard: [{ count: 1, card: cardRequestOf(side) }], basics: [] }) })),
      save: vi.fn(async (_pod: string, dck: string) => ({ ok: true as const, deck: dck })),
    };
    function Watched({ picks }: { picks: readonly DraftCard[] }) {
      const build = useDraftBuild('pod', picks, useMemo(() => ({ podId: 'r-pod', client: store }), []), true, 2);
      return createElement(PoolView, { cards: picks, recentlyAdded: null, owner: 'bob', sideboard: build.sideboard, onMove: undefined });
    }
    const { rerender } = render(createElement(Watched, { picks: PICKS.slice(0, 10) }));
    await waitFor(() => expect(names(screen.getByTestId('pool-side'))).toEqual([side.name]));
    expect(names(screen.getByTestId('pool-main'))).not.toContain(side.name);
    expect(store.seatDeck).toHaveBeenCalledWith('r-pod', 2);
    expect(store.mine).not.toHaveBeenCalled();
    expect(document.querySelector('[draggable="true"]')).toBeNull();
    rerender(createElement(Watched, { picks: PICKS.slice(0, 11) }));
    await waitFor(() => expect(store.seatDeck).toHaveBeenCalledTimes(2));
    expect(store.save).not.toHaveBeenCalled();
  });
});

describe('the picks fit their box', () => {
  it('sizes the cards from the measured box, so a full pool needs no scroll', () => {
    // The picks' half at 1280×800: about 990 × 250.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly cb: () => void) {}
        observe(): void {
          this.cb();
        }
        disconnect(): void {}
      },
    );
    // The picks' box, and a pile heading's own line.
    const rect = (width: number, height: number): DOMRect => fakeRect({ left: 0, top: 0, width, height });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.classList.contains('pile__head') ? rect(80, 14) : rect(990, 250);
    });
    render(createElement(Picks, { store: null }));
    const curve = document.querySelector<HTMLElement>('.pool__curve')!;
    const w = parseFloat(curve.style.getPropertyValue('--cw'));
    expect(w).toBeGreaterThan(60);
    expect(w).toBeLessThan(140);
    // A pile too tall for the box is split into columns.
    const cols = [...document.querySelectorAll('.pile__cols')].map((c) => c.children.length);
    const columns = cols.reduce((a, b) => a + b, 0);
    expect(columns * w + (columns - 1) * 12).toBeLessThanOrEqual(990.5);
  });
});

/* ── the one sort and filter (Draft Major #1) ─────────────────────────── */

const pileIds = (): string[] => [...document.querySelectorAll('[data-testid^="pool-bucket-"]')].map((b) => b.getAttribute('data-testid')!.slice('pool-bucket-'.length));

describe('the sort bar over the picks', () => {
  it('choosing a sort lays the piles out again by it, and each new pick lands in its sorted pile', () => {
    const { rerender } = render(createElement(Picks, { store: null, picks: PICKS.slice(0, 20) }));
    expect(screen.getByTestId('card-sort-mv').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('card-sort-type'));
    expect(pileIds().every((id) => ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'].includes(id))).toBe(true);
    fireEvent.click(screen.getByTestId('card-sort-pick'));
    expect(pileIds()).toEqual(['P0', 'P1']);
    expect(names(screen.getByTestId('pool-bucket-P0'))).toEqual(PICKS.slice(0, 15).map((c) => c.name));
    rerender(createElement(Picks, { store: null, picks: PICKS.slice(0, 21) }));
    expect(names(screen.getByTestId('pool-bucket-P1')).at(-1)).toBe(PICKS[20]!.name);
  });

  it('a pick dragged onto a pile goes where it was let go, and stays there as picks arrive', () => {
    const picks = PICKS.slice(0, 12);
    const { rerender } = render(createElement(Picks, { store: null, picks }));
    const [first, second] = pileIds();
    const target = within(screen.getByTestId(`pool-bucket-${first}`)).getAllByTestId('card')[0]!;
    const moving = within(screen.getByTestId(`pool-bucket-${second}`)).getAllByTestId('card')[0]!;
    const name = moving.querySelector('.card__name')!.textContent!;
    const before = target.querySelector('.card__name')!.textContent!;
    drag(moving, target);
    const pile = names(screen.getByTestId(`pool-bucket-${first}`));
    expect(pile, 'it joined the pile it was let go on').toContain(name);
    expect(pile.indexOf(name)).toBe(pile.indexOf(before) - 1);
    rerender(createElement(Picks, { store: null, picks: PICKS.slice(0, 14) }));
    const after = names(screen.getByTestId(`pool-bucket-${first}`));
    expect(after).toContain(name);
    expect(after.indexOf(name)).toBe(after.indexOf(before) - 1);
  });

  it('the colour filter hides the other picks, and the counts are the picks outside the sideboard', () => {
    render(createElement(Picks, { store: null }));
    const all = within(screen.getByTestId('pool')).getAllByTestId('card').length;
    fireEvent.click(screen.getByTestId('card-sort-color-W'));
    const white = within(screen.getByTestId('pool')).getAllByTestId('card');
    expect(white.length).toBeGreaterThan(0);
    expect(white.length).toBeLessThan(all);
    for (const tile of white) expect(tile.querySelector('.card__stripe')!.getAttribute('data-identity')).toContain('w');
    const creatures = (): number => Number(screen.getByTestId('card-sort-count-Creature').textContent!.trim());
    const was = creatures();
    expect(was).toBe(PICKS.filter((c) => /\bCreature\b/.test(c.typeLine) && !/\bLand\b/.test(c.typeLine)).length);
    fireEvent.click(screen.getByTestId('card-sort-color-W'));
    const creature = within(screen.getByTestId('pool-main')).getAllByTestId('card').find((t) => /\bCreature\b/.test(t.querySelector('.card__type')!.textContent!) && !/\bLand\b/.test(t.querySelector('.card__type')!.textContent!))!;
    drag(creature, screen.getByTestId('pool-sideboard'));
    expect(creatures()).toBe(was - 1);
  });

  it('keeps the arrangement with the build: saved with it, and read back after a refresh; a build from before opens on the mana-value piles', async () => {
    let saved: string | null = dckTextOf({ name: 'x', main: [], sideboard: [], basics: [] });
    const store: DeckStoreClient = {
      mine: vi.fn(async () => ({ pool: PICKS, deck: saved })),
      save: vi.fn(async (_pod: string, dck: string) => {
        saved = dck;
        return { ok: true as const, deck: dck };
      }),
    };
    render(createElement(Picks, { store }));
    await act(async () => undefined);
    expect(screen.getByTestId('card-sort-mv').getAttribute('aria-pressed'), 'an old build: the mana-value piles').toBe('true');
    fireEvent.click(screen.getByTestId('card-sort-color'));
    await waitFor(() => expect(saved).toContain('Layout={"sort":"color","piles":null}'));
    cleanup();
    render(createElement(Picks, { store }));
    await waitFor(() => expect(screen.getByTestId('card-sort-color').getAttribute('aria-pressed')).toBe('true'));
    expect(pileIds()[0]).toMatch(/^[WUBRGMC]$/);
  });
});
