/**
 * The match socket of a game whose rules run on this server (a `HostedMatch`), and the `/play` routes
 * that start and describe one. Join and resync, watchers, one driving socket per seat, per-recipient
 * emit, disconnect and online counts, the take-back asks, the start route with its queue and ceiling,
 * adoption after a restart and the shutdown hand-over are here. What the game's wire carries is the
 * game's ({@link MatchSocketGame}), and a game adds its own events on the hooks ({@link MatchSocketHooks}).
 *
 * ## The gate is re-applied
 *
 * The game's own gate (`deps.gate`, as `attachRelay` takes it) with the play socket's surface,
 * installed here rather than relied on from whatever attached first: an ordering dependency on a
 * gate is how a gate goes missing. The HTTP routes hang off the `api` router the caller already
 * mounts behind its tier floor.
 *
 * ## Identity is derived, never accepted
 *
 * `identityFromHeaders` over the sanitized handshake. A payload never names who is speaking. The one
 * exception is the caller's dev hatch (`devIdentity`, granted only on a bare local server with no edge
 * secret): a browser cannot set `x-user-id` on a websocket handshake, so every local tab would be the
 * same participant, and a handshake may name itself with `auth: { devUser }` or `?devUser=`.
 *
 * ## A refusal a player can read
 *
 * A join or resync for a match that is gone answers `{ error: 'unknown-match', outcome: 'match-gone',
 * message }` in the game's words, so the client can say what happened rather than show a code. Every
 * other refusal keeps the bare `{ error }`, which a client that reads only `error` already understands.
 */

import express, { type Request, type Response, type Router } from 'express';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { RoomRegistry, SKIP, emitPerRecipient, joinRoom, leaveRoom, type CoreRoomState, type EmitPolicy, type RateLimitConfig } from '@wolffm/rooms-server';
import { createSeatTable, type ParticipantId } from '@wolffm/rooms-protocol';
import type { Gate } from '@hadoku/service-kernel/http';

import { costlyActLimit, httpCaller, perCallerLimit } from '../http/request.js';
import { refuse } from '../http/room-core.js';
import { identityFromHeaders, participantHandle } from '../room/identity.js';
import type { SessionHandle } from '../room/session.js';
import { callerContext, report } from '../telemetry.js';
import type { MatchRecord, ReapResult } from './match-host.js';
import type { MatchShell, RestartAct, TakeBackKind } from './match/shell.js';
import { matchKeyedMaps } from './per-match.js';

/** The seat a socket that joined with no seat holds: it watches. */
export const WATCHER = -1;

/** What the socket asks of a match: the shell's seats, lifecycle and take-back, and the game's word to its seats when the server goes down. */
export type SocketMatch = Pick<
	MatchShell<{ t: string }, { t: string }>,
	'id' | 'epoch' | 'status' | 'failure' | 'unstartable' | 'queuePlace' | 'seats' | 'seatOf' | 'claim' | 'seatConnected' | 'seatDisconnected' | 'whenRunning' | 'restartAct' | 'restartState' | 'stop'
> & { serverStopping?(message: string): void };

/** What the registry still knows of a match it let go of. */
export interface FoundMatch {
	id: string;
	status: string;
	failure: string | null;
	winner?: unknown;
	seats: readonly { owner: ParticipantId | null }[];
}

/** The registry the socket runs on, typed by what it uses: the game's own registry is passed whole. */
export interface MatchSocketRegistry<M, Spec, From = never, Ended extends FoundMatch = FoundMatch> {
	create(spec: Spec, from?: From): M;
	get(id: string): M | undefined;
	find(id: string): M | Ended | undefined;
	adopt(record: MatchRecord): M | null;
	full(): number | null;
	handOver(): { handed: M[]; ending: M[] };
	stopAll(): void;
}

/** The socket.io events the game's client speaks. */
export interface MatchSocketEvents {
	join: string;
	resync: string;
	/** Which kind of connection this socket is for its seat, after every join and resync. */
	role: string;
	/** This server's build, on connect. */
	build: string;
	serverToClient: string;
	clientToServer: string;
	restartTurn: string;
	restartState: string;
}

/** A payload read: its value, or the facts its `<name>-malformed` line carries. */
export type Read<T> = { ok: true; value: T } | { ok: false; facts: Record<string, unknown> };

/** A refusal of a join or resync: `match-gone` carries its outcome and words, the rest the bare code. */
export type MatchRefusal = { error: string; outcome?: 'match-gone'; message?: string };

