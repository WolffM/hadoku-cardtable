/**
 * The socket.io wiring: the friend gate on a handshake, and the one handler per
 * direction that `@hadoku/shared` is shaped around.
 *
 * ## The gate, on the handshake and not on the route
 *
 * `/cardtable/*` is friend tier at the edge, and `requireMinTier` re-checks that
 * on every HTTP request independently of the edge. **Express middleware does not
 * run for a socket.io handshake** — engine.io takes the upgrade off the raw HTTP
 * server, so `app.use(requireMinTier)` never sees it. A socket path is a path,
 * so the same gate (`../gate.ts`'s `gateSocketIo`) is installed here, before
 * any room exists and before any identity is minted.
 *
 * There is no second auth scheme, no token, no room key a client presents.
 *
 * The path stays socket.io's default `/socket.io/`. The browser asks for
 * `/cardtable/socket.io/` and the edge strips the prefix before we see it —
 * the same reason `base-path.ts` exists, and the reason setting a path here
 * would break it.
 *
 * ## A join does not start a draft — the lobby decides that
 *
 * `case 'join'` used to be `rooms.open(msg.draftId)`: the first socket to name
 * any id dealt a whole eight-seat pod against it, every seat nobody had taken
 * was a bot, and the draft was live before the second friend had finished
 * loading the page. That is the auto-starting pod the operator asked to be rid
 * of (wave 23).
 *
 * So the lobby is consulted FIRST. A `join` is admitted only for a room that
 * exists, whose `gameType` is `draft`, and whose `draftStartedAt` is not null —
 * which is set by `POST /api/rooms/:id/start`, and only once every member of the
 * room is ready. Anything else is `unknown-draft` and deals nothing.
 *
 * **This is the readiness gate, and it is at the server.** A client cannot reach
 * a pod by holding an id: joining a draft room that has not started deals no
 * cards whatever the browser does, so the gate does not depend on any screen
 * getting it right. `lobby` is therefore a REQUIRED dep and not an optional one
 * — two behaviours behind a `?` is how the socket path and the HTTP path come to
 * disagree, which is the bug `edge-auth.ts`'s header is written about.
 *
 * Bots are still every seat the pod opens with. The difference is WHEN: the
 * draft is not built until the room starts it, so the seats a human has not
 * claimed are filled at that instant rather than at connect time, and nobody who
 * has not readied is ever standing in for a bot mid-decision.
 *
 * ## A room of several pods: the room's id, routed per drafter
 *
 * A room of more than 8 drafts as several pods (`room/lobby.ts`'s `podDraftId`), each its own draft. The
 * browser still names the ROOM's id in every message; `DraftRooms.routeFor` turns that into the sender's
 * own pod's draft, so nothing on the client has to know which pod it is in. Someone in no pod (a watcher)
 * is routed to the room's first.
 *
 * ## One event name per direction
 *
 * `DRAFT_CHANNEL.clientToServer` is the only thing a client may emit, so there
 * is exactly one inbound handler and it begins with `safeParseClientMessage`.
 * There is no branch where an unparsed object reaches the engine and no cast:
 * parse, then `switch (msg.type)`. A client that sends a `participantId` fails
 * that parse — the schemas are strict — rather than having the field quietly
 * stripped and the claim quietly ignored.
 *
 * ## Errors are values, all the way out
 *
 * The engine rejects a pick by returning a reason. That reason is put on the
 * wire as an `error` envelope with the engine's own code. Nothing in this file
 * throws at a client, and nothing answers a bad message by closing the socket:
 * a draft is driven by whatever arrives over a wire, and a wire delivers
 * nonsense routinely.
 *
 * ## Bots pick on a clock, one card each per turn
 *
 * Every seat picks at its own pace (`@hadoku/draft`'s queues). A bot that took
 * cards the moment a pack reached it would drain the pod into the next human's
 * pile at once, so bots take turns: every `botPickMs` each bot holding a pack
 * takes one card (`botTurn`), and the turn goes out as one envelope. At
 * `botPickMs: 0` bots catch up within the pick that fed them (`runBots`), which
 * is what a test that drives the engine by hand wants.
 *
 * Either way an envelope may jump `seq` by several, and is marked
 * `carries: 'full-state'`, because a `DraftView` is the recipient's whole table
 * and the skipped seqs are superseded rather than missing. Unmarked, the client
 * read every round as a gap and resynced (Wave 10: 90 picks, 90 resyncs).
 *
 * ## The rope: a deadline on every human pick (wave 83 D3)
 *
 * With the room's `pickTimer` on, every seat that is not a bot has a deadline
 * on the pick in front of it: MTR Appendix B by cards left, over the room's
 * speed (`@hadoku/draft`'s `pickTimeMs`). The deadline is this server's, kept
 * on the room (`DraftApp.rope`) and sent to the seat as a duration
 * (`viewForClient`). It is set when the pick reaches the seat — not when the
 * seat looks at it — and it keeps running for a seat nobody is connected to,
 * which is what keeps one dropped drafter from holding the pod. When it runs
 * out the seat gets the card it was last pointing at (the client's `lean`, kept
 * on the deadline while it names a card in that seat's pack), else the draft
 * bot's pick (`timeoutPick`). The last card of a
 * pack has no timer and nothing to choose, so the seat takes it at once. Bots
 * keep their own pace (`botPickMs`); the rope never applies to them.
 *
 * `syncRope` runs after every change to the draft, and is the only writer of
 * the deadlines: a seat whose pick moved on gets a new one, a seat with
 * nothing in front of it has none. One timer per room, for the earliest.
 *
 * ## A seat with nobody connected to it, 30 s — and ONE tracker for the whole server
 *
 * `io.on('connection')` fires for every socket this server holds, not only a
 * draft's — the room feed (`room/watching.ts`) shares the same handshake, so a
 * browser's one socket per tab is counted here whatever screen opened it.
 * `seatPresence`, a `@wolffm/rooms-server` `PresenceTracker<string>`, is the
 * SAME instance `draftRooms.ts` arms a pod's seat-hold on: one tracker for
 * the whole server, not two. `connect`/`disconnect` per socket,
 * and the package decides "is this participant still here" — a second tab is
 * routine (online while ANY connection is live), and going offline starts the
 * grace.
 *
 * A single tracker has one `graceMs`, so it is a FUNCTION of the key:
 * `parseDraftPresenceKey` tells a draft pod's composite key
 * (`draftPresenceKey`, `` `${roomId}\0${participantId}` ``) from a bare lobby
 * participant id, and a draft key's grace is read off THAT POD's own
 * `disconnectGraceMs` (`deps.rooms.find`, a dependency, never a module
 * global) — a lobby key gets `seatReleaseMs` (ruled 2026-10-26: 30 s). The two
 * key spaces can never collide: a `ParticipantId` never contains a NUL.
 *
 * This module's own `offline`/`online`/`left` listener is the LOBBY half —
 * it ignores a draft key outright (parses to non-null), because that one is
 * `draftRooms.ts`'s to answer, registered once per `DraftRooms` factory. If
 * nobody from this participant reconnects before a LOBBY key's grace runs
 * out, the tracker's `left` event fires and `lobby.releaseAbandonedSeats`
 * gives back every seat they hold whose table has no live match and no
 * Gauntlet holding it (ruling 13), against the `lobby.seatMark()` captured
 * the instant they went offline — so a seat taken AFTER that instant
 * (someone else sitting down before the grace expires) is never released out
 * from under them (the e2e of 2026-11-05). A reload inside the window
 * reconnects under the SAME participant id (the edge headers mint it, never
 * the socket), which the tracker reports as `online: { returned: true }` and
 * the pending mark is dropped — the seat is never touched. The reconnect also
 * cancels that window's timer (`SeatTimerHandle`): left running, it fired 30 s
 * after the first reload into the middle of a second one, when the person was
 * offline again, and released the seat at once (CI, 2026-11-22).
 *
 * No heartbeat is wired up (socket.io's own ping/pong already decides when a
 * transport is dead and fires `disconnect`, which is all this module ever
 * listens for), so `seatPresence`'s `idleMs` only needs to outlast anything
 * that behaves — `NO_HEARTBEAT_IDLE_MS` (24 h) is far longer than any draft
 * runs, so nothing live is ever dropped as idle.
 */

