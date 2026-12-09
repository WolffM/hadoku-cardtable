import { describe, expect, it } from 'vitest';

import { DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';

import { priorityStatus } from '../prompt-facts.js';
import type { WireObj } from '../visibility.js';
import { stackTopHostCardId, windowMark } from './forge-frames.js';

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

/** A priority prompt as Forge writes it (`InputBase.getTurnPhasePriorityMessage`). */
const block = (turn: string, stack: string) => `Priority: Al (B)\n${turn}\nPhase: Main phase, precombat\n${stack}`;

describe("Forge's priority block", () => {
	it('reads the turn, its owner, the phase and an empty stack, past a day marker and a name with parentheses', () => {
		expect(priorityStatus(block('Turn: 3 (Al (B))  [Day]', 'Stack: Empty'))).toEqual({ turn: 3, owner: 'Al (B)', phase: 'Main phase, precombat', stack: 0 });
	});

	it('counts the items waiting on the stack', () => {
		expect(priorityStatus(block('Turn: 12 (C)', 'Stack: 2 to Resolve.'))).toEqual({ turn: 12, owner: 'C', phase: 'Main phase, precombat', stack: 2 });
	});

	it('says nothing of a prompt with no block', () => {
		expect(priorityStatus('Pay Mana Cost: {U}')).toEqual({ turn: null, owner: null, phase: null, stack: null });
	});
});

describe('the mark of a window', () => {
	it('is the turn, phase and stack of the prompt the seat was shown', () => {
		expect(windowMark({ message: block('Turn: 3 (Al (B))  [Day]', 'Stack: Empty') })).toEqual({ turn: 3, phase: 'Main phase, precombat', stack: 0 });
		expect(windowMark({ message: block('Turn: 12 (C)', 'Stack: 2 to Resolve.') })).toEqual({ turn: 12, phase: 'Main phase, precombat', stack: 2 });
	});

	it('is all unknown for a prompt with no block, a message that is not text, or no prompt', () => {
		const unknown = { turn: null, phase: null, stack: null };
		expect(windowMark({ message: 'Pay Mana Cost: {U}' })).toEqual(unknown);
		expect(windowMark({ message: 7 })).toEqual(unknown);
		expect(windowMark(null)).toEqual(unknown);
	});
});
