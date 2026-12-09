/**
 * A relay game's whole server: `startRelayGame({...})`, and the game is its config.
 *
 * A relay game runs its match in one browser, its host's, and the relay carries it to the others
 * (`play/relay-socket.ts`): the server keeps no game state, only the rooms around it. Every such
 * game needs the same server, so it is here, once — bomberman's `index.ts` and the game
 * template's plugins each built it by hand before.
 *
 *   the kernel     `@hadoku/service-kernel/server`'s `createGameServer`: express, socket.io,
 *                  provenance and the tier floor, `/health`, telemetry, account erase, listen, the
 *                  deploy handover and shutdown
 *   config + auth  `createConfig` under the game's env prefix and defaults; `createGameAuth`
 *   lobby          the rooms, restored from disk (`plainRoomType`: marked seats, one kept open,
 *                  a persona per bot), swept when idle, and each one's relay match
 *   people         every member named and dressed from their account (`attachPeople`)
 *   users          the game's per-account document, if it declares one (`users/store.ts`), erased
 *                  and merged with the account
 *   rooms          `/api/rooms*` (room-core, with its seat routes) and `/:id/start`, the
 *                  countdown every page counts to (`room/starts.ts`)
 *   settings       the game's declared settings (`RelayGameOptions.settings`): stored with the
 *                  room, in every room body, the leader's to change by `PATCH /:id { settings }`,
 *                  a `LIVE` field locked from a Start's countdown until its round is over
 *   telemetry      `/api/usage` (the page's usage trail) and `/api/client-events` (a page's own
 *                  telemetry, for a page `PageEventSchema` names), after the game's own routes
 *   page           the game's own static directories, then index.html for every client route
 *   /room          chat, roster and presence (`room/serve.ts`)
 *   relay + feed   the match socket, and the room list pushed to the front page
 *   runtime        for a game whose rules run on this server (`RelayGameOptions.runtime`): its
 *                  match socket over the hosted registry in place of the relay, a room's Start
 *                  opening its match at zero, every room body naming it until it is over
 *
 * A game adds only what is its own, as more kernel plugins (bomberman's round results), reading
 * the shared parts from `ctx.state`.
 */

import type { IncomingHttpHeaders } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { PresenceTracker, type RateLimitConfig } from '@wolffm/rooms-server';
import { isDurableParticipantId, type ParticipantId } from '@wolffm/rooms-protocol';
import { OffLoopRoomStore } from './room/off-loop-store.js';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { createGameServer, type GamePlugin, type GameServer, type GameServerConfig as KernelConfig } from '@hadoku/service-kernel/server';
import { monitoringSink, siteOf } from '@hadoku/service-kernel/telemetry';
import type { HealthExtra } from '@hadoku/service-kernel/health';

import { createGameAuth, type GameAuth } from './auth.js';
import { createConfig, type GameServerConfig } from './config.js';
import { fkOf } from './erase/index.js';
import { roomsEraseSteps } from './erase/rooms.js';
import { usersEraseStep } from './erase/users.js';
import { attachClientEvents } from './http/client-events.js';
import { attachPage } from './http/page.js';
import { attachRoomCore, badRequest, noMatch } from './http/room-core.js';
import { callerOf } from './http/request.js';
import { attachUsage } from './http/usage.js';
import { attachPeople, createPeople, type People } from './people.js';
import type { MatchSpec } from './play/match-host.js';
import { createHostedRegistry, type HostedRegistry, type HostedRestore } from './play/match-registry.js';
import { attachMatchSocket, type FoundMatch, type MatchSocketContext, type MatchSocketGame } from './play/match-socket.js';
import type { HostedMatch } from './play/match/hosted.js';
import { leaderSeatOf, wireRelayRooms } from './play/relay-rooms.js';
import { relayMatches } from './play/runtimes/relay-match.js';
import { configureParticipantIdDomain, identityFromHeaders } from './room/identity.js';
import { LIVE, type AnyRoomSettings } from '@hadoku/platform-wire/room-settings';
import { createRoomBodyFor, EmptyBodySchema, JoinRoomBodySchema, ReadyBodySchema, roomBody, WatchpartyBindBodySchema } from '@hadoku/platform-wire/room-requests';
import { RoomLobby, type PlatformRoomView, type RoomCreateInput } from './room/lobby.js';
import { MATCH_LIVE, plainRoomType, type PlainGame, type PlainRoomSize, type PlainRoomView, type RoomTypeHooks } from './room/room-type.js';
import { attachServedRoom } from './room/serve.js';
import { COUNTDOWN_MS, createStarts, type Starts, type StartView } from './room/starts.js';
import { attachRoomFeed } from './room/watching.js';
import { statsReporterFor } from './stats/reporter.js';
import { attachResultRoute, type ReportOutcome, type RoundContext } from './stats/relay-results.js';
import { createUserStore, type UserDocShape, type UserStore } from './users/store.js';

