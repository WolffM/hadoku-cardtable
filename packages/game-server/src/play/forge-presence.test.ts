import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { forgePresence } from './forge-presence.js';

describe('forgePresence', () => {
	const root = mkdtempSync(join(tmpdir(), 'forge-presence-'));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const jar = join(root, 'forge.jar');
	writeFileSync(jar, '');
	const res = join(root, 'res');
	mkdirSync(join(res, 'cardsfolder'), { recursive: true });

	it('is the jar and res when both are there', () => {
		expect(forgePresence({ CARDTABLE_FORGE_JAR: jar, CARDTABLE_FORGE_RES: res })).toEqual({ ok: true, jar, res });
	});

	it('says the jar is not set', () => {
		expect(forgePresence({ CARDTABLE_FORGE_RES: res })).toEqual({ ok: false, reason: 'CARDTABLE_FORGE_JAR is not set' });
	});

	it('says the jar does not exist', () => {
		expect(forgePresence({ CARDTABLE_FORGE_JAR: '/nope.jar', CARDTABLE_FORGE_RES: res })).toEqual({
			ok: false,
			reason: 'CARDTABLE_FORGE_JAR does not exist: /nope.jar',
		});
	});

	it('says the res is not set', () => {
		expect(forgePresence({ CARDTABLE_FORGE_JAR: jar })).toEqual({ ok: false, reason: 'CARDTABLE_FORGE_RES is not set' });
	});

	it('says a res without cardsfolder has none', () => {
		expect(forgePresence({ CARDTABLE_FORGE_JAR: jar, CARDTABLE_FORGE_RES: root })).toEqual({
			ok: false,
			reason: `CARDTABLE_FORGE_RES has no cardsfolder: ${root}`,
		});
	});

	it('takes the first of its names that is set, and names them all when none is', () => {
		const names = (env: NodeJS.ProcessEnv) => forgePresence(env, ['OWN_JAR', 'CARDTABLE_FORGE_JAR'], ['OWN_RES', 'CARDTABLE_FORGE_RES']);
		expect(names({ OWN_JAR: jar, CARDTABLE_FORGE_JAR: '/nope.jar', CARDTABLE_FORGE_RES: res })).toEqual({ ok: true, jar, res });
		expect(names({})).toEqual({ ok: false, reason: 'OWN_JAR/CARDTABLE_FORGE_JAR is not set' });
	});
});
