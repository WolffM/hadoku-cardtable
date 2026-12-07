// @vitest-environment jsdom
/*
 * game-ui ships the paint for what it draws: every class its front page, seats, patch notes,
 * gallery and room screen draw, and ui-shell's gain slider, is styled by a stylesheet the component
 * itself reaches through its imports, so a game gets a finished page by importing the components,
 * never by copying cardtable's sheets (bomberman's `lobby.css` and `SeatOverlay.css` were exactly
 * those copies). The few classes left to the host are named below with why.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withoutComments } from '../css-source.testing.ts';
import { createElement, type ReactElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

vi.mock('../sound/index.ts', () => ({ playRole: () => undefined }));

import { RoomFront, type RoomFrontClient, type RoomFrontFeed, type RoomFrontRoom } from './RoomFront.tsx';
import { LobbyShell } from './LobbyShell.tsx';
import { SeatList } from '../seats/SeatChip.tsx';
import { SpectatorRow } from '../seats/SpectatorRow.tsx';
import { registerPlayerMark } from '../components/Avatar.tsx';
import { PatchNotesCard } from './PatchNotesCard.tsx';
import { Gallery, GallerySkeleton } from './Gallery.tsx';
import { RoomShell, type RoomShellProps } from '../rooms/screen/RoomShell.tsx';
import { RoomHomeProvider } from '../rooms/screen/room-exit.tsx';
import { Reveal } from '@hadoku/ui-shell/components';
import { GainSlider } from '@hadoku/ui-shell/sound';

registerPlayerMark(({ className }) => createElement('svg', { className }));

afterEach(cleanup);

const HERE = dirname(fileURLToPath(import.meta.url));
const GAME_UI = resolve(HERE, '..');
const UI_SHELL = resolve(HERE, '../../../ui-shell/src');
const ROOTS = [GAME_UI, UI_SHELL];

/**
 * ui-shell's chrome sheet is global: the host mounts the chrome once, and its rules (the error line)
 * paint whatever draws their class, wherever it is.
 */
const GLOBAL = [resolve(UI_SHELL, 'chrome/chrome.css')];

/** The two packages by name, for a bare `@hadoku/<package>/<path>` import: where each is, and its `exports`. */
const PACKAGES = new Map(
  ROOTS.map((src) => {
    const manifest = JSON.parse(readFileSync(resolve(src, '../package.json'), 'utf8')) as { name: string; exports: Record<string, string> };
    return [manifest.name, { root: resolve(src, '..'), exports: manifest.exports }] as const;
  }),
);

/** The file an `exports` map names for `sub` (`./front/Gallery`), its `./*` pattern included. */
function exported(exports: Record<string, string>, sub: string): string | undefined {
  if (exports[sub] !== undefined) return exports[sub];
  for (const [key, target] of Object.entries(exports)) {
    const star = key.indexOf('*');
    if (star >= 0 && sub.startsWith(key.slice(0, star)) && sub.endsWith(key.slice(star + 1))) return target.replace('*', sub.slice(star, sub.length - (key.length - star - 1)));
  }
  return undefined;
}

const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();

/** Where `spec`, imported by `from`, is on disk; null for a package outside these two (react, the themes). */
function resolveImport(spec: string, from: string): string | null {
  if (spec.startsWith('.')) {
    const p = resolve(dirname(from), spec);
    return [p, `${p}.ts`, `${p}.tsx`, join(p, 'index.ts')].find(isFile) ?? null;
  }
  const name = spec.split('/').slice(0, 2).join('/');
  const pkg = PACKAGES.get(name);
  const target = pkg === undefined ? undefined : exported(pkg.exports, `.${spec.slice(name.length)}`);
  return pkg === undefined || target === undefined ? null : resolve(pkg.root, target);
}

const IMPORT = /^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/gm;

/** Every sheet `entries` (the modules a game imports to draw them) reach through their value imports, and the global ones. */
function sheetsReached(entries: string[]): string[] {
  const seen = new Set<string>();
  const sheets = [...GLOBAL];
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (file.endsWith('.css')) sheets.push(file);
    if (!/\.tsx?$/.test(file)) return;
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const spec = m[2] ?? m[3];
      if (m[1] !== undefined || spec === undefined) continue;
      const to = resolveImport(spec, file);
      if (to !== null) visit(to);
    }
  };
  for (const entry of entries) visit(entry);
  return sheets;
}