/** {@link MatchSocketHandle.start}'s answer: the match the game opened, or why there is none, as an HTTP status and words. */
export type MatchStartOutcome<M> = { ok: true; match: M } | { ok: false; status: number; error: string; matchId?: string };

/** The game's part of its match socket. */
export interface MatchSocketGame<M, Spec, From, Input extends { matchId: string }, Ended> {
	events: MatchSocketEvents;
	/** A join's or resync's payload: the match, and the tab the socket belongs to; or why it is malformed. */
	readRequest(raw: unknown): { ok: true; value: { matchId: string; tabId?: string | undefined } } | { ok: false; error: string };
	/** `POST /play/matches`'s body, or why it is refused. */
	parseStart(body: unknown): { ok: true; spec: Spec } | { ok: false; error: string };
	/** The game's own refusals of a parsed start, and what it does once the match exists. */
	admitStart?(spec: Spec, req: Request, res: Response): { ok: true; spec: Spec; created?(m: M): void } | { ok: false; error: string };
	/** What a start's `match-created` line says of it. */
	startFacts?(spec: Spec, from?: From): Record<string, unknown>;
	/** What a seat is sent on a join or a resync, or why there is nothing. */
	snapshot(m: M, seat: number): object;
	watcherSnapshot(m: M): object;
	/** A seat's input on `events.clientToServer`, read. */
	readInput(raw: unknown): Read<Input>;
	/** What a dropped input's line names: one from no seat, or one from a socket that does not drive its seat. */
	inputFacts?: { notJoined?(input: Input): object; refused?(input: Input): object };
	/** A seat's input, from the socket that drives the seat. */
	fromClient(m: M, seat: number, input: Input, conn: MatchConnection<M>): void;
	/** A take-back act on `events.restartTurn`, read. */
	readTakeBack(raw: unknown): Read<{ matchId: string; act: RestartAct; kind?: TakeBackKind | undefined }>;
	/** The match's seats as `caller` may see them, for the start and describe routes. */
	seatsSeenBy(m: M | Ended, caller: ParticipantId): object[];
	/** What a player is told of a match that is gone: never heard of (`undefined`), or ended, with why when it failed. */
	goneWords(failure: string | null | undefined): string;
}

/** One connection of the match socket, as the game's layer sees it. */
export interface MatchConnection<M> {
	readonly socket: Socket;
	readonly participantId: ParticipantId;
	/** The socket's own sends. */
	readonly ctx: MatchSocketContext<M>;
	/**
	 * One seated event: its payload read (`<name>-malformed` when it is not), then the match and this
	 * socket's seat in it, then whether this socket drives that seat, and only then `act`. A seat's own
	 * input (`input` named) logs a send from no seat as `<name>-not-joined` and one from a socket not
	 * driving the seat as `c2s-watcher` or `c2s-elsewhere`; a relay (no `input`) drops both unlogged.
	 * `open` lets a send through that the seat's driver need not have made.
	 */
	onSeated<T extends { matchId: string }>(
		event: string,
		read: (raw: unknown) => Read<T>,
		how: { name: string; input?: string; notJoined?: (value: T) => object; refused?: (value: T) => object; open?: (value: T, seat: number) => boolean },
		act: (m: M, seat: number, value: T) => void,
	): void;
}

/** The socket's own sends and bookkeeping, for the registry's hooks and the game's layer. */
export interface MatchSocketContext<M> {
	/** Whether `owner` has any socket open on this server: a match, any role, or another of its screens. */
	online(owner: ParticipantId): boolean;
	/** The registry let go of `m`: its room goes with every socket still in it, and `onFreed` is told unless this server is going down. */
	freed(m: M): void;
	/** `payload` on `event` to the sockets of `seat` only; {@link WATCHER}: every watcher, encoded once. */
	toSeat(m: M, seat: number, event: string, payload: object): void;
	/** `payload` on `event` to every socket of `m`. */
	toMatch(m: M, event: string, payload: unknown): void;
	/** The socket.io room every socket of `m` is in. */
	roomOf(m: M): string;
}

