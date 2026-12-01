/**
 * `/api/events` (`./events.ts`) over a real lobby on a temp dir: an event's room is made at
 * once with every setting the form chose and the organizer as its leader, is read live (a change
 * in the room shows on the calendar), survives the lobby's stale filter and idle sweep until its
 * event, moves with a reschedule and closes with a cancel; only the organizer may change one.
 * Attached forms go through a stand-in for Rally's summary endpoint.
 */

import express from 'express';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { identityFromHeaders } from '@hadoku/game-server/room/identity';
import { standInArchivebot, type StandInArchivebot } from '@hadoku/game-server/room/archivebot-events.testing';
import { AttachedFormSchema, EventListSchema, EventViewSchema, FormListSchema, rallyCreateUrl, rallyFormIdOf, rallyReturnOf } from '@hadoku/shared';

const EDGE_SECRET = 'test-edge-auth-secret';
const ARCHIVEBOT_SECRET = 'test-archivebot-secret';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

let eventsHttp: typeof import('./events.ts');
let eventsStore: typeof import('@hadoku/game-server/room/events');
let lobbyMod: typeof import('../room/lobby.ts');
let constantsMod: typeof import('@hadoku/game-server/room/constants');
let edgeMod: typeof import('@hadoku/game-server/edge-auth');
let discordMod: typeof import('@hadoku/game-server/room/discord-events');
let eventDiscordMod: typeof import('./event-discord.ts');
let peopleMod: typeof import('@hadoku/game-server/people');

beforeAll(async () => {
	process.env.EDGE_AUTH_SECRET = EDGE_SECRET;
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
	vi.resetModules();
	eventsHttp = await import('./events.ts');
	eventsStore = await import('@hadoku/game-server/room/events');
	lobbyMod = await import('../room/lobby.ts');
	constantsMod = await import('@hadoku/game-server/room/constants');
	edgeMod = await import('@hadoku/game-server/edge-auth');
	discordMod = await import('@hadoku/game-server/room/discord-events');
	eventDiscordMod = await import('./event-discord.ts');
	peopleMod = await import('@hadoku/game-server/people');
});