/** Every class `sheets` style. */
function styledClasses(sheets: string[]): Set<string> {
  const out = new Set<string>();
  for (const p of sheets) {
    const css = withoutComments(readFileSync(p, 'utf8'));
    for (const m of css.matchAll(/([^{};]+)\{/g)) for (const c of m[1]!.replace(/\[[^\]]*\]/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(c[1]!);
  }
  return out;
}

/** Classes these components draw that the host app paints, by design. */
const HOST: Record<string, string> = {
  shell: 'the host’s own screen shell (`LobbyShell.css` adds to it under `lobby-shell`)',
  'shell--fit': 'the host’s own screen shell, fitted to the window',
  shell__head: 'the host’s screen shell’s head row',
  shell__title: 'the host’s screen shell’s title',
  shell__tools: 'the host’s screen shell’s tool row',
  button: 'the host’s plain button: a front card’s one action (`front-card__more`) adds the card’s accent to it',
  'ct-surface': 'not drawn here: a host passes its raised surface as `createPanelClassName`',
  'ct-panel': 'the trim hook: ui-shell’s `trim.css` decorates it only when a trim is chosen',
  'ct-panel__title': 'the trim hook’s title, decorated only when a trim is chosen',
  'hdk-icon': '`@wolffm/themes`’ own icon (the dialog’s close), painted by the themes package',
};

const room = (over: Partial<RoomFrontRoom>): RoomFrontRoom => ({
  id: 'r-1',
  name: 'One',
  gameType: 'toy',
  locked: false,
  members: [{ id: 'm-1', name: 'Ann', avatarId: 'knight' }],
  you: { id: 'm-1' },
  view: { seatsFilled: 1, seatsCapacity: 2, state: { key: 'lobby', label: 'Lobby', detail: 'Waiting' }, primaryAction: 'Join', extraWatch: true },
  ...over,
});

const quiet: RoomFrontFeed = {
  follow(_target, refresh) {
    refresh();
    return () => undefined;
  },
};

function client(rooms: RoomFrontRoom[]): RoomFrontClient<RoomFrontRoom> {
  return {
    list: () => Promise.resolve({ rooms }),
    create: () => Promise.reject(new Error('unused')),
    join: () => Promise.reject(new Error('unused')),
    reset: () => Promise.resolve({ ok: true }),
  };
}

/** Every class token in the document, the portalled dialog included. */
const drawn = (): Set<string> => new Set([...document.querySelectorAll('[class]')].flatMap((el) => [...el.classList]));

/** What is drawn and neither painted by a sheet `entries` reach nor the host's. */
function unpainted(entries: string[]): string[] {
  const styled = styledClasses(sheetsReached(entries));
  return [...drawn()].filter((c) => !styled.has(c) && HOST[c] === undefined).sort();
}

const gameUi = (path: string): string => resolve(GAME_UI, path);
const uiShell = (path: string): string => resolve(UI_SHELL, path);

const mount = (el: ReactElement): void => {
  render(el);
};

/** Every file under game-ui's and ui-shell's `src` whose name `keep` accepts. */
function packageFiles(keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (keep(e.name)) out.push(p);
    }
  };
  for (const r of ROOTS) walk(r);
  return out;
}

interface Sheet {
  path: string;
  rel: string;
  css: string;
}

/** Every stylesheet under game-ui's and ui-shell's `src`, comments blanked. */
const packageSheets = (): Sheet[] => packageFiles((n) => n.endsWith('.css')).map((p) => ({ path: p, rel: relative(resolve(GAME_UI, '../..'), p), css: withoutComments(readFileSync(p, 'utf8')) }));

/** Each sheet's own components: the source of every module of the two packages that imports it. */
function sheetOwners(): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const file of packageFiles((n) => /\.tsx?$/.test(n) && !n.includes('.test.'))) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(IMPORT)) {
      const to = resolveImport(m[2] ?? m[3] ?? '', file);
      if (to?.endsWith('.css') === true) owners.set(to, [...(owners.get(to) ?? []), src]);
    }
  }
  return owners;
}

