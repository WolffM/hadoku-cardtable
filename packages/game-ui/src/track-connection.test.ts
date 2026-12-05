import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVER_RESTARTING_EVENT } from '@hadoku/platform-wire/restarting';

import { QUIET_RECONNECT_MS } from './restart-notice.ts';
import { trackConnection, type TrackedConnection } from './track-connection.ts';

function transport() {
	const handlers = new Map<string, ((payload?: unknown) => void)[]>();
	return {
		on(event: string, handler: (payload?: unknown) => void) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		fire(event: string, payload?: unknown) {
			for (const h of handlers.get(event) ?? []) h(payload);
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

	it("says a connect came back from a planned restart's drop until the next drop, and why the socket last dropped", () => {
		vi.useFakeTimers();
		const t = transport();
		const seen: { back: boolean; reason: string | null }[] = [];
		const c = trackConnection(t, { onRejoin: () => seen.push({ back: c.backFromRestart, reason: c.dropReason }) });
		expect(c.dropReason).toBeNull();
		t.fire('connect');
		t.fire(SERVER_RESTARTING_EVENT);
		t.fire('disconnect', 'transport close');
		t.fire('connect');
		expect(c.backFromRestart).toBe(true);
		t.fire('disconnect', 'ping timeout');
		expect(c.backFromRestart).toBe(false);
		t.fire('connect');

		t.fire(SERVER_RESTARTING_EVENT);
		t.fire('disconnect', 'transport close');
		vi.advanceTimersByTime(QUIET_RECONNECT_MS);
		t.fire('connect');
		expect(seen).toEqual([
			{ back: true, reason: 'transport close' },
			{ back: false, reason: 'ping timeout' },
			{ back: false, reason: 'transport close' },
		]);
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
