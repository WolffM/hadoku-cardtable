/**
 * What a game type is to the lobby (`RoomTypeHooks`): its own part of a room's record, its seat
 * rules, its view, what leaving or a Ready costs it. `RoomLobby` (`lobby.ts`) runs every room
 * through these hooks and never names a game's field. Two types are the platform's own:
 * `plainRoomType`, for a game that keeps nothing of its own in the room (bomberman), and
 * `hostedRoomType`, for a registered game the host does not play itself.
 */
import type { AnyRoomSettings } from '@hadoku/platform-wire/room-settings';
import type { RoomFloorTier } from '@hadoku/platform-wire/tiers';

import { seatPersonas, type AiPersona } from './ai-faces.ts';
import type { LeaveResult, LobbyMember, LobbyRoom, RoomCreateInput, StoredRoomApp } from './lobby.ts';
import { AI_SEAT, CLOSED_SEAT, type GameSeats } from './record.ts';
import { NO_BUSY_HOOK, type RoomBusyHook } from './room-list.ts';

/**
 * Everything a game type tells the lobby about its rooms. Every hook is called only for a room of
 * the type it was registered for, so `G` is that room's own part.
 */
export interface RoomTypeHooks<G, I extends RoomCreateInput = RoomCreateInput> {
	/** A new room's game seats and its game part's defaults. */
	newGame(input: I, id: string): { seats: GameSeats; game: G };
	/** The game part as stored. */
	encode(room: LobbyRoom<G>): unknown;
	/**
	 * The stored `app` read back: its game seats and its game part, as stored. Throws to quarantine the room;
	 * the message names the field, never a value. `version` is the app blob's own (`ROOM_APP_VERSION` or older).
	 */
	decode(app: Record<string, unknown>, version: number, ctx: { roomId: string }): { seats: GameSeats; game: unknown };
	/**
	 * The decoded game part made a record's. `dropHolds`: every member comes back with no state and not
	 * ready (the room is restored as a change to what it plays would leave it). `game` is given the members.
	 */
	restore(app: StoredRoomApp, roomId: string): { dropHolds: boolean; game: (members: readonly LobbyMember[]) => G };
	/** A restored room is installed (boot only). */
	restored?(room: LobbyRoom<G>): void;
	/** A created room is installed and saved; what the creation log line says of it. */
	created?(room: LobbyRoom<G>): Record<string, unknown>;
	/** Before every save. */
	beforePersist?(room: LobbyRoom<G>): void;
	/** The game type's part of the room's view, spread over the platform's. */
	view(room: LobbyRoom<G>): object;
	/** The game seats as the view and the relay see them (`PlatformRoomView.seats`). Default: `memberSeats`. */
	seatsView?(room: LobbyRoom<G>): GameSeats;
	/** The members who play, in seat order. Default: the members who hold a game seat. */
	players?(room: LobbyRoom<G>): string[];
	/**
	 * Seat a member who just arrived (only when nobody already in the room waits unseated). `'game-seat'`:
	 * the first open game seat, the platform's own. `true`/`false`: the type seated them itself, or nowhere.
	 */
	autoSeat?(room: LobbyRoom<G>, memberId: string): boolean | 'game-seat';
	/** The busy rules the room list and the sweep read (`room-list.ts`). */
	busy: RoomBusyHook<LobbyRoom<G>>;
	/** The matches the room's games are playing now, which a close lets go of. */
	liveMatches(room: LobbyRoom<G>): string[];
	/** A member is leaving and still in the room: what it costs their game (a match it forfeits). */
	leaving?(room: LobbyRoom<G>, memberId: string): Pick<Extract<LeaveResult<never>, { ok: true }>, 'forfeited'> | void;
	/**
	 * Whether leaving now would take the member out of an event under way (a tournament's draft or rounds).
	 * Such a leave is only ever asked for, never a side effect: `POST /:id/leave` refuses it unless the
	 * caller says so (`?drop=1`). Absent: no leave costs anything.
	 */
	leaveDrops?(room: LobbyRoom<G>, memberId: string): boolean;
	/** A Ready: `'keep'` refuses the change quietly (the room's positions are fixed). Called before it is saved. */
	ready?(room: LobbyRoom<G>, memberId: string, ready: boolean): 'keep' | void;
	/** After a saved change to who sits or who is ready (a tournament's field filling, say). */
	seatsChanged?(room: LobbyRoom<G>): void;
	/** Whether the room seats through its game seats (`sitSeat` and the rest). */
	usesSeats(room: LobbyRoom<G>): boolean;
	/** Whether nobody may sit, stand, seat an AI or close a seat now (the game started, say). */
	seatsFixed(room: LobbyRoom<G>): boolean;
	/** Whether the AI and closed seats are the event's, not anybody's to change. */
	fieldFixed?(room: LobbyRoom<G>): boolean;
	/**
	 * Where the leader's remove, lower-capacity and bot-replace find the seats of a room that does not
	 * `usesSeats` (a 1v1 room's one table is its seats). Undefined: they answer `not-draft`, as every
	 * other seat op does. `sitSeat`, `standSeat`, `aiSeat` and `closeSeat` never read it.
	 */
	extraSeatTarget?(room: LobbyRoom<G>): GenericSeatTarget | undefined;
	/** The most game seats the room grows to. */
	seatCeiling(room: LobbyRoom<G>): number;
	/** The game seats grown to hold `seat`. */
	growSeats(room: LobbyRoom<G>, seat: number): void;
	/** Open seats past the room's own size taken away from the end. */
	trimSeats(room: LobbyRoom<G>): void;
	/** An AI took `seat` (`on`) or left it; the seat is already marked. */
	aiSeated?(room: LobbyRoom<G>, seat: number, on: boolean): void;
	/** Every member id `ids` names, in the game part, before the record's ids are replaced (account erase). */
	anonymise?(room: LobbyRoom<G>, ids: ReadonlySet<string>): void;
	/** A testing room's stand-in gave `to` its place (`#handOver`): the record already names `to`; what the game keeps outside it follows. */
	handedOver?(room: LobbyRoom<G>, from: string, to: string): void;
	/** The room is about to be forgotten (a close or the sweep): keep what it played, settle what it owes. */
	ending?(room: LobbyRoom<G>, why: 'close' | 'sweep' | 'forget'): void;
	/** A relay room's match seat count: set for a type whose room IS its match (`onRelayRoomOpened`). */
	relaySeats?: number;
	/** Every room of this type has at least this tier floor (`tier-floor.ts`), whatever its creator chose. */
	minTier?: string;
	/**
	 * Whether `rest` names a sub-place inside this room that the type keeps track of beyond its game
	 * seats (a table id, a match this room remembers) — `room/serve.ts`'s `placeOfKey`, matching a
	 * stale table-keyed room-socket join back to its room. Default: never (a type with no such idea,
	 * `plainRoomType`'s).
	 */
	subPlaceOf?(room: LobbyRoom<G>, rest: string): boolean;
	/** The room's settings, which its leader changes (`RoomLobby.setSettings`). Absent: the type has none. */
	settings?: RoomTypeSettings<G>;
}