/**
 * The hooks a platform sheet offers a game: read with a default of the sheet's own, never required.
 * `--z-*` is the host's stacking scale, read with its number.
 */
const HOOKS = ['--room-front-', '--lobby-shell-', '--seat-', '--conn-', '--bundle-slot-', '--edge-cue-', '--ct-error-', '--z-'];

/**
 * What `sheets` read that is none of: the theme's tokens, a property a platform sheet declares, a hook with a
 * default, or one the sheet's own component writes inline (its name, quoted, in that component's source).
 */
function foreignReads(sheets: Sheet[], declared: Set<string>, owners: Map<string, string[]>): string[] {
  const foreign: string[] = [];
  for (const { path, rel, css } of sheets) {
    for (const m of css.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)) {
      const name = m[1]!;
      if (/^--(color|hdk)-/.test(name) || declared.has(name)) continue;
      if (m[2] === ',' && HOOKS.some((h) => name.startsWith(h))) continue;
      if ((owners.get(path) ?? []).some((src) => new RegExp(`['"]${name}['"]`).test(src))) continue;
      foreign.push(`${rel}: ${name}${m[2] === ',' ? '' : ' (no default)'}`);
    }
  }
  return foreign;
}

describe('every platform stylesheet', () => {
  const sheets = packageSheets();
  const declared = new Set(sheets.flatMap(({ css }) => [...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!)));
  const owners = sheetOwners();
  const revealSheet = uiShell('components/reveal.css');

  // Any game draws these, and a game has the theme's tokens (`@wolffm/themes`) and nothing else:
  // cardtable's own `--ink`/`--danger`/`--radius` aliases resolve to nothing on bomberman's page.
  it('reads the theme’s own tokens, its own properties, or a hook with a default, never a host app’s aliases', () => {
    expect(sheets.length).toBeGreaterThan(10);
    expect(foreignReads(sheets, declared, owners)).toEqual([]);
  });

  it('a property no sheet declares is the sheet’s own when its component writes it inline: Reveal’s length', () => {
    expect(declared.has('--reveal-ms'), 'reveal.css declares none').toBe(false);
    expect(foreignReads([{ path: revealSheet, rel: 'reveal.css', css: '.reveal { animation: reveal-in var(--reveal-ms) both; }' }], declared, owners)).toEqual([]);
  });

  it('a property the sheet’s component never writes is refused', () => {
    expect(foreignReads([{ path: revealSheet, rel: 'test.css', css: '.reveal { animation: reveal-in var(--never-written-ms) both; }' }], declared, owners)).toEqual(['test.css: --never-written-ms (no default)']);
  });
});

