import { describe, expect, it } from 'vitest';

import { DeferredHost } from './deferred-host.js';
import type { MatchHost } from './match-host.js';

type Cmd = { t: string };

/** A host that records everything asked of it, in one ordered list. */
function target(handOver = true): { host: MatchHost<Cmd>; calls: unknown[] } {
	const calls: unknown[] = [];
	return {
		calls,
		host: {
			send: (c) => calls.push(['send', c.t]),
			stop: () => calls.push(['stop']),
			remember: (s) => calls.push(['remember', s.epoch]),
			handOver: () => (calls.push(['handOver']), handOver),
		},
	};
}

describe('DeferredHost', () => {
	it('with no target, holds commands and keeps the latest state; become hands the state on first, then the commands in order', () => {
		const d = new DeferredHost<Cmd>();
		d.send({ t: 'a' });
		d.remember({ epoch: 'e1', owners: [] });
		d.send({ t: 'b' });
		d.remember({ epoch: 'e2', owners: [] });
		expect(d.handOver()).toBe(false);
		const t = target();
		d.become(t.host);
		expect(t.calls).toEqual([['remember', 'e2'], ['send', 'a'], ['send', 'b']]);
		d.send({ t: 'c' });
		expect(t.calls.at(-1)).toEqual(['send', 'c']);
	});

	it('forwards to its target at once, and hands the kept state to the target it becomes next', () => {
		const first = target();
		const d = new DeferredHost<Cmd>(first.host);
		d.remember({ epoch: 'e1', owners: ['p'] });
		d.send({ t: 'a' });
		expect(d.handOver()).toBe(true);
		expect(first.calls).toEqual([['remember', 'e1'], ['send', 'a'], ['handOver']]);
		const second = target(false);
		d.become(second.host);
		d.stop();
		expect(second.calls).toEqual([['remember', 'e1'], ['stop']]);
		expect(first.calls).toHaveLength(3);
	});

	it('a stop with no target is its owner\'s to handle; with one, the target stops', () => {
		let unplaced = 0;
		const d = new DeferredHost<Cmd>(null, () => (unplaced += 1));
		d.stop();
		expect(unplaced).toBe(1);
		const t = target();
		d.become(t.host);
		d.stop();
		expect(unplaced).toBe(1);
		expect(t.calls).toEqual([['stop']]);
	});
});
