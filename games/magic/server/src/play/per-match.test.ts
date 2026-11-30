import { describe, expect, it } from 'vitest';

import { matchKeyedMaps } from './per-match.js';

describe('maps keyed by match', () => {
	it('letting go of a match clears its entries from every map made, and no other match’s', () => {
		const kept = matchKeyedMaps();
		const maps = [kept.map<string>(), kept.map<number[]>(), kept.map<{ seat: number }>()];
		for (const m of maps as Map<string, unknown>[]) {
			m.set('m-a#0', 'a');
			m.set('m-a#17', 'a');
			m.set('m-ab#0', 'ab');
		}
		kept.forget('m-a');
		for (const m of maps) expect([...m.keys()]).toEqual(['m-ab#0']);
	});
});
