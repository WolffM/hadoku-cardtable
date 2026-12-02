/**
 * The match runtime contract (`match-host.ts`): what any host tells its match and what a match
 * sends back, apart from the Forge JVM pool (`host.ts`) that is one host among several.
 *
 * The import pin at the end is what keeps the contract its own: every runtime and the generic
 * match code read it from `match-host.ts`, so none of them names the JVM pool's file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { isLifecycle, PLAYED_OUT } from './match-host.js';

describe('the host lifecycle lines', () => {
	it.each(['ready', 'fatal', 'frame', 'snapshot'])('isLifecycle admits %s', (t) => {
		expect(isLifecycle({ t })).toBe(true);
	});

	it('isLifecycle refuses a line that is the game\'s own, a log line among them', () => {
		expect(isLifecycle({ t: 'log' })).toBe(false);
		expect(isLifecycle({ t: 'gameover' })).toBe(false);
	});

	it('a bot game that Forge ended on its own exits as played out', () => {
		expect(PLAYED_OUT).toBe('played out');
	});
});

const PLAY = import.meta.dirname;
const POOL = join(PLAY, 'host');

/** Every `.ts` file under `dir`, recursively. */
function sourcesUnder(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sourcesUnder(path);
		return entry.name.endsWith('.ts') ? [path] : [];
	});
}

/** Every module a source file imports by a relative path or by the package's `play/host` subpath, resolved and without its extension. */
function imports(file: string): string[] {
	const text = readFileSync(file, 'utf8');
	const specifiers = [...text.matchAll(/\bfrom\s+'([^']+)'|\bimport\(\s*'([^']+)'\s*\)/g)].map((m) => (m[1] ?? m[2])!);
	return specifiers.flatMap((s) => {
		if (s.startsWith('.')) return [resolve(dirname(file), s).replace(/\.(ts|js)$/, '')];
		return /^@hadoku\/game-server\/play\/host(\.(ts|js))?$/.test(s) ? [POOL] : [];
	});
}

const CONTRACT_READERS = [
	...sourcesUnder(join(PLAY, 'runtimes')),
	...sourcesUnder(join(PLAY, 'match')),
	...sourcesUnder(join(PLAY, 'fixtures', 'toy-game')),
	join(PLAY, 'start-queue.ts'),
	join(PLAY, 'deferred-host.ts'),
];

describe('who imports the match runtime contract', () => {
	it('reads at least one file from each place it checks', () => {
		expect(CONTRACT_READERS.length).toBeGreaterThan(5);
	});

	it.each(CONTRACT_READERS.map((path) => [path.slice(PLAY.length + 1), path]))('%s never names the JVM pool\'s host.ts', (_name, path) => {
		expect(imports(path)).not.toContain(POOL);
	});
});
