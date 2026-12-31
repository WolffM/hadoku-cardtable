import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { resetInstallHeaders } from '../../../service-kernel/src/install-id/index.ts';

import { alertLine, OUTAGE_5XX, SPAN_GAP_MS, heartbeatPages, battletestRuns, eventContext, HttpError, latestBackup, retrying, digest, pages, render, serviceClient, summarise, type Event, type Get, type Row, type WatchApp } from './watch.ts';

/** Cardtable's telemetry block, as its devkit.config.json names it: the cases below were written against it. */
const APP: WatchApp = {
	name: 'cardtable',
	envPrefix: 'CARDTABLE',
	service: 'cardtable',
	path: '/cardtable',
	backupJob: 'cardtable:state-backup',
	battletestJob: 'site:e2e-members',
	tourUserId: 'c8c59a87-f8af-4da7-9c99-d9e536b3fca8',
	discordWebhookSecret: 'DISCORD_CARDTABLE_ALERT_WEBHOOK',
};

/** A monitoring-api listing, newest first, that answers at most `cap` rows a page whatever was asked, and says `hasMore` past them. */
function cappedApi(all: { id: string }[], cap = 500): { get: Get; asked: string[] } {
	const asked: string[] = [];
	const get: Get = async (path) => {
		asked.push(path);
		const q = new URLSearchParams(path.slice(path.indexOf('?') + 1));
		const offset = Number(q.get('offset'));
		const limit = Math.min(Number(q.get('limit')), cap);
		return { events: all.slice(offset, offset + limit), hasMore: offset + limit < all.length, total: all.length };
	};
	return { get, asked };
}

const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `e${from + i}` }));

describe('pages', () => {
	it('reads every row from a listing that caps its pages at 500, stepping by the rows that came', async () => {
		const all = ids(1271);
		const { get, asked } = cappedApi(all);
		const got = await pages(get, '/service-events?service=cardtable', 'events');

		expect(got).toEqual({ rows: all, error: null });
		expect(asked.map((p) => new URLSearchParams(p.split('?')[1]).get('offset'))).toEqual(['0', '500', '1000']);
	});

	it('keeps a row once when one posted while paging pushes the rest down', async () => {
		const all = ids(700, 1);
		const { get: inner } = cappedApi(all);
		let calls = 0;
		const get: Get = async (path) => {
			if (calls++ === 1) all.unshift({ id: 'e0' });
			return inner(path);
		};
		const got = await pages(get, '/service-events?service=cardtable', 'events');

		expect(got.rows.map((r) => r.id)).toEqual(ids(700, 1).map((r) => r.id));
	});
});

const at = (hhmm: string) => `2026-11-04T${hhmm}:00.000Z`;
const ev = (timestamp: string, event: string, level: string, context: Record<string, unknown>): Event => ({
	timestamp,
	event,
	level,
	context_json: JSON.stringify({ service: 'cardtable', ...context }),
});
const row = (timestamp: string, path: string, over: Partial<Row> = {}): Row => ({
	timestamp,
	method: 'GET',
	path,
	status: 200,
	backend: 'tunnel',
	user_id: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01',
	user_type: 'member',
	ip_address: '203.0.113.*',
	user_agent: 'Mozilla/5.0 Firefox',
	country: 'US',
	...over,
});
const capacity = (timestamp: string, site: string | undefined, peak: Record<string, number>) =>
	ev(timestamp, 'capacity', 'info', { ...(site ? { site } : {}), peak, perMin: 10, p95Ms: 40.6, loopMaxMs: 20, errors5xx: 0 });

const EVENTS: Event[] = [
	capacity(at('01:00'), 'prod', { sockets: 3, forgeFree: 50 }),
	capacity(at('01:05'), 'prod', { sockets: 5, forgeFree: 70 }),
	// PPE places on no claws, so it has no headroom gauge.
	capacity(at('01:00'), 'ppe', { sockets: 9 }),
	// Posted before the servers tagged their site.
	capacity(at('00:30'), undefined, { sockets: 1, forgeFree: 0 }),
	ev(at('02:00'), 'seal-refused', 'warn', { site: 'prod', surface: 'http', path: '/cardtable/api/replays', userId: null, tier: 'public', ua: 'curl/8', suppressed: 3 }),
	ev(at('03:00'), 'alert', 'error', { site: 'prod', key: 'failover:claw-9', text: '🚨 Failover: claw-9 — heartbeat lost.', severity: 'critical' }),
	ev(at('03:10'), 'alert', 'info', { site: 'prod', key: 'failover:claw-9:resolved', text: '✅ claw-9 is back (open 600 s)' }),
	ev(at('04:00'), 'costly-act', 'info', { site: 'prod', act: 'room-create', tier: 'member', userId: 'u1' }),
	// mgmt-api's, which names the pm2 service rather than a site.
	ev(at('04:30'), 'deploy.finished', 'info', { pm2Service: 'cardtable', status: 'success' }),
];
const ROWS: Row[] = [
	row(at('01:00'), '/cardtable/api/rooms'),
	row(at('01:01'), '/cardtable/api/rooms', { status: 404 }),
	row(at('01:02'), '/cardtable-ppe/socket.io/', { status: 502 }),
	row(at('01:03'), '/cardtable-ppe/api/rooms'),
	// The edge's own sign-in answer to an anonymous caller: traffic, not a breach.
	row(at('01:04'), '/cardtable/', { status: 401, backend: 'auth', user_id: null, user_type: 'public' }),
];

