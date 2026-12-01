/**
 * The room list, end to end through a REAL express app.
 *
 * Mounted exactly the way `index.ts` mounts it — `edgeProvenance`, then
 * `requireMinTier`, then an `/api` router with `express.json()` on it, then
 * `attachRooms` — because two of the properties under test are properties of
 * that stack rather than of a handler: a malformed body is rejected by
 * `express.json()` BEFORE any handler runs, and the tier floor is what makes
 * "every friend sees every room" a bounded statement.
 *
 * Every request goes over a real socket (`fetch` against a listening server),
 * so "byte-identical" is asserted on the bytes a client receives, not on an
 * object a handler passed to `res.json`.
 *
 * The password used throughout is a distinctive string, and one test greps
 * EVERYTHING the process emitted — the injected log and every `console.*`
 * channel — for it, for its stored hash and for its salt.
 */

import express from 'express';
import { parseDck } from '@hadoku/carddata/dck';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { snapshotWriter } from '@hadoku/game-server/persist/snapshot-writer';
import { isPodAi, magicGame, planDisplayName, RoomBodySchema, type DraftCard, type DraftPlan, type PoolSource, type PoolVerdict } from '@hadoku/shared';

import { loadTablesLibrary } from './library.ts';
import { createDraftRooms, DEFAULT_PLAN, joinDraftRoom, stateOf, type DraftRooms, type PoolSourceResolver } from '../room/draftRooms.ts';
import { checkPlan as realCheckPlan, type CubeLookup, type ForgeChecker, type SetLookup } from '../room/plan.ts';
import { openLobby } from '../room/lobby.ts';
import { challenges } from '../room/challenge.ts';
import { seedTestingRooms, TESTING_FIRST_GAME_NAME, TESTING_SIDEBOARDING_NAME, TESTING_WAITING_NAME, TESTING_CLASSIC_ROUND2_NAME, TESTING_GAUNTLET_ROUND2_NAME, TESTING_TOURNAMENT_DONE_NAME, TESTING_TOURNAMENT_MID_NAME, TESTING_SEED_CALLER, TESTING_DRAFT_WALK_NAME, TESTING_STAND_IN } from '../room/testing-rooms.ts';
import { packOf, pick } from '@hadoku/draft';
import { seatOf } from '@wolffm/rooms-protocol';
import { createSeatPresence, SEAT_RELEASE_MS } from '../room/socket.js';
import { REPO_ROOT } from '../root.ts';
import { magicView } from '../room/magic-view.js';

/** A throwaway presence tracker — this file never exercises a disconnect grace (`disconnectGraceMs` stays 0 everywhere here), so one instance shared by every `createDraftRooms` call in this file is inert, never a second REAL tracker. */
const testPresence = createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 });

/**
 * The frozen pools AND the deck library, read the way production reads them,
 * so what a room's default format is asserted AGAINST is the real list
 * rather than a date copied here, and `openFullApp`'s tournament lock tests
 * check a REAL legal library deck rather than fake `GameHooks`.
 */
const TABLES_LIBRARY = loadTablesLibrary(REPO_ROOT);
const LIBRARY_FORMATS = TABLES_LIBRARY.formats;
const POOLS = LIBRARY_FORMATS.map((f) => f.id);
/**
 * The newest STANDARD era, never just "the last element" — wave 48 put
 * Modern and Legacy eras in the same catalog, so `POOLS[POOLS.length - 1]`
 * is no longer necessarily Standard (`room/lobby.ts`'s `newestFormat`).
 */
const NEWEST_POOL = LIBRARY_FORMATS.filter((f) => f.family === 'standard').map((f) => f.id).at(-1);
const OLDEST_POOL = POOLS[0];

const EDGE_SECRET = 'test-edge-auth-secret';
const PASSWORD = 'correct-horse-battery-staple-9137';

let roomsMod: typeof import('./rooms.ts');
let lobbyMod: typeof import('../room/lobby.ts');
let constantsMod: typeof import('@hadoku/game-server/room/constants');
let podsMod: typeof import('../room/pods.ts');
let watchpartyLinkMod: typeof import('@hadoku/game-server/room/watchparty-link');
let edgeMod: typeof import('@hadoku/game-server/edge-auth');
let routesMod: typeof import('./routes.ts');

beforeAll(async () => {
	// config.ts reads the environment once, at load — same dance as tables.test.ts.
	process.env.EDGE_AUTH_SECRET = EDGE_SECRET;
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
	vi.resetModules();
	roomsMod = await import('./rooms.ts');
	lobbyMod = await import('../room/lobby.ts');
	constantsMod = await import('@hadoku/game-server/room/constants');
	podsMod = await import('../room/pods.ts');
	watchpartyLinkMod = await import('@hadoku/game-server/room/watchparty-link');
	edgeMod = await import('@hadoku/game-server/edge-auth');
	routesMod = await import('./routes.ts');
});

/* ── harness ─────────────────────────────────────────────────────────── */

const dirs: string[] = [];
const servers: HttpServer[] = [];
/** Every structured line the lobby and the router emitted, in order. */
let logged: Record<string, unknown>[] = [];

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-rooms-test-'));
	dirs.push(dir);
	return dir;
}

interface Harness {
	base: string;
	lobby: import('../room/lobby.ts').Lobby;
}

async function openApp(
	dir: string,
	opts: {
		joinRateLimit?: { capacity: number; refillAmount: number; refillIntervalMs: number };
		now?: () => number;
		/** A new room's format is drawn with this; without it every new room opens on `NEWEST_POOL`. */
		random?: () => number;
		closed?: (roomId: string, matches: readonly string[]) => void;
		forfeited?: import('./rooms.ts').RoomsDeps['forfeited'];
		/** Wave 73 §A: `PUT …/pod/plan`'s verdict. Defaults to always-ok — the plan tests that need a refusal pass their own. */
		checkPlan?: (plan: DraftPlan) => Promise<PoolVerdict>;
		/** Wave 74 §E step 2: `/start`'s realistic-round pre-fetch. Omitted everywhere a test never plans a realistic round. */
		realistic?: import('./rooms.ts').RoomsDeps['realistic'];
		tableGames?: import('./rooms.ts').RoomsDeps['tableGames'];
		featured?: import('./rooms.ts').RoomsDeps['featured'];
		/** The real catalogued Challenges (`room/challenge.ts`), read from this checkout. */
		challenges?: boolean;
	} = {},
): Promise<Harness> {
	const log = (entry: Record<string, unknown>): void => {
		logged.push(entry);
	};
	const lobby = await lobbyMod.openLobby({
		dir,
		log,
		...(opts.now === undefined ? {} : { now: opts.now }),
		...(opts.random === undefined ? { defaultFormat: NEWEST_POOL } : { random: opts.random, formats: LIBRARY_FORMATS }),
	});
	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	api.use(express.json({ limit: '1mb' }));
	roomsMod.attachRooms(api, {
		lobby,
		log,
		joinRateLimit: opts.joinRateLimit,
		closed: opts.closed,
		...(opts.forfeited === undefined ? {} : { forfeited: opts.forfeited }),
		checkPlan: opts.checkPlan ?? (async (plan) => ({ ok: true, cards: plan.rounds.length * 10 })),
		...(opts.realistic === undefined ? {} : { realistic: opts.realistic }),
		...(opts.tableGames === undefined ? {} : { tableGames: opts.tableGames }),
		...(opts.featured === undefined ? {} : { featured: opts.featured }),
		...(opts.challenges === true ? { challenges: challenges(lobby, REPO_ROOT) } : {}),
	});
	app.use('/api', api);

	const server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	servers.push(server);
	const { port } = server.address() as AddressInfo;
	return { base: `http://127.0.0.1:${port}`, lobby };
}

/**
 * `openApp` PLUS `attachTables` — `index.ts`'s real wiring, both routers on
 * the same `lobby`. Needed for anything that depends on `GameHooks` (a
 * tournament's Classic/All Random deck seam): `attachRooms` alone leaves
 * `lobby` with no hooks wired for either Magic game type, so a Classic lock
 * could never see a legal deck and the crash this harness exists to reproduce
 * could never happen in `openApp`'s own tests.
 */
async function openFullApp(
	dir: string,
	opts: { random?: () => number; schedule?: (fn: () => void, ms: number) => void; draftRooms?: DraftRooms } = {},
): Promise<Harness> {
	const log = (entry: Record<string, unknown>): void => {
		logged.push(entry);
	};
	const lobby = await lobbyMod.openLobby({ dir, log, defaultFormat: NEWEST_POOL });
	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	api.use(express.json({ limit: '1mb' }));
	roomsMod.attachRooms(api, { lobby, log, challenges: challenges(lobby, REPO_ROOT), checkPlan: async (plan) => ({ ok: true, cards: plan.rounds.length * 10 }) });
	routesMod.attachTables(api, {
		library: TABLES_LIBRARY,
		draftRooms: opts.draftRooms ?? null,
		rooms: lobby,
		matches: () => null,
		log,
		...(opts.random === undefined ? {} : { random: opts.random }),
		...(opts.schedule === undefined ? {} : { schedule: opts.schedule }),
	});
	app.use('/api', api);

	const server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	servers.push(server);
	const { port } = server.address() as AddressInfo;
	return { base: `http://127.0.0.1:${port}`, lobby };
}

function headersFor(user: string, tier = 'friend'): Record<string, string> {
	return {
		'x-edge-auth': EDGE_SECRET,
		'x-hadoku-tier': tier,
		'x-user-id': `user-${user}`,
		// What the edge injects beside the id, since the roster shows names.
		'x-user-name': `user-${user}`,
		'x-user-key': `friend-key-${user}`,
	};
}

/** Friend tier, but the edge named nobody: an `eph:` identity. */
/**
 * Vouched by the edge, friend tier, but NOBODY NAMED — the identity headers
 * are present and empty so the merge in `call` cannot resurrect them from the
 * default set. "The edge could not name this caller" is the case under test.
 */
function anonymousHeaders(): Record<string, string> {
	return { 'x-edge-auth': EDGE_SECRET, 'x-hadoku-tier': 'friend', 'x-user-id': '', 'x-user-name': '', 'x-user-key': '' };
}

interface Reply {
	status: number;
	text: string;
	json: () => unknown;
}

async function call(
	h: Harness,
	method: string,
	path: string,
	opts: { as?: string; headers?: Record<string, string>; body?: unknown; raw?: string } = {},
): Promise<Reply> {
	// Merged, not replaced: a test can override one header (the display
	// name) without dropping the auth the request still needs.
	const headers: Record<string, string> = { ...headersFor(opts.as ?? 'alice'), ...opts.headers };
	let body: string | undefined;
	if (opts.raw !== undefined) {
		body = opts.raw;
		headers['content-type'] = 'application/json';
	} else if (opts.body !== undefined) {
		body = JSON.stringify(opts.body);
		headers['content-type'] = 'application/json';
	}
	const res = await fetch(`${h.base}${path}`, { method, headers, body });
	const text = await res.text();
	return { status: res.status, text, json: () => JSON.parse(text) };
}

/** A plan whose rounds are one cube — content does not matter here, only that `PUT …/pod/plan` accepts it (`openApp`'s default `checkPlan` is always-ok). */
const APPROVABLE_PLAN = { rounds: [{ kind: 'cube', cubeId: 'approve' }, { kind: 'cube', cubeId: 'approve' }, { kind: 'cube', cubeId: 'approve' }] };

/**
 * `startDraft`'s own gate (wave 73 §A follow-up — "it shouldn't even get to
 * the drafting stage" is a server rule, not just B's disabled Start button)
 * refuses until the room's plan has an OK verdict. `openLobby` is never
 * given a `checkPlan` in this harness, so nothing auto-checks one — every
 * test that starts a draft for real approves it through the real route
 * first, the same way a leader would.
 */
async function approvePlan(h: Harness, roomId: string, as = 'alice'): Promise<void> {
	const res = await call(h, 'PUT', `/api/rooms/${roomId}/pod/plan`, { as, body: { plan: APPROVABLE_PLAN } });
	if (res.status !== 200) throw new Error(`approvePlan failed: ${res.status} ${res.text}`);
}

/** The stored salt and hash of the one locked room in `dir`, read the way a human would. */
async function storedSecret(dir: string): Promise<{ salt: string; hash: string }> {
	await snapshotWriter().idle();
	const secrets = readdirSync(dir)
		.filter((f) => f.endsWith('.json'))
		.map(
			(f) =>
				(
					JSON.parse(readFileSync(join(dir, f), 'utf8')) as {
						app: { secret: { salt: string; hash: string } | null };
					}
				).app.secret,
		)
		.filter((s): s is { salt: string; hash: string } => s !== null);
	expect(secrets).toHaveLength(1);
	expect(secrets[0].hash).toMatch(/^[0-9a-f]{64}$/);
	expect(secrets[0].salt).toMatch(/^[0-9a-f]{32}$/);
	return secrets[0];
}

afterEach(() => {
	logged = [];
	vi.restoreAllMocks();
});

afterAll(async () => {
	for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

/* ── the shape ───────────────────────────────────────────────────────── */

describe('a member is named by their display name, never their id', () => {
	it('carries X-User-Name into the roster, and falls back to a word when the edge sent none', async () => {
		const h = await openApp(await tempDir());
		const named = (
			await call(h, 'POST', '/api/rooms', {
				as: 'alice',
				headers: { 'x-user-name': 'Carol' },
				body: { name: 'Named' },
			})
		).json() as import('../room/lobby.ts').MagicRoomView;
		expect(named.members.map((m) => m.name)).toEqual(['Carol']);

		// The regression this pins: the name used to be `userIdOf(req)`, so the
		// roster showed the opaque registry identifier — a GUID-looking string
		// the operator rightly refused to read.
		const unnamed = (
			await call(h, 'POST', '/api/rooms', {
				as: 'bob',
				headers: { 'x-user-name': '' },
				body: { name: 'Unnamed' },
			})
		).json() as import('../room/lobby.ts').MagicRoomView;
		expect(unnamed.members.map((m) => m.name)).toEqual(['friend']);
		expect(unnamed.members.map((m) => m.name).join()).not.toContain('user-bob');
	});
});

describe('POST /api/rooms', () => {
	it('creates a room whose creator is its leader and its only member', async () => {
		const h = await openApp(await tempDir(), { random: () => 0.999999 });
		const res = await call(h, 'POST', '/api/rooms', { body: { name: 'Kitchen table' } });
		expect(res.status).toBe(201);
		const room = res.json() as import('../room/lobby.ts').MagicRoomView;
		expect(room.id).toMatch(/^r-[0-9a-f]{12}$/);
		expect(room.id).toMatch(/^[a-z0-9-]{1,40}$/);
		expect(room.name).toBe('Kitchen table');
		expect(room.gameType).toBe('constructed-1v1');
		// No mode asked for: the default is our own table, stated not implied.
		expect(room.game!.clientMode).toBe('builtin');
		expect(room.locked).toBe(false);
		expect(room.matchId).toBeNull();
		// A new room is in its lobby phase and nobody has readied.
		expect(room.game!.draftStartedAt).toBeNull();
		expect(room.members.map((m) => m.ready)).toEqual([false]);
		expect(room.leader).toBe(room.creator);
		// Nothing is locked in a new room: every control is the leader's.
		expect(room.locks).toEqual({ gameType: null, mode: null, event: null, format: null, rules: null });
		// A drawn era (`room/lobby.ts`'s `randomFormat`): the top of [0, 1) is the
		// newest era of the catalog's last family, never the oldest pool.
		const lastFamily = [...new Set(LIBRARY_FORMATS.map((f) => f.family))].at(-1);
		expect(room.game!.format).toBe(LIBRARY_FORMATS.filter((f) => f.family === lastFamily).at(-1)!.id);
		expect(room.game!.format).not.toBe(OLDEST_POOL);
		expect(POOLS.length).toBeGreaterThan(1);
		// And the creator is told, in their own row, that the room is theirs to set.
		expect(res.json()).toMatchObject({ you: { leader: true, ready: false } });
		expect(room.members).toHaveLength(1);
		expect(room.members[0].id).toBe(room.creator);
		expect(room.members[0].name).toBe('user-alice');
		expect(Date.parse(room.members[0].joinedAt)).not.toBeNaN();
		expect(Date.parse(room.createdAt)).not.toBeNaN();
		// The whole public shape, so a field added without a decision fails here.
		expect(Object.keys(room).sort()).toEqual([
			'createdAt',
			'creator',
			'game',
			'gameType',
			'id',
			'leader',
			'locked',
			'locks',
			'matchId',
			'members',
			'name',
			'scheduledFor',
			'seats',
			'settings',
			'tables',
			'testing',
			'you',
		]);
		// The room's game seats: its creator is sat in the first, the other is open.
		expect(room.seats).toEqual([room.creator, null]);
		// No `avatarId` yet: a member's character is their account's, written when it is read (`people.ts`).
		expect(Object.keys(room.members[0]).sort()).toEqual(['id', 'joinedAt', 'name', 'ready']);
		// Magic's blob: the only place the view carries its fields, the room's AI among them.
		expect(Object.keys(room.game!).sort()).toEqual(['ai', 'clientMode', 'draftStartedAt', 'format', 'mode', 'modeOptions', 'pod']);

		// The verbatim body, for the lanes coding against it.
		if (process.env.CARDTABLE_ROOMVIEW_OUT) {
			const { writeFileSync } = await import('node:fs');
			writeFileSync(process.env.CARDTABLE_ROOMVIEW_OUT, res.text);
		}
	});

	it('takes the game type at creation, including draft', async () => {
		const h = await openApp(await tempDir());
		const res = await call(h, 'POST', '/api/rooms', {
			body: { name: 'Cube night', gameType: 'draft' },
		});
		expect(res.status).toBe(201);
		expect((res.json() as { gameType: string }).gameType).toBe('draft');
	});

	it('takes the client mode at creation, and it survives a restart', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const res = await call(h, 'POST', '/api/rooms', {
			body: { name: 'Forge night', gameType: 'draft', clientMode: 'streamed' },
		});
		expect(res.status).toBe(201);
		const created = res.json() as import('../room/lobby.ts').MagicRoomView;
		expect(created.game!.clientMode).toBe('streamed');

		// The list and the single-room read agree, before anyone joins.
		const listed = ((await call(h, 'GET', '/api/rooms', { as: 'bob' })).json() as {
			rooms: import('../room/lobby.ts').MagicRoomView[];
		}).rooms;
		expect(listed.map((r) => r.game!.clientMode)).toEqual(['streamed']);
		expect(
			((await call(h, 'GET', `/api/rooms/${created.id}`, { as: 'bob' })).json() as { game: { clientMode: string } })
				.game.clientMode,
		).toBe('streamed');

		const second = await openApp(dir);
		expect(
			((await call(second, 'GET', `/api/rooms/${created.id}`, { as: 'bob' })).json() as { game: { clientMode: string } })
				.game.clientMode,
		).toBe('streamed');
	});

	it('refuses a body that is not a room', async () => {
		const h = await openApp(await tempDir());
		const cases: Array<[unknown, string]> = [
			[{}, 'name must be a string'],
			[{ name: '   ' }, 'name must be 1–60 characters'],
			[{ name: 'x'.repeat(61) }, 'name must be 1–60 characters'],
			[{ name: 'bad\u0007name' }, 'name must not contain control characters'],
			[{ name: 'ok', gameType: 'chess' }, 'gameType is not a registered game type'],
			// An unknown mode is a stated refusal, NOT a silent fall back to builtin:
			// a creator who asked for a streamed room must not quietly get our table.
			[{ name: 'ok', clientMode: 'telepathy' }, 'clientMode must be one of: builtin, streamed'],
			[{ name: 'ok', clientMode: 'Streamed' }, 'clientMode must be one of: builtin, streamed'],
			[{ name: 'ok', clientMode: '' }, 'clientMode must be one of: builtin, streamed'],
			[{ name: 'ok', clientMode: null }, 'clientMode must be one of: builtin, streamed'],
			[{ name: 'ok', clientMode: 1 }, 'clientMode must be one of: builtin, streamed'],
			[{ name: 'ok', password: 42 }, 'password must be a string'],
			[{ name: 'ok', sneaky: true }, 'unknown field(s): sneaky'],
			[[], 'body must be a JSON object'],
		];
		for (const [body, error] of cases) {
			const res = await call(h, 'POST', '/api/rooms', { body });
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(res.json()).toEqual({ error });
		}
		// A refusal is a refusal: none of those made a room.
		expect(((await call(h, 'GET', '/api/rooms')).json() as { rooms: unknown[] }).rooms).toEqual([]);
	});

	it('refuses a caller the edge could not name', async () => {
		const h = await openApp(await tempDir());
		const res = await call(h, 'POST', '/api/rooms', {
			headers: anonymousHeaders(),
			body: { name: 'ghost room' },
		});
		expect(res.status).toBe(403);
		expect((res.json() as { error: string }).error).toContain('cannot create or join');
	});

	it('is not reachable below the tier floor', async () => {
		const h = await openApp(await tempDir());
		// A claimed tier with NO edge secret — the empty string is the point:
		// the merge would otherwise resurrect the vouched set this test is
		// refusing to send.
		const res = await call(h, 'GET', '/api/rooms', { headers: { 'x-hadoku-tier': 'admin', 'x-edge-auth': '' } });
		// No edge secret: provenance degrades the caller to `public`.
		expect(res.status).toBe(404);
	});
});

/* ── the list ────────────────────────────────────────────────────────── */

describe('a room body’s table games', () => {
	it('carries each table’s game by table id, for the table card, on every read', async () => {
		const game: import('@hadoku/shared').TableGame = { decks: [{ name: 'Goblins', colors: ['R'], art: 'Goblin Matron' }, null], live: { turn: 3, active: 0, life: [20, 17], hand: [5, 6] }, entered: [true, false] };
		const h = await openApp(await tempDir(), { tableGames: (room) => ({ [magicView(room)!.tables[0]!.id]: game }) });
		const made = (await call(h, 'POST', '/api/rooms', { body: { name: 'Kitchen table' } })).json() as { id: string; tables: { id: string }[]; tableGames?: unknown };
		expect(made.tableGames).toEqual({ [made.tables[0]!.id]: game });
		const read = (await call(h, 'GET', `/api/rooms/${made.id}`)).json() as { tableGames?: unknown };
		expect(read.tableGames).toEqual({ [made.tables[0]!.id]: game });
	});

	it('is absent where nothing tells it', async () => {
		const h = await openApp(await tempDir());
		const made = (await call(h, 'POST', '/api/rooms', { body: { name: 'Kitchen table' } })).json() as object;
		expect(made).not.toHaveProperty('tableGames');
	});
});

/** The front page's featured match (`play/featured.ts`), a pointer into the list it comes with. */
describe('the list’s featured match', () => {
	it('names a match in a room the caller was sent, and nothing otherwise', async () => {
		let pick: { matchId: string; roomId: string } | null = null;
		const h = await openApp(await tempDir(), { featured: () => pick });
		const made = (await call(h, 'POST', '/api/rooms', { body: { name: 'Kitchen table' } })).json() as { id: string };
		const featuredOf = async () => ((await call(h, 'GET', '/api/rooms')).json() as { featured: unknown }).featured;
		expect(await featuredOf()).toBeNull();
		pick = { matchId: 'm-0123456789ab', roomId: made.id };
		expect(await featuredOf()).toEqual(pick);
		// A pick into a room this list does not carry is not sent: the page would have nothing to draw.
		pick = { matchId: 'm-0123456789ab', roomId: 'r-nothere' };
		expect(await featuredOf()).toBeNull();
	});
});

describe('GET /api/rooms', () => {
	it('shows every room to every friend, locked or not, and never a secret', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } });
		await call(h, 'POST', '/api/rooms', {
			as: 'alice',
			body: { name: 'Locked', password: PASSWORD },
		});
		const res = await call(h, 'GET', '/api/rooms', { as: 'bob' });
		expect(res.status).toBe(200);
		const { rooms } = res.json() as { rooms: import('../room/lobby.ts').MagicRoomView[] };
		expect(rooms.map((r) => r.name)).toEqual(['Locked', 'Open']);
		expect(rooms.map((r) => r.locked)).toEqual([true, false]);
		// The listing says WHETHER a room is locked and nothing more.
		const secret = await storedSecret(dir);
		expect(res.text).not.toContain(PASSWORD);
		expect(res.text).not.toContain(secret.hash);
		expect(res.text).not.toContain(secret.salt);
		for (const key of ['password', 'hash', 'salt', 'secret']) {
			expect(res.text.toLowerCase()).not.toContain(key);
		}
	});

	it('lists the rooms a PREVIOUS process created, from the same directory', async () => {
		const dir = await tempDir();
		const first = await openApp(dir);
		const created = (
			await call(first, 'POST', '/api/rooms', {
				as: 'alice',
				body: { name: 'Survivor', gameType: 'draft', password: PASSWORD },
			})
		).json() as import('../room/lobby.ts').MagicRoomView;
		await call(first, 'POST', `/api/rooms/${created.id}/join`, {
			as: 'bob',
			body: { password: PASSWORD },
		});
		first.lobby.setPlayerState(created.id, created.creator, { deck: 'mono-red', ready: true });
		first.lobby.setTableMatch(created.id, created.tables[0]!.id, 'match-42');

		// A second lobby over the same directory — the restart, in one process.
		const second = await openApp(dir);
		const { rooms } = (await call(second, 'GET', '/api/rooms', { as: 'carol' })).json() as {
			rooms: import('../room/lobby.ts').MagicRoomView[];
		};
		expect(rooms).toHaveLength(1);
		expect(rooms[0].id).toBe(created.id);
		expect(rooms[0].name).toBe('Survivor');
		expect(rooms[0].gameType).toBe('draft');
		expect(rooms[0].locked).toBe(true);
		// The room's match comes back with it: play adopts the JVM, and a match that
		// did not come back is let go of by `releaseGoneMatches` once adoption is
		// done (`avatarRelay.test.ts`, "a room and its match across a restart").
		expect(rooms[0].matchId).toBe('match-42');
		expect(rooms[0].leader).toBe(created.creator);
		// The same two members, unnamed until their next request (a saved room keeps no names, R12).
		expect(rooms[0].members.map((m) => m.id).sort()).toEqual(first.lobby.get(created.id)!.members.map((m) => m.id).sort());
		expect(rooms[0].members.map((m) => m.name)).toEqual(['friend', 'friend']);
		expect(second.lobby.playerState(created.id, created.creator)).toEqual({
			deck: 'mono-red',
			ready: true,
		});
		// And the password came back with it: the restored room still refuses a
		// wrong one and still admits the right one.
		expect(
			(await call(second, 'POST', `/api/rooms/${created.id}/join`, { as: 'dave', body: { password: 'nope' } }))
				.status,
		).toBe(404);
		expect(
			(await call(second, 'POST', `/api/rooms/${created.id}/join`, { as: 'dave', body: { password: PASSWORD } }))
				.status,
		).toBe(200);
	});

	it('answers a room the browser reads as itself: every body parses through RoomBodySchema to the same room, its AI with it', async () => {
		const h = await openApp(await tempDir());
		const constructed = (await call(h, 'POST', '/api/rooms', { body: { name: 'Kitchen table', mode: 'classic' } })).json() as { id: string };
		await call(h, 'POST', `/api/rooms/${constructed.id}/join`, { as: 'bob', body: {} });
		const draft = (await call(h, 'POST', '/api/rooms', { body: { name: 'Cube night', gameType: 'draft', password: PASSWORD } })).json() as { id: string };
		for (const id of [constructed.id, draft.id]) {
			const body = (await call(h, 'GET', `/api/rooms/${id}`)).json() as Record<string, unknown>;
			expect((body.game as Record<string, unknown>).ai).toEqual({ name: expect.any(String), avatarId: expect.any(String) });
			// A table card draws the room's AI (`TableCard.tsx`); a harness with no games sends no `tableGames`.
			const { tableGames: _none, ...parsed } = RoomBodySchema.parse(body) as Record<string, unknown>;
			expect(parsed, id).toStrictEqual(body);
		}
	});
});