import type { Server as SocketIOServer } from 'socket.io';
import { MultiRateLimiter, PresenceTracker, emitPerRecipient, type RateLimitConfig } from '@wolffm/rooms-server';
import { seatOf, type ParticipantId } from '@wolffm/rooms-protocol';
import { answer as engineAnswer, asksOf, botTurn, botsOwe, decisionKey, decisionSize, isBotSeat, packOf, pick as enginePick, pickTimeMs, runBots, timeoutPick, useNow, type DraftState, type PickResult } from '@hadoku/draft';
import {
	DRAFT_CHANNEL,
	errorMessage,
	safeParseClientMessage,
	stateMessage,
	type ClientMessage,
	type DraftView,
	type ServerMessage,
	type WireCursor,
	type WireErrorCode,
} from '@hadoku/shared';

import { gateSocketIo } from '@hadoku/game-server/gate';
import {
	cursorFor,
	joinDraftRoom,
	leaveDraftRoom,
	parseDraftPresenceKey,
	releaseSeat,
	stateOf,
	viewForClient,
	viewForParticipant,
	type DraftApp,
	type DraftClient,
	type DraftRoom,
	type DraftRooms,
} from './draftRooms.js';
import {
	draftEmitPolicy,
	emitDraftUpdate,
	emitJoinSnapshot,
	sendTo,
	type EmitLog,
} from './emit.js';
import { askDraftbot, chooseByRatings, draftbotTally, modelSeatsOf, type Draftbot, type DraftbotAnswer, type DraftbotOutcome } from './draftbot.js';
import { identityFromHeaders } from '@hadoku/game-server/room/identity';
import { handshakeTier } from '@hadoku/game-server/room/socket-auth';
import type { SessionHandle } from '@hadoku/game-server/room/session';
import type { Lobby } from './lobby.js';
import { magicView } from './magic-view.js';
import { podDraftId, podOfDraftId } from './pods.js';
import { recordDraftDone } from '../history/index.js';
import { jsonLogger } from '@hadoku/service-kernel/log';

/**
 * Picks per participant, not per socket.
 *
 * Against bots the next pack arrives at once, so a human late in a pack clicks
 * a card every 150 ms or so (2026-10-18 05:41Z: eleven picks in 3.5 s, and the
 * old 8-then-one-per-1.5 s budget refused the ninth). This allows a whole pack
 * as a burst and then four a second, which no clicking human outruns and a
 * script still does immediately. Keyed by `ParticipantId` so a reconnect does
 * not hand somebody a fresh budget — that is the whole reason the key is not a
 * socket id.
 */
export const PICK_RATE_LIMIT: RateLimitConfig = {
	capacity: 15,
	refillAmount: 1,
	refillIntervalMs: 250,
};

/** A drafter's leans: the client sends one at most every `LEAN_DEBOUNCE_MS` (150 ms); a burst past this is dropped. */
const LEAN_RATE_LIMIT: RateLimitConfig = {
	capacity: 30,
	refillAmount: 1,
	refillIntervalMs: 100,
};

/**
 * The cursor on a rejection that could not be evaluated against any draft.
 *
 * A rejection carries a cursor so one client-side handler can classify every
 * inbound envelope, but it does not ADVANCE the stream: the client surfaces the
 * error and returns before the verdict is acted on. So a message about a draft
 * that does not exist — or one that did not parse, where the draft id is not
 * trustworthy either — can be stamped with a cursor belonging to no epoch
 * without disturbing anybody's sequencing.
 */
const NO_DRAFT_CURSOR: WireCursor = { epoch: 'no-draft', seq: 1 };

