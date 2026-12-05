import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVER_RESTARTING_EVENT } from '@hadoku/platform-wire/restarting';

import { QUIET_RECONNECT_MS } from './restart-notice.ts';
import { trackConnection, type TrackedConnection } from './track-connection.ts';

function transport() {
	const handlers = new Map<string, (() => void)[]>();
	return {
		on(event: string, handler: () => void) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		fire(event: string) {
			for (const h of handlers.get(event) ?? []) h();
		},
	};
}

const facts = (c: TrackedConnection) => ({ connected: c.connected, everConnected: c.everConnected, serverUpdating: c.serverUpdating, joins: c.joins });

describe('trackConnection', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('counts the first join, rejoins on every connect after the first, and tells each change once it is settled', () => {
		const t = transport();
		const rejoins: number[] = [];
		const c = trackConnection(t, { onRejoin: () => rejoins.push(c.joins) });
		const told: ReturnType<typeof facts>[] = [];
		c.subscribe(() => told.push(facts(c)));
		expect(facts(c)).toEqual({ connected: false, everConnected: false, serverUpdating: false, joins: 1 });

		t.fire('connect');
		t.fire('disconnect');
		t.fire('connect');
		expect(rejoins).toEqual([2]);
		expect(told).toEqual([
			{ connected: true, everConnected: true, serverUpdating: false, joins: 1 },
			{ connected: false, everConnected: true, serverUpdating: false, joins: 1 },
			{ connected: true, everConnected: true, serverUpdating: false, joins: 2 },
		]);
	});

	it("a drop after the server's restart notice is updating until the quiet window runs out, and the reconnect clears it", () => {
		vi.useFakeTimers();
		const t = transport();
		const c = trackConnection(t);
		const told: ReturnType<typeof facts>[] = [];
		c.subscribe(() => told.push(facts(c)));
		t.fire('connect');
		t.fire(SERVER_RESTARTING_EVENT);
		t.fire('disconnect');
		expect(told.at(-1)).toMatchObject({ connected: false, serverUpdating: true });
		vi.advanceTimersByTime(QUIET_RECONNECT_MS);
		expect(told.at(-1)).toMatchObject({ connected: false, serverUpdating: false });

		t.fire(SERVER_RESTARTING_EVENT);
		t.fire('disconnect');
		const before = told.length;
		t.fire('connect');
		expect(told.slice(before)).toEqual([{ connected: true, everConnected: true, serverUpdating: false, joins: 2 }]);
	});

	it('an unsubscribed listener hears nothing more', () => {
		const t = transport();
		const c = trackConnection(t);
		const fn = vi.fn();
		const off = c.subscribe(fn);
		t.fire('connect');
		off();
		t.fire('disconnect');
		expect(fn).toHaveBeenCalledTimes(1);
	});
});