describe('a listing that stops answering', () => {
	/** The 11-06 report: the edge log's 5xx outlasted every retry at offset 5000, and the whole day's report was lost. */
	const failsAt = (offset: number): Get => {
		const { get } = cappedApi(ids(7000), 1000);
		return async (path) => {
			if (new URLSearchParams(path.split('?')[1]).get('offset') === String(offset)) throw new HttpError(`${path.split('&')[0]}: HTTP 500`, 500);
			return get(path);
		};
	};

	it('keeps the rows it read and names where it stopped, instead of throwing the report away', async () => {
		const got = await pages(failsAt(5000), '/logs/query?path=/cardtable', 'events');
		expect(got.rows).toEqual(ids(5000));
		expect(got.error).toBe('/logs/query?path=/cardtable: HTTP 500 after 5000 rows');
	});

	it('exits 2 with an incomplete report, saying so in the report and the digest', () => {
		const s = summarise(APP, [], [], '198.51.100.*', at('00:00'), null, ['edge log: /logs/query?path=/cardtable: HTTP 500 after 5000 rows']);
		expect(alertLine(s)).toBe(
			'ALERT: 0 gate breach(es), 0 seal-refused, 0 critical event(s), incomplete (edge log: /logs/query?path=/cardtable: HTTP 500 after 5000 rows)',
		);
		expect(render(s)).toContain('## INCOMPLETE: edge log: /logs/query?path=/cardtable: HTTP 500 after 5000 rows');
		expect(digest(s)).toContain('⚠️ **Incomplete:** edge log: /logs/query?path=/cardtable: HTTP 500 after 5000 rows');
	});
});

describe('summarise', () => {
	const s = summarise(APP, ROWS, EVENTS, '198.51.100.*', at('00:00'));

	it('lists every warn+ event and alert resolution, and the edge 5xx a span at a time, oldest first', () => {
		expect(s.incidents.map((i) => [i.at.slice(11, 16), i.site, i.level, i.what])).toEqual([
			['01:02', 'ppe', 'error', 'edge 502'],
			['02:00', 'prod', 'warn', 'seal-refused'],
			['03:00', 'prod', 'critical', 'alert failover:claw-9'],
			['03:10', 'prod', 'info', 'alert failover:claw-9:resolved'],
		]);
		expect(s.incidents[1].detail).toBe('surface=http path=/cardtable/api/replays userId=null tier=public ua=curl/8 (suppressed 3)');
		expect(s.incidents[2].detail).toBe('🚨 Failover: claw-9 — heartbeat lost.');
		expect(s.levels).toEqual({ critical: 1, error: 1, warn: 1, info: 1 });
	});

	it('aggregates info traffic per site, with Forge headroom only where there are claws', () => {
		expect(Object.keys(s.sites)).toEqual(['prod', 'ppe', 'unknown']);
		expect(s.sites.prod.capacity).toMatchObject({ windows: 2, peaks: { sockets: 5, forgeFree: 70 }, lowestForgeFree: 50, worstP95Ms: 41 });
		expect(s.sites.ppe.capacity).toMatchObject({ windows: 1, peaks: { sockets: 9 }, lowestForgeFree: null });
		expect(s.sites.unknown.capacity.lowestForgeFree).toBe(0);
		expect(s.sites.prod.requests).toBe(3);
		expect(s.sites.prod.errors4xx).toEqual([['404 GET /cardtable/api/rooms', 1]]);
		expect(s.sites.prod.costlyActs).toEqual([['room-create member u1', 1]]);
		expect(s.sites.prod.eventsByName).toEqual([
			['capacity', 2],
			['alert', 1],
			['costly-act', 1],
			['deploy.finished', 1],
		]);
		expect(s.sites.ppe.requests).toBe(2);
	});

	it('exits 2 for a seal refusal or a critical event, and names them', () => {
		expect(alertLine(s)).toBe('ALERT: 0 gate breach(es), 1 seal-refused, 1 critical event(s)');
		expect(alertLine(summarise(APP, ROWS, EVENTS.filter((e) => e.level === 'info'), '198.51.100.*', at('00:00')))).toBeNull();
		const breach = row(at('05:00'), '/cardtable/api/rooms', { user_id: null, user_type: 'public' });
		expect(alertLine(summarise(APP, [breach], [], '198.51.100.*', at('00:00')))).toBe('ALERT: 1 gate breach(es), 0 seal-refused, 0 critical event(s)');
	});

	it('renders the incidents first, then one block per site', () => {
		const text = render(s);
		const heads = text.split('\n').filter((l) => l.startsWith('## '));
		expect(heads[0]).toBe('## Needs a look: 1 critical, 1 error, 1 warn, 1 resolved (each one, oldest first)');
		expect(heads.slice(1).map((h) => h.split(':')[0])).toEqual(['## Frame rate', '## prod', '## ppe', '## unknown']);
		expect(text).toContain('lowest Forge headroom (free match slots on eligible claws, at a window\'s peak) n/a: no claws');
		expect(text.split('\n')[1]).toBe('ALERT: 0 gate breach(es), 1 seal-refused, 1 critical event(s)');
	});
});

