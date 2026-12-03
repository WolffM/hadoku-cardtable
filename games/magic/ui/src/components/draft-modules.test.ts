// @vitest-environment jsdom
/*
 * The draft screen's pieces, each where its importers can take it: the pack's skeleton is fitted by
 * the pack's own fit, a page that needs the pack's tools takes them from their own module and of the
 * draft screen only the skeleton (whose backs are styled through the screen's tree), the room's
 * spectators are game-ui's row with no Magic shim in front of it, and the pack share a refused store
 * cannot keep is answered by ui-shell's store, quietly.
 *
 * No JSX: the root vitest config globs `*.test.ts`, so a `.tsx` test would not be collected.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

/** The one box every `useBox` reads in this file: the pack and its skeleton are measured alike. */
const fit = vi.hoisted(() => ({ box: { width: 0, height: 0 } }));
vi.mock('./cardFit.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cardFit.ts')>()),
  useBox: () => [() => undefined, fit.box, null],
}));
vi.mock('@wolffm/prefs-client/react', () => ({
  usePrefs: () => ({ prefs: {}, save: () => Promise.resolve(), loading: false, error: null }),
}));
vi.mock('../play/live/prefs.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../play/live/prefs.ts')>()),
  getPlayPrefsClient: () => ({}),
}));

import { loadFixtures } from '../draft/fixtures.ts';
import { initialState, visiblePack } from '../draft/table.ts';
import { DraftScreen, PackSkeleton } from './DraftScreen.tsx';
import { PackView, type PackLayout } from './PackView.tsx';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');
const SITE = resolve(SRC, '../../../../apps/ui/src');
const source = (path: string): string => readFileSync(path, 'utf8');

/** Every non-test module under `dir`. */
function modules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return modules(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/** Whether `src` imports a module named `name` (`.tsx` or bare), from any directory. */
const importsModule = (src: string, name: string): boolean => new RegExp(`from\\s+['"][^'"]*/${name}(\\.tsx)?['"]`).test(src);

const seatView = () => {
  const view = loadFixtures().find((v) => v.viewer.kind === 'seat' && v.draftId === 'draft:fx-open');
  if (!view) throw new Error('expected a seat fixture');
  return view;
};

afterEach(() => {
  cleanup();
  fit.box = { width: 0, height: 0 };
  vi.restoreAllMocks();
});

describe('the pack skeleton', () => {
  const cases: [string, PackLayout, number, number][] = [
    ['a wide fan', 'fan', 900, 400],
    ['a fan exactly as wide as the fan needs', 'fan', 480, 400],
    ['a fan too narrow to fan', 'fan', 479, 400],
    ['a grid', 'grid', 900, 400],
  ];
  it.each(cases)('is laid out as the pack it stands in for: %s', (_, layout, width, height) => {
    const cards = visiblePack(initialState(seatView()));
    expect(cards).toHaveLength(15);
    fit.box = { width, height };
    const skeleton = render(createElement(PackSkeleton, { layout })).container.querySelector<HTMLElement>('[data-skeleton="pack"]')!;
    const pack = render(createElement(PackView, { cards, layout, disabled: false, emptyNote: '' })).container.querySelector<HTMLElement>('[data-testid="pack"]')!;
    expect(skeleton.className).toBe(pack.className);
    expect(skeleton.getAttribute('style')).toBe(pack.getAttribute('style'));
  });
});

describe('the draft screen’s importers', () => {
  it('Rally’s pack page takes the pack’s tools from their own module, and of the draft screen only the skeleton', () => {
    const from = [...source(join(SRC, 'rally/RallyEmbed.tsx')).matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*\/DraftScreen(?:\.tsx)?['"]/g)];
    const names = from.flatMap((m) => m[1]!.split(',').map((n) => n.trim()).filter((n) => n !== ''));
    expect(names.sort((a, b) => a.localeCompare(b))).toEqual(['GHOST_PACK', 'PackSkeleton']);
  });

  it('the room’s spectators are game-ui’s row: no module imports a Magic shim of it', () => {
    const shim = [...modules(SRC), ...modules(SITE)].filter((m) => importsModule(source(m), 'RoomSpectators'));
    expect(shim).toEqual([]);
  });

  it('the draft screen has no fixture stepper and no title of its own', () => {
    const props = /export interface DraftScreenProps \{([\s\S]*?)\n\}/.exec(source(join(HERE, 'DraftScreen.tsx')))?.[1];
    expect(props).toBeDefined();
    expect(props).not.toMatch(/^\s*(nextPayload|onAdvance|title)\??:/m);
  });
});

describe('the pack share in a store that refuses', () => {
  it('is read and chosen without a warning, and the divider still moves', () => {
    // The body's rows as the stylesheet lays them out (this DOM reads no stylesheet of its own).
    const sheet = document.createElement('style');
    sheet.textContent = '.draft__body { display: grid; }';
    document.head.append(sheet);
    const refuse = (): never => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { container } = render(createElement(DraftScreen, { state: initialState(seatView()), onChange: () => undefined }));
      const body = container.querySelector<HTMLElement>('.draft__body')!;
      const row = (): number => parseFloat(body.style.getPropertyValue('--pack-row'));
      const at = row();
      fireEvent.keyDown(screen.getByTestId('pack-divider'), { key: 'ArrowUp' });
      expect(row()).toBeLessThan(at);
      fireEvent.doubleClick(screen.getByTestId('pack-divider'));
      expect(row(), 'today’s split again').toBeCloseTo(at, 1);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      sheet.remove();
    }
  });
});