const dirs: string[] = [];
const servers: HttpServer[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});
afterAll(async () => {
	// The stores write after a route answers, so a write can land while its directory is being removed.
	await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

/** Two draft pools: the harness's `checkPlan` refuses any round naming the cube `refuse`, and passes the rest. */
const PLAN = { rounds: [{ kind: 'cube', cubeId: 'vintage' }, { kind: 'cube', cubeId: 'vintage' }, { kind: 'cube', cubeId: 'vintage' }] };
const REFUSED_PLAN = { rounds: [{ kind: 'cube', cubeId: 'refuse' }, { kind: 'cube', cubeId: 'refuse' }, { kind: 'cube', cubeId: 'refuse' }] };

/** Rally's summary endpoint as a table of forms by id; `status` stands for what Rally answers instead. */
type RallyRow = { status: 401 | 404 | 500 } | { status: 200; form: Record<string, unknown> };
function rallyForm(id: string, over: Record<string, unknown> = {}): RallyRow {
	return {
		status: 200,
		form: { id, title: `Form ${id}`, status: 'open', closesAt: null, url: `https://hadoku.me/rally?e=${id}`, createdBy: 'Mika', schema: { name: 'event-signup', version: 1 }, ...over },
	};
}

async function openApp(clock: { now: number }, rally: Record<string, RallyRow> = {}, opts: { people?: Record<string, string>; lookup?: import('@hadoku/game-server/people').People; events?: unknown; archivebot?: StandInArchivebot; here?: Map<string, Set<string>> } = {}) {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-events-test-'));
	dirs.push(dir);
	if (opts.events !== undefined) await writeFile(join(dir, 'events.json'), JSON.stringify(opts.events));
	const names = opts.people ?? {};
	const people = opts.lookup ?? {
		resolve: async (ids: readonly string[]) => new Map(ids.flatMap((id) => (names[id] === undefined ? [] : [[id, { name: names[id]!, sprite: null, look: undefined }] as const]))),
		peek: () => undefined,
	};
	const now = (): number => clock.now;
	const log = (): void => {};
	const lobby = await lobbyMod.openLobby({ dir: join(dir, 'rooms'), log, now, defaultFormat: 'unavailable' });
	const events = await eventsStore.openEvents(join(dir, 'events.json'), log, now);
	const closed: string[] = [];
	const rallyCalls: { url: string; key: string | null }[] = [];
	const fetchRally = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = String(input);
		rallyCalls.push({ url, key: new Headers(init?.headers).get('x-user-key') });
		const id = /\/forms\/([^/]+)\/summary$/.exec(url)?.[1] ?? '';
		const row = rally[decodeURIComponent(id)] ?? { status: 404 };
		return row.status === 200 ? Response.json({ success: true, data: row.form }) : Response.json({ success: false }, { status: row.status });
	};
	const discord =
		opts.archivebot === undefined
			? undefined
			: discordMod.discordEvents({
					service: 'cardtable',
					secret: ARCHIVEBOT_SECRET,
					archivebotUrl: opts.archivebot.url,
					events,
					shape: eventDiscordMod.eventDiscordShape({ lobby, people, appUrl: 'https://hadoku.me/cardtable' }),
					log,
					now,
				});
	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	api.use(express.json());
	eventsHttp.attachEvents(api, {
		events,
		lobby,
		now,
		closed: (roomId) => closed.push(roomId),
		checkPlan: async (plan) => (plan.rounds.some((r) => r.kind === 'cube' && r.cubeId === 'refuse') ? { ok: false, unplayable: ['Black Lotus'], missingText: [] } : { ok: true, cards: 540 }),
		rally: { serviceKey: 'svc-key', fetch: fetchRally },
		people,
		log,
		here: (roomId) => opts.here?.get(roomId) ?? new Set(),
		...(discord === undefined ? {} : { discord }),
	});
	app.use('/api', api);
	const server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	servers.push(server);
	const { port } = server.address() as AddressInfo;
	return { base: `http://127.0.0.1:${port}/api`, lobby, closed, rallyCalls, discord, file: join(dir, 'events.json') };
}

function headersFor(user: string): Record<string, string> {
	return {
		'content-type': 'application/json',
		'x-edge-auth': EDGE_SECRET,
		'x-hadoku-tier': 'friend',
		'x-user-id': `user-${user}`,
		'x-user-name': `user-${user}`,
		'x-user-key': `friend-key-${user}`,
	};
}

const call = async (base: string, user: string, method: string, path: string, body?: unknown) => {
	const res = await fetch(`${base}${path}`, { method, headers: headersFor(user), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	return { status: res.status, body: (await res.json()) as unknown };
};

const tournament = (title: string, startsAt: string, room: Record<string, unknown> = {}) => ({ title, startsAt, room });

describe('/api/events', () => {
	it('a constructed tournament makes its room at once with every setting the form chose, led by the organizer; Classic on Free pick’s pool is Free play', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby } = await openApp(clock);
		const startsAt = new Date(clock.now + 2 * DAY).toISOString();
		const made = await call(base, 'alice', 'POST', '/events', tournament('Pauper cup', startsAt, {
			gameType: 'constructed-1v1',
			mode: 'classic',
			format: 'free',
			settings: { tournamentDecks: 'per-round', clock: 'on', handSmoothing: false },
		}));
		expect(made.status).toBe(201);
		const event = EventViewSchema.parse(made.body);
		expect(event).toMatchObject({ kind: 'constructed-tournament', title: 'Pauper cup', startsAt, organizer: 'user-alice', mine: true });
		const room = lobby.get(event.roomId!);
		expect(room).toMatchObject({
			name: 'Pauper cup',
			gameType: 'constructed-1v1',
			game: { mode: 'freeplay', format: 'free' },
			scheduledFor: startsAt,
			settings: { tournament: true, tournamentDecks: 'per-round', clock: 'on', handSmoothing: false },
		});
		expect(room?.members.map((m) => m.name)).toEqual(['user-alice']);
		expect(event.room).toMatchObject({ gameType: 'constructed-1v1', mode: 'freeplay', format: 'free', settings: { tournament: true, clock: 'on' }, locked: false });
		expect(event.signups).toEqual([{ id: identityFromHeaders(headersFor('alice'), 'unused'), name: 'user-alice', inRoom: false, you: true }]);

		const seen = EventListSchema.parse((await call(base, 'bob', 'GET', '/events')).body);
		expect(seen.events.map((e) => [e.title, e.mine])).toEqual([['Pauper cup', false]]);
	});

	it('a draft tournament checks its pool first and sets it, with its pick timer; a refused pool makes no room', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby } = await openApp(clock);
		const startsAt = new Date(clock.now + DAY).toISOString();
		const made = await call(base, 'alice', 'POST', '/events', tournament('Saturday cube', startsAt, { gameType: 'draft', plan: PLAN, settings: { pickTimer: { on: true, speed: 2 } } }));
		expect(made.status).toBe(201);
		const event = EventViewSchema.parse(made.body);
		expect(event.kind).toBe('draft-pod');
		expect(lobby.get(event.roomId!)).toMatchObject({ gameType: 'draft', settings: { pickTimer: { on: true, speed: 2 } }, game: { pod: { plan: PLAN, verdict: { ok: true } } } });
		expect(event.room).toMatchObject({ gameType: 'draft', phase: 'lobby', settings: { pickTimer: { on: true, speed: 2 } } });
		// The calendar names a draft by its plan, never by the constructed format its room still holds.
		const listed = EventListSchema.parse((await call(base, 'alice', 'GET', '/events')).body).events[0]!.room!;
		expect([listed.format, listed.pool]).toEqual(['', 'vintage']);

		const refused = await call(base, 'alice', 'POST', '/events', tournament('Bad cube', startsAt, { gameType: 'draft', plan: REFUSED_PLAN }));
		expect(refused.status).toBe(409);
		expect(refused.body).toMatchObject({ verdict: { ok: false, unplayable: ['Black Lotus'] } });
		expect(lobby.list()).toHaveLength(1);
	});

	it('refuses a format on a draft room, a plan on a constructed one, a bad setting, a start in the past', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby } = await openApp(clock);
		const startsAt = new Date(clock.now + HOUR).toISOString();
		const status = async (body: unknown) => (await call(base, 'alice', 'POST', '/events', body)).status;
		expect(await status(tournament('x', startsAt, { gameType: 'draft', format: 'free' }))).toBe(400);
		expect(await status(tournament('x', startsAt, { gameType: 'constructed-1v1', plan: PLAN }))).toBe(400);
		expect(await status(tournament('x', startsAt, { settings: { clock: 'sometimes' } }))).toBe(400);
		expect(await status(tournament('x', startsAt, { settings: { tournament: false } }))).toBe(400);
		expect(await status(tournament('x', new Date(clock.now - HOUR).toISOString()))).toBe(400);
		expect(await status({ kind: 'casual', title: 'x', startsAt })).toBe(400);
		expect(lobby.list()).toEqual([]);
	});

	it('the room is the source of truth: a change made in the room shows through GET /api/events at once', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby } = await openApp(clock);
		const event = EventViewSchema.parse((await call(base, 'alice', 'POST', '/events', tournament('Cup', new Date(clock.now + DAY).toISOString(), { gameType: 'constructed-1v1', mode: 'classic' }))).body);
		const leader = lobby.get(event.roomId!)!.leader;
		const listed = async () => EventListSchema.parse((await call(base, 'bob', 'GET', '/events')).body).events[0];

		expect(lobby.setSettings(event.roomId!, leader, { clock: 'off', tournamentDecks: 'per-round' }).ok).toBe(true);
		expect(lobby.setMode(event.roomId!, leader, { mode: 'random', modeOptions: { pool: 'modern' } }).ok).toBe(true);
		expect(await listed()).toMatchObject({ kind: 'constructed-tournament', room: { mode: 'random', settings: { clock: 'off', tournamentDecks: 'per-round' } } });

		expect(lobby.setSettings(event.roomId!, leader, { tournament: false }).ok).toBe(true);
		expect((await listed())?.kind).toBe('room');
		expect(lobby.setGameType(event.roomId!, leader, 'draft').ok).toBe(true);
		expect(await listed()).toMatchObject({ kind: 'draft-pod', room: { gameType: 'draft', mode: null } });

		expect(await listed()).toMatchObject({ mine: false, joined: false });
		expect(lobby.join(event.roomId!, { id: identityFromHeaders(headersFor('bob'), 'unused'), name: 'user-bob', userId: 'uid-user-bob' }).ok).toBe(true);
		expect(await listed()).toMatchObject({ mine: false, joined: true });
		expect((await listed())?.signups.map((p) => p.name)).toEqual(['user-alice', 'user-bob']);
	});

	it('lists soonest first and drops an event six hours after it starts', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base } = await openApp(clock);
		for (const [title, at] of [['Later', 3 * DAY], ['Sooner', DAY], ['Middle', 2 * DAY]] as const) {
			await call(base, 'alice', 'POST', '/events', tournament(title, new Date(clock.now + at).toISOString()));
		}
		const titles = async () => EventListSchema.parse((await call(base, 'bob', 'GET', '/events')).body).events.map((e) => e.title);
		expect(await titles()).toEqual(['Sooner', 'Middle', 'Later']);
		clock.now += DAY + 7 * HOUR;
		expect(await titles()).toEqual(['Middle', 'Later']);
	});

	it('the room is offered and kept until its event, however long nobody touches it', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby } = await openApp(clock);
		const event = EventViewSchema.parse((await call(base, 'alice', 'POST', '/events', tournament('Friday', new Date(clock.now + 3 * DAY).toISOString(), { gameType: 'draft' }))).body);
		clock.now += 2 * DAY;
		expect(lobby.sweep()).toEqual([]);
		expect(lobby.offered().map((r) => r.id)).toEqual([event.roomId]);
		clock.now += DAY + constantsMod.ROOM_STALE_MS + 1;
		expect(lobby.offered()).toEqual([]);
		clock.now += lobbyMod.ROOM_IDLE_MS;
		expect(lobby.sweep()).toEqual([event.roomId]);
	});

	it('only the organizer moves or cancels; a reschedule moves the room, a cancel closes it; the title is the room’s', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby, closed } = await openApp(clock);
		const event = EventViewSchema.parse((await call(base, 'alice', 'POST', '/events', tournament('Pod', new Date(clock.now + DAY).toISOString(), { gameType: 'draft' }))).body);
		const later = new Date(clock.now + 2 * DAY).toISOString();

		expect((await call(base, 'bob', 'PATCH', `/events/${event.id}`, { startsAt: later })).status).toBe(403);
		expect((await call(base, 'bob', 'DELETE', `/events/${event.id}`)).status).toBe(403);
		expect((await call(base, 'alice', 'PATCH', '/events/e-nope', { startsAt: later })).status).toBe(404);
		expect((await call(base, 'alice', 'PATCH', `/events/${event.id}`, {})).status).toBe(400);
		expect((await call(base, 'alice', 'PATCH', `/events/${event.id}`, { title: 'Pod night', startsAt: later })).status).toBe(400);

		const moved = await call(base, 'alice', 'PATCH', `/events/${event.id}`, { title: 'Pod', startsAt: later });
		expect(EventViewSchema.parse(moved.body)).toMatchObject({ title: 'Pod', startsAt: later });
		expect(lobby.get(event.roomId!)?.scheduledFor).toBe(later);

		expect((await call(base, 'alice', 'DELETE', `/events/${event.id}`)).status).toBe(200);
		expect(lobby.get(event.roomId!)).toBeUndefined();
		expect(closed).toEqual([event.roomId]);
		expect(EventListSchema.parse((await call(base, 'alice', 'GET', '/events')).body).events).toEqual([]);
	});

	it('an event whose room was closed is no longer listed', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby } = await openApp(clock);
		const event = EventViewSchema.parse((await call(base, 'alice', 'POST', '/events', tournament('Pod', new Date(clock.now + DAY).toISOString(), { gameType: 'draft' }))).body);
		const alice = lobby.get(event.roomId!)!.leader;
		expect(lobby.close(event.roomId!, alice).ok).toBe(true);
		expect(EventListSchema.parse((await call(base, 'alice', 'GET', '/events')).body).events).toEqual([]);
	});
});

