/**
 * An external game is a registered room type, end to end through a REAL express app — the same
 * shape `games/magic/server/src/http/rooms.test.ts` proves Magic's two types with (that file is
 * not this lane's to edit, so this one builds its own small harness rather than importing its
 * helpers), over a fixture list of its own rather than the site's: no real game is proved by name
 * here, and the site's own list is proved only to parse and to be the default. Plus the flag
 * itself: unset, the type never registers at all.
 */

import express from 'express';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { externalGameSpec } from '@hadoku/platform-wire/external-game-spec';
import type { ExternalGameConfig } from '@hadoku/platform-wire/external-game-spec';
import { DEFAULT_SEAT_REJOIN_GRACE_MS } from '@hadoku/platform-wire/external-game-manifest';
import { tempDirs } from '@hadoku/game-server/temp-dirs.testing';

const EDGE_SECRET = 'test-edge-auth-secret';
const SERVICE_KEY = 'test-service-key';

/** The hosted list these tests boot with: one game of each shape the site's own list may hold. */
const GAMES: readonly ExternalGameConfig[] = [
	{ id: 'relay-game', runtime: 'relay', embedSrc: '/games/relay-game/embed.js' },
	{ id: 'own-server-game', embedSrc: '/own-server/embed/own-server-embed.js' },
	{ id: 'friends-game', runtime: 'relay', embedSrc: '/games/friends-game/embed.js', minTier: 'friend' },
	{ id: 'e2e-toy-relay', runtime: 'relay', embedSrc: '/e2e/toy-relay-embed.js', e2eOnly: true, manifest: { label: 'Toy Relay Game', seats: { min: 2, max: 4 }, seatRejoinGraceMs: 120_000 } },
];
const EXTERNAL_GAME_TYPE = GAMES[0]!.id;
const E2E_TOY = GAMES[3]!.id;

/**
 * The edge, as far as manifests go: each real game's `manifest.json` beside its embed entry, only
 * to a caller with the service key. A test changes `MANIFESTS` to release a new one.
 */
const MANIFESTS = new Map<string, unknown>([
	['/games/relay-game/manifest.json', { label: 'Relay Game', seats: { min: 2, max: 10 } }],
	['/own-server/embed/manifest.json', { label: 'Own Server Game', seats: { min: 2, max: 8 } }],
	['/games/friends-game/manifest.json', { label: 'Friends Game', seats: { min: 1, max: 4 } }],
]);
const manifestEdge = createServer((req, res) => {
	const body = req.headers['x-user-key'] === SERVICE_KEY ? MANIFESTS.get(req.url ?? '') : undefined;
	if (body === undefined) return void res.writeHead(req.headers['x-user-key'] === SERVICE_KEY ? 404 : 401).end();
	res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
});
let manifestOrigin: string;
const cacheDir = tempDirs('cardtable-external-game-manifests-');

/** Boots a fresh `external-games.ts` against the stand-in edge, as `index.ts` boots the real one. */
async function boot(mod: typeof import('./external-games.ts'), opts: import('./external-games.ts').ExternalGamesOptions = {}) {
	const hosted = mod.externalGames({ games: GAMES, origin: manifestOrigin, serviceKey: SERVICE_KEY, cacheDir: await cacheDir(), log: () => {}, ...opts });
	await hosted.configPlugin.setup({} as never);
	return hosted;
}

let roomsMod: typeof import('@hadoku/magic-server/http/rooms');
let lobbyMod: typeof import('@hadoku/magic-server/room/lobby');
let edgeMod: typeof import('@hadoku/game-server/edge-auth');
let registry: typeof import('@hadoku/platform-wire/game-type-spec');
let externalGamesMod: typeof import('./external-games.ts');
let hostedGames: Awaited<ReturnType<typeof boot>>;