/* ── join ────────────────────────────────────────────────────────────── */

describe('POST /api/rooms/:id/join', () => {
	it('joins an open room and is idempotent for a member', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		const first = await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		expect(first.status).toBe(200);
		expect((first.json() as { members: unknown[] }).members).toHaveLength(2);
		const again = await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		expect(again.status).toBe(200);
		expect(again.text).toBe(first.text);
	});

	it('lets a member back in with no password at all', async () => {
		const h = await openApp(await tempDir());
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Locked', password: PASSWORD } })
		).json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob', body: { password: PASSWORD } });
		const back = await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		expect(back.status).toBe(200);
		expect((back.json() as { members: unknown[] }).members).toHaveLength(2);
	});

	it('answers a wrong password and a missing room with the SAME bytes', async () => {
		const h = await openApp(await tempDir());
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Locked', password: PASSWORD } })
		).json() as import('../room/lobby.ts').MagicRoomView;

		const wrong = await call(h, 'POST', `/api/rooms/${created.id}/join`, {
			as: 'bob',
			body: { password: 'not-the-password' },
		});
		const missing = await call(h, 'POST', '/api/rooms/r-000000000000/join', {
			as: 'bob',
			body: { password: 'not-the-password' },
		});
		const noPassword = await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		const malformedId = await call(h, 'POST', '/api/rooms/NOT_AN_ID/join', { as: 'bob' });

		expect(wrong.status).toBe(404);
		expect(missing.status).toBe(wrong.status);
		expect(missing.text).toBe(wrong.text);
		expect(noPassword.status).toBe(wrong.status);
		expect(noPassword.text).toBe(wrong.text);
		expect(malformedId.status).toBe(wrong.status);
		expect(malformedId.text).toBe(wrong.text);
		// The refusal did not make bob a member.
		const room = (await call(h, 'GET', `/api/rooms/${created.id}`, { as: 'bob' })).json() as {
			members: unknown[];
		};
		expect(room.members).toHaveLength(1);
	});

	it('rate-limits attempts per caller, and the limit does not depend on the room', async () => {
		const h = await openApp(await tempDir());
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Locked', password: PASSWORD } })
		).json() as import('../room/lobby.ts').MagicRoomView;

		const statuses: number[] = [];
		for (let i = 0; i < roomsMod.JOIN_RATE_LIMIT.capacity + 2; i++) {
			statuses.push(
				(
					await call(h, 'POST', `/api/rooms/${created.id}/join`, {
						as: 'mallory',
						body: { password: `guess-${i}` },
					})
				).status,
			);
		}
		expect(statuses.slice(0, roomsMod.JOIN_RATE_LIMIT.capacity)).toEqual(
			Array.from({ length: roomsMod.JOIN_RATE_LIMIT.capacity }, () => 404),
		);
		expect(statuses.slice(roomsMod.JOIN_RATE_LIMIT.capacity)).toEqual([429, 429]);

		// Rate-limited on the guesser, not on the room or the server: another
		// friend is unaffected, and the right password still works for them.
		const bob = await call(h, 'POST', `/api/rooms/${created.id}/join`, {
			as: 'bob',
			body: { password: PASSWORD },
		});
		expect(bob.status).toBe(200);

		// And once limited, even the RIGHT password is refused — with the 429,
		// which is the one status that differs from NO_MATCH, and says nothing
		// about the room.
		const limited = await call(h, 'POST', `/api/rooms/${created.id}/join`, {
			as: 'mallory',
			body: { password: PASSWORD },
		});
		expect(limited.status).toBe(429);
	});
});

describe('POST /api/rooms rate limit', () => {
	it('answers 429 once a caller has made a burst of rooms, and only that caller', async () => {
		const h = await openApp(await tempDir());
		const { capacity } = roomsMod.ROOM_CREATE_RATE_LIMIT;
		const statuses: number[] = [];
		for (let i = 0; i < capacity + 1; i++) {
			statuses.push((await call(h, 'POST', '/api/rooms', { as: 'mallory', body: { name: `Spam ${i}` } })).status);
		}
		expect(statuses).toEqual([...Array.from({ length: capacity }, () => 201), 429]);
		expect(h.lobby.list()).toHaveLength(capacity);
		expect((await call(h, 'POST', '/api/rooms', { as: 'bob', body: { name: 'Mine' } })).status).toBe(201);
		expect(logged).toContainEqual({ event: 'room-create-refused', reason: 'rate-limited' });
	});
});

describe('Challenge rooms', () => {
	const LEGACY = 'tournament-legacy-2026-02-07';

	it('lists the catalogued Challenges with their standings', async () => {
		const h = await openApp(await tempDir(), { challenges: true });
		const res = await call(h, 'GET', '/api/rooms/challenges');
		expect(res.status).toBe(200);
		const { challenges: list } = res.json() as { challenges: { collection: string; standings: { player: string }[] }[] };
		expect(list.map((c) => c.collection)).toContain(LEGACY);
		expect(list.find((c) => c.collection === LEGACY)!.standings[0]!.player).toBe('Ozymandias17');
	});

	it('makes the caller a Challenge room of their own, seated as the player they chose and leading it', async () => {
		const h = await openApp(await tempDir(), { challenges: true });
		const res = await call(h, 'POST', '/api/rooms/challenge', { body: { collection: LEGACY, player: 'Stanshine', field: 'top8' } });
		expect(res.status, res.text).toBe(201);
		const body = RoomBodySchema.parse(res.json());
		expect(body.you).toMatchObject({ leader: true });
		expect(magicGame(body).pod!.seats.filter((s) => s !== null && isPodAi(s.memberId))).toHaveLength(7);
		expect(magicGame(body).pod!.seats.some((s) => s?.memberId === body.you!.id)).toBe(true);
		// Another member's is another room: a Challenge is not shared by its name.
		const bobs = await call(h, 'POST', '/api/rooms/challenge', { as: 'bob', body: { collection: LEGACY, player: 'Stanshine', field: 'top8' } });
		expect(bobs.status).toBe(201);
		expect(RoomBodySchema.parse(bobs.json()).id).not.toBe(body.id);
	});

	it('refuses an unknown event, a player outside the field, and a malformed body, making nothing', async () => {
		const h = await openApp(await tempDir(), { challenges: true });
		expect((await call(h, 'POST', '/api/rooms/challenge', { body: { collection: 'tournament-nope', player: 'Stanshine', field: 'top8' } })).status).toBe(400);
		expect((await call(h, 'POST', '/api/rooms/challenge', { body: { collection: LEGACY, player: 'Habsburger', field: 'top8' } })).status).toBe(400);
		expect((await call(h, 'POST', '/api/rooms/challenge', { body: { collection: LEGACY, player: 'Stanshine', field: 'top16' } })).status).toBe(400);
		expect(h.lobby.list()).toHaveLength(0);
	});

	it('counts against the same room-making limit as any room', async () => {
		const h = await openApp(await tempDir(), { challenges: true });
		const { capacity } = roomsMod.ROOM_CREATE_RATE_LIMIT;
		for (let i = 0; i < capacity; i++) expect((await call(h, 'POST', '/api/rooms', { as: 'mallory', body: { name: `Room ${i}` } })).status).toBe(201);
		expect((await call(h, 'POST', '/api/rooms/challenge', { as: 'mallory', body: { collection: LEGACY, player: 'Stanshine', field: 'top8' } })).status).toBe(429);
	});

	it('offers none on a server without a catalogue', async () => {
		const h = await openApp(await tempDir());
		expect((await call(h, 'GET', '/api/rooms/challenges')).json()).toEqual({ challenges: [] });
		expect((await call(h, 'POST', '/api/rooms/challenge', { body: { collection: LEGACY, player: 'Stanshine', field: 'top8' } })).status).toBe(404);
	});
});

/* ── the leader ──────────────────────────────────────────────────────── */

describe('PATCH /api/rooms/:id', () => {
	it('lets the leader change the game type and nobody else', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });

		const byMember = await call(h, 'PATCH', `/api/rooms/${created.id}`, {
			as: 'bob',
			body: { gameType: 'draft' },
		});
		expect(byMember.status).toBe(403);
		expect((byMember.json() as { error: string }).error).toContain('leader');
		expect(((await call(h, 'GET', `/api/rooms/${created.id}`)).json() as { gameType: string }).gameType).toBe(
			'constructed-1v1',
		);

		const byLeader = await call(h, 'PATCH', `/api/rooms/${created.id}`, {
			as: 'alice',
			body: { gameType: 'draft' },
		});
		expect(byLeader.status).toBe(200);
		expect((byLeader.json() as { gameType: string }).gameType).toBe('draft');

		const stranger = await call(h, 'PATCH', '/api/rooms/r-000000000000', {
			as: 'carol',
			body: { gameType: 'draft' },
		});
		expect(stranger.status).toBe(404);
		expect(stranger.json()).toEqual(roomsMod.NO_MATCH);

		const bad = await call(h, 'PATCH', `/api/rooms/${created.id}`, {
			as: 'alice',
			body: { gameType: 'chess' },
		});
		expect(bad.status).toBe(400);
	});
});

/* ── the room's pool, and who may move it (wave 25 §A) ───────────────── */

describe('PATCH /api/rooms/:id { settings }', () => {
	type View = import('../room/lobby.ts').MagicRoomView;

	it('lets the leader turn hand smoothing off, refuses anyone else, and keeps it across a restart', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } })).json() as View;
		expect(created.settings).toEqual({ handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		await call(h, 'POST', `/api/rooms/${created.id}/ready`, { as: 'bob', body: { ready: true } });

		const byMember = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'bob', body: { settings: { handSmoothing: false } } });
		expect(byMember.status).toBe(403);
		expect(byMember.json()).toEqual({ error: 'only the room leader can change the settings' });

		const byLeader = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { settings: { handSmoothing: false } } });
		expect(byLeader.status).toBe(200);
		const after = byLeader.json() as View;
		expect(after.settings).toEqual({ handSmoothing: false, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
		// Not a deck question, so bob is still ready.
		expect(after.members.map((m) => m.ready)).toEqual([false, true]);

		const restored = (await call(await openApp(dir), 'GET', `/api/rooms/${created.id}`)).json() as View;
		expect(restored.settings).toEqual({ handSmoothing: false, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
	});

	it('refuses a setting it does not know, a value that is not a boolean, and an empty or mixed body', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } })).json() as View;
		const cases: Array<[unknown, string]> = [
			[{ settings: { psychic: true } }, 'unknown setting(s): psychic'],
			[{ settings: { handSmoothing: 'off' } }, 'settings.handSmoothing must be a boolean'],
			[{ settings: { matchLength: 'bo3' } }, 'unknown setting(s): matchLength'],
			[{ settings: { sideboarding: true } }, 'unknown setting(s): sideboarding'],
			[{ settings: {} }, 'settings names no setting'],
			[{ settings: null }, 'settings must be an object'],
			[{ settings: { handSmoothing: false }, format: OLDEST_POOL }, 'patch one field at a time: gameType, format, settings or mode'],
		];
		for (const [body, error] of cases) {
			const res = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body });
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(res.json()).toEqual({ error });
		}
		const after = (await call(h, 'GET', `/api/rooms/${created.id}`)).json() as View;
		expect([after.settings, after.game!.format]).toEqual([{ handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null }, NEWEST_POOL]);
	});

	it('sizes a Constructed room’s series Bo1 and a draft room’s Bo3', async () => {
		const h = await openApp(await tempDir());
		const constructed = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } })).json() as View;
		expect(constructed.tables[0]?.series).toMatchObject({ length: 1, phase: 'seating' });
		const draft = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Draft room', gameType: 'draft' } })).json() as View;
		expect(draft.settings).toEqual({ handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true, ruleset: null });
		expect(draft.tables[0]?.series).toMatchObject({ length: 3 });
	});
});

describe('a room always has at least one table', () => {
	type View = import('../room/lobby.ts').MagicRoomView;

	it("gives a new room one table, its creator seated, 'seating', with the first table's id stable across a restart", async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } })).json() as View;
		expect(created.tables).toHaveLength(1);
		expect(created.tables[0]?.players).toHaveLength(1);
		expect(created.tables[0]).toMatchObject({
			matchId: null,
			series: { length: 1, wins: [0, 0], games: [], phase: 'seating' },
		});
		expect(created.matchId).toBeNull();
		const restored = (await call(await openApp(dir), 'GET', `/api/rooms/${created.id}`)).json() as View;
		expect(restored.tables[0]?.id).toBe(created.tables[0]?.id);
	});
});

