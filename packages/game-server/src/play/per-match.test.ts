import { describe, expect, it } from 'vitest';

import { matchKeyedMaps } from './per-match.js';

const kept = () => matchKeyedMaps(() => ({ bySeat: new Map<number, string>(), byCard: new Map<number, string>() }));

describe('maps keyed by match', () => {
	it('a match’s entry is made once and is the same until it is reset or forgotten', () => {
		const perMatch = kept();
		perMatch.of('m-a').bySeat.set(0, 'a');
		expect(perMatch.of('m-a').bySeat.get(0)).toBe('a');
		expect(perMatch.of('m-b').bySeat.size).toBe(0);
	});

	it('letting go of a match clears every map of its entry, and no other match’s', () => {
		const perMatch = kept();
		for (const id of ['m-a', 'm-ab']) {
			perMatch.of(id).bySeat.set(0, id);
			perMatch.of(id).byCard.set(17, id);
		}
		perMatch.forget('m-a');
		expect(perMatch.of('m-a').bySeat.size + perMatch.of('m-a').byCard.size).toBe(0);
		expect([...perMatch.of('m-ab').bySeat.values(), ...perMatch.of('m-ab').byCard.values()]).toEqual(['m-ab', 'm-ab']);
	});

	it('a match’s reset empties its own entry and leaves every other match’s', () => {
		const perMatch = kept();
		for (const id of ['m-a', 'm-b', 'm-c']) perMatch.of(id).byCard.set(1, id);
		perMatch.reset('m-b');
		expect(perMatch.of('m-b').byCard.size).toBe(0);
		expect([perMatch.of('m-a').byCard.get(1), perMatch.of('m-c').byCard.get(1)]).toEqual(['m-a', 'm-c']);
	});
});