describe('the Discord server mirrors /api/events', () => {
	const bots: StandInArchivebot[] = [];
	afterEach(async () => {
		await Promise.all(bots.splice(0).map((b) => b.close()));
	});
	const open = async (clock: { now: number }) => {
		const bot = await standInArchivebot(ARCHIVEBOT_SECRET, () => clock.now);
		bots.push(bot);
		return { bot, ...(await openApp(clock, {}, { people: { 'user-alice': 'Alice' }, archivebot: bot })) };
	};

	it('making, moving and cancelling an event each reach the Discord event, which reads as the room and links to it', async () => {
		const clock = { now: Date.UTC(2026, 10, 17, 12) };
		const { base, bot } = await open(clock);
		const startsAt = new Date(clock.now + 2 * DAY).toISOString();
		const made = await call(base, 'alice', 'POST', '/events', tournament('Friday cube', startsAt, { gameType: 'draft' }));
		expect(made.status).toBe(201);
		const event = EventViewSchema.parse(made.body);
		await vi.waitFor(() => expect(bot.live()).toHaveLength(1));
		expect(bot.live()[0]).toMatchObject({
			name: 'Friday cube',
			startTime: startsAt,
			// The same pool line the calendar shows ("Bloomburrow · Set-cube"): here the default cube's.
			description: `Draft · ${event.room!.pool!}, organized by Alice.\nhttps://hadoku.me/cardtable/room/${event.roomId}`,
			location: `hadoku.me/cardtable/room/${event.roomId}`,
			sourceKey: `cardtable-event-${event.id}`,
		});

		const later = new Date(clock.now + 3 * DAY).toISOString();
		expect((await call(base, 'alice', 'PATCH', `/events/${event.id}`, { startsAt: later })).status).toBe(200);
		await vi.waitFor(() => expect(bot.live()).toMatchObject([{ startTime: later }]));

		expect((await call(base, 'alice', 'DELETE', `/events/${event.id}`)).status).toBe(200);
		await vi.waitFor(() => expect(bot.live()).toEqual([]));
		expect(bot.made).toHaveLength(1);
	});

	it('an event whose room has a password stays off Discord', async () => {
		const clock = { now: Date.UTC(2026, 10, 17, 12) };
		const { base, bot, discord } = await open(clock);
		const made = await call(base, 'alice', 'POST', '/events', tournament('Secret league', new Date(clock.now + DAY).toISOString(), { gameType: 'draft', password: 'hush' }));
		expect(made.status).toBe(201);
		await discord?.sweep();
		expect(bot.paths).toEqual([]);
	});
});

