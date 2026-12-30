// @vitest-environment jsdom
/*
 * The Library's Cards tab: a card's printings in the server's order (oldest first), the oldest, the
 * default and the pick each marked; a pick drawn at once and written; a refused write drawn back.
 * The "Always use oldest art" toggle (`GameSettings.tsx`) rolls back the same way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DraftCard } from '@hadoku/shared';
import { draftCard } from '@hadoku/shared/draft-card.testing';

import { oldestOf, type ArtClient, type ArtRules, type CardPrinting } from '../deck/artRules.ts';
import { OldestArtToggle } from '../settings/GameSettings.tsx';
import { filterStrip, printingStrip, type StripPrinting } from '../components/PrintingStrip.tsx';
import { drawnPrinting, LibraryCards } from './LibraryCards.tsx';
import { resetNamedArtForTests } from './libraryPeek.ts';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// The page's own lookups: Lightning Bolt's default art (`GET /api/cards/art`) is M10, and every art's artist is known.
const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
beforeEach(() => resetNamedArtForTests(async () => json({ art: { 'Lightning Bolt': { scryfallId: 'm10' } } })));
vi.stubGlobal('fetch', async () => json({ artist: 'Someone' }));

/** The names the server sends; SLD's is unknown to it, as a set an older catalog file does not name. */
const SET_NAMES: Record<string, string> = { LEA: 'Limited Edition Alpha', M10: 'Magic 2010', A25: 'Masters 25' };
const printing = (scryfallId: string, set: string, releasedAt: string | null): CardPrinting => ({ scryfallId, set, collectorNumber: '1', releasedAt, artist: 'Someone', setName: SET_NAMES[set] ?? null });
/** As the server sends them: oldest first. */
const BOLT = [printing('lea', 'LEA', '1993-08-05'), printing('m10', 'M10', '2009-07-17'), printing('a25', 'A25', '2018-03-16'), printing('sld', 'SLD', null)];

const card = (name: string): DraftCard => draftCard({ name, manaCost: ['R'], colors: ['R'], typeLine: 'Instant', setCode: 'M10' });

describe('printingStrip', () => {
  it('keeps the server’s order and marks the first oldest, the default and the pick', () => {
    const strip = printingStrip(BOLT, 'a25', 'm10', oldestOf(BOLT, false));
    expect(strip.map((p) => p.set)).toEqual(['LEA', 'M10', 'A25', 'SLD']);
    expect(strip.map((p) => [p.oldest, p.isDefault, p.picked])).toEqual([
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [false, false, false],
    ]);
    expect(strip.map((p) => p.year)).toEqual(['1993', '2009', '2018', null]);
  });

  it("a token's printings come default first, dated by their sets: its oldest is the earliest dated, and none when no set is dated", () => {
    const goblin = [printing('g-default', 'M19', '2018-07-13'), printing('g-old', 'ALA', '2008-10-03'), printing('g-bare', '', null)];
    expect(oldestOf(goblin, true)).toBe('g-old');
    expect(printingStrip(goblin, undefined, 'g-default', oldestOf(goblin, true)).map((p) => p.oldest)).toEqual([false, true, false]);
    expect(oldestOf([printing('g-bare', '', null)], true)).toBeUndefined();
    // "Always use oldest art" draws it, under a pick.
    expect(drawnPrinting(printingStrip(goblin, undefined, 'g-default', oldestOf(goblin, true)), true, 'g-default')).toBe('g-old');
  });

  it('draws your pick, else the oldest when that rule is on, else the default', () => {
    expect(drawnPrinting(printingStrip(BOLT, 'a25', 'm10', oldestOf(BOLT, false)), true, 'm10')).toBe('a25');
    expect(drawnPrinting(printingStrip(BOLT, undefined, 'm10', oldestOf(BOLT, false)), true, 'm10')).toBe('lea');
    expect(drawnPrinting(printingStrip(BOLT, undefined, 'm10', oldestOf(BOLT, false)), false, 'm10')).toBe('m10');
  });
});

/** A client over `stored` whose PUTs answer `ok` or refuse. */
function artStub(stored: ArtRules, ok: boolean): ArtClient & { puts: ArtRules[] } {
  const puts: ArtRules[] = [];
  return {
    puts,
    getArt: vi.fn(async () => stored),
    putArt: vi.fn(async (rules: ArtRules) => {
      puts.push(rules);
      return ok ? { ok: true as const, rules } : { ok: false as const, message: 'refused' };
    }),
    printings: vi.fn(async () => BOLT),
  };
}