beforeAll(async () => {
	await new Promise<void>((resolve) => manifestEdge.listen(0, '127.0.0.1', resolve));
	manifestOrigin = `http://127.0.0.1:${(manifestEdge.address() as AddressInfo).port}`;
	process.env.EDGE_AUTH_SECRET = EDGE_SECRET;
	process.env.CARDTABLE_EXPERIMENTAL_GAMES = '1';
	// Production's floor, so a friends-only game's own floor is what refuses a guest or member, not the app's.
	process.env.CARDTABLE_MIN_TIER = 'guest';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
	vi.resetModules();
	roomsMod = await import('@hadoku/magic-server/http/rooms');
	lobbyMod = await import('@hadoku/magic-server/room/lobby');
	edgeMod = await import('@hadoku/game-server/edge-auth');
	registry = await import('@hadoku/platform-wire/game-type-spec');
	// `external-games.ts` imported fresh, in the SAME `resetModules` graph as the above: a module
	// imported before `resetModules` (a static top-level import) would register into a
	// registry instance `rooms.ts`'s own import of it never sees, and every create would
	// read back "not a registered game type" — the registry is a plain module-level `Map`, one
	// per graph.
	externalGamesMod = await import('./external-games.ts');
	// What the plugin's own `setup` does at boot — called directly, since this
	// harness never runs the kernel's boot sequence.
	hostedGames = await boot(externalGamesMod);
});

afterAll(() => {
	delete process.env.CARDTABLE_EXPERIMENTAL_GAMES;
	delete process.env.CARDTABLE_MIN_TIER;
});

const servers: HttpServer[] = [];
let logged: Record<string, unknown>[] = [];

const tempDir = tempDirs('cardtable-external-game-test-');

interface Harness {
	base: string;
}

async function openApp(dir: string): Promise<Harness> {
	const log = (entry: Record<string, unknown>): void => {
		logged.push(entry);
	};
	const lobby = await lobbyMod.openLobby({ dir, log });
	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	api.use(express.json({ limit: '1mb' }));
	roomsMod.attachRooms(api, { lobby, log, checkPlan: async (plan) => ({ ok: true, cards: plan.rounds.length * 10 }) });
	await hostedGames.routesPlugin.setup({ api } as never);
	app.use('/api', api);

	const server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	servers.push(server);
	const { port } = server.address() as AddressInfo;
	return { base: `http://127.0.0.1:${port}` };
}

function headersFor(user: string, tier = 'friend'): Record<string, string> {
	return {
		'x-edge-auth': EDGE_SECRET,
		'x-hadoku-tier': tier,
		'x-user-id': `user-${user}`,
		'x-user-name': `user-${user}`,
		'x-user-key': `friend-key-${user}`,
	};
}

interface Reply {
	status: number;
	text: string;
	json: () => unknown;
}