describe('/api/events/forms', () => {
	it('attaches an event-signup@1 form checked through Rally with our service key, once', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, rallyCalls } = await openApp(clock, { abc123: rallyForm('abc123', { closesAt: '2026-12-01T00:00:00.000Z' }) });
		const made = await call(base, 'alice', 'POST', '/events/forms', { formId: 'abc123' });
		expect(made.status).toBe(201);
		expect(AttachedFormSchema.parse(made.body)).toMatchObject({ id: 'abc123', title: 'Form abc123', status: 'open', url: 'https://hadoku.me/rally?e=abc123', attachedBy: 'user-alice', mine: true });
		expect(rallyCalls[0]).toEqual({ url: 'https://hadoku.me/rally/api/forms/abc123/summary', key: 'svc-key' });
		expect((await call(base, 'alice', 'POST', '/events/forms', { formId: 'abc123' })).status).toBe(200);

		const listed = FormListSchema.parse((await call(base, 'bob', 'GET', '/events/forms')).body);
		expect(listed.forms.map((f) => [f.id, f.mine, f.closesAt])).toEqual([['abc123', false, '2026-12-01T00:00:00.000Z']]);
	});

	it('accepts only event-signup@1, answers 404 for a form Rally does not know and 502 when Rally refuses us', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base } = await openApp(clock, {
			custom: rallyForm('custom', { schema: { name: 'custom', version: 1 } }),
			v2: rallyForm('v2', { schema: { name: 'event-signup', version: 2 } }),
			locked: { status: 401 },
			down: { status: 500 },
		});
		const attach = async (formId: unknown) => (await call(base, 'alice', 'POST', '/events/forms', { formId })).status;
		expect(await attach('custom')).toBe(400);
		expect(await attach('v2')).toBe(400);
		expect(await attach('nope')).toBe(404);
		expect(await attach('locked')).toBe(502);
		expect(await attach('down')).toBe(502);
		expect(await attach('bad id!')).toBe(400);
		expect(FormListSchema.parse((await call(base, 'alice', 'GET', '/events/forms')).body).forms).toEqual([]);
	});

	it('lists the forms Rally says are open, a closed one only to its attacher, and only the attacher detaches one', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const rally: Record<string, RallyRow> = { a: rallyForm('a', { closesAt: '2026-11-05T00:00:00.000Z' }), b: rallyForm('b', { closesAt: '2026-11-02T00:00:00.000Z' }), c: rallyForm('c') };
		const { base } = await openApp(clock, rally);
		for (const formId of ['a', 'b', 'c']) expect((await call(base, 'alice', 'POST', '/events/forms', { formId })).status).toBe(201);
		const ids = async () => FormListSchema.parse((await call(base, 'bob', 'GET', '/events/forms')).body).forms.map((f) => f.id);
		expect(await ids()).toEqual(['b', 'a', 'c']);

		// An expired answer is the poll's at once while Rally is read behind it; the next poll has Rally's word.
		rally.a = rallyForm('a', { status: 'closed' });
		rally.c = { status: 404 };
		clock.now += 10 * 60_000;
		expect(await ids()).toEqual(['b', 'a', 'c']);
		await vi.waitFor(async () => expect(await ids()).toEqual(['b']));
		const mine = async () => FormListSchema.parse((await call(base, 'alice', 'GET', '/events/forms')).body).forms.map((f) => [f.id, f.status]);
		expect(await mine()).toEqual([
			['b', 'open'],
			['a', 'closed'],
		]);

		expect((await call(base, 'bob', 'DELETE', '/events/forms/b')).status).toBe(403);
		expect((await call(base, 'alice', 'DELETE', '/events/forms/zzz')).status).toBe(404);
		expect((await call(base, 'alice', 'DELETE', '/events/forms/b')).status).toBe(200);
		expect(await ids()).toEqual([]);
		expect(await mine()).toEqual([['a', 'closed']]);
	});

	it('reads Rally once per form however many poll at once, and an outage costs one read per form every 30 s', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const rally: Record<string, RallyRow> = { a: rallyForm('a') };
		const { base, rallyCalls } = await openApp(clock, rally);
		expect((await call(base, 'alice', 'POST', '/events/forms', { formId: 'a' })).status).toBe(201);
		const ids = async (user: string) => FormListSchema.parse((await call(base, user, 'GET', '/events/forms')).body).forms.map((f) => f.id);
		rally.a = { status: 500 };
		clock.now += 10 * 60_000;
		const before = rallyCalls.length;
		expect(await Promise.all(['bob', 'carol', 'dave'].map(ids))).toEqual([['a'], ['a'], ['a']]);
		await vi.waitFor(() => expect(rallyCalls).toHaveLength(before + 1));
		// Rally refused: the last answer it gave stands, and nobody reads again for 30 s.
		expect(await ids('bob')).toEqual(['a']);
		clock.now += 29_000;
		expect(await ids('bob')).toEqual(['a']);
		expect(rallyCalls).toHaveLength(before + 1);
		clock.now += 2_000;
		await ids('bob');
		await vi.waitFor(() => expect(rallyCalls).toHaveLength(before + 2));
	});
});

