import { describe, expect, it } from 'vitest';

import { createArtIds } from './art-ids.js';
import { tokenKeysMadeBy } from './token-makers.js';

describe('the tokens a card makes', () => {
	it('finds a token by the art id of its own script, not by its name', () => {
		expect(tokenKeysMadeBy('Grave Titan')).toEqual(['t:b_2_2_zombie']);
		expect(tokenKeysMadeBy('Wurmcoil Engine')).toContain('t:c_3_3_a_phyrexian_wurm_deathtouch');
	});

	it("finds a token Scryfall's all_parts added by its name, and none for a name too many scripts share", () => {
		expect(tokenKeysMadeBy('Tireless Tracker')).toEqual(['t:c_a_clue_draw']);
		// Young Pyromancer's Elemental: the related row names it, and Forge has 35 scripts of that name.
		expect(tokenKeysMadeBy('Young Pyromancer').length).toBeLessThanOrEqual(5);
	});

	it('is empty for a card that makes nothing', () => {
		expect(tokenKeysMadeBy('Lightning Bolt')).toEqual([]);
	});
});

describe("a match's token art", () => {
	/** What the board draws for a token its maker made in `set` — Forge's image key is `t:<script>|<SET>|…`. */
	const drawn = (ids: ReturnType<typeof createArtIds>, script: string, set: string, seat: number | null = 0): string | undefined =>
		ids.face({ name: 'Zombie Token', set, imageKey: `${script}|${set}|1`, seat })?.scryfallId;

	it("warms the very id the board draws: the maker's set's row, with the bare row beside it", () => {
		const ids = createArtIds(null, ['[main]\n1 Grave Titan|M11\n']);
		const warmed = ids.tokens('Grave Titan', 'M11');
		expect(warmed).toContain(drawn(ids, 't:b_2_2_zombie', 'M11'));
		expect(warmed).toEqual(['6b365694-e056-48b9-aae3-599180c0c29c', '8a73e348-5bf1-4465-978b-3f31408bade9']);
	});

	it("reads a drafted line's Scryfall set code, and a line with no set warms the bare row", () => {
		const drafted = createArtIds(null, ['[main]\n1 Grave Titan|m11|1|[105]\n']);
		expect(drafted.tokens('Grave Titan', 'm11')[0]).toBe('6b365694-e056-48b9-aae3-599180c0c29c');
		expect(createArtIds(null).tokens('Grave Titan')).toEqual(['8a73e348-5bf1-4465-978b-3f31408bade9']);
	});

	it("warms each seat's pin for the token, which the board draws before any row", () => {
		const pin = '11111111-2222-3333-4444-555555555555';
		const ids = createArtIds(null, [], [{ artPins: {} }, { artPins: { 't:b_2_2_zombie': pin } }]);
		expect(ids.tokens('Grave Titan')).toContain(pin);
		expect(drawn(ids, 't:b_2_2_zombie', 'M11', 1)).toBe(pin);
	});
});
