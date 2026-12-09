/**
 * A match test pushes a bridge frame one way: through `match.testing.ts`'s `push`, which writes the
 * frame line the way `PlayBridge.java` tags it (`input` only when Forge named one). A suite that
 * writes the line by hand is a copy that drifts from the others the first time the line changes, so
 * none is written under the server's source but the exceptions named here.
 */
// @reads games/magic/server/src/
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { REPO_ROOT } from '../root.js';

const SERVER = 'games/magic/server/src';

/** What a suite writes when it pushes a frame line by hand; joined here, so this file does not match itself. */
const COPY = ['host.push({', "t: 'frame'"].join(' ');

/** Files that may keep a copy, each with why. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
	'games/magic/server/src/stats/stats.test.ts': "its harness is its own (a match, its host and the matches it saw end), not the `Harness` that `push` takes",
};

/** Every suite under the server's source, by its path from the repo root. */
const suites = (): Map<string, string> =>
	new Map(
		readdirSync(join(REPO_ROOT, SERVER), { recursive: true, encoding: 'utf8' })
			.filter((file) => file.endsWith('.test.ts'))
			.map((file) => [`${SERVER}/${file}`, readFileSync(join(REPO_ROOT, SERVER, file), 'utf8')]),
	);

describe("the server's tests push a bridge frame through match.testing's push", () => {
	it('no suite writes a frame line by hand', () => {
		const copies = [...suites()]
			.filter(([path]) => !(path in EXCEPTIONS))
			.flatMap(([path, source]) => source.split('\n').flatMap((line, i) => (line.includes(COPY) ? [`${path}:${i + 1}`] : [])));
		expect(copies).toEqual([]);
	});

	it('every named exception still holds a copy, so an adopter takes its name off this list', () => {
		const files = suites();
		expect(Object.keys(EXCEPTIONS).filter((path) => !(files.get(path)?.includes(COPY) ?? false))).toEqual([]);
	});
});