describe('outages', () => {
	const fives = (n: number, path = '/cardtable/socket.io/') => Array.from({ length: n }, (_, i) => row(at(`06:${String(i % 60).padStart(2, '0')}`), path, { status: 530 }));
	const paged = (...times: string[]) => heartbeatPages({ rows: times.map((t) => ({ timestamp: t, event: 'alert.heartbeat.outage', level: 'error', context_json: '{"delivered":true}' })), error: null });

	it('exits 2 once prod answers OUTAGE_5XX edge 5xx in the window, and names them', () => {
		expect(alertLine(summarise(APP, fives(OUTAGE_5XX), [], '198.51.100.*', at('00:00')))).toBe(
			`ALERT: 0 gate breach(es), 0 seal-refused, 0 critical event(s), ${OUTAGE_5XX} edge 5xx on prod`,
		);
	});

	it('one tab retrying through a tunnel outage is one line: its span, its statuses, its paths and its caller', () => {
		const s = summarise(APP, [...fives(40), ...fives(20, '/cardtable/api/whoami')], [], '198.51.100.*', at('00:00'));
		expect(s.incidents).toHaveLength(1);
		expect(s.incidents[0]).toMatchObject({ at: at('06:00'), site: 'prod', level: 'error', what: 'edge 530' });
		expect(s.incidents[0].detail).toBe(
			'60 × 530 to 2026-11-04 06:39:00 (39 min); paths 40 × GET /cardtable/socket.io/, 20 × GET /cardtable/api/whoami; 1 caller(s): 60 × member 3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01',
		);
	});

	it('splits two bursts further apart than SPAN_GAP_MS into two lines', () => {
		const later = new Date(Date.parse(at('06:00')) + SPAN_GAP_MS + 60_000).toISOString();
		const s = summarise(APP, [row(at('06:00'), '/cardtable/', { status: 502 }), row(later, '/cardtable/', { status: 502 })], [], '198.51.100.*', at('00:00'));
		expect(s.incidents.map((i) => i.at)).toEqual([at('06:00'), later]);
	});

	it('an outage the fleet heartbeat paged during is told once, live: listed with its page, no ALERT', () => {
		const s = summarise(APP, fives(OUTAGE_5XX), [], '198.51.100.*', at('00:00'), null, [], undefined, undefined, paged(at('05:52')));
		expect(alertLine(s)).toBeNull();
		expect(s.incidents[0].detail).toMatch(/; paged by the fleet heartbeat at 2026-11-04 05:52:00$/);
		expect(s.alerts.prod5xx).toBe(OUTAGE_5XX);
	});

	it('a page outside the span covers nothing, and an unreadable heartbeat log covers nothing', () => {
		const early = summarise(APP, fives(OUTAGE_5XX), [], '198.51.100.*', at('00:00'), null, [], undefined, undefined, paged(at('05:00')));
		expect(alertLine(early)).toBe(`ALERT: 0 gate breach(es), 0 seal-refused, 0 critical event(s), ${OUTAGE_5XX} edge 5xx on prod`);
		const unread = summarise(APP, fives(OUTAGE_5XX), [], '198.51.100.*', at('00:00'), null, [], undefined, undefined, { at: [], error: 'HTTP 500' });
		expect(alertLine(unread)).not.toBeNull();
		expect(render(unread)).toContain('## Fleet heartbeat unreadable (HTTP 500): every 5xx span counts as unpaged');
	});

	it('counts only the unpaged spans toward the ALERT, and says so', () => {
		const tomorrow = fives(OUTAGE_5XX).map((r) => ({ ...r, timestamp: r.timestamp.replace('11-04', '11-05') }));
		const s = summarise(APP, [...fives(OUTAGE_5XX), ...tomorrow], [], '198.51.100.*', at('00:00'), null, [], undefined, undefined, paged(at('06:10')));
		expect(alertLine(s)).toBe(`ALERT: 0 gate breach(es), 0 seal-refused, 0 critical event(s), ${OUTAGE_5XX} edge 5xx on prod the heartbeat never paged`);
	});

	it('a page the heartbeat could not deliver covers nothing', () => {
		const undelivered = heartbeatPages({ rows: [{ timestamp: at('06:10'), event: 'alert.heartbeat.outage', level: 'error', context_json: '{"delivered":false}' }], error: null });
		expect(undelivered.at).toEqual([]);
	});

	it("stays quiet below it, and never counts ppe's", () => {
		expect(alertLine(summarise(APP, fives(OUTAGE_5XX - 1), [], '198.51.100.*', at('00:00')))).toBeNull();
		expect(alertLine(summarise(APP, fives(OUTAGE_5XX, '/cardtable-ppe/api/rooms'), [], '198.51.100.*', at('00:00')))).toBeNull();
	});
});