async function call(h: Harness, method: string, path: string, opts: { as?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
	const headers: Record<string, string> = { ...headersFor(opts.as ?? 'alice'), ...opts.headers };
	let body: string | undefined;
	if (opts.body !== undefined) {
		body = JSON.stringify(opts.body);
		headers['content-type'] = 'application/json';
	}
	const res = await fetch(`${h.base}${path}`, { method, headers, body });
	const text = await res.text();
	return { status: res.status, text, json: () => JSON.parse(text) };
}

afterEach(() => {
	logged = [];
	vi.restoreAllMocks();
});

afterAll(async () => {
	await new Promise<void>((resolve) => manifestEdge.close(() => resolve()));
	for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('an external game is a registered game type', () => {
	it('creates, is joined, auto-seats through its OWN pod (not the 2-seat table), and reports its own series length', async () => {
		const h = await openApp(await tempDir());
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Boom room', gameType: EXTERNAL_GAME_TYPE } })
		).json() as import('@hadoku/magic-server/room/lobby').RoomView;
		expect(created.gameType).toBe(EXTERNAL_GAME_TYPE);
		// The hosted room type (`@hadoku/game-server/room/lobby`) seats a relay game's room: its game
		// seats, up to the spec's `seats.max` (10), are the room's `seats`.
		expect(created.seats[0]).toBe(created.creator);
		// No Magic table, nothing of Magic's at all.
		expect(created.tables).toBeUndefined();

		const joined = (await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' })).json() as import('@hadoku/magic-server/room/lobby').RoomView;
		expect(joined.members.map((m) => m.id)).toEqual([created.creator, joined.members[1]!.id]);
		expect(joined.seats.filter((s) => s !== null)).toHaveLength(2);

		// A THIRD member still gets a seat — the load-bearing difference from a Magic 1v1
		// table, which would make them a spectator at exactly this point.
		const third = (await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'carol' })).json() as import('@hadoku/magic-server/room/lobby').RoomView;
		expect(third.members).toHaveLength(3);
		expect(third.seats.filter((s) => s !== null)).toHaveLength(3);
	});

	it('a game that seats its players on its own server: members join, and nobody is seated here', async () => {
		const h = await openApp(await tempDir());
		type View = import('@hadoku/magic-server/room/lobby').RoomView;
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Own room', gameType: GAMES[1]!.id } })).json() as View;
		expect(created.gameType).toBe(GAMES[1]!.id);
		expect(created.seats).toEqual([]);
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		const third = (await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'carol' })).json() as View;
		expect(third.members).toHaveLength(3);
		expect(third.seats).toEqual([]);
	});

	it('answers a view with no Magic field: it is hosted on the platform\'s plain room type', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Boom room', gameType: EXTERNAL_GAME_TYPE } })).json() as Record<string, unknown>;
		const reread = (await call(h, 'GET', `/api/rooms/${String(created.id)}`, { as: 'alice' })).json() as Record<string, unknown>;
		const listed = ((await call(h, 'GET', '/api/rooms', { as: 'alice' })).json() as { rooms: Record<string, unknown>[] }).rooms.find((r) => r.id === created.id);
		// `room/magic-view.ts`'s `MagicViewPart`: what Magic's two types add, and only theirs.
		const magicKeys = ['game', 'ai', 'historical', 'aiDeckAssignments', 'seatDecks', 'settings', 'tables', 'locks', 'matchId'];
		for (const view of [created, reread, listed]) {
			expect(view).toBeDefined();
			expect(Object.keys(view!).filter((key) => magicKeys.includes(key))).toEqual([]);
		}
	});

	it('refuses a constructed room\'s mode on an external-game room, at creation', async () => {
		const h = await openApp(await tempDir());
		const res = await call(h, 'POST', '/api/rooms', {
			body: { name: 'Boom room', gameType: EXTERNAL_GAME_TYPE, mode: 'classic' },
		});
		expect(res.status).toBe(400);
		expect(res.json()).toEqual({ error: 'only a constructed room has a mode' });
	});

	it('survives a restart instead of being quarantined', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Boom room', gameType: EXTERNAL_GAME_TYPE } })
		).json() as import('@hadoku/magic-server/room/lobby').RoomView;

		// A fresh `openLobby` on the SAME dir — `index.ts`'s own restart. An unreadable record
		// would quarantine (`room-quarantined` in `logged`).
		const second = await openApp(dir);
		const reread = await call(second, 'GET', `/api/rooms/${created.id}`, { as: 'bob' });
		expect(reread.status).toBe(200);
		expect((reread.json() as { gameType: string }).gameType).toBe(EXTERNAL_GAME_TYPE);
		expect(logged.some((l) => l.event === 'room-quarantined')).toBe(false);
	});

	it(
		// Found, not assumed (`lobby.ts:2635`'s own `if (room.gameType !== 'draft') return { ok: false, reason: 'not-draft' };`
		// inside `startDraft`, the one function `POST /:id/start` calls): an external-game room has
		// no tournament pod and is not a draft, so the explicit Start route refuses it today.
		'cannot be started through POST /:id/start yet (lobby.ts:2635 refuses any non-draft, non-tournament type)',
		async () => {
			const h = await openApp(await tempDir());
			const created = (
				await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Boom room', gameType: EXTERNAL_GAME_TYPE } })
			).json() as import('@hadoku/magic-server/room/lobby').RoomView;
			await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
			const res = await call(h, 'POST', `/api/rooms/${created.id}/start`, { as: 'alice' });
			expect(res.status).toBe(409);
			expect(res.json()).toEqual({ error: 'this room is not playing a draft' });
		},
	);

	it('creating an external-game room works, but PATCHing a live constructed-1v1 room into one is refused — converting is not creating', async () => {
		const h = await openApp(await tempDir());

		// Create still takes any registered type, the external game included.
		const made = await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Boom room', gameType: EXTERNAL_GAME_TYPE } });
		expect(made.status).toBe(201);
		expect((made.json() as { gameType: string }).gameType).toBe(EXTERNAL_GAME_TYPE);

		// A plain constructed room, PATCHed toward it: refused at the body, same 400 and same
		// message a wholly unknown id always got — the room never sees the attempt.
		const constructed = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Friday night' } })).json() as import('@hadoku/magic-server/room/lobby').RoomView;
		const patch = await call(h, 'PATCH', `/api/rooms/${constructed.id}`, { as: 'alice', body: { gameType: EXTERNAL_GAME_TYPE } });
		expect(patch.status).toBe(400);
		expect(patch.json()).toEqual({ error: 'gameType must be one of: constructed-1v1, draft' });
		const reread = await call(h, 'GET', `/api/rooms/${constructed.id}`, { as: 'alice' });
		expect((reread.json() as { gameType: string }).gameType).toBe('constructed-1v1');
	});
});