describe('PATCH /api/rooms/:id { format }', () => {
	it('refuses a non-leader with not-leader and changes nothing', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });

		const byMember = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'bob', body: { format: OLDEST_POOL } });
		expect(byMember.status).toBe(403);
		expect((byMember.json() as { error: string }).error).toBe('only the room leader can change the format');
		expect(((await call(h, 'GET', `/api/rooms/${created.id}`)).json() as { game: { format: string } }).game.format).toBe(NEWEST_POOL);

		// A friend who is not even in the room gets the same 403 for a room that
		// exists, and the shared 404 for one that does not.
		expect((await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'carol', body: { format: OLDEST_POOL } })).status).toBe(403);
		const missing = await call(h, 'PATCH', '/api/rooms/r-000000000000', { as: 'carol', body: { format: OLDEST_POOL } });
		expect(missing.status).toBe(404);
		expect(missing.json()).toEqual(roomsMod.NO_MATCH);

		const byLeader = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { format: OLDEST_POOL } });
		expect(byLeader.status).toBe(200);
		expect((byLeader.json() as { game: { format: string } }).game.format).toBe(OLDEST_POOL);
	});

	it('clears both readiness flags and every deck hold when the pool changes', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		const bob = ((await call(h, 'GET', `/api/rooms/${created.id}`)).json() as import('../room/lobby.ts').MagicRoomView)
			.members[1].id;
		await call(h, 'POST', `/api/rooms/${created.id}/ready`, { as: 'alice', body: { ready: true } });
		await call(h, 'POST', `/api/rooms/${created.id}/ready`, { as: 'bob', body: { ready: true } });
		// The TABLE's ready flag and deck verdict live in the per-member blob
		// `http/routes.ts` owns. The lobby does not read its shape; it drops it.
		h.lobby.setPlayerState(created.id, created.creator, { v: 1, ready: true, verdict: { legal: true } });
		h.lobby.setPlayerState(created.id, bob, { v: 1, ready: true, verdict: { legal: true } });

		const patched = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { format: OLDEST_POOL } });
		expect(patched.status).toBe(200);
		const after = patched.json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.game!.format).toBe(OLDEST_POOL);
		// The room's flag, for everybody including the leader who changed it.
		expect(after.members.map((m) => m.ready)).toEqual([false, false]);
		// And the table's, which is the whole hold: a verdict is a verdict in one
		// pool, and this one was taken in the pool that just went away.
		expect(h.lobby.playerState(created.id, created.creator)).toBeUndefined();
		expect(h.lobby.playerState(created.id, bob)).toBeUndefined();
		// Cleared on disk too, and the new pool came back with the room.
		const second = await openApp(dir);
		const restored = (await call(second, 'GET', `/api/rooms/${created.id}`)).json() as import('../room/lobby.ts').MagicRoomView;
		expect(restored.game!.format).toBe(OLDEST_POOL);
		expect(restored.members.map((m) => m.ready)).toEqual([false, false]);
		expect(second.lobby.playerState(created.id, created.creator)).toBeUndefined();
	});

	it('changes nothing when the pool it is set to is the one it is on', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${created.id}/ready`, { as: 'alice', body: { ready: true } });
		// Selecting the option that is already selected must not un-ready the table.
		const same = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { format: NEWEST_POOL } });
		expect(same.status).toBe(200);
		expect((same.json() as import('../room/lobby.ts').MagicRoomView).members.map((m) => m.ready)).toEqual([true]);
	});

	it('refuses both fields in one body, a blank format, and lands neither half', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		const cases: Array<[unknown, string]> = [
			[{ gameType: 'draft', format: OLDEST_POOL }, 'patch one field at a time: gameType, format, settings or mode'],
			[{ format: '' }, 'format must be a format id'],
			[{ format: '   ' }, 'format must be a format id'],
			[{ format: null }, 'format must be a format id'],
			[{ format: 7 }, 'format must be a format id'],
			[{ format: OLDEST_POOL, sneaky: true }, 'unknown field(s): sneaky'],
		];
		for (const [body, error] of cases) {
			const res = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body });
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(res.json()).toEqual({ error });
		}
		// Neither half of the two-field body landed.
		const after = (await call(h, 'GET', `/api/rooms/${created.id}`)).json() as import('../room/lobby.ts').MagicRoomView;
		expect([after.gameType, after.game!.format]).toEqual(['constructed-1v1', NEWEST_POOL]);
	});

	/**
	 * A room is never put on a pod (operator, 2026-10-20). A room on
	 * `draft:<podId>` tied its table to the pod's socket, which answers nobody
	 * once the pod's room has closed, so no deck ever loaded. A drafted deck is
	 * played on Free pick, from "My decks".
	 */
	it('refuses every draft: format, a real pod id included', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;

		for (const format of ['draft:amber-lantern-k7q4', 'draft:', 'draft:../../etc/passwd', 'draft:Amber-Lantern']) {
			const res = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { format } });
			expect(res.status, format).toBe(400);
			expect((res.json() as { error: string }).error).toBe('format must be a format id: a drafted deck is played in Free play');
		}
		const after = (await call(h, 'GET', `/api/rooms/${created.id}`)).json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.game!.format).toBe(created.game!.format);
		expect(after.game!.format.startsWith('draft:')).toBe(false);
	});

	it('refuses to move the pool while a draft is running', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } });
		for (let seat = 1; seat < 8; seat++) await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat } });
		await approvePlan(h, room.id);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'alice' })).status).toBe(200);

		const patched = await call(h, 'PATCH', `/api/rooms/${room.id}`, { as: 'alice', body: { format: OLDEST_POOL } });
		expect(patched.status).toBe(409);
		expect((patched.json() as { error: string }).error).toBe('this room is drafting; the format cannot change now');
		const after = (await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.game!.format).toBe(NEWEST_POOL);
		expect(after.members.map((m) => m.ready)).toEqual([true]);
	});
});

/* ── the pool choice (wave 73 §A) ─────────────────────────────────────── */

describe('PUT /api/rooms/:id/pod/plan', () => {
	const PLAN: DraftPlan = {
		rounds: [
			{ kind: 'cube', cubeId: 'legacy' },
			{ kind: 'cube', cubeId: 'legacy' },
			{ kind: 'cube', cubeId: 'legacy' },
		],
	};

	it('is the leader\'s, lobby phase only: a non-leader gets 403, a stranger 404, and the leader\'s choice reads back', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });

		expect((await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'carol', body: { plan: PLAN } })).status).toBe(404);
		expect((await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'bob', body: { plan: PLAN } })).status).toBe(403);

		const ok = await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: PLAN } });
		expect(ok.status).toBe(200);
		expect((ok.json() as import('../room/lobby.ts').MagicRoomView).game!.pod?.plan).toEqual(PLAN);
		expect((ok.json() as import('../room/lobby.ts').MagicRoomView).game!.pod?.roundNames).toEqual(['legacy', 'legacy', 'legacy']);

		const after = (await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.game!.pod?.plan).toEqual(PLAN);
	});

	/*
	 * Wave 74 §E: "PUT /api/rooms/:id/pod/plan stops refusing kind: 'set'" —
	 * the blast-radius table's own words. `openApp`'s default `checkPlan` is
	 * always-ok regardless of source kind, so this is purely the ROUTE no
	 * longer 400ing a set source before `checkPlan` ever runs; set verdicts
	 * for real are `room/plan.test.ts`'s job.
	 */
	it('accepts a kind: \'set\' source — the 400 refusal this wave removes — and a mixed plan names each round, which the display name joins', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Set night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;

		const allSetCube = { rounds: [{ kind: 'set', code: 'ISD', style: 'set-cube' }, { kind: 'set', code: 'ISD', style: 'set-cube' }, { kind: 'set', code: 'ISD', style: 'set-cube' }] };
		const allRes = await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: allSetCube } });
		expect(allRes.status).toBe(200);
		expect((allRes.json() as import('../room/lobby.ts').MagicRoomView).game!.pod?.plan).toEqual(allSetCube);

		const mixed: DraftPlan = { rounds: [{ kind: 'set', code: 'ALA', style: 'realistic' }, { kind: 'set', code: 'ALA', style: 'realistic' }, { kind: 'set', code: 'ARB', style: 'realistic' }] };
		const mixedRes = await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: mixed } });
		expect(mixedRes.status).toBe(200);
		const roundNames = (mixedRes.json() as import('../room/lobby.ts').MagicRoomView).game!.pod?.roundNames ?? null;
		expect(roundNames).toEqual(['ALA', 'ALA', 'ARB']);
		expect(planDisplayName(mixed, roundNames!)).toBe(['ALA · Realistic', 'ALA · Realistic', 'ARB · Realistic'].join(' / '));
	});

	it('a refused verdict is 409 { verdict } and leaves the room\'s plan unchanged', async () => {
		const refusal: PoolVerdict = { ok: false, unplayable: ['Not A Real Card'], missingText: [] };
		const h = await openApp(await tempDir(), { checkPlan: async () => refusal });
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		const before = room.game!.pod?.plan;

		const res = await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: PLAN } });
		expect(res.status).toBe(409);
		expect(res.json()).toEqual({ verdict: refusal });

		const after = (await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.game!.pod?.plan).toEqual(before);
	});

	it('refuses once the draft has started — the pool is fixed', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } });
		for (let seat = 1; seat < 8; seat++) await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat } });
		await approvePlan(h, room.id);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'alice' })).status).toBe(200);

		const res = await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: PLAN } });
		expect(res.status).toBe(409);
	});
});

/*
 * Acceptance 2c: a set source's verdict, run for REAL (`room/plan.ts`'s own
 * `checkPlan`/`checkSetSource`/`checkCards`), at the ROUTE — not the always-ok
 * fake every other test in this file uses. Only the Forge/catalog boundary is
 * faked (`SetLookup`/`ForgeChecker`), the same discipline `room/plan.test.ts`
 * itself uses. Two cases: Forge calls a name unplayable, and the catalog
 * cannot resolve a name at all (`missingText`) — both must refuse 409 with
 * the verdict naming the card.
 */
describe('PUT /api/rooms/:id/pod/plan — a set source, through the REAL verdict (Acceptance 2c)', () => {
	function card(name: string, overrides: Partial<DraftCard> = {}): DraftCard {
		return {
			cardId: name,
			name,
			manaCost: [],
			manaValue: 0,
			colors: [],
			typeLine: 'Creature — Test',
			oracleText: '',
			setCode: 'TST',
			collectorNumber: '1',
			rarity: 'common',
			...overrides,
		};
	}

	const EMPTY_CUBES: CubeLookup = { list: () => [], cards: () => null, setVerdict: () => undefined };

	async function openRealVerdictApp(sets: SetLookup, forge: ForgeChecker): Promise<Harness> {
		return openApp(await tempDir(), { checkPlan: (plan) => realCheckPlan(plan, { cubes: EMPTY_CUBES, sets, forge }) });
	}

	it('an unplayable name (Forge\'s check) refuses 409 with the verdict naming it', async () => {
		const sets: SetLookup = {
			cardsFor: async (code) => (code === 'ISD' ? [card('Good Card'), card('Bad Card')] : null),
			cachedVerdict: () => null,
			setVerdict: () => undefined,
		};
		const forge: ForgeChecker = { check: async (names) => names.filter((n) => n === 'Bad Card') };
		const h = await openRealVerdictApp(sets, forge);
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Set night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;

		const plan: PoolSource[] = [{ kind: 'set', code: 'ISD', style: 'realistic' }, { kind: 'set', code: 'ISD', style: 'realistic' }, { kind: 'set', code: 'ISD', style: 'realistic' }];
		const res = await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: { rounds: plan } } });
		expect(res.status).toBe(409);
		expect(res.json()).toEqual({ verdict: { ok: false, unplayable: ['Bad Card'], missingText: [] } });
	});

	it('a name the catalog could never resolve refuses 409 with missingText naming it, never reaching Forge for it', async () => {
		const checked: string[][] = [];
		const sets: SetLookup = {
			cardsFor: async (code) => (code === 'ALA' ? [card('Good Card'), { ...card('Mystery Card'), typeLine: '' }] : null),
			cachedVerdict: () => null,
			setVerdict: () => undefined,
		};
		const forge: ForgeChecker = {
			check: async (names) => {
				checked.push([...names]);
				return [];
			},
		};
		const h = await openRealVerdictApp(sets, forge);
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Set night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;

		const plan: PoolSource[] = [{ kind: 'set', code: 'ALA', style: 'set-cube' }, { kind: 'set', code: 'ALA', style: 'set-cube' }, { kind: 'set', code: 'ALA', style: 'set-cube' }];
		const res = await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: { rounds: plan } } });
		expect(res.status).toBe(409);
		expect(res.json()).toEqual({ verdict: { ok: false, unplayable: [], missingText: ['Mystery Card'] } });
		// The unresolved name never went to Forge — only the resolved one did.
		expect(checked).toEqual([['Good Card']]);
	});
});

/* ── closed pod seats ───────────────────────────────────────────────── */

describe('the seat routes: core’s `/seats/*`, the only ones', () => {
	it('sit, stand (no body), bot-on, bot-off and close/open, with a taken seat 409 and the leader’s ops 403 to anyone else', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } })).json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });
		const seats = (as: string, op: string, body?: unknown) => call(h, 'POST', `/api/rooms/${room.id}/seats/${op}`, { as, ...(body === undefined ? {} : { body }) });
		const seatsOf = (r: Reply) => (r.json() as import('../room/lobby.ts').MagicRoomView).game!.pod!.seats.map((s) => s?.memberId ?? null);

		const taken = await seats('bob', 'sit', { seat: 0 });
		expect(taken.status).toBe(409);
		expect((taken.json() as { error: string }).error).toBe('that seat is already taken');
		const stood = await seats('bob', 'stand');
		expect(stood.status).toBe(200);
		expect(seatsOf(stood)[1]).toBeNull();
		expect((await seats('bob', 'sit', { seat: 3 })).status).toBe(200);

		expect((await seats('bob', 'bot-on', { seat: 1 })).status).toBe(403);
		const ai = await seats('alice', 'bot-on', { seat: 1 });
		expect(ai.status).toBe(200);
		expect(seatsOf(ai)[1]).toMatch(/^ai/);
		expect((await seats('alice', 'bot-on', { seat: 3 })).status).toBe(409);
		expect(seatsOf(await seats('alice', 'bot-off', { seat: 1 }))[1]).toBeNull();

		expect((await seats('bob', 'close', { seat: 7, closed: true })).status).toBe(403);
		expect(seatsOf(await seats('alice', 'close', { seat: 7, closed: true }))[7]).toBe('closed');
		expect(seatsOf(await seats('alice', 'close', { seat: 7, closed: false }))[7]).toBeNull();

		// Magic's own copies of these four are gone.
		for (const op of ['sit', 'stand', 'ai', 'close']) expect((await call(h, 'POST', `/api/rooms/${room.id}/pod/${op}`, { as: 'alice', body: {} })).status).toBe(404);
	});
});

describe('POST /api/rooms/:id/seats/close', () => {
	it('is the owner’s, before the draft: a member who is not gets 403, a stranger 404, a bad body 400, and the seat reads closed', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });
		const close = (as: string, body: unknown) => call(h, 'POST', `/api/rooms/${room.id}/seats/close`, { as, body });

		expect((await close('carol', { seat: 7, closed: true })).status).toBe(404);
		expect((await close('bob', { seat: 7, closed: true })).status).toBe(403);
		expect((await close('alice', { seat: 64, closed: true })).status).toBe(400);
		expect((await close('alice', { seat: 7, closed: 'yes' })).status).toBe(400);
		const ok = await close('alice', { seat: 7, closed: true });
		expect(ok.status).toBe(200);
		expect((ok.json() as import('../room/lobby.ts').MagicRoomView).game!.pod?.seats[7]).toEqual({ memberId: 'closed', name: '' });
		expect((await close('alice', { seat: 7, closed: false })).status).toBe(200);
	});
});

/* ── close ───────────────────────────────────────────────────────────── */

describe('POST /api/rooms/:id/close', () => {
	it('is the owner’s: a member who is not gets 403, a stranger 404, and the owner’s close forgets the room', async () => {
		const closed: string[] = [];
		const h = await openApp(await tempDir(), { closed: (id) => void closed.push(id) });
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });

		expect((await call(h, 'POST', `/api/rooms/${room.id}/close`, { as: 'carol' })).status).toBe(404);
		const bob = await call(h, 'POST', `/api/rooms/${room.id}/close`, { as: 'bob' });
		expect(bob.status).toBe(403);
		expect((bob.json() as { error: string }).error).toBe('only the room owner can close it');
		expect((await call(h, 'POST', `/api/rooms/${room.id}/close`, { as: 'alice', body: { now: true } })).status).toBe(400);
		expect(closed).toEqual([]);

		expect((await call(h, 'POST', `/api/rooms/${room.id}/close`, { as: 'alice' })).status).toBe(200);
		expect(closed).toEqual([room.id]);
		expect((await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'alice' })).status).toBe(404);
	});
});

/* ── the caller's own row ────────────────────────────────────────────── */

describe('you', () => {
	it('is true for exactly one member, in the list and in the room', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });

		type Body = import('../room/lobby.ts').MagicRoomView & { you: { id: string; leader: boolean; ready: boolean } };
		const asUser = async (who: string): Promise<Body> =>
			(await call(h, 'GET', `/api/rooms/${created.id}`, { as: who })).json() as Body;

		expect((await asUser('alice')).you).toMatchObject({ leader: true, ready: false });
		expect((await asUser('bob')).you).toMatchObject({ leader: false, ready: false });
		// A friend who is not in the room at all is neither.
		expect((await asUser('carol')).you).toMatchObject({ leader: false, ready: false });
		// And each is told their own member id, the one the room's tables name them by.
		const room = await asUser('alice');
		expect(room.you.id).toBe(room.leader);
		expect((await asUser('bob')).you.id).toBe(room.members.find((m) => m.id !== room.leader)?.id);
		// Exactly one, counted rather than asserted twice.
		const leaders = ['alice', 'bob', 'carol'].map(async (who) => (await asUser(who)).you.leader);
		expect((await Promise.all(leaders)).filter(Boolean)).toHaveLength(1);

		// The list carries it too, so the front page needs no second request.
		const listed = ((await call(h, 'GET', '/api/rooms', { as: 'bob' })).json() as { rooms: Body[] }).rooms;
		expect(listed.map((r) => r.you)).toMatchObject([{ leader: false, ready: false }]);
	});

	it('follows your OWN ready flag, which is what a reload could not tell', async () => {
		// Wave 23's gap: after a reload the room screen knew somebody was ready and
		// not whether it was you, so the button relabelled itself and could not
		// stand down in one click.
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });

		type You = { leader: boolean; ready: boolean };
		const readied = await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'bob', body: { ready: true } });
		// The answer to the ready call is bob's own row.
		expect((readied.json() as { you: You }).you).toMatchObject({ leader: false, ready: true });
		// Alice sees a ready member and is not ready herself — the distinction the
		// screen could not draw.
		const alice = (await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'alice' })).json() as {
			you: You;
			members: { ready: boolean }[];
		};
		expect(alice.you).toMatchObject({ leader: true, ready: false });
		expect(alice.members.map((m) => m.ready)).toEqual([false, true]);
		// And standing down is one click, with the flag to prove it.
		const down = await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'bob', body: { ready: false } });
		expect((down.json() as { you: You }).you).toMatchObject({ leader: false, ready: false });
	});
});

/* ── clientMode has no update path ───────────────────────────────────── */

describe('a room’s clientMode', () => {
	it('is refused by every route but create, and survives every one of them unchanged', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const created = (
			await call(h, 'POST', '/api/rooms', {
				as: 'alice',
				body: { name: 'Forge night', clientMode: 'streamed' },
			})
		).json() as import('../room/lobby.ts').MagicRoomView;
		expect(created.game!.clientMode).toBe('streamed');

		// No route other than POST /api/rooms takes the field. Each of these
		// allow-lists its own body keys, so the answer is a stated 400 rather
		// than a write that silently lands or silently does not.
		const refusals: Array<[string, string]> = [
			['PATCH', `/api/rooms/${created.id}`],
			['POST', `/api/rooms/${created.id}/join`],
		];
		for (const [method, path] of refusals) {
			const res = await call(h, method, path, { as: 'alice', body: { clientMode: 'builtin' } });
			expect(res.status, `${method} ${path}`).toBe(400);
			expect(res.json()).toEqual({ error: 'unknown field(s): clientMode' });
		}
		// …including a PATCH that smuggles it alongside a field that IS allowed.
		const smuggled = await call(h, 'PATCH', `/api/rooms/${created.id}`, {
			as: 'alice',
			body: { gameType: 'draft', clientMode: 'builtin' },
		});
		expect(smuggled.status).toBe(400);
		expect(smuggled.json()).toEqual({ error: 'unknown field(s): clientMode' });
		// And it was refused WHOLE: the allowed half did not land either.
		expect(((await call(h, 'GET', `/api/rooms/${created.id}`)).json() as { gameType: string }).gameType).toBe(
			'constructed-1v1',
		);

		// Now every mutating route that DOES exist, run for real. None of them
		// may move the mode.
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });
		await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { gameType: 'draft' } });
		h.lobby.setPlayerState(created.id, created.creator, { deck: 'mono-red' });
		h.lobby.setTableMatch(created.id, created.tables[0]!.id, 'match-9');

		const after = (await call(h, 'GET', `/api/rooms/${created.id}`)).json() as { game: { clientMode: string } };
		expect(after.game.clientMode).toBe('streamed');
		// Across a restart too, so nothing above persisted a room that lost it.
		const second = await openApp(dir);
		expect(
			((await call(second, 'GET', `/api/rooms/${created.id}`)).json() as { game: { clientMode: string } }).game.clientMode,
		).toBe('streamed');
	});
});

/* ── the password never escapes ──────────────────────────────────────── */

describe('the password', () => {
	it('never appears in a response body or a log line, and neither do its hash and salt', async () => {
		const dir = await tempDir();
		const spies = {
			log: vi.spyOn(console, 'log').mockImplementation(() => {}),
			info: vi.spyOn(console, 'info').mockImplementation(() => {}),
			warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
			error: vi.spyOn(console, 'error').mockImplementation(() => {}),
			debug: vi.spyOn(console, 'debug').mockImplementation(() => {}),
		};
		const h = await openApp(dir);
		const bodies: string[] = [];
		const record = (r: Reply): Reply => {
			bodies.push(r.text);
			return r;
		};

		const created = record(
			await call(h, 'POST', '/api/rooms', {
				as: 'alice',
				body: { name: 'Locked', password: PASSWORD },
			}),
		).json() as import('../room/lobby.ts').MagicRoomView;
		record(await call(h, 'GET', '/api/rooms', { as: 'bob' }));
		record(await call(h, 'GET', `/api/rooms/${created.id}`, { as: 'bob' }));
		record(
			await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob', body: { password: 'wrong' } }),
		);
		record(
			await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob', body: { password: PASSWORD } }),
		);
		record(await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { gameType: 'draft' } }));
		// A malformed body carrying the password: `JSON.parse`'s own message
		// quotes the input, and express's default error handler prints it.
		record(
			await call(h, 'POST', '/api/rooms', {
				as: 'alice',
				raw: `{"name": "x", "password": "${PASSWORD}"`,
			}),
		);
		// …and a room re-read from disk by a second lobby, whose restore path
		// touches the stored hash.
		const second = await openApp(dir);
		record(await call(second, 'GET', '/api/rooms', { as: 'bob' }));

		const secret = await storedSecret(dir);
		const consoleText = Object.values(spies)
			.flatMap((spy) => spy.mock.calls)
			.map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
			.join('\n');
		const captured = [...bodies, JSON.stringify(logged), consoleText].join('\n');

		// The lobby and the router DID speak — otherwise this test proves nothing.
		expect(logged.length).toBeGreaterThan(0);
		expect(logged.some((e) => e.event === 'room-created')).toBe(true);

		for (const needle of [PASSWORD, secret.hash, secret.salt]) {
			expect(captured).not.toContain(needle);
		}
		// Not even a fragment: the first 16 characters of the hash would be
		// plenty for an offline attempt.
		expect(captured).not.toContain(secret.hash.slice(0, 16));
		expect(captured).not.toContain(secret.salt.slice(0, 16));
		// The plaintext is not on disk either, under any of its forms.
		const stored = readdirSync(dir)
			.filter((f) => f.endsWith('.json'))
			.map((f) => readFileSync(join(dir, f), 'utf8'))
			.join('\n');
		expect(stored).not.toContain(PASSWORD);
		expect(stored).toContain(secret.hash);
	});

	it('answers a malformed JSON body without echoing it', async () => {
		const h = await openApp(await tempDir());
		const res = await call(h, 'POST', '/api/rooms', {
			as: 'alice',
			raw: `{"name": "x", "password": "${PASSWORD}"`,
		});
		expect(res.status).toBe(400);
		expect(res.json()).toEqual({ error: 'body is not valid JSON' });
		expect(res.text).not.toContain(PASSWORD);
	});
});