interface DraftSocketDeps {
	/** Null when the cube pool did not load; every join then answers unknown-draft. */
	rooms: DraftRooms | null;
	/**
	 * The room list. REQUIRED: it is what says whether a draft has been started,
	 * and a socket layer that could run without it would be a second answer to
	 * "may this person be dealt cards". See the module header.
	 */
	lobby: Lobby;
	/** The tier floor. `CONFIG.minTier` in production. */
	minTier: string;
	log?: EmitLog;
	rateLimit?: RateLimitConfig;
	/** How long a bot turn takes. `MAGIC_CONFIG.draftBotPickMs` in production; 0 (the default) picks at once. */
	botPickMs?: number;
	/** How often finished pods are looked at to leave memory (PF-9); `UNLOAD_SWEEP_MS` by default. */
	unloadSweepMs?: number;
	/** Picks for the bots on the clock (`draftbot.ts`). Absent: every bot pick is the heuristic's. */
	draftbot?: Draftbot;
	/**
	 * The ONE server-wide presence tracker — `createSeatPresence`'s own
	 * instance, built by `plugins/rooms.ts` BEFORE `createDraftRooms` and
	 * handed to both that and this. This file no longer constructs its own:
	 * no `seatReleaseMs`, no `schedule`, no
	 * `new PresenceTracker` here at all — see `createSeatPresence`'s doc for
	 * where those moved.
	 */
	presence: PresenceTracker<string>;
	/** One live tab per player per room (`./session.ts`): a join that names its tab joins the tab's claim. Absent: no claim. */
	sessions?: Pick<SessionHandle, 'attach'>;
}

interface DraftSocketHandle {
	/** Release the rate limiter from the package's sweep registry. */
	close(): void;
	/**
	 * `memberId`'s seat in the room's running draft picks by the draft bot (`on`): at once, and at every
	 * pick after, until they come back to the draft (their next `join` clears it), as a seat whose drafter
	 * left does (`goneSeats`). `on: false` hands the seat back. A leader's or operator's tool (`/draft/pick-for`).
	 */
	pickFor(roomId: string, memberId: string, on: boolean): 'ok' | 'not-drafting' | 'not-a-drafter';
	/** Bot picks by where they came from since the last call (`capacity`'s window). */
	draftbotPicks(): Record<DraftbotOutcome, number>;
}

const defaultLog = jsonLogger('cardtable-draft');

/** Ruled 2026-10-26. See the module header. Exported so `createSeatPresence`'s callers — `plugins/rooms.ts`
 *  in production, a test harness otherwise — have the real default rather than a second copy of `30_000`. */
export const SEAT_RELEASE_MS = 30_000;

/** How often a finished pod whose room is past deck building, or closed, is looked at to leave memory (PF-9). */
export const UNLOAD_SWEEP_MS = 5 * 60_000;

/**
 * There is no heartbeat wiring here — socket.io's own ping/pong already
 * decides when a transport is dead and fires `disconnect`. `PresenceTracker`
 * requires an `idleMs` regardless, so this just needs to outlast anything
 * that behaves: far longer than a draft runs, well under Node's ~24.8-day
 * `setTimeout` ceiling (past which a delay is clamped rather than honoured).
 */
const NO_HEARTBEAT_IDLE_MS = 24 * 60 * 60 * 1000;

/**
 * A grace timer's handle. `schedule` (a test's own clock) offers no way to cancel, so every timer
 * runs through `cancelled`: a reconnect clears its window, and that window's run is then nothing.
 */
type SeatTimerHandle = { cancelled: boolean; timer: ReturnType<typeof setTimeout> | null };

/** Why a `join` was refused. Logged verbatim; `e2e/draft.spec.ts` may read it. */
type JoinRefusal = 'no-room' | 'not-draft' | 'not-started';

/**
 * What the client is told. The CODE is `unknown-draft` in all three cases — a
 * client holding an id it cannot use is in the same position whichever reason it
 * is — and the detail is a sentence for whoever is looking at the screen.
 */
const REFUSAL_DETAIL: Record<JoinRefusal, string> = {
	'no-room': 'no room with that id',
	'not-draft': 'that room is not playing a draft',
	'not-started': 'that draft has not started yet',
};

interface SeatPresenceOptions {
	/** The LOBBY grace (ruled 2026-10-26: 30 s) — `SEAT_RELEASE_MS` in production. */
	seatReleaseMs: number;
	/** A draft key's grace: that pod's own `disconnectGraceMs`, or 0 for a pod the caller cannot resolve
	 *  (already deleted, or — in `plugins/rooms.ts` — read before `draftRooms` exists; see that file's
	 *  own comment on why the lazy read is safe). Never a module global: the caller's own dependency. */
	draftGraceOf: (draftRoomId: string) => number;
	/** Real `setTimeout` (unref'd) unless a test runs its own clock — only a LOBBY grace timer
	 *  (`ms === seatReleaseMs`) is routed through it; a draft key's grace is some other number in the
	 *  overwhelming majority of cases and always takes the real-timer path. */
	schedule?: (fn: () => void, ms: number) => void;
}

/**
 * The ONE `PresenceTracker` for the whole server — the single source of
 * truth for "is this key present right now" that `attachDraftSocket`,
 * `draftRooms.ts` and (in w98) watchparty's `serveRoom` all read rather than
 * building their own. THE ONLY `new PresenceTracker` in `apps/server` —
 * everything else, this file's own `attachDraftSocket` included, takes the
 * instance this returns as a dependency.
 *
 * Built once, by `plugins/rooms.ts`, BEFORE `createDraftRooms` — the one
 * place both halves of the key space (`draftGraceOf`'s `deps.rooms`-shaped
 * lookup, and the `presence` that `createDraftRooms` itself takes) can be
 * wired without either waiting on the other across a boot phase. There is
 * no module-level accessor: `state.seatPresence` is the one place to reach
 * it.
 */
