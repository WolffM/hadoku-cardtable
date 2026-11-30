/**
 * A modal spell's modes as one question (`./modes.ts`), from mode questions shaped as the bridge
 * sends them, each parsed through the wire schema. A Season (pawprints, repeats) is one question too.
 */

import { parseServerFrame, type ServerFrame } from '@hadoku/forge-wire';
import { describe, expect, it } from 'vitest';

import { firstMode, modesAsk, nextMode } from './modes.js';

type Ask = Extract<ServerFrame, { kind: 'ask' }>;

const SEASON = ['Each player sacrifices a creature.', 'Draw a card for each creature you controlled that died this turn.', 'Each opponent loses X life.'];

function question(callId: string, labels: string[], o: { min?: number; modes?: Record<string, unknown> } = {}): Ask {
	return parseServerFrame({
		kind: 'ask',
		callId,
		method: 'getChoices',
		message: 'A activated Season of Loss - Choose a mode',
		min: o.min ?? 0,
		max: 1,
		choices: labels.map((label, i) => ({ key: `c${i}`, label, ref: { kind: 'spellAbility', id: 100 + i } })),
		selected: [],
		...(o.modes === undefined ? {} : { modes: { card: { kind: 'card', id: 17 }, ...o.modes } }),
	}) as Ask;
}

describe('a Season: pawprints and repeats are one question', () => {
	const first = question('s-1', SEASON, { modes: { min: 0, max: 5, repeat: true, costs: [1, 2, 3] } });

	it('asks every mode at once, up to five pawprints, even though five is more than its three modes', () => {
		expect(modesAsk(first)).toMatchObject({ min: 0, max: 5, modes: { repeat: true, costs: [1, 2, 3] } });
	});

	it('a mode picked twice is answered twice, then the rest, then nothing once the reply is spent', () => {
		const one = firstMode(modesAsk(first)!, ['c0', 'c0', 'c2']);
		expect(one.result).toEqual(['c0']);
		// Forge offers each later question only the modes the pawprints left pay for.
		const two = nextMode(question('s-2', SEASON), one.left)!;
		expect(two.result).toEqual(['c0']);
		const three = nextMode(question('s-3', SEASON), two.left)!;
		expect(three.result).toEqual(['c2']);
		expect(nextMode(question('s-4', []), three.left)?.result, 'no pawprints left: no mode').toEqual([]);
	});

	it('one sacrifice alone stops after it: Forge is told no more modes', () => {
		const one = firstMode(modesAsk(first)!, ['c0']);
		expect(nextMode(question('s-2', SEASON), one.left)?.result).toEqual([]);
	});

	it('costs that do not match the modes are no one question: Forge asks them one at a time', () => {
		expect(modesAsk(question('s-1', SEASON, { modes: { min: 0, max: 5, repeat: true, costs: [1, 2] } }))).toBeNull();
	});

	it('without repeats, more picks than modes is still no one question', () => {
		expect(modesAsk(question('s-1', SEASON, { modes: { min: 0, max: 5 } }))).toBeNull();
		expect(modesAsk(question('s-1', SEASON, { modes: { min: 2, max: 2 } }))).toMatchObject({ min: 2, max: 2 });
	});
});
