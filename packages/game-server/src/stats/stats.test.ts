/**
 * Reporting rounds to the game-stats store: the reporter's bounded, idempotent retry, who sat
 * where, and the result route's gate. A game's own payload shape is its own; here a trivial
 * `toReport` stands in for one.
 */
import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { GameStatsError, type MatchReport, type RecordMatchOptions } from '@wolffm/prefs-client/games';

import { NO_MATCH } from '../http/room-core.ts';
import { identityFromHeaders } from '../room/identity.ts';
import { createStatsReporter, statsReporterFor } from './reporter.ts';
import { attachResultRoute, buildFrozenSeats, relayOutcomeReport, type ReportOutcome, type ResultRoom, type RoundContext } from './relay-results.ts';

const REPORT: MatchReport = {
	matchId: 'm-round-0001',
	roomId: 'r1',
	endedAt: 61_000,
	attrs: {},
	counters: {},
	seats: [{ seat: 0, kind: 'user', userKey: 'alice-friend-key', displayName: 'Alice', placement: 1, counters: {} }],
};

function recorder(outcomes: Array<'ok' | Error>) {
	const calls: Array<{ opts: RecordMatchOptions; report: MatchReport }> = [];
	const record = async (opts: RecordMatchOptions, report: MatchReport) => {
		calls.push({ opts, report });
		const next = outcomes[calls.length - 1] ?? 'ok';
		if (next instanceof Error) throw next;
		return { matchId: report.matchId, duplicate: false, ratings: {} };
	};
	return { calls, record };
}

describe('createStatsReporter', () => {
	it('posts under the game’s id with the service key, without blocking the caller, and logs no key', async () => {
		const lines: Array<Record<string, unknown>> = [];
		const { calls, record } = recorder(['ok']);
		const reporter = createStatsReporter({ gameId: 'toy', serviceKey: 'svc-key', log: (l) => lines.push(l), record, retryDelaysMs: [] });
		expect(reporter.enabled).toBe(true);
		expect(reporter.report(REPORT)).toBeUndefined();
		await reporter.idle();
		expect(calls).toHaveLength(1);
		expect(calls[0]?.opts).toEqual({ gameId: 'toy', serviceKey: 'svc-key' });
		expect(lines.at(-1)?.evt).toBe('stats-recorded');
		expect(JSON.stringify(lines)).not.toContain('friend-key');
		expect(JSON.stringify(lines)).not.toContain('svc-key');
	});

	it('posts to the game’s own stats mount when it names one', async () => {
		const { calls, record } = recorder(['ok']);
		const reporter = createStatsReporter({ gameId: 'toy', serviceKey: 'k', baseUrl: 'https://example.test/prefs', log: () => {}, record, retryDelaysMs: [] });
		reporter.report(REPORT);
		await reporter.idle();
		expect(calls[0]?.opts).toEqual({ gameId: 'toy', serviceKey: 'k', baseUrl: 'https://example.test/prefs' });
	});

	it('retries a transient failure with the same matchId, and stops at the bound', async () => {
		const lines: Array<Record<string, unknown>> = [];
		const { calls, record } = recorder([new TypeError('fetch failed'), new GameStatsError(503, 'unavailable'), 'ok']);
		const reporter = createStatsReporter({ gameId: 'toy', serviceKey: 'k', log: (l) => lines.push(l), record, retryDelaysMs: [1, 1, 1] });
		reporter.report(REPORT);
		await reporter.idle();
		expect(new Set(calls.map((c) => c.report.matchId)).size).toBe(1);
		expect(lines.map((l) => l.evt)).toEqual(['stats-retry', 'stats-retry', 'stats-recorded']);

		const down = recorder([new Error('a'), new Error('b'), new Error('c'), new Error('d')]);
		const bounded = createStatsReporter({ gameId: 'toy', serviceKey: 'k', log: () => {}, record: down.record, retryDelaysMs: [1, 1] });
		bounded.report(REPORT);
		await bounded.idle();
		expect(down.calls).toHaveLength(3);
	});

	it('does not retry a report the store refused, and without a key says so once and posts nothing', async () => {
		const lines: Array<Record<string, unknown>> = [];
		const refused = recorder([new GameStatsError(400, 'unresolvable key')]);
		const reporter = createStatsReporter({ gameId: 'toy', serviceKey: 'k', log: (l) => lines.push(l), record: refused.record, retryDelaysMs: [1, 1] });
		reporter.report(REPORT);
		await reporter.idle();
		expect(refused.calls).toHaveLength(1);
		expect(lines.at(-1)).toMatchObject({ evt: 'stats-failed', status: 400 });

		const off: Array<Record<string, unknown>> = [];
		const none = recorder([]);
		const disabled = createStatsReporter({ gameId: 'toy', serviceKey: undefined, serviceKeyEnvVar: 'TOY_SERVICE_KEY', log: (l) => off.push(l), record: none.record });
		expect(disabled.enabled).toBe(false);
		expect(off, 'nothing is said before a report is built').toEqual([]);
		disabled.report(REPORT);
		disabled.report(REPORT);
		await disabled.idle();
		expect(none.calls).toHaveLength(0);
		expect(off).toEqual([{ evt: 'stats-disabled', reason: 'TOY_SERVICE_KEY unset' }]);
	});
});

