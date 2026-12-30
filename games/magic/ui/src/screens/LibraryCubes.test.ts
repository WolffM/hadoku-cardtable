// @vitest-environment jsdom
/*
 * The Library's Cubes tab (`#/library/cubes`, `#/inventory` before wave 125): the imported cubes,
 * managed — refresh (any friend), delete (the importer only), import — off the room's own picker
 * per the operator (AF305 §B): "when i'm in a room i wouldn't want to mess with the refresh state
 * of the cube… i would prefer if there was an 'inventory' button". Each cube says how many of your
 * decks were drafted from it, which opens the Decks tab narrowed to them; a shortlist cube is
 * listed only for that.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CubeListing } from '@hadoku/shared';

import { LibraryScreen } from './LibraryScreen.tsx';
import { currentRoute } from '@hadoku/game-ui/screens/route.ts';
import type { MyDeck, MyDecksClient } from '../deck/myDecks.ts';
import type { FavouritesClient } from '../deck/favourites.ts';
import type { PoolsClient } from '../rooms/api.ts';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const cube = (over: Partial<CubeListing> = {}): CubeListing => ({
  id: 'cc-mine',
  name: 'My import',
  size: 100,
  origin: 'cubecobra',
  cubeCobraId: 'mine',
  importedBy: 'u-me',
  importedAt: new Date().toISOString(),
  refreshedAt: null,
  verdict: null,
  artId: null,
  importerName: 'Me',
  mine: true,
  ...over,
});

const shortlistCube = (over: Partial<CubeListing> = {}): CubeListing => ({
  id: 'vintage',
  name: 'A shortlist cube',
  size: 540,
  origin: 'shortlist',
  cubeCobraId: null,
  importedBy: null,
  importedAt: null,
  refreshedAt: null,
  verdict: null,
  artId: null,
  importerName: null,
  mine: false,
  ...over,
});

function stubPools(over: Partial<PoolsClient> = {}): PoolsClient {
  return {
    listCubes: vi.fn().mockResolvedValue([]),
    importCube: vi.fn(),
    refreshCube: vi.fn(),
    setCubeRuleset: vi.fn(),
    deleteCube: vi.fn(),
    cubeCards: vi.fn().mockResolvedValue(null),
    cubeArts: vi.fn().mockResolvedValue(null),
    listSets: vi.fn().mockResolvedValue([]),
    listPresets: vi.fn().mockResolvedValue([]),
    savePreset: vi.fn(),
    deletePreset: vi.fn(),
    poolFavourites: vi.fn().mockResolvedValue(new Set()),
    setPoolFavourite: vi.fn(),
    ...over,
  };
}

/** The Cubes tab over `pools`, the caller having drafted `decks`. */
function cubesTab(pools: PoolsClient, decks: Partial<MyDeck>[] = []) {
  const client: MyDecksClient = {
    list: async () => decks.map((d, i) => ({ id: `p${i}`, name: 'd', cube: 'c', createdAt: 0, pool: [], deck: null, concluded: true, touched: false, concludedAt: null, ...d })),
    rename: () => Promise.reject(new Error('unused')),
    remove: () => Promise.reject(new Error('unused')),
  };
  const library: FavouritesClient = { library: async () => ({ favourites: new Set(), lastPlayed: new Map(), built: [] }), setFavourite: async () => ({ ok: true }) };
  return createElement(LibraryScreen, { tab: 'cubes', pools, decks: client, library, deckRecords: async () => new Map() });
}