describe('an event made from a Rally form', () => {
	const START = '2026-11-29T22:30:00.000Z';
	const AVAILABILITY = {
		lengthMin: 180,
		starts: [
			{ at: '2026-11-29T21:30:00.000Z', free: 2 },
			{ at: START, free: 8 },
		],
		best: [{ at: START, endsAt: '2026-11-30T01:30:00.000Z', free: 8, pick: 'preset-blb' }],
	};

	it('an attached form lists its best windows and the pick for each, and never every start', async () => {
		const clock = { now: Date.UTC(2026, 10, 10, 12) };
		const { base } = await openApp(clock, { poll: rallyForm('poll', { availability: AVAILABILITY }), plain: rallyForm('plain') });
		await call(base, 'alice', 'POST', '/events/forms', { formId: 'poll' });
		await call(base, 'alice', 'POST', '/events/forms', { formId: 'plain' });
		const listed = (await call(base, 'bob', 'GET', '/events/forms')).body as { forms: Record<string, unknown>[] };
		const byId = Object.fromEntries(listed.forms.map((f) => [f.id, f]));
		expect(byId.poll!.windows).toEqual(AVAILABILITY.best);
		expect(byId.poll!.availability).toBeUndefined();
		expect(byId.plain!.windows).toEqual([]);
	});

	it('signs up everyone who submitted its form and everyone in its room, once each by account, read live', async () => {
		const clock = { now: Date.UTC(2026, 10, 10, 12) };
		const respondents = [
			{ name: 'Ada', userId: null },
			{ name: 'Bobby', userId: 'uid-user-bob' },
			{ name: 'Cy', userId: 'user-cy' },
			{ name: 'Cy again', userId: 'user-cy' },
		];
		const rally: Record<string, RallyRow> = { poll: rallyForm('poll', { availability: AVAILABILITY, respondents }) };
		const here = new Map<string, Set<string>>();
		const { base, lobby } = await openApp(clock, rally, { people: { 'user-cy': 'Cyrus', 'user-alice': 'Alice' }, here });
		const made = await call(base, 'alice', 'POST', '/events', { ...tournament('Draft Major', START, { gameType: 'draft' }), formId: 'poll' });
		expect(made.status).toBe(201);
		const event = EventViewSchema.parse(made.body);
		await call(base, 'alice', 'POST', '/events', tournament('No form', START, { gameType: 'draft' }));
		// Bob, who answered the form as "Bobby", joins the room: he is listed once, as the room has him.
		expect(lobby.join(event.roomId!, { id: identityFromHeaders(headersFor('bob'), 'unused'), name: 'user-bob', userId: 'uid-user-bob' }).ok).toBe(true);

		const signups = async () => Object.fromEntries(EventListSchema.parse((await call(base, 'dee', 'GET', '/events')).body).events.map((e) => [e.title, e.signups.map(({ id: _, ...rest }) => rest)]));
		// In room is who is there NOW, a screen open on the room, not who ever joined it (the operator, 2026-11-29).
		const bob = identityFromHeaders(headersFor('bob'), 'unused');
		const alice = identityFromHeaders(headersFor('alice'), 'unused');
		expect((await signups())['Draft Major']).toEqual([
			{ name: 'Ada', inRoom: false },
			{ name: 'user-bob', inRoom: false },
			{ name: 'Cyrus', inRoom: false },
			{ name: 'user-alice', inRoom: false },
		]);
		here.set(event.roomId!, new Set([bob]));
		const listed = await signups();
		expect(listed['Draft Major']).toEqual([
			// No account: the name typed on the form, no face.
			{ name: 'Ada', inRoom: false },
			// A member with the room open.
			{ name: 'user-bob', inRoom: true },
			// An account outside the room: its name now, not the one typed.
			{ name: 'Cyrus', inRoom: false },
			// The organizer: a member who never answered the form, and has no screen on the room now.
			{ name: 'user-alice', inRoom: false },
		]);
		here.set(event.roomId!, new Set([bob, alice]));
		expect((await signups())['Draft Major']!.map((p) => p.inRoom)).toEqual([false, true, false, true]);
		expect(listed['No form']).toEqual([{ name: 'user-alice', inRoom: false }]);

		// A later answer counts once Rally's answer is re-read.
		rally.poll = rallyForm('poll', { availability: AVAILABILITY, respondents: [...respondents, { name: 'Eve', userId: null }] });
		clock.now += 6 * 60_000;
		await vi.waitFor(async () => expect((await signups())['Draft Major']).toHaveLength(5));
		// The calendar's polls list never carries who answered.
		await call(base, 'alice', 'POST', '/events/forms', { formId: 'poll' });
		expect(JSON.stringify((await call(base, 'alice', 'GET', '/events/forms')).body)).not.toContain('Ada');
	});

	it('the organizer removes a sign-up: a member leaves the room, a form answer is no longer listed, and a member who comes back is signed up again', async () => {
		const clock = { now: Date.UTC(2026, 10, 10, 12) };
		const respondents = [
			{ name: 'Ada', userId: null },
			{ name: 'Bobby', userId: 'user-bob' },
			{ name: 'Cy', userId: 'user-cy' },
		];
		const { base, lobby, file } = await openApp(clock, { poll: rallyForm('poll', { respondents }) }, { people: { 'user-cy': 'Cyrus' } });
		const event = EventViewSchema.parse((await call(base, 'alice', 'POST', '/events', { ...tournament('Draft Major', START, { gameType: 'draft' }), formId: 'poll' })).body);
		const bob = { id: identityFromHeaders(headersFor('bob'), 'unused'), name: 'user-bob', userId: 'user-bob' };
		expect(lobby.join(event.roomId!, bob).ok).toBe(true);
		const listed = async () => EventListSchema.parse((await call(base, 'dee', 'GET', '/events')).body).events[0]!.signups;
		const idOf = async (name: string) => (await listed()).find((p) => p.name === name)!.id;
		expect((await listed()).map((p) => p.name)).toEqual(['Ada', 'user-bob', 'Cyrus', 'user-alice']);
		// Bob's form answer and his place in the room are one sign-up, under his room id.
		expect(await idOf('user-bob')).toBe(bob.id);

		expect((await call(base, 'dee', 'POST', `/events/${event.id}/signups/remove`, { id: bob.id })).status).toBe(403);
		expect((await call(base, 'alice', 'POST', `/events/${event.id}/signups/remove`, { id: await idOf('user-alice') })).status).toBe(400);
		expect((await call(base, 'alice', 'POST', '/events/e-nope/signups/remove', { id: bob.id })).status).toBe(404);

		const removed = await call(base, 'alice', 'POST', `/events/${event.id}/signups/remove`, { id: bob.id });
		expect(removed.status).toBe(200);
		expect(EventViewSchema.parse(removed.body).signups.map((p) => p.name)).toEqual(['Ada', 'Cyrus', 'user-alice']);
		expect(lobby.isMember(event.roomId!, bob.id), 'removed from the room too').toBe(false);
		await call(base, 'alice', 'POST', `/events/${event.id}/signups/remove`, { id: await idOf('Cyrus') });
		await call(base, 'alice', 'POST', `/events/${event.id}/signups/remove`, { id: await idOf('Ada') });
		expect((await listed()).map((p) => p.name)).toEqual(['user-alice']);
		await vi.waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8')).events[0].removed).toHaveLength(3));

		// Not a ban: Bob opens the room again and is signed up again, as a member.
		expect(lobby.join(event.roomId!, bob).ok).toBe(true);
		expect((await listed()).map((p) => p.name)).toEqual(['user-bob', 'user-alice']);
	});

	it('a closed poll stays creatable to its attacher until its event is made, or two weeks after it closed', async () => {
		const clock = { now: Date.UTC(2026, 10, 16, 20) };
		const rally: Record<string, RallyRow> = {
			poll: rallyForm('poll', { closesAt: '2026-11-16T21:00:00.000Z', availability: AVAILABILITY }),
			idle: rallyForm('idle', { closesAt: '2026-11-16T21:00:00.000Z', availability: AVAILABILITY }),
		};
		const { base, file } = await openApp(clock, rally);
		for (const formId of ['poll', 'idle']) expect((await call(base, 'alice', 'POST', '/events/forms', { formId })).status).toBe(201);
		rally.poll = rallyForm('poll', { status: 'closed', closesAt: '2026-11-16T21:00:00.000Z', availability: AVAILABILITY });
		rally.idle = rallyForm('idle', { status: 'closed', closesAt: '2026-11-16T21:00:00.000Z', availability: AVAILABILITY });
		clock.now = Date.UTC(2026, 10, 16, 22, 30);
		const forms = async (user: string) => FormListSchema.parse((await call(base, user, 'GET', '/events/forms')).body).forms;
		// The first read after it closed still has the open answer; Rally's word follows behind it.
		await forms('alice');
		await vi.waitFor(async () => expect((await forms('alice')).map((f) => f.status)).toEqual(['closed', 'closed']));
		const poll = (await forms('alice')).find((f) => f.id === 'poll')!;
		expect(poll).toMatchObject({ mine: true, windows: AVAILABILITY.best });
		expect(await forms('bob')).toEqual([]);

		const made = await call(base, 'alice', 'POST', '/events', { ...tournament('Draft Major', START, { gameType: 'draft' }), formId: 'poll' });
		expect(made.status).toBe(201);
		expect(EventViewSchema.parse(made.body).signups.map((p) => p.name)).toEqual(['user-alice']);
		expect((await forms('alice')).map((f) => f.id)).toEqual(['idle']);
		await vi.waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8')).forms.map((f: { formId: string }) => f.formId)).toEqual(['idle']));

		// Nobody made one from the other: it goes two weeks after it closed.
		clock.now = Date.parse('2026-11-16T21:00:00.000Z') + 14 * DAY - 60_000;
		expect((await forms('alice')).map((f) => f.id)).toEqual(['idle']);
		clock.now += 60_000;
		expect(await forms('alice')).toEqual([]);
	});

	it('links only a sign-up form Rally knows, before any room is made', async () => {
		const clock = { now: Date.UTC(2026, 10, 10, 12) };
		const { base, lobby } = await openApp(clock, { custom: rallyForm('custom', { schema: { name: 'custom', version: 1 } }), down: { status: 500 } });
		const make = async (formId: string) => (await call(base, 'alice', 'POST', '/events', { ...tournament('T', START, { gameType: 'draft' }), formId })).status;
		expect(await make('custom')).toBe(400);
		expect(await make('nope')).toBe(404);
		expect(await make('down')).toBe(502);
		expect(lobby.list().length).toBe(0);
	});
});