/**
 * Where a room type keeps its settings and when they are locked. The fields themselves are the
 * game's declaration (`@hadoku/platform-wire/room-settings`); the type only says where they live
 * in its game part (it stores them, and its view shows them) and answers each lock by name.
 */
export interface RoomTypeSettings<G> {
	spec: AnyRoomSettings;
	read(room: LobbyRoom<G>): Record<string, unknown>;
	/** Called only with a change that passed every lock, before the room is saved. */
	write(room: LobbyRoom<G>, next: Record<string, unknown>): void;
	/** Why the fields under `lock` cannot change now (the refusal's reason), or null when they can. */
	locked(room: LobbyRoom<G>, lock: string): string | null;
}

/**
 * `setSettings`' answer. `no-settings`: the room's type declares none. Any other refusal is a lock's
 * reason, as the type's `locked` named it (`match-live` for the kit's `LIVE` lock).
 */
export type SetSettingsResult<V> = { ok: true; room: V } | { ok: false; reason: string };

/** The reason a relay room refuses a `LIVE` setting while its match is live or counting down. */
export const MATCH_LIVE = 'match-live';

/**
 * A seat lineup the leader's atomic ops read and write: `room.seats` for a type that `usesSeats`,
 * else wherever the type keeps its seats (`RoomTypeHooks.extraSeatTarget`).
 */