describe('statsReporterFor', () => {
	it('posts to the config’s prefs mount with its service key', async () => {
		const seen: Array<{ method: string | undefined; url: string | undefined; key: string | string[] | undefined }> = [];
		const server = createServer((req, res) => {
			seen.push({ method: req.method, url: req.url, key: req.headers['x-user-key'] });
			req.resume();
			req.on('end', () => {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ matchId: REPORT.matchId, duplicate: false, ratings: {} }));
			});
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		try {
			const prefsBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/prefs`;
			const lines: Array<Record<string, unknown>> = [];
			const reporter = statsReporterFor({ serviceKey: 'k', prefsBaseUrl }, 'TOY_SERVICE_KEY', 'toy', (l) => lines.push(l));
			reporter.report(REPORT);
			await reporter.idle();
			expect(seen).toEqual([{ method: 'POST', url: '/prefs/api/v1/_games/toy/matches', key: 'k' }]);
			expect(lines).toEqual([{ evt: 'stats-recorded', matchId: REPORT.matchId, duplicate: false, attempt: 1 }]);
		} finally {
			await new Promise<void>((r) => server.close(() => r()));
		}
	});

	it('names the config’s env var when there is no key', () => {
		const lines: Array<Record<string, unknown>> = [];
		const reporter = statsReporterFor({ serviceKey: '', prefsBaseUrl: 'http://127.0.0.1:9/prefs' }, 'TOY_SERVICE_KEY', 'toy', (l) => lines.push(l));
		reporter.report(REPORT);
		expect(reporter.enabled).toBe(false);
		expect(lines).toEqual([{ evt: 'stats-disabled', reason: 'TOY_SERVICE_KEY unset' }]);
	});
});

describe('buildFrozenSeats', () => {
	it('a keyed human by key, a keyless one as a guest, a bot by its seat and the room’s name for it — in dense seat order', () => {
		const seats = buildFrozenSeats(
			{
				seats: [null, 'ai', 'p-ada', 'closed', 'p-bo', 'ai'],
				members: [
					{ id: 'p-ada', name: 'Ada' },
					{ id: 'p-bo', name: 'Bo' },
				],
				aiSeats: [null, { name: 'Sunny' }, null, null, null, null],
			},
			new Map([['p-ada', 'ada-key']]),
		);
		expect(seats).toEqual([
			{ playerId: 0, clientId: 'ai:1', kind: 'bot', name: 'Sunny' },
			{ playerId: 1, clientId: 'p-ada', kind: 'user', userKey: 'ada-key', name: 'Ada' },
			{ playerId: 2, clientId: 'p-bo', kind: 'guest', name: 'Bo' },
			// No persona from the server (an older one): counted, never left nameless.
			{ playerId: 3, clientId: 'ai:5', kind: 'bot', name: 'Bot 2' },
		]);
	});
});

describe('relayOutcomeReport', () => {
	const room = {
		seats: ['p-ada', null, 'closed', 'p-bo', 'p-cy'],
		members: [
			{ id: 'p-ada', name: 'Ada' },
			{ id: 'p-bo', name: 'Bo' },
			{ id: 'p-cy', name: 'Cy' },
		],
	};
	const base = { room, userKeys: new Map([['p-bo', 'bo-key']]), matchId: 'm-relay-0001', roomId: 'r1', endedAt: 5 };

	it('names every seated player at their ROOM seat, the winners first, by key or as a guest', () => {
		expect(relayOutcomeReport({ ...base, winners: [3] })).toEqual({
			matchId: 'm-relay-0001',
			roomId: 'r1',
			endedAt: 5,
			rated: false,
			seats: [
				{ seat: 0, kind: 'guest', displayName: 'Ada', placement: 2 },
				{ seat: 3, kind: 'user', userKey: 'bo-key', displayName: 'Bo', placement: 1 },
				{ seat: 4, kind: 'guest', displayName: 'Cy', placement: 2 },
			],
		});
	});

	it('a shared win places every winner first', () => {
		const report = relayOutcomeReport({ ...base, winners: [0, 4] });
		expect(report?.seats.map((s) => [s.seat, s.placement])).toEqual([[0, 1], [3, 2], [4, 1]]);
	});

	it('winners naming no seated player is a draw, never a loss for everyone', () => {
		for (const winners of [[], [1], [9]]) {
			expect(relayOutcomeReport({ ...base, winners })?.seats.map((s) => s.placement)).toEqual([1, 1, 1]);
		}
	});

	it('a lone seated player is not a match', () => {
		const alone = { ...room, seats: ['p-ada', null, null] };
		expect(relayOutcomeReport({ ...base, room: alone, winners: [0] })).toBeNull();
	});

	it('rates a round only with two signed-in people in it, and never with a test identity: a bot or a guest neither counts nor blocks', () => {
		const rated = (seats: (string | null)[], keys: [string, string][], names: { id: string; name: string }[] = room.members) =>
			relayOutcomeReport({ ...base, room: { seats, members: names }, userKeys: new Map(keys), winners: [0] })?.rated;
		const people: [string, string][] = [
			['p-ada', 'ada-key'],
			['p-bo', 'bo-key'],
		];
		expect(rated(['p-bo', 'ai'], people), 'one person and a bot').toBe(false);
		expect(rated(['p-ada', 'p-bo', 'ai'], people), 'two people and a bot').toBe(true);
		expect(rated(['p-ada', 'p-bo', 'p-cy'], people), 'two people and a guest').toBe(true);
		const tester = [{ id: 'p-ada', name: 'wp-ada' }, ...room.members.slice(1)];
		expect(rated(['p-ada', 'p-bo'], people, tester), 'two people, one a test identity').toBe(false);
	});
});

describe('attachResultRoute', () => {
	const HEADERS = { 'x-user-id': 'u-host', 'content-type': 'application/json' };
	const hostId = identityFromHeaders({ 'x-user-id': 'u-host' } as never, 'unused');

	async function serve(room: ResultRoom | undefined) {
		const reports: MatchReport[] = [];
		const handed: Array<{ raw: unknown; ctx: RoundContext }> = [];
		const app = express();
		app.use(express.json());
		attachResultRoute(app as unknown as express.Router, {
			lobby: { get: () => room },
			userKeys: new Map(),
			stats: { enabled: true, report: (r) => void reports.push(r), idle: async () => {} },
			toReport: (raw, ctx): ReportOutcome => {
				handed.push({ raw, ctx });
				if (raw === 'bad') return { ok: false, reason: 'bad-result' };
				return { ok: true, report: { ...REPORT, matchId: ctx.matchId, roomId: ctx.roomId, ...(raw === 'rated' ? { rated: true } : {}) } };
			},
			log: () => {},
			now: () => 99,
		});
		const server = createServer(app);
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		const post = (body: unknown) => fetch(`${base}/rooms/r1/result`, { method: 'POST', headers: HEADERS, body: JSON.stringify(body) });
		return { post, reports, handed, close: () => new Promise<void>((r) => server.close(() => r())) };
	}

	it("answers room-core's NO_MATCH for a missing room and for a caller not in it, and 403s a member neither leading nor seated", async () => {
		const answer = async (room: ResultRoom | undefined) => {
			const s = await serve(room);
			const res = await s.post({ matchId: 'm-round-0001', result: {} });
			const body: unknown = await res.json();
			await s.close();
			return [res.status, body];
		};
		expect(await answer(undefined)).toEqual([404, NO_MATCH]);
		expect(await answer({ gameType: 'toy', leader: 'someone-else', seats: ['someone-else'], members: [] })).toEqual([404, NO_MATCH]);
		const watching = await answer({ gameType: 'toy', leader: 'someone-else', seats: ['someone-else'], members: [{ id: hostId, name: 'Host' }] });
		expect(watching[0]).toBe(403);
	});

	it('a seated host reports under the round’s own id; no id is refused, and so is a payload the game refuses', async () => {
		const room: ResultRoom = { gameType: 'toy', settings: { mode: 'teams' }, leader: 'someone-else', seats: ['someone-else', hostId], members: [{ id: hostId, name: 'Host' }] };
		const s = await serve(room);
		try {
			expect((await s.post({ result: {} })).status).toBe(400);
			expect((await s.post({ matchId: 'm-round-0002', result: 'bad' })).status).toBe(400);
			const ok = await s.post({ matchId: 'm-round-0003', result: { any: 'thing' } });
			expect(ok.status).toBe(200);
			expect(s.reports.map((r) => r.matchId)).toEqual(['m-round-0003']);
			expect(s.handed.at(-1)).toMatchObject({ raw: { any: 'thing' }, ctx: { matchId: 'm-round-0003', roomId: 'r1', endedAt: 99, room: { gameType: 'toy', settings: { mode: 'teams' } } } });
			expect(s.handed.at(-1)?.ctx.seats.map((seat) => seat.clientId)).toEqual(['someone-else', hostId]);
		} finally {
			await s.close();
		}
	});

	it('a report that says whether it rates is the game’s call; one that says nothing is rated by the platform’s rule', async () => {
		const room: ResultRoom = { gameType: 'toy', leader: hostId, seats: [hostId], members: [{ id: hostId, name: 'Host' }] };
		const s = await serve(room);
		try {
			expect((await s.post({ matchId: 'm-round-0004', result: 'rated' })).status).toBe(200);
			expect((await s.post({ matchId: 'm-round-0005', result: {} })).status).toBe(200);
			// The game's report names one signed-in person: the default leaves it unrated.
			expect(s.reports.map((r) => [r.matchId, r.rated])).toEqual([
				['m-round-0004', true],
				['m-round-0005', false],
			]);
		} finally {
			await s.close();
		}
	});
});