describe('Rally links', () => {
	it('reads the return trip from location.search, before the hash route', () => {
		expect(rallyReturnOf('?form=abc123&ref=ct-42')).toEqual({ formId: 'abc123', ref: 'ct-42' });
		expect(rallyReturnOf(new URL('https://hadoku.me/cardtable/?form=abc123&ref=ct-42#/rooms').search)).toEqual({ formId: 'abc123', ref: 'ct-42' });
		expect(rallyReturnOf('?form=abc123')).toBeNull();
		expect(rallyReturnOf('?form=a%20b&ref=x')).toBeNull();
		expect(rallyReturnOf('')).toBeNull();
	});

	it('builds the create link and reads a pasted form link or id', () => {
		const url = new URL(rallyCreateUrl('ct-42', 'https://hadoku.me/cardtable-ppe/#/rooms'));
		expect(`${url.origin}${url.pathname}`).toBe('https://hadoku.me/rally');
		expect(Object.fromEntries(url.searchParams)).toEqual({ origin: 'cardtable', ref: 'ct-42', return: 'https://hadoku.me/cardtable-ppe/#/rooms' });
		expect(rallyFormIdOf(' abc123 ')).toBe('abc123');
		expect(rallyFormIdOf('https://hadoku.me/rally?e=abc123')).toBe('abc123');
		expect(rallyFormIdOf('https://evil.example/rally?e=abc123')).toBeNull();
		expect(rallyFormIdOf('not a form')).toBeNull();
	});
});