describe('the Library’s Cubes tab', () => {
  it('has a page heading — a label, not explanatory text — and marks its tab', () => {
    render(cubesTab(stubPools()));
    expect(screen.getByRole('heading', { level: 1, name: 'Library' })).not.toBeNull();
    expect(screen.getByTestId('library-tab-cubes').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('library-tab-decks').getAttribute('aria-current')).toBeNull();
  });

  it('its arrow goes home', () => {
    globalThis.location.hash = '#/library/cubes';
    render(cubesTab(stubPools()));
    fireEvent.click(screen.getByTestId('back-to-lobby'));
    expect(currentRoute()).toEqual({ kind: 'lobby' });
  });

  it('lists a shortlist cube only for the decks drafted from it, with nothing to manage', async () => {
    const mine = cube();
    const pools = stubPools({ listCubes: vi.fn().mockResolvedValue([mine, shortlistCube(), shortlistCube({ id: 'pauper', name: 'Pauper' })]) });

    render(cubesTab(pools, [{ cube: 'A shortlist cube' }, { cube: 'A shortlist cube' }, { cube: 'My import' }]));
    await waitFor(() => expect(screen.getByTestId('inventory-cube-vintage')).not.toBeNull());
    expect(screen.queryByTestId('inventory-cube-pauper'), 'a shortlist cube nobody drafted from is not listed').toBeNull();
    expect(screen.queryByTestId('inventory-refresh-vintage')).toBeNull();
    expect(screen.queryByTestId('inventory-delete-vintage')).toBeNull();
    const decks = screen.getByTestId('library-cube-decks-vintage');
    expect(decks.textContent).toBe('2 decks');
    expect(decks.getAttribute('href')).toBe('#/library/cube/A%20shortlist%20cube');
    expect(screen.getByTestId(`library-cube-decks-${mine.id}`).textContent).toBe('1 deck');
  });

  it('offers no deck count on a cube nobody drafted from', async () => {
    const mine = cube();
    render(cubesTab(stubPools({ listCubes: vi.fn().mockResolvedValue([mine]) })));
    await waitFor(() => expect(screen.getByTestId(`inventory-cube-${mine.id}`)).not.toBeNull());
    expect(screen.queryByTestId(`library-cube-decks-${mine.id}`)).toBeNull();
  });

  it("links a drafted cube to its card statistics, and a cube nobody drafted to nothing", async () => {
    const drafted = cube({ id: 'cc-drafted', usage: { drafts: 3 } });
    const fresh = cube({ id: 'cc-fresh', usage: { drafts: 0 } });
    render(cubesTab(stubPools({ listCubes: vi.fn().mockResolvedValue([drafted, fresh]) })));
    await waitFor(() => expect(screen.getByTestId('library-cube-stats-cc-drafted')).not.toBeNull());
    expect(screen.getByTestId('library-cube-stats-cc-drafted').getAttribute('href')).toBe('#/cubes/cc-drafted');
    expect(screen.queryByTestId('library-cube-stats-cc-fresh')).toBeNull();
  });

  it('refresh is open to any friend; delete only shows for the importer', async () => {
    const mine = cube({ id: 'cc-mine', importedBy: 'fk:alice', importerName: 'Alice', mine: true });
    const theirs = cube({ id: 'cc-theirs', importedBy: 'fk:bob', importerName: 'Bob', mine: false });
    const pools = stubPools({ listCubes: vi.fn().mockResolvedValue([mine, theirs]) });

    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId(`inventory-refresh-${mine.id}`)).not.toBeNull());

    expect(screen.getByTestId(`inventory-refresh-${theirs.id}`), 'refresh: any friend').not.toBeNull();
    expect(screen.getByTestId(`inventory-delete-${mine.id}`), 'delete: the importer').not.toBeNull();
    expect(screen.queryByTestId(`inventory-delete-${theirs.id}`), 'delete: not another friend').toBeNull();
  });

  it('names a cube’s importer, never by an id, and says nothing for one nobody can name', async () => {
    const named = cube({ id: 'cc-named', importedBy: 'fk:9401c0fa727e95b0', importerName: 'Bob', mine: false });
    const unnamed = cube({ id: 'cc-unnamed', importedBy: 'fk:1f7da5749ef6d295', importerName: null, mine: false });
    const pools = stubPools({ listCubes: vi.fn().mockResolvedValue([named, unnamed]) });

    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId('inventory-meta-cc-named')).not.toBeNull());
    expect(screen.getByTestId('inventory-meta-cc-named').textContent).toBe('100 cards · Bob');
    expect(screen.getByTestId('inventory-meta-cc-unnamed').textContent).toBe('100 cards');
  });

  it('refreshing calls the client and reloads the list', async () => {
    const mine = cube();
    const refreshCube = vi.fn().mockResolvedValue({ ok: true, cube: mine });
    const listCubes = vi.fn().mockResolvedValue([mine]);
    const pools = stubPools({ listCubes, refreshCube });

    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId(`inventory-refresh-${mine.id}`)).not.toBeNull());

    fireEvent.click(screen.getByTestId(`inventory-refresh-${mine.id}`));
    await waitFor(() => expect(refreshCube).toHaveBeenCalledWith(mine.id));
    await waitFor(() => expect(listCubes).toHaveBeenCalledTimes(2));
  });

  it('deleting calls the client and reloads the list', async () => {
    const mine = cube();
    const deleteCube = vi.fn().mockResolvedValue({ ok: true });
    const listCubes = vi.fn().mockResolvedValue([mine]);
    const pools = stubPools({ listCubes, deleteCube });

    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId(`inventory-delete-${mine.id}`)).not.toBeNull());

    fireEvent.click(screen.getByTestId(`inventory-delete-${mine.id}`));
    await waitFor(() => expect(deleteCube).toHaveBeenCalledWith(mine.id));
    await waitFor(() => expect(listCubes).toHaveBeenCalledTimes(2));
  });

  it('never shows the raw ISO refresh timestamp', async () => {
    const mine = cube({ refreshedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
    const pools = stubPools({ listCubes: vi.fn().mockResolvedValue([mine]) });

    render(cubesTab(pools));
    const meta = await waitFor(() => screen.getByTestId(`inventory-meta-${mine.id}`));
    expect(meta.textContent).toContain('5m ago');
    expect(meta.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it('a list read sent before a later write answers lands nothing once a newer read has: the deleted cube stays gone', async () => {
    const mine = cube({ id: 'cc-mine' });
    const theirs = cube({ id: 'cc-theirs', importedBy: 'u-bob' });
    let server = [mine, theirs];
    const held: (() => void)[] = [];
    // Each read answers with the list as it stood when it was asked, when the test says so.
    const listCubes = vi.fn(() => {
      const answer = server;
      return listCubes.mock.calls.length === 1 ? Promise.resolve(answer) : new Promise<CubeListing[]>((resolve) => held.push(() => resolve(answer)));
    });
    const refreshCube = vi.fn().mockResolvedValue({ ok: true, cube: theirs });
    const deleteCube = vi.fn(async () => {
      server = [theirs];
      return { ok: true as const };
    });
    render(cubesTab(stubPools({ listCubes, refreshCube, deleteCube })));
    await waitFor(() => expect(screen.getByTestId(`inventory-delete-${mine.id}`)).not.toBeNull());

    fireEvent.click(screen.getByTestId(`inventory-refresh-${theirs.id}`));
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByTestId(`inventory-delete-${mine.id}`));
    await waitFor(() => expect(held).toHaveLength(2));

    await act(async () => held[1]!());
    await waitFor(() => expect(screen.queryByTestId(`inventory-cube-${mine.id}`)).toBeNull());
    await act(async () => held[0]!());
    expect(screen.queryByTestId(`inventory-cube-${mine.id}`), 'the older list lands nothing').toBeNull();
  });

  it('draws the shared import card', async () => {
    const pools = stubPools();
    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId('pool-picker-import-link')).not.toBeNull());
  });

  it('importing a link calls the client and reloads the list', async () => {
    const mine = cube();
    const importCube = vi.fn().mockResolvedValue({ ok: true, cube: mine });
    const listCubes = vi.fn().mockResolvedValue([]);
    const pools = stubPools({ listCubes, importCube });

    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId('pool-picker-import-link')).not.toBeNull());

    fireEvent.change(screen.getByTestId('pool-picker-import-link'), { target: { value: 'cubecobra.com/cube/x' } });
    fireEvent.click(screen.getByTestId('pool-picker-import-go'));
    await waitFor(() => expect(importCube).toHaveBeenCalledWith({ link: 'cubecobra.com/cube/x' }));
    await waitFor(() => expect(listCubes).toHaveBeenCalledTimes(2));
  });

  it('a pasted list asks its name, and is imported under it', async () => {
    const importCube = vi.fn().mockResolvedValue({ ok: true, cube: cube() });
    const pools = stubPools({ listCubes: vi.fn().mockResolvedValue([]), importCube });

    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId('pool-picker-import-link')).not.toBeNull());
    expect(screen.queryByTestId('pool-picker-import-name'), 'a link has a name of its own').toBeNull();

    fireEvent.change(screen.getByTestId('pool-picker-import-link'), { target: { value: '1 Forest\n1 Island\n' } });
    expect((screen.getByTestId('pool-picker-import-go') as HTMLButtonElement).disabled, 'no name yet').toBe(true);
    fireEvent.change(screen.getByTestId('pool-picker-import-name'), { target: { value: ' My cube ' } });
    fireEvent.click(screen.getByTestId('pool-picker-import-go'));
    await waitFor(() => expect(importCube).toHaveBeenCalledWith({ name: 'My cube', list: '1 Forest\n1 Island' }));
  });

  it('a pasted list has no refresh', async () => {
    const pasted = cube({ id: 'list-1', origin: 'list', cubeCobraId: null });
    const pools = stubPools({ listCubes: vi.fn().mockResolvedValue([pasted]) });

    render(cubesTab(pools));
    await waitFor(() => expect(screen.getByTestId('inventory-cube-list-1')).not.toBeNull());
    expect(screen.queryByTestId('inventory-refresh-list-1')).toBeNull();
    expect(screen.getByTestId('inventory-delete-list-1')).not.toBeNull();
  });

  it('reads the caller’s library once: the stars come with it, never from a second read', async () => {
    const mine = cube();
    const poolFavourites = vi.fn().mockResolvedValue(new Set());
    const read = vi.fn(async () => ({ favourites: new Set<string>(), lastPlayed: new Map(), built: [], poolFavourites: new Set([`cube:${mine.id}`]) }));
    const client: MyDecksClient = { list: async () => [], rename: () => Promise.reject(new Error('unused')), remove: () => Promise.reject(new Error('unused')) };
    render(createElement(LibraryScreen, { tab: 'cubes', pools: stubPools({ listCubes: vi.fn().mockResolvedValue([mine]), poolFavourites }), decks: client, library: { library: read, setFavourite: async () => ({ ok: true as const }) }, deckRecords: async () => new Map() }));
    await waitFor(() => expect(screen.getByTestId(`inventory-cube-${mine.id}`).querySelector('[aria-pressed="true"]')).not.toBeNull());
    expect(read).toHaveBeenCalledTimes(1);
    expect(poolFavourites).not.toHaveBeenCalled();
  });

  it('offers a cube’s rules to whoever may edit them, and saves what the editor holds', async () => {
    const mine = cube({ canEdit: true, ruleset: { deck: { minMain: 25 }, game: {}, draft: { formats: [{ title: 'Two seats', seats: [2, 2], packs: [{ size: 8, steps: [{ kind: 'pick', n: 1 }, { kind: 'burn', n: 1 }, { kind: 'pass' }] }] }], choice: null } } });
    const theirs = cube({ id: 'cc-theirs', mine: false, canEdit: false });
    const setCubeRuleset = vi.fn().mockResolvedValue({ ok: true, cube: mine });
    render(cubesTab(stubPools({ listCubes: vi.fn().mockResolvedValue([mine, theirs]), setCubeRuleset })));
    await waitFor(() => expect(screen.getByTestId(`inventory-rules-${mine.id}`)).not.toBeNull());
    expect(screen.queryByTestId(`inventory-rules-${theirs.id}`)).toBeNull();

    fireEvent.click(screen.getByTestId(`inventory-rules-${mine.id}`));
    expect((screen.getByTestId('ruleset-minMain') as HTMLInputElement).value).toBe('25');
    expect(screen.getByTestId('ruleset-format-0').textContent).toContain('Pick 1 · Burn 1 · Pass');
    fireEvent.change(screen.getByTestId('ruleset-startingLife'), { target: { value: 'x' } });
    expect((screen.getByTestId('cube-rules-save') as HTMLButtonElement).disabled, 'a field the schema refuses holds Save').toBe(true);
    fireEvent.change(screen.getByTestId('ruleset-startingLife'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('cube-rules-save'));
    await waitFor(() => expect(setCubeRuleset).toHaveBeenCalledWith(mine.id, { deck: { minMain: 25 }, game: { startingLife: 3 }, draft: mine.ruleset!.draft }));
    await waitFor(() => expect(screen.queryByTestId('cube-rules')).toBeNull());
  });

  it('confirms a Cube Cobra import’s rules, the primer’s suggestions filled in, and Save keeps them on the cube', async () => {
    const mine = cube({ canEdit: true, ruleset: null });
    const importCube = vi.fn().mockResolvedValue({ ok: true, cube: mine, primer: { text: 'House rules: life 7, deck 30.', startingLife: 7, minMain: 30 } });
    const setCubeRuleset = vi.fn().mockResolvedValue({ ok: true, cube: mine });
    render(cubesTab(stubPools({ listCubes: vi.fn().mockResolvedValue([]), importCube, setCubeRuleset })));
    await waitFor(() => expect(screen.getByTestId('pool-picker-import-link')).not.toBeNull());
    fireEvent.change(screen.getByTestId('pool-picker-import-link'), { target: { value: 'cubecobra.com/cube/x' } });
    fireEvent.click(screen.getByTestId('pool-picker-import-go'));

    await waitFor(() => expect(screen.getByTestId('import-rules')).not.toBeNull());
    expect((screen.getByTestId('ruleset-startingLife') as HTMLInputElement).value).toBe('7');
    expect((screen.getByTestId('ruleset-minMain') as HTMLInputElement).value).toBe('30');
    expect(screen.getByTestId('import-rules-primer').textContent).toContain('House rules');
    fireEvent.click(screen.getByTestId('import-rules-save'));
    await waitFor(() => expect(setCubeRuleset).toHaveBeenCalledWith(mine.id, { deck: { minMain: 30 }, game: { startingLife: 7 }, draft: { formats: [], choice: null } }));
  });

  it('asks nothing after a pasted list: it brings no rules', async () => {
    const importCube = vi.fn().mockResolvedValue({ ok: true, cube: cube({ id: 'list-1', origin: 'list', cubeCobraId: null }) });
    render(cubesTab(stubPools({ listCubes: vi.fn().mockResolvedValue([]), importCube })));
    await waitFor(() => expect(screen.getByTestId('pool-picker-import-link')).not.toBeNull());
    fireEvent.change(screen.getByTestId('pool-picker-import-link'), { target: { value: 'Forest\nIsland' } });
    fireEvent.change(screen.getByTestId('pool-picker-import-name'), { target: { value: 'Lands' } });
    fireEvent.click(screen.getByTestId('pool-picker-import-go'));
    await waitFor(() => expect(importCube).toHaveBeenCalled());
    expect(screen.queryByTestId('import-rules')).toBeNull();
  });
});
