/**
 * A room's format id and the helpers that build it, read it and pick one (`format-id.ts`), apart
 * from the lobby that stores it. The cases that open a lobby to prove a room keeps its format stay
 * in `lobby.test.ts`.
 *
 * The import pin at the end is what keeps the module its own: the files that want only a format
 * helper import it from here, so loading one of them never loads the whole lobby.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadTablesLibrary } from '../http/library.ts';
import { REPO_ROOT } from '../root.ts';
import { draftIdOfPool, draftPoolId, newestFormat, NO_FORMAT, randomFormat } from './format-id.js';

/** Every catalogued era, in catalog order: what a new room's format is drawn from. */
const CATALOG = loadTablesLibrary(REPO_ROOT, undefined, { pools: 'later' }).formats.map(({ id, family }) => ({ id, family }));
/** The real frozen Standard pools, oldest first (`http/library.ts`), derived and never restated. */
const POOLS = CATALOG.filter((f) => f.family === 'standard').map((f) => f.id);

describe('a room’s format', () => {
	it('newestFormat() is the newest Standard era of the real catalog, not the oldest', () => {
		// Both ends are read off the real pool directory, so a new frozen pool moves
		// this test instead of failing it.
		expect(POOLS.length).toBeGreaterThan(1);
		expect(newestFormat(CATALOG)).toBe(POOLS[POOLS.length - 1]);
		expect(newestFormat(CATALOG)).not.toBe(POOLS[0]);
		// Type 2's 1995 summer is the front of the catalog.
		expect(POOLS[0]).toBe('1995-07-01');
	});

	it('draws the family before the era, so the family with the most eras is no likelier', () => {
		const catalog = [
			{ id: '2012-07-13', family: 'standard' as const },
			{ id: '2013-07-19', family: 'standard' as const },
			{ id: '2014-07-18', family: 'standard' as const },
			{ id: 'modern-2012-07-13', family: 'modern' as const },
			{ id: 'legacy-2016-07-22', family: 'legacy' as const },
		];
		const at = (...draws: number[]) => randomFormat(() => draws.shift()!, catalog);
		// A family is a third of [0, 1) whatever its era count.
		expect(at(0, 0)).toBe('2012-07-13');
		expect(at(0.33, 0.99)).toBe('2014-07-18');
		expect(at(0.34, 0.99)).toBe('modern-2012-07-13');
		expect(at(0.67, 0)).toBe('legacy-2016-07-22');
		// Within a family, an era is a share of [0, 1) by its count.
		expect(at(0, 0.34)).toBe('2013-07-19');
		expect(randomFormat(() => 0, [])).toBe(NO_FORMAT);
	});

	/*
	 * Modern and Legacy eras sit in the same catalog as Standard's, so `newestFormat` must stay the
	 * newest STANDARD era even when the catalog's last entry, by insertion order, is a Legacy or
	 * Modern one. Built against a fixture list, never the real catalog, so this holds whatever order
	 * the library declares its eras in.
	 */
	it('picks the newest STANDARD era even when a Legacy era sorts after it (w48 §U)', () => {
		const mixed = [
			{ id: '2012-07-13', family: 'standard' as const },
			{ id: '2014-07-18', family: 'standard' as const }, // the newest Standard era here
			{ id: 'modern-2012-07-13', family: 'modern' as const },
			{ id: 'legacy-2016-07-22', family: 'legacy' as const }, // the catalog's LAST entry
		];
		expect(newestFormat(mixed)).toBe('2014-07-18');
		// Pinned directly against "last element": the fixture's last entry is a
		// Legacy era, so a reverted implementation (`formats.at(-1)?.id`) would
		// answer that instead of the newest Standard one.
		expect(newestFormat(mixed)).not.toBe(mixed.at(-1)!.id);
	});

	it('answers NO_FORMAT for a catalog with no Standard era at all', () => {
		expect(newestFormat([{ id: 'modern-2012-07-13', family: 'modern' as const }])).toBe(NO_FORMAT);
		expect(newestFormat([])).toBe(NO_FORMAT);
	});

	it('takes a drafted pool id apart only when what follows the prefix is a room id', () => {
		expect(draftIdOfPool(draftPoolId('amber-lantern-k7q4'))).toBe('amber-lantern-k7q4');
		expect(draftIdOfPool('draft:../../etc')).toBeNull();
	});
});

/** The files that want only a format helper. */
const FORMAT_ONLY_IMPORTERS = ['http/gate.ts', 'play/deck-colors.ts', 'play/names.ts', 'plugins/rooms.ts', 'pools/pool-label.ts', 'room/random-decks.ts'];
const SRC = resolve(import.meta.dirname, '..');
const LOBBY = join(SRC, 'room', 'lobby');

/** Every relative module a source file imports, resolved and without its extension. */
function relativeImports(file: string): string[] {
	const text = readFileSync(file, 'utf8');
	const specifiers = [...text.matchAll(/\bfrom\s+'([^']+)'|\bimport\(\s*'([^']+)'\s*\)/g)].map((m) => (m[1] ?? m[2])!);
	return specifiers.filter((s) => s.startsWith('.')).map((s) => resolve(dirname(file), s).replace(/\.(ts|js)$/, ''));
}

describe('who imports the format helpers', () => {
	it.each(FORMAT_ONLY_IMPORTERS)('%s reads them from format-id.ts, never from the lobby', (path) => {
		const imports = relativeImports(join(SRC, path));
		expect(imports).toContain(join(SRC, 'room', 'format-id'));
		expect(imports).not.toContain(LOBBY);
	});
});