describe('who organized an event, and who attached a form (R12)', () => {
	it('a list whose name lookup hangs answers within a screen’s wait, naming whom the cache knows', async () => {
		const clock = { now: Date.UTC(2026, 10, 26, 12) };
		let hang = false;
		// prefs-api's _avatar/resolve, answering until it hangs as the people lookups that timed out did.
		const fetch: typeof globalThis.fetch = async (_url, init) => {
			if (hang) return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)));
			const { userIds } = JSON.parse(String(init?.body)) as { userIds: string[] };
			return Response.json({ avatars: Object.fromEntries(userIds.map((id) => [id, { source: 'sprite', name: id === 'user-alice' ? 'Alice Now' : 'Cy Now' }])) });
		};
		const lookup = peopleMod.createPeople({ baseUrl: 'https://prefs.test', serviceKey: 'k', log: () => undefined, fetch, now: () => clock.now });
		const { base } = await openApp(clock, {}, { lookup });
		const startsAt = new Date(clock.now + DAY).toISOString();
		expect((await call(base, 'alice', 'POST', '/events', tournament('Cube', startsAt))).status).toBe(201);
		hang = true;
		expect((await call(base, 'cy', 'POST', '/events', tournament('Draft', startsAt))).status).toBe(201);
		const started = Date.now();
		const listed = await call(base, 'bob', 'GET', '/events');
		expect(Date.now() - started).toBeLessThan(peopleMod.SCREEN_WAIT_MS + 1000);
		expect(EventListSchema.parse(listed.body).events.map((e) => [e.title, e.organizer]).sort()).toEqual([
			['Cube', 'Alice Now'],
			['Draft', constantsMod.UNNAMED],
		]);
	});

	it('is kept by userId and never by name, and named as they are now when shown', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, file } = await openApp(clock, { abc123: rallyForm('abc123') }, { people: { 'user-alice': 'Alice Now' } });
		const startsAt = new Date(clock.now + DAY).toISOString();
		expect((await call(base, 'alice', 'POST', '/events', tournament('Cube', startsAt))).status).toBe(201);
		expect((await call(base, 'alice', 'POST', '/events/forms', { formId: 'abc123' })).status).toBe(201);
		await vi.waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8')).forms).toHaveLength(1));
		const disk = await readFile(file, 'utf8');
		expect(JSON.parse(disk)).toMatchObject({ events: [{ organizerUserId: 'user-alice' }], forms: [{ attachedByUserId: 'user-alice' }] });
		expect(disk, 'no name on disk').not.toMatch(/organizerName|attachedByName|Alice/);
		expect(EventListSchema.parse((await call(base, 'bob', 'GET', '/events')).body).events.map((e) => e.organizer)).toEqual(['Alice Now']);
		expect(FormListSchema.parse((await call(base, 'bob', 'GET', '/events/forms')).body).forms.map((f) => f.attachedBy)).toEqual(['Alice Now']);
	});

	it('an event made from a form is its creator’s, whoever sends the request, and the creator moves it', async () => {
		const clock = { now: Date.UTC(2026, 10, 10, 12) };
		const START = '2026-11-29T22:30:00.000Z';
		const rally = { mine: rallyForm('mine', { createdById: 'user-mika' }), anon: rallyForm('anon') };
		const { base, file, lobby } = await openApp(clock, rally, { people: { 'user-mika': 'Mika Now', 'user-svc': 'cardtable-service-key' } });
		const made = await call(base, 'svc', 'POST', '/events', { ...tournament('Major', START, { gameType: 'draft' }), formId: 'mine' });
		expect(made.status).toBe(201);
		expect(EventViewSchema.parse(made.body)).toMatchObject({ organizer: 'Mika Now', mine: false });
		const id = EventViewSchema.parse(made.body).id;
		await vi.waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8')).events).toHaveLength(1));
		expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ events: [{ organizerUserId: 'user-mika' }] });
		const room = EventViewSchema.parse(made.body).roomId!;
		expect(lobby.usersOf(room).map((u) => u.userId), 'the room is the creator’s; the service caller never sits in it').toEqual(['user-mika']);
		expect(EventListSchema.parse((await call(base, 'mika', 'GET', '/events')).body).events).toMatchObject([{ organizer: 'Mika Now', mine: true }]);
		expect((await call(base, 'svc', 'PATCH', `/events/${id}`, { startsAt: '2026-11-29T23:00:00.000Z' })).status).toBe(403);
		expect((await call(base, 'mika', 'PATCH', `/events/${id}`, { startsAt: '2026-11-29T23:00:00.000Z' })).status).toBe(200);
		// Rally names nobody (an anonymous creator): the caller organizes it.
		const own = await call(base, 'alice', 'POST', '/events', { ...tournament('Own', START, { gameType: 'draft' }), formId: 'anon' });
		expect(EventViewSchema.parse(own.body)).toMatchObject({ organizer: 'user-alice', mine: true });
	});

	it('a record from before userIds were kept still shows the name it stored', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const legacy = { events: [], forms: [{ formId: 'abc123', attachedById: 'fk:1111111111111111', attachedByName: 'Old Alice', attachedAt: clock.now }] };
		const { base } = await openApp(clock, { abc123: rallyForm('abc123') }, { events: legacy });
		expect(FormListSchema.parse((await call(base, 'bob', 'GET', '/events/forms')).body).forms.map((f) => f.attachedBy)).toEqual(['Old Alice']);
	});
});

