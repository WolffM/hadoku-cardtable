import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { AI_FLAT_MC, aiFlatMcFrom, playWorkDir } from './local-jvm.ts';

describe('aiFlatMcFrom (CARDTABLE_AI_FLAT_MC)', () => {
	it('is the default when unset or blank', () => {
		expect(aiFlatMcFrom(undefined)).toBe(AI_FLAT_MC);
		expect(aiFlatMcFrom('  ')).toBe(AI_FLAT_MC);
	});

	it('takes each level, whatever its case', () => {
		expect(['off', 'base', 'lite', 'max', ' MAX ', 'Lite'].map(aiFlatMcFrom)).toEqual(['off', 'base', 'lite', 'max', 'max', 'lite']);
	});

	it('is off for anything that is not a level, so a typo never leaves it on', () => {
		expect(['of', '0', 'false', 'maximum', 'on'].map(aiFlatMcFrom)).toEqual(['off', 'off', 'off', 'off', 'off']);
	});
});

describe('playWorkDir (CARDTABLE_PLAY_WORK_DIR)', () => {
	it('resolves the variable when it is set', () => {
		expect(playWorkDir({ CARDTABLE_PLAY_WORK_DIR: 'x' })).toBe(resolve('x'));
	});

	it('is cardtable-play under the temp dir when it is not', () => {
		expect(playWorkDir({})).toBe(join(tmpdir(), 'cardtable-play'));
	});
});
