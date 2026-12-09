/**
 * A match test pushes a bridge frame one way: through `match.testing.ts`'s `push`, or `pushFrames` for
 * a batch, which write the frame line the way `PlayBridge.java` tags it (`input` only when Forge named
 * one). A suite that writes the line by hand is a copy that drifts from the others the first time the
 * line changes, so no host push under the server's source carries a frame line but the exceptions
 * named here, whether the call is on one line or spread over many. A line of another kind (an `input`
 * line, an `exit`) is not a frame line, and is pushed as written.
 */
// @reads games/magic/server/src/
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { REPO_ROOT } from '../root.js';

const SERVER = 'games/magic/server/src';

/** A push onto a host, and what a frame line written by hand says; joined here, so this file does not match itself. */
const PUSH = ['host', 'push('].join('.');
const FRAME = ['t:', "'frame'"].join(' ');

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

/** Where the call opened at `open` closes: its arguments, read past strings and comments. */
function argsOf(source: string, open: number): string {
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		const c = source[i]!;
		if (source.startsWith('//', i)) i = source.indexOf('\n', i);
		else if (c === "'" || c === '"' || c === '`') {
			for (i++; i < source.length && source[i] !== c; i++) if (source[i] === '\\') i++;
		} else if (c === '(') depth++;
		else if (c === ')' && --depth === 0) return source.slice(open, i + 1);
		if (i < 0) break;
	}
	return source.slice(open);
}

/** Each host push in `source` that carries a frame line, as `path:line`. */
const copiesIn = (path: string, source: string): string[] =>
	[...source.matchAll(new RegExp(PUSH.replace(/[.(]/g, '\\$&'), 'g'))]
		.filter((m) => argsOf(source, m.index + PUSH.length - 1).includes(FRAME))
		.map((m) => `${path}:${source.slice(0, m.index).split('\n').length}`);

describe("the server's tests push a bridge frame through match.testing's push", () => {
	it('no suite writes a frame line by hand', () => {
		const copies = [...suites()].filter(([path]) => !(path in EXCEPTIONS)).flatMap(([path, source]) => copiesIn(path, source));
		expect(copies).toEqual([]);
	});

	it('every named exception still holds a copy, so an adopter takes its name off this list', () => {
		const files = suites();
		expect(Object.keys(EXCEPTIONS).filter((path) => copiesIn(path, files.get(path) ?? '').length === 0)).toEqual([]);
	});
});