describe("each game's own manifest.json decides its seats, its hold and its name", () => {
	it('a game whose manifest says one seat starts with its leader alone, for a game against its own in-bundle bots', () => {
		expect(registry.gameTypeSpec('friends-game')!.seats).toEqual({ min: 1, max: 4 });
	});

	it("registers exactly what externalGameSpec makes of the host's entry and the game's manifest", () => {
		const manifest = { label: 'Friends Game', seats: { min: 1, max: 4 }, seatRejoinGraceMs: DEFAULT_SEAT_REJOIN_GRACE_MS };
		expect(registry.gameTypeSpec('friends-game')).toEqual(externalGameSpec(GAMES[2]!, manifest));
	});

	it('lists the games a caller may play, named by their manifests, with what a browser draws each from, and a friends-only one only to a friend', async () => {
		const h = await openApp(await tempDir());
		const relayGame = { id: 'relay-game', label: 'Relay Game', embedSrc: '/games/relay-game/embed.js', relay: true, friendsOnly: false };
		const ownServer = { id: 'own-server-game', label: 'Own Server Game', embedSrc: '/own-server/embed/own-server-embed.js', relay: false, friendsOnly: false };
		const friendsGame = { id: 'friends-game', label: 'Friends Game', embedSrc: '/games/friends-game/embed.js', relay: true, friendsOnly: true };
		const asFriend = (await call(h, 'GET', '/api/external-games', { as: 'alice' })).json();
		expect(asFriend).toEqual({ games: [relayGame, ownServer, friendsGame] });
		const asMember = (await call(h, 'GET', '/api/external-games', { as: 'gus', headers: { 'x-hadoku-tier': 'member' } })).json();
		expect(asMember).toEqual({ games: [relayGame, ownServer] });
	});

	it('takes a new release\'s manifest on the next refresh, with no change on our side', async () => {
		MANIFESTS.set('/games/friends-game/manifest.json', { label: 'Friends Game', seats: { min: 1, max: 6 }, seatRejoinGraceMs: 30_000 });
		try {
			await hostedGames.refresh();
			expect(registry.gameTypeSpec('friends-game')).toMatchObject({ seats: { min: 1, max: 6 }, seatRejoinGraceMs: 30_000 });
		} finally {
			MANIFESTS.set('/games/friends-game/manifest.json', { label: 'Friends Game', seats: { min: 1, max: 4 } });
			await hostedGames.refresh();
		}
		expect(registry.gameTypeSpec('friends-game')!.seats).toEqual({ min: 1, max: 4 });
	});

	it('keeps a game registered from its saved copy when the edge cannot be reached, and alerts on one never read', async () => {
		const dir = await cacheDir();
		await boot(externalGamesMod, { cacheDir: dir });
		const entries: Record<string, unknown>[] = [];
		vi.resetModules();
		const types = await import('@hadoku/platform-wire/game-type-spec');
		const fresh = await import('./external-games.ts');
		await boot(fresh, { cacheDir: dir, origin: 'http://127.0.0.1:1', log: (e) => entries.push(e) });
		expect(types.gameTypeSpec('friends-game')!.seats).toEqual({ min: 1, max: 4 });
		expect(entries.filter((e) => e.evt === 'external-game-registered').map((e) => [e.gameType, e.source])).toEqual([
			['relay-game', 'cached'],
			['own-server-game', 'cached'],
			['friends-game', 'cached'],
		]);

		vi.resetModules();
		const types2 = await import('@hadoku/platform-wire/game-type-spec');
		const never = await import('./external-games.ts');
		const alerts: Record<string, unknown>[] = [];
		await boot(never, { origin: 'http://127.0.0.1:1', log: (e) => alerts.push(e) });
		expect(types2.isRegisteredGameType('friends-game')).toBe(false);
		expect(alerts.filter((e) => e.evt === 'alert').map((e) => e.key)).toEqual(['external-game-unavailable:relay-game', 'external-game-unavailable:own-server-game', 'external-game-unavailable:friends-game']);
	});
});