/* ── the lobby itself ────────────────────────────────────────────────── */

describe('the lobby', () => {
	it('holds per-member state for lane C, and refuses it for a non-member', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;

		expect(h.lobby.playerState(created.id, created.creator)).toBeUndefined();
		expect(h.lobby.setPlayerState(created.id, 'fk:nobody', { deck: 'x' })).toBe(false);
		expect(h.lobby.setPlayerState('r-000000000000', created.creator, { deck: 'x' })).toBe(false);
		expect(h.lobby.setPlayerState(created.id, created.creator, { deck: 'x', ready: false })).toBe(true);
		expect(h.lobby.playerState(created.id, created.creator)).toEqual({ deck: 'x', ready: false });
		// A clone, not the stored object.
		const state = h.lobby.playerState(created.id, created.creator) as { deck: string };
		state.deck = 'mutated';
		expect(h.lobby.playerState(created.id, created.creator)).toEqual({ deck: 'x', ready: false });

		const firstTable = created.tables[0]!.id;
		expect(h.lobby.setTableMatch('r-000000000000', firstTable, 'm1')).toBe(false);
		expect(h.lobby.setTableMatch(created.id, firstTable, 'm1')).toBe(true);
		expect(magicView(h.lobby.get(created.id))?.matchId).toBe('m1');
		expect(h.lobby.releaseTableMatch(created.id, firstTable)).toBe(true);
		expect(magicView(h.lobby.get(created.id))?.matchId).toBeNull();

		expect(h.lobby.isMember(created.id, created.creator)).toBe(true);
		expect(h.lobby.isMember(created.id, 'fk:nobody')).toBe(false);
		expect(h.lobby.isMember('r-000000000000', created.creator)).toBe(false);
		expect(h.lobby.get('r-000000000000')).toBeUndefined();
	});

	it('lists newest first even for rooms made in the same millisecond, across a restart', async () => {
		// A frozen clock is the worst case, and it is not hypothetical: two
		// rooms created in one click tied on `createdAt`, and the tie-break is
		// the random room id, so the front page's order flipped run to run.
		const dir = await tempDir();
		const caller = { id: 'fk:1111111111111111', name: 'user-alice', userId: 'uid-user-alice' };
		const first = await lobbyMod.openLobby({ dir, now: () => 1_000 });
		for (const name of ['one', 'two', 'three']) {
			const made = first.create(caller, { name, gameType: 'constructed-1v1', clientMode: 'builtin' });
			expect(made.ok).toBe(true);
		}
		expect(first.list().map((r) => r.name)).toEqual(['three', 'two', 'one']);
		expect(new Set(first.list().map((r) => r.createdAt)).size).toBe(3);

		const second = await lobbyMod.openLobby({ dir, now: () => 1_000 });
		expect(second.list().map((r) => r.name)).toEqual(['three', 'two', 'one']);
		// A room created AFTER the restart still sorts first.
		expect(second.create(caller, { name: 'four', gameType: 'draft', clientMode: 'builtin' }).ok).toBe(true);
		expect(second.list().map((r) => r.name)).toEqual(['four', 'three', 'two', 'one']);
	});

	it('quarantines a record it cannot read instead of dropping or half-applying it', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Doomed', password: PASSWORD } });
		const secret = await storedSecret(dir);
		const file = readdirSync(dir).filter((f) => f.endsWith('.json'))[0];
		const { writeFileSync } = await import('node:fs');
		// Truncated mid-write, inside the stored hash: it parses as far as looking
		// plausible and then does not, and the parser's message quotes what it saw.
		writeFileSync(join(dir, file), readFileSync(join(dir, file), 'utf8').slice(0, -20));

		const after = await openApp(dir);
		expect(((await call(after, 'GET', '/api/rooms')).json() as { rooms: unknown[] }).rooms).toEqual([]);
		const quarantined = logged.filter((e) => e.event === 'room-quarantined');
		expect(quarantined).toHaveLength(1);
		// The reason names what was wrong, never the bytes — which held the hash.
		expect(JSON.stringify(quarantined)).not.toContain(secret.hash.slice(0, 16));
		expect(readdirSync(join(dir, 'quarantine')).some((f) => f.endsWith('.json'))).toBe(true);
	});
});

/* ── readiness and the start, over the wire ──────────────────────────── */

describe('POST /api/rooms/:id/ready', () => {
	it('sets a member’s flag and returns the whole room', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });

		const res = await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'bob', body: { ready: true } });
		expect(res.status).toBe(200);
		const after = res.json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.members.map((m) => [m.name, m.ready])).toEqual([
			['user-alice', false],
			['user-bob', true],
		]);
		// Standing down again is the same route.
		const down = await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'bob', body: { ready: false } });
		expect((down.json() as import('../room/lobby.ts').MagicRoomView).members.map((m) => m.ready)).toEqual([false, false]);
	});

	it('answers a non-member with the SAME 404 as a missing room and a malformed id', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;

		// carol is friend tier and can SEE the room in the list. She is not a
		// member of it, and the answer must not tell her the difference between
		// that and a room that does not exist — a 403 here would be an oracle.
		const nonMember = await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'carol', body: { ready: true } });
		const missing = await call(h, 'POST', '/api/rooms/r-000000000000/ready', { as: 'carol', body: { ready: true } });
		const malformed = await call(h, 'POST', '/api/rooms/NOT_AN_ID/ready', { as: 'carol', body: { ready: true } });
		expect([nonMember.status, missing.status, malformed.status]).toEqual([404, 404, 404]);
		// Byte-identical, not merely equal-looking.
		expect(nonMember.text).toBe(missing.text);
		expect(nonMember.text).toBe(malformed.text);
		expect(nonMember.json()).toEqual(roomsMod.NO_MATCH);
		// And nothing was written: alice is still the only member, still not ready.
		expect(
			((await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView).members,
		).toHaveLength(1);
	});

	it('allow-lists its body, and refuses a caller the edge could not name', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		const cases: Array<[unknown, string]> = [
			[{}, 'ready must be a boolean'],
			[{ ready: 'yes' }, 'ready must be a boolean'],
			[{ ready: 1 }, 'ready must be a boolean'],
			[{ ready: true, sneaky: 1 }, 'unknown field(s): sneaky'],
			[{ ready: true, clientMode: 'streamed' }, 'unknown field(s): clientMode'],
			[[], 'body must be a JSON object'],
		];
		for (const [body, error] of cases) {
			const res = await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body });
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(res.json()).toEqual({ error });
		}
		expect(((await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView).members[0].ready).toBe(false);

		const ghost = await call(h, 'POST', `/api/rooms/${room.id}/ready`, {
			headers: anonymousHeaders(),
			body: { ready: true },
		});
		expect(ghost.status).toBe(403);
		expect((ghost.json() as { error: string }).error).toContain('the edge did not name you');
	});
});

/* ── R16: leave, and the leader handoff ─────────────────────────────────── */

describe('POST /api/rooms/:id/leave', () => {
	it('removes the member and answers the room, with no body required', async () => {
		const dir = await tempDir();
		const h = await openApp(dir);
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });

		const res = await call(h, 'POST', `/api/rooms/${room.id}/leave`, { as: 'bob' });
		expect(res.status).toBe(200);
		const after = res.json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.members.map((m) => m.name)).toEqual(['user-alice']);
		// Bob's own row says he is no longer the leader and no longer ready —
		// true either way, since he is not a member any more.
		const asBob = (await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'bob' })).json() as {
			you: { leader: boolean; ready: boolean };
		};
		expect(asBob.you).toMatchObject({ leader: false, ready: false });

		// And it is persisted: still gone after a restart, over the SAME dir.
		const reopened = await openApp(dir);
		expect(
			(reopened.lobby.get(room.id) as import('../room/lobby.ts').MagicRoomView | undefined)?.members.map((m) => m.id),
		).toEqual([room.creator]);
	});

	it('a tournament entrant who leaves mid-round, and says so, has dropped out: their forfeited game is handed on to end, theirs to lose', async () => {
		const forfeits: { roomId: string; tableId: string; loser: string; matches: readonly string[] }[] = [];
		const h = await openApp(await tempDir(), { forfeited: (roomId, tableId, loser, matches) => void forfeits.push({ roomId, tableId, loser, matches }) });
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Leave night', gameType: 'constructed-1v1', mode: 'classic', modeOptions: {} } })).json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });
		const ids = h.lobby.get(room.id)!.members.map((m) => m.id);
		expect(h.lobby.setSettings(room.id, ids[0]!, { tournament: true }).ok).toBe(true);
		ids.forEach((id, seat) => expect(h.lobby.sitSeat(room.id, id, seat).ok).toBe(true));
		const checks: import('../room/pods.ts').GameHooks = { draftComplete: () => true, built: () => true, seatState: () => null, holdsSeriesDeck: () => true, roundNamesOf: () => ['', '', ''], hasLegalSeatDeck: () => true, currentTournamentDeck: () => null, seatTournamentDeck: () => {} };
		h.lobby.useGameType('constructed-1v1', checks);
		h.lobby.useGameType('draft', checks);
		const started = h.lobby.startDraft(room.id, ids[0]!);
		if (!started.ok) throw new Error(started.reason);
		const tableId = started.room.game!.pod!.pairings[0]!.tableId;
		expect(h.lobby.setTableMatch(room.id, tableId, 'm-0000000000a1')).toBe(true);

		// A leave nobody asked for (a result screen's Main menu, the page's top bar) costs nothing: refused, still in.
		const unasked = await call(h, 'POST', `/api/rooms/${room.id}/leave`, { as: 'bob' });
		expect(unasked.status).toBe(409);
		expect(unasked.json()).toMatchObject({ reason: 'drops' });
		expect(h.lobby.isMember(room.id, ids[1]!), 'still a member').toBe(true);
		expect(h.lobby.get(room.id)!.game!.pod!.dropped, 'still in the tournament').toEqual([]);
		expect(forfeits).toEqual([]);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/leave?drop=1`, { as: 'bob' })).status).toBe(200);
		expect(forfeits).toEqual([{ roomId: room.id, tableId, loser: ids[1], matches: ['m-0000000000a1'] }]);
		expect(h.lobby.get(room.id)!.game!.pod).toMatchObject({ dropped: [ids[1]], phase: 'done' });
		expect((await call(h, 'POST', `/api/rooms/${room.id}/leave`, { as: 'alice' })).status).toBe(200);
		expect(forfeits, 'the pod is over: nothing more to forfeit').toHaveLength(1);
	});

	it('keeps the leader leading when they leave, and when they are back; nobody else is handed it', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night' } })).json() as
			import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'carol' });
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });

		const left = await call(h, 'POST', `/api/rooms/${room.id}/leave`, { as: 'alice' });
		expect(left.status).toBe(200);
		const after = left.json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.leader).toBe(room.leader);
		expect(after.members.map((m) => m.name)).toEqual(['user-carol', 'user-bob']);

		const asCarol = (await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'carol' })).json() as {
			you: { leader: boolean };
		};
		expect(asCarol.you.leader).toBe(false);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'alice' })).status).toBe(200);
		const asAlice = (await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'alice' })).json() as {
			you: { leader: boolean };
		};
		expect(asAlice.you.leader).toBe(true);
	});

	it('answers a non-member with the SAME 404 as a missing room and a malformed id', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night' } })).json() as
			import('../room/lobby.ts').MagicRoomView;

		const nonMember = await call(h, 'POST', `/api/rooms/${room.id}/leave`, { as: 'carol' });
		const missing = await call(h, 'POST', '/api/rooms/r-000000000000/leave', { as: 'carol' });
		const malformed = await call(h, 'POST', '/api/rooms/NOT_AN_ID/leave', { as: 'carol' });
		expect([nonMember.status, missing.status, malformed.status]).toEqual([404, 404, 404]);
		expect(nonMember.text).toBe(missing.text);
		expect(nonMember.text).toBe(malformed.text);
		expect(nonMember.json()).toEqual(roomsMod.NO_MATCH);
		// Nothing was written: alice is still the only member.
		expect(
			((await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView).members,
		).toHaveLength(1);
	});

	it('refuses an unexpected body field, and a caller the edge could not name', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night' } })).json() as
			import('../room/lobby.ts').MagicRoomView;

		const sneaky = await call(h, 'POST', `/api/rooms/${room.id}/leave`, { as: 'alice', body: { sneaky: 1 } });
		expect(sneaky.status).toBe(400);
		expect(sneaky.json()).toEqual({ error: 'unknown field(s): sneaky' });

		const ghost = await call(h, 'POST', `/api/rooms/${room.id}/leave`, { headers: anonymousHeaders() });
		expect(ghost.status).toBe(403);
		expect((ghost.json() as { error: string }).error).toContain('the edge did not name you');
		// Neither refusal removed alice.
		expect(
			((await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView).members,
		).toHaveLength(1);
	});

	it('hides a room from the list the instant its last member leaves — no stale wait', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night' } })).json() as
			import('../room/lobby.ts').MagicRoomView;
		expect(
			((await call(h, 'GET', '/api/rooms', { as: 'bob' })).json() as { rooms: { id: string }[] }).rooms.map((r) => r.id),
		).toEqual([room.id]);

		const left = await call(h, 'POST', `/api/rooms/${room.id}/leave`, { as: 'alice' });
		expect(left.status).toBe(200);

		expect(
			((await call(h, 'GET', '/api/rooms', { as: 'bob' })).json() as { rooms: { id: string }[] }).rooms,
		).toEqual([]);
		// Still there for a direct GET — a listing rule, not a deletion.
		expect((await call(h, 'GET', `/api/rooms/${room.id}`)).status).toBe(200);
	});
});

describe('POST /api/rooms/:id/pod/split', () => {
	it('splits a ready room of 9 into 5 + 4 for its leader alone, and the draft waits for it', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		const people = ['alice', 'bob', 'carol', 'dan', 'erin', 'finn', 'gus', 'hal', 'ivy'];
		for (const p of people.slice(1)) expect((await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: p })).status).toBe(200);
		for (const p of people) expect((await call(h, 'POST', `/api/rooms/${room.id}/seats/sit`, { as: p })).status).toBe(200);
		await approvePlan(h, room.id);
		for (const p of people.slice(0, -1)) await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: p, body: { ready: true } });

		const early = await call(h, 'POST', `/api/rooms/${room.id}/pod/split`, { as: 'alice' });
		expect(early.status).toBe(409);
		expect((early.json() as { error: string }).error).toContain('every player ready');
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'ivy', body: { ready: true } });
		const notLeader = await call(h, 'POST', `/api/rooms/${room.id}/pod/split`, { as: 'bob' });
		expect(notLeader.status).toBe(409);
		expect((notLeader.json() as { error: string }).error).toContain('room owner');
		const start = await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'bob' });
		expect(start.status).toBe(409);
		expect((start.json() as { error: string }).error).toContain('split');

		const split = await call(h, 'POST', `/api/rooms/${room.id}/pod/split`, { as: 'alice' });
		expect(split.status).toBe(200);
		const pods = (split.json() as import('../room/lobby.ts').MagicRoomView).game!.pod?.pods;
		expect(pods?.map((p) => p.length)).toEqual([5, 4]);
		expect(((await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'ivy' })).json() as import('../room/lobby.ts').MagicRoomView).game!.pod?.pods).toEqual(pods);
		// Locked: Bob cannot stand, and only Alice's Start draft deals.
		expect((await call(h, 'POST', `/api/rooms/${room.id}/seats/stand`, { as: 'bob' })).status).toBe(409);
		const bobStarts = await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'bob' });
		expect(bobStarts.status).toBe(409);
		expect((bobStarts.json() as { error: string }).error).toContain('room owner');
		expect((await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'alice' })).status).toBe(200);
	});
});

describe('POST /api/rooms/:id/start', () => {
	it('starts the draft once no seat is open and every seated player is ready, for either of them, idempotently', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } });
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'bob', body: { ready: true } });

		// Both ready, six seats open: 409 with a sentence, not a 4xx a screen has to guess at.
		const early = await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'alice' });
		expect(early.status).toBe(409);
		expect((early.json() as { error: string }).error).toContain('the AI');
		expect(((await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView).game!.draftStartedAt).toBeNull();

		// The AI button, on every open seat: the leader's alone.
		expect(await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'bob', body: { seat: 2 } })).toMatchObject({ status: 403 });
		for (let seat = 2; seat < 8; seat++) expect((await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat: 'two' } })).status).toBe(400);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat: 0 } })).status).toBe(409);
		await approvePlan(h, room.id);
		// Bob is not the leader, and starts it anyway: any member may ask.
		const started = await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'bob' });
		expect(started.status).toBe(200);
		const at = (started.json() as import('../room/lobby.ts').MagicRoomView).game!.draftStartedAt;
		expect(typeof at).toBe('string');

		// Both browsers ask; the server answers one draft to both.
		const again = await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'alice' });
		expect(again.status).toBe(200);
		expect((again.json() as import('../room/lobby.ts').MagicRoomView).game!.draftStartedAt).toBe(at);
	});

	it('refuses a constructed room with 409, a non-member with 404, and a body it did not ask for', async () => {
		const h = await openApp(await tempDir());
		const table = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Kitchen table' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${table.id}/ready`, { as: 'alice', body: { ready: true } });

		const wrongGame = await call(h, 'POST', `/api/rooms/${table.id}/start`, { as: 'alice' });
		expect(wrongGame.status).toBe(409);
		expect((wrongGame.json() as { error: string }).error).toContain('not playing a draft');

		const nonMember = await call(h, 'POST', `/api/rooms/${table.id}/start`, { as: 'carol' });
		expect(nonMember.status).toBe(404);
		expect(nonMember.json()).toEqual(roomsMod.NO_MATCH);
		expect((await call(h, 'POST', '/api/rooms/r-000000000000/start', { as: 'carol' })).text).toBe(nonMember.text);

		const withBody = await call(h, 'POST', `/api/rooms/${table.id}/start`, { as: 'alice', body: { gameType: 'draft' } });
		expect(withBody.status).toBe(400);
		expect(withBody.json()).toEqual({ error: 'unknown field(s): gameType' });

		// Each pod route answers by its own words, and a non-member and an unnamed caller as every room route does.
		const refused = async (method: string, path: string, as: string, body?: unknown): Promise<[number, unknown]> => {
			const res = await call(h, method, `/api/rooms/${table.id}/${path}`, { as, ...(body === undefined ? {} : { body }) });
			return [res.status, res.json()];
		};
		expect(await refused('POST', 'pod/split', 'alice')).toEqual([409, { error: 'this room is not drafting from its lobby' }]);
		expect(await refused('POST', 'pod/play', 'alice')).toEqual([403, { error: 'you did not draft in this pod' }]);
		expect(await refused('PUT', 'pod/plan', 'alice', { plan: APPROVABLE_PLAN })).toEqual([409, { error: 'this room does not have a pod' }]);
		expect(await refused('POST', 'pod/split', 'carol')).toEqual([404, roomsMod.NO_MATCH]);
		expect(await refused('PUT', 'pod/plan', 'carol', { plan: APPROVABLE_PLAN })).toEqual([404, roomsMod.NO_MATCH]);
		const unnamed = await call(h, 'POST', `/api/rooms/${table.id}/pod/split`, { headers: anonymousHeaders() });
		expect([unnamed.status, unnamed.json()]).toEqual([403, { error: 'the edge did not name you, so you cannot take part in a room' }]);
	});

	/*
	 * Wave 74 §E step 2: "realistic boosters are fetched before `deal` and
	 * passed in" — fetched HERE, in this route, before `lobby.startDraft`
	 * ever runs. These drive the fetch+cache end to end with fakes; the deal
	 * itself (that `draftRooms.open()` reads the cached packs back) is
	 * `draftRooms.test.ts`'s own coverage.
	 */
	describe('a realistic round', () => {
		const REALISTIC_PLAN = {
			rounds: [{ kind: 'set', code: 'ISD', style: 'realistic' }, { kind: 'set', code: 'ISD', style: 'realistic' }, { kind: 'cube', cubeId: 'legacy' }],
		};

		async function fullPod(h: Harness, plan: unknown): Promise<string> {
			const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Realistic night', gameType: 'draft' } }))
				.json() as import('../room/lobby.ts').MagicRoomView;
			await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } });
			for (let seat = 1; seat < 8; seat++) await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat } });
			expect((await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan } })).status).toBe(200);
			return room.id;
		}

		it('without a jar (`realistic` undefined), /start refuses a realistic plan rather than dealing it blind', async () => {
			const h = await openApp(await tempDir());
			const id = await fullPod(h, REALISTIC_PLAN);
			const res = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
			expect(res.status).toBe(409);
			expect((res.json() as { error: string }).error).toContain('pool service is not available');
		});

		it('fetches one booster call per realistic round, maps it through the catalog, caches it, and only THEN starts', async () => {
			const cached: { draftId: string; round: number; packs: unknown }[] = [];
			const boostersCalls: { code: string; count: number; seed: string }[] = [];
			const h = await openApp(await tempDir(), {
				realistic: {
					forge: {
						boosters: async (code, count, seed) => {
							boostersCalls.push({ code, count, seed });
							return Array.from({ length: count }, () => [{ name: 'Mystery Card', set: code, collectorNumber: '1' }]);
						},
					},
					catalog: { byName: () => null, byPrinting: () => null }, // nothing resolves — proves the honest missingText fallback still lets the deal happen
					draftRooms: { cacheRealisticRound: (draftId, round, packs) => cached.push({ draftId, round, packs }) },
				},
			});
			const id = await fullPod(h, REALISTIC_PLAN);

			const res = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
			expect(res.status).toBe(200);
			// Two realistic rounds (0 and 1), the cube round (2) untouched.
			expect(boostersCalls.map((c) => c.code)).toEqual(['ISD', 'ISD']);
			expect(boostersCalls[0]?.seed).toBe(`${id}:0`);
			expect(boostersCalls[1]?.seed).toBe(`${id}:1`);
			expect(cached.map((c) => c.round)).toEqual([0, 1]);
			expect(cached.every((c) => c.draftId === id)).toBe(true);
			const firstPackCard = (cached[0]?.packs as { name: string }[][])[0]?.[0];
			expect(firstPackCard?.name).toBe('Mystery Card');
		});

		/**
		 * A realistic booster's foil (`forge.foil`, carried off Forge's own
		 * `PaperCard.isFoil()`) must ride onto the `DraftCard` the leader's pod
		 * actually deals — `foil: true` for the one card the jar marked foil,
		 * absent for everything else — whether the card resolves through the
		 * catalog (`byPrinting`) or falls back to the honest `missingText`
		 * stand-in. The shared catalog object itself is never mutated: the same
		 * `DraftCard` reference backs every non-foil copy of a card dealt across
		 * the whole pod, so marking it foil in place would leak into every OTHER
		 * copy too.
		 */
		it("a foil booster card carries foil:true onto its DraftCard (catalog hit and fallback alike); the catalog's own card object is never mutated", async () => {
			const cached: { draftId: string; round: number; packs: unknown }[] = [];
			const catalogCard: DraftCard = {
				cardId: 'ISD-1-Diregraf Ghoul',
				name: 'Diregraf Ghoul',
				manaCost: ['1', 'B'],
				manaValue: 2,
				colors: ['B'],
				typeLine: 'Creature — Zombie',
				oracleText: '',
				setCode: 'ISD',
				collectorNumber: '1',
				rarity: 'common',
			};
			const h = await openApp(await tempDir(), {
				realistic: {
					forge: {
						boosters: async (code, count) =>
							Array.from({ length: count }, () => [
								{ name: 'Diregraf Ghoul', set: code, collectorNumber: '1', foil: true }, // resolves through the catalog
								{ name: 'Mystery Card', set: code, collectorNumber: '2', foil: false }, // falls back to missingText
								{ name: 'Unknown Foil', set: code, collectorNumber: '3', foil: true }, // falls back AND foil
							]),
					},
					catalog: {
						byName: () => null,
						byPrinting: (_set, collectorNumber) => (collectorNumber === '1' ? catalogCard : null),
					},
					draftRooms: { cacheRealisticRound: (draftId, round, packs) => cached.push({ draftId, round, packs }) },
				},
			});
			const id = await fullPod(h, REALISTIC_PLAN);

			const res = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
			expect(res.status).toBe(200);
			const firstPack = (cached[0]?.packs as DraftCard[][])[0] ?? [];
			const foilFromCatalog = firstPack.find((c) => c.name === 'Diregraf Ghoul');
			const plainFallback = firstPack.find((c) => c.name === 'Mystery Card');
			const foilFallback = firstPack.find((c) => c.name === 'Unknown Foil');
			expect(foilFromCatalog?.foil).toBe(true);
			expect(plainFallback?.foil).toBeUndefined();
			expect(foilFallback?.foil).toBe(true);
			// the shared catalog object is a value this test holds onto directly — it must still read as not-foil
			expect(catalogCard.foil).toBeUndefined();
		});

		it('a failed booster fetch refuses /start with 409 and never calls startDraft', async () => {
			const h = await openApp(await tempDir(), {
				realistic: {
					forge: {
						boosters: async () => {
							throw new Error('the pool JVM is gone');
						},
					},
					catalog: { byName: () => null, byPrinting: () => null },
					draftRooms: { cacheRealisticRound: () => undefined },
				},
			});
			const id = await fullPod(h, REALISTIC_PLAN);
			const res = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
			expect(res.status).toBe(409);
			expect((res.json() as { error: string }).error).toContain('the pool JVM is gone');
			const after = (await call(h, 'GET', `/api/rooms/${id}`)).json() as import('../room/lobby.ts').MagicRoomView;
			expect(after.game!.draftStartedAt).toBeNull();
		});

		it('a second /start (idempotent) never re-fetches — the pod is already past its lobby', async () => {
			let calls = 0;
			const h = await openApp(await tempDir(), {
				realistic: {
					forge: {
						boosters: async (code, count) => {
							calls++;
							return Array.from({ length: count }, () => [{ name: 'Mystery Card', set: code, collectorNumber: '1' }]);
						},
					},
					catalog: { byName: () => null, byPrinting: () => null },
					draftRooms: { cacheRealisticRound: () => undefined },
				},
			});
			const id = await fullPod(h, REALISTIC_PLAN);
			expect((await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' })).status).toBe(200);
			expect(calls).toBe(2); // the two realistic rounds, once each
			expect((await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' })).status).toBe(200);
			expect(calls).toBe(2); // unchanged — the second, redundant /start never re-fetched
		});
	});

	/*
	 * Acceptance 2b: a mixed custom plan (cube, set-cube, realistic — one per
	 * round) deals all three, and a restore of the persisted pod gives
	 * byte-identical packs, with ZERO new calls to the injected
	 * ForgePools.boosters spy. PUT + POST /start run through the REAL route
	 * (this file's own `call`/`openApp`), exactly as a leader and the server
	 * would do it; this harness has no socket.io layer, so the deal itself —
	 * what the first `join` triggers in production (`room/socket.ts`) — and
	 * the restore are reached by calling `DraftRooms.open` directly on the
	 * SAME object the route's `realistic.draftRooms` dep holds (first call),
	 * then on a second instance pointed at the same `storeDir` (restore).
	 */
	describe('a mixed plan (Acceptance 2b)', () => {
		function card(name: string, setCode: string): DraftCard {
			return {
				cardId: `${setCode}-${name}`,
				name,
				manaCost: [],
				manaValue: 0,
				colors: [],
				typeLine: 'Creature — Test',
				oracleText: '',
				setCode,
				collectorNumber: '1',
				rarity: 'common',
			};
		}

		function makeCards(setCode: string, count: number): DraftCard[] {
			return Array.from({ length: count }, (_, i) => card(`${setCode} card ${i}`, setCode));
		}

		const CUBE_SRC: PoolSource = { kind: 'cube', cubeId: 'vintage' };
		const SET_CUBE_SRC: PoolSource = { kind: 'set', code: 'ARB', style: 'set-cube' };
		const REALISTIC_SRC: PoolSource = { kind: 'set', code: 'ISD', style: 'realistic' };
		const MIXED_PLAN: DraftPlan = { rounds: [CUBE_SRC, SET_CUBE_SRC, REALISTIC_SRC] };

		function mixedResolver(): PoolSourceResolver {
			return {
				cards(src) {
					if (src.kind === 'cube' && src.cubeId === 'vintage') return makeCards('VIN', 60);
					if (src.kind === 'set' && src.code === 'ARB' && src.style === 'set-cube') return makeCards('ARB', 60);
					throw new Error(`mixedResolver: unexpected source ${JSON.stringify(src)}`);
				},
				name(src) {
					return src.kind === 'cube' ? src.cubeId : `${src.code} (${src.style})`;
				},
			};
		}

		it('deals cube + set-cube + realistic, one per round; a restore matches byte-for-byte with no new Forge calls', async () => {
			const draftDir = await mkdtemp(join(tmpdir(), 'cardtable-rooms-mixed-draftrooms-test-'));
			try {
				const boosters = vi.fn(async (code: string, count: number, seed: string) =>
					Array.from({ length: count }, (_, seat) =>
						Array.from({ length: 15 }, (_, i) => ({ name: `${code}-${seed}-seat${seat}-card${i}`, set: code, collectorNumber: String(i + 1) })),
					),
				);
				const draftRooms = createDraftRooms({ presence: testPresence, resolver: mixedResolver(), defaultPlan: DEFAULT_PLAN, storeDir: draftDir, now: () => 1_700_000_000_000 });

				const h = await openApp(await tempDir(), {
					realistic: { forge: { boosters }, catalog: { byName: () => null, byPrinting: () => null }, draftRooms },
				});
				// Production wires this in `http/routes.ts`'s `attachTables`
				// (`deps.draftRooms?.setPodLookup((podId) => rooms?.podDraft?.(podId) ?? null)`),
				// a DIFFERENT router this harness never mounts — wired directly here instead.
				draftRooms.setPodLookup((id) => h.lobby.podDraft(id));

				const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Mixed night', gameType: 'draft' } }))
					.json() as import('../room/lobby.ts').MagicRoomView;
				await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } });
				for (let seat = 1; seat < 8; seat++) await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat } });
				expect((await call(h, 'PUT', `/api/rooms/${room.id}/pod/plan`, { as: 'alice', body: { plan: MIXED_PLAN } })).status).toBe(200);

				const started = await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'alice' });
				expect(started.status).toBe(200);
				expect(boosters).toHaveBeenCalledTimes(1); // one realistic round, round index 2
				expect(boosters).toHaveBeenCalledWith('ISD', 8, `${room.id}:2`);

				const dealt = stateOf(draftRooms.open(room.id)).rounds;
				expect(dealt).toHaveLength(3);
				expect(dealt[0]!.every((pack) => pack.every((c) => c.setCode === 'VIN'))).toBe(true);
				expect(dealt[1]!.every((pack) => pack.every((c) => c.setCode === 'ARB'))).toBe(true);
				expect(dealt[2]!.every((pack) => pack.every((c) => c.name.startsWith('ISD-')))).toBe(true);

				// The restore: a SECOND DraftRooms on the SAME storeDir, same spy.
				await draftRooms.flushed();
				const restored = createDraftRooms({ presence: testPresence, resolver: mixedResolver(), defaultPlan: DEFAULT_PLAN, storeDir: draftDir, now: () => 1_700_000_000_001 });
				const restoredRoom = restored.open(room.id);
				expect(JSON.stringify(stateOf(restoredRoom).rounds)).toBe(JSON.stringify(dealt));
				expect(boosters).toHaveBeenCalledTimes(1); // unchanged — the restore made no new Forge calls
			} finally {
				await rm(draftDir, { recursive: true, force: true });
			}
		});
	});
});

