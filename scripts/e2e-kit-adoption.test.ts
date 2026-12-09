/**
 * A spec gated on a Forge build titles its test one way: through `makeTitled` (`e2e/play/board.ts`),
 * which keeps the title when a jar is set and says the case and why it skipped when none is. A spec
 * that writes its own `forge.ok ? … : …` title is a copy, and a copy whose skip title drops the case
 * gives a jar-less run two tests of one title, a file Playwright refuses. None is written but the
 * exceptions named here; a `test.skip(!forge.ok, forge.ok ? '' : forge.reason)` reason is not a title.
 */
// @reads e2e/*.spec.ts
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A title chosen on `forge.ok`, on one line or across two; a skip's reason (`forge.ok ? '' : forge.reason`) is not one. */
const COPY = /forge\.ok\s*\?\s*(?!'' : forge\.reason)['"`]/g;

/** Files that may keep a copy, each with why. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
	'e2e/play.spec.ts': 'its title is a constant built before its test, not adopted yet',
	'e2e/table-fit.spec.ts': 'its titles are constants built before their tests, not adopted yet',
};

/** Every spec under `e2e/`, by its path from the repo root. */
function specs(): Map<string, string> {
	const walk = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
			const path = join(dir, e.name);
			if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(path);
			return e.name.endsWith('.spec.ts') ? [path] : [];
		});
	return new Map(walk(join(ROOT, 'e2e')).map((file) => [relative(ROOT, file), readFileSync(file, 'utf8')]));
}

/** Each hand title in a spec, as `path:line`. */
const copiesIn = (path: string, source: string): string[] => [...source.matchAll(COPY)].map((m) => `${path}:${source.slice(0, m.index).split('\n').length}`);

describe("the Forge-gated specs title their tests through makeTitled", () => {
	it('no spec writes its own forge.ok title', () => {
		const copies = [...specs()].filter(([path]) => !(path in EXCEPTIONS)).flatMap(([path, source]) => copiesIn(path, source));
		expect(copies).toEqual([]);
	});

	it('every named exception still holds a copy, so an adopter takes its name off this list', () => {
		const files = specs();
		expect(Object.keys(EXCEPTIONS).filter((path) => copiesIn(path, files.get(path) ?? '').length === 0)).toEqual([]);
	});
});
