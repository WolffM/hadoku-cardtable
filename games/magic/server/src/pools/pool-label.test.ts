/*
 * The server's one pool namer: a pod's pool in each of the three ways a sentence addresses it,
 * Free pick by its shared label, an era by its library name, and anything else as itself.
 */

import { describe, expect, it } from 'vitest';
import { FREE_PICK, MATCH_FORMAT, ROOM_KIND_LABELS } from '@hadoku/shared';

import { draftPoolId } from '../room/format-id.js';
import { poolLabel, type NamedFormats } from './pool-label.js';

const POD = 'r-0123456789ab';
const ERA = '2016-07-22';
const LIBRARY: NamedFormats = { format: (id) => (id === ERA ? { pool: { name: 'Standard (EMN)' } } : undefined) };

describe('poolLabel', () => {
	it("names a pod's pool as the sentence addresses its drafter", () => {
		expect(poolLabel(draftPoolId(POD), LIBRARY, 'their')).toBe(`their own pool from ${POD}`);
		expect(poolLabel(draftPoolId(POD), LIBRARY, 'your')).toBe(`your pool from ${POD}`);
		expect(poolLabel(draftPoolId(POD), LIBRARY, 'short')).toBe('Draft');
	});

	it('names Free pick by the label the stats and the room pages read, in every style', () => {
		for (const style of ['their', 'your', 'short'] as const) expect(poolLabel(FREE_PICK, LIBRARY, style)).toBe(ROOM_KIND_LABELS.free);
		expect(MATCH_FORMAT.free).toBe(FREE_PICK);
	});

	it("names an era by its library pool's name, and a pool the library lacks as itself", () => {
		expect(poolLabel(ERA, LIBRARY, 'their')).toBe('Standard (EMN)');
		expect(poolLabel('1999-01-01', LIBRARY, 'short')).toBe('1999-01-01');
	});

	it('never reads a malformed drafted pool as a pod', () => {
		expect(poolLabel('draft:../../etc', LIBRARY, 'their')).toBe('draft:../../etc');
	});
});
