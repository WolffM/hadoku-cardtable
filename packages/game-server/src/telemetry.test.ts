import type { Request, Response } from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { perCallerLimit } from './http/request.js';
import { Alerts } from './play/placement/alerts.js';
import {
	installTelemetry,
	monitoringSink,
	reportingAlerts,
	siteOf,
	type Level,
	type TelemetryContext,
} from './telemetry.js';

type Posted = {
	url: string;
	headers: Record<string, string>;
	body: { level: string; message: string; context: Record<string, unknown> };
};

function fakeFetch(status = 200): { fetch: typeof fetch; posts: Posted[] } {
	const posts: Posted[] = [];
	const f = (async (url: string, init: RequestInit) => {
		posts.push({
			url,
			headers: init.headers as Record<string, string>,
			body: JSON.parse(String(init.body)),
		});
		return new Response(null, { status });
	}) as unknown as typeof fetch;
	return { fetch: f, posts };
}

function recorder(): { events: [string, TelemetryContext][] } {
	const events: [string, TelemetryContext][] = [];
	installTelemetry((event, context) => events.push([event, context]));
	return { events };
}

function req(headers: Record<string, string>, path = '/api/rooms'): Request {
	return { headers, path } as unknown as Request;
}

afterEach(() => installTelemetry(() => {}));

describe('monitoringSink', () => {
	it('posts one event per caller per window and carries the suppressed count on the next', async () => {
		let t = 0;
		const { fetch, posts } = fakeFetch();
		const sink = monitoringSink({
			baseUrl: 'https://hadoku.me',
			serviceKey: 'k',
			site: 'prod',
			log: () => {},
			fetch,
			now: () => t,
		});
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });
		sink('rate-limited', { userId: '8d0e4a7c-2b19-4f63-b8d5-1e9a6c3b7f02', act: 'room-create' });
		t = 60_000;
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });

		expect(posts.map((p) => [p.body.context.userId, p.body.context.suppressed])).toEqual([
			['3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', undefined],
			['8d0e4a7c-2b19-4f63-b8d5-1e9a6c3b7f02', undefined],
			['3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', 2],
		]);
		expect(posts[0].url).toBe('https://hadoku.me/health/api/telemetry');
		expect(posts[0].headers['X-User-Key']).toBe('k');
		expect(posts[0].body).toMatchObject({
			level: 'warn',
			message: 'event=rate-limited',
			context: { service: 'cardtable', site: 'prod', act: 'room-create' },
		});
	});

	it('posts nothing without a service key, and says so once', () => {
		const logged: Record<string, unknown>[] = [];
		const { fetch, posts } = fakeFetch();
		const sink = monitoringSink({
			baseUrl: 'https://hadoku.me',
			serviceKey: '',
			site: 'prod',
			log: (e) => logged.push(e),
			fetch,
		});
		sink('caller-first-seen', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01' });
		expect(posts).toEqual([]);
		expect(logged).toEqual([{ evt: 'telemetry-disabled', reason: 'CARDTABLE_SERVICE_KEY is not set' }]);
	});

});

describe('siteOf', () => {
	it('reads the deployment from the base path the wrapper sets', () => {
		expect(siteOf('/cardtable')).toBe('prod');
		expect(siteOf('/cardtable/')).toBe('prod');
		expect(siteOf('/cardtable-ppe')).toBe('ppe');
		expect(siteOf('/elsewhere')).toBe('/elsewhere');
	});
});

describe('reportingAlerts', () => {
	it('reports every alert the hosting alerts post, at the level its mark says, and still logs it', () => {
		const reported: [string, TelemetryContext, Level | undefined][] = [];
		const logged: Record<string, unknown>[] = [];
		let t = 0;
		const alerts = new Alerts({
			sink: null,
			now: () => t,
			log: reportingAlerts((e) => logged.push(e), (event, context, level) => reported.push([event, context, level])),
		});
		alerts.fire('failover:claw-9', '🚨 Failover: claw-9 — heartbeat lost. Moved 1: m-1 → claw-2.');
		alerts.fire('capacity', '⚠️ Capacity: a Forge match is waiting for a host.');
		alerts.fire('capacity', '⚠️ Capacity: still waiting');
		alerts.fire('backstop', '🔺 hokon promoted to the Forge backstop: claws full.');
		alerts.note('fenced:claw-3', '🔁 Fenced: claw-3 — this server was silent.');
		t = 30_000;
		alerts.resolve('capacity', 'Capacity: Forge matches are being placed again');
		alerts.resolve('backstop', '🔻 hokon stood down as the Forge backstop: claws free.', '');
		alerts.fire('a-kind-added-later:claw-1', 'Something new');

		expect(reported.map(([event, c, level]) => [event, c.key, level])).toEqual([
			['alert', 'failover:claw-9', 'critical'],
			['alert', 'capacity', 'warn'],
			['alert', 'backstop', 'warn'],
			['alert', 'fenced:claw-3', 'warn'],
			['alert', 'capacity:resolved', 'info'],
			['alert', 'backstop:resolved', 'info'],
			['alert', 'a-kind-added-later:claw-1', 'warn'],
		]);
		expect(reported[4][1].text).toBe('✅ Capacity: Forge matches are being placed again (open 30 s)');
		// The held repeat is logged, not reported: Discord never saw it either.
		expect(logged.filter((e) => e.evt === 'alert-held').map((e) => e.key)).toEqual(['capacity']);
		expect(logged.filter((e) => e.evt === 'alert')).toHaveLength(7);
	});
});

describe('what the seals and limiters report', () => {
	it('a rate limiter reports each pass as a costly act and each refusal as rate-limited', () => {
		const { events } = recorder();
		const limit = perCallerLimit({ capacity: 1, refillAmount: 1, refillIntervalMs: 60_000 }, 'slow down', {
			act: 'room-create',
			now: () => 0,
		});
		const res = {
			setHeader: () => {},
			status: () => ({ json: () => {} }),
		} as unknown as Response;
		const caller = req({
			'x-user-id': '7a6e2deb-cc0a-4342-9334-02c701fcabb4',
			'x-hadoku-tier': 'member',
			'user-agent': 'curl/8',
		});

		expect(limit(caller, res)).toBe(true);
		expect(limit(caller, res)).toBe(false);
		const who = {
			userId: '7a6e2deb-cc0a-4342-9334-02c701fcabb4',
			tier: 'member',
			ua: 'curl/8',
		};
		expect(events).toEqual([
			['costly-act', { act: 'room-create', ...who }],
			['rate-limited', { act: 'room-create', ...who }],
		]);
	});

});