/** Where the game's own events hang off the socket. */
export interface MatchSocketHooks<M, R> {
	/** Each connection, once, after the socket's own handlers. */
	connection?(conn: MatchConnection<M>): void;
	/** A socket joined `m` as `seat` (or {@link WATCHER}), before the seat is marked connected. */
	onJoined?(m: M, seat: number, conn: MatchConnection<M>): void;
	/** After a join's or resync's ack, before its role: what a fresh page needs that the snapshot does not carry. */
	afterSnapshot?(m: M, seat: number, conn: MatchConnection<M>): void;
	/** A socket stopped driving `seat` of `m`: it closed, or a newer window took the seat. */
	onReleased?(m: M, seat: number, ctx: MatchSocketContext<M>): void;
	/** The game's own `/play` routes, behind the same adoption gate. */
	routes?(router: Router, matches: R): void;
}

export interface MatchSocketDeps<M, Spec, From, Input extends { matchId: string }, Ended extends FoundMatch, R extends MatchSocketRegistry<M, Spec, From, Ended>> {
	/** The tier floor. */
	minTier: string;
	gate: Pick<Gate, 'gateSocketIo'>;
	log(entry: Record<string, unknown>): void;
	game: MatchSocketGame<M, Spec, From, Input, Ended>;
	/** The match registry, built on the socket's own sends. */
	registry(ctx: MatchSocketContext<M>): R;
	/** The game's own events and routes. */
	hooks?: MatchSocketHooks<M, R>;
	/** Why no match can start on this server at all (no engine to run one), or absent when one can. */
	cannotStart?: string;
	/** Per-handshake identity on a bare local server; the caller grants it only there. */
	devIdentity: boolean;
	/** This server's build, told to every socket on connect: a page whose bundle is older reloads. */
	build?: string;
	/** Every connection that passed the gate leaves its key here, from the same sanitized headers its identity comes from. */
	keys?: { learn(headers: Socket['request']['headers']): void };
	/** One live tab per player per room: a seat's join names its tab and joins the tab's claim on the match's room. */
	sessions?: { handle: Pick<SessionHandle, 'attach'>; room(matchId: string): string };
	/** How long a join waits for a starting match. */
	joinWaitMs: number;
	/** How long a start waits for the game to open. */
	startTimeoutMs: number;
	startRateLimit: RateLimitConfig | null;
	restartRateLimit: RateLimitConfig | null;
	undoRateLimit: RateLimitConfig | null;
	/** `GET /play/hosts`: where matches run. Absent: this machine only. */
	hosts?(): unknown;
	/** The registry let go of a match while this server is not going down. */
	onFreed?(m: M): void;
	/** Matches an earlier server left running, found asynchronously. */
	orphans?(): Promise<readonly MatchRecord[]>;
	/** Release the host's idle engines. */
	closeHost?(): void;
	/** The last word on the way out: stop every engine this process still owns. */
	reapOnExit?(): ReapResult;
}

export interface MatchSocketHandle<M, Spec, From, R> {
	matches: R;
	/**
	 * Start a match the way `POST /play/matches` does: refused while draining, with no engine or at the
	 * ceiling, then waited for until the game opens, and stopped if it never does. `startedFor` can read
	 * its place in the queue; `from` is the registry's (a resumed game); `created` runs once the match exists.
	 */
	start(req: Request, spec: Spec, startedFor: readonly ParticipantId[], from?: From, created?: (m: M) => void): Promise<MatchStartOutcome<M>>;
	/** Settles once every match an earlier server left running is adopted or refused. Never rejects. */
	adopted: Promise<void>;
	/** Stop every match, and release the host's idle engines. */
	close(): void;
	/** Stop accepting matches, leave every live one running for the next process, and tell the seats of any that cannot be. */
	shutdown(reason: string): { handed: string[]; ended: string[]; reaped: ReapResult };
}

interface PlayApp<M> {
	/** Null only between `RoomRegistry.seed` and `roomFor` filling it in. */
	match: M | null;
}

interface PlayClient {
	seat: number;
}

const DEV_USER = /^[a-z0-9-]{1,32}$/;

/**
 * Does this participant hold a seat in this match that has a board to return? A finished match is
 * still worth rejoining for someone who was playing it: they get the board and the notice that ended
 * it. For anyone else it is gone.
 */
function hasBoard(match: SocketMatch, participantId: ParticipantId): boolean {
	const seat = match.seatOf(participantId);
	return seat !== null && match.seats[seat]?.playerId !== null;
}