export interface GenericSeatTarget {
	read(): GameSeats;
	write(seats: GameSeats): void;
	/**
	 * Whether an AI may hold one of these seats (`room.seats` always: `AI_SEAT`; a 1v1 room's table
	 * never). `botReplacesHuman` reads it first and answers `no-bot-seat` when it is false.
	 */
	supportsBot: boolean;
}

/** A stored seat list: every seat a holder's id, a marker, or open. */
function isStoredSeats(v: unknown): v is GameSeats {
	return Array.isArray(v) && v.every((s) => s === null || typeof s === 'string');
}

/** How a plain room is sized, and which of the platform's seat behaviours it opts into. */
export interface PlainRoomSize {
	/** The seats a new room opens with; trimming never takes it below this. */
	seats: number;
	/** The most seats it grows to. */
	max: number;
	/** A relay room's match seat count: set when the room IS its relay match. */
	relaySeats?: number;
	/**
	 * Report seats as stored — `AI_SEAT` and `CLOSED_SEAT` included — rather than `memberSeats`'
	 * reading, which shows both as open. A game whose seat list draws bots and closed seats wants
	 * this; neither marker is ever a member id, so `gameSeatOf` still only matches a member's own seat.
	 */
	markedSeats?: boolean;
	/**
	 * Keep one seat open: whenever every seat is taken (no open and no closed one), add another,
	 * up to `max`. The room grows by itself; nobody presses a "+" to make room for the next player,
	 * and a seat the leader closed is never reopened by it.
	 */
	keepOneOpen?: boolean;
	/**
	 * The game's settings (`@hadoku/platform-wire/room-settings`): kept in the room's game part
	 * (`app.game.settings`), shown as the view's `settings`, changed by the leader. `locked` answers
	 * each of the fields' locks by name; absent, nothing is ever locked.
	 */
	settings?: { spec: AnyRoomSettings; locked?(room: LobbyRoom<PlainGame>, lock: string): string | null };
}

/** A plain room's game part: only its settings, when its game declares any. */
export interface PlainGame {
	settings?: Record<string, unknown>;
}

/** What a plain room's view adds to the platform's: the AI at each seat, `seatPersonas`'s draw, and its settings. */
export interface PlainRoomView {
	/** In seat order; null where no AI sits. */
	aiSeats: (AiPersona | null)[];
	/** Present when the game declares settings: every field, at its value now. */
	settings?: Record<string, unknown>;
}

/**
 * The room type of a game that keeps nothing of its own in the room (bomberman): no game part, its
 * players in the platform's game seats, opened with `seats` of them and growing to `max`, an AI or a
 * closed seat in any open one. `relaySeats` when the room is its own relay match.
 *
 * A member who leaves the room gives up their seat (`leaving`): `RoomLobby.leave` drops only the
 * membership, so without it the departed id stayed in the seat for good.
 */