describe('seal refusals', () => {
	const refused = (hhmm: string, via: string | undefined, site = 'prod') =>
		ev(at(hhmm), 'seal-refused', 'warn', { site, surface: 'http', path: '/', ...(via ? { via } : {}), userId: null, tier: 'public', ua: 'curl/8.14.1' });

	it('counts one that never came through the edge on its site, without listing or alerting on it', () => {
		const s = summarise(APP, [], [refused('01:00', 'tunnel'), refused('01:05', 'tunnel'), refused('02:00', 'local', 'ppe')], '198.51.100.*', at('00:00'));
		expect(s.incidents).toEqual([]);
		expect(alertLine(s)).toBeNull();
		expect(s.sites.prod.refusedOffEdge).toEqual([['tunnel http / curl/8.14.1', 2]]);
		expect(s.sites.ppe.refusedOffEdge).toEqual([['local http / curl/8.14.1', 1]]);
		expect(render(s)).toContain('### Seal refusals that never came through the edge (refused as they should be)\n     2  tunnel http / curl/8.14.1');
	});

	it('alerts on one the edge let through, and on one posted before via existed', () => {
		const s = summarise(APP, [], [refused('01:00', 'edge'), refused('02:00', undefined)], '198.51.100.*', at('00:00'));
		expect(s.incidents.map((i) => i.what)).toEqual(['seal-refused', 'seal-refused']);
		expect(alertLine(s)).toBe('ALERT: 0 gate breach(es), 2 seal-refused, 0 critical event(s)');
	});
});