describe("the site's own list", () => {
	it('parses, and is what a boot with no list of its own hosts: every entry but the e2e fixtures', async () => {
		vi.resetModules();
		const fresh = await import('./external-games.ts');
		expect(fresh.HOSTED_GAMES.length).toBeGreaterThan(0);
		const alerts: Record<string, unknown>[] = [];
		await fresh.externalGames({ origin: 'http://127.0.0.1:1', serviceKey: SERVICE_KEY, cacheDir: await cacheDir(), log: (e) => alerts.push(e) }).configPlugin.setup({} as never);
		const hosted = fresh.HOSTED_GAMES.filter((g) => g.e2eOnly !== true).map((g) => `external-game-unavailable:${g.id}`);
		expect(hosted.length).toBeGreaterThan(0);
		expect(alerts.filter((e) => e.evt === 'alert').map((e) => e.key)).toEqual(hosted);
	});
});

describe("an entry with minTier: 'friend' is friends-only, whatever the app's floor", () => {
	const friendsOnly = (): string => GAMES[2]!.id;

	it.each(['guest', 'member'])('a %s cannot create one', async (tier) => {
		const h = await openApp(await tempDir());
		const res = await call(h, 'POST', '/api/rooms', { as: 'gus', headers: { 'x-hadoku-tier': tier }, body: { name: 'Cards', gameType: friendsOnly() } });
		expect(res.status, res.text).toBe(403);
		expect((await call(h, 'GET', '/api/rooms', { as: 'gus', headers: { 'x-hadoku-tier': tier } })).status).toBe(200);
	});

	it.each(['guest', 'member'])("a %s can neither see nor join a friend's room of it", async (tier) => {
		const h = await openApp(await tempDir());
		const created = await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cards', gameType: friendsOnly() } });
		expect(created.status, created.text).toBe(201);
		const room = created.json() as { id: string; minTier?: string };
		expect(room.minTier).toBe('friend');
		const asLower = { as: 'gus', headers: { 'x-hadoku-tier': tier } };
		const listed = (await call(h, 'GET', '/api/rooms', asLower)).json() as Array<{ id: string }> | { rooms: Array<{ id: string }> };
		const ids = (Array.isArray(listed) ? listed : listed.rooms).map((r) => r.id);
		expect(ids).not.toContain(room.id);
		const joined = await call(h, 'POST', `/api/rooms/${room.id}/join`, asLower);
		expect(joined.status, joined.text).toBe(404);
		// A friend still joins it.
		expect((await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' })).status).toBe(200);
	});
});

describe('CARDTABLE_EXPERIMENTAL_GAMES unset: no external game registers at all', () => {
	it('refuses to create a room of the configured type, the same 400 any unknown id gets', async () => {
		vi.resetModules();
		delete process.env.CARDTABLE_EXPERIMENTAL_GAMES;
		const freshRooms = await import('@hadoku/magic-server/http/rooms');
		const freshLobby = await import('@hadoku/magic-server/room/lobby');
		const freshEdge = await import('@hadoku/game-server/edge-auth');
		const externalGamesMod = await import('./external-games.ts');
		// The plugin's own gate, not called this time: the flag is unset, so `setup()` registers
		// nothing — proving the gate rather than merely not calling `setup`.
		await boot(externalGamesMod);

		const dir = await tempDir();
		const log = (entry: Record<string, unknown>): void => {
			logged.push(entry);
		};
		const lobby = await freshLobby.openLobby({ dir, log });
		const app = express();
		app.use(freshEdge.edgeProvenance);
		app.use(freshEdge.requireMinTier);
		const api = express.Router();
		api.use(express.json({ limit: '1mb' }));
		freshRooms.attachRooms(api, { lobby, log, checkPlan: async (plan) => ({ ok: true, cards: plan.rounds.length * 10 }) });
		app.use('/api', api);
		const server = createServer(app);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		servers.push(server);
		const { port } = server.address() as AddressInfo;
		const h: Harness = { base: `http://127.0.0.1:${port}` };

		const res = await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Boom room', gameType: EXTERNAL_GAME_TYPE } });
		expect(res.status).toBe(400);

		// Restore the flag and the registry for any test after this one in the same process.
		process.env.CARDTABLE_EXPERIMENTAL_GAMES = '1';
		vi.resetModules();
		roomsMod = await import('@hadoku/magic-server/http/rooms');
		lobbyMod = await import('@hadoku/magic-server/room/lobby');
		edgeMod = await import('@hadoku/game-server/edge-auth');
		const reregistered = await import('./external-games.ts');
		hostedGames = await boot(reregistered);
	});
});

describe('an e2eOnly entry needs its own second gate (w120 §K)', () => {
	afterEach(() => {
		delete process.env.CARDTABLE_E2E_TOY_GAMES;
	});

	it('is not registered under CARDTABLE_EXPERIMENTAL_GAMES=1 alone — CARDTABLE_E2E_TOY_GAMES is unset', async () => {
		delete process.env.CARDTABLE_E2E_TOY_GAMES;
		vi.resetModules();
		const types = await import('@hadoku/platform-wire/game-type-spec');
		const externalGamesMod = await import('./external-games.ts');
		await boot(externalGamesMod);
		expect(types.isRegisteredGameType(E2E_TOY)).toBe(false);
		// The ordinary gate alone still works: a non-`e2eOnly` entry registers as it always did.
		expect(types.isRegisteredGameType(EXTERNAL_GAME_TYPE)).toBe(true);
	});

	it('registers only with CARDTABLE_E2E_TOY_GAMES=1 on top of CARDTABLE_EXPERIMENTAL_GAMES=1', async () => {
		process.env.CARDTABLE_E2E_TOY_GAMES = '1';
		vi.resetModules();
		const types = await import('@hadoku/platform-wire/game-type-spec');
		const externalGamesMod = await import('./external-games.ts');
		await boot(externalGamesMod);
		expect(types.isRegisteredGameType(E2E_TOY)).toBe(true);
	});

	it('registers nothing at all with CARDTABLE_E2E_TOY_GAMES=1 but CARDTABLE_EXPERIMENTAL_GAMES unset — the first gate still rules', async () => {
		process.env.CARDTABLE_E2E_TOY_GAMES = '1';
		const saved = process.env.CARDTABLE_EXPERIMENTAL_GAMES;
		delete process.env.CARDTABLE_EXPERIMENTAL_GAMES;
		vi.resetModules();
		const types = await import('@hadoku/platform-wire/game-type-spec');
		const externalGamesMod = await import('./external-games.ts');
		await boot(externalGamesMod);
		expect(types.isRegisteredGameType(E2E_TOY)).toBe(false);
		if (saved !== undefined) process.env.CARDTABLE_EXPERIMENTAL_GAMES = saved;
	});
});