export function plainRoomType<I extends RoomCreateInput>(size: PlainRoomSize): RoomTypeHooks<PlainGame, I> {
	const open = (): GameSeats => new Array<string | null>(size.seats).fill(null);
	const declared = size.settings;
	/** A room's settings as the game part holds them; a room made before its game declared any reads the defaults. */
	const settingsOf = (room: LobbyRoom<PlainGame>): Record<string, unknown> => room.game.settings ?? declared!.spec.defaults();
	const game = (settings: Record<string, unknown> | undefined): PlainGame => (settings === undefined ? {} : { settings });
	const full = (seats: GameSeats): boolean => !seats.some((s) => s === null || s === CLOSED_SEAT);
	const trim = (room: { seats: GameSeats }): void => {
		while (room.seats.length > size.seats && room.seats.at(-1) === null) room.seats = room.seats.slice(0, -1);
		if (size.keepOneOpen === true && room.seats.length < size.max && full(room.seats)) room.seats = [...room.seats, null];
	};
	return {
		newGame: () => ({ seats: open(), game: game(declared?.spec.defaults()) }),
		encode: (room) => game(room.game.settings),
		decode(app) {
			if (app.seats !== undefined && !isStoredSeats(app.seats)) throw new Error('app.seats is invalid');
			const raw = typeof app.game === 'object' && app.game !== null ? (app.game as { settings?: unknown }).settings : undefined;
			// A game that declares no settings ignores whatever a file holds; one that does refuses settings it never declared.
			const settings = declared === undefined ? undefined : declared.spec.readStored(raw);
			if (settings === null) throw new Error('app.game.settings is invalid');
			return { seats: app.seats === undefined ? open() : [...app.seats], game: game(settings) };
		},
		restore: (app) => ({ dropHolds: false, game: () => game((app.game as PlainGame).settings) }),
		view: (room): PlainRoomView => ({ aiSeats: seatPersonas(room, AI_SEAT), ...(declared === undefined ? {} : { settings: structuredClone(settingsOf(room)) }) }),
		busy: NO_BUSY_HOOK,
		liveMatches: () => [],
		usesSeats: () => true,
		seatsFixed: () => false,
		seatCeiling: () => size.max,
		growSeats(room, seat) {
			while (room.seats.length <= seat) room.seats = [...room.seats, null];
		},
		trimSeats: trim,
		leaving(room, memberId) {
			const seat = room.seats.indexOf(memberId);
			if (seat === -1) return;
			room.seats = room.seats.map((s, i) => (i === seat ? null : s));
			trim(room);
		},
		...(size.markedSeats === true ? { seatsView: (room: LobbyRoom<PlainGame>) => room.seats } : {}),
		...(declared === undefined
			? {}
			: {
					settings: {
						spec: declared.spec,
						read: settingsOf,
						write(room: LobbyRoom<PlainGame>, next: Record<string, unknown>) {
							room.game = { ...room.game, settings: next };
						},
						locked: (room: LobbyRoom<PlainGame>, lock: string) => declared.locked?.(room, lock) ?? null,
					},
				}),
		...(size.relaySeats === undefined ? {} : { relaySeats: size.relaySeats }),
	};
}

/** The most seats a hosted room opens with; one whose game seats fewer opens at its game's `max`. */
const HOSTED_OPENING_SEATS = 8;

/** What `hostedRoomType` reads of a registered game type: its room's ceiling, its runtime, its match's table, its tier floor. */
export interface HostedRoomSpec {
	seats: { max: number };
	runtime?: string;
	table?: { seats: number };
	minTier?: RoomFloorTier;
}

/**
 * The room type of a registered game the host does not play itself. A relay game's room is its match:
 * `plainRoomType`, opened at eight seats (or the game's `max`, if smaller), growing to `max`, its match
 * of `table.seats` (every seat, when the game names no table). A game with no runtime here seats its
 * players on its own server, so its room has no seats: nobody sits, and a stored room's are dropped.
 * The game's tier floor is every room's.
 */
export function hostedRoomType<I extends RoomCreateInput>(spec: HostedRoomSpec): RoomTypeHooks<PlainGame, I> {
	const relay = spec.runtime === 'relay';
	const plain = plainRoomType<I>(
		relay ? { seats: Math.min(HOSTED_OPENING_SEATS, spec.seats.max), max: spec.seats.max, relaySeats: spec.table?.seats ?? spec.seats.max } : { seats: 0, max: 0 },
	);
	const hosted: RoomTypeHooks<PlainGame, I> = relay
		? plain
		: { ...plain, usesSeats: () => false, decode: (app, version, ctx) => ({ ...plain.decode(app, version, ctx), seats: [] }) };
	return spec.minTier === undefined ? hosted : { ...hosted, minTier: spec.minTier };
}