describe('PATCH /api/rooms/:id while a draft is running', () => {
	it('answers 409 and changes nothing — the pod is dealt against this room’s id', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } });
		for (let seat = 1; seat < 8; seat++) await call(h, 'POST', `/api/rooms/${room.id}/seats/bot-on`, { as: 'alice', body: { seat } });
		await approvePlan(h, room.id);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/start`, { as: 'alice' })).status).toBe(200);

		const patched = await call(h, 'PATCH', `/api/rooms/${room.id}`, {
			as: 'alice',
			body: { gameType: 'constructed-1v1' },
		});
		expect(patched.status).toBe(409);
		expect((patched.json() as { error: string }).error).toContain('drafting');
		const after = (await call(h, 'GET', `/api/rooms/${room.id}`)).json() as import('../room/lobby.ts').MagicRoomView;
		expect(after.gameType).toBe('draft');
		expect(after.game!.draftStartedAt).not.toBeNull();
	});

	it('clears every ready flag when the game type does change', async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Cube night', gameType: 'draft' } }))
			.json() as import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob' });
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } });
		await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'bob', body: { ready: true } });

		const patched = await call(h, 'PATCH', `/api/rooms/${room.id}`, {
			as: 'alice',
			body: { gameType: 'constructed-1v1' },
		});
		expect(patched.status).toBe(200);
		expect((patched.json() as import('../room/lobby.ts').MagicRoomView).members.map((m) => m.ready)).toEqual([false, false]);
	});
});

/*
 * Wave 31, stale rooms. The operator: *"why are 'hi there' and 'hi there2' still
 * showing up?"* A room nobody has touched or polled for `ROOM_STALE_MS` (30
 * minutes) is not offered on the front page.
 */
describe('GET /api/rooms and stale rooms', () => {
	const ids = async (h: Harness, as: string): Promise<string[]> =>
		((await call(h, 'GET', '/api/rooms', { as })).json() as { rooms: { id: string }[] }).rooms.map((r) => r.id);

	it('stops offering a room after ROOM_STALE_MS with no touch, and offers it again when a member polls', async () => {
		let clock = 5_000_000_000_000;
		const h = await openApp(await tempDir(), { now: () => clock });
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'hi there' } })).json() as
			import('../room/lobby.ts').MagicRoomView;
		expect(await ids(h, 'bob')).toEqual([room.id]);

		clock += constantsMod.ROOM_STALE_MS - 1;
		expect(await ids(h, 'bob')).toEqual([room.id]);

		clock += 2;
		expect(await ids(h, 'bob')).toEqual([]);
		// Hidden, not deleted: `get` and a direct join still find it.
		expect(h.lobby.get(room.id)).toBeDefined();

		// A non-member's read is not a poll and revives nothing.
		await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'bob' });
		expect(await ids(h, 'bob')).toEqual([]);

		// A member's poll is: the room screen reads this every 1.5 s.
		await call(h, 'GET', `/api/rooms/${room.id}`, { as: 'alice' });
		expect(await ids(h, 'bob')).toEqual([room.id]);
	});

	it('keeps offering a room that holds a match', async () => {
		let clock = 6_000_000_000_000;
		const h = await openApp(await tempDir(), { now: () => clock });
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'playing' } })).json() as
			import('../room/lobby.ts').MagicRoomView;
		h.lobby.setTableMatch(room.id, room.tables[0]!.id, 'a1b2c3d4-0000-4000-8000-000000000002');
		clock += constantsMod.ROOM_STALE_MS * 3;
		expect(await ids(h, 'bob')).toEqual([room.id]);
	});
});

describe('POST /api/rooms/watchparty', () => {
	it('binds everyone in one watchparty room to one table, made by whoever came first', async () => {
		const h = await openApp(await tempDir());
		const first = await call(h, 'POST', '/api/rooms/watchparty', { as: 'alice', body: { room: 'movie-night' } });
		expect(first.status).toBe(200);
		const made = first.json() as import('../room/lobby.ts').MagicRoomView & { you: { leader: boolean } };
		expect(made.id).toBe(watchpartyLinkMod.watchpartyRoomId('movie-night'));
		expect(made.id).toMatch(/^wp-[0-9a-f]{20}$/);
		expect(made.you.leader).toBe(true);
		expect(made.locked).toBe(false);

		const second = (await call(h, 'POST', '/api/rooms/watchparty', { as: 'bob', body: { room: 'movie-night' } })).json() as {
			id: string;
			members: { name: string }[];
			you: { leader: boolean };
		};
		expect(second.id).toBe(made.id);
		expect(second.members.map((m) => m.name)).toEqual(['user-alice', 'user-bob']);
		expect(second.you.leader).toBe(false);

		const elsewhere = (await call(h, 'POST', '/api/rooms/watchparty', { as: 'bob', body: { room: 'other-room' } })).json() as { id: string };
		expect(elsewhere.id).not.toBe(made.id);

		// The watchparty id is opaque: any shape still makes a valid table id.
		const opaque = (await call(h, 'POST', '/api/rooms/watchparty', { as: 'bob', body: { room: 'F3E1C0DE-UUID_Like.Room 9' } })).json() as { id: string };
		expect(opaque.id).toMatch(/^wp-[0-9a-f]{20}$/);
	});

	it('never prints the watchparty name, even a leader key passed by mistake', async () => {
		const h = await openApp(await tempDir());
		const leaderKey = 'movie-night-0123456789abcdef';
		const bound = (await call(h, 'POST', '/api/rooms/watchparty', { as: 'alice', body: { room: leaderKey } })).json() as { id: string; name: string };
		expect(bound.id).not.toContain('movie');
		expect(bound.name).not.toContain('movie');
		expect(JSON.stringify(logged)).not.toContain(leaderKey);
	});

	it('refuses a body that names no room, and a caller the edge could not name', async () => {
		const h = await openApp(await tempDir());
		expect((await call(h, 'POST', '/api/rooms/watchparty', { body: {} })).status).toBe(400);
		expect((await call(h, 'POST', '/api/rooms/watchparty', { body: { room: '' } })).status).toBe(400);
		expect((await call(h, 'POST', '/api/rooms/watchparty', { body: { room: 'x', extra: 1 } })).status).toBe(400);
		expect((await call(h, 'POST', '/api/rooms/watchparty', { headers: anonymousHeaders(), body: { room: 'x' } })).status).toBe(403);
	});

	it('spends a join token for a newcomer and none for a member', async () => {
		const h = await openApp(await tempDir(), { joinRateLimit: { capacity: 1, refillAmount: 1, refillIntervalMs: 60_000 } });
		expect((await call(h, 'POST', '/api/rooms/watchparty', { as: 'alice', body: { room: 'a' } })).status).toBe(200);
		expect((await call(h, 'POST', '/api/rooms/watchparty', { as: 'alice', body: { room: 'a' } })).status).toBe(200);
		expect((await call(h, 'POST', '/api/rooms/watchparty', { as: 'alice', body: { room: 'b' } })).status).toBe(429);
	});
});

/*
 * A match screen's way to its room. The route carries only the match, and the
 * result screen readies at the room's table for a Rematch: the operator's
 * r-cae3103a30ac rematch stranded one screen whose room lookup (the room list)
 * no longer listed the finished match.
 */
describe('GET /api/rooms/of-match/:matchId', () => {
	it("answers the room a match was started from — to its members, during and after the match — and 404 to anyone else", async () => {
		const h = await openApp(await tempDir());
		const room = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Kitchen table' } })).json() as
			import('../room/lobby.ts').MagicRoomView;
		await call(h, 'POST', `/api/rooms/${room.id}/join`, { as: 'bob', body: {} });
		h.lobby.setTableMatch(room.id, room.tables[0]!.id, 'm-3f3db8ae2945');

		const during = await call(h, 'GET', '/api/rooms/of-match/m-3f3db8ae2945', { as: 'bob' });
		expect(during.status).toBe(200);
		expect((during.json() as { id: string }).id).toBe(room.id);

		h.lobby.releaseTableMatch(room.id, room.tables[0]!.id);
		const after = await call(h, 'GET', '/api/rooms/of-match/m-3f3db8ae2945', { as: 'alice' });
		expect(after.status, 'the match is over and the room let go of it').toBe(200);
		expect((after.json() as { id: string }).id).toBe(room.id);

		const outsider = await call(h, 'GET', '/api/rooms/of-match/m-3f3db8ae2945', { as: 'carol' });
		expect(outsider.status).toBe(404);
		expect(outsider.json()).toEqual(roomsMod.NO_MATCH);
		expect((await call(h, 'GET', '/api/rooms/of-match/m-000000000000', { as: 'alice' })).status).toBe(404);
		expect((await call(h, 'GET', '/api/rooms/of-match/NOT_AN_ID', { as: 'alice' })).status).toBe(404);
	});
});

describe('a constructed room’s mode over HTTP', () => {
	it('POST takes an optional mode with its options, and refuses an unknown one', async () => {
		const h = await openApp(await tempDir());
		const plain = await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } });
		expect(plain.status).toBe(201);
		expect(plain.json()).toMatchObject({ game: { mode: null, modeOptions: null } });

		const chosen = await call(h, 'POST', '/api/rooms', {
			as: 'alice',
			body: { name: 'Random', mode: 'random', modeOptions: { pool: 'modern' } },
		});
		expect(chosen.status).toBe(201);
		expect(chosen.json()).toMatchObject({ game: { mode: 'random', modeOptions: { pool: 'modern' } } });

		const classic = await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Classic', mode: 'classic' } });
		expect(classic.json()).toMatchObject({ game: { mode: 'classic', modeOptions: {} } });

		for (const body of [
			{ name: 'x', mode: 'sealed' },
			{ name: 'x', mode: 'random' },
			{ name: 'x', mode: 'random', modeOptions: { pool: 'vintage' } },
			{ name: 'x', mode: 'gauntlet', modeOptions: { pool: 'full' } },
			{ name: 'x', modeOptions: { pool: 'full' } },
			{ name: 'x', gameType: 'draft', mode: 'classic' },
		]) {
			const res = await call(h, 'POST', '/api/rooms', { as: 'alice', body });
			expect(res.status, JSON.stringify(body)).toBe(400);
		}
	});

	it('PATCH { mode, modeOptions } is the leader’s, and refuses an unknown mode', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open' } })).json() as { id: string };
		await call(h, 'POST', `/api/rooms/${created.id}/join`, { as: 'bob' });

		const byMember = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'bob', body: { mode: 'classic' } });
		expect(byMember.status).toBe(403);
		expect((byMember.json() as { error: string }).error).toBe('only the room leader can change the mode');

		const unknown = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { mode: 'sealed' } });
		expect(unknown.status).toBe(400);
		const mixed = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { mode: 'classic', format: OLDEST_POOL } });
		expect(mixed.status).toBe(400);

		const byLeader = await call(h, 'PATCH', `/api/rooms/${created.id}`, {
			as: 'alice',
			body: { mode: 'gauntlet', modeOptions: { family: 'legacy' } },
		});
		expect(byLeader.status).toBe(200);
		expect(byLeader.json()).toMatchObject({ game: { mode: 'gauntlet', modeOptions: { family: 'legacy' } } });
	});

	it('PATCH refuses a mode change with 409 mode-locked once a seated player is ready', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open', mode: 'classic' } })).json() as {
			id: string;
			tables: { id: string }[];
		};
		const tableId = created.tables[0]!.id;
		const alice = (created as unknown as { you: { id: string } }).you.id;
		h.lobby.sit(created.id, tableId, alice);
		h.lobby.setSeatReady(created.id, tableId, alice, true);

		const locked = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { mode: 'random', modeOptions: { pool: 'full' } } });
		expect(locked.status).toBe(409);
		expect(locked.json()).toMatchObject({ reason: 'mode-locked' });
		expect(((await call(h, 'GET', `/api/rooms/${created.id}`)).json() as { game: { mode: string } }).game.mode).toBe('classic');
	});

	it('PATCH refuses a game type change with 409 mode-locked once a seated player is ready, naming the game type', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open', mode: 'classic' } })).json() as {
			id: string;
			tables: { id: string }[];
			you: { id: string };
		};
		const tableId = created.tables[0]!.id;
		h.lobby.sit(created.id, tableId, created.you.id);
		h.lobby.setSeatReady(created.id, tableId, created.you.id, true);

		const locked = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { gameType: 'draft' } });
		expect(locked.status).toBe(409);
		expect(locked.json()).toEqual({ error: 'a game is under way or a seated player is ready; the game type cannot change now', reason: 'mode-locked' });
		expect(((await call(h, 'GET', `/api/rooms/${created.id}`)).json() as { gameType: string }).gameType).toBe('constructed-1v1');
	});

	it('PATCH refuses a pool change with 409 mode-locked while a game is in play, naming the format', async () => {
		const h = await openApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Open', mode: 'classic' } })).json() as {
			id: string;
			game: { format: string };
			tables: { id: string }[];
			you: { id: string };
		};
		const tableId = created.tables[0]!.id;
		h.lobby.sit(created.id, tableId, created.you.id);
		expect(h.lobby.setTableMatch(created.id, tableId, 'm-in-play')).toBe(true);
		const other = created.game.format === '2011-07-15' ? '2012-07-13' : '2011-07-15';

		const locked = await call(h, 'PATCH', `/api/rooms/${created.id}`, { as: 'alice', body: { format: other } });
		expect(locked.status).toBe(409);
		expect(locked.json()).toEqual({ error: 'a game is under way or a seated player is ready; the format cannot change now', reason: 'mode-locked' });
		expect(((await call(h, 'GET', `/api/rooms/${created.id}`)).json() as { game: { format: string } }).game.format).toBe(created.game.format);
	});
});

/**
 * tour-u's real-browser e2e found this crash; no `lobby.test.ts` fake caught
 * it because `#lockTournament` calls `GameHooks` with the REAL `routes.ts`
 * implementation, which re-enters `rooms.get()` mid-lock — and fake
 * `GameHooks` never does that. `openFullApp` mounts both `attachRooms` and
 * `attachTables` on the same real `Lobby`, exactly as `index.ts` does, so
 * the hooks wired for both Magic game types are the real ones here.
 */
