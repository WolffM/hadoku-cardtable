import { describe, expect, it } from 'vitest';
import { parseServerFrame, type ServerFrame } from '@hadoku/forge-wire';

import { createArtIds } from './art-ids.js';
import { withNameFaces } from './name-faces.js';

const art = createArtIds(null, [], []);

function nameAsk(names: string[], faces: boolean): ServerFrame {
	return parseServerFrame({ kind: 'ask', callId: 'c1', method: 'getChoices', message: 'Choose a card', min: 1, max: 1, choices: [], selected: [], names, ...(faces ? { faces: names.map((name) => ({ name })) } : {}) });
}

describe('withNameFaces', () => {
	it("stamps a pack's cards with the art the match's lookup decides, on the wire's own shape", () => {
		const frame = withNameFaces(nameAsk(['Lightning Bolt', 'Plains', 'No Such Card Anywhere'], true), art);
		if (frame.kind !== 'ask' || frame.method !== 'getChoices') throw new Error('not a getChoices');
		expect(frame.faces?.map((f) => f.name)).toEqual(['Lightning Bolt', 'Plains', 'No Such Card Anywhere']);
		expect(frame.faces?.[0]?.scryfallId).toBe(art.card('Lightning Bolt')?.scryfallId);
		expect(frame.faces?.[1]?.scryfallId, 'a basic is in the committed table').toMatch(/^[0-9a-f-]{36}$/);
		expect(frame.faces?.[2], 'a name with no art is still a card').toEqual({ name: 'No Such Card Anywhere' });
		expect(parseServerFrame(frame)).toEqual(frame);
	});

	it('leaves a name search, and every other ask, as sent', () => {
		const search = nameAsk(['Lightning Bolt', 'Plains'], false);
		expect(withNameFaces(search, art)).toBe(search);
		const plain = parseServerFrame({ kind: 'ask', callId: 'c2', method: 'getChoices', message: 'Pick', min: 1, max: 1, choices: [{ key: 'c0', label: 'one', ref: null }], selected: [] });
		expect(withNameFaces(plain, art)).toBe(plain);
	});
});
