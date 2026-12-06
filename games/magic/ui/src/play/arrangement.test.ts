/*
 * The board's model without a board: the pure arrangement (`arrangement.ts`) and the drop snap
 * (`snap.ts`) in plain node, no DOM. The last block pins the seam itself: the modules that hold the
 * model never reach `Board.tsx`, and nothing outside it reaches the model through `Board.tsx`.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BoardCard } from './board-view.ts';
import { copiesIn, drawnRows, group, handOrder, slotKey, withMove, type Arrangement, type Grouped } from './arrangement.ts';
import { boardFromFixture, PLAY_FIXTURES } from './fixtures.ts';
import { SNAP_RADIUS, snapTo, virtualColumns, type SlotGeometry } from './snap.ts';

const card = (id: number, typeLine = 'Creature — Bear'): BoardCard => ({ id, card: { name: `Card ${id}`, typeLine } }) as BoardCard;
const ids = (g: Grouped, row: 'front' | 'creatures') => g[row].map((pile) => pile.map((c) => c.id));

describe('group keeps the columns the player left', () => {
  it('a gap the player left stays a column; a card that left the battlefield closes up', () => {
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[1], [], [3], [4]] };
    expect(ids(group([card(1), card(3), card(4)], 0, arranged, 'single'), 'front')).toEqual([[1], [], [3], [4]]);
    expect(ids(group([card(1), card(4)], 0, arranged, 'single'), 'front')).toEqual([[1], [], [4]]);
  });

  it('a card stacked onto the pile to its right leaves its column behind as a gap', () => {
    const cards = [card(1), card(2)];
    const rows = group(cards, 0, {}, 'single');
    const next = withMove(rows, 0, {}, 1, 'front', { kind: 'stack', id: 2, onTop: true }, 'single');
    expect(ids(group(cards, 0, next, 'single'), 'front')).toEqual([[], [2, 1]]);
  });
});

describe('withMove into a column the arrangement has never seen', () => {
  it('opens gaps up to the column and puts the card there', () => {
    const rows = group([card(1), card(2)], 0, {}, 'single');
    const next = withMove(rows, 0, {}, 2, 'front', { kind: 'at', column: 4 }, 'single');
    expect(next[slotKey(0, 'front')]).toEqual([[1], [], [], [], [2]]);
    expect(next[slotKey(0, 'back')]).toEqual([]);
  });

  it('a row never named before takes the card at its end, the other layout untouched', () => {
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[9]] };
    const rows = group([card(1, 'Land'), card(2, 'Artifact')], 0, arranged, 'type-separated');
    const next = withMove(rows, 0, arranged, 2, 'lands', { kind: 'end' }, 'type-separated');
    expect(next[slotKey(0, 'lands')]).toEqual([[1], [2]]);
    expect(next[slotKey(0, 'artifacts')]).toEqual([]);
    expect(next[slotKey(0, 'front')]).toEqual([[9]]);
  });
});

describe('handOrder', () => {
  it('the cards the store names first, then the rest in the view’s order', () => {
    const arranged: Arrangement = { [slotKey(0, 'hand')]: [[3], [7], [1]] };
    expect(handOrder([card(1), card(2), card(3)], 0, arranged).map((c) => c.id)).toEqual([3, 1, 2]);
  });
});

describe('snapTo on a three-pile row', () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
  const row: SlotGeometry = {
    slot: 'front',
    box: box(0, 0, 300, 100),
    piles: [
      { id: 1, box: box(0, 10, 80, 90) },
      { id: 2, box: box(100, 10, 180, 90) },
      { id: 3, box: box(200, 10, 280, 90) },
    ],
  };

  it('snaps from SNAP_RADIUS away, and not a pixel further', () => {
    expect(snapTo([row], 150, 100 + SNAP_RADIUS)?.target).toEqual({ kind: 'before', id: 3 });
    expect(snapTo([row], 150, 100 + SNAP_RADIUS + 1)).toBeNull();
    expect(snapTo([row], 300 + SNAP_RADIUS + 1, 50)).toBeNull();
  });

  it('the middle of a card stacks on it, its edge goes in front of it', () => {
    expect(snapTo([row], 140, 20)?.target).toEqual({ kind: 'stack', id: 2, onTop: true });
    expect(snapTo([row], 140, 80)?.target).toEqual({ kind: 'stack', id: 2, onTop: false });
    expect(snapTo([row], 102, 50)?.target).toEqual({ kind: 'before', id: 2 });
  });
});

describe('virtualColumns', () => {
  it('counts the empty columns that fit the row whole', () => {
    expect(virtualColumns({ left: 0, right: 300 }, null, 0, 60, 10)).toBe(4);
    expect(virtualColumns({ left: 0, right: 300 }, 130, 2, 60, 10)).toBe(2);
    expect(virtualColumns({ left: 0, right: 300 }, null, 0, null, 10)).toBe(0);
  });
});

describe('drawnRows: an attacker is drawn on its own, never inside a pile', () => {
  // The operator, 2026-10-28: "when a 'stack' of tokens attacks … let's have them split up into individual
  // cards and not show the 9x pill while the attack is happening."
  const token = (id: number, attacking = false) =>
    ({ id, token: true, attacking, card: { name: 'Goblin', typeLine: 'Token Creature — Goblin' } }) as BoardCard;
  const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];

  it('a pile of N with k attacking: k single columns and one pile of N−k', () => {
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[20], nine, [21]] };
    const cards = [token(20), ...nine.map((id) => token(id, id <= 3)), token(21)];
    const rows = drawnRows(group(cards, 0, arranged, 'single'), 'single');
    expect(ids(rows, 'front')).toEqual([[20], [4, 5, 6, 7, 8, 9], [1], [2], [3], [21]]);
    expect(rows.front.map(copiesIn)).toEqual([null, 6, null, null, null, null]);
  });

  it('every copy attacking: N singles, no pile and no ×N', () => {
    const arranged: Arrangement = { [slotKey(0, 'creatures')]: [nine] };
    const rows = drawnRows(group(nine.map((id) => token(id, true)), 0, arranged, 'type-separated'), 'type-separated');
    expect(ids(rows, 'creatures')).toEqual(nine.map((id) => [id]));
    expect(rows.creatures.every((p) => copiesIn(p) === null)).toBe(true);
  });

  it('one left behind is a lone card, without a ×1', () => {
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[1, 2]] };
    const rows = drawnRows(group([token(1, true), token(2)], 0, arranged, 'single'), 'single');
    expect(ids(rows, 'front')).toEqual([[2], [1]]);
    expect(copiesIn(rows.front[0]!)).toBeNull();
  });

  it('nobody attacking: the rows as grouped, the same object', () => {
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[], nine] };
    const grouped = group(nine.map((id) => token(id)), 0, arranged, 'single');
    expect(drawnRows(grouped, 'single')).toBe(grouped);
    expect(ids(grouped, 'front')).toEqual([[], nine]);
  });

  it('an attacker keeps the gear attached to it', () => {
    const sword = { id: 30, card: { name: 'Sword', typeLine: 'Artifact — Equipment' } } as BoardCard;
    const host = { ...token(1, true), attachedCardIds: [30] };
    const arranged: Arrangement = { [slotKey(0, 'front')]: [[1, 2, 3]] };
    const rows = drawnRows(group([host, token(2), token(3), sword], 0, arranged, 'single'), 'single');
    expect(ids(rows, 'front')).toEqual([[2, 3], [1, 30]]);
  });

  it('a drawing rule: the arrangement store is never written', () => {
    const arranged: Arrangement = { [slotKey(0, 'front')]: [nine] };
    const before = JSON.stringify(arranged);
    drawnRows(group(nine.map((id) => token(id, true)), 0, arranged, 'single'), 'single');
    expect(JSON.stringify(arranged)).toBe(before);
    // Combat over: the same arrangement draws the one pile again.
    expect(ids(drawnRows(group(nine.map((id) => token(id)), 0, arranged, 'single'), 'single'), 'front')).toEqual([nine]);
  });
});

describe('copiesIn: the ×N a pile of copies wears', () => {
  const seed = boardFromFixture(PLAY_FIXTURES[0]!).players.find((p) => p.isViewer)!.battlefield.find((c) => c.id === 8)!;
  const copy = (id: number, over: Partial<BoardCard> = {}): BoardCard => ({ ...seed, id, ...over });

  it('counts a pile of two or more of the same card', () => {
    expect(copiesIn([copy(1), copy(2)])).toBe(2);
    expect(copiesIn([copy(1), copy(2), copy(3)])).toBe(3);
  });

  it('counts nothing for a lone card or an empty column', () => {
    expect(copiesIn([copy(1)])).toBeNull();
    expect(copiesIn([])).toBeNull();
  });

  it('counts nothing when the pile mixes cards', () => {
    expect(copiesIn([copy(1), copy(2), copy(3, { card: { ...seed.card, name: 'Grizzly Bears' } })])).toBeNull();
  });

  it('a token is not the card of the same name', () => {
    expect(copiesIn([copy(1, { token: true }), copy(2, { token: true })])).toBe(2);
    expect(copiesIn([copy(1, { token: true }), copy(2, { token: false })])).toBeNull();
  });

  it('counts nothing when a card in the pile is hidden from this seat', () => {
    expect(copiesIn([copy(1, { hidden: true }), copy(2, { hidden: true })])).toBeNull();
  });

  it('a tapped, damaged or countered copy is still a copy', () => {
    expect(copiesIn([copy(1, { tapped: true }), copy(2, { damage: 2 }), copy(3, { counters: [{ name: 'P1P1', count: 1 }] })])).toBe(3);
  });
});

describe('the model is not Board.tsx’s', () => {
  const here = import.meta.dirname ?? 'games/magic/ui/src/play';
  const read = (path: string): string => readFileSync(path, 'utf8');
  /** Every `import … from '<spec>'` and `import('<spec>')` of a file, with what it takes. */
  const importsOf = (source: string): { spec: string; names: string }[] =>
    [...source.matchAll(/import\s+([^'";]*?)\s*from\s*'([^']+)'|import\(\s*'([^']+)'\s*\)/g)].map((m) => ({ spec: m[2] ?? m[3]!, names: m[1] ?? '*' }));

  it('a file that draws on the model imports it from the model, never through Board.tsx', () => {
    const importers = [
      'card-menu/CardMenu.tsx',
      'card-menu/actions.ts',
      'live/arrangement-sync.ts',
      'live/gestures/cast.ts',
      'live/gestures/hand.ts',
      'live/gestures/install.ts',
      'live/presence.ts',
      'live/prefs.ts',
      '../settings/GameSettings.tsx',
      'live/LiveBoard.tsx',
      'live/useMatchPrefs.ts',
      'live/useBoardLayers.ts',
    ];
    const throughBoard = importers.flatMap((file) =>
      importsOf(read(resolve(here, file)))
        .filter((i) => i.spec.endsWith('/Board.tsx') && i.names.replace(/\s+/g, '') !== '{Board}')
        .map((i) => `${file}: import ${i.names} from '${i.spec}'`),
    );
    expect(throughBoard).toEqual([]);
  });

  it('the model’s own imports never reach Board.tsx (no cycle through the card menu)', () => {
    const seen = new Set<string>();
    const reached: string[] = [];
    const walk = (file: string, from: string): void => {
      if (seen.has(file) || !/\.tsx?$/.test(file)) return;
      seen.add(file);
      if (file.endsWith('/Board.tsx')) reached.push(from);
      for (const { spec } of importsOf(read(file))) if (spec.startsWith('.')) walk(resolve(dirname(file), spec), file);
    };
    for (const file of ['interaction.ts', 'arrangement.ts', 'arrangement-store.ts', 'snap.ts', 'placement.ts', 'card-menu/actions.ts']) walk(resolve(here, file), file);
    expect(reached).toEqual([]);
    expect(seen.size).toBeGreaterThan(6);
  });
});