describe('a tournament locks over HTTP, with real GameHooks (regression: the lock must not hand out a half-mutated room)', () => {
	/** Two different library decks of the room's own (newest) pool. */
	function legalDeckPair(): [string, string] {
		const decks = TABLES_LIBRARY.decks.filter((d) => d.era === NEWEST_POOL);
		if (decks.length < 2) throw new Error('the newest pool needs at least two library decks for this test');
		return [decks[0]!.id, decks[1]!.id];
	}

	it('Classic, locked: 200, round 1 paired, both seated with their OWN locked deck, and the room still answers afterwards', async () => {
		const h = await openFullApp(await tempDir());
		const created = (await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Tournament night', mode: 'classic' } })).json() as { id: string };
		const id = created.id;
		expect((await call(h, 'POST', `/api/rooms/${id}/join`, { as: 'bob' })).status).toBe(200);
		expect((await call(h, 'PATCH', `/api/rooms/${id}`, { as: 'alice', body: { settings: { tournament: true } } })).status).toBe(200);
		// Both carried into the pod's seats from the table; they sit again below, after their decks, as the regression needs.
		for (const who of ['alice', 'bob']) expect((await call(h, 'POST', `/api/rooms/${id}/seats/stand`, { as: who })).status).toBe(200);

		const [aliceDeck, bobDeck] = legalDeckPair();
		expect((await call(h, 'PUT', `/api/tables/rooms/${id}/deck`, { as: 'alice', body: { deck: { library: aliceDeck } } })).status).toBe(200);
		expect((await call(h, 'PUT', `/api/tables/rooms/${id}/deck`, { as: 'bob', body: { deck: { library: bobDeck } } })).status).toBe(200);

		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'alice', body: { seat: 0 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'bob', body: { seat: 1 } })).status).toBe(200);

		// THE CRASH: before the fix this 500s (`TypeError: Cannot read
		// properties of null (reading 'results') at podViewOf`), not the 200
		// a successful lock answers.
		const started = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
		expect(started.status, started.text).toBe(200);
		const startedRoom = started.json() as import('../room/lobby.ts').MagicRoomView;
		expect(startedRoom.game!.pod?.phase).toBe('rounds');
		expect(startedRoom.game!.pod?.pairings).toHaveLength(1);
		const tableId = startedRoom.game!.pod!.pairings[0]!.tableId;

		// Every LATER read must still answer too — the bug left the room
		// permanently broken, not just the lock's own response.
		const after = await call(h, 'GET', `/api/rooms/${id}`);
		expect(after.status, after.text).toBe(200);

		// Both seated with their OWN locked deck, through the real table route.
		const aliceTable = (await call(h, 'GET', `/api/tables/rooms/${id}?table=${tableId}`, { as: 'alice' })).json() as {
			players: { you: boolean; deck?: { choice: { deck: { library: string } } } }[];
		};
		expect(aliceTable.players.find((p) => p.you)?.deck?.choice.deck).toEqual({ library: aliceDeck });
		const bobTable = (await call(h, 'GET', `/api/tables/rooms/${id}?table=${tableId}`, { as: 'bob' })).json() as {
			players: { you: boolean; deck?: { choice: { deck: { library: string } } } }[];
		};
		expect(bobTable.players.find((p) => p.you)?.deck?.choice.deck).toEqual({ library: bobDeck });
	});

	/**
	 * A Challenge's lock deals each AI the list its real player played, and the human's table holds the
	 * list of the AI it meets. Ozymandias17's seat (4) meets TeaW1thRum's (0): the AI is seated FIRST,
	 * and seating the human after must not wipe the AI's deck it was just handed.
	 */
	it('a Challenge: Ready alone locks it, the human plays their player’s list, and their round-1 table holds the list its AI opponent’s real player played', async () => {
		const h = await openFullApp(await tempDir());
		const made = await call(h, 'POST', '/api/rooms/challenge', { as: 'alice', body: { collection: 'tournament-legacy-2026-02-07', player: 'Ozymandias17', field: 'top8' } });
		expect(made.status, made.text).toBe(201);
		const room = made.json() as import('../room/lobby.ts').MagicRoomView & { you: { id: string } };
		expect(room.game!.pod!.seats.findIndex((s) => s?.memberId === room.you.id)).toBe(4);
		// Each AI seat is named for its real player, read from the library's list (never stored).
		expect(room.game!.pod!.seats.map((s) => s?.name)).toEqual(['TeaW1thRum', 'romariovidal', 'Matiuzzzo', 'Stanshine', 'user-alice', 'TheGrimLavamancer', 'wonderPreaux', 'SiL3nTGoaT']);
		expect(room.seatDecks, 'the open seat plays its player’s list').toEqual({ '4': 'tourney-leg-2026-02-07-1-ozymandias17' });
		// Another legal list loaded first changes nothing: the seat's list is what the lock deals.
		const other = await call(h, 'PUT', `/api/tables/rooms/${room.id}/deck`, { as: 'alice', body: { deck: { library: 'tourney-leg-2026-02-07-2-stanshine' } } });
		expect(other.status, other.text).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } })).status).toBe(200);

		const locked = h.lobby.get(room.id)!;
		expect(locked.game!.pod?.phase).toBe('rounds');
		const pairing = locked.game!.pod!.pairings.find((p) => p.players.includes(room.you.id))!;
		expect(pairing.players).toEqual(['ai:0', room.you.id]);
		expect(h.lobby.tournamentPairingOf(room.id, pairing.tableId)?.ai?.name, 'the match names its AI as the real player').toBe('TeaW1thRum');
		const held = h.lobby.playerState(room.id, room.you.id) as { aiDeck?: string; deck?: { choice: { deck: { library: string } } } };
		expect(held.deck?.choice.deck).toEqual({ library: 'tourney-leg-2026-02-07-1-ozymandias17' });
		expect(held.aiDeck).toBe(TABLES_LIBRARY.deck('tourney-leg-2026-02-07-8-teaw1thrum')!.text);
	});

	// The operator's playtest, 2026-11-28: no way to see your own deck in the lobby.
	it('my deck in a locked tournament is the list the lock dealt me, costed, and only ever mine', async () => {
		const h = await openFullApp(await tempDir());
		const made = await call(h, 'POST', '/api/rooms/challenge', { as: 'alice', body: { collection: 'tournament-legacy-2026-02-07', player: 'Ozymandias17', field: 'top8' } });
		expect(made.status, made.text).toBe(201);
		const room = made.json() as { id: string };
		const mine = () => call(h, 'GET', `/api/tables/rooms/${room.id}/my-deck`, { as: 'alice' });
		const loaded = await call(h, 'PUT', `/api/tables/rooms/${room.id}/deck`, { as: 'alice', body: { deck: { library: 'tourney-leg-2026-02-07-2-stanshine' } } });
		expect(loaded.status, loaded.text).toBe(200);
		const before = await mine();
		expect(before.status, before.text).toBe(200);
		expect((before.json() as { name: string }).name, 'before the lock: what my seat holds').toBe(parseDck(TABLES_LIBRARY.deck('tourney-leg-2026-02-07-2-stanshine')!.text).metadata.get('name'));
		expect((await call(h, 'POST', `/api/rooms/${room.id}/ready`, { as: 'alice', body: { ready: true } })).status).toBe(200);
		expect(h.lobby.get(room.id)!.game!.pod?.phase).toBe('rounds');

		const after = await mine();
		expect(after.status, after.text).toBe(200);
		const deck = after.json() as { name: string; main: { name: string; count: number; cost: string }[]; sideboard: unknown[] };
		const want = parseDck(TABLES_LIBRARY.deck('tourney-leg-2026-02-07-1-ozymandias17')!.text);
		expect(deck.name, 'the lock’s list, not the one I loaded').toBe(want.metadata.get('name'));
		expect(deck.main.map((l) => [l.name, l.count])).toEqual((want.sections.get('main') ?? []).map((e) => [e.card.name, e.count]));
		expect(deck.main.some((l) => l.cost !== ''), 'each spell carries its cost').toBe(true);
		expect(deck.sideboard.length).toBeGreaterThan(0);
		expect((await call(h, 'GET', `/api/tables/rooms/${room.id}/my-deck`, { as: 'bob' })).status, 'not in the room: nothing').toBe(404);
	});

	// hadoku-cardtable-01, 2026-10-22: All Random deals every game fresh unless the room locks its decks, but a
	// tournament's table holds each entrant's locked deck — readying at it must not deal over that.
	it('All Random, locked, two entrants: readying at the round’s table keeps each entrant’s locked deck', async () => {
		const h = await openFullApp(await tempDir());
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Random tournament', mode: 'random', modeOptions: { pool: 'full' } } })
		).json() as { id: string };
		const id = created.id;
		expect((await call(h, 'POST', `/api/rooms/${id}/join`, { as: 'bob' })).status).toBe(200);
		expect((await call(h, 'PATCH', `/api/rooms/${id}`, { as: 'alice', body: { settings: { tournament: true } } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'alice', body: { seat: 0 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'bob', body: { seat: 1 } })).status).toBe(200);
		for (const who of ['alice', 'bob']) expect((await call(h, 'POST', `/api/rooms/${id}/ready`, { as: who, body: { ready: true } })).status).toBe(200);
		const started = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
		expect(started.status, started.text).toBe(200);
		const tableId = (started.json() as import('../room/lobby.ts').MagicRoomView).game!.pod!.pairings[0]!.tableId;

		// What each seat HOLDS: the view hides an All Random deck until it is played.
		const held = () => h.lobby.get(id)!.members.map((m) => (h.lobby.playerState(id, m.id) as { deck: { text: string } | null } | null)?.deck?.text ?? null);
		const before = held();
		expect(before.every((text) => text !== null), 'the lock seats both entrants a deck').toBe(true);
		for (const who of ['alice', 'bob']) expect((await call(h, 'POST', `/api/tables/rooms/${id}/ready`, { as: who, body: { ready: true, table: tableId } })).status).toBe(200);
		const after = held();
		expect(after, 'the same locked decks after both ready').toEqual(before);
	});

	// The operator, 2026-10-22: "Show it once played" — a locked tournament's All Random deck is hidden until its
	// entrant has finished a match with it, then named every round after.
	it('All Random, locked: the seated deck is unnamed in round 1, and named once the entrant has finished a match with it', async () => {
		const h = await openFullApp(await tempDir());
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Random tournament', mode: 'random', modeOptions: { pool: 'full' } } })
		).json() as { id: string };
		const id = created.id;
		expect((await call(h, 'POST', `/api/rooms/${id}/join`, { as: 'bob' })).status).toBe(200);
		expect((await call(h, 'PATCH', `/api/rooms/${id}`, { as: 'alice', body: { settings: { tournament: true } } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'alice', body: { seat: 0 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'bob', body: { seat: 1 } })).status).toBe(200);
		for (const who of ['alice', 'bob']) expect((await call(h, 'POST', `/api/rooms/${id}/ready`, { as: who, body: { ready: true } })).status).toBe(200);
		const started = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
		expect(started.status, started.text).toBe(200);
		const tableId = (started.json() as import('../room/lobby.ts').MagicRoomView).game!.pod!.pairings[0]!.tableId;
		const myDeck = async () =>
			((await call(h, 'GET', `/api/tables/rooms/${id}?table=${tableId}`, { as: 'alice' })).json() as { players: { you: boolean; deck?: { name: string } | null }[] }).players.find((p) => p.you)
				?.deck;

		expect(await myDeck(), 'round 1: not yet played, not named').toBeNull();
		for (const matchId of ['m-1', 'm-2']) h.lobby.recordGameResult(id, tableId, { matchId, winner: 0 });
		expect(h.lobby.get(id)?.game!.pod?.results.length, 'the round-1 match is recorded').toBeGreaterThan(0);
		expect((await myDeck())?.name, 'played: named from here on').toEqual(expect.any(String));
	});

	it('All Random, locked, with one AI entrant: 200, round 1 paired against the AI, and the room still answers afterwards', async () => {
		const h = await openFullApp(await tempDir());
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Random tournament', mode: 'random', modeOptions: { pool: 'full' } } })
		).json() as { id: string };
		const id = created.id;
		expect((await call(h, 'PATCH', `/api/rooms/${id}`, { as: 'alice', body: { settings: { tournament: true } } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'alice', body: { seat: 0 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/bot-on`, { as: 'alice', body: { seat: 1 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/ready`, { as: 'alice', body: { ready: true } })).status).toBe(200);

		const started = await call(h, 'POST', `/api/rooms/${id}/start`, { as: 'alice' });
		expect(started.status, started.text).toBe(200);
		const startedRoom = started.json() as import('../room/lobby.ts').MagicRoomView & { you: { id: string } };
		expect(startedRoom.game!.pod?.phase).toBe('rounds');
		expect(startedRoom.game!.pod?.pairings).toEqual([{ tableId: startedRoom.game!.pod!.pairings[0]!.tableId, players: [startedRoom.you.id, 'ai:1'] }]);

		const after = await call(h, 'GET', `/api/rooms/${id}`);
		expect(after.status, after.text).toBe(200);
	});
});

/**
 * Gauntlet tournaments, through the REAL `http/routes.ts` adapter
 * (`docs/planning/tournament-mode-plan.md`'s "Open" section, now landed):
 * `GauntletDeps`/`GauntletHandle`'s table ids and `tournamentPairingOf` thread
 * through `attachTables`'s own closures rather than a test double's. A fixed `random` and a captured `schedule` make the
 * AI's own moves (and the reveal's end) deterministic without real timers.
 */
