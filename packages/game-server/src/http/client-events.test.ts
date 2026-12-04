/**
 * `/api/client-events` end to end through a real express app, the same harness shape as `trim.test.ts`:
 * a page's telemetry lands in the log as a `client` event keyed by page and user, a malformed one is
 * refused and named, and one user's flood is cut at the play socket's per-second limit without
 * silencing anyone else.
 */
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as edgeMod from '../edge-auth.ts';
import { TEST_EDGE_SECRET } from '../edge-headers.testing.ts';
import * as eventsMod from './client-events.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

const servers: HttpServer[] = [];
let logged: Record<string, unknown>[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
	logged = [];
});

async function openApp(now: () => number = Date.now): Promise<string> {
	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	api.use(express.json({ limit: '1mb' }));
	eventsMod.attachClientEvents(api, { log: (entry) => logged.push(entry), now });
	app.use('/api', api);
	const server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	servers.push(server);
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function post(base: string, body: unknown, user = 'u-1'): Promise<number> {
	const res = await fetch(`${base}/api/client-events`, {
		method: 'POST',
		headers: { 'x-edge-auth': TEST_EDGE_SECRET, 'x-hadoku-tier': 'friend', 'x-user-id': user, 'x-user-name': user, 'x-user-key': 'k', 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	return res.status;
}

const scroll = { page: 'front', kind: 'perf', data: { what: 'scroll', frames: 120, p50: 17, p95: 34, over25: 9, over50: 2 } };

describe('/api/client-events', () => {
	it('logs a page event as a client event, keyed by page and user', async () => {
		const base = await openApp();
		expect(await post(base, scroll)).toBe(204);
		expect(logged).toEqual([{ evt: 'client', page: 'front', userId: 'u-1', kind: 'perf', what: 'scroll', frames: 120, p50: 17, p95: 34, over25: 9, over50: 2 }]);
	});

	it('logs the draft page’s frame watch the same way', async () => {
		const base = await openApp();
		expect(await post(base, { page: 'draft', kind: 'perf', data: { what: 'stretch', fps: 41.2, worstMs: 96 } })).toBe(204);
		expect(logged).toEqual([{ evt: 'client', page: 'draft', userId: 'u-1', kind: 'perf', what: 'stretch', fps: 41.2, worstMs: 96 }]);
	});

	it('logs a board’s trouble from the match and the replay pages, named by its what', async () => {
		const base = await openApp();
		expect(await post(base, { page: 'match', kind: 'trouble', data: { what: 'no-snapshot', matchId: 'm-0123456789ab', ui: '0.32.404', connected: false, afterMs: 10000 } })).toBe(204);
		expect(await post(base, { page: 'replay', kind: 'trouble', data: { what: 'player-error', matchId: 'm-1', ui: '0.1.0', error: 'x' } })).toBe(204);
		expect(logged).toEqual([
			{ evt: 'client', page: 'match', userId: 'u-1', kind: 'trouble', what: 'no-snapshot', matchId: 'm-0123456789ab', ui: '0.32.404', connected: false, afterMs: 10000 },
			{ evt: 'client', page: 'replay', userId: 'u-1', kind: 'trouble', what: 'player-error', matchId: 'm-1', ui: '0.1.0', error: 'x' },
		]);
	});

	it('refuses a body that is not a page event, and says why in the log', async () => {
		const base = await openApp();
		expect(await post(base, { page: 'front', kind: 'perf', data: { nested: { no: 1 } } })).toBe(400);
		expect(await post(base, { matchId: 'm-1', kind: 'perf', data: {} })).toBe(400);
		// Each line names the field the schema turned away, never its value (#20).
		expect(logged).toEqual([
			{ evt: 'client-malformed', userId: 'u-1', kind: 'perf', what: undefined, errors: ['data.nested: Invalid input'] },
			{ evt: 'client-malformed', userId: 'u-1', kind: 'perf', what: undefined, errors: ['page: Invalid option: expected one of "front"|"draft"|"match"|"replay"', '(event): Unrecognized key: "matchId"'] },
		]);
	});

	it('keeps at most the play socket’s per-second count from one user', async () => {
		let t = 5_000;
		const base = await openApp(() => t);
		for (let i = 0; i < 25; i += 1) expect(await post(base, scroll)).toBe(204);
		expect(logged).toHaveLength(20);
		t += 1_000;
		expect(await post(base, scroll)).toBe(204);
		expect(logged).toHaveLength(21);
	});

	it("one viewer's flood does not silence another viewer's trouble in the same second", async () => {
		const base = await openApp(() => 5_000);
		const trouble = (error: string) => ({ page: 'replay', kind: 'trouble', data: { what: 'player-error', matchId: 'm-1', ui: '0.1.0', error } });
		for (let i = 0; i < 31; i += 1) await post(base, trouble(`a${i}`), 'u-a');
		await post(base, trouble('b'), 'u-b');
		expect(logged.filter((e) => e.error === 'b'), "viewer B's report").toHaveLength(1);
	});
});