export function attachMatchSocket<M extends SocketMatch, Spec, From, Input extends { matchId: string }, Ended extends FoundMatch, R extends MatchSocketRegistry<M, Spec, From, Ended>>(
	io: SocketIOServer,
	api: Router,
	deps: MatchSocketDeps<M, Spec, From, Input, Ended, R>,
): MatchSocketHandle<M, Spec, From, R> {
	const { log, game } = deps;
	const { events } = game;
	// A game frame is never droppable: a dropped delta is a desynced board.
	const policy: EmitPolicy = {
		thresholdBytes: 1024 * 1024,
		highPriority: new Set([events.serverToClient]),
		lowPriorityOrder: [],
		onDrop: (info) => log({ evt: 'emit-drop', ...info }),
		onError: (info) => log({ evt: 'emit-error', event: info.event, socketId: info.socketId }),
	};
	const rooms = new RoomRegistry<PlayApp<M>, PlayClient>(() => ({ match: null }));

	/** The socket.io room of a match's watchers, who are all sent one channel. */
	const watchersOf = (matchId: string): string => `${matchId}#watchers`;

	const roomFor = (match: M): CoreRoomState<PlayApp<M>, PlayClient> => {
		const room = rooms.seed(match.id, match.id);
		if (room.app.match === null) {
			room.app.match = match;
			// Membership only. Seat authority is the match's `claim`, which never transfers a seat; a
			// capacity-0 table cannot be mistaken for it.
			room.seats = createSeatTable(0);
		}
		return room;
	};

	/** Each seat's driving socket, per match. */
	const drivers = matchKeyedMaps(() => new Map<number, string>());
	/** Each joined socket's tab, as `participant + tab id`: only the same participant's same tab ever matches. */
	const tabOf = new Map<string, string>();
	const drives = (matchId: string, seat: number, socketId: string): boolean => seat !== WATCHER && drivers.of(matchId).get(seat) === socketId;
	/** Each participant's open sockets on this server, any role: who `online` answers about. */
	const online = new Map<string, number>();

	/** Set by `shutdown`: this process is going away, so it starts nothing new. */
	let draining: string | null = null;
	/** Set by `close`: nothing more is told to anyone. */
	let closed = false;

	const ctx: MatchSocketContext<M> = {
		online: (owner) => (online.get(owner) ?? 0) > 0,
		freed(match) {
			// The room held the match itself: without this a stopped match stayed in memory for good.
			rooms.delete(match.id);
			io.in(match.id).socketsLeave(match.id);
			io.in(watchersOf(match.id)).socketsLeave(watchersOf(match.id));
			drivers.forget(match.id);
			// A match let go of because this process is going away is not gone: the next server may take it back.
			if (draining === null && !closed) deps.onFreed?.(match);
		},
		toSeat(match, seat, event, payload) {
			if (seat === WATCHER) {
				io.to(watchersOf(match.id)).emit(event, payload);
				return;
			}
			emitPerRecipient<PlayApp<M>, PlayClient, typeof payload>(io, roomFor(match), event, (client) => (client.app.seat === seat ? payload : SKIP), policy);
		},
		toMatch: (match, event, payload) => io.to(roomFor(match).roomId).emit(event, payload),
		roomOf: (match) => roomFor(match).roomId,
	};
	const matches = deps.registry(ctx);
	const hooks = deps.hooks ?? {};

	/* ── HTTP ───────────────────────────────────────────────────────── */

	const router = express.Router();
	router.use(express.json({ limit: '256kb' }));
	// The server listens before every match an earlier one left running is adopted, so nothing here
	// answers about a match until they are: one not adopted yet is not gone.
	router.use((_req, _res, next) => {
		if (adoptedYet) next();
		else void adopted.then(() => next());
	});

	/** Starts still in flight, and who is waiting on each. */
	const waitingOn = new Map<M, Set<ParticipantId>>();

	const restartLimit = costlyActLimit(deps.restartRateLimit, { act: 'restart-turn', onRefused: () => log({ evt: 'restart-refused', reason: 'rate-limited' }) });
	const undoLimit = costlyActLimit(deps.undoRateLimit, { act: 'undo', onRefused: () => log({ evt: 'undo-refused', reason: 'rate-limited' }) });
	const startLimit = perCallerLimit(deps.startRateLimit, 'too many match starts; wait a little and try again', {
		act: 'match-start',
		onRefused: () => log({ evt: 'match-start-refused', reason: 'rate-limited' }),
	});

	router.post('/matches', async (req: Request, res: Response) => {
		const parsed = game.parseStart(req.body);
		if (!parsed.ok) return refuse(res, 400, parsed.error);
		if (!startLimit(req, res)) return;
		const admitted = game.admitStart?.(parsed.spec, req, res) ?? { ok: true as const, spec: parsed.spec };
		if (!admitted.ok) return refuse(res, 400, admitted.error);
		// Who is waiting on this start, for `GET /queue`: the caller, and the players a room start names
		// (`res.locals`, this process's own scratch space, never the body).
		const startedFor: unknown = res.locals.startedFor;
		const started = await start(req, admitted.spec, [httpCaller(req), ...(Array.isArray(startedFor) ? (startedFor as ParticipantId[]) : [])], undefined, admitted.created);
		if (!started.ok) {
			res.status(started.status).json({ ...(started.matchId === undefined ? {} : { matchId: started.matchId }), error: started.error });
			return;
		}
		const { match } = started;
		res.status(201).json({ matchId: match.id, epoch: match.epoch, seats: game.seatsSeenBy(match, httpCaller(req)) });
	});

	async function start(req: Request, spec: Spec, startedFor: readonly ParticipantId[], from?: From, created?: (m: M) => void): Promise<MatchStartOutcome<M>> {
		// A match started now would run on an engine this process is about to stop watching, and its
		// seats would never be told. Refused in words instead.
		if (draining !== null) return { ok: false, status: 503, error: draining };
		if (deps.cannotStart !== undefined) return { ok: false, status: 503, error: deps.cannotStart };
		const max = matches.full();
		if (max !== null) {
			report('capacity-refused', { act: 'match-start', max, ...callerContext(req.headers) });
			return { ok: false, status: 503, error: `the server is already running ${max} matches` };
		}
		const match = matches.create(spec, from);
		roomFor(match);
		log({ evt: 'match-created', matchId: match.id, ...game.startFacts?.(spec, from) });
		created?.(match);
		waitingOn.set(match, new Set(startedFor));
		const running = await match.whenRunning(deps.startTimeoutMs);
		waitingOn.delete(match);
		if (!running.ok) {
			match.stop();
			return { ok: false, status: match.unstartable === null ? 500 : 503, error: running.error, matchId: match.id };
		}
		return { ok: true, match };
	}

	/**
	 * The caller's place in the queue for an engine while a start they are waiting on waits its turn:
	 * the nearest, if several. `null` when none is waiting: booting, or no start.
	 */
	router.get('/queue', (req: Request, res: Response) => {
		const caller = httpCaller(req);
		const places = [...waitingOn].flatMap(([match, who]) => (who.has(caller) && match.queuePlace !== null ? [match.queuePlace] : []));
		res.json({ place: places.length === 0 ? null : Math.min(...places) });
	});

	/** Each host's eligibility, the bar that failed and why, its engines, matches and health. */
	router.get('/hosts', (_req: Request, res: Response) => {
		res.json(deps.hosts?.() ?? { mode: 'none' });
	});

	router.get('/matches/:id', (req: Request, res: Response) => {
		const match: (M | Ended) & FoundMatch | undefined = matches.find(String(req.params.id));
		if (match === undefined) return refuse(res, 404, 'no such match');
		const seen = game.seatsSeenBy(match, httpCaller(req));
		res.json({
			matchId: match.id,
			status: match.status,
			failure: match.failure,
			winner: match.winner ?? null,
			// The digest handle only, never the id itself.
			seats: match.seats.map((s, i) => ({ ...seen[i]!, claimedBy: s.owner === null ? null : participantHandle(s.owner) })),
		});
	});

	hooks.routes?.(router, matches);
	api.use('/play', router);

	/* ── Socket ─────────────────────────────────────────────────────── */

	deps.gate.gateSocketIo(io, { minTier: deps.minTier, surface: 'play-socket' });

	function identityOf(socket: Socket): ParticipantId {
		const headers = socket.request.headers;
		if (deps.devIdentity) {
			const auth = socket.handshake.auth as Record<string, unknown> | undefined;
			const fromAuth = typeof auth?.devUser === 'string' ? auth.devUser : undefined;
			const fromQuery = socket.handshake.query.devUser;
			const devUser = fromAuth ?? (typeof fromQuery === 'string' ? fromQuery : undefined);
			if (devUser !== undefined && DEV_USER.test(devUser)) {
				// identity-model-disable-next-line G5: LEGITIMATE — the dev carve-out. The `local-dev-seat-<user>`
				// identity is reached only when the caller grants `devIdentity`, which it does only with the bare-local
				// hatch open and no edge secret, and the name is held to /^[a-z0-9-]{1,32}$/. Production sets the edge
				// secret, so the branch is unreachable there, and a dev identity only ever reaches a local server's store.
				return identityFromHeaders({ ...headers, 'x-user-id': `local-dev-seat-${devUser}` }, socket.id);
			}
		}
		return identityFromHeaders(headers, socket.id);
	}

	/**
	 * `'elsewhere'` is a seat's socket a newer window of the same player took the seat from. `'watcher'`
	 * is a socket with no seat, on the shared public channel, refused every input.
	 */
	const tellRole = (target: { emit: (event: string, payload: unknown) => unknown }, matchId: string, role: 'player' | 'elsewhere' | 'watcher'): void => {
		target.emit(events.role, { matchId, role });
	};
	/** The log line a refused input gets: a watcher's, or a seat socket's that no longer drives the seat. */
	const refusedInput = (seat: number): 'c2s-watcher' | 'c2s-elsewhere' => (seat === WATCHER ? 'c2s-watcher' : 'c2s-elsewhere');
	/** The `match-gone` refusal: the code the wire always carried, plus the outcome and the game's words. */
	const matchGone = (failure: string | null | undefined): MatchRefusal => ({ error: 'unknown-match', outcome: 'match-gone', message: game.goneWords(failure) });

	io.on('connection', (socket) => {
		if (deps.build !== undefined) socket.emit(events.build, { build: deps.build });
		const participantId = identityOf(socket);
		deps.keys?.learn(socket.request.headers);
		online.set(participantId, (online.get(participantId) ?? 0) + 1);
		/** matchId → seat, for this connection. */
		const joined = new Map<string, number>();

		const conn: MatchConnection<M> = { socket, participantId, ctx, onSeated };

		async function snapshotFor(raw: unknown, isJoin: boolean): Promise<{ reply: object; match?: M }> {
			const request = game.readRequest(raw);
			if (!request.ok) return { reply: { error: request.error } };
			// A seat back after a restart can ask before its match is adopted: it waits, and is not told
			// the match is gone. Only then: an act sent right behind the join must find the seat already held.
			if (!adoptedYet) await adopted;
			const { matchId, tabId } = request.value;
			const match = matches.get(matchId);
			if (match === undefined) {
				// Ended and let go of: what is left of it says how it ended. Never heard of: it never
				// existed, or, the case that actually happens, it died with an earlier process.
				const ended = matches.find(matchId);
				log({ evt: 'match-gone', matchId, ...(ended === undefined ? {} : { status: ended.status }), participantId, event: isJoin ? 'join' : 'resync' });
				return { reply: matchGone(ended === undefined ? undefined : ended.failure) };
			}
			// Here and finished: a seat that has a board still gets it, with the notice the ending put on its
			// stream. One that has none has nothing to come back to, and "starting" would be a lie.
			if ((match.status === 'failed' || match.status === 'stopped') && !hasBoard(match, participantId)) {
				log({ evt: 'match-gone', matchId: match.id, status: match.status, participantId, event: isJoin ? 'join' : 'resync' });
				return { reply: matchGone(match.failure) };
			}

			let seat = joined.get(match.id) ?? null;
			if (seat === null) {
				if (!isJoin) return { reply: { error: 'not-joined' } };
				const claim = match.claim(participantId);
				// Every seat held by other people: this socket watches. The same room, so it hears the
				// public events; its own channel is the watcher one.
				if (!claim.ok && claim.error !== 'match-full') return { reply: { error: claim.error } };
				seat = claim.ok ? claim.seat : WATCHER;
				// Another live tab of this account holds the room: it is asked there, never taken from here.
				if (seat !== WATCHER && tabId !== undefined && deps.sessions !== undefined && !deps.sessions.handle.attach(deps.sessions.room(match.id), participantId, tabId, socket)) {
					return { reply: { error: 'session-elsewhere' } };
				}
				// The seat is this socket's before the first await: socket.io hands every packet of one read
				// to its handler in that same tick, so an act the browser sent right behind its join is read
				// before this function resumes, and would be dropped as `c2s-not-joined`.
				joined.set(match.id, seat);
				const tab = tabId === undefined || seat === WATCHER ? null : `${participantId}\n${tabId}`;
				if (tab !== null) tabOf.set(socket.id, tab);
				const replaced = seat === WATCHER ? null : (drivers.of(match.id).get(seat) ?? null);
				if (seat !== WATCHER) drivers.of(match.id).set(seat, socket.id);
				const room = roomFor(match);
				joinRoom<PlayApp<M>, PlayClient>(room, socket.id, socket.id, participantId, () => ({ seat: seat as number }));
				if (replaced !== null) {
					// Out of the line already, so its own `disconnect` marks no seat gone: this socket is in the room.
					const sameTab = tab !== null && tabOf.get(replaced) === tab;
					log({ evt: sameTab ? 'tab-rejoined' : 'seat-taken-over', matchId: match.id, seat, participantId, socketId: socket.id, replaced, role: 'player' });
					const old = io.sockets.sockets.get(replaced);
					if (old !== undefined && !sameTab) {
						hooks.onReleased?.(match, seat, ctx);
						tellRole(old, match.id, 'elsewhere');
					}
					old?.disconnect(true);
				}
				// A socket that watched and now holds a seat is sent its seat's channel only.
				if (seat !== WATCHER) await socket.leave(watchersOf(match.id));
				await socket.join(seat === WATCHER ? [room.roomId, watchersOf(match.id)] : room.roomId);
				log({ evt: 'joined', matchId: match.id, seat, participantId, fresh: claim.ok ? claim.fresh : false, role: seat === WATCHER ? 'watcher' : 'player' });
				hooks.onJoined?.(match, seat, conn);
				// A refresh: the old socket's close armed an abort of this seat's asks.
				if (seat !== WATCHER) match.seatConnected(seat);
			}
			if (match.status === 'starting') {
				const running = await match.whenRunning(deps.joinWaitMs);
				if (!running.ok) return { reply: { error: running.error } };
			}
			return { reply: seat === WATCHER ? game.watcherSnapshot(match) : game.snapshot(match, seat), match };
		}

		function answer(event: 'join' | 'resync') {
			return (raw: unknown, ack?: unknown): void => {
				if (typeof ack !== 'function') {
					log({ evt: 'no-ack', event, participantId });
					return;
				}
				void snapshotFor(raw, event === 'join').then(({ reply, match }) => {
					(ack as (r: unknown) => void)(reply);
					if ('error' in reply) {
						const matchId = typeof raw === 'object' && raw !== null ? (raw as { matchId?: unknown }).matchId : undefined;
						log({ evt: `${event}-refused`, matchId: typeof matchId === 'string' ? matchId : null, participantId, error: reply.error });
						return;
					}
					const seat = match === undefined ? undefined : joined.get(match.id);
					// The registry's match for the id now: a restore since the ask replaced it.
					const current = match === undefined ? undefined : matches.get(match.id);
					if (current === undefined || seat === undefined) return;
					// After the ack, so the client has adopted the snapshot's cursor before the next frame reaches it.
					hooks.afterSnapshot?.(current, seat, conn);
					// And whether this socket drives the seat, every time: a newer window may have taken it since.
					tellRole(socket, current.id, seat === WATCHER ? 'watcher' : drives(current.id, seat, socket.id) ? 'player' : 'elsewhere');
				});
			};
		}

		socket.on(events.join, answer('join'));
		socket.on(events.resync, answer('resync'));

		function onSeated<T extends { matchId: string }>(
			event: string,
			read: (raw: unknown) => Read<T>,
			how: { name: string; input?: string; notJoined?: (value: T) => object; refused?: (value: T) => object; open?: (value: T, seat: number) => boolean },
			act: (match: M, seat: number, value: T) => void,
		): void {
			socket.on(event, (raw: unknown) => {
				const parsed = read(raw);
				if (!parsed.ok) {
					log({ evt: `${how.name}-malformed`, participantId, ...parsed.facts });
					return;
				}
				const { value } = parsed;
				const match = matches.get(value.matchId);
				const seat = match === undefined ? undefined : joined.get(match.id);
				if (match === undefined || seat === undefined) {
					if (how.input !== undefined) log({ evt: `${how.name}-not-joined`, participantId, matchId: value.matchId, ...how.notJoined?.(value) });
					return;
				}
				if (!drives(match.id, seat, socket.id) && how.open?.(value, seat) !== true) {
					if (how.input !== undefined) log({ evt: refusedInput(seat), participantId, matchId: match.id, seat, input: how.input, ...how.refused?.(value) });
					return;
				}
				act(match, seat, value);
			});
		}

		onSeated(events.clientToServer, game.readInput, { name: 'c2s', input: 'c2s', ...game.inputFacts }, (match, seat, input) => game.fromClient(match, seat, input, conn));

		// A take-back, restarting the turn or undoing the last action: the seat is the claimed one, and the
		// match's `restartAct` decides who may send which act. An ask is the costly one.
		onSeated(events.restartTurn, game.readTakeBack, { name: 'restart', input: 'restart-turn' }, (match, seat, { act, kind = 'restart' }) => {
			if (act === 'ask' && !(kind === 'undo' ? undoLimit : restartLimit)(participantId, socket.handshake.headers)) {
				socket.emit(events.restartState, match.restartState());
				return;
			}
			const outcome = match.restartAct(seat, act, kind);
			if (!outcome.ok) {
				log({ evt: `${kind}-refused`, participantId, matchId: match.id, seat, act, error: outcome.error });
				// Whatever this socket drew on its own, the server's answer stands.
				socket.emit(events.restartState, match.restartState());
			}
		});

		hooks.connection?.(conn);

		socket.on('disconnect', (reason: string) => {
			const left = (online.get(participantId) ?? 1) - 1;
			if (left <= 0) online.delete(participantId);
			else online.set(participantId, left);
			for (const [matchId, seat] of joined) {
				// Before the match lookup: a socket lets go of the seat even when its match is gone, or a
				// stale id would hold the control.
				const wasDriver = drives(matchId, seat, socket.id);
				tabOf.delete(socket.id);
				if (wasDriver) drivers.of(matchId).delete(seat);
				const match = matches.get(matchId);
				if (match === undefined) continue;
				const room = roomFor(match);
				leaveRoom<PlayApp<M>, PlayClient>(room, socket.id);
				const stillHere = [...room.clients.values()].some((c) => c.app.seat === seat);
				if (wasDriver) hooks.onReleased?.(match, seat, ctx);
				log({ evt: 'left', matchId, seat, participantId, reason, stillHere });
				// A watcher holds nothing: no seat to mark gone.
				if (seat === WATCHER) continue;
				if (!stillHere) match.seatDisconnected(seat);
			}
		});
	});

	/* ── Matches an earlier server left running ──────────────────────── */

	// Here rather than in the caller, because an adopted match must be in the registry and have its room
	// before a client can ask for it. The host finds them asynchronously (an engine may run on another
	// machine), so a join and every `/play` route wait for `adopted`; the server listens without waiting.
	// The host offers each orphan once and stops what is not taken on its own deadline, so an adopt that
	// throws costs one match, not a leaked engine.
	const adopted = (deps.orphans?.() ?? Promise.resolve([]))
		.then((records) => {
			for (const record of records) {
				try {
					const match = matches.adopt(record);
					if (match === null) {
						log({ evt: 'match-not-adopted', matchId: record.matchId, reason: 'the host cannot re-attach' });
						continue;
					}
					roomFor(match);
					log({
						evt: 'match-adopted',
						matchId: match.id,
						hostId: record.hostId,
						status: match.status,
						orphanedAt: record.orphanedAt ?? null,
						seats: match.seats.map((s) => ({ seat: s.seat, claimed: s.owner !== null, playerId: s.playerId })),
					});
				} catch (err) {
					log({ evt: 'match-adopt-failed', matchId: record.matchId, error: (err as Error).message });
				}
			}
		})
		.catch((err: unknown) => {
			log({ evt: 'orphans-failed', error: (err as Error).message });
		});
	let adoptedYet = false;
	void adopted.then(() => (adoptedYet = true));

	return {
		matches,
		start,
		adopted,
		close(): void {
			closed = true;
			matches.stopAll();
			deps.closeHost?.();
		},
		shutdown(reason: string): { handed: string[]; ended: string[]; reaped: ReapResult } {
			draining = reason;
			// Every match that holds an engine is in one list or the other, a finished one inside its grace
			// included: it is handed over like a running one, so its seats keep their result screens.
			const { handed, ending } = matches.handOver();
			for (const match of ending) match.serverStopping?.(reason);
			for (const match of ending) match.stop();
			// An idle engine holds no game, so it is stopped either way.
			deps.closeHost?.();
			// And then the last word, because asking is measurably not enough: an engine may take seconds to
			// honour a stop and this process has about a millisecond left.
			const reaped = deps.reapOnExit?.() ?? { killed: [], kept: [], left: [] };
			return { handed: handed.map((m) => m.id), ended: ending.map((m) => m.id), reaped };
		},
	};
}