/**
 * A relay room: the platform's view, its bots and, while one is pending, its start. `matchId`: a
 * server-run game's match while it is starting or running, so a page reloaded mid-match joins it from
 * the room; else null, and always null for a relay game, whose match is the room itself.
 */
export type RelayRoomView = PlatformRoomView & PlainRoomView & { start: ReturnType<Starts['view']>; matchId: string | null };

/** The lobby a relay game's rooms live in: a room IS its match, and there is one game type. */
export class RelayLobby extends RoomLobby<RelayRoomView, RoomCreateInput> {
	readonly #gameType: string;

	constructor(deps: ConstructorParameters<typeof RoomLobby<RelayRoomView, RoomCreateInput>>[0], gameType: string) {
		super(deps);
		this.#gameType = gameType;
	}

	/** A relay room's match id is its room id. */
	roomOfMatch(matchId: string): RelayRoomView | undefined {
		return this.get(matchId);
	}

	setGameType(roomId: string, _callerId: string, gameType: string): { ok: true; room: RelayRoomView } | { ok: false; reason: string } {
		const room = this.get(roomId);
		if (room === undefined) return { ok: false, reason: 'no-room' };
		return gameType === this.#gameType ? { ok: true, room } : { ok: false, reason: 'mode-locked' };
	}
}

/** What every plugin of a relay game reads: the shared parts, built in the kit's own phases. `D` is the game's per-account document. */
export interface RelayGameState<D = unknown> {
	config: GameServerConfig;
	auth: GameAuth;
	/** From the `stores` phase on. */
	lobby: RelayLobby;
	people: People;
	starts: Starts;
	/** From the `stores` phase on, for a game that declares `users`: each account's document, by userId. */
	users?: UserStore<D>;
	/**
	 * Each `/room` connection's friend key, by participant id: the key its round results are reported
	 * under. A credential, so held only while its participant is connected there or in a room.
	 */
	userKeys: Map<string, string>;
}

export type RelayGamePlugin<D = unknown> = GamePlugin<Record<string, never>, RelayGameState<D>>;

/** A directory served beside the bundle (bomberman's `/game`, its WASM build). */
export interface StaticDir {
	/** The URL path it is served at, `/game`. */
	path: string;
	dir: string;
	/** Files that never change under their name (a hashed build): cached a year. Everything else revalidates. */
	immutable?: RegExp;
	/** Its index, which must exist for the directory to count as built. Default `index.html`. */
	index?: string;
	/** What a request under `path` answers while it is not built (503). */
	missing: string;
	/** A directory that is not built degrades `/health`, saying this, with `field: 'missing'`. */
	health?: { field: string; problem: string };
}

type Msg = { t: string };

/**
 * A game whose rules run on this server: its match (a `HostedMatch`), what its match socket's wire
 * carries, and the spec a room's Start opens it with. `play/fixtures/toy-game/runtime.ts` is one.
 */
export interface ServerRunRuntime<M extends HostedMatch<Msg, Msg>, Spec extends MatchSpec, Input extends { matchId: string }, Ended extends FoundMatch> {
	game: MatchSocketGame<M, Spec, never, Input, Ended>;
	/** Builds match `id`, sending through `kit.ctx` and telling the registry `restartTurn` and `ended` (`createHostedRegistry`'s `make`). Nothing starts here. */
	make(id: string, spec: Spec, kit: { ctx: MatchSocketContext<M>; log(entry: Record<string, unknown>): void; restartTurn(): void; ended(): void }, restore?: HostedRestore): M;
	/** What is kept of a match once the registry lets go of it. */
	ended(match: M): Ended;
	/** The spec a room's Start opens the match with: its seat N is the room's seat N. */
	specOf(room: RelayRoomView, start: StartView): Spec;
	/** Per caller: a start the codec admits over `POST /play/matches`, a restart ask, an undo ask. Absent: none. */
	limits?: Partial<Record<'start' | 'restart' | 'undo', RateLimitConfig>>;
}

