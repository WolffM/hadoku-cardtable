/**
 * The host drops every line whose `t` is not in its own list (`host.ts`'s `LINE_TYPES`), so a line
 * the bridge writes and Magic's `BridgeLine` names, but the host's list lacks, would never reach a
 * match. `EVERY` is typed on the union: a member missing from it fails typecheck, and the set
 * equality fails when the host's list and the union drift apart.
 */
import { describe, expect, it } from 'vitest';

import { LINE_TYPES } from '@hadoku/game-server/play/host';
import type { BridgeLine } from './bridge-protocol.js';

const EVERY: Record<BridgeLine['t'], true> = {
	ready: true,
	frame: true,
	probe: true,
	gameover: true,
	log: true,
	fatal: true,
	rejected: true,
	stale: true,
	unsupported: true,
	pace: true,
	'pace-read': true,
	resent: true,
	applied: true,
	input: true,
	dropped: true,
	snapshot: true,
	impersonated: true,
	'scan-overtaken': true,
	undo: true,
	rewind: true,
	rewound: true,
	'log-truncated': true,
};

describe('the host’s line list', () => {
	it('is every line type the bridge protocol names, and nothing else', () => {
		expect(new Set(LINE_TYPES)).toEqual(new Set(Object.keys(EVERY)));
	});
});
