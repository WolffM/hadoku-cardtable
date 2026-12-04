/**
 * The jar suites' one plain answer to a Forge ask: every method it answers, and `order` answered
 * from the list Forge asks to have ordered.
 */
import { describe, expect, it } from 'vitest';

import { plainAnswer } from './scenario.js';

const ask = (method: string, fields: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: 'ask', callId: '1', method, ...fields });
const choice = (key: string) => ({ key, label: key });

describe('plainAnswer', () => {
	it.each(['confirm', 'showConfirmDialog'])('%s: yes', (method) => {
		expect(plainAnswer(ask(method))).toBe(true);
	});

	it('showOptionDialog: the first option', () => {
		expect(plainAnswer(ask('showOptionDialog', { options: ['a', 'b'] }))).toBe(0);
	});

	it('showInputDialog: "0"', () => {
		expect(plainAnswer(ask('showInputDialog'))).toBe('0');
	});

	it('getChoices: the first key when one is required, none when none is', () => {
		const choices = [choice('k1'), choice('k2')];
		expect(plainAnswer(ask('getChoices', { choices, min: 1 }))).toEqual(['k1']);
		expect(plainAnswer(ask('getChoices', { choices, min: 0 }))).toEqual([]);
		expect(plainAnswer(ask('getChoices', { choices: [], min: 1 }))).toEqual([]);
	});

	it('getAbilityToPlay: the first ability, null with none', () => {
		expect(plainAnswer(ask('getAbilityToPlay', { abilities: [{ id: 3 }, { id: 4 }] }))).toEqual({ id: 3 });
		expect(plainAnswer(ask('getAbilityToPlay', { abilities: [] }))).toBeNull();
	});

	it('chooseSingleEntityForEffect: the first option, null with none', () => {
		expect(plainAnswer(ask('chooseSingleEntityForEffect', { optionList: ['x', 'y'] }))).toBe('x');
		expect(plainAnswer(ask('chooseSingleEntityForEffect', { optionList: [] }))).toBeNull();
	});

	it('chooseEntitiesForEffect: the first option when one is required, none when none is', () => {
		expect(plainAnswer(ask('chooseEntitiesForEffect', { optionList: ['x', 'y'], min: 1 }))).toEqual(['x']);
		expect(plainAnswer(ask('chooseEntitiesForEffect', { optionList: ['x', 'y'], min: 0 }))).toEqual([]);
	});

	it('manipulateCardList: the cards as dealt', () => {
		const cards = [{ id: 7 }, { id: 8 }];
		expect(plainAnswer(ask('manipulateCardList', { cards }))).toBe(cards);
	});

	it('order: every source choice, in the order Forge listed them', () => {
		const frame = ask('order', { sourceChoices: [choice('b'), choice('a')], destChoices: [] });
		expect(plainAnswer(frame)).toEqual({ ordered: ['b', 'a'], rememberDecision: false });
	});

	it.each(['assignCombatDamage', 'assignGenericAmount'])('%s: no assignment of its own', (method) => {
		expect(plainAnswer(ask(method))).toEqual([]);
	});

	it('null to an ask with no plain answer', () => {
		expect(plainAnswer(ask('chooseCardsForEffect'))).toBeNull();
	});
});
