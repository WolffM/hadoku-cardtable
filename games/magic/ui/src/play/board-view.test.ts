/*
 * The board's view model is its own module: drawing a board, or asking where a card is, does not load the
 * wire builder (`./adapter.ts`). Only the modules that build a view import the builder, and "which
 * battlefield holds this card" is answered once, here, rather than written out by hand at every reader.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { battlefieldEntry, onOwnBattlefield, type BoardCard, type BoardPlayer, type BoardView } from './board-view.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ADAPTER = join(SRC, 'play/adapter.ts');

const card = (id: number): BoardCard => ({
  id,
  card: { name: `card ${id}` } as BoardCard['card'],
  tapped: false,
  summoningSick: false,
  damage: 0,
  counters: [],
  attacking: false,
  blocking: false,
  token: false,
});

const player = (id: number, isViewer: boolean, zones: Partial<Pick<BoardPlayer, 'hand' | 'battlefield' | 'graveyard'>>): BoardPlayer => ({
  id,
  name: `player ${id}`,
  life: 20,
  isViewer,
  isActive: false,
  hasPriority: false,
  hasLost: false,
  hand: zones.hand ?? null,
  handCount: zones.hand?.length ?? 0,
  libraryCount: 0,
  battlefield: zones.battlefield ?? [],
  graveyard: zones.graveyard ?? [],
  exile: [],
});

const me = player(1, true, { hand: [card(10)], battlefield: [card(11)], graveyard: [card(12)] });
const them = player(2, false, { battlefield: [card(21)], graveyard: [card(22)] });
const view: BoardView = {
  seq: 1,
  title: '',
  turn: 1,
  phase: 'MAIN1',
  phaseLabel: 'Main 1',
  activePlayerId: 1,
  players: [me, them],
  stack: [],
  gameOver: false,
  missingCardIds: [],
};

describe('which battlefield holds a card', () => {
  it('finds a card on either seat\'s battlefield, with the player whose it is', () => {
    expect(battlefieldEntry(view, 11)).toEqual({ player: me, card: me.battlefield[0] });
    expect(battlefieldEntry(view, 21)).toEqual({ player: them, card: them.battlefield[0] });
  });

  it('finds nothing for a card in a hand, a graveyard or nowhere', () => {
    for (const id of [10, 12, 22, 99]) expect(battlefieldEntry(view, id)).toBeUndefined();
    expect(battlefieldEntry(null, 11)).toBeUndefined();
  });

  it('is the viewer\'s own battlefield only for a card on the viewer\'s side', () => {
    expect(onOwnBattlefield(view, 11)).toBe(true);
    for (const id of [21, 10, 12, 99]) expect(onOwnBattlefield(view, id)).toBe(false);
    expect(onOwnBattlefield(undefined, 11)).toBe(false);
  });
});

/** Every source module under the UI's `src`, by its path from there. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) ? [relative(SRC, p)] : [];
  });
}
const production = sources(SRC).filter((f) => !/\.(test|testing)\./.test(f));
const read = (file: string): string => readFileSync(join(SRC, file), 'utf8');

/** Every module statement of `file` that names another module: an import or a re-export (`export … from`), whole. */
const MODULE_STATEMENT = /^(?:import|export)(?:\s+type\b)?\s*(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+(?:\s*,\s*\{[^}]*\})?)\s*from\s*['"][^'"]+['"]|^import\s*['"][^'"]+['"]/gm;

/** Whether `file` imports or re-exports `./adapter.ts`, by any relative path, statically or not, for types or values. */
function importsAdapter(file: string): boolean {
  const specs = [...read(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]!);
  return specs.some((s) => s.startsWith('.') && resolve(SRC, dirname(file), s) === ADAPTER);
}

describe('the view model does not load the builder', () => {
  it('the view model and the card words import nothing but types', () => {
    for (const file of ['play/board-view.ts', 'play/card-words.ts']) {
      const statements = read(file).match(MODULE_STATEMENT) ?? [];
      expect(statements.filter((statement) => !/^(?:import|export) type\b/.test(statement)), file).toEqual([]);
    }
  });

  it('only the modules that build a view import the builder', () => {
    expect(production.filter(importsAdapter).sort()).toEqual(['play/fixtures.ts', 'play/live/match.ts', 'play/prompts/lookup.ts', 'sound/captured.ts']);
  });

  it('no module looks a card up on a battlefield by hand', () => {
    const lookup = /battlefield\.(some|find)\(\(?[a-z]+\)? => [a-z]+\.id === /;
    expect(production.filter((f) => f !== 'play/board-view.ts' && lookup.test(read(f)))).toEqual([]);
  });
});
