import { describe, expect, it } from 'vitest';

import { DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';

import type { WireObj } from '../visibility.js';
import { stackTopHostCardId } from './forge-frames.js';

const list = (ids: number[]) => ({ t: 'list', v: ids.map((v) => ({ t: 'int', v })) });

describe('the card at the top of the stack', () => {
	// Forge numbers games per JVM, and a JVM plays many matches: prod recordings' games were 4, 7, 16, 17.
	it.each([1, 17])('is read off game %i', (gameId) => {
		const state = new Map<string, WireObj>([
			[deltaKey(DELTA_TYPE.game, gameId), { _type: DELTA_TYPE.game, _id: gameId, Stack: list([31, 30]) }],
			[deltaKey(DELTA_TYPE.stackItem, 31), { _type: DELTA_TYPE.stackItem, _id: 31, SourceCard: { t: 'int', v: 205 } }],
			[deltaKey(DELTA_TYPE.stackItem, 30), { _type: DELTA_TYPE.stackItem, _id: 30, SourceCard: { t: 'int', v: 204 } }],
		]);
		expect(stackTopHostCardId(state)).toBe(205);
		expect(stackTopHostCardId(new Map([[deltaKey(DELTA_TYPE.game, gameId), { _type: DELTA_TYPE.game, _id: gameId }]]))).toBeNull();
	});
});