describe('Gauntlet tournaments over HTTP, with the real routes.ts adapter', () => {
	/** A fixed walk through [0, 1), so a run is the same every time. */
	function seededRandom(): () => number {
		let n = 0;
		return () => ((n = (n * 7 + 3) % 11), n / 11);
	}

	/** Runs every timer due right now, in order, as often as they re-arm (the Gauntlet's reveal-end and AI-beat timers). */
	function flusher(): { schedule: (fn: () => void, ms: number) => void; flush: () => void } {
		const timers: (() => void)[] = [];
		return {
			schedule: (fn) => void timers.push(fn),
			flush: () => {
				while (timers.length > 0) timers.shift()!();
			},
		};
	}

	it('two simultaneous Gauntlet tables of one round each ban/pick/choose independently, and round 2 draws fresh though Decks locked was set', async () => {
		const { schedule, flush } = flusher();
		const h = await openFullApp(await tempDir(), { random: seededRandom(), schedule });
		const created = (
			await call(h, 'POST', '/api/rooms', { as: 'alice', body: { name: 'Gauntlet tournament', mode: 'gauntlet', modeOptions: { family: 'modern' } } })
		).json() as { id: string };
		const id = created.id;
		for (const who of ['bob', 'carol']) expect((await call(h, 'POST', `/api/rooms/${id}/join`, { as: who })).status).toBe(200);
		// The operator's room r-c1eb7fcaa5d7 (2026-10-23): Gauntlet with Decks locked set. A Gauntlet locks none.
		const patched = await call(h, 'PATCH', `/api/rooms/${id}`, { as: 'alice', body: { settings: { tournament: true, tournamentDecks: 'locked' } } });
		expect(patched.status).toBe(200);
		expect((patched.json() as { settings: { tournamentDecks: string } }).settings.tournamentDecks, 'a Gauntlet tournament reads per-round').toBe('per-round');

		// alice, bob, carol, 1 AI — the operator, 2026-11-16 ("humans
		// first"): with three humans in the field, round 1 pairs two of them
		// together (alice and carol, by the human-only seat formula) and the
		// third (bob, the odd one with no human left) against the lone AI —
		// still two REAL tables, one of each shape, never a bye for a human
		// while a bot is free.
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'alice', body: { seat: 0 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'bob', body: { seat: 1 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/sit`, { as: 'carol', body: { seat: 2 } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/seats/bot-on`, { as: 'alice', body: { seat: 3 } })).status).toBe(200);

		// Ready, for Gauntlet, is the room-level member ready (ruling 4): no
		// deck to pick pre-lock. Carol's own Ready is the last thing the field
		// needs — it locks by itself (ruling 7), with nothing explicit pressed.
		expect((await call(h, 'POST', `/api/rooms/${id}/ready`, { as: 'alice', body: { ready: true } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/rooms/${id}/ready`, { as: 'bob', body: { ready: true } })).status).toBe(200);
		const locked = await call(h, 'POST', `/api/rooms/${id}/ready`, { as: 'carol', body: { ready: true } });
		expect(locked.status, locked.text).toBe(200);
		const pod1 = (locked.json() as import('../room/lobby.ts').MagicRoomView).game!.pod!;
		expect(pod1.phase, 'the field locked itself on Carol’s own Ready').toBe('rounds');
		expect(pod1.round).toBe(1);

		const aliceView = (await call(h, 'GET', `/api/rooms/${id}`, { as: 'alice' })).json() as { you: { id: string } };
		const aliceId = aliceView.you.id;
		const bobId = ((await call(h, 'GET', `/api/rooms/${id}`, { as: 'bob' })).json() as { you: { id: string } }).you.id;
		const carolId = (locked.json() as { you: { id: string } }).you.id;

		// Resolve each human's own table the same way the UI's `myTournamentTable`
		// does: the CURRENT round's own `pod.pairings` — never by scanning
		// `room.tables` for a seated memberId, which also matches an EARLIER
		// round's own (still-seated, never cleared) table.
		type RoomView = { game: { pod: { pairings: { tableId: string; players: string[] }[] } | null } };
		const tableOf = (view: RoomView, memberId: string): string => view.game.pod!.pairings.find((p) => p.players.includes(memberId))!.tableId;
		const aliceRoom = (await call(h, 'GET', `/api/rooms/${id}`, { as: 'alice' })).json() as RoomView;
		const bobRoom = (await call(h, 'GET', `/api/rooms/${id}`, { as: 'bob' })).json() as RoomView;
		const t1Alice = tableOf(aliceRoom, aliceId);
		const t1Bob = tableOf(bobRoom, bobId);
		// alice and carol share round 1's human-vs-human table; bob's is his own, against the AI.
		expect(t1Alice, 'two DIFFERENT tables, not the same one').not.toBe(t1Bob);
		expect(tableOf(aliceRoom, carolId), 'carol is alice’s round-1 opponent, not bob’s').toBe(t1Alice);

		type GauntletViewLike = {
			phase: string;
			you: 0 | 1 | null;
			step: { seat: 0 | 1; act: 'ban' | 'pick' } | null;
			decks: { id: string; status: string; by: 0 | 1 | null }[];
		};
		const view = async (who: string, tableId: string): Promise<GauntletViewLike> =>
			(await call(h, 'GET', `/api/tables/rooms/${id}/gauntlet?table=${tableId}`, { as: who })).json() as GauntletViewLike;

		// Every human readies at their OWN table — alice and carol both, at
		// theirs; bob alone at his (the pairing's other seat is AI, always
		// ready, no `ai: true` needed — the patch's own `tournamentPairingOf`).
		expect((await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/ready`, { as: 'alice', body: { ready: true, table: t1Alice } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/ready`, { as: 'carol', body: { ready: true, table: t1Alice } })).status).toBe(200);
		expect((await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/ready`, { as: 'bob', body: { ready: true, table: t1Bob } })).status).toBe(200);
		flush(); // the reveal's own end timer, for both tables

		let va = await view('alice', t1Alice);
		let vb = await view('bob', t1Bob);
		expect(va.phase, 'alice’s table drew').toBe('banpick');
		expect(vb.phase, 'bob’s table drew too — a SEPARATE draw, not alice’s').toBe('banpick');
		expect(
			(await view('alice', t1Alice)).decks.map((d) => d.id).join(),
			'two independent draws',
		).not.toBe((await view('bob', t1Bob)).decks.map((d) => d.id).join());

		/**
		 * Runs `tableId`'s banpick to `choose`. `seatOf(seat)` names who acts
		 * there: a human (alice-vs-carol's table needs both named, in turn) or
		 * `null` for the AI, flushed instead (bob's table).
		 */
		const runBanpick = async (tableId: string, seatOf: (seat: 0 | 1) => string | null): Promise<GauntletViewLike> => {
			let v = await view(seatOf(0) ?? seatOf(1)!, tableId);
			while (v.phase === 'banpick') {
				const actor = seatOf(v.step!.seat);
				if (actor === null) {
					flush();
				} else {
					const deck = v.decks.find((d) => d.status === 'open')!.id;
					expect((await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/act`, { as: actor, body: { act: v.step!.act, deck, table: tableId } })).status).toBe(200);
				}
				v = await view(seatOf(0) ?? seatOf(1)!, tableId);
			}
			return v;
		};
		va = await runBanpick(t1Alice, (seat) => (seat === 0 ? 'alice' : 'carol'));
		vb = await runBanpick(t1Bob, (seat) => (seat === 0 ? 'bob' : null));
		expect(va.phase).toBe('choose');
		expect(vb.phase).toBe('choose');
		// Entering `choose` schedules the AI's OWN choice at once (`aiMove`'s
		// own doc: it needs no banpick step to see one is open) — flush it for
		// bob's table (alice-vs-carol's has no AI side to schedule).
		flush();

		// Acting on one table never touched the other (both reached `choose` independently, already proved above).
		// Each chooses their own first unplayed pick, by their OWN seat at that table — the game is dealt.
		const choose = async (who: string, tableId: string, seat: 0 | 1 = 0): Promise<void> => {
			const mine = (await view(who, tableId)).decks.find((d) => d.status === 'picked' && d.by === seat)!.id;
			expect((await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/choose`, { as: who, body: { deck: mine, table: tableId } })).status).toBe(200);
		};
		await choose('alice', t1Alice, 0);
		await choose('carol', t1Alice, 1);
		await choose('bob', t1Bob, 0);
		expect((await view('alice', t1Alice)).phase).toBe('playing');
		expect((await view('bob', t1Bob)).phase).toBe('playing');

		// Round 1 settles for both: a Gauntlet table's own series is Bo3 with no
		// sideboarding (`room/series.ts`'s `GAUNTLET` format) — two wins for the
		// same side decides it and advances the pod's round, the same
		// `recordGameResult` any table's own match-end calls (direct here, same
		// as the other `openFullApp` tests above do for a vs-AI result). Alice
		// and bob both win (seat 0 of their own table) — the two winners round
		// 2 needs paired together.
		for (const matchId of ['m-r1-alice-1', 'm-r1-alice-2']) expect(h.lobby.recordGameResult(id, t1Alice, { matchId, winner: 0 }).ok).toBe(true);
		for (const matchId of ['m-r1-bob-1', 'm-r1-bob-2']) expect(h.lobby.recordGameResult(id, t1Bob, { matchId, winner: 0 }).ok).toBe(true);

		const pod2 = (await call(h, 'GET', `/api/rooms/${id}`, { as: 'alice' })).json() as import('../room/lobby.ts').MagicRoomView;
		expect(pod2.game!.pod?.round, 'round 2 begins').toBe(2);

		// Round 2 (by score) pairs the two winners together — alice vs bob
		// directly — so this is ONE table, not two. (Carol, 0-1, draws the lone
		// AI again — humans first: a bot only takes a human with no human left, and
		// she is the only human left once alice and bob are paired.)
		const aliceRoom2 = (await call(h, 'GET', `/api/rooms/${id}`, { as: 'alice' })).json() as RoomView;
		const bobRoom2 = (await call(h, 'GET', `/api/rooms/${id}`, { as: 'bob' })).json() as RoomView;
		const t2Alice = tableOf(aliceRoom2, aliceId);
		const t2Bob = tableOf(bobRoom2, bobId);
		expect(t2Alice, 'round 2: the field’s two winners, paired together').toBe(t2Bob);

		// Round 2 draws its own decks and bans/picks them, like round 1.
		expect((await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/ready`, { as: 'alice', body: { ready: true, table: t2Alice } })).status).toBe(200);
		const round2 = await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/ready`, { as: 'bob', body: { ready: true, table: t2Bob } });
		expect(round2.status, round2.text).toBe(200);
		expect((round2.json() as GauntletViewLike).phase, 'round 2 draws fresh').toBe('reveal');
		flush();
		expect((await view('alice', t2Alice)).phase, 'and bans and picks').toBe('banpick');
	});
});

/* ── testing rooms (admin only, seeded at boot) ─────────────────────────── */

/**
 * `room/testing-rooms.ts`'s seeded set, proved through the real routes
 * (`openFullApp`), never a parallel construction path — `seedTestingRooms` is
 * the same call `index.ts` makes at boot, given this test's own `Lobby`.
 */
describe('testing rooms (admin only, seeded)', () => {
	it('lists and opens for an admin; a friend never sees them on the list, and every room/table route 404s as if they do not exist', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: (entry) => logged.push(entry), library: TABLES_LIBRARY });

		const friendList = await call(h, 'GET', '/api/rooms');
		const friendRooms = (friendList.json() as { rooms: { name: string; testing: boolean }[] }).rooms;
		expect(friendRooms.some((r) => r.testing)).toBe(false);
		expect(friendRooms.some((r) => r.name.startsWith('Testing:'))).toBe(false);

		const adminList = await call(h, 'GET', '/api/rooms', { headers: { 'x-hadoku-tier': 'admin' } });
		const adminRooms = (adminList.json() as { rooms: { id: string; name: string; testing: boolean }[] }).rooms;
		const testingRooms = adminRooms.filter((r) => r.testing);
		// Fourteen rooms need nothing beyond `Lobby.create`/`setSettings`/
		// `sitPod`/`aiPod`/`recordGameResult` (the four original testing rooms,
		// seven board-state rooms — lane testing-states, 2026-10-23, trigger storm
		// Gifts Ungiven and the 2026-11-16 play test's board included — and the two "round 2" tournament rooms — lane
		// testing-tourney, 2026-10-23); the fifteenth (the set draft) is
		// skipped and logged with no catalog wired — this harness's own
		// `checkPlan`/`newestSetCode` are both omitted.
		expect(testingRooms.map((r) => r.name).sort()).toEqual(
			[
				'Testing: Constructed 1v1 (Classic)',
				'Testing: Constructed tournament (Classic, per-round decks)',
				'Testing: Cube draft (MTGO Vintage Cube 2025-04)',
				'Testing: Gauntlet tournament',
				'Testing: Board — Midgame',
				'Testing: Board — Protection & evasion',
				'Testing: Board — Combat',
				'Testing: Board — Stack',
				'Testing: Board — Big board',
				'Testing: Board — Trigger storm',
				'Testing: Board — Gifts Ungiven',
				'Testing: Board — Play test 11-16',
				'Testing: Constructed tournament — round 2',
				'Testing: Gauntlet tournament — round 2',
				'Testing: Tournament — finished (8 players)',
				'Testing: Tournament — round 2 of 3 (8 players)',
				'Testing: Tournament — your series, sideboarding after game 1',
				'Testing: Tournament — your series, game 1 not started',
				'Testing: Tournament — watching a series between games',
			].sort(),
		);
		expect(logged).toContainEqual(expect.objectContaining({ event: 'testing-room-seed-skipped', name: 'Testing: Set draft' }));

		const target = testingRooms[0]!;

		// A non-admin: 404 on the room itself, on joining it, and on its table —
		// one guard, every `/:id…` and `/rooms/:roomId…` route, as if it never existed.
		expect((await call(h, 'GET', `/api/rooms/${target.id}`)).status).toBe(404);
		expect((await call(h, 'POST', `/api/rooms/${target.id}/join`)).status).toBe(404);
		expect((await call(h, 'GET', `/api/tables/rooms/${target.id}`)).status).toBe(404);

		// An admin: sees it, and can open it. An ORDINARY testing room carries no
		// `scenario` at all (`room/lobby.ts`'s `viewOf` only ever spreads it in
		// when `RoomRecord.scenario` is set).
		const adminGet = await call(h, 'GET', `/api/rooms/${target.id}`, { headers: { 'x-hadoku-tier': 'admin' } });
		expect(adminGet.status).toBe(200);
		expect((adminGet.json() as { testing: boolean }).testing).toBe(true);
		expect(Object.keys(adminGet.json() as object)).not.toContain('scenario');

		// A board-state room's DOES carry its scenario — to an admin, which is
		// never a problem: a non-admin cannot reach this room at all (the 404s
		// just above), so there is no body for the field to leak into.
		const board = adminRooms.find((r) => r.name === 'Testing: Board — Midgame')!;
		const boardGet = await call(h, 'GET', `/api/rooms/${board.id}`, { headers: { 'x-hadoku-tier': 'admin' } });
		expect(boardGet.status).toBe(200);
		expect((boardGet.json() as { game: { scenario: string } }).game.scenario).toContain('Elspeth');
	});

	// Lane testing-states, 2026-10-23: `scenario` rides the same "no field for
	// it" rule `testing` already does (`CreateRoomInput.scenario`'s doc) — not
	// a second gate on top of admin-only, because there is no body a client
	// (admin or not) can ever send it in at all.
	it('a board-state room’s scenario is set only by `room/testing-rooms.ts`: no create body, admin or not, can set or read one back', async () => {
		const h = await openFullApp(await tempDir());
		const admin = { headers: { 'x-hadoku-tier': 'admin' } };
		for (const headers of [{}, admin]) {
			const res = await call(h, 'POST', '/api/rooms', { headers, body: { name: 'Smuggled', scenario: 'turn=1\n' } });
			expect(res.status, res.text).toBe(400);
			expect((res.json() as { error: string }).error).toMatch(/unknown field/);
		}
	});

	it('a "your series" room hands its seat, deck and lead to the first admin in; a watching room keeps its player', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {}, library: TABLES_LIBRARY });
		const admin = (as: string) => ({ as, headers: { 'x-hadoku-tier': 'admin' } });
		const rooms = ((await call(h, 'GET', '/api/rooms', admin('alice'))).json() as { rooms: { id: string; name: string }[] }).rooms;
		const idOf = (name: string): string => rooms.find((r) => r.name === name)!.id;

		// Sideboarding: Alice comes in as the entrant, 1–0 up, her deck registered for the series.
		const sideboarding = idOf(TESTING_SIDEBOARDING_NAME);
		const joined = await call(h, 'POST', `/api/rooms/${sideboarding}/join`, admin('alice'));
		expect(joined.status, joined.text).toBe(200);
		const alice = (joined.json() as { you: { id: string; leader: boolean } }).you;
		expect(alice.leader).toBe(true);
		const room = h.lobby.get(sideboarding)!;
		expect(room.members.map((m) => m.id)).toEqual([alice.id]);
		const seated = (id: string) => (t: { players: { memberId: string }[] }) => t.players.some((p) => p.memberId === id);
		const table = room.tables!.find(seated(alice.id))!;
		expect(table.series.phase).toBe('sideboarding');
		expect(table.series.wins).toEqual([1, 0]);
		expect(room.game!.pod?.pairings[0]?.players).toContain(alice.id);
		expect(JSON.stringify(room), 'nothing still names the stand-in').not.toContain('testing-stand-in');
		const held = h.lobby.playerState(sideboarding, alice.id) as { deck: unknown; seriesDeck: unknown };
		expect(held.deck).not.toBeNull();
		expect(held.seriesDeck).toEqual(held.deck);
		// The next admin in watches.
		const bob = (await call(h, 'POST', `/api/rooms/${sideboarding}/join`, admin('bob'))).json() as { you: { id: string; leader: boolean } };
		expect(bob.you.leader).toBe(false);
		expect(h.lobby.get(sideboarding)!.tables!.some(seated(bob.you.id))).toBe(false);

		// Game 1 not started: hers, 0–0.
		const fresh = idOf(TESTING_FIRST_GAME_NAME);
		const mine = ((await call(h, 'POST', `/api/rooms/${fresh}/join`, admin('alice'))).json() as { you: { id: string } }).you.id;
		const freshTable = h.lobby.get(fresh)!.tables!.find(seated(mine))!;
		expect(freshTable.series.games).toEqual([]);

		// Watching: the seed keeps its seat between games, and Alice only watches.
		const waiting = idOf(TESTING_WAITING_NAME);
		const watcher = ((await call(h, 'POST', `/api/rooms/${waiting}/join`, admin('alice'))).json() as { you: { id: string } }).you.id;
		const waitingTable = h.lobby.get(waiting)!.tables!.find(seated(TESTING_SEED_CALLER.id))!;
		expect(waitingTable.series.phase).toBe('sideboarding');
		expect(waitingTable.players.map((p) => p.memberId)).not.toContain(watcher);
	});

	it('resets a board-state room into the SAME scenario it was seeded with', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {} });
		const admin = { headers: { 'x-hadoku-tier': 'admin' } };
		const before = (await call(h, 'GET', '/api/rooms', admin)).json() as { rooms: { id: string; name: string }[] };
		const room = before.rooms.find((r) => r.name === 'Testing: Board — Stack')!;
		const originalScenario = h.lobby.get(room.id)?.game!.scenario;
		expect(originalScenario).toBeDefined();

		// `/:id/reset` fires `deps.reseedTesting` without awaiting it (`http/rooms.ts`'s
		// own fire-and-forget, same as a real close) — this harness (unlike
		// `index.ts`) wires no such hook at all, so the test runs the SAME
		// `seedTestingRooms` call `reseedTesting` would have, directly and awaited.
		expect((await call(h, 'POST', `/api/rooms/${room.id}/reset`, admin)).status).toBe(200);
		expect(h.lobby.get(room.id), 'the old id is gone; reseeding mints a fresh one').toBeUndefined();
		await seedTestingRooms({ lobby: h.lobby, log: () => {} });

		const after = (await call(h, 'GET', '/api/rooms', admin)).json() as { rooms: { id: string; name: string }[] };
		const recreated = after.rooms.find((r) => r.name === 'Testing: Board — Stack')!;
		expect(recreated.id).not.toBe(room.id);
		expect(h.lobby.get(recreated.id)?.game!.scenario).toBe(originalScenario);
	});

	it('is the admin’s to run: the seeding account is not a member, and the first to join leads it', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {} });
		const admin = { headers: { 'x-hadoku-tier': 'admin' } };
		const listed = (await call(h, 'GET', '/api/rooms', admin)).json() as { rooms: { id: string; name: string; testing: boolean }[] };
		const room = listed.rooms.find((r) => r.name === 'Testing: Constructed 1v1 (Classic)')!;
		expect(h.lobby.get(room.id)?.members, 'nobody is in a seeded room').toEqual([]);

		expect((await call(h, 'POST', `/api/rooms/${room.id}/join`, admin)).status).toBe(200);
		const joined = h.lobby.get(room.id)!;
		expect(joined.members.map((m) => m.id)).toEqual([joined.leader]);
		const patched = await call(h, 'PATCH', `/api/rooms/${room.id}`, { ...admin, body: { settings: { tournament: true } } });
		expect(patched.status, patched.text).toBe(200);
	});

	it('resets from the list: an admin who is not in it ends it, a friend gets a 404, an ordinary room is never reset', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {} });
		const admin = { headers: { 'x-hadoku-tier': 'admin' } };
		const listed = (await call(h, 'GET', '/api/rooms', admin)).json() as { rooms: { id: string; name: string; testing: boolean }[] };
		const room = listed.rooms.find((r) => r.name === 'Testing: Constructed 1v1 (Classic)')!;

		expect((await call(h, 'POST', `/api/rooms/${room.id}/reset`)).status, 'a friend: as if it did not exist').toBe(404);
		expect(h.lobby.get(room.id)).toBeDefined();

		const reset = await call(h, 'POST', `/api/rooms/${room.id}/reset`, admin);
		expect(reset.status, reset.text).toBe(200);
		expect(h.lobby.get(room.id), 'the room is closed; the seed recreates it').toBeUndefined();

		const created = await call(h, 'POST', '/api/rooms', { ...admin, body: { name: 'Ordinary' } });
		const ordinary = (created.json() as { id: string }).id;
		expect((await call(h, 'POST', `/api/rooms/${ordinary}/reset`, admin)).status, 'only a testing room resets').toBe(404);
		expect(h.lobby.get(ordinary)).toBeDefined();
	});

	it('boots idempotently: seeding twice on the same store never duplicates a room', async () => {
		const dir = await tempDir();
		const first = await openFullApp(dir);
		await seedTestingRooms({ lobby: first.lobby });
		const countAfterFirstBoot = first.lobby.list().filter((r) => r.testing).length;
		expect(countAfterFirstBoot).toBeGreaterThan(0);

		// A second boot against the SAME store (`openLobby` restores every room
		// `first` just wrote) — the same idempotent call finds every name
		// already taken and creates nothing.
		const second = await openFullApp(dir);
		await seedTestingRooms({ lobby: second.lobby });
		const countAfterSecondBoot = second.lobby.list().filter((r) => r.testing).length;
		expect(countAfterSecondBoot).toBe(countAfterFirstBoot);
	});

	it('never rejects: a catalog that fails (the pool JVM not answering "sets") skips the set draft, logged, and the rest is seeded', async () => {
		// `index.ts` starts the seed unawaited; a rejection there is unhandled and Node ends the server
		// with it (a claw's play server, 2026-10-26: `pool JVM did not answer "sets" within 30000ms`).
		const h = await openFullApp(await tempDir());
		const seen: Record<string, unknown>[] = [];
		const seeded = seedTestingRooms({
			lobby: h.lobby,
			log: (entry) => seen.push(entry),
			library: TABLES_LIBRARY,
			newestSetCode: () => Promise.reject(new Error('pool JVM did not answer "sets" within 30000ms')),
			checkPlan: () => Promise.reject(new Error('never asked')),
		});
		await expect(seeded).resolves.toBeUndefined();
		expect(seen).toContainEqual(expect.objectContaining({ event: 'testing-room-seed-failed', name: 'Testing: Set draft', detail: 'pool JVM did not answer "sets" within 30000ms' }));
		expect(h.lobby.list().filter((r) => r.testing).map((r) => r.name)).toContain(TESTING_GAUNTLET_ROUND2_NAME);
	});

	it('never waits on the catalog: every room that needs no JVM is listed while the set catalog is still pending', async () => {
		// A loaded host's pool JVM took 32 s to answer "sets"; the round-2 rooms seeded behind it, and an admin saw none of them.
		const h = await openFullApp(await tempDir());
		let answerCatalog: (code: string | null) => void = () => {};
		const seeded = seedTestingRooms({
			lobby: h.lobby,
			log: () => {},
			library: TABLES_LIBRARY,
			newestSetCode: () => new Promise((resolve) => (answerCatalog = resolve)),
			checkPlan: () => Promise.reject(new Error('never asked')),
		});
		// The seed gives way for a turn before each room (`seedTestingRooms`'s doc): wait those turns
		// out, a bounded number, with the catalog still unanswered throughout.
		const listed = (): string[] => h.lobby.list().filter((r) => r.testing).map((r) => r.name);
		for (let turn = 0; turn < 64 && !listed().includes(TESTING_GAUNTLET_ROUND2_NAME); turn += 1) await new Promise((resolve) => setImmediate(resolve));
		const names = listed();
		expect(names).toContain(TESTING_CLASSIC_ROUND2_NAME);
		expect(names).toContain(TESTING_GAUNTLET_ROUND2_NAME);
		expect(names).not.toContain('Testing: Set draft');
		answerCatalog(null);
		await expect(seeded).resolves.toBeUndefined();
	});

	it('is never swept: `sweep` forgets every idle room except a testing one', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby });
		const testingIds = h.lobby.list().filter((r) => r.testing).map((r) => r.id);
		expect(testingIds.length).toBeGreaterThan(0);

		// `idleMs: 0` sweeps every room whose `updatedAt` is not AFTER right
		// now — every ordinary room ever created in this test, including the
		// one `openFullApp`'s own harness never makes but a sibling test might
		// have. A testing room is skipped before that clock comparison even runs.
		const dropped = h.lobby.sweep(0);
		for (const id of testingIds) expect(dropped).not.toContain(id);
		const stillTesting = h.lobby.list().filter((r) => r.testing).map((r) => r.id);
		expect(stillTesting.sort()).toEqual(testingIds.sort());
	});
});

