/**
 * Rooms holding a draft. Socket-free on purpose.
 *
 * `@wolffm/rooms-server` is a box of primitives, not a framework — there is no
 * `createRoomServer` and no `authenticate` hook, so the wiring is ours. This
 * file is the half of that wiring that has no transport in it: the registry,
 * the seat transitions, and the disconnect grace that makes a dropped socket
 * survivable. `emit.ts` and `socket.ts` are the half that needs `io`, and
 * keeping them apart is what lets the refresh hazard below be tested by calling
 * functions rather than by racing two sockets.
 *
 * ## One seat table, not two
 *
 * `CoreRoomState` arrives with a seat table and the draft engine arrives with
 * `state.table`. Two tables would be two answers to "which seat is Alice in",
 * and every consumer would have to pick one: `leaveRoom` writes to the room's,
 * `viewFor` reads the engine's. So the engine's table IS the room's —
 * `RoomRegistry.seed` takes a seat-table FACTORY and `open` hands it one that
 * returns `state.table`, so the room is BORN holding it.
 *
 * That is the whole of the difference from the aliasing this used to do
 * (`room.seats = state.table`, immediately after `seed`). Same end state, but
 * one owner of the field instead of two and no window in which something could
 * read `room.seats` and get the other table — which is exactly the shape
 * `seatRows` exists to keep unreachable: the engine's table is bounded at
 * `seatCount`, the registry's default is unbounded, and a renderer that caught
 * the default would draw a pod with however many players had arrived.
 *
 * ## `leaveRoom` used to unseat a participant who was still here
 *
 * Through 0.38.x, `leaveRoom` called `unseatParticipant` on EVERY disconnect,
 * including one the room layer cannot tell apart from a departure: a stale
 * socket whose close lands AFTER its replacement has joined and re-seated the
 * participant. That close unseated a drafter sitting right there on a live
 * connection — a `spectator` with an empty seat and a reservation held for
 * themselves, which for an eight-person pod forty-five minutes in is the pod.
 * This file carried the repair: re-seat the participant after `leaveRoom` when
 * another live client still carried their id.
 *
 * **`@wolffm/rooms-server@0.39.4` deletes the connection FIRST and gives up the
 * seat only when `clientByParticipant` finds nothing else carrying the
 * identity** — our bug report, fixed once in the package rather than in each
 * consumer. So the re-seat is gone from here; what remains is the `guarded`
 * flag, which now REPORTS that a live duplicate kept the seat rather than
 * repairing it. `socket.ts` logs it and `e2e/draft.spec.ts` reads that log, so
 * it is still the observable that says the ordering happened at all.
 *
 * ## …but that is not the order a refresh actually arrives in
 *
 * Wave 10 measured a real browser refresh on loopback: the old socket's close
 * lands ~36 ms BEFORE the new socket joins. By the time the stale close is
 * processed there is no other live client, so the package's own check has
 * nothing to find — the seat is vacated with a hold, and the RESERVATION is
 * what brings the drafter back to it. **Watchparty deliberately did not take
 * the grace below, and they were right to leave it here**: it covers this
 * ordering, which nothing upstream does, and moving it up would put a timer
 * and a broadcast callback inside the package.
 *
 * What the reservation alone costs is visible: vacate, broadcast, re-seat,
 * broadcast — the rest of the pod watched the seat go `held` and come back
 * inside ~80 ms. So a disconnect with nobody else carrying the id gets the
 * same treatment the package gives a live duplicate, for a short grace
 * (`disconnectGraceMs`): the participant is put straight back, nothing is
 * broadcast, and the vacate-with-hold is DEFERRED. A rejoin inside the grace
 * cancels it and is a no-op to everyone else (`joinDraftRoom` reports
 * `changed: false`, so only the joiner is answered). A drafter who does not
 * come back is vacated when the grace runs out, exactly as before, and the
 * room's `onDeferredChange` hook broadcasts it — the reservation TTL starts
 * then. One rule now covers both orderings: a seat is not given up while its
 * participant is plausibly still here.
 *
 * `disconnectGraceMs` defaults to 0, which is the old behaviour to the letter
 * (vacate on the close, hook never called); production sets it via
 * `plugins/rooms.ts`'s `DISCONNECT_GRACE_MS`.
 *
 * The grace itself runs on ONE server-wide `@wolffm/rooms-server`
 * `PresenceTracker<string>` — `socket.ts`'s `createSeatPresence`, the same
 * instance the lobby's own 30 s seat-release grace runs on. `createDraftRooms`
 * takes it as `options.presence`
 * (injected, never imported as a module global, so a test can hand this file
 * its own instance) and stores it on every `DraftApp.presence` it builds —
 * one shared reference, not one owned instance per room.
 *
 * Draft seats and lobby seats cannot share the bare participant id as a key
 * (one tracker, two different grace windows for the same person), so a draft
 * seat's key is `draftPresenceKey(room.roomId, participantId)` —
 * `` `${roomId}\0${participantId}` `` — and `parseDraftPresenceKey` is its
 * inverse. The tracker's single `graceMs` is now a function of the key
 * (`socket.ts` builds it): a draft key resolves to THAT POD's
 * `disconnectGraceMs` by parsing the key and reading the room back
 * (`deps.rooms.find`); anything else is a lobby key and gets the 30 s
 * `seatReleaseMs`. `leaveDraftRoom`'s held branch calls `presence.disconnect`
 * (starting the grace); `joinDraftRoom`'s `cancelVacate` calls
 * `presence.connect` for a return inside the window, which the package
 * reports as `online: { returned: true }` and cancels the timer for; the
 * tracker's own `left` event — nobody back when the grace ran out — is where
 * the actual unseat, broadcast and persist now happen, from ONE listener
 * registered once per `DraftRooms` factory (not once per room), which parses
 * the key and ignores anything that is not a draft key — the lobby's own
 * `left` events included, so the two listeners never step on each other's
 * seats. `disconnectGraceMs === 0` never touches `presence` at all: the gate
 * at the call site is unchanged, so a 0-grace room carries no armed key,
 * exactly as it never populated `vacating` before.
 *
 * ## Why a seat change bumps `seq`
 *
 * The engine bumps `seq` on every pick. It does not bump it when somebody sits
 * down, because seating is not the engine's business — but `DraftView` carries
 * the seat rows, so a join that did not advance the cursor would reach every
 * other client as a `duplicate` and be dropped, and the pod would never see the
 * new player arrive. Every transition here that changes the table advances the
 * cursor, and only when it actually changed something.
 *
 * ## Two things this deliberately does NOT do
 *
 * **No GC.** `collectGC` reaps a room whose `clients.size` is 0, and for a
 * forty-five-minute draft that is every room the instant a network blip lands
 * on the last connected player — the reservation exists precisely because an
 * empty client map is not an empty pod. So rooms live for the life of the
 * process, which is a slow leak and a much smaller one than destroying a game
 * in progress. Persistence (P6, `@wolffm/rooms-server/store`) is where this gets a
 * real answer. Turning it on is the operator's decision, not this file's.
 *
 * `RoomRegistry.onRoomDelete` IS wired, though, and deliberately before there
 * is anything to delete: a room may own a pending grace key on the SHARED
 * tracker — which cannot be `dispose()`d wholesale (that would drop the
 * lobby's presence too) — so the drain forgets only this room's own seated
 * participants' keys. Registering it on the registry means a future admin
 * close, a game-over reap or GC being switched on is covered by construction
 * rather than by somebody remembering. Callbacks run BEFORE the room leaves
 * the map, so the room is still resolvable inside one.
 *
 * **No bot backfill on a drop.** `unseatParticipant` empties the seat rather
 * than handing it to a bot, so its packs keep queueing in front of it and the
 * pod waits on that pile for the drafter to come back. That is what a held seat MEANS; padding it with
 * a bot would pick their cards for them while they reconnect. In a pod (a room's draft, `drafters`
 * non-empty) the hold running out gives nothing away either: only the pod's own drafters are ever
 * seated (`joinDraftRoom`), so the seat is the absent drafter's for as long as the draft runs (the
 * operator, 2026-11-28: absence never costs a tournament seat). Only their being out of the event
 * (left on their own word, or disqualified) hands the seat to the draft bot (`socket.ts`'s `goneSeats`);
 * a pick timer the leader turned on is the one clock an absent drafter's seat still runs on.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
	clientByParticipant,
	joinRoom,
	leaveRoom,
	PresenceTracker,
	RoomRegistry,
	type ClientMeta,
	type CoreRoomState,
} from '@wolffm/rooms-server';
import {
	clearReservation,
	occupantOf,
	seatOf,
	seatParticipant,
	unseatParticipant,
	type ParticipantId,
	type SeatId,
	type SeatTable,
} from '@wolffm/rooms-protocol';
import {
	botSeatAcross,
	createDraft,
	deal,
	formatFor,
	formatRoundsOf,
	fromLockstep,
	withDraftDefaults,
	dealSpares,
	isBotSeat,
	spectatorView,
	viewFor,
	watcherView,
	type BotSeat,
	type DraftState,
	type HumanSeat,
	type LockstepState,
	planPool,
	type RealisticPacks,
} from '@hadoku/draft';
import { cursorOf, sourceLabel, type CubeMeta, type DraftCard, type DraftPlan, type DraftView, type PoolSource, type RulesetDraft, type WireCursor } from '@hadoku/shared';
import {
	applySnapshot,
	decodeSnapshot,
	snapshotRoom,
	SnapshotUnreadableError,
	type RestoreContext,
	type RoomCodec,
	type RoomSnapshot,
} from '@wolffm/rooms-server/store';

import { participantHandle } from '@hadoku/game-server/room/identity';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { snapshotWriter, type SnapshotWriter } from '@hadoku/game-server/persist/snapshot-writer';
import { OffLoopRoomStore } from '@hadoku/game-server/room/off-loop-store';
import { namesAny, renameIds } from '@hadoku/game-server/erase/anonymise';
import type { MergedAccounts } from '@hadoku/game-server/erase/index';

/** The hosting app's room state: one draft. */
export interface DraftApp {
	/**
	 * Null only for the one statement between `RoomRegistry.seed` returning and
	 * `open` filling it in. The registry's `createApp` callback is handed a
	 * timestamp and nothing else — not the room id — so the draft cannot be
	 * built there, even though the seat table now can be.
	 */
	state: DraftState | null;
	/** How long a disconnected participant keeps their seat before it is vacated. */
	disconnectGraceMs: number;
	/** Called after a deferred vacate changed the table, so it can be broadcast. */
	onDeferredChange: (room: DraftRoom) => void;
	/**
	 * The ONE shared tracker (`options.presence`) this room's seat grace runs
	 * on — a reference, never an instance this room owns. See the module
	 * header.
	 */
	presence: PresenceTracker<string>;
	/**
	 * Each drafter's last saved build, `.dck` text. A participant absent from
	 * this map has never saved one — `GET …/mine` then answers `deck: null` and
	 * the deck editor falls back to the drafted pool as-is. Keyed by
	 * `ParticipantId`, same as `builtDecks`'s only reader, `drafts.ts`.
	 */
	builtDecks: Record<ParticipantId, string>;
	/**
	 * What each drafter has done to the deck this pod made them on the Decks
	 * page (`http/decks.ts`): a name of their own, or deleted. Absent is the
	 * default — named after the cube, listed. The deck itself is
	 * `builtDecks` and the pool above; this is only how it is shown.
	 */
	deckMeta: Record<ParticipantId, DeckMeta>;
	/**
	 * Write this pod to disk now. A no-op when persistence is off (`storeDir:
	 * null`) or before `open()` has filled in `state`. Stashed on the app
	 * rather than threaded as a parameter because every mutator that needs it
	 * — `joinDraftRoom`, `releaseSeat`, `leaveDraftRoom`, `saveBuiltDeck` — is a
	 * bare function taking a `DraftRoom`, the same shape `onDeferredChange`
	 * already uses for the same reason.
	 */
	persist: (room: DraftRoom) => void;
	/**
	 * The draft rope: each seat's deadline on the pick in front of it, set by
	 * `room/socket.ts` when the room has a pick timer and read here into that
	 * seat's view. In memory only — a restored pod starts every pick's time
	 * afresh rather than timing a seat out for the minutes the server was down.
	 */
	rope: Map<SeatId, PickDeadline>;
	/** The timer that tells the pod its earliest hold ran out (`armHoldExpiry`); null with no hold on the table. */
	holdTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * One seat's deadline: on which pick (`key`), when it runs out, and how long it
 * was given; `lean` is the card the seat last pointed at in this pick (the
 * client's `lean`), which the timeout takes if it is still in the pack.
 */
interface PickDeadline {
	key: string;
	endsAt: number;
	totalMs: number;
	lean?: string;
}

interface DeckMeta {
	name?: string;
	deleted?: true;
}

/** The hosting app's per-connection state. */
export interface DraftClient {
	/** The edge tier this connection was admitted at. Diagnostic; never emitted. */
	tier: string;
	/**
	 * The seat this connection asked to watch (`watch`), or null for the
	 * default. Read only while the person holds no seat (`viewForClient`).
	 */
	watching: SeatId | null;
}

export type DraftRoom = CoreRoomState<DraftApp, DraftClient>;

interface DraftParams {
	seatCount: number;
	/** The ordinary draft's pack size: every round of a pod no format of its room's ruleset holds. */
	packSize: number;
	/** How long a dropped drafter's seat is held against other people. */
	reservationTtlMs: number;
	/**
	 * How long a disconnected drafter stays SEATED before the seat is vacated
	 * and the hold starts. 0 vacates on the close. See the module header.
	 */
	disconnectGraceMs: number;
}

/**
 * A standard pod: eight seats, three fifteen-card packs, a two-minute hold.
 *
 * **Eight seats, always.** A draft room does not choose its seat count and
 * nothing in the UI offers one (wave 23): the room has however many humans
 * readied, the pod has eight seats, and the seats nobody claimed are bots. That
 * reconciliation is `createDraft(… humans: [])` plus eviction on connect — see
 * `build` below — so a room of one and a room of eight are the same code path.
 */
export const DEFAULT_PARAMS: DraftParams = {
	seatCount: 8,
	packSize: 15,
	reservationTtlMs: holdMs(process.env.CARDTABLE_DRAFT_HOLD_MS),
	disconnectGraceMs: 0,
};

/** Two minutes, or `CARDTABLE_DRAFT_HOLD_MS` when it is a positive whole number: an e2e's shorter hold. */
function holdMs(raw: string | undefined): number {
	const ms = Number(raw);
	return raw !== undefined && Number.isSafeInteger(ms) && ms > 0 ? ms : 120_000;
}

/**
 * The shortlist file stem `build-pool --out-dir=` gave MTGO Vintage Cube
 * 2025-12 (`games/magic/packages/carddata/src/cli/build-pool.ts`'s `slug()`) — the
 * `CubeSummary.id`/`PoolSource.cubeId` this server knows it by.
 */
export const DEFAULT_CUBE_ID = 'mtgo-vintage-cube-2025-04';

/**
 * Settled, 2026-10-21: a new draft room's plan before its leader ever picks one — "the Vintage Cube 2025-12
 * three times". Amended 2026-10-22 by the operator to 2025-04, the newest Vintage Cube whose 540 cards all
 * resolve: 2025-12 dealt 534, its six Through the Omenpaths cards having no text (ledger, "Six MTGO Vintage
 * Cube 2025-12 cards never reach a pool").
 */
export const DEFAULT_PLAN: DraftPlan = {
	rounds: [
		{ kind: 'cube', cubeId: DEFAULT_CUBE_ID },
		{ kind: 'cube', cubeId: DEFAULT_CUBE_ID },
		{ kind: 'cube', cubeId: DEFAULT_CUBE_ID },
	],
};

/**
 * What a room needs to turn a `PoolSource` into cards and a name — the
 * server's one answer to "where do a pod's packs come from", now that it is
 * per room rather than the single file `index.ts` used to load at boot.
 *
 * `index.ts` wires this: today (steps 1-5, before C's `CubeStore` lands) from
 * the shortlist files directly; `createCubeStore`'s `cards`/`list` answer the
 * same two questions once step 6 swaps it in.
 */
export interface PoolSourceResolver {
	/** Every card a source holds — handed straight to `@hadoku/draft`'s `deal()`. */
	cards(src: PoolSource): readonly DraftCard[];
	/** Its bare name — a cube's or a set's own, without a set's style: `PodView.roundNames`, and `CubeMeta.name` once labelled (`sourceLabel`). */
	name(src: PoolSource): string;
}

interface DraftRoomsOptions {
	resolver: PoolSourceResolver;
	/** A new room's plan before its leader ever picks one — Settled: Vintage Cube 2025-04 × 3 (2025-12 until 2026-10-22: six of its cards had no text). */
	defaultPlan: DraftPlan;
	params?: Partial<DraftParams>;
	/** Injectable so a test can pin the epoch. */
	now?: () => number;
	/**
	 * Told when a deferred vacate (see `disconnectGraceMs`) changed a room's
	 * table, which happens on a timer with no socket event to answer. Without
	 * it the change still advances `seq` and rides the room's next broadcast.
	 */
	onDeferredChange?: (room: DraftRoom) => void;
	/**
	 * Where pods are persisted (P6, `@wolffm/rooms-server/store`'s snapshot format).
	 * `undefined` or `null` — the default — disables persistence outright: pure
	 * in-memory, today's behaviour. `index.ts` opts in explicitly with
	 * `MAGIC_CONFIG.draftsDir`, as it does with `CONFIG.roomsDir`. Defaulting to a real directory instead would make
	 * every OTHER test that builds a `DraftRooms` and does not know this option
	 * exists — `http/tables.test.ts`, `room/socket.test.ts` — start touching
	 * real disk, and possibly colliding on the same `draftId`s this file's own
	 * tests use.
	 */
	storeDir?: string | null;
	/** Where snapshots are written, off the event loop. Default: the process's one writer. */
	writer?: SnapshotWriter;
	/**
	 * The one server-wide presence tracker (`socket.ts`'s
	 * `createSeatPresence`), built by `plugins/rooms.ts` BEFORE this factory
	 * and REQUIRED here, never optional: a draft pod's own seat
	 * grace runs on it. Injected rather than imported, so a test hands this
	 * file its own instance (`createSeatPresence` is exported for exactly
	 * that) instead of reaching for the real one — see `draftPresenceKey`'s
	 * own doc for the key shape and the shared grace.
	 */
	presence: PresenceTracker<string>;
}

export interface DraftRooms {
	readonly params: DraftParams;
	/**
	 * Get or create the room for a draft. Creating one deals the whole draft.
	 *
	 * So the CALLER decides when a draft begins, and there is exactly one: the
	 * socket's `join`, which refuses unless the lobby says that room's draft has
	 * been started (`room/socket.ts`'s readiness gate). Calling this for an
	 * arbitrary id is what the deleted "Start a pod" button did.
	 *
	 * `draft` is the room ruleset's draft part (`RoomSettings.ruleset.draft`): a new deal takes its format
	 * by the pod's seat count (`formatFor`), its rounds' sizes and steps (`formatRoundsOf`). Null or absent,
	 * or no format holding the seats: the ordinary draft. An existing room ignores it.
	 */
	open(draftId: string, draft?: RulesetDraft | null): DraftRoom;
	/** The room for a draft that already exists, or undefined. */
	find(draftId: string): DraftRoom | undefined;
	/**
	 * The drafts that name any of `ids`, by the index (PF-9), never by reading every draft: a seat, a seat the
	 * table remembers or holds for one of them, or a build or deck page edit of theirs.
	 */
	naming(ids: ReadonlySet<string>): string[];
	/** The draft in which `owner` saved exactly this build (`.dck` text), by the index; undefined when none did. */
	draftOfBuild(owner: string, text: string): string | undefined;
	/**
	 * The draft `memberId` sits in when a seam knows only the room's id (`room/socket.ts`'s messages, the deck
	 * routes, the drafted-deck check at Ready): their own pod's, in a room that drafts as several pods
	 * (`PodDeal.podOf`), else `draftId` itself.
	 */
	routeFor(draftId: string, memberId: string): string;
	/** `find` of `routeFor`. */
	findFor(draftId: string, memberId: string): DraftRoom | undefined;
	/** The drafts in memory now: every draft until `setUnloadable` lets finished ones go. A reader that needs every draft reads the index (`naming`, `draftOfBuild`). */
	all(): DraftRoom[];
	/**
	 * Forget a room and everything it owns.
	 *
	 * The ONE delete path, and deliberately not reached by a sweep: GC is off
	 * (see the header), so nothing in the running server calls this. It exists
	 * because the registry's `onRoomDelete` drain has to be reachable to be
	 * believable — a cleanup hook that no path can invoke is a hook nobody
	 * knows is broken — and because when GC or an admin close does arrive, it
	 * arrives as a caller rather than as a second cleanup.
	 */
	delete(draftId: string): void;
	/** Resolves once every snapshot written or deleted so far is on disk. */
	flushed(): Promise<void>;
	/**
	 * PF-9's switch: which drafts may leave memory once finished, written and with nobody connected (a pod past
	 * deck building). Null, the default, keeps every draft loaded. An unloaded draft keeps its file and its
	 * index entry; `find` and `open` read it back. Needs persistence: with no `storeDir` nothing unloads.
	 */
	setUnloadable(unloadable: ((draftId: string) => boolean) | null): void;
	/** Unload every loaded draft `setUnloadable` allows; resolves with how many went. */
	unloadIdle(): Promise<number>;
	/** `unloadIdle`, for these drafts only. */
	unloadIdleOf(draftIds: readonly string[]): Promise<number>;
	/**
	 * The members a pod was dealt to, with their names — `joinDraftRoom`'s say in
	 * who sits and what their seat is called. Empty for a draft nobody sat in,
	 * where a `join` from someone holding no seat takes one, evicting a bot. A
	 * pod dealt to the members who sat takes nobody else: the rest of the room
	 * watches (the operator, 2026-10-19: *"a member who never sat is watching"*;
	 * and 2026-10-20, on watching a draft).
	 */
	drafters(draftId: string): readonly HumanSeat[];
	/**
	 * How a new draft is dealt (`room/lobby.ts`'s `podDraft`, wired once by
	 * `http/routes.ts`'s `attachTables`). Unwired, or `null` for a room nobody
	 * sat in: the params' seats, all of them bots named `Bot <seat>`, and the
	 * first humans to connect evict one each.
	 */
	setPodLookup(lookup: (draftId: string) => PodDeal | null): void;
	/** The cube this room's pod is (or will be) dealt from — round 1's source, by name and declared size. `DraftStateMessage.cube`, `MyDeck.cube`'s source. */
	cubeMetaOf(room: DraftRoom): CubeMeta;
	/** A source's bare name — `PodView.roundNames` for a room still in its lobby, no `DraftRoom` built yet. */
	nameOf(src: PoolSource): string;
	/**
	 * A realistic round's pre-fetched, catalog-mapped packs — `[seat][card]`
	 * — stashed here BEFORE this draft is ever `open()`ed (wave 74 §E step 2:
	 * "realistic boosters are fetched before `deal` and passed in, so `deal`
	 * stays synchronous and seeded"). `http/rooms.ts`'s `POST …/start` is the
	 * only caller: it awaits `ForgePools.boosters` for every realistic round
	 * in the plan, maps each card through the catalog, and calls this once
	 * per such round — all BEFORE `lobby.startDraft` ever runs — so that
	 * `open()`, called later and SYNCHRONOUSLY from the first socket `join`
	 * (`room/socket.ts`), never itself awaits Forge.
	 *
	 * Consumed once, by the next `open()` for this draft id, and dropped
	 * immediately after — a restore reads the dealt packs back from the
	 * pod's own snapshot (this module's header, "Persistence"), never from
	 * here, so nothing is retained past the one deal it was fetched for.
	 */
	cacheRealisticRound(draftId: string, round: number, packs: readonly (readonly DraftCard[])[]): void;
	/**
	 * Account erase: the drafter's own build and deck page edits go (`decks`); their seat in each
	 * pod, which the other drafters' pairings and pools hang on, names `to` instead, under that
	 * id's handle (`pods`). Each pod changed is saved, and on disk before the answer.
	 */
	erase(participantId: ParticipantId, ids: ReadonlySet<string>, to: string): Promise<{ decks: number; pods: number }>;
	/**
	 * Account merge: in each pod that does not name the kept account, and whose room (`roomKept`)
	 * has not stayed the merged-away account's, the seat, the drafted pool, the build and the deck
	 * page edits move to the kept account (`decks`: builds moved; `pods`: pods changed). A pod that
	 * names both is the kept account's: it is left, and the erase sweep removes the other's part
	 * in it. Each pod changed is saved, and on disk before the answer.
	 */
	merge(move: MergedAccounts, roomKeptByFrom: (draftId: string) => boolean): Promise<{ decks: number; pods: number }>;
	/**
	 * A testing room's stand-in gave `to` its place in the room (`RoomLobby`'s hand-over): its seat in
	 * this draft, with the pool it has drafted so far, is `to`'s too. Their next join names the seat.
	 */
	handOver(draftId: string, from: string, to: string): void;
}

/**
 * A pod's say in its draft, read off its seats: how many there are, which
 * player drafts from which (their pod seat is their place at the draft table,
 * so it decides who they pass to and receive from), and what the bots in the
 * rest are called, in seat order.
 */
export interface PodDeal {
	seats: number;
	humans: readonly HumanSeat[];
	/** The AI seats as players, in seat order: each persona's name and character. */
	bots: readonly BotSeat[];
	/**
	 * This pod's plan — the room's own `plan` (`room/lobby.ts`'s `podDraft`),
	 * at whatever it was set to when the draft was built. The lobby refuses to
	 * change it once `draftStartedAt` is set, which is before `build()` ever
	 * runs for a brand-new room, so what is read here is frozen by construction
	 * rather than by a second lock.
	 */
	plan: DraftPlan;
	/**
	 * A room that drafts as several pods (`room/lobby.ts`'s `podDraftId`): every drafter's own pod's draft id,
	 * by member id. Absent for a room that drafts as one pod on its own id.
	 */
	podOf?: Readonly<Record<string, string>>;
}

/*
 * ## Persistence: the platform's store for writes, synchronous reads of our own
 *
 * `FileRoomStore`'s reads are ASYNC (`fs/promises`), because it is built for a
 * host whose room creation can afford to await a load. This one cannot:
 * `open`/`find` are called synchronously from `room/socket.ts` on every `join`,
 * and making them `async` would ripple into a file this module does not own.
 * So the snapshot FORMAT and the pure codec functions
 * (`snapshotRoom`/`decodeSnapshot`/`applySnapshot`) come from
 * `@wolffm/rooms-server/store`, the files and the writes from the platform's
 * `OffLoopRoomStore` (its `fileOf`: base64url filenames so a `draftId` cannot
 * escape the directory; its `saveSync`/`removeSync` through the process's
 * `SnapshotWriter`: temp file, fsync, rename, off the event loop, so a stalled
 * disk never stops the server), and only the boot-time list, read and
 * quarantine are this file's own synchronous `node:fs` calls, over the store's
 * own paths. `persist` queues and returns; reads happen at boot only, which is
 * what makes that safe.
 *
 * Restoring is EAGER, at the end of this function: every snapshot in
 * `storeDir` is read and indexed before this function returns, with no `await`
 * anywhere in this file. The index (PF-9: each draft's names and builds) is
 * what the readers that need every draft use (`naming`, `draftOfBuild`, the
 * Decks page, the account erase and merge), so a finished pod past deck
 * building can leave memory (`setUnloadable`, `unload`) and keep answering:
 * `find` and `open` read it back from its file, synchronously.
 *
 * Write-through happens on every mutation this file can see: the end of every
 * mutator it owns (`open`'s initial deal, `joinDraftRoom`, `releaseSeat`,
 * `leaveDraftRoom`, the deferred vacate, `saveBuiltDeck`, via `room.app.persist`),
 * PLUS every assignment to `room.app.state` — including the one this file does
 * not make itself: `room/socket.ts` advances a pick with `room.app.state =
 * advanced.state` directly (its own header explains why — one envelope per
 * pick, bots included). `makeDraftApp` makes `state` an accessor rather than a
 * plain field so that assignment persists too, without `socket.ts` having to
 * know persistence exists. Without it, the pick that COMPLETES a pod — often
 * the last state change before nothing else ever touches the room again — was
 * exactly the one mutation never written to disk.
 */

function readSnapshotSync(store: OffLoopRoomStore, draftId: string): RoomSnapshot | null {
	const path = store.fileOf(draftId);
	if (!existsSync(path)) return null;
	return JSON.parse(readFileSync(path, 'utf8')) as RoomSnapshot;
}

/** Every draft id the store's directory holds a snapshot for (`OffLoopRoomStore.fileOf`'s names), for the eager restore. */
function listSnapshotIdsSync(store: OffLoopRoomStore): string[] {
	return readdirSync(store.dir)
		.filter((name) => name.endsWith('.json') && !name.includes('.tmp'))
		.map((name) => Buffer.from(name.slice(0, -'.json'.length), 'base64url').toString('utf8'));
}

/** Set a record this build could not decode aside, intact, where `FileRoomStore.quarantine` would — §4.5, but synchronously. */
function quarantineSnapshotSync(store: OffLoopRoomStore, draftId: string, reason: string): void {
	const source = store.fileOf(draftId);
	if (!existsSync(source)) return;
	mkdirSync(store.quarantineDir, { recursive: true });
	const name = `${basename(source, '.json')}.${Date.now()}.json`;
	renameSync(source, join(store.quarantineDir, name));
	writeFileSync(join(store.quarantineDir, `${name}.reason.txt`), `${reason}\n`, 'utf8');
}

const logDraft = jsonLogger('cardtable-draft');

/**
 * One server-wide `PresenceTracker<string>` (`socket.ts`'s
 * `createSeatPresence`) carries every participant this server tracks —
 * draft seats included — room-scoped by this composite key, so two
 * different pods' same participant never collide, the same shape bomberman
 * used for its own rooms. The LOBBY side keeps the bare participant id
 * (`releaseAbandonedSeats(pid)` is person-wide, not per-room), which is
 * exactly what makes a key need the NUL: a draft key can never collide with
 * a bare one, since a `ParticipantId` never contains one.
 */
export function draftPresenceKey(draftRoomId: string, participantId: ParticipantId): string {
	return `${draftRoomId}\0${participantId}`;
}

/** The inverse of {@link draftPresenceKey}. Null for anything that is not a draft key — a bare lobby
 *  participant id, most often — which is how both the pod listener here and the lobby's own (`socket.ts`)
 *  tell which half of the one shared tracker's traffic is theirs. */
export function parseDraftPresenceKey(key: string): { draftRoomId: string; participantId: ParticipantId } | null {
	const at = key.indexOf('\0');
	if (at < 0) return null;
	return { draftRoomId: key.slice(0, at), participantId: key.slice(at + 1) };
}

/** What persists for one pod. Everything else on `DraftApp` is config echoed back in (`disconnectGraceMs`) or reconstructed fresh (`onDeferredChange`, `presence`, `persist`) — never read off disk. */
/** The human seats of a draft, by the participant in each. */
function humanSeatsOf(state: DraftState): Array<{ seat: number; participantId: string }> {
	return state.table.seats.flatMap((s) => (s.occupant?.kind === 'human' ? [{ seat: s.id, participantId: s.occupant.participantId }] : []));
}

/**
 * The state as a pod file keeps it: a human seat's name and character are left out (hadoku_site
 * IDENTITY_MODEL R12, cardtable#25). The seat itself names its drafter by participant id; a bot's
 * name and face are the room's own persona, so they stay.
 */
function withoutPeople(state: DraftState): DraftState {
	const displayNames = { ...state.displayNames };
	const avatarIds = { ...state.avatarIds };
	for (const { seat } of humanSeatsOf(state)) {
		delete displayNames[seat];
		delete avatarIds[seat];
	}
	return { ...state, displayNames, avatarIds };
}

/** A restored draft's human seats, named by their handle until each drafter's next join. */
function unnamedPeople(state: DraftState): DraftState {
	const displayNames = { ...state.displayNames };
	const avatarIds = { ...state.avatarIds };
	for (const { seat, participantId } of humanSeatsOf(state)) {
		displayNames[seat] = participantHandle(participantId);
		delete avatarIds[seat];
	}
	return { ...state, displayNames, avatarIds };
}

interface PersistedDraftApp {
	state: DraftState | null;
	builtDecks: Record<ParticipantId, string>;
	deckMeta?: Record<ParticipantId, DeckMeta>;
}

type PersistedFields = Required<Pick<PersistedDraftApp, 'state' | 'builtDecks' | 'deckMeta'>>;

/**
 * What a reader that needs every draft knows of one without its state (PF-9): `DraftRooms.naming`,
 * `draftOfBuild`, the Decks page, the account erase and merge. Kept for every draft on every write.
 */
interface DraftIndexEntry {
	/** Every participant id the pod names: its seats, the ids its table remembers or holds a seat for, and the owners of its builds and deck page edits. */
	names: ReadonlySet<string>;
	/** Each drafter's last saved build: the app's own record, shared, not a copy. */
	builds: Readonly<Record<ParticipantId, string>>;
}

function indexEntryOf(room: DraftRoom): DraftIndexEntry {
	const table = room.seats;
	const names = new Set<string>([
		...Object.keys(table.remembered),
		...Object.values(table.reservations).map((held) => held.participantId),
		...Object.keys(room.app.builtDecks),
		...Object.keys(room.app.deckMeta),
	]);
	for (const seat of table.seats) if (seat.occupant?.kind === 'human') names.add(seat.occupant.participantId);
	return { names, builds: room.app.builtDecks };
}

export function createDraftRooms(options: DraftRoomsOptions): DraftRooms {
	const params: DraftParams = { ...DEFAULT_PARAMS, ...options.params };
	const now = options.now ?? Date.now;
	const onDeferredChange = options.onDeferredChange ?? (() => undefined);
	const writer = options.writer ?? snapshotWriter();
	// The platform's own file per room (base64url of the id, so a join payload never names a path) and its writer.
	const store = options.storeDir === undefined || options.storeDir === null ? null : new OffLoopRoomStore(options.storeDir, { writer });
	let podLookup: (draftId: string) => PodDeal | null = () => null;
	/** `cacheRealisticRound`'s own stash — see `DraftRooms.cacheRealisticRound`'s doc. */
	const realisticByDraft = new Map<string, Map<number, readonly (readonly DraftCard[])[]>>();

	/** Every draft's names and builds (`DraftIndexEntry`), by draft id. */
	const index = new Map<string, DraftIndexEntry>();
	/** Writes per draft id: an unload that a write overtook while it waited for the disk leaves the room loaded. */
	const writes = new Map<string, number>();

	/** Write-through, and the index kept. A no-op before `open()` has dealt the draft; the disk half, while persistence is off. */
	function persistRoom(room: DraftRoom): void {
		if (room.app.state === null) return;
		index.set(room.roomId, indexEntryOf(room));
		writes.set(room.roomId, (writes.get(room.roomId) ?? 0) + 1);
		if (store !== null) store.saveSync(snapshotRoom(room, codec));
	}

	/** The rooms a sweep for `ids` touches: the drafts the index says name them, and any loaded room one of them is connected to. */
	function roomsNaming(ids: ReadonlySet<string>): DraftRoom[] {
		const found = new Set(naming(ids));
		for (const room of registry.all()) if ([...room.clientNames.keys()].some((id) => ids.has(id))) found.add(room.roomId);
		return [...found].flatMap((id) => find(id) ?? []);
	}

	function naming(ids: ReadonlySet<string>): string[] {
		const out: string[] = [];
		for (const [draftId, entry] of index) if ([...ids].some((id) => entry.names.has(id))) out.push(draftId);
		return out;
	}

	/**
	 * Which room a `DraftApp` belongs to — needed only by `state`'s SETTER
	 * below, which `room/socket.ts` reaches through an assignment
	 * (`room.app.state = advanced.state`), not through any function this file
	 * owns. Bound once, right after the app is attached to its room (`open`,
	 * and the restore loop after `applySnapshot` replaces `room.app`
	 * entirely) — never read before then, since nothing assigns `state`
	 * before that point either.
	 */
	const roomOf = new WeakMap<DraftApp, DraftRoom>();

	/**
	 * Build a `DraftApp`. `state` is an ACCESSOR, not a plain field: picking a
	 * card is `room.app.state = advanced.state` in `room/socket.ts` (that
	 * file's own header explains why — one envelope per pick, bots included),
	 * a file this module does not edit. A plain field would make that
	 * assignment invisible to persistence, and a pick that completes the pod
	 * — the LAST state change before nothing else may ever touch this room
	 * again — would be the one mutation never written to disk. Routing the
	 * assignment itself through `persistRoom` fixes that without `socket.ts`
	 * having to know persistence exists.
	 */
	function makeDraftApp(initial: PersistedFields): DraftApp {
		let current = initial.state;
		const app: DraftApp = {
			disconnectGraceMs: params.disconnectGraceMs,
			onDeferredChange,
			presence: options.presence,
			builtDecks: initial.builtDecks,
			deckMeta: initial.deckMeta,
			persist: persistRoom,
			rope: new Map(),
			holdTimer: null,
			get state() {
				return current;
			},
			set state(next) {
				current = next;
				const room = roomOf.get(app);
				if (room !== undefined) persistRoom(room);
			},
		};
		return app;
	}

	const codec: RoomCodec<DraftApp, DraftClient> = {
		app: {
			version: 1,
			serialize: (app): PersistedDraftApp => ({ state: app.state === null ? null : withoutPeople(app.state), builtDecks: app.builtDecks, deckMeta: app.deckMeta }),
			deserialize: (raw, _version, ctx): DraftApp => {
				const persisted = raw as PersistedDraftApp;
				return makeDraftApp({
					// A restore is a rebuild: the epoch is stamped fresh so a client
					// holding a pre-restart cursor gets `epoch-change` rather than
					// reading the restored seq as a flood of duplicates. See this
					// module's header and `draftRestore.test.ts`.
					// A snapshot from before seats carried characters has no `avatarIds`;
					// one from before packs queued has a pack per seat (`fromLockstep`).
					// A human seat comes back named by its handle and wearing nothing (`withoutPeople`);
					// the drafter's next join names and dresses it from the room (`joinDraftRoom`).
					state:
						persisted.state === null
							? null
							: unnamedPeople({
									// A snapshot from before cards had draft actions has none of their fields.
									...withDraftDefaults(fromLockstep(persisted.state as DraftState | LockstepState)),
									avatarIds: (persisted.state as Partial<DraftState>).avatarIds ?? {},
									epoch: ctx.restoreId,
								}),
					builtDecks: persisted.builtDecks ?? {},
					deckMeta: persisted.deckMeta ?? {},
				});
			},
		},
	};

	const registry = new RoomRegistry<DraftApp, DraftClient>(() => makeDraftApp({ state: null, builtDecks: {}, deckMeta: {} }));

	// The grace ran out with nobody back: exactly what the old per-pod
	// timer's callback did, now the SHARED tracker's own `left` event — one
	// listener for every pod this factory ever opens, not one per room, so
	// it must parse the key and find its own room first. A key that is not
	// ours (the lobby's own bare participant ids, most often) parses to
	// null and is ignored — the module header's "never step on each other's
	// seats".
	options.presence.on((event) => {
		if (event.type !== 'left') return;
		const parsed = parseDraftPresenceKey(event.key);
		if (parsed === null) return;
		const room = registry.get(parsed.draftRoomId);
		if (room === undefined) return;
		if (unseatParticipant(room.seats, parsed.participantId, { hold: true }) === null) return;
		bumpSeq(stateOf(room));
		room.app.persist(room);
		room.app.onDeferredChange(room);
		armHoldExpiry(room);
	});

	// Anything a room owns that outlives the map entry. Today that is a
	// pending grace key on the SHARED tracker; GC is OFF (see the header),
	// so nothing calls this yet — which is the point of registering it here
	// rather than at the one delete path that happens to exist.
	registry.onRoomDelete((roomId) => {
		const room = registry.get(roomId);
		if (room === undefined || room.app.state === null) return;
		if (room.app.holdTimer !== null) clearTimeout(room.app.holdTimer);
		// No events: the room is gone, so nobody is left to tell. Can't
		// `dispose()` the shared tracker (that would drop the lobby's
		// presence too) — forget only THIS room's own seated participants.
		for (const { participantId } of humanSeatsOf(room.app.state)) options.presence.forget(draftPresenceKey(roomId, participantId));
	});

	/** Read one pod back from its file into the registry, and index it; a file this build cannot read is quarantined. */
	function restoreOne(draftId: string): DraftRoom | undefined {
		if (store === null) return undefined;
		const snapshot = readSnapshotSync(store, draftId);
		if (snapshot === null) return undefined;
		const restoredAt = now();
		const ctx: RestoreContext = { roomId: draftId, restoreId: `restore:${draftId}:${restoredAt}`, restoredAt };
		try {
			const decoded = decodeSnapshot(snapshot, codec, ctx);
			const room = registry.seed(draftId, draftId);
			applySnapshot(room, decoded, restoredAt);
			// AFTER `applySnapshot`, which just replaced `room.app` with the
			// object `codec.app.deserialize` built — binding the room BEFORE
			// that swap would point `state`'s setter at the stub `createApp`
			// built and discarded.
			roomOf.set(room.app, room);
			// `applySnapshot` wrote `room.seats` from its OWN decode of the
			// snapshot's `seats` field — a different object than the seat table
			// inside the `DraftState` the same decode just put in `room.app`.
			// `open()` keeps the two aliased from birth (this module's header,
			// "One seat table, not two"); a restore has to restore THAT
			// invariant, not just the data it carries.
			if (room.app.state !== null) room.seats = room.app.state.table;
			if (room.app.state !== null) index.set(draftId, indexEntryOf(room));
			// A hold the snapshot carried still runs out, and the pod is told when it does.
			armHoldExpiry(room);
			logDraft({ evt: 'draft-restored', draftId, seq: room.app.state?.seq ?? 0 });
			return room;
		} catch (err) {
			const reason = err instanceof SnapshotUnreadableError ? `${err.reason}: ${err.message}` : String(err);
			quarantineSnapshotSync(store, draftId, reason);
			index.delete(draftId);
			logDraft({ evt: 'draft-snapshot-quarantined', draftId, reason });
			return undefined;
		}
	}

	// The eager restore. Synchronous and run to completion before this function
	// returns, so every pod is indexed, and live in the registry until an unload
	// takes a finished one out (`unload`) — see this section's header.
	if (store !== null) {
		for (const draftId of listSnapshotIdsSync(store)) {
			if (registry.get(draftId) === undefined) restoreOne(draftId);
		}
	}

	/**
	 * PF-9: which drafts may leave memory (`setUnloadable`); null keeps every draft loaded. An unloaded draft
	 * keeps its file and its index entry, and `find` (or `open`) reads it back.
	 */
	let unloadable: ((draftId: string) => boolean) | null = null;

	/** A draft no one is in that `unloadable` names, finished, its file written: out of memory. How many went. */
	async function unload(draftIds: readonly string[]): Promise<number> {
		const may = unloadable;
		if (store === null || may === null) return 0;
		const idle = (room: DraftRoom | undefined): room is DraftRoom =>
			room !== undefined && room.app.state?.status === 'complete' && room.clients.size === 0 && may(room.roomId);
		const candidates = draftIds.map((id) => registry.get(id)).filter(idle);
		if (candidates.length === 0) return 0;
		const marks = new Map(candidates.map((room) => [room, writes.get(room.roomId) ?? 0]));
		await writer.idle();
		let gone = 0;
		for (const [room, mark] of marks) {
			if (registry.get(room.roomId) !== room || !idle(room) || (writes.get(room.roomId) ?? 0) !== mark) continue;
			registry.delete(room.roomId);
			gone++;
			logDraft({ evt: 'draft-unloaded', draftId: room.roomId });
		}
		return gone;
	}

	/** How long a draft read back by `find` stays before an unload looks at it again. */
	const RELOADED_MS = 60_000;

	/** A draft the index knows and memory does not: read back from its file. */
	function load(draftId: string): DraftRoom | undefined {
		if (!index.has(draftId)) return undefined;
		const room = restoreOne(draftId);
		if (room !== undefined) {
			logDraft({ evt: 'draft-loaded', draftId });
			setTimeout(() => void unload([draftId]), RELOADED_MS).unref();
		}
		return room;
	}

	/** The plan a draft id's pod is set to right now — its own, or the server's default for a room nobody has planned yet. */
	const planFor = (draftId: string): DraftPlan => podLookup(draftId)?.plan ?? options.defaultPlan;

	const build = (draftId: string, draft: RulesetDraft | null): DraftState => {
		const pod = podLookup(draftId);
		const plan = pod?.plan ?? options.defaultPlan;
		// A pod with seats closed deals that many fewer (`room/lobby.ts`'s `podDraft`).
		const seatCount = pod?.seats ?? params.seatCount;
		// The room's format for this many seats: as many rounds as it has packs, each its own size and steps.
		const rounds = formatRoundsOf(plan, formatFor(draft, seatCount), params.packSize);
		// Consumed once: whatever `cacheRealisticRound` stashed for this draft id
		// (the `/start` route's pre-fetch) is read here and dropped, so a second
		// `build()` for the same id (there is none — `open()` is idempotent, see
		// below) could never replay a stale round against a different deal.
		const realistic = realisticByDraft.get(draftId);
		realisticByDraft.delete(draftId);
		const realisticPacks: RealisticPacks | undefined = realistic === undefined ? undefined : (round) => realistic.get(round);
		return createDraft({
			draftId,
			// A new INCARNATION every time a draft is built, so a client holding
			// state from the process that died before this one is told the draft
			// it knows no longer exists rather than being left to compare
			// sequence numbers across two different shuffles.
			epoch: `${draftId}:${now()}`,
			// The id IS the seed: the same pod id deals the same draft, which is
			// what makes a bug report reproducible and a restore possible — for
			// BOTH `deal()` and `createDraft` itself, which is what keeps the two
			// in step without threading a second seed through.
			seed: draftId,
			packs: deal(plan, options.resolver.cards, draftId, seatCount, rounds, realisticPacks),
			// What the same deal leaves unopened, for a card that adds a booster to the draft.
			...dealSpares(plan, options.resolver.cards, draftId, seatCount, rounds, realisticPacks),
			seatCount,
			packCount: rounds.length,
			packSize: params.packSize,
			rounds,
			humans: pod?.humans ?? [],
			bots: pod?.bots ?? [],
			reservationTtlMs: params.reservationTtlMs,
		});
	};

	const find = (draftId: string): DraftRoom | undefined => {
		const room = registry.get(draftId) ?? load(draftId);
		return room?.app.state === null ? undefined : room;
	};
	const routeFor = (draftId: string, memberId: string): string => podLookup(draftId)?.podOf?.[memberId] ?? draftId;

	return {
		params,
		open(draftId, draft = null) {
			// Idempotent: an existing room is returned untouched, and in
			// particular its draft is NOT re-dealt. `seed` would do the same,
			// but asking first is what lets the draft be built BEFORE the room
			// exists — which is what makes the seat table single-sourced.
			const existing = registry.get(draftId) ?? load(draftId);
			if (existing !== undefined) return existing;

			const state = build(draftId, draft);
			// The seat-table FACTORY. `room.seats` IS `state.table` from the
			// moment the room exists; nothing ever assigns to the field. See
			// this module's header.
			const room = registry.seed(draftId, draftId, () => state.table);
			roomOf.set(room.app, room);
			// Triggers `state`'s setter, which persists — so a pod that is dealt
			// and then crashes before anyone picks still comes back with the
			// right seats and the right packs, not a re-deal.
			room.app.state = state;
			return room;
		},
		find,
		naming,
		draftOfBuild(owner, text) {
			for (const [draftId, entry] of index) if (entry.builds[owner] === text) return draftId;
			return undefined;
		},
		routeFor,
		findFor: (draftId, memberId) => find(routeFor(draftId, memberId)),
		all: () => registry.all().filter((r) => r.app.state !== null),
		delete: (draftId) => {
			registry.delete(draftId);
			index.delete(draftId);
			writes.delete(draftId);
			// `delete` is unreachable in production today (this module's header,
			// "No GC") — this exists so the on-disk half is not left behind the
			// one time something does call it. §4.6: both halves, always together.
			store?.removeSync(draftId);
		},
		flushed: () => writer.idle(),
		setUnloadable(may) {
			unloadable = may;
		},
		unloadIdle: () => unload(registry.all().map((room) => room.roomId)),
		unloadIdleOf: (draftIds) => unload(draftIds),
		drafters(draftId) {
			return podLookup(draftId)?.humans ?? [];
		},
		setPodLookup(lookup) {
			podLookup = lookup;
		},
		cubeMetaOf(room) {
			const src = planFor(room.roomId).rounds[0] as PoolSource;
			const size = planPool(planFor(room.roomId), options.resolver.cards, src).length;
			// `CubeMeta.size` (`@hadoku/shared`'s `CubeMetaSchema`) is
			// `z.number().int().positive()` — a 0 here fails the WHOLE
			// `state` message's schema parse on the browser, which never
			// recovers (the production incident this guards: a realistic
			// round's resolver answered `[]`, since its packs come from
			// `cacheRealisticRound`, never a shared pool). Whatever the
			// resolver answers, the wire never sees a non-positive size: a
			// pod's seats × pack size is still an honest, always-positive
			// stand-in for "how big is this source" when the resolver has
			// nothing better.
			return { name: sourceLabel(src, options.resolver.name(src)), size: size > 0 ? size : params.seatCount * params.packSize };
		},
		nameOf(src) {
			return options.resolver.name(src);
		},
		async erase(participantId, ids, to) {
			let decks = 0;
			let pods = 0;
			for (const room of roomsNaming(new Set([...ids, participantId]))) {
				const app = room.app;
				const hadDeck = participantId in app.builtDecks || participantId in app.deckMeta;
				delete app.builtDecks[participantId];
				delete app.deckMeta[participantId];
				// No events: this is us removing the person, not a timeout deciding it.
				app.presence.forget(draftPresenceKey(room.roomId, participantId));
				const named = room.clientNames.delete(participantId);
				const replaced = reseat(room, ids, to);
				if (hadDeck) decks++;
				if (!hadDeck && !named && replaced === 0) continue;
				pods++;
				app.persist(room);
			}
			await writer.idle();
			return { decks, pods };
		},
		async merge(move, roomKeptByFrom) {
			let decks = 0;
			let pods = 0;
			for (const room of roomsNaming(new Set(move.renames.keys()))) {
				const app = room.app;
				// The draft and the seats, as `reseat` walks them; the builds are keyed by the same ids.
				if (namesAny([room.seats, app.state, app.builtDecks, app.deckMeta, room.clientNames], move.into.ids)) continue;
				if (roomKeptByFrom(room.roomId)) continue;
				const from = move.from.participantId;
				const hadDeck = from in app.builtDecks || from in app.deckMeta;
				const renamed = reseatAs(room, move.renames) + renameIds([app.builtDecks, app.deckMeta, room.clientNames], move.renames);
				if (renamed === 0) continue;
				app.presence.forget(draftPresenceKey(room.roomId, from));
				if (hadDeck) decks++;
				pods++;
				app.persist(room);
			}
			await writer.idle();
			return { decks, pods };
		},
		handOver(draftId, from, to) {
			const room = find(draftId);
			if (room !== undefined && reseat(room, new Set([from]), to) > 0) room.app.persist(room);
		},
		cacheRealisticRound(draftId, round, packs) {
			let byRound = realisticByDraft.get(draftId);
			if (byRound === undefined) {
				byRound = new Map();
				realisticByDraft.set(draftId, byRound);
			}
			byRound.set(round, packs);
		},
	};
}

/**
 * `to` holds every seat `ids` held in the pod, under its handle until a join names it. How many ids
 * were replaced; the caller saves the pod.
 */
function reseat(room: DraftRoom, ids: ReadonlySet<string>, to: string): number {
	return reseatAs(room, new Map([...ids].map((id) => [id, to])));
}

/** `reseat`, each id to its own new id (`renames`: old → new), as an account merge moves a person. */
function reseatAs(room: DraftRoom, renames: ReadonlyMap<string, string>): number {
	const app = room.app;
	const seats = app.state === null ? [] : humanSeatsOf(app.state).flatMap((s) => {
		const to = renames.get(s.participantId);
		return to === undefined ? [] : [{ seat: s.seat, to }];
	});
	const replaced = renameIds(room.seats, renames) + (app.state === null ? 0 : renameIds(app.state, renames));
	if (app.state !== null && seats.length > 0) {
		const displayNames = { ...app.state.displayNames };
		for (const { seat, to } of seats) displayNames[seat] = participantHandle(to as ParticipantId);
		app.state = { ...app.state, displayNames };
	}
	return replaced;
}

/** The draft in a room. Absent is an invariant violation, not a case. */
export function stateOf(room: DraftRoom): DraftState {
	const state = room.app.state;
	if (state === null) {
		throw new Error(`room ${room.roomId} was seeded without a draft — openDraftRoom was skipped`);
	}
	return state;
}

/** The cursor everything in this room is stamped with right now. */
export function cursorFor(room: DraftRoom): WireCursor {
	return cursorOf(spectatorView(stateOf(room)));
}

/**
 * The payload for one participant, and nothing else.
 *
 * Seated → their own pack and pool. Unseated but a finished pod's drafter →
 * the seat they drafted, still (see `completedSeatOf`). Neither → the
 * spectator arm, which has no card fields at all. This is the function
 * `emitPerRecipient` is handed; there is deliberately no variant that returns
 * "the view" without a recipient.
 */
export function viewForParticipant(room: DraftRoom, participantId: ParticipantId): DraftView {
	const state = stateOf(room);
	const seat = seatOf(room.seats, participantId) ?? finishedSeatOf(state, room.seats, participantId);
	return seat === null ? spectatorView(state) : viewFor(state, seat);
}

/**
 * The payload for one CONNECTION — `viewForParticipant`, except that a person
 * holding no seat watches one: the seat they asked for, or else the table's
 * first human drafter, or its first seat (the operator, 2026-10-20, on draft
 * spectating: one drafter's pack and picks, read-only). A drafter is never
 * sent anything but their own seat. The socket's emits use this; the HTTP
 * routes keep `viewForParticipant`, which is seat or nothing.
 */
export function viewForClient(room: DraftRoom, client: ClientMeta<DraftClient>, now: number = Date.now()): DraftView {
	const view = viewForParticipant(room, client.participantId);
	if (view.viewer.kind === 'seat') return withRope(room, view, now);
	const state = stateOf(room);
	const watched = watchedSeat(state, client.app.watching);
	return watched === null ? view : withRope(room, watcherView(state, watched), now);
}

/** The viewed seat's rope, as a duration from `now` (`PickTimerViewSchema`): the seat and whoever watches it see the same one. */
function withRope(room: DraftRoom, view: DraftView, now: number): DraftView {
	if (view.viewer.kind === 'spectator') return view;
	const deadline = room.app.rope.get(view.viewer.seatId);
	if (deadline === undefined) return view;
	return { ...view, viewer: { ...view.viewer, timer: { totalMs: deadline.totalMs, msLeft: Math.max(0, deadline.endsAt - now) } } };
}

function watchedSeat(state: DraftState, wanted: SeatId | null): SeatId | null {
	if (wanted !== null && wanted < state.seatCount) return wanted;
	if (state.seatCount === 0) return null;
	const human = state.table.seats.findIndex((s, i) => i < state.seatCount && s.occupant?.kind === 'human');
	return human === -1 ? 0 : human;
}

/**
 * The seat of the bot that drafted across the table from this participant (or,
 * with no bot there, the first bot seat): its pool is what the AI plays at a
 * pod table (`botDeck.ts`). Null when the participant drafted no seat here, or
 * no seat was a bot.
 */
export function botSeatAcrossFrom(room: DraftRoom, participantId: ParticipantId): number | null {
	const state = stateOf(room);
	const seat = seatOf(room.seats, participantId) ?? finishedSeatOf(state, room.seats, participantId);
	return seat === null ? null : botSeatAcross(seat, state.seatCount, (s) => isBotSeat(state, s));
}

/**
 * What the cards a seat drafted noted for the match, card name to notes
 * (`DraftState.notes`): the seat's deck carries them to Forge as its
 * `DraftNotes`.
 */
export function notesAt(room: DraftRoom, seat: number): Record<string, string[]> {
	return stateOf(room).notes[seat] ?? {};
}

/** The notes of the seat this participant drafts from, by `viewForParticipant`'s own resolution; none for a person with no seat. */
export function notesForParticipant(room: DraftRoom, participantId: ParticipantId): Record<string, string[]> {
	const state = stateOf(room);
	const seat = seatOf(room.seats, participantId) ?? finishedSeatOf(state, room.seats, participantId);
	return seat === null ? {} : notesAt(room, seat);
}

/**
 * The pool the bot at draft seat `seat` drafted: what it plays as a draft pod's Swiss entrant, built the
 * same way the AI's deck is built against a solo drafter (`botDeck.ts`'s `botDeckText`). Null when no
 * bot drafted there.
 */
export function botPoolAt(room: DraftRoom, seat: number): DraftCard[] | null {
	const state = stateOf(room);
	return seat >= 0 && seat < state.seatCount && isBotSeat(state, seat) ? [...state.pools[seat]!] : null;
}

/**
 * The seat this participant drafted, once its picks are all made — even though
 * they may no longer hold it: left, the 120 s hold ran out, or the process
 * restarted since. A finished seat's pool cannot change, so its drafter owns
 * it for good.
 *
 * That holds before the whole pod is done, too: a finished draft goes straight
 * to the deck builder, which leaves the pod while the other humans may still
 * be making their last pick. Mid-draft it yields to anyone who now sits in
 * that seat, and an unseated participant whose seat is NOT finished is still a
 * spectator.
 *
 * `table.remembered` is `@wolffm/rooms-protocol`'s own durable record of "the
 * seat this participant last held" (`seats.ts`'s header: "Outlives their
 * departure so a returning participant reclaims their old place"). Nothing in
 * this file ever clears it, so it already survives a leave, the hold expiring,
 * AND a restart (it travels inside `room.seats`, which `@wolffm/rooms-server/store`'s
 * generic snapshot already carries verbatim) — this function is the one place
 * that reads it for a participant who is NOT currently seated. A seat nobody
 * ever sat in — a bot's — has no participant pointing at it here, so it stays
 * unowned by construction rather than by a check.
 */
function finishedSeatOf(state: DraftState, table: SeatTable, participantId: ParticipantId): SeatId | null {
	const seat = table.remembered[participantId];
	if (seat === undefined) return null;
	if (state.status === 'complete') return seat;
	const finished = (state.pools[seat]?.length ?? 0) >= state.packCount * state.packSize;
	return finished && occupantOf(table, seat) === null ? seat : null;
}

/** Advance the stream. Called when something changed that a payload shows. */
function bumpSeq(state: DraftState): void {
	state.seq += 1;
}

export interface JoinOutcome {
	client: ClientMeta<DraftClient>;
	/** Where they ended up, or null when the pod is full of people. */
	seat: SeatId | null;
	/** Whether the seat table changed — i.e. whether the cursor advanced. */
	changed: boolean;
}

/**
 * Seat a connection.
 *
 * `joinRoom` registers the client AND calls `seatParticipant` itself, so this
 * adds what the package cannot know: the display name, and whether anything
 * moved. A re-join from a participant who is already seated is idempotent all
 * the way down — `seatParticipant` returns the seat they are in — so a
 * reconnect does not renumber the table.
 *
 * A pod's drafter is called by their name in the pod, whenever they sit: a
 * seat reclaimed after a restart was renamed to the participant handle, and
 * the pod lost every name (the operator, 2026-10-20: *"our names died?"*). A
 * seat already wearing the handle takes the name on the next join.
 */
export function joinDraftRoom(
	room: DraftRoom,
	clientId: string,
	participantId: ParticipantId,
	tier: string,
	drafters: readonly HumanSeat[] = [],
): JoinOutcome {
	const state = stateOf(room);
	// Back inside the grace: they never left the seat, so there is nothing to
	// vacate and — because the seat is still theirs — nothing changes below.
	cancelVacate(room, participantId);
	const before = seatOf(room.seats, participantId);
	const drafter = drafters.find((h) => h.participantId === participantId);
	// A pod's seats are its drafters' for the whole draft, however long they are away (the operator,
	// 2026-11-28): anyone else watches, and so does a drafter who is out (left, or disqualified) — the
	// draft bot has their seat. A drafter is seated where the pod dealt them, even when the table no
	// longer remembers them there.
	if (drafters.length > 0 && drafter === undefined) {
		const changed = before !== null && releaseSeat(room, participantId as ParticipantId, false);
		return { client: watchRoom(room, clientId, participantId, tier), seat: null, changed };
	}
	if (drafter?.seat !== undefined && room.seats.remembered[participantId] === undefined) room.seats.remembered[participantId] = drafter.seat;
	const client = joinRoom<DraftApp, DraftClient>(room, clientId, clientId, participantId, () => ({
		tier,
		watching: null,
	}));
	// Arms `presence` for THIS seat, so a later disconnect is tracked (the
	// module header). Gated the same way the grace branch in `leaveDraftRoom`
	// is: a 0-grace room never calls this. One synthetic connection id per
	// participant (not per socket) — a second tab's own presence is
	// `clientByParticipant`'s job in `leaveDraftRoom`, not this tracker's.
	if (room.app.disconnectGraceMs > 0) {
		const key = draftPresenceKey(room.roomId, participantId);
		room.app.presence.connect(key, key);
	}
	const seat = seatOf(room.seats, participantId);
	const name = drafter?.displayName ?? null;
	const renamed = seat !== null && name !== null && state.displayNames[seat] !== name;
	// A character changed in the room since the deal is drawn at the seat from the next join.
	const recharactered = seat !== null && drafter?.avatarId !== undefined && state.avatarIds[seat] !== drafter.avatarId;
	const changed = seat !== before || renamed || recharactered;
	if (seat !== null && changed) {
		// Without a name in the pod, the digest handle — never the friend key and
		// never the edge's `X-User-Id`. This string goes to every other seat.
		state.displayNames[seat] = name ?? participantHandle(participantId);
		if (drafter?.avatarId !== undefined) state.avatarIds[seat] = drafter.avatarId;
		bumpSeq(state);
		room.app.persist(room);
	}
	return { client, seat, changed };
}

/**
 * Join a connection that takes no seat: `joinRoom` without its
 * `seatParticipant`, which would evict a bot for anyone who asks.
 */
function watchRoom(room: DraftRoom, clientId: string, participantId: ParticipantId, tier: string): ClientMeta<DraftClient> {
	const at = Date.now();
	const meta: ClientMeta<DraftClient> = { clientId, socketId: clientId, participantId, joinedAt: at, lastSeen: at, app: { tier, watching: null } };
	room.clients.set(clientId, meta);
	room.updatedAt = at;
	return meta;
}

/**
 * Release a seat on an explicit "I'm leaving", holding it for the TTL.
 *
 * `hold: true` is the table's default, spelled out because the choice matters
 * and is invisible otherwise: a viewer leaving a watch party should free their
 * slot at once, and a drafter should not cost the other seven their pod. `hold: false` is a drafter
 * out of the event, whose seat is the draft bot's from now on.
 */
export function releaseSeat(room: DraftRoom, participantId: ParticipantId, hold = true): boolean {
	const state = stateOf(room);
	cancelVacate(room, participantId);
	const vacated = unseatParticipant(room.seats, participantId, { hold });
	if (vacated === null) return false;
	bumpSeq(state);
	room.app.persist(room);
	armHoldExpiry(room);
	return true;
}

interface LeaveOutcome {
	/** Who the departing socket belonged to, or null if it was not a member. */
	participantId: ParticipantId | null;
	/** True when the guard had to put a still-connected participant back. */
	guarded: boolean;
	/** True when nobody else carried the id and the vacate was deferred by the grace. */
	held: boolean;
	/** Whether the seat table changed. */
	changed: boolean;
}

/**
 * Drop a connection, and undo the unseat while the participant is plausibly
 * still here.
 *
 * Two outcomes, and only one of them is still ours:
 *
 * - **guarded**: another live client carries this participant id (a second
 *   tab, or a stale socket reaped after its replacement joined). The PACKAGE
 *   keeps the seat — `leaveRoom` only unseats a participant's last connection
 *   — so this flag reports the ordering rather than repairing it.
 * - **held**: nobody else carries it, and the room has a disconnect grace, so
 *   they are put straight back into the REMEMBERED seat (reserved for them, so
 *   they land where they were rather than appended after everyone who stayed)
 *   and the vacate is deferred to `vacateAfterGrace`. A rejoin inside the
 *   grace cancels it. This is the real order of a browser refresh — close
 *   first, join second — and nothing upstream covers it.
 *
 * Only someone who was seated is put back: a spectator closing one of two tabs
 * must not be seated by the other one's existence.
 */
export function leaveDraftRoom(room: DraftRoom, clientId: string): LeaveOutcome {
	const state = stateOf(room);
	const meta = room.clients.get(clientId);
	const participantId = meta?.participantId ?? null;
	const before = participantId === null ? null : seatOf(room.seats, participantId);

	leaveRoom<DraftApp, DraftClient>(room, clientId);

	let guarded = false;
	let held = false;
	if (participantId !== null && before !== null) {
		if (clientByParticipant(room, participantId) !== undefined) {
			// rooms-server >=0.39.0 kept the seat itself: it deletes the client
			// first, then unseats only when nothing else carries the identity.
			// Nothing to repair — this branch exists to REPORT that the
			// ordering happened, which is what `socket.ts` logs and what the
			// e2e reads back.
			guarded = true;
		} else if (room.app.disconnectGraceMs > 0) {
			seatParticipant(room.seats, participantId);
			vacateAfterGrace(room, participantId);
			held = true;
		}
	}

	const after = participantId === null ? null : seatOf(room.seats, participantId);
	const changed = before !== after;
	if (changed) {
		bumpSeq(state);
		room.app.persist(room);
		armHoldExpiry(room);
	}
	return { participantId, guarded, held, changed };
}

/**
 * Tell the pod when a hold runs out. Nothing else happens at that instant, so without this the seat stayed
 * marked held until something else moved. One timer per room, for its earliest hold: it clears every hold that
 * has run out, broadcasts once (`onDeferredChange`, as a deferred vacate does), and arms for the next. A hold
 * its drafter came back to is simply gone by then, and the timer finds nothing to tell.
 */
function armHoldExpiry(room: DraftRoom): void {
	const app = room.app;
	if (app.holdTimer !== null) clearTimeout(app.holdTimer);
	app.holdTimer = null;
	const ends = Object.values(room.seats.reservations).map((held) => held.expiresAt);
	if (ends.length === 0) return;
	app.holdTimer = setTimeout(() => {
		app.holdTimer = null;
		const now = Date.now();
		const ran = Object.entries(room.seats.reservations).filter(([, held]) => held.expiresAt <= now);
		for (const [seat] of ran) clearReservation(room.seats, Number(seat));
		if (ran.length > 0) {
			bumpSeq(stateOf(room));
			app.persist(room);
			app.onDeferredChange(room);
		}
		armHoldExpiry(room);
	}, Math.max(0, Math.min(...ends) - Date.now()));
	app.holdTimer.unref();
}

/**
 * Start the grace a disconnect defers. `presence.disconnect` is what actually
 * arms the timer — the tracker's `left` listener (wired once, in
 * `makeDraftApp`) does the unseat, exactly what this function's own timer
 * callback used to do inline. No "are they back?" check here: that is the
 * package's own `leave()` guard, synchronous with `cancelVacate`'s `connect`.
 */
function vacateAfterGrace(room: DraftRoom, participantId: ParticipantId): void {
	room.app.presence.disconnect(draftPresenceKey(room.roomId, participantId));
}

function cancelVacate(room: DraftRoom, participantId: ParticipantId): void {
	const key = draftPresenceKey(room.roomId, participantId);
	if (!room.app.presence.isInGrace(key)) return;
	room.app.presence.connect(key, key);
}

/**
 * The drafter's last saved build, `.dck` text — or null before the first save.
 * `drafts.ts`'s `GET …/mine` sends this back verbatim; it is never checked
 * here, because `PUT …/deck` already checked it with `gate.ts`'s draft rule
 * before calling `saveBuiltDeck`.
 */
export function builtDeckOf(room: DraftRoom, participantId: ParticipantId): string | null {
	return room.app.builtDecks[participantId] ?? null;
}

/**
 * Save it. Write-through: persisted to disk before this returns, same as every
 * seat transition in this file — a build is lost on a crash only if it was
 * never saved at all.
 */
export function saveBuiltDeck(room: DraftRoom, participantId: ParticipantId, dck: string): void {
	room.app.builtDecks[participantId] = dck;
	room.app.persist(room);
}

/** A live connection to this pod and no seat in it: the person `watchRoom` joined, who `GET …/seats/:seat/deck` answers. */
export function watchesDraft(room: DraftRoom, participantId: ParticipantId): boolean {
	return clientByParticipant(room, participantId) !== undefined && viewForParticipant(room, participantId).viewer.kind === 'spectator';
}

/**
 * A seat's pool and its drafter's last saved build, the shape `GET …/mine` answers the seat itself; null for no
 * such seat. The drafter is whoever sits there, else whoever the table remembers there (out, or their hold ran out).
 */
export function seatDeckOf(room: DraftRoom, seat: number): { pool: DraftCard[]; deck: string | null } | null {
	const state = stateOf(room);
	if (!Number.isInteger(seat) || seat < 0 || seat >= state.seatCount) return null;
	const occupant = occupantOf(room.seats, seat);
	const drafter = occupant?.kind === 'human' ? occupant.participantId : Object.keys(room.seats.remembered).find((id) => room.seats.remembered[id] === seat);
	return { pool: state.pools[seat]?.slice() ?? [], deck: drafter === undefined ? null : builtDeckOf(room, drafter) };
}

/** Rename or delete this drafter's deck — write-through, like a save. */
export function setDeckMeta(room: DraftRoom, participantId: ParticipantId, meta: DeckMeta): void {
	room.app.deckMeta[participantId] = { ...room.app.deckMeta[participantId], ...meta };
	room.app.persist(room);
}
