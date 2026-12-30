// @vitest-environment jsdom
/*
 * A cube's page from the Library (`#/library/cubes/<id>`): a cube that is not from Cube Cobra lists
 * its cards, and once people have drafted it, its head links to its card statistics.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { CubeListing } from '@hadoku/shared';

const cubes: CubeListing[] = [];
vi.mock('../rooms/api.ts', () => ({
  poolsClient: () => ({ listCubes: async () => cubes, cubeCards: async () => [] }),
}));

const { CubePage } = await import('./CubeAnalysisScreen.tsx');

const listed = (id: string, drafts: number): CubeListing => ({
  id,
  name: `Cube ${id}`,
  size: 0,
  origin: 'list',
  cubeCobraId: null,
  importedBy: 'u-me',
  importedAt: new Date().toISOString(),
  refreshedAt: null,
  verdict: null,
  artId: null,
  importerName: 'Me',
  mine: true,
  usage: { drafts },
});

afterEach(() => {
  cleanup();
  cubes.length = 0;
});

describe('a cube’s page', () => {
  it('links a drafted cube to its card statistics', async () => {
    cubes.push(listed('list-drafted', 2));
    render(createElement(CubePage, { cubeId: 'list-drafted' }));
    await waitFor(() => expect(screen.getByTestId('cube-page-stats').getAttribute('href')).toBe('#/cubes/list-drafted'));
  });

  it('offers no statistics for a cube nobody drafted', async () => {
    cubes.push(listed('list-fresh', 0));
    render(createElement(CubePage, { cubeId: 'list-fresh' }));
    await waitFor(() => expect(screen.getByText('Cube list-fresh')).not.toBeNull());
    expect(screen.queryByTestId('cube-page-stats')).toBeNull();
  });
});