export interface RelayGameOptions<D = unknown, M extends HostedMatch<Msg, Msg> = never, Spec extends MatchSpec = MatchSpec, Input extends { matchId: string } = { matchId: string }, Ended extends FoundMatch = FoundMatch> {
	/** The game's id: its log services (`<id>-rooms`, …), its restart event, the `/room` app id. */
	id: string;
	/** Its name, as the page that stands in for a broken bundle says it. */
	name: string;
	/** Its env vars are `<envPrefix>_<NAME>`. */
	envPrefix: string;
	/** The server package's root: what a relative directory resolves against. */
	root: string;
	/** The checkout, for `/health`'s commit. */
	repoRoot: string;
	/** The game's own config defaults by unprefixed name (`PORT`, `BASE_PREFIX`, `ROOMS_DIR`, …). */
	defaults: Readonly<Record<string, string>>;
	/** A game the edge serves to everyone may set its floor to `public`; any other refuses it at boot. */
	allowPublic?: boolean;
	/** The participant-id domain, so ids are this game's own and never another's (`room/identity.ts`). */
	participantDomain: string;
	gameType: string;
	/** A room id as this game's wire admits it. */
	roomIdRe: RegExp;
	/** The room's seats: how many it opens with, the most it grows to, and the relay match's seat count. */
	seats: Pick<PlainRoomSize, 'seats' | 'max' | 'relaySeats'>;
	/** The bundle's fixed-name embed entries; everything else it emits is hashed. */
	embedEntries?: readonly string[];
	statics?: readonly StaticDir[];
	/**
	 * The game's room settings (`@hadoku/platform-wire/room-settings`'s `defineRoomSettings`). A
	 * field locked `LIVE` refuses a change (409, `reason: 'match-live'`) from a Start until the
	 * round it began is over. Absent: the rooms have none, and a `{ settings }` PATCH is refused.
	 */
	settings?: AnyRoomSettings;
	/** The countdown a Start counts down (ms). Default `COUNTDOWN_MS`. */
	countdownMs?: number;
	/**
	 * The game's round results, reported to the game-stats store under the game's id
	 * (`stats/relay-results.ts`): its bundle's payload as the store's report. Absent: no `/result` route.
	 */
	results?: {
		toReport(raw: unknown, ctx: RoundContext): ReportOutcome;
		/** The match roster's id for a bot in `seat`. Default `ai:<seat>`. */
		botClientId?: (seat: number) => string;
	};
	/**
	 * The game's per-account document (`users/store.ts`): kept as `<dataDir>/users/<userId>.json`,
	 * read and written through `ctx.state.users`, deleted with the account and folded into the kept
	 * one on a merge by `merge`. Absent: no store.
	 */
	users?: UserDocShape<D>;
	/** More of the game's own plugins, run in their phases after the kit's own of the same phase. */
	plugins?: readonly RelayGamePlugin<D>[];
	/** Kernel config to override (a test's port, signals off). */
	kernel?: Partial<KernelConfig>;
	/**
	 * Where a room's match runs. `'relay'`, the default: in its host's browser, the relay carrying it.
	 * A {@link ServerRunRuntime}: on this server, behind its match socket in place of the relay, opened
	 * at a room Start's zero under the start's match id, with the room's seated people its seats' owners.
	 */
	runtime?: 'relay' | ServerRunRuntime<M, Spec, Input, Ended>;
}