describe('game-ui paints what it draws', () => {
  it('the front page: shell, list, a full row, a testing row, the stale line and the create dialog', async () => {
    mount(
      createElement(LobbyShell, {
        navTools: createElement('span', null, 'tools'),
        disclaimer: 'small print',
        children: createElement(RoomFront<RoomFrontRoom>, {
          rooms: client([
            room({ locked: true }),
            room({ id: 'r-2', testing: true }),
          ]),
          gameTypes: [
            { id: 'toy', label: 'Toy' },
            { id: 'other', label: 'Other' },
          ],
          feed: quiet,
          onOpenRoom: () => undefined,
          rowExtras: () => ({
            scene: createElement('svg'),
            typeIcon: createElement('svg'),
            trophy: createElement('svg'),
            modeChip: createElement('span', { className: 'room-card__mode-chip' }, createElement('span', { className: 'room-card__mode-text' }, 'Mode')),
            seriesChip: createElement('span', { className: 'room-card__series-chip' }, 'Bo3'),
            legacyMeta: 'streamed',
          }),
        }),
      }),
    );
    await waitFor(() => expect(screen.getAllByTestId('room-row')).toHaveLength(2));
    screen.getByTestId('room-create-open').click();
    await waitFor(() => expect(screen.getByTestId('room-create')).toBeTruthy());
    expect(unpainted([gameUi('front/LobbyShell.tsx'), gameUi('front/RoomFront.tsx')])).toEqual([]);
  });

  it('the seats: open, closed, the bot, a member with every action, and the spectators', () => {
    mount(
      createElement('div', null, [
        createElement(SeatList, {
          key: 'seats',
          slots: [
            { seat: 0, occupant: { kind: 'member', id: 'm-1', name: 'Ann', ready: true, leader: true, mine: true } },
            { seat: 1, occupant: { kind: 'member', id: 'm-2', name: 'Bo', ready: false, leader: false, mine: false } },
            { seat: 2, occupant: { kind: 'bot', name: 'Knight' } },
            { seat: 3, occupant: { kind: 'closed' } },
            { seat: 4, occupant: { kind: 'open' } },
          ],
          iLead: true,
          realSeatCount: 5,
          mySeat: 0,
          onRemoveMember: () => undefined,
          onBotReplace: () => undefined,
          onMakeLeader: () => undefined,
        }),
        createElement(SpectatorRow, {
          key: 'spectators',
          spectators: [{ id: 'm-3', name: 'Cy' }],
          myId: 'm-1',
          leaderId: 'm-3',
          under: true,
          onWatch: () => undefined,
          onMakeLeader: () => undefined,
        }),
      ]),
    );
    expect(unpainted([gameUi('seats/SeatChip.tsx'), gameUi('seats/SpectatorRow.tsx')])).toEqual([]);
  });

  it('the patch notes: the card, and every release opened to "Read all", credits included', async () => {
    mount(createElement(PatchNotesCard));
    screen.getByTestId('front-patch-notes-read-all').click();
    await waitFor(() => expect(screen.getByTestId('front-patch-notes-modal')).toBeTruthy());
    expect(document.querySelector('.patch-notes__credit'), 'a bundled release credits someone').not.toBeNull();
    expect(unpainted([gameUi('front/PatchNotesCard.tsx')])).toEqual([]);
  });

  it('a gallery of two pages, under its skeleton while it loads', () => {
    const pages = [
      { key: 'one', title: 'One', body: createElement('p', null, 'first'), action: createElement('span', null, 'act') },
      { key: 'two', title: 'Two', body: createElement('p', null, 'second') },
    ];
    mount(
      createElement(Reveal, {
        name: 'gallery',
        shown: false,
        skeleton: createElement(GallerySkeleton, { title: 'One', dots: 2, children: createElement('p', null, 'loading') }),
        children: createElement(Gallery, { testId: 'g', pages }),
      }),
    );
    expect(screen.getAllByTestId('g-dot')).toHaveLength(2);
    expect(unpainted([gameUi('front/Gallery.tsx'), uiShell('components/Reveal.tsx')])).toEqual([]);
  });

  it('the room screen: loading, locked, one it could not read, and a room with its game in the body', () => {
    const base: RoomShellProps = { dataMembers: 2, roomTitle: 'One', resolved: true, children: null };
    mount(createElement(RoomShell, { ...base, dataMembers: undefined, roomTitle: undefined, resolved: false, pending: true }));
    mount(createElement(RoomShell, { ...base, locked: 'need' }));
    mount(createElement(RoomShell, { ...base, roomTitle: undefined, settled: true, roomMissingMessage: 'This room is gone.' }));
    mount(
      createElement(RoomHomeProvider, {
        value: () => undefined,
        children: createElement(RoomShell, {
          ...base,
          leave: () => Promise.resolve(),
          headerTools: createElement('button', { type: 'button' }, 'Close'),
          children: createElement('div', { 'data-testid': 'the-game' }),
        }),
      }),
    );
    expect(screen.getByTestId('room-locked')).toBeTruthy();
    expect(screen.getByTestId('room-missing')).toBeTruthy();
    expect(screen.getByTestId('room-leave')).toBeTruthy();
    expect(unpainted([gameUi('rooms/screen/RoomShell.tsx')])).toEqual([]);
  });
});

describe('ui-shell paints what it draws', () => {
  it('the gain slider', () => {
    mount(createElement(GainSlider, { label: 'Role', value: 1, onCommit: () => undefined }));
    expect(unpainted([uiShell('sound/GainSlider.tsx')])).toEqual([]);
  });
});