export function createSeatPresence(opts: SeatPresenceOptions): PresenceTracker<string> {
	const schedule =
		opts.schedule ??
		((fn: () => void, ms: number): void => {
			const timer = setTimeout(fn, ms);
			timer.unref?.();
		});
	return new PresenceTracker<string>({
		idleMs: NO_HEARTBEAT_IDLE_MS,
		graceMs: (key) => {
			const draft = parseDraftPresenceKey(key);
			return draft !== null ? opts.draftGraceOf(draft.draftRoomId) : opts.seatReleaseMs;
		},
		setTimer: (fn, ms): SeatTimerHandle => {
			const h: SeatTimerHandle = { cancelled: false, timer: null };
			const run = (): void => {
				if (!h.cancelled) fn();
			};
			if (ms === opts.seatReleaseMs) {
				schedule(run, ms);
			} else {
				h.timer = setTimeout(run, ms);
				h.timer.unref?.();
			}
			return h;
		},
		clearTimer: (handle) => {
			// `undefined` while nobody is mid-grace (e.g. `dispose()`'s own
			// `forget` calls this unconditionally) — the default `clearTimer`
			// tolerates that (`clearTimeout(undefined)` is a no-op); this one
			// must check first since it reads a tagged handle, not a timer id.
			if (handle === undefined) return;
			const h = handle as SeatTimerHandle;
			h.cancelled = true;
			if (h.timer !== null) clearTimeout(h.timer);
		},
	});
}