async function openBolt(art: ArtClient): Promise<HTMLElement[]> {
  render(createElement(LibraryCards, { art, search: async () => [card('Lightning Bolt')], lookup: async (names) => names.map((n) => card(n)) }));
  fireEvent.change(screen.getByTestId('library-cards-search'), { target: { value: 'bolt' } });
  const result = await screen.findByTestId('library-card', {}, { timeout: 2_000 });
  fireEvent.click(result.querySelector('button')!);
  return waitFor(() => {
    const strip = screen.getAllByTestId('library-printing');
    expect(strip).toHaveLength(BOLT.length);
    return strip;
  });
}

describe('LibraryCards', () => {
  it('draws the printings in the server’s order, and a pick pressed once the server keeps it', async () => {
    const art = artStub({ oldest: false, picks: {} }, true);
    const strip = await openBolt(art);
    expect(strip.map((el) => el.getAttribute('data-scryfall-id'))).toEqual(['lea', 'm10', 'a25', 'sld']);
    expect(strip.map((el) => el.hasAttribute('data-oldest'))).toEqual([true, false, false, false]);
    await waitFor(() => expect(screen.getAllByTestId('library-printing').map((el) => el.hasAttribute('data-default'))).toEqual([false, true, false, false]));
    fireEvent.click(strip[2]!);
    await waitFor(() => expect(screen.getAllByTestId('library-printing')[2]!.getAttribute('aria-pressed')).toBe('true'));
    expect(art.puts).toEqual([{ oldest: false, picks: { 'lightning bolt': 'a25' } }]);
    expect(screen.getByTestId('library-card-picked')).toBeTruthy();
  });

  it('draws the pick it held again when the server refuses the change', async () => {
    const art = artStub({ oldest: false, picks: { 'lightning bolt': 'm10' } }, false);
    const strip = await openBolt(art);
    await waitFor(() => expect(strip[1]!.getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(strip[3]!);
    expect(screen.getAllByTestId('library-printing')[3]!.getAttribute('aria-pressed'), 'drawn at once').toBe('true');
    await screen.findByTestId('library-cards-error');
    const after = screen.getAllByTestId('library-printing');
    expect(after.map((el) => el.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false']);
  });
});

const stripOf = (picked: string[]): StripPrinting[] =>
  BOLT.map((p) => ({ ...p, oldest: p.scryfallId === 'lea', isDefault: p.scryfallId === 'm10', picked: picked.includes(p.scryfallId), year: p.releasedAt?.slice(0, 4) ?? null }));
const ids = (strip: readonly StripPrinting[]): string[] => strip.map((p) => p.scryfallId);

describe('filterStrip', () => {
  it('shows every printing when nothing is filtered', () => {
    const strip = stripOf([]);
    expect(filterStrip(strip, '')).toEqual(strip);
    expect(filterStrip(strip, '   ')).toEqual(strip);
  });

  it('matches the set code and the year, case-insensitively', () => {
    const strip = stripOf([]);
    expect(ids(filterStrip(strip, 'lea'))).toEqual(['lea']);
    expect(ids(filterStrip(strip, '2018'))).toEqual(['a25']);
  });

  it('matches the set’s name, and a printing whose set has none by the rest', () => {
    expect(ids(filterStrip(stripOf([]), 'alpha'))).toEqual(['lea']);
    expect(ids(filterStrip(stripOf([]), 'masters'))).toEqual(['a25']);
    expect(ids(filterStrip(stripOf([]), 'sld'))).toEqual(['sld']);
  });

  it('matches the artist', () => {
    expect(ids(filterStrip(stripOf([]), 'someone'))).toEqual(['lea', 'm10', 'a25', 'sld']);
  });

  it('requires every token, so a name narrows a year', () => {
    expect(ids(filterStrip(stripOf([]), 'alpha 1993'))).toEqual(['lea']);
    expect(ids(filterStrip(stripOf([]), 'alpha 2018'))).toEqual([]);
  });

  it('matches an undated printing by what it has, never by a year', () => {
    const undated: StripPrinting[] = [
      { scryfallId: 't0', set: '', collectorNumber: '', releasedAt: null, artist: 'Someone', setName: null, oldest: false, isDefault: true, picked: false, year: null },
    ];
    expect(ids(filterStrip(undated, '1993'))).toEqual([]);
    expect(ids(filterStrip(undated, 'someone'))).toEqual(['t0']);
  });
});

describe('the strip’s filter', () => {
  it('hides printings by text, and draws the pick it still holds', async () => {
    const art = artStub({ oldest: false, picks: {} }, true);
    const strip = await openBolt(art);
    expect(strip).toHaveLength(4);
    fireEvent.change(screen.getByTestId('library-printing-search'), { target: { value: 'alpha' } });
    await waitFor(() => expect(screen.getAllByTestId('library-printing').map((el) => el.getAttribute('data-scryfall-id'))).toEqual(['lea']));
  });

  it('hides printings without touching the card: the count stays the whole strip’s', async () => {
    const art = artStub({ oldest: false, picks: {} }, true);
    await openBolt(art);
    fireEvent.change(await screen.findByTestId('library-printing-search'), { target: { value: 'zzz' } });
    await waitFor(() => expect(screen.queryAllByTestId('library-printing')).toHaveLength(0));
    expect(screen.getByText('4')).toBeTruthy();
  });

  it('clears when another card is opened', async () => {
    const art = artStub({ oldest: false, picks: {} }, true);
    render(createElement(LibraryCards, { art, search: async () => [card('Lightning Bolt'), card('Goblin')], lookup: async (names) => names.map((n) => card(n)) }));
    fireEvent.change(screen.getByTestId('library-cards-search'), { target: { value: 'x' } });
    const results = await screen.findAllByTestId('library-card', {}, { timeout: 2_000 });
    fireEvent.click(results[0]!.querySelector('button')!);
    fireEvent.change(await screen.findByTestId('library-printing-search'), { target: { value: '1993' } });
    await waitFor(() => expect(screen.getAllByTestId('library-printing')).toHaveLength(1));
    fireEvent.click(results[1]!.querySelector('button')!);
    await waitFor(() => expect(screen.getAllByTestId('library-printing')).toHaveLength(4));
    expect((screen.getByTestId('library-printing-search') as HTMLInputElement).value).toBe('');
  });
});

describe('LibraryCards, a token', () => {
  /** Two tokens Forge calls the same name: each is its own key, its own printings, its own pick. */
  const token = (cardId: string, scryfallId: string): DraftCard => ({ ...card('Zombie'), cardId, scryfallId, typeLine: 'Token Creature — Zombie' }) as DraftCard;
  const ZOMBIE = [printing('z0', '', null), printing('z1', '10E', null), printing('z2', 'M10', null)].map((p) => ({ ...p, collectorNumber: '', artist: null }));

  it('opens by its key: its own strip, none of it the oldest, its default by id, and a pick kept under its key', async () => {
    const art = artStub({ oldest: true, picks: {} }, true);
    vi.mocked(art.printings).mockImplementation(async (key) => (key === 't:b_2_2_zombie' ? ZOMBIE : BOLT));
    const search = vi.fn(async () => [token('t:b_2_2_zombie', 'z0'), token('t:b_2_2_zombie_decayed', 'd0')]);
    render(createElement(LibraryCards, { art, search, lookup: async () => [] }));
    fireEvent.change(screen.getByTestId('library-cards-search'), { target: { value: 'zombie' } });
    const tiles = await waitFor(() => {
      const found = screen.getAllByTestId('library-card');
      expect(found).toHaveLength(2);
      return found;
    });
    expect(search).toHaveBeenCalledWith('zombie', [], 40, true);
    fireEvent.click(tiles[0]!.querySelector('button')!);
    const strip = await waitFor(() => {
      const found = screen.getAllByTestId('library-printing');
      expect(found).toHaveLength(ZOMBIE.length);
      return found;
    });
    expect(art.printings).toHaveBeenCalledWith('t:b_2_2_zombie');
    expect(strip.map((el) => el.hasAttribute('data-oldest'))).toEqual([false, false, false]);
    expect(strip.map((el) => el.hasAttribute('data-default'))).toEqual([true, false, false]);
    expect(screen.getAllByTestId('library-card').map((el) => el.hasAttribute('data-open'))).toEqual([true, false]);
    fireEvent.click(strip[2]!);
    await waitFor(() => expect(art.puts).toEqual([{ oldest: true, picks: {}, tokenPicks: { 't:b_2_2_zombie': 'z2' } }]));
    expect(screen.getAllByTestId('library-card').map((el) => el.querySelector('[data-testid="library-card-picked"]') !== null)).toEqual([true, false]);
  });
});

describe('OldestArtToggle', () => {
  it('shows the stored rule, and draws it back when the server refuses a change', async () => {
    const art = artStub({ oldest: true, picks: {} }, false);
    render(createElement(OldestArtToggle, { client: art }));
    const toggle = screen.getByTestId<HTMLInputElement>('settings-art-oldest');
    await waitFor(() => expect(toggle.checked).toBe(true));
    fireEvent.click(toggle);
    await waitFor(() => expect(art.puts).toEqual([{ oldest: false, picks: {} }]));
    await waitFor(() => expect(toggle.checked).toBe(true));
  });
});
