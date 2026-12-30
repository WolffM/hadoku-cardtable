// @vitest-environment jsdom
/**
 * The stats page's Cubes tab (`CubeStats.tsx`) over stub loaders: the list of drafted cubes, a
 * cube's cards and colours, its sorts and its search, and the bot toggle reading again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createStatsCache } from '@wolffm/game-stats-ui';

import type { CubeCardStats, CubeStats, CubeStatsEntry } from '@hadoku/shared';

import { CubesTab, type CubeStatsLoaders } from './CubeStats.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const totals = (wins: number, losses: number) => ({ games: wins + losses, wins, losses, draws: 0 });
const row = (name: string, over: Partial<CubeCardStats> = {}): CubeCardStats => ({
  name,
  drafted: 0,
  avgPick: null,
  firstPicks: 0,
  decks: 0,
  maindecked: 0,
  combos: [],
  inDeck: totals(0, 0),
  played: totals(0, 0),
  ...over,
});

const LIST: CubeStatsEntry[] = [{ cubeId: 'cc-test', name: 'Test Cube', artId: null, drafts: 4, games: 9, mine: true }];

const STATS = (bots: boolean): CubeStats => ({
  cubeId: 'cc-test',
  name: 'Test Cube',
  bots,
  drafts: 4,
  games: bots ? 9 : 3,
  colours: [{ value: 'UR', ...totals(5, 2) }, { value: 'C', ...totals(0, 1) }],
  cards: [
    row('Lightning Bolt', { drafted: 4, avgPick: 2.5, decks: 4, maindecked: 3, combos: [['UR', 2], ['R', 1]], inDeck: totals(6, 2), played: totals(4, 0) }),
    row('Grizzly Bears', { drafted: 2, avgPick: 9, decks: 2, maindecked: 1, inDeck: totals(1, 3), played: totals(0, 2) }),
    row('Ancestral Recall', { drafted: 3, avgPick: 1 }),
  ],
});

function loaders(): CubeStatsLoaders & { asked: boolean[] } {
  const asked: boolean[] = [];
  return { asked, list: async () => LIST, stats: async (_id, bots) => (asked.push(bots), STATS(bots)) };
}

const names = () => screen.getAllByTestId('cube-stats-card').map((r) => r.querySelector('.ct-cubestats__name span')!.textContent);

describe('the Cubes tab', () => {
  it('lists every drafted cube with its drafts and games, each opening its own page', async () => {
    render(createElement(CubesTab, { cube: undefined, cache: createStatsCache(), loaders: loaders() }));
    const link = await screen.findByTestId('cube-stats-open-cc-test');
    expect(link.getAttribute('href')).toBe('#/cubes/cc-test');
    expect(link.textContent).toContain('Test Cube');
    expect(link.textContent).toContain('4 drafts · 9 games');
  });

  it("draws a cube's cards most drafted first, each with its picks, maindeck share, colours and win rates", async () => {
    render(createElement(CubesTab, { cube: 'cc-test', cache: createStatsCache(), loaders: loaders() }));
    await waitFor(() => expect(screen.getAllByTestId('cube-stats-card')).toHaveLength(3));
    expect(screen.getByTestId('cube-stats-name').textContent).toBe('Test Cube');
    expect(screen.getByTestId('cube-stats-name').getAttribute('href'), 'the name opens the cube’s own page').toBe('#/library/cubes/cc-test');
    expect(names()).toEqual(['Lightning Bolt', 'Ancestral Recall', 'Grizzly Bears']);
    const bolt = screen.getAllByTestId('cube-stats-card')[0]!;
    expect([...bolt.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['Lightning Bolt', '4', '2.5', '3/4', '2', '75%8', '100%4']);
    // Its decks' colours as pips, most first, a count beside any seen more than once.
    expect([...bolt.querySelectorAll('.ct-cubestats__combo [data-colors]')].map((p) => p.getAttribute('data-colors'))).toEqual(['UR', 'R']);
    expect(screen.getAllByTestId('cube-stats-colour')).toHaveLength(2);
  });

  it('sorts by any column and finds a card by name', async () => {
    render(createElement(CubesTab, { cube: 'cc-test', cache: createStatsCache(), loaders: loaders() }));
    await waitFor(() => expect(screen.getAllByTestId('cube-stats-card')).toHaveLength(3));
    fireEvent.click(screen.getByTestId('cube-stats-sort-avgPick'));
    expect(names()).toEqual(['Ancestral Recall', 'Lightning Bolt', 'Grizzly Bears']);
    fireEvent.click(screen.getByTestId('cube-stats-sort-inDeck'));
    expect(names()).toEqual(['Lightning Bolt', 'Grizzly Bears', 'Ancestral Recall']);
    fireEvent.change(screen.getByTestId('cube-stats-find'), { target: { value: 'bear' } });
    expect(names()).toEqual(['Grizzly Bears']);
  });

  it('reads again without bots when they are turned off', async () => {
    const l = loaders();
    render(createElement(CubesTab, { cube: 'cc-test', cache: createStatsCache(), loaders: l }));
    await waitFor(() => expect(screen.getByTestId('cube-stats-cards').textContent).toContain('9 games'));
    fireEvent.click(screen.getByRole('button', { name: 'Without bots' }));
    await waitFor(() => expect(screen.getByTestId('cube-stats-cards').textContent).toContain('3 games'));
    expect(l.asked).toContain(false);
  });
});