export function attachDraftSocket(io: SocketIOServer, deps: DraftSocketDeps): DraftSocketHandle {
	const log = deps.log ?? defaultLog;
	const policy = draftEmitPolicy(log);
	/** The settings of the room a draft is dealt in: a room that drafts as several pods names each pod's draft `<roomId>~<k>` (`podDraftId`). */
	/**
	 * The lobby's view of a room, built once per turn of the loop: a pick's settle reads it for the bots, the rope
	 * and the seats out of the event, and `lobby.get` builds the whole view each time. Dropped when the room changes
	 * (every lobby mutation ends in `onChange`, and this listener is registered before any that reads it) and when
	 * the turn ends.
	 */
	const lobbyViews = new Map<string, ReturnType<DraftSocketDeps['lobby']['get']>>();
	const roomView = (roomId: string): ReturnType<DraftSocketDeps['lobby']['get']> => {
		if (!lobbyViews.has(roomId)) {
			if (lobbyViews.size === 0) queueMicrotask(() => lobbyViews.clear());
			lobbyViews.set(roomId, deps.lobby.get(roomId));
		}
		return lobbyViews.get(roomId);
	};
	const stopForgettingViews = deps.lobby.onChange((roomId) => lobbyViews.delete(roomId));

	/*
	 * PF-9: a finished pod nobody is connected to leaves memory once its room is past deck building (playing its
	 * rounds, done) or closed. Its file stays, and any read brings it back (`DraftRooms.setUnloadable`). Looked at
	 * when its room changes, when a socket leaves it, and every few minutes for rooms closed since.
	 */
	const pastBuilding = (draftId: string): boolean => {
		const view = roomView(podOfDraftId(draftId).roomId);
		if (view === undefined) return true;
		const phase = magicView(view)?.game?.pod?.phase;
		return phase === 'rounds' || phase === 'done';
	};
	const unloadIdle = (draftIds?: readonly string[]): void => {
		const rooms = deps.rooms;
		if (rooms === null) return;
		(draftIds === undefined ? rooms.unloadIdle() : rooms.unloadIdleOf(draftIds)).catch((err: unknown) => log({ evt: 'draft-unload-failed', error: String(err) }));
	};
	deps.rooms?.setUnloadable(pastBuilding);
	unloadIdle();
	const unloadSweep = setInterval(() => unloadIdle(), deps.unloadSweepMs ?? UNLOAD_SWEEP_MS);
	unloadSweep.unref();
	const stopUnloadingOnChange = deps.lobby.onChange((roomId) => {
		const drafts = deps.rooms?.all().filter((room) => podOfDraftId(room.roomId).roomId === roomId) ?? [];
		if (drafts.length > 0) unloadIdle(drafts.map((room) => room.roomId));
	});
	const settingsOf = (draftId: string) => magicView(roomView(podOfDraftId(draftId).roomId))?.settings;
	/** A pick's step to everyone; the pick that finishes the draft deals the room's round 1 (`Lobby.podDraftDone`). */
	const stepped = (room: DraftRoom): void => {
		// A pick's step declares itself self-contained: see the module header for why a seq jump is routine here.
		emitDraftUpdate(io, room, policy, 'full-state');
		if (stateOf(room).status === 'complete') {
			deps.lobby.podDraftDone(room.roomId);
			// A finished draft has no seat left to pick for.
			proxied.delete(room.roomId);
		}
		recordDraftDone(room, deps);
	};
	const limiter = new MultiRateLimiter<ParticipantId>(deps.rateLimit ?? PICK_RATE_LIMIT);
	const leanLimiter = new MultiRateLimiter<ParticipantId>(LEAN_RATE_LIMIT);
	const botPickMs = deps.botPickMs ?? 0;
	const botTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/** The draftbot request of each room's pending bot turn, aborted when the turn fires or the socket closes. */
	const botAsks = new Map<string, AbortController>();
	const tally = draftbotTally(log);
	const ropeTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/**
	 * Who is here, across every connection this server holds (the room feed
	 * shares the handshake too — see the module header) — the SAME instance
	 * a draft pod's seat-hold runs on too. Built by the caller
	 * (`createSeatPresence`) — this function only listens.
	 */
	const seatPresence = deps.presence;
	/** `lobby.seatMark()`, captured the instant a participant went offline — see the module header. */
	const seatMarkOnOffline = new Map<string, number>();
	seatPresence.on((event) => {
		// A draft pod's own key, offline, online or left: `draftRooms.ts`'s
		// listener on this same tracker answers it, never this one — the two
		// must not step on each other's seats.
		if (parseDraftPresenceKey(event.key) !== null) return;
		switch (event.type) {
			case 'offline':
				seatMarkOnOffline.set(event.key, deps.lobby.seatMark());
				break;
			case 'online':
				// A reconnect inside the grace cancels it (returned: true) — drop the
				// stale mark so a LATER disconnect never reuses it.
				seatMarkOnOffline.delete(event.key);
				break;
			case 'left': {
				const mark = seatMarkOnOffline.get(event.key);
				seatMarkOnOffline.delete(event.key);
				if (mark === undefined) break;
				const released = deps.lobby.releaseAbandonedSeats(event.key, mark);
				for (const r of released) log({ evt: 'seat-released-disconnected', participantId: event.key, ...r });
				break;
			}
		}
	});

	/**
	 * Every bot holding a pack picks. At `botPickMs: 0`, at once and in place —
	 * the caller's own envelope carries it. Otherwise one card each per turn on
	 * the clock, each turn its own envelope, until no bot holds a pack.
	 *
	 * On the clock the draftbot is asked as the turn's wait begins, and whatever
	 * it has answered when the wait ends is used: its time is the turn's own
	 * `botPickMs`, so it never slows the pod, and a late answer is a timeout.
	 */
	const advanceBots = (room: DraftRoom): void => {
		const draftId = room.roomId;
		if (botTimers.has(draftId) || !botsOwe(stateOf(room))) return;
		if (botPickMs <= 0) {
			const advanced = runBots(stateOf(room), (entry) => log(entry));
			room.app.state = advanced.state;
			log({ evt: 'bot-picks', draftId, picks: advanced.picks, seq: advanced.state.seq });
			return;
		}
		const ask = new AbortController();
		const modelSeats = modelSeatsOf(settingsOf(draftId)?.draftBots);
		let answer: DraftbotAnswer = { failed: deps.draftbot === undefined ? 'unset' : 'timeout' };
		if (deps.draftbot !== undefined) {
			void askDraftbot(deps.draftbot, stateOf(room), ask.signal, modelSeats).then((a) => {
				if (!ask.signal.aborted) answer = a;
			});
		}
		const timer = setTimeout(() => {
			botTimers.delete(draftId);
			botAsks.delete(draftId);
			ask.abort();
			// Found again: the room may have been forgotten while the turn waited.
			const current = deps.rooms?.find(draftId);
			if (current === undefined) return;
			const { chosen, held, outcomes } = chooseByRatings(stateOf(current), answer, modelSeats);
			tally.record(answer, outcomes);
			const turn = botTurn(stateOf(current), (entry) => log(entry), chosen, held);
			if (turn.picks > 0) {
				current.app.state = turn.state;
				log({ evt: 'bot-picks', draftId, picks: turn.picks, seq: turn.state.seq });
				syncRope(current);
				stepped(current);
			}
			if (!turn.stalled) advanceBots(current);
		}, botPickMs);
		timer.unref();
		botTimers.set(draftId, timer);
		botAsks.set(draftId, ask);
	};

	/** The room's pick-timer speed, or null when its draft has no rope. */
	const ropeSpeed = (room: DraftRoom): number | null => {
		const timer = settingsOf(room.roomId)?.pickTimer;
		return timer?.on === true ? timer.speed : null;
	};

	/**
	 * The human seats whose drafter is out of the event: disqualified, or gone on their own word (`Lobby.leave`),
	 * both kept as the pod's `dropped` (and a member no longer in the room, for a record from before it). Nobody
	 * waits on their picks: each is on a deadline of nothing, timer or no timer. Absence is never here: a drafter
	 * whose page closed, for any length of time or across a restart, keeps their seat and their picks.
	 * Their seat is the one the pod dealt them (`Lobby.dealtSeats`, which a restart, a rejoin by someone else
	 * or a hold running out never changes), else the one they sit in or the table remembers them by: their
	 * page closing vacates it, so an occupied seat alone would lose them.
	 */
	const goneSeats = (room: DraftRoom): Set<number> => {
		const gone = new Set<number>();
		// A leader's or operator's word (`pickFor`) puts a seat on the same footing as a drafter who is out.
		for (const id of [...outDrafters(room), ...(proxied.get(room.roomId) ?? [])]) {
			const seat = seatOfDrafter(room, id);
			if (seat !== null) gone.add(seat);
		}
		return gone;
	};

	/** The drafters of `room`'s pod who are out of its event: dropped (left on their word, or disqualified), or no longer members. */
	const outDrafters = (room: DraftRoom): string[] => {
		const { roomId } = podOfDraftId(room.roomId);
		const pod = magicView(roomView(roomId))?.game?.pod;
		const dropped = new Set(pod?.dropped ?? []);
		return (pod?.drafters ?? []).filter((id) => dropped.has(id) || !deps.lobby.isMember(roomId, id));
	};

	/** A drafter out of the event still at the table (their page open as the leader disqualified them) stands up: the seat is the draft bot's. */
	const standOut = (room: DraftRoom): void => {
		for (const id of outDrafters(room)) if (releaseSeat(room, id as ParticipantId, false)) log({ evt: 'drafter-out', draftId: room.roomId, memberId: id });
	};

	/**
	 * A drafter's seat: the one the pod dealt them (`Lobby.dealtSeats`, which outlives a restart), else the one
	 * they sit in, else the one the table remembers them by; and only while nobody else has taken it.
	 */
	const seatOfDrafter = (room: DraftRoom, id: string): number | null => {
		const { seats } = stateOf(room).table;
		const sitting = seats.find((s) => s.occupant?.kind === 'human' && s.occupant.participantId === id);
		const seat = deps.lobby.dealtSeats(room.roomId).get(id) ?? sitting?.id ?? room.seats.remembered[id as ParticipantId];
		if (seat === undefined) return null;
		const occupant = seats[seat]?.occupant ?? null;
		return occupant === null || (occupant.kind === 'human' && occupant.participantId === id) ? seat : null;
	};

	/** Per draft, the drafters whose seat the draft bot picks for on a leader's word (`pickFor`) until they come back. */
	const proxied = new Map<string, Set<string>>();
	/** Take `id` off a draft's pick-for set, and the set off the map once it is empty; true when they were on it. */
	const unproxy = (draftId: string, id: string): boolean => {
		const set = proxied.get(draftId);
		if (set?.delete(id) !== true) return false;
		if (set.size === 0) proxied.delete(draftId);
		return true;
	};

	/** Every deadline as it stands, so a change that moved no card (a timer turned on, a seat picked for) still reaches the screens. */
	const ropeSig = (room: DraftRoom): string => [...room.app.rope].map(([seat, d]) => `${seat}:${d.key}:${d.endsAt}`).join(',');

	/** One pod's draft brought up to date with the room: its bots and its rope, and a step to every screen when either moved. */
	const resync = (room: DraftRoom): void => {
		const seq = stateOf(room).seq;
		const sig = ropeSig(room);
		standOut(room);
		settle(room);
		if (stateOf(room).seq !== seq) stepped(room);
		// No card moved, so no new seq: each screen gets its whole table again (a state, as a join's), timers and all.
		else if (ropeSig(room) !== sig && deps.rooms !== undefined && deps.rooms !== null) {
			const meta = deps.rooms.cubeMetaOf(room);
			emitPerRecipient<DraftApp, DraftClient, ServerMessage>(io, room, DRAFT_CHANNEL.serverToClient, (client) => stateMessage(viewForClient(room, client), meta), policy);
		}
	};

	/**
	 * Bring the room's deadlines up to date with its draft. See the module
	 * header. Takes every last card at once, so the draft may have moved:
	 * true when it did, and the caller then lets the bots answer it.
	 */
	const syncRope = (room: DraftRoom): boolean => {
		const draftId = room.roomId;
		const pending = ropeTimers.get(draftId);
		if (pending !== undefined) clearTimeout(pending);
		ropeTimers.delete(draftId);
		const rope = room.app.rope;
		const speed = ropeSpeed(room);
		const gone = stateOf(room).status === 'complete' ? new Set<number>() : goneSeats(room);
		if ((speed === null && gone.size === 0) || stateOf(room).status === 'complete') {
			rope.clear();
			return false;
		}
		let changed = false;
		for (let seat = 0; seat < stateOf(room).seatCount; seat++) {
			const state = stateOf(room);
			// A question open in front of the seat is the seat's to answer first.
			if (isBotSeat(state, seat) || (speed === null && !gone.has(seat)) || packOf(state, seat).length !== 1 || asksOf(state, seat).length > 0) continue;
			const taken = timeoutPick(state, seat);
			if (taken === null || !taken.ok) continue;
			room.app.state = taken.state;
			log({ evt: 'pick-last-card', draftId, seat, seq: taken.state.seq });
			changed = true;
		}
		const state = stateOf(room);
		const now = Date.now();
		let earliest = Infinity;
		for (let seat = 0; seat < state.seatCount; seat++) {
			const left = decisionSize(state, seat);
			const totalMs = isBotSeat(state, seat) ? null : gone.has(seat) ? 0 : speed === null ? null : pickTimeMs(left, speed);
			if (totalMs === null) {
				const dropped = rope.get(seat);
				if (dropped !== undefined) log({ evt: 'rope-dropped', draftId, seat, key: dropped.key, left, seq: state.seq });
				rope.delete(seat);
				continue;
			}
			const key = decisionKey(state, seat);
			let deadline = rope.get(seat);
			if (deadline?.key !== key || (totalMs === 0 && deadline.totalMs !== 0)) {
				// Logged, so a deadline that ends later than the one the seat's page was given (#76) names when it was set.
				log({ evt: 'rope-set', draftId, seat, key, was: deadline?.key ?? null, left, totalMs, endsAt: now + totalMs, seq: state.seq });
				deadline = { key, endsAt: now + totalMs, totalMs };
				rope.set(seat, deadline);
			}
			earliest = Math.min(earliest, deadline.endsAt);
		}
		if (earliest !== Infinity) {
			const firesAt = Math.max(now, earliest);
			const timer = setTimeout(() => ropeOut(draftId, firesAt), firesAt - now);
			timer.unref();
			ropeTimers.set(draftId, timer);
		}
		return changed;
	};

	/** After a change to the draft: the bots, then the rope, until neither moves it. */
	const settle = (room: DraftRoom): void => {
		advanceBots(room);
		for (let rounds = 0; rounds < stateOf(room).seatCount * 2 && syncRope(room); rounds++) advanceBots(room);
	};

	/**
	 * A deadline ran out: every seat past its own gets the draft bot's pick. `firesAt` is the moment the
	 * timer asked for. Its log line splits the two ways a pick can be late: `lateMs` past the seat's deadline,
	 * and `loopLateMs` past the moment asked for, which is the event loop's (a busy host), not the rope's.
	 */
	const ropeOut = (draftId: string, firesAt: number): void => {
		ropeTimers.delete(draftId);
		const room = deps.rooms?.find(draftId);
		if (room === undefined) return;
		const now = Date.now();
		let timedOut = 0;
		for (const [seat, deadline] of room.app.rope) {
			if (deadline.endsAt > now) continue;
			// The card the seat was pointing at, if it is still in its pack; else the draft bot's.
			const leaned = deadline.lean === undefined ? null : enginePick(stateOf(room), seat, deadline.lean);
			const chose = leaned?.ok === true ? 'lean' : 'bot';
			const taken = leaned?.ok === true ? leaned : timeoutPick(stateOf(room), seat);
			if (taken === null || !taken.ok) continue;
			room.app.state = taken.state;
			timedOut += 1;
			log({ evt: 'pick-timeout', draftId, seat, totalMs: deadline.totalMs, chose, lateMs: now - deadline.endsAt, loopLateMs: now - firesAt, seq: taken.state.seq });
		}
		settle(room);
		if (timedOut > 0) stepped(room);
	};

	/** Each pod's draft of a room that is drafting. */
	const draftsOf = (roomId: string): DraftRoom[] => {
		const pod = magicView(roomView(roomId))?.game?.pod;
		if (pod?.phase !== 'drafting') return [];
		return Array.from({ length: Math.max(1, pod.pods?.length ?? 0) }, (_, k) => deps.rooms?.find(podDraftId(roomId, k))).filter((r): r is DraftRoom => r !== undefined);
	};

	// A room that changed while it drafts brings each pod's deadlines up to date: a drafter who left is gone
	// from their seat at once (`goneSeats`), and a pick timer turned on mid-draft (`Lobby.setPickTimer`) starts.
	const stopWatchingRooms = deps.lobby.onChange((roomId) => {
		for (const room of draftsOf(roomId)) resync(room);
	});

	const pickFor = (roomId: string, memberId: string, on: boolean): 'ok' | 'not-drafting' | 'not-a-drafter' => {
		const drafts = draftsOf(roomId);
		if (drafts.length === 0) return 'not-drafting';
		const room = drafts.find((r) => seatOfDrafter(r, memberId) !== null);
		if (room === undefined) return 'not-a-drafter';
		if (on) proxied.set(room.roomId, (proxied.get(room.roomId) ?? new Set<string>()).add(memberId));
		else unproxy(room.roomId, memberId);
		log({ evt: 'pick-for', draftId: room.roomId, memberId, on, seat: seatOfDrafter(room, memberId) });
		resync(room);
		return 'ok';
	};

	// The one handshake gate. See the module header.
	gateSocketIo(io, { minTier: deps.minTier, surface: 'draft-socket' });

	/**
	 * Why this `join` may not be dealt a pod, or null to admit it.
	 *
	 * Membership is deliberately NOT checked. A friend who opens an invite link
	 * after the draft started is joined to the room by the room screen's own read
	 * and then connects here; requiring membership first would make the seat they
	 * take depend on two requests landing in order. What the gate protects is the
	 * DEALING of a draft, and the lobby has already decided that.
	 */
	function joinRefusal(draftId: string): JoinRefusal | null {
		const room = deps.lobby.get(draftId);
		if (room === undefined) return 'no-room';
		if (room.gameType !== 'draft') return 'not-draft';
		if ((room.game?.draftStartedAt ?? null) === null) return 'not-started';
		return null;
	}

	io.on('connection', (socket) => {
		const tier = handshakeTier(socket.request.headers);
		// Derived from the sanitized edge headers, never from anything the
		// browser will go on to send.
		const participantId = identityFromHeaders(socket.request.headers, socket.id);
		log({ evt: 'connected', participantId, tier, socketId: socket.id });
		seatPresence.connect(participantId, socket.id);

		socket.on(DRAFT_CHANNEL.clientToServer, (raw: unknown) => {
			const parsed = safeParseClientMessage(raw);
			if (!parsed.ok) {
				const first = parsed.errors[0];
				log({ evt: 'malformed', participantId, detail: first?.message });
				sendTo(
					socket,
					errorMessage(
						NO_DRAFT_CURSOR,
						'malformed-message',
						first === undefined ? undefined : `${first.path}: ${first.message}`,
					),
					policy,
				);
				return;
			}
			handle(parsed.value);
		});

		socket.on('disconnect', (reason: string) => {
			// `seatPresence.disconnect` is a no-op while another connection of
			// this participant's is still live (a second tab, or a stale socket
			// reaped after its replacement joined) — it only starts the grace
			// (and captures `seatMarkOnOffline`, in the listener set up above)
			// once the LAST one goes. A reconnect (even a bare reload — the edge
			// headers mint the same `participantId`, never the socket) reports
			// back to the SAME listener as `online`, which drops the mark —
			// nothing here needs to find or cancel anything.
			seatPresence.disconnect(socket.id);
			if (deps.rooms === null) return;
			for (const room of deps.rooms.all()) {
				if (!room.clients.has(socket.id)) continue;
				const outcome = leaveDraftRoom(room, socket.id);
				log({
					evt: 'disconnected',
					participantId,
					reason,
					draftId: room.roomId,
					guarded: outcome.guarded,
				});
				if (outcome.changed) emitDraftUpdate(io, room, policy);
				unloadIdle([room.roomId]);
			}
		});

		/** This connection's own payload: its seat, or the seat it watches. */
		function ownView(room: DraftRoom): DraftView {
			const client = room.clients.get(socket.id);
			return client === undefined ? viewForParticipant(room, participantId) : viewForClient(room, client);
		}

		function reject(room: DraftRoom | null, code: WireErrorCode, detail?: string): void {
			sendTo(socket, errorMessage(room === null ? NO_DRAFT_CURSOR : cursorFor(room), code, detail), policy);
		}

		/** A seat's own act on its draft (`pick`, `answer`, `use`): its pod, the rate limit, its seat, the engine's verdict, then the step. */
		function seatAct(rooms: DraftRooms, draftId: string, act: ClientMessage['type'], apply: (state: DraftState, seat: number) => PickResult): void {
			const room = rooms.findFor(draftId, participantId);
			if (room === undefined) return reject(null, 'unknown-draft');
			if (!limiter.allow(participantId)) {
				log({ evt: 'rate-limited', participantId, draftId: room.roomId });
				return reject(room, 'rate-limited');
			}
			const seat = seatOf(room.seats, participantId);
			if (seat === null) return reject(room, 'not-seated');
			const result = apply(stateOf(room), seat);
			if (!result.ok) {
				// The engine's own reason, verbatim. Flattening it into a string here is how a client loses the
				// ability to branch on why it was refused.
				log({ evt: `${act}-rejected`, participantId, seat, reason: result.reason });
				return reject(room, result.reason);
			}
			// No re-alias of `room.seats`: the registry was seeded with a seat-table FACTORY returning this
			// draft's table (`draftRooms.ts` `open`), and the engine spreads its state rather than copying the
			// table, so the room already holds the one this act advanced. Assigning it "defensively" would be the
			// second owner of the field the factory exists to remove, and would paper over a real bug.
			room.app.state = result.state;
			log({ evt: act, participantId, seat, draftId: room.roomId, seq: result.state.seq });
			// The pack a pick passed may be a bot's next, and the seat's next pick starts its own time.
			settle(room);
			stepped(room);
		}

		function handle(msg: ClientMessage): void {
			const rooms = deps.rooms;
			if (rooms === null) {
				reject(null, 'unknown-draft', 'no cube pool is loaded');
				return;
			}

			switch (msg.type) {
				case 'join': {
					// The gate. A draft room that has not been started deals
					// NOTHING, so a bare id is not a pod and never was one.
					const refusal = joinRefusal(msg.draftId);
					if (refusal !== null) {
						log({ evt: 'join-refused', participantId, draftId: msg.draftId, reason: refusal });
						reject(null, 'unknown-draft', REFUSAL_DETAIL[refusal]);
						return;
					}
					// Another live tab of this account holds the room: it is asked there, never taken from here.
					if (msg.tabId !== undefined && deps.sessions !== undefined && !deps.sessions.attach(msg.draftId, participantId, msg.tabId, socket)) {
						reject(null, 'session-elsewhere', 'this room is open in another tab');
						return;
					}
					// A room of several pods: the joiner's own pod's draft (`DraftRooms.routeFor`).
					const podId = rooms.routeFor(msg.draftId, participantId);
					// A new deal takes the room ruleset's format for its seats (`DraftRooms.open`).
					const room = rooms.open(podId, settingsOf(podId)?.ruleset?.draft ?? null);
					const outcome = joinDraftRoom(room, socket.id, participantId, tier, rooms.drafters(room.roomId));
					// Back: a seat the draft bot was picking for (`pickFor`) is theirs again.
					if (unproxy(room.roomId, participantId)) log({ evt: 'pick-for-ended', draftId: room.roomId, memberId: participantId });
					log({
						evt: 'join',
						participantId,
						draftId: room.roomId,
						seat: outcome.seat,
						changed: outcome.changed,
					});
					// On the clock, a pod's bots start on their first packs once
					// someone is at the table; a join to a pod already going finds
					// them running. Picking at once, they wait for a pick to feed them.
					if (botPickMs > 0) advanceBots(room);
					// The rope starts on the first join of a dealt pod, and on the
					// first after a restore; any other join finds it running.
					if (syncRope(room)) advanceBots(room);
					// A baseline for the arrival; a step for everyone already
					// here, and only when the table actually changed — an
					// unchanged seq would reach them as a duplicate anyway.
					if (outcome.changed) {
						emitJoinSnapshot(io, room, socket.id, rooms.cubeMetaOf(room), policy);
					} else {
						sendTo(
							socket,
							stateMessage(viewForClient(room, outcome.client), rooms.cubeMetaOf(room)),
							policy,
						);
					}
					return;
				}

				case 'leave': {
					const room = rooms.findFor(msg.draftId, participantId);
					if (room === undefined) {
						reject(null, 'unknown-draft');
						return;
					}
					const vacated = releaseSeat(room, participantId);
					log({ evt: 'leave', participantId, draftId: room.roomId, vacated });
					// They stay connected as a spectator until they hang up, so
					// they get the new payload too — and theirs no longer has
					// cards in it.
					if (vacated) emitDraftUpdate(io, room, policy);
					return;
				}

				case 'resync': {
					const room = rooms.findFor(msg.draftId, participantId);
					if (room === undefined) {
						reject(null, 'unknown-draft');
						return;
					}
					log({
						evt: 'resync',
						participantId,
						draftId: room.roomId,
						have: msg.have,
						at: cursorFor(room),
					});
					// A full snapshot, to the asker only. A draft payload is
					// small and a delta protocol is a second thing to get wrong.
					sendTo(socket, stateMessage(ownView(room), rooms.cubeMetaOf(room)), policy);
					return;
				}

				case 'lean': {
					// A hint about the sender's own timed pick, sent as the pointer moves: never an error
					// back, and never more than the last one kept. See `LeanDraftSchema`.
					const room = rooms.findFor(msg.draftId, participantId);
					const seat = room === undefined ? null : seatOf(room.seats, participantId);
					if (room === undefined || seat === null || !leanLimiter.allow(participantId)) return;
					const deadline = room.app.rope.get(seat);
					if (deadline === undefined) return;
					if (msg.cardId === null || !packOf(stateOf(room), seat).some((c) => c.cardId === msg.cardId)) delete deadline.lean;
					else deadline.lean = msg.cardId;
					return;
				}

				case 'watch': {
					const room = rooms.findFor(msg.draftId, participantId);
					const client = room?.clients.get(socket.id);
					if (room === undefined || client === undefined) {
						reject(null, 'unknown-draft');
						return;
					}
					if (msg.drafter >= stateOf(room).seatCount) {
						reject(room, 'unknown-seat');
						return;
					}
					client.app.watching = msg.drafter;
					log({ evt: 'watch', participantId, draftId: room.roomId, drafter: msg.drafter });
					sendTo(socket, stateMessage(viewForClient(room, client), rooms.cubeMetaOf(room)), policy);
					return;
				}

				case 'pick':
					// The press says what it means (`burn`): one that is not the pack's step is refused `wrong-step`.
					return seatAct(rooms, msg.draftId, msg.type, (state, seat) =>
						enginePick(state, seat, msg.cardId, {
							...(msg.use === undefined ? {} : { use: msg.use }),
							...(msg.extra === undefined ? {} : { extra: msg.extra }),
							as: msg.burn === true ? 'burn' : 'pick',
						}),
					);

				case 'answer':
					return seatAct(rooms, msg.draftId, msg.type, (state, seat) => engineAnswer(state, seat, msg.askId, msg.choice));

				case 'use':
					return seatAct(rooms, msg.draftId, msg.type, (state, seat) => useNow(state, seat, msg.with, msg.target));
			}
		}
	});

	return {
		close(): void {
			stopWatchingRooms();
			stopForgettingViews();
			stopUnloadingOnChange();
			clearInterval(unloadSweep);
			deps.rooms?.setUnloadable(null);
			limiter.deregister();
			leanLimiter.deregister();
			for (const timer of [...botTimers.values(), ...ropeTimers.values()]) clearTimeout(timer);
			for (const ask of botAsks.values()) ask.abort();
			botTimers.clear();
			botAsks.clear();
			ropeTimers.clear();
			// `deps.presence` is not this function's to dispose — it is shared
			// with `draftRooms.ts`'s own listener and, via `state.seatPresence`,
			// whoever else holds the one accessor. The caller that BUILT it
			// (`createSeatPresence`) owns its shutdown.
		},
		draftbotPicks: () => tally.drain(),
		pickFor,
	};
}