/**
 * "Testing: Draft pod — one pick left" (the operator, 2026-11-19): dealt and drafted by the seed
 * through the lobby and the server's own pods, as `plugins/rooms.ts` wires them.
 */
describe('the walk room: a pod drafted down to its last pick, against an AI that gives each game up', () => {
	const admin = (as: string) => ({ as, headers: { 'x-hadoku-tier': 'admin' } });
	const walkCard = (i: number): DraftCard => ({
		cardId: `walk-${i}`,
		name: `Walk card ${i}`,
		manaCost: [],
		manaValue: 0,
		colors: [],
		typeLine: 'Creature — Test',
		oracleText: '',
		setCode: 'WLK',
		collectorNumber: String(i),
		rarity: 'common',
	});
	const WALK_POOL = Array.from({ length: 400 }, (_, i) => walkCard(i));

	async function seeded() {
		const draftRooms = createDraftRooms({ presence: testPresence, resolver: { cards: () => WALK_POOL, name: () => 'Walk cube' }, defaultPlan: DEFAULT_PLAN });
		const h = await openFullApp(await tempDir(), { draftRooms });
		const seedLog: Record<string, unknown>[] = [];
		const seed = (): Promise<void> => seedTestingRooms({ lobby: h.lobby, log: (e) => seedLog.push(e), draftRooms, checkPlan: async () => ({ ok: true, cards: WALK_POOL.length }) });
		await seed();
		const walk = (): string => h.lobby.list().find((r) => r.testing && r.name === TESTING_DRAFT_WALK_NAME)!.id;
		return { h, draftRooms, seed, seedLog, walk };
	}

	it('is seeded with seven AI seats, the draft dealt and every pick made but the stand-in’s last', async () => {
		const { h, draftRooms, seedLog, walk } = await seeded();
		expect(seedLog).toContainEqual(expect.objectContaining({ event: 'testing-room-seeded', name: TESTING_DRAFT_WALK_NAME, picksLeft: 1 }));
		const room = h.lobby.get(walk())!;
		expect(room.members.map((m) => m.id)).toEqual([TESTING_STAND_IN.id]);
		expect(room.game!.pod!.phase).toBe('drafting');
		const state = stateOf(draftRooms.find(walk())!);
		const seat = seatOf(state.table, TESTING_STAND_IN.id)!;
		expect(state.seatCount).toBe(8);
		expect(state.status).toBe('drafting');
		expect(state.pools[seat]).toHaveLength(44);
		expect(packOf(state, seat), 'the last card of the last pack is in front of it').toHaveLength(1);
		expect(state.packNumber).toBe(3);
		for (let s = 0; s < state.seatCount; s++) if (s !== seat) expect(state.pools[s], `AI seat ${s} has drafted`).toHaveLength(45);
	});

	it('the first admin in takes the seat and the pool it drafted, makes the one pick, and the pod is building', async () => {
		const { h, draftRooms, walk } = await seeded();
		const id = walk();
		const joined = await call(h, 'POST', `/api/rooms/${id}/join`, admin('alice'));
		expect(joined.status, joined.text).toBe(200);
		const alice = (joined.json() as { you: { id: string; leader: boolean } }).you;
		expect(alice.leader).toBe(true);
		const draft = draftRooms.find(id)!;
		expect(JSON.stringify([h.lobby.get(id), stateOf(draft)]), 'nothing still names the stand-in').not.toContain('testing-stand-in');
		// Her own join of the draft: the seat is hers, under her name.
		const { seat } = joinDraftRoom(draft, 'socket-alice', alice.id, 'admin', draftRooms.drafters(id));
		expect(seat).not.toBeNull();
		expect(stateOf(draft).displayNames[seat!]).toBe('user-alice');
		expect(stateOf(draft).pools[seat!]).toHaveLength(44);
		// The next admin in watches: the pod was dealt to its drafters.
		const bob = (await call(h, 'POST', `/api/rooms/${id}/join`, admin('bob'))).json() as { you: { id: string } };
		expect(joinDraftRoom(draft, 'socket-bob', bob.you.id, 'admin', draftRooms.drafters(id)).seat).toBeNull();

		const last = packOf(stateOf(draft), seat!)[0]!;
		const picked = pick(stateOf(draft), seat!, last.cardId);
		expect(picked.ok).toBe(true);
		draft.app.state = picked.state;
		expect(picked.state.status).toBe('complete');
		expect(picked.state.pools[seat!]).toHaveLength(45);
		expect(h.lobby.get(id)!.game!.pod!.phase).toBe('building');
	});

	it('is skipped and logged on a server with no pods, and seeded again fresh once an admin has closed it', async () => {
		const bare = await openFullApp(await tempDir());
		const bareLog: Record<string, unknown>[] = [];
		await seedTestingRooms({ lobby: bare.lobby, log: (e) => bareLog.push(e) });
		expect(bareLog).toContainEqual(expect.objectContaining({ event: 'testing-room-seed-skipped', name: TESTING_DRAFT_WALK_NAME }));
		expect(bare.lobby.list().some((r) => r.name === TESTING_DRAFT_WALK_NAME)).toBe(false);

		const { h, draftRooms, seed, walk } = await seeded();
		const first = walk();
		await seed();
		expect(h.lobby.list().filter((r) => r.name === TESTING_DRAFT_WALK_NAME), 'a second seed makes no second room').toHaveLength(1);
		const alice = ((await call(h, 'POST', `/api/rooms/${first}/join`, admin('alice'))).json() as { you: { id: string } }).you;
		expect((await call(h, 'POST', `/api/rooms/${first}/close`, admin('alice'))).status).toBe(200);
		await seed();
		const second = walk();
		expect(second).not.toBe(first);
		expect(h.lobby.get(second)!.members.map((m) => m.id), 'the stand-in again, not the admin who closed the last one').toEqual([TESTING_STAND_IN.id]);
		expect(h.lobby.get(second)!.members.map((m) => m.id)).not.toContain(alice.id);
		const state = stateOf(draftRooms.find(second)!);
		expect(state.pools[seatOf(state.table, TESTING_STAND_IN.id)!]).toHaveLength(44);
	});
});

/**
 * Lane testing-tourney, 2026-10-23 (the operator: "some rooms that have
 * tournaments and games in progress so i can validate the ui and game
 * actions better") — `testing-rooms.ts`'s two "round 2" rooms, seeded through
 * the real lobby/table routes (`openFullApp`), never a parallel pod
 * construction path: round 1 is "played" with real `recordGameResult` calls
 * (the same call a real table's own match end makes), the seed identity
 * leaves, and an admin picks up its freed seat exactly as a real entrant
 * would mid-tournament.
 */
describe('the "round 2" tournament rooms (admin only, seeded in progress)', () => {
	const admin = { headers: { 'x-hadoku-tier': 'admin' } };

	/** Round 2's own table id, standings and an admin reads: both rooms share this shape. */
	async function round2Of(h: Harness, name: string): Promise<{ id: string; pod: { round: number; results: unknown[]; standings: unknown[]; pairings: { tableId: string; players: [string, string] }[] } }> {
		const listed = (await call(h, 'GET', '/api/rooms', admin)).json() as { rooms: { id: string; name: string }[] };
		const room = listed.rooms.find((r) => r.name === name);
		expect(room, `${name} is seeded`).toBeDefined();
		const got = (await call(h, 'GET', `/api/rooms/${room!.id}`, admin)).json() as {
			game: { pod: { round: number; results: unknown[]; standings: unknown[]; pairings: { tableId: string; players: [string, string] }[] } | null };
		};
		expect(got.game.pod, `${name} uses a pod`).not.toBeNull();
		return { id: room!.id, pod: got.game.pod! };
	}

	it('both rooms seed with round 1 decided (a result per entrant) and standings for all three, paired into round 2 with one live table', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {}, library: TABLES_LIBRARY });

		for (const name of [TESTING_CLASSIC_ROUND2_NAME, TESTING_GAUNTLET_ROUND2_NAME]) {
			const { id, pod } = await round2Of(h, name);
			expect(pod.round, `${name}: round 2 is open`).toBe(2);
			// Round 1: the seed's live win over one AI, and the other AI's bye — PLUS
			// round 2's own bye, awarded the instant it pairs (`#advancePodRound`'s
			// own doc), before its one live game is ever played. The room holds all
			// three; its page is sent the seed's alone, a bot's bye being no match a
			// person played (`podForPeople`).
			expect(h.lobby.get(id)?.game?.pod?.results, `${name}: round 1 decided, plus round 2's own bye`).toHaveLength(3);
			expect(pod.results, `${name}: the page draws the seed's own match`).toHaveLength(1);
			// The seed plus two AI entrants, each met by the seed: three standings rows.
			expect(pod.standings, `${name}: standings for all three`).toHaveLength(3);
			// Round 2: one live pairing, the seed's seat against the other AI (never the one it already played).
			expect(pod.pairings, `${name}: round 2 paired`).toHaveLength(1);
			const [a, b] = pod.pairings[0]!.players;
			expect([isPodAi(a), isPodAi(b)].filter(Boolean), `${name}: one human, one AI`).toHaveLength(1);
		}
	});

	it('the admin can join an emptied room, sit in round 2’s freed seat, and (Classic) load a legal deck — refused only by this harness’s own "no match registry", never a game-state refusal', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {}, library: TABLES_LIBRARY });
		const { id, pod } = await round2Of(h, TESTING_CLASSIC_ROUND2_NAME);
		const tableId = pod.pairings[0]!.tableId;

		expect(h.lobby.get(id)?.members, 'the seed has left; the room is empty').toEqual([]);
		expect((await call(h, 'POST', `/api/rooms/${id}/join`, admin)).status).toBe(200);
		expect(h.lobby.get(id)?.leader, 'the first admin in leads it').toBe(h.lobby.get(id)?.members[0]?.id);

		expect((await call(h, 'POST', `/api/tables/rooms/${id}/sit`, { ...admin, body: { table: tableId } })).status).toBe(200);
		const legalDeck = (await call(h, 'GET', `/api/rooms/${id}`, admin)).json() as { game: { format: string } };
		const anyLegalDeck = TABLES_LIBRARY.decks.find((d) => d.era === legalDeck.game.format)?.id ?? TABLES_LIBRARY.decks[0]!.id;
		const deckRes = await call(h, 'PUT', `/api/tables/rooms/${id}/deck`, { ...admin, body: { deck: { library: anyLegalDeck }, table: tableId } });
		expect(deckRes.status, deckRes.text).toBe(200);

		const started = await call(h, 'POST', '/api/play/matches', { ...admin, body: { room: id, bot: true, table: tableId } });
		expect(started.status, started.text).toBe(503);
		expect((started.json() as { error: string }).error).toMatch(/match registry/);
	});

	it('the admin can join and sit in the Gauntlet room’s round 2, and readying deals a fresh board against the tournament AI', async () => {
		const timers: (() => void)[] = [];
		const schedule = (fn: () => void): void => void timers.push(fn);
		const flush = (): void => {
			while (timers.length > 0) timers.shift()!();
		};
		const h = await openFullApp(await tempDir(), { schedule });
		await seedTestingRooms({ lobby: h.lobby, log: () => {} });
		const { id, pod } = await round2Of(h, TESTING_GAUNTLET_ROUND2_NAME);
		const tableId = pod.pairings[0]!.tableId;

		expect((await call(h, 'POST', `/api/rooms/${id}/join`, admin)).status).toBe(200);
		expect((await call(h, 'POST', `/api/tables/rooms/${id}/sit`, { ...admin, body: { table: tableId } })).status).toBe(200);

		const readied = await call(h, 'POST', `/api/tables/rooms/${id}/gauntlet/ready`, { ...admin, body: { ready: true, table: tableId } });
		expect(readied.status, readied.text).toBe(200);
		flush(); // the reveal's own end timer
		const view = (await call(h, 'GET', `/api/tables/rooms/${id}/gauntlet?table=${tableId}`, admin)).json() as { phase: string };
		expect(view.phase, 'a fresh draw, banned/picked against the tournament AI').toBe('banpick');
	});

	it('Reset recreates a round-2 room fresh, in the same round-2 starting state', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {}, library: TABLES_LIBRARY });
		const before = await round2Of(h, TESTING_CLASSIC_ROUND2_NAME);

		expect((await call(h, 'POST', `/api/rooms/${before.id}/reset`, admin)).status).toBe(200);
		expect(h.lobby.get(before.id)).toBeUndefined();
		await seedTestingRooms({ lobby: h.lobby, log: () => {}, library: TABLES_LIBRARY });

		const after = await round2Of(h, TESTING_CLASSIC_ROUND2_NAME);
		expect(after.id).not.toBe(before.id);
		expect(after.pod.round).toBe(2);
		expect(h.lobby.get(after.id)?.game?.pod?.results).toHaveLength(3);
		expect(after.pod.standings).toHaveLength(3);
	});
});

describe('the eight-player tournament rooms (admin only, seeded finished and mid-rounds)', () => {
	const admin = { headers: { 'x-hadoku-tier': 'admin' } };
	type Pod = { phase: string; round: number; rounds: number; results: { round: number; playerA: string; playerB: string | null; gamesA: number; gamesB: number }[]; standings: { id: string }[]; pairings: unknown[] };

	async function podOf(h: Harness, name: string): Promise<{ id: string; pod: Pod; members: { id: string; name: string }[] }> {
		const listed = (await call(h, 'GET', '/api/rooms', admin)).json() as { rooms: { id: string; name: string }[] };
		const room = listed.rooms.find((r) => r.name === name);
		expect(room, `${name} is seeded`).toBeDefined();
		const got = (await call(h, 'GET', `/api/rooms/${room!.id}`, admin)).json() as { game: { pod: Pod }; members: { id: string; name: string }[] };
		return { id: room!.id, pod: got.game.pod, members: got.members };
	}

	it('the finished room has played all three rounds of an eight-player field to done, the seed still in it', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {} });
		const { id, pod, members } = await podOf(h, TESTING_TOURNAMENT_DONE_NAME);
		const held = h.lobby.get(id)!.game!.pod!;
		expect(pod.phase).toBe('done');
		expect(pod.rounds).toBe(3);
		expect(held.standings).toHaveLength(8);
		expect(held.results.filter((r) => r.playerB !== null)).toHaveLength(12);
		expect(held.results.some((r) => r.gamesA + r.gamesB === 3), 'a 2-1 series among the results').toBe(true);
		expect(members.map((m) => m.id)).toEqual([TESTING_SEED_CALLER.id]);
		// The page is sent what the seed played: their three matches, them and the three bots they met.
		expect(pod.results).toHaveLength(3);
		expect(pod.standings.map((s) => s.id)).toEqual(held.standings.map((s) => s.id).filter((s) => !isPodAi(s) || pod.results.some((r) => r.playerA === s || r.playerB === s)));
		expect(pod.standings).toHaveLength(4);
	});

	it('the seed and a stand-in keep their names across a restart, though a saved room keeps none', async () => {
		const dir = await tempDir();
		await seedTestingRooms({ lobby: await openLobby({ dir }), log: () => {}, library: TABLES_LIBRARY });
		const reopened = await openLobby({ dir });
		await seedTestingRooms({ lobby: reopened, log: () => {}, library: TABLES_LIBRARY });
		const room = reopened.list().find((r) => r.name === TESTING_TOURNAMENT_DONE_NAME);
		expect(room?.members.find((m) => m.id === TESTING_SEED_CALLER.id)?.name).toBe(TESTING_SEED_CALLER.name);
		const yours = reopened.list().find((r) => r.name === TESTING_SIDEBOARDING_NAME);
		expect(yours?.members.find((m) => m.id === TESTING_STAND_IN.id)?.name).toBe(TESTING_STAND_IN.name);
	});

	it('a finished testing tournament never reaches the real Tournaments archive', async () => {
		const archived: unknown[] = [];
		const lobby = await openLobby({ dir: await tempDir(), onTournament: (t) => void archived.push(t) });
		await seedTestingRooms({ lobby, log: () => {} });
		expect(lobby.list().find((r) => r.name === TESTING_TOURNAMENT_DONE_NAME)?.game!.pod?.phase).toBe('done');
		expect(archived).toEqual([]);
	});

	it('the mid-rounds room is in round 2 of 3, round 1 decided and round 2 paired', async () => {
		const h = await openFullApp(await tempDir());
		await seedTestingRooms({ lobby: h.lobby, log: () => {} });
		const { id, pod } = await podOf(h, TESTING_TOURNAMENT_MID_NAME);
		const held = h.lobby.get(id)!.game!.pod!;
		expect(pod.phase).toBe('rounds');
		expect([pod.round, pod.rounds]).toEqual([2, 3]);
		expect(held.results.filter((r) => r.round === 1)).toHaveLength(4);
		// Round 2: the seed's one live table; the three AI-vs-AI pairings settled at the pairing.
		expect(pod.pairings).toHaveLength(1);
		expect(held.results.filter((r) => r.round === 2)).toHaveLength(3);
		// The page is sent the seed's round 1 match and its live table, and nothing of the bots' own games.
		expect(pod.results).toHaveLength(1);
		expect(pod.standings).toHaveLength(3);
	});
});

describe("an event's room before its seats open", () => {
	it('answers a pod sit, an AI seat, a table sit and a deck that would seat 409, in words', async () => {
		const h = await openFullApp(await tempDir());
		const organizer = { id: 'fk:9999999999999999', name: 'user-org', userId: 'uid-user-org' };
		const pod = h.lobby.create(organizer, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin', scheduledFor: Date.now() + 2 * 60 * 60_000 });
		const table = h.lobby.create(organizer, { name: 'Cup', gameType: 'constructed-1v1', clientMode: 'builtin', scheduledFor: Date.now() + 2 * 60 * 60_000 });
		if (!pod.ok || !table.ok) throw new Error('create failed');
		const shut = { error: podsMod.SEATS_SHUT };
		for (const id of [pod.room.id, table.room.id]) expect((await call(h, 'POST', `/api/rooms/${id}/join`)).status).toBe(200);
		expect(h.lobby.get(pod.room.id)?.game!.pod?.seats.every((s) => s === null), 'coming in seats nobody').toBe(true);
		expect(magicView(h.lobby.get(table.room.id))?.tables[0]?.players, 'at a table either').toEqual([]);

		const sat = await call(h, 'POST', `/api/rooms/${pod.room.id}/seats/sit`, { body: { seat: 0 } });
		expect([sat.status, sat.json()]).toEqual([409, shut]);
		const ai = await call(h, 'POST', `/api/rooms/${pod.room.id}/seats/bot-on`, { body: { seat: 1 } });
		expect([ai.status, ai.json()]).toEqual([403, { error: 'only the room leader can do that' }]);
		expect(h.lobby.aiSeat(pod.room.id, organizer.id, 1, true), "the organizer's AI waits too").toEqual({ ok: false, reason: 'not-open' });

		const tableSat = await call(h, 'POST', `/api/tables/rooms/${table.room.id}/sit`, {});
		expect([tableSat.status, tableSat.json()]).toEqual([409, shut]);
		const deck = TABLES_LIBRARY.decks.find((d) => d.era === NEWEST_POOL)!.id;
		const held = await call(h, 'PUT', `/api/tables/rooms/${table.room.id}/deck`, { body: { deck: { library: deck } } });
		expect([held.status, held.json()]).toEqual([409, shut]);
	});
});