/** A non-negative int setting: the env's, else the game's default, else `fallback`. */
function intSetting(raw: string | undefined, fallback: number): number {
	const n = Number.parseInt(raw ?? '', 10);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export async function startRelayGame<D = unknown, M extends HostedMatch<Msg, Msg> = never, Spec extends MatchSpec = MatchSpec, Input extends { matchId: string } = { matchId: string }, Ended extends FoundMatch = FoundMatch>(options: RelayGameOptions<D, M, Spec, Input, Ended>): Promise<GameServer<Record<string, never>, RelayGameState<D>>> {
	// Before anything derives an id: every room, relay and HTTP surface below mints them.
	configureParticipantIdDomain(options.participantDomain);
	const { id, envPrefix } = options;
	const env = process.env;
	const config = createConfig({ envPrefix, root: options.root, defaults: options.defaults, ...(options.allowPublic === true ? { allowPublic: true } : {}) });
	const auth = createGameAuth(config, { svc: id });
	mkdirSync(config.logDir, { recursive: true });

	const setting = (name: string): string | undefined => env[`${envPrefix}_${name}`] ?? options.defaults[name];
	const seatHoldMs = intSetting(setting('SEAT_HOLD_MS'), 120_000);
	const disconnectGraceMs = intSetting(setting('DISCONNECT_GRACE_MS'), 5_000);
	// Never below the seat hold: a room whose seats are still held for returning players must
	// outlive the hold, or the sweep loses a game in progress.
	const roomIdleMs = Math.max(intSetting(setting('ROOM_IDLE_MS'), 6 * 60 * 60 * 1000), seatHoldMs + 30_000);

	const log = jsonLogger(id);
	const roomsLog = jsonLogger(`${id}-rooms`);
	const relayLog = jsonLogger(`${id}-relay`);
	const statics = (options.statics ?? []).map((s) => ({ ...s, built: existsSync(join(s.dir, s.index ?? 'index.html')) }));
	const starts = createStarts({ countdownMs: options.countdownMs ?? COUNTDOWN_MS });

	// A round is live from its Start's countdown until the round is over; a `LIVE` setting waits for the lobby.
	let underWay = (roomId: string): boolean => relayMatches.get(roomId)?.underWay === true;
	// A server-run game's match under way, from the `sockets` phase on; a relay game's stays null.
	let matchOf = (_roomId: string): string | null => null;
	const live = (roomId: string): boolean => starts.view(roomId) !== null || underWay(roomId);
	const settings = options.settings === undefined ? undefined : { spec: options.settings, locked: (room: { id: string }, lock: string) => (lock === LIVE && live(room.id) ? MATCH_LIVE : null) };
	const base = plainRoomType<RoomCreateInput>({ ...options.seats, markedSeats: true, keepOneOpen: true, ...(settings === undefined ? {} : { settings }) });
	const roomType: RoomTypeHooks<PlainGame, RoomCreateInput> = {
		...base,
		/** A pending start rides on every room body: every page counts down to it. So does the match under way. */
		view: (room) => ({ ...base.view(room), start: starts.view(room.id), matchId: matchOf(room.id) }),
	};

	const state = { config, auth, starts, userKeys: new Map<string, string>() } as RelayGameState<D>;
	/**
	 * Remember the friend key on these SANITIZED headers (the edge's provenance check has already
	 * deleted one it did not vouch for), under the participant id the room knows its member by.
	 * Learned from every api request, every `/room` handshake and every relay handshake: an EMBED
	 * opens no `/room` socket (its host draws the room), so a key learned only there left every
	 * embedded player a guest, and a four-person bomberman session inside watchparty was refused
	 * as `too-few-players` (2026-12-09).
	 */
	const learnKey = (headers: IncomingHttpHeaders, socketId = ''): void => {
		const key = headers['x-user-key'];
		if (typeof key !== 'string' || key === '') return;
		const participantId = identityFromHeaders(headers, socketId);
		// With no userId the id is the socket's own, which names nobody a room seats.
		if (!isDurableParticipantId(participantId)) return;
		state.userKeys.set(participantId, key);
	};

	const lobbyPlugin: RelayGamePlugin<D> = {
		name: 'lobby',
		phase: 'stores',
		async setup(ctx) {
			const lobby = new RelayLobby(
				{
					store: new OffLoopRoomStore(config.roomsDir),
					now: Date.now,
					log: roomsLog,
					typeOf: (gameType) => (gameType === options.gameType ? (roomType as RoomTypeHooks<unknown, RoomCreateInput>) : undefined),
					watchpartyRoom: { name: 'Room', gameType: options.gameType },
				},
				options.gameType,
			);
			const restored = await lobby.open();
			roomsLog({ evt: 'lobby-open', rooms: restored });
			ctx.state.lobby = lobby;
			ctx.gauge('rooms', () => lobby.list().length);
			lobby.onChange((roomId) => {
				if (lobby.get(roomId) === undefined) starts.forget(roomId);
			});
			const sweep = setInterval(() => lobby.sweep(roomIdleMs), 60_000);
			sweep.unref();

			const people = createPeople({
				baseUrl: config.prefsBaseUrl,
				serviceKey: config.serviceKey,
				keyless: config.testPeopleStandIn,
				log: jsonLogger(`${id}-people`),
			});
			ctx.state.people = people;
			// Every member named and dressed from their account: as a room changes, once over the
			// restored rooms now, and fresh as each one arrives (room-core's `arrived`, below).
			const accounts = attachPeople(lobby, people);
			void accounts.sweep();
			arrived = (roomId, memberId, userId) => void accounts.arrived(roomId, memberId, userId);
			const users = options.users === undefined ? undefined : createUserStore({ dir: join(config.dataDir, 'users'), shape: options.users, log: jsonLogger(`${id}-users`) });
			ctx.state.users = users;
			return {
				shutdown: () => {
					clearInterval(sweep);
					accounts.stop();
					void lobby.removed();
				},
				drain: () => lobby.flushed(),
				erase: [...roomsEraseSteps({ lobby, liveMatches: () => [], forfeit: () => {}, closed: () => {}, forfeited: () => {} }), ...(users === undefined ? [] : [usersEraseStep(users)])],
			};
		},
	};

	let arrived: (roomId: string, memberId: string, userId: string) => void = () => {};
	// The room feed, from the `sockets` phase on: a pending start is no lobby write, so its route
	// pings the room's watchers itself, or every page but the starter's missed the countdown.
	let feedChanged: (roomId: string) => void = () => {};
	// The chat's roster by room, once the room socket is up (`socketsPlugin`).
	let roomHere: (roomId: string) => ReadonlySet<string> = () => new Set();
	// A server-run game's match opened at a Start's zero, from the `sockets` phase on.
	let atZero: (roomId: string, start: StartView, req: Request) => void = () => {};

	const roomsPlugin: RelayGamePlugin<D> = {
		name: 'rooms',
		phase: 'routes',
		setup(ctx) {
			const lobby = ctx.state.lobby;
			// Before the room routes: a join, a seat or a result's own request leaves its key.
			ctx.api.use((req: Request, _res: Response, next: NextFunction) => {
				learnKey(req.headers);
				next();
			});
			const roomCore = attachRoomCore(ctx.api, {
				lobby,
				wire: relayWire(options.gameType, options.roomIdRe, options.settings),
				seatRoutes: lobby,
				...(options.settings === undefined ? {} : { settings: {} }),
				here: (roomId) => roomHere(roomId),
				arrived: (roomId, caller) => {
					if (caller.userId !== null) arrived(roomId, caller.id, caller.userId);
				},
				log: roomsLog,
			});
			// The leader's (seated or watching) or a seated player's Start: a pending start every
			// page counts down to, and its host. Answers the room, as every seat route does.
			roomCore.router.post('/:id/start', (req: Request, res: Response) => {
				if (typeof req.body !== 'object' || req.body === null || Object.keys(req.body as object).length > 0) return badRequest(res, 'expected an empty body');
				const caller = callerOf(req);
				const roomId = String(req.params.id);
				if (!options.roomIdRe.test(roomId)) return noMatch(res);
				const room = lobby.get(roomId);
				if (room === undefined || !lobby.isMember(roomId, caller.id)) return noMatch(res);
				const result = starts.request(room, caller.id);
				if (!result.ok) return badRequest(res, result.reason);
				atZero(roomId, result.start, req);
				feedChanged(roomId);
				// Read again: the view is built per read, and this one now carries the start.
				res.json(roomCore.roomBody(lobby.get(roomId) ?? room, caller.id));
			});
			const results = options.results;
			if (results !== undefined) {
				const statsLog = jsonLogger(`${id}-stats`);
				const stats = statsReporterFor(config, `${envPrefix}_SERVICE_KEY`, id, statsLog);
				attachResultRoute(ctx.api, {
					lobby,
					userKeys: ctx.state.userKeys,
					stats,
					toReport: results.toReport,
					...(results.botClientId === undefined ? {} : { botClientId: results.botClientId }),
					log: statsLog,
				});
				return { shutdown: () => void stats.idle() };
			}
		},
	};

	const pagePlugin: RelayGamePlugin<D> = {
		name: 'page',
		phase: 'routes',
		setup(ctx) {
			attachUsage(ctx.api);
			attachClientEvents(ctx.api, { log: jsonLogger(`${id}-client`) });
			for (const s of statics) {
				if (s.built) {
					ctx.app.use(
						s.path,
						express.static(s.dir, {
							index: s.index ?? 'index.html',
							redirect: false,
							setHeaders: (res, filePath) => {
								res.setHeader('Cache-Control', s.immutable?.test(filePath) === true ? 'public, max-age=31536000, immutable' : 'no-cache');
							},
						}),
					);
				}
				ctx.app.use(s.path, (_req: Request, res: Response) => {
					if (s.built) res.status(404).type('text').send('Not found');
					else res.status(503).type('text').send(s.missing);
				});
			}
			attachPage(ctx.app, {
				indexHtml: join(config.webDir, 'index.html'),
				basePath: ctx.bundle,
				basePrefix: config.basePrefix,
				name: options.name,
				...(config.testNoRateLimits ? { rateLimit: null } : {}),
			});
		},
	};

	const runtime = options.runtime === 'relay' ? undefined : options.runtime;
	const socketsPlugin: RelayGamePlugin<D> = {
		name: 'sockets',
		phase: 'sockets',
		async setup(ctx) {
			const lobby = ctx.state.lobby;
			// The match socket first, the runtime's or the relay's: it installs the engine-wide provenance
			// sanitizer `/room`'s admit relies on. A relay room IS its match: one per room, opened as the room is.
			const play = runtime === undefined ? null : serveRuntime(runtime, lobby, ctx, { minTier: config.minTier, gate: auth.gate, log: jsonLogger(`${id}-play`), noLimits: config.testNoRateLimits, changed: (roomId) => feedChanged(roomId) });
			if (play !== null) [underWay, atZero, matchOf] = [play.underWay, play.atZero, play.matchOf];
			const relay = play !== null ? null : wireRelayRooms(lobby, ctx.io, {
				minTier: config.minTier,
				gate: auth.gate,
				log: relayLog,
				// A round's end is taken from the HOST of the room's match (whom `starts` named),
				// falling back to the leader's seat while nobody hosts or the host left theirs.
				leaderSeat: (roomId) => {
					const host = starts.hostOf(roomId);
					return (host === null ? null : lobby.gameSeatOf(roomId, host)) ?? leaderSeatOf(lobby, roomId);
				},
				seatRejoinGraceMs: () => seatHoldMs,
			});
			// The room's own presence: its grace is not the relay seat's hold.
			const presence = new PresenceTracker<string>({ idleMs: 2_000_000_000, graceMs: disconnectGraceMs });
			const roomLog = jsonLogger(`${id}-room`);
			const served = await attachServedRoom(ctx.io, {
				lobby,
				presence,
				onRoster: (roomId) => feedChanged(roomId),
				people: ctx.state.people,
				isMatch: (matchId) => (play === null ? relayMatches.get(matchId) : play.matches.find(matchId)) !== undefined,
				minTier: config.minTier,
				stateDir: () => config.roomsDir,
				appId: id,
				roomIdRe: options.roomIdRe,
				namespace: '/room',
				// Every refusal on `/room` is logged; a silent one looks like dead chat.
				onEvent: (level, event, fields) => {
					if (level !== 'debug') roomLog({ level, evt: event, ...fields });
				},
			});
			// Each connection's own friend key, from ITS handshake (sanitized by the relay's provenance
			// check above): the key its round results are reported under. `/room` and the match's own
			// socket both, since an embedded page opens only the second (`learnKey`).
			const roomSockets = ctx.io.of('/room');
			const matchSockets = ctx.io.of('/');
			const forgetGoneKeys = (): void => {
				const connected = new Set(
					[...roomSockets.sockets.values(), ...matchSockets.sockets.values()].map((s) => identityFromHeaders(s.request.headers, s.id)),
				);
				const rooms = lobby.list();
				for (const participantId of ctx.state.userKeys.keys()) {
					if (!connected.has(participantId) && !rooms.some((r) => lobby.isMember(r.id, participantId))) ctx.state.userKeys.delete(participantId);
				}
			};
			for (const sockets of [roomSockets, matchSockets]) {
				sockets.on('connection', (socket) => {
					socket.on('disconnect', forgetGoneKeys);
					learnKey(socket.request.headers, socket.id);
				});
			}
			lobby.onChange(forgetGoneKeys);
			const feed = attachRoomFeed(ctx.io, { lobby, log: jsonLogger(`${id}-feed`) });
			feedChanged = (roomId) => feed.changed(roomId);
			roomHere = served.here;
			return {
				shutdown: () => {
					relay?.close();
					play?.close();
					feed.close();
				},
			};
		},
	};

	const health = (): HealthExtra => {
		const fields: Record<string, unknown> = {};
		const problems: string[] = [];
		for (const s of statics) {
			if (s.health === undefined) continue;
			fields[s.health.field] = s.built ? 'built' : 'missing';
			if (!s.built) problems.push(s.health.problem);
		}
		fields.rooms = state.lobby?.list().length ?? 0;
		return { fields, problems };
	};

	const server = await createGameServer<Record<string, never>, RelayGameState<D>>({
		id,
		config: {
			host: config.host,
			port: config.port,
			log,
			edgeAuth: auth.edgeAuth,
			gate: auth.gate,
			basePrefix: config.basePrefix,
			bundle: { indexHtml: join(config.webDir, 'index.html'), webDir: config.webDir, embedEntries: options.embedEntries ?? [] },
			repoRoot: options.repoRoot,
			health,
			restartEvent: `${id}:restarting`,
			telemetry: () =>
				monitoringSink({
					baseUrl: config.monitoringBaseUrl,
					serviceKey: config.serviceKey,
					site: siteOf(config.basePrefix, id),
					log,
					service: id,
					serviceKeyEnvVar: `${envPrefix}_SERVICE_KEY`,
				}),
			firstSeen: { file: config.callersSeenFile, log },
			erase: { deriveParticipantId: fkOf },
			...options.kernel,
		},
		state,
		plugins: [lobbyPlugin, roomsPlugin, ...(options.plugins ?? []), pagePlugin, socketsPlugin],
	});
	return server;
}

/**
 * A server-run game's matches: the hosted registry and the match socket over it. A room's Start opens
 * the room's match at zero under the start's id, each seated person bound to the match seat of their
 * room seat's number (as Magic's tables bind theirs, `table-start.ts`), and a closed room stops its match.
 */
function serveRuntime<M extends HostedMatch<Msg, Msg>, Spec extends MatchSpec, Input extends { matchId: string }, Ended extends FoundMatch>(
	runtime: ServerRunRuntime<M, Spec, Input, Ended>,
	lobby: RelayLobby,
	{ io, api }: { io: SocketIOServer; api: Router },
	deps: { minTier: string; gate: GameAuth['gate']; log(entry: Record<string, unknown>): void; noLimits: boolean; changed(roomId: string): void },
) {
	const { log } = deps;
	/** The id the match being made takes: its room start's, else a fresh one. */
	let startId: string | null = null;
	/** Each room's latest match, and each pending start's zero, by its match id. */
	const ofRoom = new Map<string, string>();
	const zeros = new Map<string, NodeJS.Timeout>();
	const limits = deps.noLimits ? {} : (runtime.limits ?? {});
	const handle = attachMatchSocket<M, Spec, never, Input, Ended, HostedRegistry<M, Spec, Ended, never>>(io, api, {
		minTier: deps.minTier,
		gate: deps.gate,
		log,
		game: runtime.game,
		devIdentity: false,
		joinWaitMs: 8_000,
		startTimeoutMs: 60_000,
		startRateLimit: limits.start ?? null,
		restartRateLimit: limits.restart ?? null,
		undoRateLimit: limits.undo ?? null,
		registry: (ctx) =>
			createHostedRegistry<M, Spec, Ended, never>({
				make: (matchId, spec, hooks, restore) => runtime.make(matchId, spec, { ctx, log, ...hooks }, restore),
				hooks: {},
				hookNames: [],
				newId: () => startId ?? `m-${randomBytes(6).toString('hex')}`,
				ended: (m) => runtime.ended(m),
				endedKept: 32,
				overGraceMs: 60_000,
				log,
				freed: (m) => {
					ctx.freed(m);
					// Let go of, stopped or its engine gone (a room's close included): its pages read the room again, which names no match.
					const roomId = [...ofRoom].find(([, matchId]) => matchId === m.id)?.[0];
					if (roomId !== undefined) deps.changed(roomId);
				},
			}),
	});
	const current = (roomId: string): M | undefined => handle.matches.get(ofRoom.get(roomId) ?? '');
	lobby.onChange((roomId) => {
		if (lobby.get(roomId) !== undefined) return;
		current(roomId)?.stop();
		ofRoom.delete(roomId);
	});
	/** Each seated person bound before any socket can join; one who lands in another seat stops the match, as a wrong seat would be dealt. */
	const seat = (match: M, people: readonly (string | null)[]): void => {
		for (const [at, who] of people.entries()) {
			const claim = who === null ? null : match.claim(who as ParticipantId);
			if (claim === null || (claim.ok && claim.seat === at)) continue;
			log({ evt: 'seat-refused', matchId: match.id, seat: at, error: claim.ok ? `seated at ${claim.seat}` : claim.error });
			return match.stop();
		}
	};
	const open = async (roomId: string, start: StartView, req: Request): Promise<void> => {
		zeros.delete(start.matchId);
		const room = lobby.get(roomId);
		if (room === undefined) return log({ evt: 'match-start-refused', roomId, matchId: start.matchId, error: 'the room is closed' });
		const spec = runtime.specOf(room, start);
		const people = room.seats.slice(0, spec.seats.length).map((who) => (who !== null && room.members.some((m) => m.id === who) ? who : null));
		// `start` makes the match before its first await, so the id is read there and nowhere else.
		startId = start.matchId;
		const started = handle.start(req, spec, people.filter((who) => who !== null) as ParticipantId[], undefined, (m) => {
			ofRoom.set(roomId, m.id);
			seat(m, people);
			deps.changed(roomId);
		});
		startId = null;
		const outcome = await started;
		if (!outcome.ok) log({ evt: 'match-start-refused', roomId, matchId: start.matchId, status: outcome.status, error: outcome.error });
	};
	/** The room's match while it is starting or running, else null. */
	const matchOf = (roomId: string): string | null => {
		const m = current(roomId);
		return m !== undefined && ['starting', 'running'].includes(m.status) ? m.id : null;
	};
	return {
		matches: handle.matches,
		underWay: (roomId: string): boolean => matchOf(roomId) !== null,
		matchOf,
		/** A Start's zero opens its match; a start already pending is the same start. */
		atZero: (roomId: string, start: StartView, req: Request): void => {
			if (!zeros.has(start.matchId)) zeros.set(start.matchId, setTimeout(() => void open(roomId, start, req), start.startsInMs).unref());
		},
		close: (): void => {
			for (const zero of zeros.values()) clearTimeout(zero);
			handle.close();
		},
	};
}

const GAME_TYPE_PATCH = 'gameType must be 1–40 characters';

/** The room routes' request bodies (every game's, `@hadoku/platform-wire/room-requests`), for a game with one room type and, maybe, settings. */
function relayWire(gameType: string, roomIdRe: RegExp, settings: AnyRoomSettings | undefined) {
	return {
		roomIdRe,
		createRoomBody: createRoomBodyFor(gameType),
		joinRoomBody: JoinRoomBodySchema,
		readyBody: ReadyBodySchema,
		emptyBody: EmptyBodySchema,
		watchpartyBindBody: WatchpartyBindBodySchema,
		patchRoomBody: patchBody(roomBody({ gameType: z.string({ error: GAME_TYPE_PATCH }).refine((v) => v.trim() !== '' && v.length <= 40, { error: GAME_TYPE_PATCH }) }), settings),
	};
}

/** `PATCH /:id`: `{ gameType }`, or, for a game that declares settings, `{ settings }` with the spec's own refusals. */
function patchBody(gameType: Schema<{ gameType: string }>, settings: AnyRoomSettings | undefined): Schema<{ gameType: string } | { settings: Record<string, unknown> }> {
	if (settings === undefined) return gameType;
	return {
		safeParse(body) {
			if (typeof body !== 'object' || body === null || !('settings' in body)) return gameType.safeParse(body);
			if (Object.keys(body).length > 1) return refusal('patch one field at a time: gameType or settings');
			const parsed = settings.parsePatch((body as { settings: unknown }).settings);
			return parsed.ok ? { success: true, data: { settings: parsed.patch } } : refusal(parsed.error);
		},
	};
}

type Schema<T> = { safeParse(body: unknown): { success: true; data: T } | { success: false; error: { issues: { code: string; path: readonly PropertyKey[]; message: string }[] } } };

function refusal(message: string): { success: false; error: { issues: { code: string; path: readonly PropertyKey[]; message: string }[] } } {
	return { success: false, error: { issues: [{ code: 'invalid_type', path: [], message }] } };
}