describe('openEvents', () => {
	it('reads back what it wrote, and forgets an event a week after it started', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'cardtable-events-store-'));
		dirs.push(dir);
		const file = join(dir, 'events.json');
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const first = await eventsStore.openEvents(file, () => {}, () => clock.now);
		first.create({ startsAt: clock.now + HOUR, organizerId: 'a', organizerUserId: 'uid-a', roomId: 'r-000000000001' }, clock.now);
		first.create({ startsAt: clock.now - 8 * DAY, organizerId: 'a', organizerUserId: 'uid-a', roomId: 'r-000000000002' }, clock.now);
		first.attachForm({ formId: 'abc123', attachedById: 'a', attachedByUserId: 'uid-a' }, clock.now);
		// The write is the store's own; wait for the file to hold the one event it keeps.
		await vi.waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ events: [{ roomId: 'r-000000000001' }], forms: [{ formId: 'abc123' }] }));
		const second = await eventsStore.openEvents(file, () => {}, () => clock.now);
		expect(second.upcoming(clock.now).map((e) => e.roomId)).toEqual(['r-000000000001']);
		expect(second.upcoming(clock.now - 30 * DAY).map((e) => e.roomId)).toEqual(['r-000000000001']);
		expect(second.forms().map((f) => f.formId)).toEqual(['abc123']);
	});
});

describe('POST /api/events rate limit', () => {
	it('answers 429 once a caller has organized a burst of events, and only that caller', async () => {
		const clock = { now: Date.UTC(2026, 9, 28, 12) };
		const { base, lobby } = await openApp(clock);
		const startsAt = new Date(clock.now + DAY).toISOString();
		const { capacity } = eventsHttp.EVENT_CREATE_RATE_LIMIT;
		const statuses: number[] = [];
		for (let i = 0; i < capacity + 1; i++) {
			statuses.push((await call(base, 'mallory', 'POST', '/events', tournament(`Spam ${i}`, startsAt, { gameType: 'draft' }))).status);
		}
		expect(statuses).toEqual([...Array.from({ length: capacity }, () => 201), 429]);
		expect(lobby.list()).toHaveLength(capacity);
		expect((await call(base, 'bob', 'POST', '/events', tournament('Come play', startsAt))).status).toBe(201);
	});
});
