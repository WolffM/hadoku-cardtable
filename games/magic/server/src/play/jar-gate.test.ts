/**
 * A jar suite says it needs Forge once. Every `*.jvm.test.ts` opens its suites with
 * `forgeDescribe`, which writes the title, the skip and the config the body runs with, so no suite
 * keeps a gate in a test body, a title ternary or its own Magic-typed `jvmHostFactory`.
 *
 * A top-level describe is one written at the start of a line: the jar suites are formatted, so a
 * nested describe is indented and a top-level one is not.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { JvmHostConfig } from '@hadoku/game-server/play/local-jvm';
import { REPO_ROOT } from '../root.js';
import { forgeDescribe } from './scenario.js';

vi.hoisted(() => {
	delete process.env.CARDTABLE_JVM_NIGHTLY;
});

const suites = execFileSync('git', ['ls-files', '*.jvm.test.ts'], { cwd: REPO_ROOT, encoding: 'utf8' })
	.split('\n')
	.filter((f) => f !== '');
const source = (file: string): string => readFileSync(join(REPO_ROOT, file), 'utf8');

const FAKE = { jar: '/nowhere/forge.jar', res: '/nowhere/res' } as JvmHostConfig;
let unavailableConfig: JvmHostConfig | null = null;
let ranWith: JvmHostConfig | null = null;

forgeDescribe(
	'a suite without Forge',
	(config) => {
		unavailableConfig = config;
		it('is collected and skipped', () => {});
	},
	{ jvm: { ok: false, reason: 'CARDTABLE_FORGE_JAR is not set' } },
);

forgeDescribe(
	'a suite too slow for a push [nightly]',
	() => {
		it('is collected and skipped', () => {});
	},
	{ jvm: { ok: true, config: FAKE }, nightly: true },
);

forgeDescribe(
	'a suite with Forge',
	(config) => {
		it('runs with the config it was given', () => {
			ranWith = config;
			expect(config).toBe(FAKE);
		});
	},
	{ jvm: { ok: true, config: FAKE } },
);

describe('forgeDescribe', () => {
	it('titles a suite without Forge with its reason, and skips it', ({ task }) => {
		expect(task.file.tasks.map((t) => ({ name: t.name, mode: t.mode }))).toContainEqual({
			name: 'a suite without Forge — SKIPPED: CARDTABLE_FORGE_JAR is not set',
			mode: 'skip',
		});
	});

	it('titles a nightly suite on a run without the nightly gate, and skips it', ({ task }) => {
		expect(task.file.tasks.map((t) => ({ name: t.name, mode: t.mode }))).toContainEqual({
			name: 'a suite too slow for a push [nightly] — SKIPPED: CARDTABLE_JVM_NIGHTLY is not 1',
			mode: 'skip',
		});
	});

	it('keeps the name of a suite that runs, and hands its body the config', ({ task }) => {
		expect(task.file.tasks.map((t) => ({ name: t.name, mode: t.mode }))).toContainEqual({ name: 'a suite with Forge', mode: 'run' });
		expect(ranWith).toBe(FAKE);
	});

	it('gives a skipped body a config that refuses to be read, naming why', () => {
		expect(unavailableConfig === null).toBe(false);
		expect(() => unavailableConfig!.jar).toThrow('CARDTABLE_FORGE_JAR is not set');
	});
});

describe('the jar suites', () => {
	it('are read from the tree', () => {
		expect(suites.length).toBeGreaterThan(100);
	});

	it.each(['if (!available.ok) return;', 'describe.skipIf(!available.ok', 'const jvmHostFactory = '])('none writes its own gate or factory: %s', (text) => {
		expect(suites.filter((file) => source(file).includes(text))).toEqual([]);
	});

	it('open every top-level describe with forgeDescribe', () => {
		const hand = suites.flatMap((file) =>
			source(file)
				.split('\n')
				.flatMap((line, i) => (/^describe\b/.test(line) ? [`${file}:${i + 1}`] : [])),
		);
		expect(hand).toEqual([]);
		expect(suites.filter((file) => !/^\s*forgeDescribe\(/m.test(source(file)))).toEqual([]);
	});
});