describe('the member battletest', () => {
	const RUNNER = '192.0.2.*';
	const runs = { runs: [{ from: at('09:43'), to: at('10:12') }], error: null };
	const firstSeen = (hhmm: string, userId: string, site = 'ppe') =>
		ev(at(hhmm), 'caller-first-seen', 'info', { site, userId, tier: 'member', ua: 'HeadlessChrome' });
	const suite = ['a1', 'a2', 'a3'];
	// Real accounts are UUIDs (hadoku_site's identity model), and so are the two people here.
	const PERSON = '7d0c2f4e-5a1b-4c3d-8e9f-0a1b2c3d4e5f';
	const OTHER = '2b9e8d7c-6f5a-4e3d-9c2b-1a0f9e8d7c6b';
	const EVENTS_BT: Event[] = [
		...suite.map((id, i) => firstSeen(`09:5${i}`, id)),
		ev(at('09:51'), 'costly-act', 'info', { site: 'ppe', act: 'page-load', tier: 'member', userId: 'a1' }),
		// A person who signed up during the run, from home.
		firstSeen('09:55', PERSON),
	];
	const ROWS_BT: Row[] = [
		...suite.map((id, i) => row(at(`09:5${i}`), '/cardtable-ppe/', { user_id: id, ip_address: RUNNER })),
		// The suite's own page load on prod, whose art requests the edge refused once its account was deleted.
		row(at('09:52'), '/cardtable/api/art/0b7c5c1e-3d8a-4c55-9f3e-6a1b2c3d4e5f', { status: 401, backend: 'auth', user_id: null, user_type: 'public', ip_address: RUNNER }),
		row(at('09:55'), '/cardtable-ppe/', { user_id: PERSON, ip_address: '203.0.113.*' }),
		// The runner's address outside a run is somebody's traffic.
		row(at('15:00'), '/cardtable/api/rooms', { user_id: OTHER, ip_address: RUNNER }),
	];

	it("sets aside its accounts and its address's requests inside a run, and keeps a person who signed up meanwhile", () => {
		const s = summarise(APP, ROWS_BT, EVENTS_BT, '198.51.100.*', at('00:00'), null, [], runs);
		expect(s.battletest).toEqual({ runs: 1, accounts: 3, ips: [RUNNER], requests: 4, events: 4, error: null });
		expect(s.sites.ppe.newAccounts.map((a) => a.userId)).toEqual([PERSON]);
		expect(s.sites.ppe.requests).toBe(1);
		expect(s.sites.ppe.costlyActs).toEqual([]);
		expect(s.sites.prod.requests).toBe(1);
		expect(s.sites.prod.anonymous.requests).toBe(0);
		expect(render(s)).toContain(`## Member battletest (site:e2e-members): 1 run(s); set aside 3 account(s), 4 request(s), 4 event(s) from ${RUNNER}`);
	});

	it('still alerts on a gate breach the battletest found', () => {
		const hole = row(at('10:00'), '/cardtable/api/rooms', { user_id: null, user_type: 'public', ip_address: RUNNER });
		const s = summarise(APP, [...ROWS_BT, hole], EVENTS_BT, '198.51.100.*', at('00:00'), null, [], runs);
		expect(alertLine(s)).toBe('ALERT: 1 gate breach(es), 0 seal-refused, 0 critical event(s)');
	});

	it('sets the suite aside when it runs from our own egress (cardtable-ppe from the fleet, since 2026-12-07)', () => {
		const OWN = '198.51.100.*';
		const ownRows = ROWS_BT.map((r) => (r.ip_address === RUNNER ? { ...r, ip_address: OWN } : r));
		const s = summarise(APP, ownRows, EVENTS_BT, OWN, at('00:00'), null, [], runs);
		expect(s.battletest).toMatchObject({ runs: 1, accounts: 3, ips: [OWN] });
		expect(s.sites.ppe.newAccounts.map((a) => a.userId)).toEqual([PERSON]);
		expect(s.sites.ppe.costlyActs).toEqual([]);
	});

	it('leaves our own new accounts out of the list, and counts them: a service key, and an account only ever seen from our egress', () => {
		const OWN = '198.51.100.*';
		const agent = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
		const browser = '6d2e3f4a-5b6c-4d7e-9f8a-0b1c2d3e4f5a';
		const both = '7e3f4a5b-6c7d-4e8f-8a9b-1c2d3e4f5a6b';
		const events = [
			ev(at('20:43'), 'caller-first-seen', 'info', { site: 'ppe', userId: agent, tier: 'service', ua: 'Mozilla/5.0 hadoku-agent' }),
			firstSeen('21:00', browser),
			firstSeen('21:05', both),
			firstSeen('21:10', PERSON),
		];
		const rows = [
			row(at('21:00'), '/cardtable-ppe/', { user_id: browser, ip_address: OWN }),
			row(at('21:05'), '/cardtable-ppe/', { user_id: both, ip_address: OWN }),
			row(at('21:06'), '/cardtable-ppe/', { user_id: both, ip_address: '203.0.113.*' }),
		];
		const s = summarise(APP, rows, events, OWN, at('00:00'));
		expect(s.sites.ppe.newAccounts.map((a) => a.userId), 'seen from elsewhere too, or not at the edge at all: listed').toEqual([both, PERSON]);
		expect(s.sites.ppe.ourNewAccounts).toBe(2);
		expect(render(s)).toContain('  (2 of ours left out: a service key, or only ever our own egress)');
	});

	it('counts the suite as visitors, and says so, when the job log cannot be read', () => {
		const s = summarise(APP, ROWS_BT, EVENTS_BT, '198.51.100.*', at('00:00'), null, [], { runs: [], error: '/jobs: HTTP 500' });
		expect(s.sites.ppe.newAccounts).toHaveLength(4);
		expect(alertLine(s)).toBeNull();
		expect(render(s)).toContain('## Member battletest (site:e2e-members): job log unreadable (/jobs: HTTP 500), so its traffic is counted as visitors');
	});

	it("reads each run's window from the job row's end and duration, with slack each side", async () => {
		const asked: string[] = [];
		const got = await battletestRuns(async (path) => {
			asked.push(path);
			return { jobs: [{ timestamp: '2026-11-14T10:10:35.391Z', duration_ms: 1_364_000 }] };
		}, at('00:00'), APP.battletestJob);
		expect(asked).toEqual([`/jobs?job_name=site%3Ae2e-members&since=${at('00:00')}&limit=100`]);
		expect(got).toEqual({ runs: [{ from: '2026-11-14T09:45:51.391Z', to: '2026-11-14T10:12:35.391Z' }], error: null });
	});
});

describe('digest', () => {
	it('leads with the counts by level and keeps to the Discord budget however many incidents there are', () => {
		const many = Array.from({ length: 400 }, (_, i) =>
			ev(`2026-11-04T05:${String(i % 60).padStart(2, '0')}:00.000Z`, 'alert', 'warn', { site: 'prod', key: `kind-${i}`, text: `⚠️ ${'x'.repeat(300)}` }),
		);
		const s = summarise(APP, ROWS, [...EVENTS, ...many], '198.51.100.*', at('00:00'));
		const text = digest(s);

		expect(text.split('\n')[1]).toBe('**Needs a look:** 1 critical, 1 error, 401 warn, 1 resolved');
		expect(text.split('\n')[3]).toMatch(/^· 1 × critical prod alert failover:claw-9 — 11-04 03:00 🚨 Failover/);
		expect(text).toContain('· … 398 more in the report');
		expect(text).toMatch(/\*\*prod:\*\* 3 requests .*Forge headroom ≥ 50/);
		expect(text).not.toMatch(/\*\*ppe:\*\*.*headroom/);
		expect(text.length).toBeLessThanOrEqual(2000);
	});
});

