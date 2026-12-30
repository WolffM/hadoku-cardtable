import { describe, expect, it } from 'vitest';
import { ArtPreloadSchema } from '@hadoku/shared';

import { artOf, matchCards, scenarioCardNames } from './art.js';
import type { ArtIds } from './art-ids.js';

const alice = '[metadata]\nName=Alice\n[main]\n4 Lightning Bolt|M10\n20 Mountain\n2 Volcanic Hammer\n';
const bob = `[metadata]\nName=Bob\n[Main]\n4 Grizzly Bears\n18 Forest|M10\n[Sideboard]\n2 Naturalize|ONS\n`;

describe('the cards a match can show', () => {
	it('every card of BOTH decks, main and sideboard, once each, by name and set', () => {
		const cards = matchCards({ seats: [{ name: 'a', ai: false, deck: alice }, { name: 'b', ai: false, deck: bob }] });
		expect(cards).toEqual(
			expect.arrayContaining([
				{ name: 'Lightning Bolt', set: 'M10' },
				{ name: 'Mountain', set: null },
				{ name: 'Volcanic Hammer', set: null },
				{ name: 'Grizzly Bears', set: null },
				{ name: 'Forest', set: 'M10' },
				{ name: 'Naturalize', set: 'ONS' },
			]),
		);
		expect(cards).toHaveLength(6);
	});

	it('dedupes a card both decks hold', () => {
		const cards = matchCards({ seats: [{ name: 'a', ai: false, deck: alice }, { name: 'b', ai: false, deck: alice }] });
		expect(cards.filter((c) => c.name === 'Lightning Bolt')).toHaveLength(1);
	});

	it("names the table's commander, which no deck holds", () => {
		const cards = matchCards({ seats: [{ name: 'a', ai: false, deck: alice }, { name: 'b', ai: false, deck: bob }], sharedCommander: 'Smokestack' });
		expect(cards).toContainEqual({ name: 'Smokestack', set: null });
		expect(cards).toHaveLength(7);
	});

	it('names nothing for a random precon, and every card a scenario places', () => {
		const scenario = 'turn=1\nhumanhand=Volcanic Hammer;Mountain\nhumanbattlefield=Mountain|Tapped:True\naibattlefield=Grizzly Bears\nailibrary=\n';
		const cards = matchCards({ seats: [{ name: 'a', ai: false, deck: null }, { name: 'b', ai: false, deck: null }], scenario });
		expect(cards.map((c) => c.name).sort()).toEqual(['Grizzly Bears', 'Mountain', 'Volcanic Hammer']);
	});
});

describe('the art a match tells each client to preload', () => {
	it("is every card's images as the match's resolver has them, each once", () => {
		const id = (n: number): string => `00000000-0000-0000-0000-00000000000${n}`;
		const images: Record<string, string[]> = { 'Lightning Bolt': [id(1)], Mountain: [id(2)], 'Volcanic Hammer': [id(1)], 'Grizzly Bears': [id(3), `${id(3)}#back`] };
		const ids: ArtIds = { face: () => undefined, card: () => undefined, images: (name) => images[name] ?? [], backs: () => [], tokens: () => [] };
		const art = artOf({ seats: [{ name: 'a', ai: false, deck: alice }, { name: 'b', ai: false, deck: bob }] }, ids);
		expect(art).toEqual([id(1), id(2), id(3), `${id(3)}#back`]);
		expect(ArtPreloadSchema.parse({ matchId: 'm1', ids: art }).ids).toEqual(art);
	});

	it('warms the tokens the cards make after every card, each once', () => {
		const id = (n: number): string => `00000000-0000-0000-0000-00000000000${n}`;
		const tokens: Record<string, string[]> = { 'Lightning Bolt': [id(9)], 'Grizzly Bears': [id(9), id(1)] };
		const ids: ArtIds = { face: () => undefined, card: () => undefined, images: (name) => (name === 'Mountain' ? [id(1)] : []), backs: () => [], tokens: (name) => tokens[name] ?? [] };
		expect(artOf({ seats: [{ name: 'a', ai: false, deck: alice }, { name: 'b', ai: false, deck: bob }] }, ids)).toEqual([id(1), id(9)]);
	});
});

describe('the cards a scenario places', () => {
	it("skips Forge's token scripts: a `T:` entry is no card name and has no art row", () => {
		expect(scenarioCardNames('humanbattlefield=T:c_a_clue_draw;Shivan Reef|ORI\nhumanhand=Opt\n')).toEqual(['Shivan Reef', 'Opt']);
	});

	it("reads a turn-start snapshot's own keys: `p0…`/`p1…` zones, `t:` tokens skipped, a foil's `+` dropped", () => {
		const snapshot = 'turn=3\nactiveplayer=p1\np0hand=Opt+|Set:XLN|Art:1\np0library=Island|Set:M10|Art:2\np1battlefield=t:c_1_1_w_soldier;Grizzly Bears|Set:M10|Art:1\np1exile=\n';
		expect(scenarioCardNames(snapshot)).toEqual(['Opt', 'Island', 'Grizzly Bears']);
	});
});