describe('retrying', () => {
	const flaky = (statuses: number[]) => {
		let n = 0;
		const get: Get = async (path) => {
			const status = statuses[n++];
			if (status === undefined) return { path };
			throw new HttpError(`${path}: HTTP ${status}`, status);
		};
		return { get, calls: () => n };
	};
	const waited: number[] = [];
	const wait = async (ms: number) => void waited.push(ms);

	it('asks again after each wait while the answer is a 5xx', async () => {
		waited.length = 0;
		const { get, calls } = flaky([500, 503]);
		expect(await retrying(get, [1, 2, 3], wait)('/logs')).toEqual({ path: '/logs' });
		expect(calls()).toBe(3);
		expect(waited).toEqual([1, 2]);
	});

	it('throws the last 5xx once the waits run out, and a 4xx at once', async () => {
		waited.length = 0;
		await expect(retrying(flaky([500, 500, 500]).get, [1, 2], wait)('/logs')).rejects.toThrow('/logs: HTTP 500');
		expect(waited).toEqual([1, 2]);
		const forbidden = flaky([403]);
		await expect(retrying(forbidden.get, [1, 2], wait)('/jobs')).rejects.toThrow('/jobs: HTTP 403');
		expect(forbidden.calls()).toBe(1);
	});
});

describe('serviceClient', () => {
	it("asks the monitoring service as the key with this machine's install id, and throws a 4xx as an HttpError with its status, unretried", async () => {
		const home = mkdtempSync(join(tmpdir(), 'devkit-install-id-'));
		mkdirSync(join(home, 'hadoku'));
		writeFileSync(join(home, 'hadoku', 'install-id'), '0123456789abcdef0123456789abcdef\n');
		vi.stubEnv('XDG_CONFIG_HOME', home);
		resetInstallHeaders();
		try {
			const asked: [string, string | null, string | null][] = [];
			const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
				const headers = new Headers(init?.headers);
				asked.push([String(url), headers.get('X-User-Key'), headers.get('X-Hadoku-Install')]);
				return String(url).endsWith('/ok') ? new Response('{"a":1}') : new Response('no', { status: 403 });
			}) as typeof globalThis.fetch;
			const get = serviceClient({ fetch }, 'the-key');
			expect(await get('/ok')).toEqual({ a: 1 });
			await expect(get('/denied')).rejects.toMatchObject({ status: 403 });
			expect(asked).toEqual([
				['https://hadoku.me/health/api/ok', 'the-key', '0123456789abcdef0123456789abcdef'],
				['https://hadoku.me/health/api/denied', 'the-key', '0123456789abcdef0123456789abcdef'],
			]);
		} finally {
			vi.unstubAllEnvs();
			resetInstallHeaders();
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe('eventContext', () => {
	it('reads a context the store sent parsed, or as its JSON text', () => {
		const base: Event = { timestamp: at('01:00'), level: 'info', event: 'x' };
		expect(eventContext({ ...base, context: { userId: 'u1' } })).toEqual({ userId: 'u1' });
		expect(eventContext({ ...base, context_json: '{"userId":"u2"}' })).toEqual({ userId: 'u2' });
		expect(eventContext(base)).toEqual({});
	});
});

describe('backup', () => {
	const now = new Date('2026-11-06T18:00:00Z');
	/** monitoring-api's job log answering `rows` to every ask. */
	const jobs = (rows: { timestamp: string }[]): { get: Get; asked: string[] } => {
		const asked: string[] = [];
		return { asked, get: async (path) => (asked.push(path), { jobs: rows, total: rows.length, hasMore: false }) };
	};

	it("asks for the job's newest succeeded run in the last 36 h, and a fresh row needs no look", async () => {
		const { get, asked } = jobs([{ timestamp: '2026-11-06T12:02:35.538Z' }]);
		const b = await latestBackup(get, now, APP.backupJob);
		expect(asked).toEqual(['/jobs?job_name=cardtable%3Astate-backup&state=succeeded&since=2026-11-05T06:00:00.000Z&limit=1']);
		expect(b).toEqual({ at: '2026-11-06T12:02:35.538Z', ageHours: 5, stale: false, error: null });
		const s = summarise(APP, [], [], '198.51.100.*', at('00:00'), b);
		expect(alertLine(s)).toBeNull();
		expect(render(s)).toContain('## Backup: last succeeded 2026-11-06 12:02:35 (5h)');
		expect(digest(s)).toContain('**Backup:** last succeeded 2026-11-06 12:02:35 (5h)');
	});

	it('exits 2 when no run succeeded in the window, and says so in the report and the digest', async () => {
		const s = summarise(APP, [], [], '198.51.100.*', at('00:00'), await latestBackup(jobs([]).get, now, APP.backupJob));
		expect(alertLine(s)).toBe('ALERT: 0 gate breach(es), 0 seal-refused, 0 critical event(s), backup stale');
		expect(render(s)).toContain('## Backup: no succeeded cardtable:state-backup in 36h (STALE)');
		expect(digest(s)).toContain('**Backup:** no succeeded cardtable:state-backup in 36h (STALE) ⚠️');
	});

	it('exits 2 with the error when the job log cannot be read, never passing silently', async () => {
		const get: Get = async (path) => {
			throw new Error(`${path.split('?')[0]}: HTTP 403`);
		};
		const b = await latestBackup(get, now, APP.backupJob);
		expect(b).toEqual({ at: null, ageHours: null, stale: true, error: '/jobs: HTTP 403' });
		const s = summarise(APP, [], [], '198.51.100.*', at('00:00'), b);
		expect(alertLine(s)).toBe('ALERT: 0 gate breach(es), 0 seal-refused, 0 critical event(s), backup unreadable (/jobs: HTTP 403)');
		expect(render(s)).toContain('## Backup: job log unreadable: /jobs: HTTP 403');
	});
});

describe('serviceKey', () => {
	it('reads CARDTABLE_TELEMETRY_KEY_FILE without looking at the working directory', async () => {
		const { mkdtempSync, writeFileSync } = await import('node:fs');
		const { tmpdir } = await import('node:os');
		const { join } = await import('node:path');
		const { serviceKey } = await import('./watch.ts');
		const file = join(mkdtempSync(join(tmpdir(), 'watch-key-')), '.devvault.local.json');
		writeFileSync(file, JSON.stringify({ key: 'from-file' }));
		expect(serviceKey('CARDTABLE', { CARDTABLE_TELEMETRY_KEY_FILE: file })).toBe('from-file');
		expect(serviceKey('CARDTABLE', { CARDTABLE_TELEMETRY_KEY: 'value-wins', CARDTABLE_TELEMETRY_KEY_FILE: file })).toBe('value-wins');
		writeFileSync(file, '{}');
		expect(() => serviceKey('CARDTABLE', { CARDTABLE_TELEMETRY_KEY_FILE: file })).toThrow(/no "key" field/);
	});
});

describe('another app', () => {
	const FAKE: WatchApp = { name: 'fakeapp', envPrefix: 'FAKEAPP', service: 'fakeapp', path: '/fakeapp', backupJob: 'fakeapp:state-backup' };

	it("splits sites by its own path and names itself, never cardtable's", () => {
		const s = summarise(FAKE, [row(at('01:00'), '/fakeapp/api/x'), row(at('01:01'), '/fakeapp-ppe/api/x', { status: 503 })], [], '198.51.100.*', at('00:00'));
		expect(Object.keys(s.sites)).toEqual(['prod', 'ppe']);
		expect(s.incidents.map((i) => i.site)).toEqual(['ppe']);
		expect(s.incidents[0].what).toBe('edge 503');
		expect(render(s)).toMatch(/^fakeapp telemetry since/);
		expect(digest(s)).toMatch(/^\*\*fakeapp watch\*\*/);
	});

	it('asks for no battletest when the config names none', async () => {
		const asked: string[] = [];
		expect(await battletestRuns(async (p) => (asked.push(p), {}), at('00:00'), undefined)).toEqual({ runs: [], error: null });
		expect(asked).toEqual([]);
	});

	it('runs end to end from its config with a stubbed fetch: its path, its service, its backup job, its key', async () => {
		const { mkdtempSync } = await import('node:fs');
		const { tmpdir } = await import('node:os');
		const { join } = await import('node:path');
		const { fixtureConfig, writeConfig } = await import('../config.testing.ts');
		const { main } = await import('./watch.ts');
		const root = mkdtempSync(join(tmpdir(), 'watch-app-'));
		writeConfig(root, fixtureConfig(join(root, 'state'), { appId: 'fakeapp', envPrefix: 'FAKEAPP', telemetry: { service: 'fakeapp', path: '/fakeapp', keyFile: 'key.json', backupJob: 'fakeapp:state-backup' } }));
		const asked: string[] = [];
		const keys = new Set<string>();
		const stub = (async (url: string | URL | Request, init?: RequestInit) => {
			const u = String(url);
			asked.push(u.replace('https://hadoku.me/health/api', ''));
			keys.add(new Headers(init?.headers).get('X-User-Key') ?? '');
			const body = u.includes('/logs/query')
				? { logs: [{ id: 'r1', ...row(at('01:00'), '/fakeapp/api/rooms') }], hasMore: false }
				: u.includes('/service-events')
					? { events: [], hasMore: false }
					: { jobs: [{ timestamp: '2026-11-04T10:00:00.000Z' }] };
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof fetch;
		const out: string[] = [];
		const code = await main(['--hours', '12', '--own-ip', '198.51.100.*'], root, {
			fetch: stub,
			env: { FAKEAPP_TELEMETRY_KEY: 'fake-key', CARDTABLE_TELEMETRY_KEY: 'wrong-app-key' },
			now: () => new Date('2026-11-04T12:00:00.000Z'),
			print: (l) => out.push(l),
			printError: (l) => out.push(l),
		});
		expect(code).toBe(0);
		expect(keys).toEqual(new Set(['fake-key']));
		expect(asked).toEqual([
			'/logs/query?path=/fakeapp&since=2026-11-04T00:00:00.000Z&limit=1000&offset=0',
			'/service-events?service=fakeapp&since=2026-11-04T00:00:00.000Z&limit=1000&offset=0',
			'/jobs?job_name=fakeapp%3Astate-backup&state=succeeded&since=2026-11-03T00:00:00.000Z&limit=1',
			'/service-events?service=fakeapp&event=frames&since=2026-10-28T00:00:00.000Z&limit=1000&offset=0',
			'/service-events?service=monitoring-api&event=alert.heartbeat.outage&since=2026-11-03T23:50:00.000Z&limit=1000&offset=0',
		]);
		expect(out.join('\n')).toContain('fakeapp telemetry since 2026-11-04T00:00:00.000Z: 1 edge rows, 0 server events');
		expect(out.join('\n')).toContain('## prod: 1 requests');
	});

	it('reads from --since when it is given, whatever --hours says', async () => {
		const { fixtureConfig, writeConfig } = await import('../config.testing.ts');
		const { main } = await import('./watch.ts');
		const root = mkdtempSync(join(tmpdir(), 'watch-since-'));
		writeConfig(root, fixtureConfig(join(root, 'state'), { appId: 'fakeapp', envPrefix: 'FAKEAPP', telemetry: { service: 'fakeapp', path: '/fakeapp', keyFile: 'key.json', backupJob: 'fakeapp:state-backup' } }));
		const asked: string[] = [];
		const stub = (async (url: string | URL | Request) => {
			asked.push(String(url).replace('https://hadoku.me/health/api', ''));
			return new Response(JSON.stringify(String(url).includes('/jobs') ? { jobs: [{ timestamp: '2026-11-04T10:00:00.000Z' }] } : { logs: [], events: [], hasMore: false }), { status: 200 });
		}) as typeof fetch;
		const out: string[] = [];
		await main(['--hours', '168', '--since', '2026-10-21T14:00:00Z', '--own-ip', '198.51.100.*'], root, {
			fetch: stub,
			env: { FAKEAPP_TELEMETRY_KEY: 'fake-key' },
			now: () => new Date('2026-11-04T12:00:00.000Z'),
			print: (l) => out.push(l),
			printError: (l) => out.push(l),
		});
		expect(asked[0]).toBe('/logs/query?path=/fakeapp&since=2026-10-21T14:00:00.000Z&limit=1000&offset=0');
		expect(out.join('\n')).toMatch(/^fakeapp telemetry since 2026-10-21T14:00:00.000Z/);
	});

	it('posts to Discord with --post only when the run exits 2', async () => {
		const { fixtureConfig, writeConfig } = await import('../config.testing.ts');
		const { main } = await import('./watch.ts');
		const root = mkdtempSync(join(tmpdir(), 'watch-post-'));
		writeConfig(
			root,
			fixtureConfig(join(root, 'state'), {
				appId: 'fakeapp',
				envPrefix: 'FAKEAPP',
				telemetry: { service: 'fakeapp', path: '/fakeapp', keyFile: 'key.json', backupJob: 'fakeapp:state-backup', discordWebhookSecret: 'FAKEAPP_HOOK' },
			}),
		);
		const run = async (status: number) => {
			const posted: string[] = [];
			const stub = (async (url: string | URL | Request, init?: RequestInit) => {
				const u = String(url);
				if (u === 'https://discord.invalid/hook') {
					posted.push(JSON.parse(String((init?.body as FormData).get('payload_json'))).content as string);
					return new Response(null, { status: 204 });
				}
				const body = u.includes('/logs/query')
					? { logs: Array.from({ length: OUTAGE_5XX }, (_, i) => ({ id: `r${i}`, ...row(at('01:00'), '/fakeapp/api/rooms', { status }) })), hasMore: false }
					: u.includes('/service-events')
						? { events: [], hasMore: false }
						: { jobs: [{ timestamp: '2026-11-04T10:00:00.000Z' }] };
				return new Response(JSON.stringify(body), { status: 200 });
			}) as typeof fetch;
			const code = await main(['--hours', '168', '--own-ip', '198.51.100.*', '--post'], root, {
				fetch: stub,
				env: { FAKEAPP_TELEMETRY_KEY: 'fake-key', FAKEAPP_HOOK: 'https://discord.invalid/hook' },
				now: () => new Date('2026-11-04T12:00:00.000Z'),
				print: () => undefined,
				printError: (l) => posted.push(l),
			});
			return { code, posted };
		};
		expect(await run(200)).toEqual({ code: 0, posted: [] });
		const outage = await run(530);
		expect(outage.code).toBe(2);
		expect(outage.posted).toHaveLength(1);
		expect(outage.posted[0]).toContain(`🚨 **0 gate breach(es), 0 seal-refused, 0 critical event(s), ${OUTAGE_5XX} edge 5xx on prod** — see the report`);
	});
});
