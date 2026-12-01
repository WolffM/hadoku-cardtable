/**
 * The constructed table's HTTP surface, and the gate in front of play's start
 * route. `attachTables` is the one call `src/index.ts` makes.
 *
 * ## Routes
 *
 * All on the `api` router `index.ts` mounts behind `requireMinTier`, so every
 * one of them is behind the same member-tier floor as everything else. There is
 * no public tier here and nothing to configure one.
 *
 *   GET  /api/tables/formats               the frozen pools (Standard, Modern, Legacy), each carrying its `family`
 *   GET  /api/tables/decks                 the deck library, with each list
 *   POST /api/tables/check                 `{ deck, rules }` → the verdict, without starting anything
 *   GET  /api/tables/rooms/:roomId         both players' state at ONE of a room's tables (`?table=`, default `tables[0]`)
 *   PUT  /api/tables/rooms/:roomId/deck    `{ deck, table? }` → check MY deck in the TABLE's pool and hold it
 *   POST /api/tables/rooms/:roomId/ready   `{ ready, table? }` → I am (not) ready
 *   POST /api/tables/rooms/:roomId/sit     `{ table?, seat? }` → take that seat, or the first free one (a deck may come later)
 *   POST /api/tables/rooms/:roomId/stand   `{ table? }` → give my seat back; refused once the table is locked
 *   POST   /api/tables/rooms/:roomId/tables              leader only: add an empty table, answers its `RoomTable`
 *   DELETE /api/tables/rooms/:roomId/tables/:tableId     leader only: remove an empty, idle table other than the first
 *   POST /api/play/matches                 GATED: see below (`{ room, bot?, table? }`)
 *
 * `/check` still takes `{ deck, rules }`: it starts nothing and belongs to no
 * room, and it is what the deck builder and the screen's legality sweep ask.
 *
 * ## A room holds several tables, and a table plays a SERIES (wave 71 §D)
 *
 * Every table-scoped route above takes an optional `table` (a body field, or
 * `?table=` on the GET); absent means `tables[0]`, so every call a pre-wave-71
 * caller ever made keeps meaning exactly what it always did. `resolveTable`
 * is the one place a request's `table` becomes a `RoomTable`, and `tableView`
 * builds this file's own table-view body for whichever one that is — the
 * shape is unchanged, just now PER TABLE rather than per room.
 *
 * A series (`RoomTable.series`) is a room concept, never Forge's: each game
 * is its own fresh Forge match, and `lobby.ts`'s `setTableMatch` /
 * `recordGameResult` / `releaseTableMatch` keep the ledger — length, wins,
 * games, phase. `liveMatchId` below is where a finished or vanished match
 * reaches that ledger (`endTableMatch`): a game that finished
 * (`play/match.ts`'s `gameOutcome`, which the stats report reads too) is
 * recorded and may move the phase to `sideboarding` or `done`; one that did
 * not (the server stopped it, the JVM failed, or the registry has simply lost
 * the match) just releases the table with no outcome recorded.
 *
 * **Eager, since wave 72 §P.** `TablesHandle.gameOver` does the same `over`
 * work the moment play says a match ended (`index.ts` composes it onto the
 * one `onGameOver` line, beside `matchStats.gameOver`), so every reader of
 * `GET /api/rooms/:id` sees the result at once rather than only after some
 * request happens to hit a `/api/tables` route first. `liveMatchId`'s own
 * `over` arm stays, as the boot sweep's path only (`releaseGoneMatches`).
 *
 * During `sideboarding`, `PUT …/deck` additionally checks the resubmission
 * against the seat's OWN deck at the start of the series (`sideboardIssue`):
 * the same cards, only re-split between main and board — basics excepted on
 * a DRAFTED pool, where they are free at every other step too.
 *
 * **Rematch converts a finished Bo1** (`lobby.ts`'s `beginSideboarding`,
 * called from `POST …/ready` on every `ready: true` that leaves the table's
 * seats all ready; the lobby decides whether anything happens): the series
 * becomes Bo3 in place, the game just played is game 1, and the table goes to
 * `sideboarding`. Beginning it spends every Ready, as a start does: agreeing
 * to sideboard is not agreeing to the next game, so each seat readies again
 * from the sideboard step itself. A finished Bo3's Rematch, and any start
 * after the room has moved on, is a new series.
 *
 * The next game of a series is asked play-or-draw by the LOSER of the one
 * before it (`startFromRoom`'s `chooser`, from `series.games.at(-1)`) — but
 * ONLY when the series is not new: a `done` table's `games` still holds its
 * OLD series' last game until `setTableMatch` replaces it. The first game of
 * a series always leaves `chooser` unset.
 *
 * ## The POOL belongs to the room, and the leader sets it
 *
 * Wave 25 §A. `PUT …/deck` used to take `rules` from each caller and store each
 * player's OWN rules, and the start route only ever checked a deck against the
 * rule its own owner had named — so two players could load decks legal in two
 * different Standard pools and the match started anyway. The pool is now the
 * ROOM's (`room/lobby.ts`, `RoomView.format`), it is the rules for both seats,
 * and a body carrying `rules` is refused with 400 rather than accepted and
 * ignored: that is `http/rooms.ts`'s PATCH discipline, and a caller who thinks
 * they chose a format has to be told they did not.
 *
 * The leader moves the pool (`PATCH /api/rooms/:id { format }`), and moving it
 * drops every deck hold and both readiness flags — so the verdict this file
 * holds was always taken in the pool the room is on now.
 *
 * ## A pod's tables play a DRAFTED pool (wave 26 §F, wave 72 §P)
 *
 * A `draft` room's tables play `draft:<podId>` (`effectivePoolOf`, from the
 * room's game type — never its stored format), and `rulesOf` turns that into
 * the gate's own `{ kind: 'draft' }`. A constructed room is never on a pod
 * (operator, 2026-10-20): a drafted deck is played there on Free pick.
 *
 * **The room owns the POD; each player owns their own 45.** That is the whole
 * property, and it is why the resolution had to move from the request to the
 * person. A `{ kind: 'draft' }` rule resolves the pool of one named participant
 * (`draftPoolForMember`), and `RoomMember.id` is minted by the same
 * `identityFromHeaders` the draft socket seats people with, so the room already
 * knows which pool belongs to which of its two players. `startFromRoom`
 * therefore checks each stored deck in `contextFor(thatPlayer)` — never in the
 * requester's — so whoever presses start cannot have the other player's deck
 * measured against their own pool, and cannot learn a card of it either: the
 * refusal names the player and the pool and never the card.
 *
 * What this does NOT do is invent a shared pool. There is no path here that
 * reads one player's cards for another, and a player with no seat in the pod
 * gets the gate's own first-person refusal ("you have no seat in draft …")
 * rather than somebody else's cards.
 *
 * ## A table belongs to a room, and each player loads their OWN deck
 *
 * Wave 13's inversion (`docs/handoff/w13.md` §C). Before it, one person chose
 * BOTH decks and sent them in one call, because that is the shape Forge needs
 * at launch; the operator's verdict on that was *"this is not how any of this
 * should work"*. So the room holds per-player state — a checked deck and a
 * ready flag, one per member — and the server assembles the two decks once both
 * players are ready. Nobody can name anybody else's deck: `PUT …/deck` writes
 * the CALLER's slot, found by `identityFromHeaders`, and there is no field in
 * any body that names a member.
 *
 * **A deck is checked when it is loaded AND again at the start, both times
 * against the room's pool.** The re-check is what makes the pool a property of
 * the table rather than of a seat: it is the same RULE for both decks and it
 * does not depend on who pressed the button, so it cannot answer two players two
 * different things. Wave 25 could only say that of a frozen era, because a
 * `{ kind: 'draft' }` rule resolved the pool of whoever made the REQUEST — so a
 * re-check would have told the starter "you have no seat in draft …" about a deck
 * that was legal when its owner loaded it. Wave 26 §F fixed the resolution rather
 * than banning the pool: the rule is re-checked once PER PLAYER, each in that
 * player's own context, so a drafted pool is a room's pool like any other.
 *
 * What goes to Forge is the stored text, byte for byte the text the gate
 * validated, so there is still exactly one reader (§C.4).
 *
 * ## The gate sits on play's own route, not beside it
 *
 * A second "start a match" endpoint would be a second thing to keep correct —
 * the concurrency cap, the 503 when Forge is absent — so there is none. Instead
 * this mounts a handler on the SAME path, ahead of play's, and every request to
 * it goes through the gate first:
 *
 *   - `{ room: roomId }` — the product's body. The caller must be a member; the
 *     room's two players must each have loaded a legal deck and readied up. The
 *     body is rewritten to play's own `{ opponent: 'human', decks: [a, b] }`,
 *     the match id is captured from play's answer, and the two seats are
 *     CLAIMED for those two members in deck order before the response is sent
 *     (`Match.claim` is otherwise first-come-first-served, so seat 1 would go to
 *     whoever's browser arrived first — which is not necessarily the person
 *     whose deck is in seat 1). Idempotent: a room that already has a live
 *     match answers that match, and an ask while its start is in flight waits
 *     for it and is answered the same, rather than starting a second one.
 *   - `{ opponent: 'ai', seats: [{ deck, rules }, { deck, rules }] }` — one
 *     person against Forge's AI. Both decks are that one person's to choose,
 *     since the other seat is the AI, so this arm stays: it is what the deck
 *     builder starts a drafted deck with.
 *   - the same `seats` body against a HUMAN opponent — refused with **422**.
 *     That is the shape Wave 13 removed; a match against a person starts from a
 *     room.
 *   - play's raw body with a non-null `decks` entry — refused with 422. A deck
 *     nobody checked does not reach Forge by the side door.
 *   - play's raw body with no decks, or null decks — handed on untouched. Those
 *     are Forge's own random precons, which belong to no format of ours, and it
 *     is what the dev tooling and the Wave 9 live check send.
 *
 * **This makes mount order load-bearing**: `attachTables` must be called BEFORE
 * `attachPlay`, or play's handler answers first and the gate never runs. The
 * README's `index.ts` edit places it that way, and `tables.test.ts` mounts the
 * two in the same order against the real `attachPlay`.
 */

import { createHash } from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { deckFromDeckFile, isBasicLand, poolOf, withDraftNotes } from '@hadoku/deck';
import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';
import { parseDck } from '@hadoku/carddata/dck';
import type { DeckEntry } from '@hadoku/carddata/dck';
import { clockOn, DECK_EDITS_OFF, DEFAULT_ROOM_SETTINGS, draftedDeckId, FREE_PICK, GAME_CLOCK_MS, gameTypeSpec, MATCH_FORMAT, podOfDeckId, RandomOptionsSchema, ROOM_KIND_LABELS, secureRandom, type ClockSetting, type ClockStart, type PoolSource, type RandomPool, type RoomModeState, type RoomTable, type Look, type Ruleset, type RulesetDeck, WAITING_ON_SEAT } from '@hadoku/shared';

import type { DraftRooms, PodDeal } from '../room/draftRooms.js';
import { botPoolAt, botSeatAcrossFrom, builtDeckOf, notesAt, notesForParticipant, stateOf, viewForParticipant } from '../room/draftRooms.js';
import { botDeckText } from '../room/botDeck.js';
import { httpCaller } from '@hadoku/game-server/http/request';
import { prepareJson, sendPrepared, type PreparedJson } from '@hadoku/game-server/http/prepared';
import { isAdmin } from '@hadoku/game-server/edge-auth';
import { draftIdOfPool, draftPoolId, type Lobby } from '../room/lobby.js';
import { magicView } from '../room/magic-view.js';
import { aiEntrantSeat, isAiEntrant, podOfDraftId, SEATS_SHUT, type BotDeckSource, type GameHooks } from '../room/pods.js';
import { playUntilResult, type BotGameInput, type BotGameOutcome } from '../play/botgames.js';
import { roundNamesOf } from '../room/plan.js';
import { drawRandomDeck, drawRandomDecks } from '../room/random-decks.js';
import { statsModeOf } from '../room/series.js';
import type { MatchSpec } from '@hadoku/game-server/play/host';
import type { ForgeMatchSpec } from '../play/forge-spec.js';
import { deckListOf, type DeckCosts } from '../play/deck-colors.js';
import type { GameOutcome } from '../play/match.js';
import { AI_SEAT_OWNER } from '../play/match/forge-session.js';
import type { ArtPinSeat } from '../play/art-pins.js';
import { statsPoolOf, summarizeDeck, type MatchStartInput } from '../stats/index.js';
import {
	checkSeat,
	legalLibraryDecks,
	parseDeckRef,
	parseSeatRequest,
	parseStartRequest,
	publicVerdict,
	refusalLine,
	type DeckRef,
	type DeckRules,
	type DraftPoolLookup,
	type GateContext,
	type SeatRequest,
	type SeatVerdict,
} from './gate.js';
import { attachGauntlet, type GauntletHandle } from './gauntlet.js';
import { deckLines, type TablesLibrary } from './library.js';
import { poolLabel } from '../pools/pool-label.js';
import type { GauntletState } from '../room/gauntlet.js';
import { jsonLogger } from '@hadoku/service-kernel/log';

export type TablesLog = (entry: Record<string, unknown>) => void;

/* ── the room, as this file needs it ─────────────────────────────────── */

/**
 * The part of lane A's `RoomView` a table reads. Written here as a structural
 * type on purpose: `games/magic/server/src/room/lobby.ts` is another lane's file and
 * was not on the branch when this was written, so this codes against the
 * manager-fixed A↔C contract rather than importing it. A's `Lobby` satisfies
 * this; `index.ts` passes it as `rooms`.
 */
export interface RoomViewLike {
	id: string;
	name: string;
	gameType: string;
	/**
	 * Magic's part of the room (`@hadoku/shared`'s `MagicRoomGame`), the fields of it a table reads:
	 * absent for a room of another game, which `wrongGameType` refuses. Read it through `gameOf`.
	 */
	game?: {
		/** The room's pool: a `TableFormat.id`, and the rules for BOTH seats. */
		format: string;
		/** A Constructed room's mode and its options; absent or null until chosen (a game then reports as Classic, `statsModeOf`). */
		mode?: RoomModeState['mode'];
		modeOptions?: RoomModeState['modeOptions'];
		/**
		 * `null` for a `constructed-1v1` room, always present for a `draft` one. Only `phase`
		 * (`wrongGameType`'s "or a pod in rounds") and `results` (`dealtUnseen`) are read here — the
		 * rest of the view's pod is `GET /api/rooms/:id`'s own concern, not a table route's.
		 */
		pod: { phase: string; results?: readonly { playerA: string; playerB: string | null }[] } | null;
		/** A board-state testing room's own scenario (`room/lobby.ts`'s `RoomRecord.scenario`). Absent for every other room. `startFromRoom`'s only reader. */
		scenario?: string;
		/** Who the room's AI plays as (`room/pods.ts`'s `roomAi`). Absent, Forge's own name and no face. */
		ai?: { name: string; avatarId: string };
	};
	/** How the room's matches are dealt (`room/lobby.ts`'s `RoomSettings`). */
	settings: { handSmoothing: boolean; tournament?: boolean; tournamentDecks?: string; clock?: ClockSetting; clockStart?: ClockStart; ruleset?: Ruleset | null };
	/** A historical replay room's entrant deck assignments (`RoomRecord.aiDeckAssignments`). Absent for every other room. */
	aiDeckAssignments?: Record<string, string>;
	/** The one member who may change the room's settings. `you.leader` is this, per caller. */
	leader: string;
	/**
	 * `avatarId` is optional and, when present, a NON-BLANK string: the lobby
	 * folds `null`, `''` and whitespace to absent before a view is built
	 * (`room/lobby.ts`'s `avatarIdOf`), so this layer has two states to carry and
	 * not four. Structural here like the rest of this interface.
	 */
	members: { id: string; name: string; avatarId?: string; look?: Look }[];
	/**
	 * Wave 71: always at least one. Every request without a `table` field means
	 * `tables[0]` — see `resolveTable`. The real `@hadoku/shared` `RoomTable`
	 * shape, imported rather than restated, because by this hop the series
	 * fields (`length`/`wins`/`phase`) are not optional extras — the sideboard
	 * gate and the start route's `chooser` wiring both read them.
	 */
	tables: RoomTable[];
	/** A seeded, admin-only testing room (`room/lobby.ts`'s `RoomRecord.testing`). Absent on a registry that predates testing rooms, same as every other flag here — reads as `false`. */
	testing?: boolean;
}

/** A room of any game as `TablesRooms` answers it: `RoomViewLike` without Magic's tables and settings, which `magicView` restores for a room Magic plays. */
export type AnyRoomLike = Omit<RoomViewLike, 'tables' | 'settings'> & Partial<Pick<RoomViewLike, 'tables' | 'settings'>>;

/** The subset of `room/lobby.ts`'s `Lobby` a table uses. */
export interface TablesRooms {
	/** Any room: one of a game Magic does not play has no tables or settings, so a reader here goes through `magicView`. */
	get(roomId: string): AnyRoomLike | undefined;
	/** Every room, read the same way. Read once, at boot, by `releaseGoneMatches`. */
	list(): AnyRoomLike[];
	/** The room that started `matchId` (its current or a recent match, on any table), or undefined. */
	roomOfMatch(matchId: string): RoomViewLike | undefined;
	/** The per-member state this file owns (`TablePlayerState`), and the table's seats, match and series — each as `room/lobby.ts`'s `Lobby` documents it. */
	playerState: Lobby['playerState'];
	setPlayerState: Lobby['setPlayerState'];
	seats: Lobby['seats'];
	sit: Lobby['sit'];
	/** Optional like `onAvatarChange`: a registry without it never shuts a seat. */
	seatsShutUntil?: Lobby['seatsShutUntil'];
	/** The deck a member sits down with next (`room/lobby.ts`). Optional: without it nobody's deck is shown in the room. */
	nextDeck?: Lobby['nextDeck'];
	/** Whether a draft room's `deckEdits` has fixed a member's deck. Optional: without it no deck is fixed here. */
	deckEditsClosed?: Lobby['deckEditsClosed'];
	/** A room's ruleset off its stored room, no view built: what a `GameHooks` answer reads, since building a view asks those. */
	rulesetOf: Lobby['rulesetOf'];
	/** Each member's account, for the art pins a start resolves (`play/art-pins.ts`). Optional: without it no seat is pinned. */
	usersOf?: Lobby['usersOf'];
	stand: Lobby['stand'];
	setSeatReady: Lobby['setSeatReady'];
	setTableMatch: Lobby['setTableMatch'];
	releaseTableMatch: Lobby['releaseTableMatch'];
	recordGameResult(roomId: string, tableId: string, result: { matchId: string; winner: 0 | 1 | null }): { ok: boolean };
	beginSideboarding: Lobby['beginSideboarding'];
	/** Leader only. Appends an empty table and answers its `RoomTable`. */
	addTable(roomId: string, callerId: string): { ok: true; table: RoomTable } | { ok: false; reason: 'no-room' | 'not-leader' };
	/** Leader only. Removes a table other than the first, when it is empty and idle. */
	removeTable(
		roomId: string,
		callerId: string,
		tableId: string,
	): { ok: true } | { ok: false; reason: 'no-room' | 'not-leader' | 'no-such-table' | 'first-table' | 'not-idle' };
	/**
	 * Told when a member's avatar changes (Q6). Optional like the rest of the
	 * room's surface: a registry that cannot say simply never updates a live seat.
	 */
	onAvatarChange?(
		listener: (change: { roomId: string; memberId: string; avatarId: string | null }) => void,
	): () => void;
	/** How the pod's draft is dealt: its open seats, who sits where, and its AI characters' names (`room/lobby.ts`). Optional like `onAvatarChange`. */
	podDraft?(roomId: string): PodDeal | null;
	/** Wires `GameHooks` for a game type into the room registry — see its own doc (`room/lobby.ts`). Optional like `onAvatarChange`. */
	useGameType?(type: string, hooks: GameHooks): void;
	/** A Gauntlet room's stored Gauntlet (`room/lobby.ts`), one per table. Both optional: a registry without them serves no Gauntlet routes. */
	gauntlet?(roomId: string, tableId?: string): GauntletState | null;
	setGauntlet?(roomId: string, gauntlet: GauntletState | null, tableId?: string): boolean;
	/** A Gauntlet tournament table's entrants (`room/lobby.ts`'s `Lobby.tournamentPairingOf`), or `null` outside a tournament. Optional like `gauntlet`/`setGauntlet`. */
	tournamentPairingOf?(roomId: string, tableId: string): { entrants: [string, string]; ai?: { name: string; avatarId: string } } | null;
}

/** Magic's part of a room with every field at its fallback: what `gameOf` reads for a room of another game. */
const NO_MAGIC_PART: NonNullable<RoomViewLike['game']> = Object.freeze({ format: '', pod: null });

/** Magic's part of the room (`RoomViewLike.game`), or every field at its fallback for a room of another game. */
function gameOf(room: RoomViewLike): NonNullable<RoomViewLike['game']> {
	return room.game ?? NO_MAGIC_PART;
}

/** The AI a table plays as: a tournament round's own AI entrant at its table, else the room's character. */
function tableAi(rooms: TablesRooms | null | undefined, room: RoomViewLike, tableId: string | undefined): { name: string; avatarId: string } | undefined {
	return (tableId === undefined ? undefined : rooms?.tournamentPairingOf?.(room.id, tableId)?.ai) ?? room.game?.ai;
}

/** The subset of `play`'s `MatchRegistry` a table uses, for the same reason. */
/**
 * How many matches one person may be playing at once (the operator, 2026-10-11:
 * "let's make it 5 max per person"). Counted per room member at the start, over
 * the matches still `starting` or `running` — a conceded or finished one does
 * not count. The server-wide ceiling is `play/host.ts`'s `MAX_CONCURRENT_MATCHES`.
 */
export const MAX_MATCHES_PER_PERSON = 5;

export interface TablesMatches {
	/** Every match the registry still holds, finished ones included; see `MAX_MATCHES_PER_PERSON`. */
	active(): readonly { status: string; seatOf(participantId: string): number | null }[];
	get(id: string):
		| {
				status: string;
				claim(participantId: string): { ok: true; seat: number } | { ok: false; error: string };
				seatOf(participantId: string): number | null;
				/** The seat's holder changed their avatar: re-sends `forge:seats` to every socket. */
				seatAvatarChanged(seat: number): void;
				stop(): void;
				/** See `play/match.ts`'s `gameOutcome`. */
				outcome(): GameOutcome | null;
		  }
		| undefined;
	/** See `play/match.ts`'s `MatchRegistry.botGame`. Optional: a registry without it plays no bot game. */
	botGame?(input: BotGameInput, timeoutMs: number): Promise<BotGameOutcome>;
}

/**
 * A bot game's whole wall clock, waiting for room in the ceiling included (`GameHooks.playBotGame`): past it the room
 * settles the pairing without its result. A best of 3 is at most three of `BOT_GAME_S`.
 */
export const BOT_GAME_TIMEOUT_MS = 12 * 60_000;
/** A bot game refused for want of room in the ceiling, or whose host went away mid-game, asks again after this. */
export const BOT_GAME_RETRY_MS = 30_000;

export interface TablesDeps {
	/** The server's draft rooms, for the `draft` rule. Null when no cube pool loaded. */
	draftRooms: DraftRooms | null;
	log?: TablesLog;
	/**
	 * The formats and decks, loaded once by the caller: production at boot, a
	 * test at module level. Reading every era's pool costs most of a second, so
	 * a test that let each `attachTables` load its own spent its budget on it.
	 */
	library: TablesLibrary;
	/**
	 * The room registry (lane A's `Lobby`). Optional: without it the room routes
	 * answer 404 and `{ room }` cannot start a match, which is exactly what a
	 * server with no rooms should say.
	 */
	rooms?: TablesRooms;
	/**
	 * Play's match registry, read lazily because `attachPlay` runs AFTER this —
	 * the mount order the gate depends on. Only used to bind the two players to
	 * the two seats their decks are in.
	 */
	matches?: () => TablesMatches | null;
	/** A uniform [0, 1) for the server's own draws (All Random's deal, the Gauntlet's draw and its AI). `secureRandom` unless a test pins it. */
	random?: () => number;
	/** The Gauntlet's timers. `setTimeout` unless a test runs them itself. */
	schedule?: (fn: () => void, ms: number) => void;
	/** Each format's card costs (`play/deck-colors.ts`), read when asked: the recordings plugin builds it after this attaches. The library's alone without it. */
	deckCosts?: () => DeckCosts | undefined;
}

/** What `matchStart` reads off a match: all of it in `jvm.json`, so a restart keeps it. */
export interface StartedMatch {
	id: string;
	spec: MatchSpec;
	startedAt: number;
	seats: readonly { owner: string | null; displayName?: string }[];
}

export interface TablesHandle {
	library: TablesLibrary;
	/**
	 * The avatar a match seat's holder wears: the room member's own, read from
	 * the room that started the match. The room is the ONE place an avatar is
	 * stored — play asks here (`MatchDeps.seatAvatar`) on every roster it sends
	 * rather than keeping a copy, so a seat's face cannot drift from its
	 * holder's across a change or a restart. Undefined for a member with none,
	 * a holder who is not in that room, and a match no room started.
	 */
	seatAvatar(matchId: string, memberId: string): string | undefined;
	/** The holder's picture and cosmetics, read the same way as {@link seatAvatar}. Undefined for none and for the AI. */
	seatLook(matchId: string, memberId: string): Look | undefined;
	/**
	 * A room's match as the match stats report it, read when they ask (at game
	 * over) from where each fact lives: the room that started it (`roomOfMatch`)
	 * for its id and each holder's name and face, the match's own spec for its
	 * pool and decks, and the match for who holds each seat and when it began.
	 * Nothing is captured at the start, so a match taken back after a restart
	 * reads the same as one that never left. Null for a match no room started.
	 */
	matchStart(match: StartedMatch): MatchStartInput | null;
	/**
	 * Run once play has adopted the matches an earlier server left running: every
	 * room whose match did not come back lets go of it (`liveMatchId`), so no room
	 * advertises "playing" a game that died with the old process.
	 */
	releaseGoneMatches(): void;
	/**
	 * A table's match ACTUALLY ended, from play's OWN end event
	 * (`play/match.ts:3497`'s `onGameOver`) — called at once, so a table's
	 * series ledger (`RoomTable.series`) and `matchId` are current for EVERY
	 * reader of `GET /api/rooms/:id`, not only one whose request happens to
	 * hit a `/api/tables` route first (wave 72 §P step 1). `index.ts` composes
	 * this with `matchStats.gameOver` on the one `onGameOver` line, so both
	 * run from the same event; `play/**` is not otherwise touched.
	 *
	 * `liveMatchId`'s own `over` arm (above) is UNCHANGED and stays reachable
	 * — it is now only the boot sweep's path, for a match that ended while no
	 * process was listening (`releaseGoneMatches`, run once play has adopted
	 * an earlier server's orphans). Running both for the same game is
	 * harmless: by the time either second call could happen,
	 * `recordGameResult` has already cleared the table's `matchId`, and
	 * neither finds a table still pointing at this match to record again.
	 */
	gameOver(match: GameOverMatch): void;
	/**
	 * The registry let go of a match (`play/socket.ts`'s `onFreed`). A table still naming it lets go
	 * too, recording its game if Forge had called one: the same letting-go `liveMatchId` does on
	 * the table's next act, done now, so a room never shows a game the server no longer has
	 * (2026-11-09: a challenge's match freed after its player left in the mulligan stayed "playing",
	 * and the player's return was refused `unknown-match`).
	 */
	matchFreed(match: GameOverMatch): void;
	/**
	 * A table's series ended off the board (the table card's Abandon or Drop match,
	 * `http/table-actions.ts`): its seats go back to their registered decks, as a series that
	 * finished by its games does (`recordGame`).
	 */
	seriesEnded(roomId: string, tableId: string): void;
	/**
	 * A game of the table's series won by `winner` with no game to say so (an operator's award when the
	 * game in play cannot end itself: still starting, failed, or between games): recorded as a finished
	 * game is (`recordGame`), the series moving on from it. False when there is no such table.
	 */
	awardGame(roomId: string, tableId: string, winner: 0 | 1): boolean;
}

/** The part of play's `Match` that recording its outcome needs. */
export interface GameOverMatch {
	id: string;
	status: string;
	outcome(): GameOutcome | null;
	/** Each seat's chess-clock time left, or null in a game without one (`Match.clockLeft`). */
	clockLeft?(): [number, number] | null;
}

const defaultLog = jsonLogger('cardtable-tables');

/**
 * ONE PERSON's drafted pool, by the participant id that person is known by.
 *
 * **This is the function the whole drafted-pool table rests on, and the
 * argument is why.** A drafted pool belongs to whoever drafted it, so the pool
 * has to be found by a PERSON and not by a request — otherwise checking two
 * players' decks at a start would check both against whoever pressed the
 * button, and the second player's deck would be measured against a pool they
 * have never seen. `RoomMember.id` is minted by `identityFromHeaders`
 * (`room/lobby.ts`), which is the same derivation the draft socket seats people
 * with, so a room member's id IS the pod participant id `viewForParticipant`
 * takes. The room therefore already knows, for each of its two players, exactly
 * which pool is theirs.
 *
 * `viewForParticipant` stays the only resolver. It answers from `seatOf` — the
 * seat this participant HOLDS — so a pool is never read out of the seat table's
 * `remembered` map, which can name a seat somebody else has since taken and
 * would hand one player another's cards. The cost is stated rather than worked
 * around: a drafter who is not currently seated in the pod has no pool here,
 * and the answer says so.
 */
export function draftPoolForMember(memberId: string, rooms: DraftRooms | null): DraftPoolLookup | null {
	if (rooms === null) return null;
	return (draftId) => {
		// A room of several pods: the member's own pod's draft (`DraftRooms.findFor`).
		const room = rooms.findFor(draftId, memberId);
		if (room === undefined) return { ok: false, error: `no draft ${JSON.stringify(draftId)} on this server` };
		const view = viewForParticipant(room, memberId);
		if (view.viewer.kind !== 'seat') return { ok: false, error: `you have no seat in draft ${JSON.stringify(draftId)}` };
		return { ok: true, pool: view.viewer.pool, notes: notesForParticipant(room, memberId) };
	};
}

/* ── what a room holds for each player ───────────────────────────────── */

/** The one game type a table is built for. `draft` rooms are a later wave. */
const CONSTRUCTED = 'constructed-1v1';

/**
 * A table's own seat count, from its room's registered `GameTypeSpec`'s `table.seats`: both of
 * Magic's own types, always 2 (a Forge match, however big the room). Only a Magic room has tables
 * (`tableFor`).
 */
function tableSeatCount(room: Pick<RoomViewLike, 'gameType'>): number {
	return gameTypeSpec(room.gameType)?.table?.seats ?? 2;
}

/**
 * The same bound, before any room is known: `POST …/sit`'s body is parsed
 * before the room is loaded, so it cannot read a room's own spec yet. Reads
 * `CONSTRUCTED`'s — a seat past it still answers plainly here rather than
 * failing confusingly once the room is read; a seat `tableSeatCount` would
 * refuse for THIS room is caught there regardless.
 */
function bodySeatBound(): number {
	return gameTypeSpec(CONSTRUCTED)?.seats.max ?? 2;
}

/** The same answer for a room that does not exist and one you are not in. */
const NO_ROOM = 'no such room';

/**
 * One member's state at a table, as it is persisted through lane A's
 * `setPlayerState`. Opaque to the lobby, owned here, and read back defensively
 * (`readPlayerState`) because it survives a restart and a deploy.
 */
interface TableDeck {
	/** The choice as the player sent it, so their picker can be restored. */
	choice: { deck: DeckRef; rules: DeckRules };
	/** The verdict the gate gave when the deck was loaded, without the text. */
	verdict: Omit<SeatVerdict, 'text'>;
	/** The checked `.dck`, byte for byte. Never sent to a browser. */
	text: string;
}

/**
 * What a SEAT holds, which may or may not be a deck yet. Who sits where, and
 * their Readys, are the room's (`TablesRooms.seats`); this is the rest. Sitting
 * is its own act since 2026-10-12 (the operator: a crowded watchparty room
 * needs a way to take a seat that is not a race on the deck picker), so
 * `deck` is null between `POST …/sit` and the first `PUT …/deck`. Rows
 * written before that day were flat — `choice`/`verdict`/`text` at the top —
 * and `readPlayerState` migrates them on read, because they survive a deploy.
 * A row from before the room held the seats still carries `table`,
 * `seatedAt` and `ready`, which nothing reads.
 */
interface TablePlayerState {
	v: 1;
	deck: TableDeck | null;
	/**
	 * The seat's REGISTERED deck: the load it held when its series began, kept
	 * whole (choice, verdict, text) so it can be put back. Two jobs:
	 *
	 *   - the sideboard-legality baseline `PUT …/deck` checks a resubmission
	 *     against during `sideboarding` (`sideboardIssue`, on its `text`);
	 *   - MTG's rule that sideboarding lasts one match: once the table's series
	 *     is `done`, the seat goes back to this load (`recordGame`), a library
	 *     deck as that library deck and a drafted one as the drafted one.
	 *
	 * Taken when a series' first game starts and kept through a bo1 Rematch's
	 * sideboarding step, so the sideboarded 75 never becomes the registered
	 * deck. A row persisted before this held the `.dck` text alone: it still
	 * serves as the baseline, and there is nothing to put back.
	 */
	seriesDeck: TableDeck | string | null;
	/**
	 * The AI's `.dck` against the AI, held beside its one human's seat: the ONE
	 * place the bot's deck lives, in every mode. A dealt table (All Random, each
	 * Gauntlet game) writes it with the deal (`dealDecks`); anywhere else the
	 * start that begins a series draws it and every later game of that series
	 * plays it (the operator, 2026-10-21: "if rematch is clicked, yes the bot
	 * keeps the same deck. if we go back to room then it picks a new deck").
	 */
	aiDeck?: string;
}

/**
 * A seat's deck as its OWNER reads it at the table (`tableView`): no `.dck`
 * text, and its faults as a count. Nobody else is ever sent this.
 */
function ownDeckView(deck: TableDeck | null): { name: string; rulesName: string; legal: boolean; issueCount: number; choice: TableDeck['choice'] } | null {
	if (deck === null) return null;
	const { deckName: name, rulesName, legal, issues } = deck.verdict;
	return { name, rulesName, legal, issueCount: issues.length, choice: deck.choice };
}

/** The registered deck's text, whichever shape the row holds it in. */
function seriesTextOf(state: TablePlayerState): string | null {
	return typeof state.seriesDeck === 'string' ? state.seriesDeck : (state.seriesDeck?.text ?? null);
}

/**
 * `GameHooks.holdsSeriesDeck`: the seat still holds the deck it registered for
 * its series, so a finished Bo1 is still open to a Rematch. A deck change, and
 * the format or mode change that drops the hold, both end it.
 */
export function holdsSeriesDeck(raw: unknown): boolean {
	const state = readPlayerState(raw);
	return state !== null && state.deck !== null && state.deck.text === seriesTextOf(state);
}

/** A seated player whose seat holds a deck: what a start needs. */
interface LoadedPlayer extends TablePlayer {
	deck: TableDeck;
}

/**
 * `{ deck }`, and nothing else — least of all `rules`.
 *
 * A body that names `rules` is refused rather than accepted and ignored: a
 * caller who believes they chose the pool has to be told they did not, and the
 * sentence says who did. `gate.ts`'s `parseDeckRef` is what reads the deck, so
 * `{ library }` and `{ dck }` mean here exactly what they mean everywhere else.
 */
function parseDeckBody(raw: unknown): { ok: true; deck: DeckRef; table: unknown } | { ok: false; error: string } {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'body is { deck }' };
	for (const key of Object.keys(raw as Record<string, unknown>)) {
		if (key === 'deck' || key === 'table') continue;
		return {
			ok: false,
			error:
				key === 'rules'
					? "body: unknown field rules — a table's rules are its room's format, which only the room leader changes"
					: `body: unknown field ${key}`,
		};
	}
	const deck = parseDeckRef((raw as { deck?: unknown }).deck, 'body.deck');
	return deck.ok ? { ok: true, deck: deck.value, table: (raw as { table?: unknown }).table } : { ok: false, error: deck.error };
}

/**
 * `{}` or `{ table }` — what `/sit` and `/stand` take, neither of which has
 * anything else to say.
 */
function parseTableBody(raw: unknown): { ok: true; table: unknown } | { ok: false; error: string } {
	if (raw === undefined) return { ok: true, table: undefined };
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'body is {} or { table }' };
	const extra = Object.keys(raw as Record<string, unknown>).find((k) => k !== 'table');
	if (extra !== undefined) return { ok: false, error: `body: unknown field ${extra}` };
	return { ok: true, table: (raw as { table?: unknown }).table };
}

/** `POST …/sit`'s body: `parseTableBody`'s, plus the seat to take (absent: the first free one). */
function parseSitBody(raw: unknown): { ok: true; table: unknown; seat: number | undefined } | { ok: false; error: string } {
	if (raw === undefined) return { ok: true, table: undefined, seat: undefined };
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'body is {} or { table?, seat? }' };
	const { seat, ...rest } = raw as { seat?: unknown };
	if (seat !== undefined && (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 0 || seat >= bodySeatBound())) {
		return { ok: false, error: `seat must be a seat number below ${bodySeatBound()}` };
	}
	const table = parseTableBody(rest);
	return table.ok ? { ...table, seat } : table;
}

function readDeck(raw: unknown): TableDeck | null {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
	const d = raw as Partial<TableDeck>;
	if (typeof d.text !== 'string') return null;
	if (typeof d.verdict !== 'object' || d.verdict === null || typeof d.verdict.legal !== 'boolean') return null;
	if (typeof d.choice !== 'object' || d.choice === null) return null;
	return { choice: d.choice, verdict: d.verdict, text: d.text };
}

/** What a seat holds before anything is loaded into it. */
const EMPTY_SEAT: TablePlayerState = { v: 1, deck: null, seriesDeck: null };

function readPlayerState(raw: unknown): TablePlayerState | null {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
	const s = raw as Partial<TablePlayerState> & Partial<TableDeck>;
	if (s.v !== 1) return null;
	const seriesDeck = typeof s.seriesDeck === 'string' ? s.seriesDeck : readDeck(s.seriesDeck);
	const ai = typeof s.aiDeck === 'string' ? { aiDeck: s.aiDeck } : {};
	// A row written before seats were their own act: the deck's fields sit flat
	// at the top. It still reads as a seat that holds that deck.
	const deck = 'deck' in s ? (s.deck === null ? null : readDeck(s.deck)) : readDeck(s);
	return { v: 1, deck, seriesDeck, ...ai };
}

/** The players whose seats hold a deck, in seat order; a seat without one is left out. */
function loadedOf(players: TablePlayer[]): LoadedPlayer[] {
	const out: LoadedPlayer[] = [];
	for (const p of players) if (p.state.deck !== null) out.push({ ...p, deck: p.state.deck });
	return out;
}

interface TablePlayer {
	/** The room's member row, verbatim — `playersOf` does not rebuild it. */
	member: RoomViewLike['members'][number];
	state: TablePlayerState;
	ready: boolean;
	/** Which of the table's seats they sit in. Their index in `playersOf` is the match's seat, which skips an empty one. */
	seat: number;
}

/**
 * The (at most two) players at ONE of a room's tables, in seat order (the
 * room's `seats`), each with what their seat holds.
 *
 * `tableId` defaults to the room's FIRST table — every request without a
 * `table` field means `tables[0]` (the wire contract).
 */
function playersOf(rooms: TablesRooms, room: RoomViewLike, tableId: string = room.tables[0]!.id): TablePlayer[] {
	return rooms.seats(room.id, tableId).flatMap(({ memberId, ready, seat }) => {
		const member = room.members.find((m) => m.id === memberId);
		if (member === undefined) return [];
		return [{ member, state: readPlayerState(rooms.playerState(room.id, memberId)) ?? EMPTY_SEAT, ready, seat }];
	});
}

/**
 * Tell the room's running match that the seat a member holds has a new face. The
 * avatar itself stays in the room (`TablesHandle.seatAvatar` is how the match
 * reads it); this only says when to re-send the roster. A member with no seat
 * there (not claimed, no match, match gone) is a no-op.
 */
export function relayAvatarToMatch(rooms: TablesRooms, registry: TablesMatches | null, change: { roomId: string; memberId: string }): void {
	if (registry === null) return;
	const room = magicView(rooms.get(change.roomId));
	if (room === undefined) return;
	// Every table with a live match, not only the first (wave 71): a member
	// holds at most one seat at a time, but checking every table is cheap and
	// correct even if that ever changes.
	for (const table of room.tables) {
		if (table.matchId === null) continue;
		const match = registry.get(table.matchId);
		if (match === undefined || (match.status !== 'starting' && match.status !== 'running')) continue;
		const seat = match.seatOf(change.memberId);
		if (seat === null) continue;
		match.seatAvatarChanged(seat);
	}
}

export function attachTables(api: Router, deps: TablesDeps): TablesHandle {
	const log = deps.log ?? defaultLog;
	const { library } = deps;
	const random = deps.random ?? secureRandom;
	log({ evt: 'library', formats: library.formats.length, decks: library.decks.length, faults: library.faults });

	/**
	 * The gate, as ONE NAMED PERSON sees it. `contextFor(me)` checks a deck
	 * against my pool; `contextFor(theOtherPlayer)` against theirs. Nothing here
	 * takes a request, so there is no way to check somebody else's deck against
	 * the requester's pool by forgetting to pass an argument.
	 */
	const contextFor = (memberId: string): GateContext => ({
		library,
		draftPool: draftPoolForMember(memberId, deps.draftRooms),
	});

	/** The gate as the CALLER sees it: for the routes whose deck is the caller's own. */
	const context = (req: Request): GateContext => contextFor(httpCaller(req));

	/* ── the catalog ────────────────────────────────────────────────── */

	const tables = express.Router();
	tables.use(express.json({ limit: '256kb' }));

	tables.get('/formats', (_req: Request, res: Response) => {
		res.json({
			formats: [
				// Free pick (`FREE_PICK`): a pool row so every browser can name it, with
				// no sets and no cards of its own — the whole library is its list.
				{
					id: FREE_PICK,
					name: ROOM_KIND_LABELS.free,
					effective: '',
					sets: [],
					banned: [],
					cardCount: 0,
					source: 'free',
					family: 'standard',
				},
				...library.formats.map((f) => ({
					id: f.id,
					name: f.fixture.name,
					effective: f.fixture.effective,
					sets: f.fixture.sets,
					banned: f.fixture.banned,
					cardCount: f.fixture.cards.length,
					source: f.fixture.source,
					// The era's ruleset family (w48 §U) — the UI groups its tabs on
					// THIS, never on a parsed name.
					family: f.family,
				})),
			],
		});
	});

	// The deck library is read once at boot and never changes, so its answer is serialized once too:
	// 1,459 decks with every main and sideboard line cost 12-15 ms of the event loop live matches
	// share, on every request, and Express hashed the whole body again for its ETag.
	let decksAnswer: PreparedJson | null = null;
	tables.get('/decks', (_req: Request, res: Response) => {
		decksAnswer ??= prepareJson(
			{
				decks: library.decks.map((d) => ({
					id: d.id,
					collection: d.collection,
					era: d.era,
					name: d.deck.name,
					// The name's two halves as the library records them, so a screen
					// never splits a label to find who played the deck.
					archetype: d.deck.archetype,
					pilot: d.deck.pilot,
					format: d.deck.format,
					date: d.deck.date,
					provenance: d.deck.provenance,
					citation: d.deck.citation,
					...deckLines(d),
				})),
			},
			'decks',
		);
		sendPrepared(res, decksAnswer);
	});

	// The library and the frozen pools are fixed for the life of the process,
	// so an era's answer is computed once and served from here after that.
	const legalByFormat = new Map<string, string[]>();
	tables.get('/legal/:format', (req: Request, res: Response) => {
		const format = String(req.params.format);
		let ids = legalByFormat.get(format);
		if (ids === undefined) {
			const swept = legalLibraryDecks(format, context(req));
			if ('error' in swept) {
				res.status(400).json({ error: swept.error });
				return;
			}
			ids = swept.ids;
			legalByFormat.set(format, ids);
		}
		res.json({ format, legal: ids });
	});

	tables.post('/check', (req: Request, res: Response) => {
		const parsed = parseSeatRequest(req.body, 'body');
		if (!parsed.ok) {
			res.status(400).json({ error: parsed.error });
			return;
		}
		// A drafted deck the request names no rules for is checked by its pod's room ruleset, as its table will check it.
		const { rules } = parsed.value;
		const seat = rules.kind === 'draft' && rules.deck === undefined ? { ...parsed.value, rules: draftRulesOf(rules.draftId) } : parsed.value;
		const verdict = checkSeat(seat, context(req));
		if ('error' in verdict) {
			res.status(400).json({ error: verdict.error });
			return;
		}
		res.json(publicVerdict(verdict));
	});

	/* ── a room's table: one slot per player, each their own ────────── */

	const rooms = deps.rooms ?? null;

	/**
	 * A testing room, to a non-admin, is as if it did not exist — one guard
	 * for every `/rooms/:roomId…` route on this router, same discipline as
	 * `http/rooms.ts`'s own `rooms.param('id', …)`. Checked here rather than
	 * per route because every route below reaches a room through this one
	 * param name.
	 */
	tables.param('roomId', (req: Request, res: Response, next: NextFunction, roomId: string) => {
		const room = magicView(rooms?.get(roomId));
		if (room !== undefined && room.testing === true && !isAdmin(req)) return notFound(res);
		next();
	});

	// Q6: a seat's avatar is its holder's, read from the room. A member who changes
	// theirs mid-match is heard by the room alone, so the match is told to re-send
	// its roster. Subscribed here because this is the one file that holds both the
	// room registry and play's match registry.
	rooms?.onAvatarChange?.((change) => {
		relayAvatarToMatch(rooms, deps.matches?.() ?? null, change);
	});

	// A Gauntlet deals each game's decks the way All Random does (`dealDecks`),
	// and readies the seat: from there the match starts as any room match does.
	const gauntletRooms = rooms?.gauntlet !== undefined && rooms.setGauntlet !== undefined ? rooms : null;
	const gauntlets: GauntletHandle | null =
		gauntletRooms === null
			? null
			: attachGauntlet(tables, {
					rooms: {
						get: (id) => magicView(gauntletRooms.get(id)),
						list: () => gauntletRooms.list().flatMap((r) => magicView(r) ?? []),
						gauntlet: (id, tableId) => gauntletRooms.gauntlet!(id, tableId),
						setGauntlet: (id, g, tableId) => gauntletRooms.setGauntlet!(id, g, tableId),
						tournamentPairingOf: (id, tableId) => gauntletRooms.tournamentPairingOf?.(id, tableId) ?? null,
					},
					library,
					// `tableId` defaults to `tables[0]`'s — a plain (non-tournament)
					// Gauntlet room's only one, same as always; a tournament table's
					// own moves (`http/gauntlet.ts`'s routes) always pass the real one.
					seated: (room, tableId = room.tables[0]!.id) => playersOf(gauntletRooms, room as RoomViewLike, tableId).map((p) => ({ memberId: p.member.id, name: p.member.name, ready: p.ready })),
					setReady: (room, memberId, ready, tableId = room.tables[0]!.id) => void gauntletRooms.setSeatReady(room.id, tableId, memberId, ready),
					dealGame: (dealt, decks, players, era, tableId) => {
						const room = magicView(gauntletRooms.get(dealt.id));
						if (room === undefined) return;
						const table = tableId === undefined ? room.tables[0] : room.tables.find((t) => t.id === tableId);
						if (table === undefined) return;
						const out = dealDecks(room, table.id, playersOf(gauntletRooms, room, table.id), decks, era, { vsBot: players[1].memberId === null, ready: true });
						if (!out.ok) log({ evt: 'gauntlet-deal-failed', room: room.id, error: out.error });
					},
					callerOf: httpCaller,
					random: deps.random ?? secureRandom,
					log,
					...(deps.schedule === undefined ? {} : { schedule: deps.schedule }),
				});
	gauntlets?.resume();

	/**
	 * A seated drafter's saved build, already checked against their own pool
	 * (`draftPoolForMember`, the SAME per-person resolution every other
	 * drafted-pool check in this file uses) — "C's store plus the gate's
	 * draft check" (wave 72 §P). `null` for no saved deck, or one that fails
	 * the check — `GameHooks.built`/`.seatState` both read it the same way.
	 * Checked by the pod's room ruleset (`draftRulesOf`), as its table will be.
	 */
	function builtDeckVerdict(podId: string, memberId: string): { text: string; verdict: SeatVerdict; rules: DeckRules } | null {
		const draftRooms = deps.draftRooms;
		if (draftRooms === null) return null;
		const room = draftRooms.find(podId);
		if (room === undefined) return null;
		const dck = builtDeckOf(room, memberId);
		if (dck === null) return null;
		const rules = draftRulesOf(podId);
		const verdict = checkSeat({ deck: { dck }, rules }, contextFor(memberId));
		if ('error' in verdict || !verdict.legal) return null;
		return { text: verdict.text, verdict, rules };
	}

	/**
	 * A pod's drafted-pool rules, with its room ruleset's deck part laid over Limited's (`rulesetDeckOf`).
	 * The ruleset comes off the stored room (`rulesetOf`), never its view: building a pod room's view
	 * asks `GameHooks.built`, which asks this.
	 */
	function draftRulesOf(draftId: string): DeckRules {
		return { kind: 'draft', draftId, ...rulesetDeckOf(rooms?.rulesetOf(podOfDraftId(draftId).roomId)) };
	}

	/** `GameHooks.currentTournamentDeck`'s own doc: this entrant's deck right now, for a lock's snapshot or a bot game's deal. */
	function currentTournamentDeck(roomId: string, entrant: string): TableDeck | null {
		if (rooms === null) return null;
		const room = magicView(rooms.get(roomId));
		if (room === undefined) return null;
		const pool = randomPoolOf(room);
		// All Random: one fresh deal per entrant (human or AI), never a held one —
		// the lock is the FIRST time this entrant ever gets a deck.
		if (pool !== null) {
			const drawn = drawRandomDeck(random, pool, library);
			return drawn === null ? null : tableDeckOfLibrary(drawn.deckId, { kind: 'standard', format: drawn.era }, entrant);
		}
		// Classic. A historical replay room's entrant replays the deck the
		// real event's player played: the driver's assignment wins over every
		// draw, checked in its owner's context by `tableDeckOfLibrary` exactly
		// as a drawn one is, so an assignment naming a deck illegal in the
		// room's era is refused by the same gate rather than slipping through.
		const assigned = room.aiDeckAssignments?.[entrant];
		if (assigned !== undefined) {
			return tableDeckOfLibrary(assigned, rulesOf(gameOf(room).format), entrant);
		}
		// An AI entrant is dealt the same way `startFromRoom`'s vs-bot
		// fallback deals one; a human's is whatever they already loaded (the
		// lock's own `hasLegalSeatDeck` gate already required it to be legal).
		if (isAiEntrant(entrant)) {
			const id = pickLibraryBotDeckId(gameOf(room).format, entrant);
			return id === null ? null : tableDeckOfLibrary(id, rulesOf(gameOf(room).format), entrant);
		}
		return readPlayerState(rooms.playerState(roomId, entrant))?.deck ?? null;
	}

	/**
	 * The deck a draft pod's bot plays, at a table or in a bot game: its own drafted pool, built as the
	 * AI's deck against a solo drafter always was (`botDeck.ts`). Null when no bot drafted that seat.
	 */
	function draftedBotDeck(draftId: string, seat: number): string | null {
		const draft = deps.draftRooms?.find(draftId);
		const pool = draft === undefined ? null : botPoolAt(draft, seat);
		return draft === undefined || pool === null || pool.length === 0 ? null : withDraftNotes(botDeckText(pool, 'Bot draft'), notesAt(draft, seat));
	}

	/** A bot game's side's `.dck` text, from where the room says it comes (`BotDeckSource`); null when there is none. */
	function botGameDeck(roomId: string, entrant: string, source: BotDeckSource): string | null {
		if (source.kind === 'drafted') return draftedBotDeck(source.draftId, source.seat);
		return (source.kind === 'locked' ? readDeck(source.deck) : currentTournamentDeck(roomId, entrant))?.text ?? null;
	}

	// Wave 72 §P: this file is the one place that holds both `room/lobby.ts`'s
	// `Lobby` (as `rooms`) and `draftRooms`/the gate, so it is where `GameHooks`'s
	// own doc describes the hooks being built. ONE object, registered under
	// BOTH of Magic's own game types below (`useGameType`): a draft pod and a
	// constructed tournament already share every one of these questions
	// (`usesPod` is the one question for both).
	const magicHooks: GameHooks = {
		holdsSeriesDeck,
		// `nameOf` is this file's own say in ONE source's bare name, independent
		// of any `DraftRoom` — a room still in its lobby has not built one yet
		// (`draftRooms.ts`'s `nameOf`).
		roundNamesOf(plan) {
			const nameOf = (source: PoolSource): string => deps.draftRooms?.nameOf(source) ?? (source.kind === 'cube' ? source.cubeId : source.code);
			return roundNamesOf(plan, nameOf);
		},
		draftComplete(podId) {
			const room = deps.draftRooms?.find(podId);
			return room !== undefined && stateOf(room).status === 'complete';
		},
		built(podId, memberId) {
			return builtDeckVerdict(podId, memberId) !== null;
		},
		handOverDraft(podId, from, to) {
			deps.draftRooms?.handOver(podId, from, to);
		},
		seatState(podId, memberId) {
			const built = builtDeckVerdict(podId, memberId);
			if (built === null) return null;
			const { text, verdict, rules } = built;
			const { text: _text, ...verdictWithoutText } = verdict;
			const state: TablePlayerState = {
				v: 1,
				deck: { choice: { deck: { dck: text }, rules }, verdict: verdictWithoutText, text },
				seriesDeck: null,
			};
			return state;
		},
		hasLegalSeatDeck(roomId, memberId) {
			const room = magicView(rooms?.get(roomId));
			if (room === undefined) return false;
			const deck = readPlayerState(rooms?.playerState(roomId, memberId))?.deck;
			return deck !== null && deck !== undefined && deck.verdict.legal;
		},
		currentTournamentDeck,
		pilotOf: (deckId) => library.deck(deckId)?.deck.pilot,
		seatTournamentDeck(roomId, tableId, entrant, deck) {
			if (rooms === null) return;
			const room = magicView(rooms.get(roomId));
			const table = room?.tables.find((t) => t.id === tableId);
			if (room === undefined || table === undefined) return;
			const locked = deck === null ? null : readDeck(deck);
			// An AI entrant never holds its own seat (`#newPodTable`'s own doc): its
			// deck rides its human partner's `aiDeck`, exactly as a vs-bot table
			// already works. `per-round` clears it so the table's OWN start (the
			// vs-bot fallback, or a kept/drafted deck) deals it fresh, same as a
			// non-tournament vs-bot table already does.
			if (isAiEntrant(entrant)) {
				const humanId = playersOf(rooms, room, tableId)[0]?.member.id;
				if (humanId === undefined) return;
				const state = readPlayerState(rooms.playerState(roomId, humanId)) ?? EMPTY_SEAT;
				if (locked === null) {
					const { aiDeck: _drop, ...rest } = state;
					rooms.setPlayerState(roomId, humanId, rest);
				} else {
					rooms.setPlayerState(roomId, humanId, { ...state, aiDeck: locked.text });
				}
				return;
			}
			// A human entrant: `locked` replays the snapshot verbatim; `per-round`
			// clears the hold so Classic's `PUT …/deck` is required again and All
			// Random's own ready-time deal (`dealRandom`) sees no held deck to keep.
			// Their AI partner's deck is the AI branch's alone: a pairing seats its
			// AI first when the AI's seat sorts first, and this must not wipe it.
			const partner = readPlayerState(rooms.playerState(roomId, entrant))?.aiDeck;
			const ai = partner === undefined ? {} : { aiDeck: partner };
			rooms.setPlayerState(roomId, entrant, locked === null ? { v: 1, deck: null, seriesDeck: null, ...ai } : { v: 1, deck: locked, seriesDeck: null, ...ai });
		},
		// Two AI entrants paired together play it out on play's registry, which exists only after this runs
		// (`deps.matches`), so each game asks for it when it plays. A full server, or a host that went away
		// mid-game, is asked again until the game's clock runs out (`playUntilResult`); anything else
		// without a result is the room's to settle.
		// Absent when `deps.matches` is undefined: `GameHooks.playBotGame`'s own doc, two AI entrants
		// paired together settle at once instead.
		...(deps.matches === undefined
			? {}
			: {
					async playBotGame(ask) {
						const decks = ask.players.map((entrant, i) => botGameDeck(ask.roomId, entrant, ask.decks[i]!));
						if (decks[0] === null || decks[1] === null) {
							log({ evt: 'bot-game-no-deck', room: ask.roomId, round: ask.round, players: ask.players, missing: ask.players.filter((_, i) => decks[i] === null) });
							return null;
						}
						const pair: [string, string] = [decks[0], decks[1]];
						const outcome = await playUntilResult(
							(remainingMs): Promise<BotGameOutcome> => {
								const registry = deps.matches?.() ?? null;
								if (registry === null) return Promise.resolve({ ok: false, why: 'capacity', error: 'play is not attached yet' });
								if (registry.botGame === undefined) return Promise.resolve({ ok: false, why: 'failed', error: 'this registry plays no bot game' });
								return registry.botGame({ names: ask.names, decks: pair, bestOf: ask.bestOf }, remainingMs);
							},
							{ timeoutMs: BOT_GAME_TIMEOUT_MS, retryMs: BOT_GAME_RETRY_MS },
						);
						if (outcome.ok) return { wins: outcome.wins, gameMs: outcome.gameMs };
						log({ evt: 'bot-game-no-result', room: ask.roomId, round: ask.round, players: ask.players, why: outcome.why, error: outcome.error });
						return null;
					},
				}),
	};
	rooms?.useGameType?.('constructed-1v1', magicHooks);
	rooms?.useGameType?.('draft', magicHooks);
	deps.draftRooms?.setPodLookup((podId) => rooms?.podDraft?.(podId) ?? null);

	/**
	 * The room this caller may act in, or null with `NO_ROOM` answered. One
	 * answer covers "no such room" and "you are not in it": a different one
	 * would say which rooms exist to someone who is in none of them.
	 */
	function tableFor(req: Request, res: Response, roomId: string): { room: RoomViewLike; me: string } | null {
		// A room of a game Magic does not play has no table: it is no room here.
		const room = magicView(rooms?.get(roomId));
		const me = httpCaller(req);
		if (room === undefined || !room.members.some((m) => m.id === me)) {
			notFound(res);
			return null;
		}
		return { room, me };
	}

	/**
	 * The table a request names, or `tables[0]` when it names none — the wire
	 * contract's rule for every table-scoped route (`?table=` on a GET, a
	 * `table` body field otherwise). A value that names no table of THIS room
	 * is its own 404, distinct from `NO_ROOM`, so a client can tell "wrong
	 * room" from "wrong table". Null once that refusal is answered.
	 */
	function resolveTable(res: Response, room: RoomViewLike, raw: unknown): RoomTable | null {
		if (raw === undefined) return room.tables[0]!;
		if (typeof raw !== 'string' || raw.trim() === '') {
			res.status(400).json({ error: 'table must be a table id' });
			return null;
		}
		const table = room.tables.find((t) => t.id === raw);
		if (table === undefined) res.status(404).json({ error: 'no such table' });
		return table ?? null;
	}

	/**
	 * Answer the table AFTER a mutation this same handler just made: the room
	 * and table are read again, falling back to what the handler already had
	 * when the registry cannot be read again.
	 */
	function answerTable(res: Response, me: string, room: RoomViewLike, table: RoomTable): void {
		const after = magicView(rooms?.get(room.id)) ?? room;
		res.json(tableView(after, me, after.tables.find((t) => t.id === table.id) ?? table));
	}

	/**
	 * A table's game ACTUALLY ended: the ledger records it, and once that
	 * makes the series `done`, every seat goes back to its registered deck
	 * (`TablePlayerState.seriesDeck`). MTG's own rule: sideboarding lasts for
	 * one match. A row with nothing to put back (a registered deck persisted
	 * as text alone, or none) keeps whatever it holds.
	 */
	function recordGame(room: RoomViewLike, table: RoomTable, matchId: string, winner: 0 | 1 | null, clock: { clockMs?: [number, number]; timedOut?: boolean } = {}): void {
		if (rooms === null) return;
		// The clock's last reading is the log's alone: every game starts from the whole clock (`clockOf`).
		rooms.recordGameResult(room.id, table.id, { matchId, winner });
		log({ evt: 'table-game-over', room: room.id, table: table.id, matchId, winner, ...clock });
		const after = magicView(rooms.get(room.id));
		gauntlets?.afterGame(room.id, { seriesOver: after?.tables.find((t) => t.id === table.id)?.series.phase === 'done', winner }, table.id);
		if (after?.tables.find((t) => t.id === table.id)?.series.phase !== 'done') return;
		restoreSeriesDecks(room.id, table.id);
	}

	/**
	 * The play body's chess clock for a table's next game (`MatchSpec.clockMs`): each seat's whole
	 * {@link GAME_CLOCK_MS}, every game of a series alike (the operator, 2026-11-07: *"20min per game,
	 * not 20min per match"*), and when it may first run (`settings.clockStart`). Nothing when the room
	 * runs no clock.
	 */
	function clockOf(room: RoomViewLike): { clockMs?: [number, number]; clockStart?: ClockStart } {
		if (rooms === null || !clockOn({ clock: room.settings.clock ?? DEFAULT_ROOM_SETTINGS.clock, tournament: room.settings.tournament === true }, room.gameType)) return {};
		return { clockMs: [GAME_CLOCK_MS, GAME_CLOCK_MS], clockStart: room.settings.clockStart ?? DEFAULT_ROOM_SETTINGS.clockStart };
	}

	/** The table's series is over: every seat goes back to its registered deck (see `recordGame`). */
	function restoreSeriesDecks(roomId: string, tableId: string): void {
		const after = magicView(rooms?.get(roomId));
		if (rooms === null || after === undefined) return;
		for (const p of playersOf(rooms, after, tableId)) {
			const registered = p.state.seriesDeck;
			if (registered === null || typeof registered === 'string') continue;
			rooms.setPlayerState(roomId, p.member.id, { ...p.state, deck: registered });
			log({ evt: 'room-deck-restored', room: roomId, table: tableId, deck: registered.verdict.deckName });
		}
	}

	/**
	 * A table's match is not live any more. **Two different letting-go's, since
	 * wave 71 (§D bullet 3):** a game that finished (`gameOutcome`: Forge called
	 * a victory and a defeat, a concede among them, or a draw) advances the
	 * series ledger (`recordGameResult` — the game is appended, a seat's `wins`
	 * may increment, the phase may become `sideboarding` or `done`); one that
	 * did not (the server stopped it, the JVM failed, or the registry has no
	 * record at all) has no outcome to record (`releaseTableMatch` — the
	 * series' phase is untouched).
	 */
	/** The table still naming `match` lets go of it (`endTableMatch`); none, nothing. */
	function endMatchOfTable(match: GameOverMatch): void {
		if (rooms === null) return;
		const room = rooms.roomOfMatch(match.id);
		const table = room?.tables.find((t) => t.matchId === match.id);
		if (room === undefined || table === undefined) return;
		endTableMatch(room, table, match.id, match);
	}

	function endTableMatch(room: RoomViewLike, table: RoomTable, matchId: string, match: Omit<GameOverMatch, 'id'> | undefined): void {
		if (rooms === null) return;
		const outcome = match?.outcome() ?? null;
		if (outcome !== null) {
			const clockMs = match?.clockLeft?.() ?? null;
			recordGame(room, table, matchId, outcome.kind === 'won' ? outcome.winner : null, {
				...(clockMs === null ? {} : { clockMs }),
				...(outcome.kind === 'won' && outcome.timedOut === true ? { timedOut: true } : {}),
			});
			return;
		}
		rooms.releaseTableMatch(room.id, table.id);
		log({ evt: 'table-match-cleared', room: room.id, table: table.id, matchId, reason: match?.status ?? 'gone' });
	}

	/**
	 * The room's match if it is still one you could play, and null otherwise —
	 * releasing a match id the registry has forgotten OR has marked finished.
	 * Rooms persist across a restart and so do matches, but only the ones play
	 * could adopt: a room whose match did not come back holds the id of a match
	 * that no longer exists, and without this could never start another one.
	 * `releaseGoneMatches` runs this over every room at boot.
	 *
	 * **`over` releases too, not only `stopped`/`failed` (R16).** A finished
	 * match sits in `over` for `overGraceMs` (ten minutes) before its host
	 * actually stops — the window that lets a disconnected player's socket
	 * still catch the final frame. Treating only `stopped`/`failed` as "not
	 * live" left a room holding a genuinely-finished match for that whole
	 * window, so reading the room during it sent a returning player straight
	 * back into the game that just ended, and kept a Rematch's Ready refused as
	 * "the match has already started". The match itself is untouched here
	 * — this only decides whether the ROOM still points at it — so a player
	 * still on the match screen mid-grace is unaffected.
	 *
	 * This is the one place in the server that can ask play's match registry
	 * about a table's match, so it is also where the table is told to let go
	 * of it (`endTableMatch`). Either way the decks stay held — a Rematch
	 * plays them again — and nobody is ready, because the start that made this
	 * match spent both Readys.
	 */
	function liveMatchId(room: RoomViewLike, table: RoomTable): string | null {
		if (table.matchId === null) return null;
		const registry = deps.matches?.() ?? null;
		// No registry to ask: report what the table holds rather than clearing it.
		if (registry === null || rooms === null) return table.matchId;
		const match = registry.get(table.matchId);
		if (match?.status === 'starting' || match?.status === 'running') return table.matchId;
		endTableMatch(room, table, table.matchId, match);
		return null;
	}

	/**
	 * The room's pool, in words, as a sentence ABOUT SOMEBODY ELSE can use it.
	 *
	 * Not `SeatVerdict.rulesName`: the draft arm writes that in the first person
	 * (`your pool from …`, because a verdict is only ever shown to the person
	 * whose deck it is), and the start refusal and the other player's row are
	 * both third-person. A pool this server does not have is named by its id
	 * rather than blank — `unknownPool` is what refuses on it.
	 */
	/**
	 * The pool a room's TABLE actually plays — `room.format` for a constructed
	 * room, and the pod's own drafted pool for a `draft` one (wave 72 §P).
	 *
	 * `room.format` is a constructed room's own setting (`PATCH /api/rooms/:id
	 * { format }`) and nothing a `draft` room's leader ever points at its own
	 * pod with — there was no table route to need that before this wave, so
	 * it is typically some unrelated frozen era. A pod's tables play the pod
	 * EVERYONE THERE drafted, and `room.id` IS that pod's id (wave 23's "one
	 * door, one id"), so this never has to ask the draft registry which pod a
	 * draft room's table plays.
	 */
	function effectivePoolOf(room: RoomViewLike): string {
		return room.gameType === 'draft' ? draftPoolId(room.id) : gameOf(room).format;
	}

	const poolName = (pool: string): string => poolLabel(pool, library, 'their');

	/**
	 * Both seats ready, a match live, or a Gauntlet drawn and not yet decided:
	 * the table is nobody's to leave. The ruling (2026-10-12): "players should
	 * be able to give up their seat, but not after both players are ready. when
	 * both players are ready and the match is initiated then they are locked in
	 * until they concede". A decided series or Gauntlet holds nothing (ruling 13).
	 */
	function tableLocked(room: RoomViewLike, players: TablePlayer[], matchId: string | null, tableId: string): boolean {
		return matchId !== null || (players.length >= tableSeatCount(room) && players.every((p) => p.ready)) || gauntlets?.holdsTable(room, tableId) === true;
	}

	/**
	 * The table as ONE caller may see it: every seat's name and ready flag, and
	 * the caller's own deck — never anybody else's.
	 *
	 * The operator, 2026-10-21: *"don't reveal the deck that someone has picked
	 * in constructed rooms, that's giving away information. just showing whether
	 * or not they are ready is good enough."* So another seat carries no deck
	 * field at all — not its name, its legality, its fault count or its choice —
	 * for the other player and for a member with no seat alike. Ready is enough
	 * to know who is being waited on, and it already implies a legal deck:
	 * `POST …/ready` refuses without one, and every deck load clears it.
	 *
	 * Your own deck's faults are a count; the list is named once, by the
	 * refusal when you try to ready.
	 */
	function tableView(room: RoomViewLike, me: string, table: RoomTable): Record<string, unknown> {
		// `liveMatchId` FIRST: it can write the table (`recordGameResult` /
		// `releaseTableMatch`), and `playersOf` has to read the room AFTER that
		// write or this very response could describe a room it also reports as
		// changed (R16).
		const matchId = liveMatchId(room, table);
		const players = rooms === null ? [] : playersOf(rooms, room, table.id);
		return {
			room: {
				id: room.id,
				name: room.name,
				gameType: room.gameType,
				// The pool both decks are checked in — a pod's own drafted pool for a
				// draft room (`effectivePoolOf`), `room.format` otherwise. The screen
				// shows it, and only the leader's copy of the screen may change it
				// (`PATCH /api/rooms/:id`) for a constructed room. A dealt All Random
				// table's is the era its decks came from (`tablePoolOf`).
				format: tablePoolOf(room, players),
				// The pod behind a drafted pool, or null for a frozen era. Derived from
				// `format` and sent anyway, so a client does not have to know the
				// spelling of the prefix to draw a table on a drafted pool.
				draftId: draftIdOfPool(effectivePoolOf(room)),
				matchId,
				seats: tableSeatCount(room),
				// The operator's ruling (2026-10-12): once both players are ready, or a
				// match is live, the seats are locked and nobody stands up. One fact,
				// so the screen draws Stand up disabled from the same bit the server
				// refuses on (`tableLocked`).
				locked: tableLocked(room, players, matchId, table.id),
				// The table's series phase, read AFTER `liveMatchId`'s own write, so a
				// table read that just recorded a game already says where it led. A
				// screen that follows the table learns of a move into `sideboarding`
				// here even when nobody's ready flag changed: the agreement that
				// begins it spends both Readys, so the flags read as they did before.
				phase: magicView(rooms?.get(room.id))?.tables.find((t) => t.id === table.id)?.series.phase ?? table.series.phase,
			},
			// `player` is "I have a deck at this table"; `leader` is "this room's
			// settings are mine to change". A member can be either, both or neither,
			// and no client can derive the second one for itself: `room.leader` is a
			// hashed ParticipantId and nothing tells a caller which id is theirs.
			you: { player: players.some((p) => p.member.id === me), leader: room.leader === me },
			// In seat order. `seat` is the seat they sit in, which a screen draws them at; with the
			// first seat empty, the one player's `seat` is 1.
			players: players.map((p) => ({
				seat: p.seat,
				name: p.member.name,
				// The character this player picked in watchparty's room, when they
				// have one. Not caller-scoped: a face is not hidden information, and
				// both seats already see each other's names.
				//
				// **Spread, so the key is ABSENT rather than present-and-undefined.**
				// The done-when for this hop is "a missing one is absent rather than
				// empty", and `avatarId: p.member.avatarId` would satisfy that only
				// over JSON — an in-process reader would see the key. One shape for
				// both readers means the fallback a client writes is one check.
				...(p.member.avatarId === undefined ? {} : { avatarId: p.member.avatarId }),
				you: p.member.id === me,
				ready: p.ready,
				// Yours alone; null for a seat you took ahead of a deck, and for an
				// All Random deck not yet played (`dealtUnseen`).
				...(p.member.id === me ? { deck: dealtUnseen(room, p.state, matchId, p.member.id) ? null : ownDeckView(p.state.deck) } : {}),
			})),
		};
	}

	/**
	 * An All Random deck its player has not yet seen played: dealt (a deal registers no series deck
	 * until its game starts, `dealDecks`), or in a match still running. Its name waits for the room
	 * after the game (the operator, 2026-10-22: "we should not display the name of the chosen deck
	 * until after the game has concluded and players are back in the lobby").
	 */
	function dealtUnseen(room: RoomViewLike, state: TablePlayerState, matchId: string | null, memberId: string): boolean {
		if (randomPoolOf(room) === null) return false;
		if (matchId !== null) return true;
		if (seriesTextOf(state) !== null) return false;
		// A locked tournament seats the same deck every round, with no series deck yet: its entrant has
		// seen it once they have finished a match with it (the operator: "Show it once played"). A bye is
		// not a match.
		const lockedTournament = room.settings.tournament === true && room.settings.tournamentDecks === 'locked';
		return !(lockedTournament && (gameOf(room).pod?.results ?? []).some((r) => r.playerB !== null && (r.playerA === memberId || r.playerB === memberId)));
	}

	/** Every room route answers this, and only this, when you may not act. */
	function notFound(res: Response): void {
		res.status(404).json({ error: NO_ROOM });
	}

	/**
	 * A table is a constructed 1v1 table, OR a pod table once the pod's
	 * rounds have started (wave 72 §P — pod tables are made and seated by the
	 * server, `room/lobby.ts`'s `playPod`; players don't sit at them
	 * themselves, but every OTHER table route — ready, deck, start — works
	 * exactly as it does for a constructed room's table). Still a table once
	 * the pod is `done`: the one drafter of a pod of bots plays the AI again
	 * from it.
	 */
	/** A room made for an event seats nobody until its seats open (`Lobby.seatsShutUntil`): answered 409 here. */
	function seatsShut(room: RoomViewLike, res: Response): boolean {
		if ((rooms?.seatsShutUntil?.(room.id) ?? null) === null) return false;
		res.status(409).json({ error: SEATS_SHUT });
		return true;
	}

	function wrongGameType(room: RoomViewLike, res: Response): boolean {
		if (room.gameType === CONSTRUCTED) return false;
		if (room.gameType === 'draft' && (gameOf(room).pod?.phase === 'rounds' || gameOf(room).pod?.phase === 'done')) return false;
		res.status(409).json({ error: `this room plays ${room.gameType}, not ${CONSTRUCTED} or a pod at its tables` });
		return true;
	}

	/**
	 * The rules every deck at a table is checked against, from the table's pool
	 * (`tablePoolOf`).
	 *
	 * One RULE, both seats, whoever is asking — and for a drafted pool that rule
	 * still resolves to two different card lists, because the draft arm resolves
	 * per person (`draftPoolForMember`). The thing the room owns is the POD, not
	 * the cards: nobody at this table can be checked against a pod they did not
	 * draft in, and nobody can be checked against another player's 45.
	 */
	/** The room ruleset's deck part, for the gate's rules (`DeckRules.deck`): laid over the pool's own rules. Nothing when the room has none. */
	function rulesetDeckOf(ruleset: Ruleset | null | undefined): { deck?: RulesetDeck } {
		const deck = ruleset?.deck;
		return deck === undefined ? {} : { deck };
	}

	/** The room ruleset's starting life for play's start body (`StartMatchBody.startingLife`). Nothing when the room sets none. */
	function startingLifeOf(room: RoomViewLike): { startingLife?: number } {
		const startingLife = room.settings.ruleset?.game.startingLife;
		return startingLife === undefined ? {} : { startingLife };
	}

	function rulesOf(pool: string): DeckRules {
		if (pool === FREE_PICK) return { kind: 'free' };
		const draftId = draftIdOfPool(pool);
		return draftId === null ? { kind: 'standard', format: pool } : { kind: 'draft', draftId };
	}

	/** An All Random room's pool, or null for every other room. */
	function randomPoolOf(room: RoomViewLike): RandomPool | null {
		if (room.gameType !== CONSTRUCTED || gameOf(room).mode !== 'random') return null;
		const options = RandomOptionsSchema.safeParse(gameOf(room).modeOptions);
		return options.success ? options.data.pool : null;
	}

	/** A room whose decks the server deals rather than its seats pick: All Random and Gauntlet. */
	function dealsDecks(room: RoomViewLike): boolean {
		return randomPoolOf(room) !== null || gauntlets?.isGauntlet(room) === true;
	}

	/**
	 * The pool ONE table plays: the room's (`effectivePoolOf`), except at a table
	 * whose decks the server dealt, where it is the era they were dealt in. Every
	 * deck `dealDecks` holds records that era in its `choice.rules`, so two tables
	 * of one room play their own eras and a Rematch keeps its own.
	 */
	function tablePoolOf(room: RoomViewLike, players: TablePlayer[]): string {
		if (dealsDecks(room)) {
			for (const p of players) {
				const rules = p.state.deck?.choice.rules;
				if (rules?.kind === 'standard') return rules.format;
			}
		}
		return effectivePoolOf(room);
	}

	/**
	 * Deal `ids` (by seat) at a table, in `era`: each checked by the gate in its
	 * owner's context and held exactly as a picked Classic deck is, so everything
	 * after (the start's legality check, the registered deck, a Rematch) reads it
	 * the same way. Against the AI the second deck is held beside its one human's
	 * (`aiDeck`). `ready` readies the seats too. The one way the server puts decks
	 * in seats: All Random's deal and each Gauntlet game both come here. Answers
	 * the table's players as they stand after the deal.
	 */
	function dealDecks(
		room: RoomViewLike,
		tableId: string,
		players: TablePlayer[],
		ids: readonly string[],
		era: string,
		opts: { vsBot: boolean; ready?: boolean },
	): { ok: true; players: TablePlayer[] } | { ok: false; error: string } {
		if (rooms === null) return { ok: true, players };
		const rules: DeckRules = { kind: 'standard', format: era };
		const decks: TableDeck[] = [];
		for (const [seat, id] of ids.entries()) {
			const owner = players[seat]?.member.id ?? players[0]!.member.id;
			const verdict = checkSeat({ deck: { library: id }, rules }, contextFor(owner));
			if ('error' in verdict) return { ok: false, error: verdict.error };
			if (!verdict.legal) return { ok: false, error: refusalLine(seat, verdict) };
			decks.push({ choice: { deck: { library: id }, rules }, verdict: publicVerdict(verdict), text: verdict.text });
		}
		for (const [seat, p] of players.entries()) {
			// A deal registers no series deck: its first game does (`startFromRoom`), so the last series'
			// deck neither names this one before it is played (`dealtUnseen`) nor is what the seat goes back to.
			const state: TablePlayerState = { ...p.state, deck: decks[seat]!, seriesDeck: null };
			if (opts.vsBot) state.aiDeck = decks[1]!.text;
			else delete state.aiDeck;
			rooms.setPlayerState(room.id, p.member.id, state);
			if (opts.ready !== undefined) rooms.setSeatReady(room.id, tableId, p.member.id, opts.ready);
		}
		return { ok: true, players: playersOf(rooms, room, tableId) };
	}

	/** Whether an All Random room keeps each table's first deal for every game (`RandomOptions.lock`). */
	function randomLocked(room: RoomViewLike): boolean {
		const options = RandomOptionsSchema.safeParse(gameOf(room).modeOptions);
		return options.success && options.data.lock === true;
	}

	/**
	 * Deal an All Random table (rulings 3 and 4): one random era of the room's
	 * pool, and a different deck from it for each seat, the AI's included.
	 * A series keeps its deal: between its games (a Rematch's sideboarding
	 * included) the seats play the decks they hold (the operator, 2026-10-23:
	 * "if rematch is clicked we go to sideboarding then the next game with the
	 * same deck. re-randomize should only be considered when back in the lobby
	 * and a game is not inprogres anymore"). So does a Rematch (`rematch`, the
	 * result screen's own press) of a decided series. Each new series started
	 * from the room deals fresh, unless the room locks its decks: then a table
	 * whose seats already hold theirs plays the same two. A tournament's table always keeps what it holds: a
	 * locked tournament seats each entrant's locked deck there, and a per-round
	 * one seats none, so its first game deals (the operator: "Bo3 for
	 * classic/all-random means same deck", `tournament-mode-plan.md`).
	 *
	 * A no-op for any other room.
	 */
	function dealRandom(
		room: RoomViewLike,
		tableId: string,
		players: TablePlayer[],
		vsBot: boolean,
		rematch: boolean,
	): { ok: true; players: TablePlayer[] } | { ok: false; error: string } {
		const pool = randomPoolOf(room);
		if (pool === null || rooms === null) return { ok: true, players };
		const held = players.every((p) => p.state.deck !== null) && (!vsBot || players[0]?.state.aiDeck !== undefined);
		const phase = magicView(rooms.get(room.id))?.tables.find((t) => t.id === tableId)?.series.phase;
		const midSeries = phase === 'sideboarding' || phase === 'between';
		if (held && (midSeries || rematch || randomLocked(room) || room.settings.tournament === true)) return { ok: true, players };
		const draw = drawRandomDecks(random, pool, library);
		if (draw === null) return { ok: false, error: `no ${pool} era holds two decks` };
		const dealt = dealDecks(room, tableId, players, draw.decks, draw.era, { vsBot });
		if (dealt.ok) log({ evt: 'room-random-dealt', room: room.id, table: tableId, pool, era: draw.era, decks: draw.decks, ...(vsBot ? { opponent: 'ai' } : {}) });
		return dealt;
	}

	/**
	 * A random legal library deck id for `pool`, in `owner`'s own context — or
	 * `null` when none is legal. The one place a bot's library deck is drawn:
	 * `startFromRoom`'s vs-bot fallback (no drafted or kept deck), and the
	 * tournament lock/round's own AI-entrant Classic deck
	 * (`currentTournamentDeck`'s own doc).
	 */
	function pickLibraryBotDeckId(pool: string, owner: string): string | null {
		const swept = legalLibraryDecks(pool, contextFor(owner));
		const offered = 'error' in swept ? [] : swept.ids;
		// `Math.random`, not the injected `random` — unchanged from before this
		// was extracted into its own function (`tables.test.ts`'s own vs-bot
		// Rematch test pins `Math.random` specifically to prove a re-draw
		// cannot land on the same deck by luck).
		return offered.length === 0 ? null : offered[Math.floor(Math.random() * offered.length)]!;
	}

	/** `pickLibraryBotDeckId`'s text, for `startFromRoom`'s vs-bot fallback, which never needs the TableDeck wrapper. */
	function pickLibraryBotDeckText(pool: string, owner: string): string | null {
		const id = pickLibraryBotDeckId(pool, owner);
		return id === null ? null : library.deck(id)!.text;
	}

	/** Seat `me` at a board-state room's empty table with the deck they hold, or a legal library one. The reason it could not, or null. */
	function seatOnBoard(room: RoomViewLike, tableId: string, me: string): string | null {
		if (rooms === null) return null;
		if (!rooms.sit(room.id, tableId, me)) return 'this table has no seat for you';
		const mine = playersOf(rooms, room, tableId).find((p) => p.member.id === me);
		if (mine === undefined || mine.state.deck !== null) return null;
		const pool = effectivePoolOf(room);
		const id = pickLibraryBotDeckId(pool, me);
		const deck = id === null ? null : tableDeckOfLibrary(id, rulesOf(pool), me);
		if (deck === null) return `no deck in the library is legal in ${poolName(pool)}`;
		rooms.setPlayerState(room.id, me, { ...mine.state, deck });
		return null;
	}

	/** A library deck, as a `TableDeck` — `checkSeat`'s own verdict, wrapped exactly as `PUT …/deck` holds one. `null` when it is not legal (should not happen for a deck this file itself picked). */
	function tableDeckOfLibrary(deckId: string, rules: DeckRules, owner: string): TableDeck | null {
		const verdict = checkSeat({ deck: { library: deckId }, rules }, contextFor(owner));
		if ('error' in verdict || !verdict.legal) return null;
		const { text: _text, ...verdictWithoutText } = verdict;
		return { choice: { deck: { library: deckId }, rules }, verdict: verdictWithoutText, text: verdict.text };
	}

	/**
	 * A room whose pool this server does not have is a 409 about the ROOM, not a
	 * 400 about the caller's body: nothing the caller sent is wrong. It happens to
	 * a room restored from a build whose pools this one no longer ships, and to a
	 * server with no `decks/pools` at all — where the lobby says `unavailable`
	 * rather than inventing a date.
	 *
	 * For a DRAFTED pool the missing thing is the pod, and a pod is in memory
	 * only (`room/draftRooms.ts` keeps no disk state), so this is also the answer
	 * after a restart — the same 409, the same shape, a sentence naming what is
	 * gone. Whether the CALLER has a seat in that pod is not asked here: that is
	 * a fact about a person, it differs between the two players, and the gate's
	 * own refusal says it in the first person.
	 */
	function unknownPool(room: RoomViewLike, res: Response): boolean {
		const pool = effectivePoolOf(room);
		const draftId = draftIdOfPool(pool);
		if (draftId === null) {
			if (pool === FREE_PICK || library.format(pool) !== undefined) return false;
			res.status(409).json({ error: `this room's format ${JSON.stringify(pool)} is not one this server has` });
			return true;
		}
		if (deps.draftRooms?.find(draftId) !== undefined) return false;
		res.status(409).json({ error: `this room's draft ${JSON.stringify(draftId)} is not one this server has` });
		return true;
	}

	/**
	 * `entries`' cards, by NAME — never `cardKey` (set/collector/art), because
	 * the sideboard rule is "the same cards, only re-split" and printing does
	 * not matter to it. A library-deck seat's baseline is the `.dck` text,
	 * which carries a set code ("4 Mana Leak|8E"); a resubmission that names a
	 * card another way (a bare name, a basic added in the editor) is still the
	 * same card — keying by `cardKey` once 409'd an UNTOUCHED deck every time.
	 * Basics folded in UNLESS `excludeBasics`.
	 */
	function multisetOf(entries: readonly DeckEntry[], excludeBasics: boolean): Map<string, number> {
		const m = new Map<string, number>();
		for (const e of entries) {
			if (excludeBasics && isBasicLand(e.card)) continue;
			const key = e.card.name;
			m.set(key, (m.get(key) ?? 0) + e.count);
		}
		return m;
	}

	function sameMultiset(a: Map<string, number>, b: Map<string, number>): boolean {
		if (a.size !== b.size) return false;
		for (const [k, v] of a) if (b.get(k) !== v) return false;
		return true;
	}

	/**
	 * Whether `nextText` is a legal sideboard move from `previousText` — the
	 * same cards, split differently between main and board — the check `PUT
	 * …/deck` runs during a table's `sideboarding` phase (§D bullet 3). Basic
	 * lands are excluded from the comparison when the room's pool is a DRAFTED
	 * one (`draftIdOfPool`): a draft's deck editor treats basics as free and
	 * unlimited, so sideboarding one does too. For every other pool a basic is
	 * part of the fixed 75 like any other card. `null` when it is legal.
	 */
	function sideboardIssue(room: RoomViewLike, previousText: string, nextText: string): string | null {
		const excludeBasics = draftIdOfPool(effectivePoolOf(room)) !== null;
		const previous = multisetOf(poolOf(deckFromDeckFile(parseDck(previousText))), excludeBasics);
		const next = multisetOf(poolOf(deckFromDeckFile(parseDck(nextText))), excludeBasics);
		return sameMultiset(previous, next)
			? null
			: 'during sideboarding you may only move cards between your main deck and sideboard, never add or remove one';
	}

	tables.get('/rooms/:roomId', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const table = resolveTable(res, found.room, req.query.table);
		if (table !== null) res.json(tableView(found.room, found.me, table));
	});

	/*
	 * The caller's own deck in this room, as the deck peek draws it (the operator's playtest,
	 * 2026-11-28: no way to see your own deck in the lobby): the build their pod's next table seats,
	 * a locked tournament's snapshot, or what their seat holds (`Lobby.nextDeck`). Only ever the
	 * caller's: anyone else's is hidden information, and nobody else's is asked for here.
	 */
	tables.get('/rooms/:roomId/my-deck', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const next = rooms?.nextDeck?.(found.room.id, found.me) ?? null;
		const deck = next === null ? null : 'deck' in next ? readDeck(next.deck) : (readPlayerState(next.state)?.deck ?? null);
		if (deck === null) {
			res.status(404).json({ error: 'no deck of yours in this room' });
			return;
		}
		const costs = deps.deckCosts?.()?.(effectivePoolOf(found.room)) ?? LIBRARY_CARD_COSTS;
		res.json(deckListOf(deck.text, costs));
	});

	tables.put('/rooms/:roomId/deck', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null || rooms === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const parsed = parseDeckBody(req.body);
		if (!parsed.ok) {
			res.status(400).json({ error: parsed.error });
			return;
		}
		const table = resolveTable(res, room, parsed.table);
		if (table === null) return;
		if (liveMatchId(room, table) !== null) {
			res.status(409).json({ error: 'the match has already started' });
			return;
		}
		if (unknownPool(room, res)) return;
		// A dealt table's decks are the server's (`dealDecks`); a seat changes its own
		// only by sideboarding it, in the era it was dealt — and a Gauntlet never sideboards.
		if (dealsDecks(room) && (gauntlets?.isGauntlet(room) === true || table.series.phase !== 'sideboarding')) {
			res.status(409).json({ error: "this table's decks are dealt" });
			return;
		}
		// A draft room with `deckEdits` off: a player who has played keeps that deck, and only re-splits it while sideboarding.
		if (table.series.phase !== 'sideboarding' && rooms.deckEditsClosed?.(room.id, me) === true) {
			res.status(409).json({ error: DECK_EDITS_OFF });
			return;
		}
		const players = playersOf(rooms, room, table.id);
		const seat: SeatRequest = { deck: parsed.deck, rules: { ...rulesOf(tablePoolOf(room, players)), ...rulesetDeckOf(room.settings.ruleset) } };
		const mine = players.find((p) => p.member.id === me);
		if (mine === undefined && players.length >= tableSeatCount(room)) {
			res.status(409).json({ error: 'this table already has two players' });
			return;
		}
		if (mine === undefined && seatsShut(room, res)) return;
		const verdict = checkSeat(seat, context(req));
		if ('error' in verdict) {
			res.status(400).json({ error: verdict.error });
			return;
		}
		// Sideboarding (§D bullet 3): a resubmission is accepted only when it is
		// the SAME 75(ish) the series started with, differently split — never a
		// different deck wearing the room's legality check.
		const registered = mine === undefined ? null : seriesTextOf(mine.state);
		if (table.series.phase === 'sideboarding' && registered !== null) {
			const issue = sideboardIssue(room, registered, verdict.text);
			if (issue !== null) {
				res.status(409).json({ error: issue });
				return;
			}
		}
		// A new deck un-readies you: what you readied with is not what you hold.
		// `choice` keeps the room's rules beside the deck, so the hold records which
		// pool its verdict was taken in even after the leader moves the room.
		//
		// Loading a deck while unseated takes a free seat (`mine === undefined`
		// and the table not full, above): a browser that goes Random → Ready
		// without sitting first still plays, and so does every spec written
		// before `POST …/sit` existed.
		const state: TablePlayerState = {
			v: 1,
			deck: { choice: seat, verdict: publicVerdict(verdict), text: verdict.text },
			seriesDeck: mine?.state.seriesDeck ?? null,
			// The bot's deck stays with the seat: a sideboarded 75 is the same series.
			...(mine?.state.aiDeck === undefined ? {} : { aiDeck: mine.state.aiDeck }),
		};
		if (!rooms.sit(room.id, table.id, me) || !rooms.setPlayerState(room.id, me, state)) {
			notFound(res);
			return;
		}
		rooms.setSeatReady(room.id, table.id, me, false);
		log({ evt: 'room-deck-loaded', room: room.id, table: table.id, deck: verdict.deckName, rules: verdict.rulesName, legal: verdict.legal, sat: mine === undefined });
		answerTable(res, me, room, table);
	});

	tables.post('/rooms/:roomId/ready', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null || rooms === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const body = (req.body ?? {}) as Record<string, unknown>;
		const keys = Object.keys(body);
		if (typeof body.ready !== 'boolean' || keys.some((k) => k !== 'ready' && k !== 'table' && k !== 'rematch') || (body.rematch !== undefined && body.rematch !== true)) {
			res.status(400).json({ error: 'body is { ready: boolean, table?, rematch?: true }' });
			return;
		}
		// Pressed on a finished game's Rematch, not the room's Ready: the decks are kept, even into a new series.
		const rematch = body.rematch === true;
		const table = resolveTable(res, room, body.table);
		if (table === null) return;
		if (liveMatchId(room, table) !== null) {
			res.status(409).json({ error: 'the match has already started' });
			return;
		}
		const players = playersOf(rooms, room, table.id);
		const seat = players.findIndex((p) => p.member.id === me);
		const mine = players[seat];
		// A seat without a deck readies nothing: the same sentence for "not
		// seated" and "seated, no deck", because the fix is the same. An All
		// Random seat readies with none: both Readys deal the decks, below.
		const dealt = randomPoolOf(room) !== null;
		if (mine === undefined || (mine.state.deck === null && !dealt)) {
			res.status(409).json({ error: dealt ? 'take a seat before you ready up' : 'load a deck before you ready up' });
			return;
		}
		// An illegal deck blocks THIS player's ready and nobody else's, and says
		// which card did it — the same sentence the gate refuses a match with.
		if (body.ready && mine.state.deck !== null && !mine.state.deck.verdict.legal) {
			const line = refusalLine(seat, { ...mine.state.deck.verdict, text: mine.state.deck.text });
			log({ evt: 'room-ready-refused', room: room.id, table: table.id, issues: mine.state.deck.verdict.issues.length });
			res.status(422).json({ error: line });
			return;
		}
		if (!rooms.setSeatReady(room.id, table.id, me, body.ready)) {
			notFound(res);
			return;
		}
		// Rematch: whenever a `ready: true` leaves every seat of this table ready
		// (one, against the AI), offer the lobby the chance to convert a
		// finished Bo1 to Bo3 — see `Lobby.beginSideboarding`'s own doc. When it
		// does, the sideboarding step spends every Ready, the same as a start
		// does (`startFromRoom`): the answer below, and every read after it,
		// shows nobody ready.
		//
		// At an All Random table with both seats taken the same moment deals the
		// decks (`dealRandom`), so both hold theirs before either browser asks to
		// start; against the AI the start deals them. A Rematch converts first, so
		// the deal sees the series it continues and keeps its decks.
		if (body.ready) {
			const nowPlayers = playersOf(rooms, room, table.id);
			if (nowPlayers.every((p) => p.ready)) {
				if (rooms.beginSideboarding(room.id, table.id)) {
					for (const p of nowPlayers) rooms.setSeatReady(room.id, table.id, p.member.id, false);
				} else if (nowPlayers.length === tableSeatCount(room)) {
					const deal = dealRandom(room, table.id, nowPlayers, false, rematch);
					if (!deal.ok) {
						rooms.setSeatReady(room.id, table.id, me, false);
						res.status(409).json({ error: deal.error });
						return;
					}
				}
			}
		}
		log({ evt: 'room-ready', room: room.id, table: table.id, ready: body.ready });
		answerTable(res, me, room, table);
	});

	/**
	 * Sitting is its own act (2026-10-12). `seat` picks the seat, as a pod's
	 * seats do; absent, the first free one. Someone already seated moves to the
	 * seat they pick (their deck goes with them). Idempotent: a seat you hold is
	 * answered 200 with the table as it stands. A deck is NOT required to sit,
	 * and `PUT …/deck` still seats an unseated caller, so neither path is the
	 * only way in.
	 */
	tables.post('/rooms/:roomId/sit', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null || rooms === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const parsedBody = parseSitBody(req.body);
		if (!parsedBody.ok) {
			res.status(400).json({ error: parsedBody.error });
			return;
		}
		const table = resolveTable(res, room, parsedBody.table);
		if (table === null) return;
		if (liveMatchId(room, table) !== null) {
			res.status(409).json({ error: 'the match has already started' });
			return;
		}
		const { seat } = parsedBody;
		const players = playersOf(rooms, room, table.id);
		const mine = players.find((p) => p.member.id === me);
		if (mine !== undefined && (seat === undefined || mine.seat === seat)) {
			res.json(tableView(room, me, table));
			return;
		}
		if (gauntlets?.holdsTable(room, table.id) === true) {
			res.status(409).json({ error: 'the Gauntlet has started' });
			return;
		}
		if (mine !== undefined && tableLocked(room, players, null, table.id)) {
			res.status(409).json({ error: 'both players are ready — the table is locked' });
			return;
		}
		if (seat !== undefined && players.some((p) => p.seat === seat)) {
			res.status(409).json({ error: 'that seat is already taken' });
			return;
		}
		if (seatsShut(room, res)) return;
		if (mine === undefined && players.length >= tableSeatCount(room)) {
			res.status(409).json({ error: 'this table already has two players' });
			return;
		}
		// A move keeps the deck the player already holds; only someone new to the table starts empty.
		if (!rooms.sit(room.id, table.id, me, seat) || (mine === undefined && !rooms.setPlayerState(room.id, me, EMPTY_SEAT))) {
			notFound(res);
			return;
		}
		const sat = rooms.seats(room.id, table.id).find((s) => s.memberId === me)?.seat;
		log({ evt: 'room-sat', room: room.id, table: table.id, seat: sat, ...(mine === undefined ? {} : { from: mine.seat }) });
		answerTable(res, me, room, table);
	});

	/**
	 * Giving the seat back, with the deck and the ready flag that sat on it.
	 * Refused once the table is locked (`tableLocked`): the server enforces the
	 * ruling, the screen only mirrors it. Nobody can stand somebody else up —
	 * the seat row is the caller's own, as every other write here is.
	 */
	tables.post('/rooms/:roomId/stand', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null || rooms === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const parsedBody = parseTableBody(req.body);
		if (!parsedBody.ok) {
			res.status(400).json({ error: parsedBody.error });
			return;
		}
		const table = resolveTable(res, room, parsedBody.table);
		if (table === null) return;
		const matchId = liveMatchId(room, table);
		if (matchId !== null) {
			res.status(409).json({ error: 'the match has already started' });
			return;
		}
		const players = playersOf(rooms, room, table.id);
		const seat = players.findIndex((p) => p.member.id === me);
		if (seat < 0) {
			res.json(tableView(room, me, table));
			return;
		}
		if (tableLocked(room, players, matchId, table.id)) {
			res.status(409).json({ error: 'both players are ready — the table is locked' });
			return;
		}
		if (!rooms.stand(room.id, table.id, me) || !rooms.setPlayerState(room.id, me, undefined)) {
			notFound(res);
			return;
		}
		log({ evt: 'room-stood', room: room.id, table: table.id, seat, hadDeck: players[seat]!.state.deck !== null });
		answerTable(res, me, room, table);
	});

	/**
	 * Leader only. `POST /api/tables/rooms/:roomId/tables` — the wire
	 * contract's first table route: appends an empty table and answers its
	 * `RoomTable`.
	 */
	tables.post('/rooms/:roomId/tables', (req: Request, res: Response) => {
		if (rooms === null) {
			notFound(res);
			return;
		}
		const roomId = String(req.params.roomId);
		const room = magicView(rooms.get(roomId));
		const me = httpCaller(req);
		if (room === undefined || !room.members.some((m) => m.id === me)) {
			notFound(res);
			return;
		}
		const result = rooms.addTable(roomId, me);
		if (!result.ok) {
			res.status(403).json({ error: 'only the room leader can add a table' });
			return;
		}
		log({ evt: 'table-added', room: roomId, table: result.table.id });
		res.status(201).json(result.table);
	});

	/**
	 * Leader only. `DELETE /api/tables/rooms/:roomId/tables/:tableId` — removes
	 * an empty, idle table other than the first.
	 */
	tables.delete('/rooms/:roomId/tables/:tableId', (req: Request, res: Response) => {
		if (rooms === null) {
			notFound(res);
			return;
		}
		const roomId = String(req.params.roomId);
		const tableId = String(req.params.tableId);
		const room = magicView(rooms.get(roomId));
		const me = httpCaller(req);
		if (room === undefined || !room.members.some((m) => m.id === me)) {
			notFound(res);
			return;
		}
		const result = rooms.removeTable(roomId, me, tableId);
		if (!result.ok) {
			const messages: Record<string, string> = {
				'not-leader': 'only the room leader can remove a table',
				'no-such-table': 'no such table',
				'first-table': 'the first table cannot be removed',
				'not-idle': 'a table can be removed only when it is empty and idle',
			};
			const status = result.reason === 'not-leader' ? 403 : result.reason === 'no-such-table' ? 404 : 409;
			res.status(status).json({ error: messages[result.reason] });
			return;
		}
		log({ evt: 'table-removed', room: roomId, table: tableId });
		res.status(204).end();
	});

	api.use('/tables', tables);

	/* ── the gate on play's start route ─────────────────────────────── */

	const gate = express.Router();
	gate.use(express.json({ limit: '256kb' }));

	/**
	 * Rooms whose start is in flight, each with the asks that arrived while it was.
	 * Both browsers ask once both players are ready, so a second ask during the
	 * seconds Forge takes to come up is the normal case, not a conflict: it waits
	 * and is answered what the first one is — the same match, or the same refusal.
	 * One JVM per room either way.
	 */
	const starting = new Map<string, ((status: number, payload: unknown) => void)[]>();

	/**
	 * Bind the two players to the two seats their decks are in, before play's
	 * 201 goes out and so before any browser can join. `Match.claim` otherwise
	 * hands out the first free seat to whoever arrives first (`play/match.ts`
	 * `claim`), which would deal a player the other player's deck. Returns the
	 * reason it could not, having stopped the match, or null.
	 */
	function seatPlayers(registry: TablesMatches, matchId: string, players: TablePlayer[]): string | null {
		const match = registry.get(matchId);
		if (match === undefined) return `match ${matchId} was gone before its seats could be bound`;
		for (const [seat, player] of players.entries()) {
			const claim = match.claim(player.member.id);
			if (!claim.ok) {
				match.stop();
				return `${player.member.name} could not be seated: ${claim.error}`;
			}
			if (claim.seat !== seat) {
				match.stop();
				return `${player.member.name} was seated at ${claim.seat}, not ${seat}: their deck is in the other seat`;
			}
		}
		return null;
	}

	/** `{ room }`: the product's start. Both players' own decks, assembled here. */
	function startFromRoom(req: Request, res: Response, next: NextFunction, body: Record<string, unknown>): void {
		for (const key of Object.keys(body)) {
			if (key !== 'room' && key !== 'bot' && key !== 'table' && key !== 'rematch') {
				res.status(400).json({ error: `body: unknown field ${key}` });
				return;
			}
		}
		if (body.bot !== undefined && body.bot !== true) {
			res.status(400).json({ error: 'body.bot is true or absent' });
			return;
		}
		if (body.rematch !== undefined && body.rematch !== true) {
			res.status(400).json({ error: 'body.rematch is true or absent' });
			return;
		}
		const vsBot = body.bot === true;
		// Pressed on a finished game's Rematch: the bot keeps its deck, even into a new series.
		const rematch = body.rematch === true;
		const roomId = body.room;
		if (typeof roomId !== 'string' || roomId.trim() === '') {
			res.status(400).json({ error: 'body.room is a room id' });
			return;
		}
		const found = tableFor(req, res, roomId);
		if (found === null || rooms === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const table = resolveTable(res, room, body.table);
		if (table === null) return;
		// Idempotent: whichever player asks second is answered the match the
		// first one started, not a second JVM.
		const live = liveMatchId(room, table);
		if (live !== null) {
			res.status(200).json({ matchId: live });
			return;
		}
		// A pod's series is its round: once it is over, the next game is the pod's
		// next round, never another series at the same table (the operator,
		// 2026-10-19: "it seems like it just lets me keep clicking 'next game' forever").
		if (gameOf(room).pod !== null && table.series.phase === 'done') {
			res.status(409).json({ error: 'this series is over — the standings are in the room' });
			return;
		}
		const gauntletRefusal = gauntlets?.startRefusal(room, table.id) ?? null;
		if (gauntletRefusal !== null) {
			res.status(409).json({ error: gauntletRefusal });
			return;
		}
		// Keyed by table, not room: two different tables of the same room start
		// independently.
		const startKey = `${room.id}:${table.id}`;
		const joiners = starting.get(startKey);
		if (joiners !== undefined) {
			joiners.push((status, payload) => res.status(status).json(payload));
			return;
		}
		let players = playersOf(rooms, room, table.id);
		// A board-state room is entered straight into its game (the operator,
		// 2026-10-23: "i would have expected to see an active game here"): its
		// caller is seated and, holding no deck, dealt a legal library one —
		// the board replaces the hand and battlefield it would have dealt. Entering
		// may already have seated them (`room/lobby.ts`'s `#autoSeat`), deckless.
		if (vsBot && gameOf(room).scenario !== undefined && gameOf(room).pod === null && players.every((p) => p.member.id === me) && (players[0]?.state.deck ?? null) === null) {
			const refusal = seatOnBoard(room, table.id, me);
			if (refusal !== null) {
				res.status(409).json({ error: refusal });
				return;
			}
			players = playersOf(rooms, room, table.id);
		}
		if (vsBot) {
			// One person against Forge's AI, from a room (the operator, 2026-10-02:
			// "would be nice to be able to add a bot so i dont have to play against
			// myself everytime"). Only when the caller is the room's ONLY member:
			// with two people in the room they play each other, and a bot start
			// would take the table out from under the second one.
			//
			// Since 2026-10-12 the gate is on SEATS, not members: a crowded watchparty
			// room mounts the table for everyone at once, so "the only member" was
			// never true there and the AI was unreachable at a party. One seated
			// human, and it is the caller: the rest of the room watches.
			if (players.length !== 1 || players[0]!.member.id !== me) {
				res.status(409).json({ error: 'a bot game is for a table with one seated player' });
				return;
			}
			const deal = dealRandom(room, table.id, players, true, rematch);
			if (!deal.ok) {
				res.status(409).json({ error: deal.error });
				return;
			}
			players = deal.players;
			if (players[0]!.state.deck === null) {
				res.status(409).json({ error: 'load a deck first' });
				return;
			}
		} else {
			/*
			 * The three ways a table of two is simply NOT READY YET. Both pages start the game by
			 * themselves when their player reaches it (`screens/pod/client.ts`'s `useTableStart`), so
			 * the first of the two to arrive always meets one of these — nobody did anything wrong and
			 * there is nothing to retry; it self-corrects when the other seat finishes. `reason` says
			 * so in a word, so the client does not have to read the sentence: a `'waiting'` is the
			 * benign half of a start, every other refusal is shown. Before it, only "is not ready yet"
			 * was recognised, and the other two put a red error and a dead Try again in front of the
			 * player who got there first (prod, 2026-11-29: six such starts, two of them from one
			 * press of Try again).
			 */
			if (players.length < tableSeatCount(room)) {
				res.status(409).json({ error: 'both players have to load a deck first', reason: WAITING_ON_SEAT });
				return;
			}
			const unloaded = players.find((p) => p.state.deck === null);
			if (unloaded !== undefined) {
				res.status(409).json({ error: `${unloaded.member.name} has not loaded a deck`, reason: WAITING_ON_SEAT });
				return;
			}
			const waiting = players.find((p) => !p.ready);
			if (waiting !== undefined) {
				res.status(409).json({ error: `${waiting.member.name} is not ready yet`, reason: WAITING_ON_SEAT });
				return;
			}
		}
		// Every seat that plays holds a deck from here on; the two gates above are
		// what make this a statement and not a hope.
		const loaded = loadedOf(players);
		if (loaded.length !== players.length) {
			res.status(409).json({ error: 'a seated player has not loaded a deck' });
			return;
		}
		// BOTH decks against the ROOM's pool, which is what makes the pool a
		// property of the table: one rule, applied to both seats, independent of who
		// pressed the button. The stored verdict is not the authority here — it was
		// taken when its own deck was loaded, and the room can have moved since.
		//
		// A guard, not a verdict: the sentence names the PLAYER and the pool and
		// never the card, because naming somebody else's offending card would
		// report their deck to whoever pressed the button. That holds for a drafted
		// pool too, and matters more there: the whole pool is hidden information
		// until the draft is over, so a card in the refusal would report what
		// somebody drafted to whoever pressed start.
		//
		// **Each deck in ITS OWN OWNER's context** (`contextFor(player.member.id)`,
		// not `context(req)`). For a frozen era the two contexts resolve the same
		// list and the distinction is invisible; for a drafted pool it is the
		// difference between a working table and a broken one — with the requester's
		// context, whoever pressed start would have the OTHER player's deck measured
		// against their own 45 and every card of it would read `plays 1x X but
		// drafted 0`. The gate's draft arm was always per caller (`gate.ts`, "Why
		// the draft arm checks only your own pool"); what wave 25 left missing was a
		// caller for the seat that is not making the request, and a room member's id
		// is exactly that.
		if (unknownPool(room, res)) return;
		const pool = tablePoolOf(room, players);
		for (const player of loaded) {
			const verdict = checkSeat(
				{ deck: { dck: player.deck.text }, rules: { ...rulesOf(pool), ...rulesetDeckOf(room.settings.ruleset) } },
				contextFor(player.member.id),
			);
			if ('error' in verdict) {
				res.status(409).json({ error: `this room's table cannot be checked: ${verdict.error}` });
				return;
			}
			if (!verdict.legal) {
				log({ evt: 'room-start-refused', room: room.id, issues: verdict.issues.length });
				res.status(422).json({ error: `${player.member.name}'s deck is not legal in ${poolName(pool)}` });
				return;
			}
		}
		// A new series by the ledger: `seating` or `done` (a Rematch that converts
		// a Bo1 leaves it `sideboarding`, the same series). Only a new series
		// registers each seat's deck (`seriesDeck`) — the deck a seat goes back to
		// once the series is over — never a sideboarded load; and only a new series
		// draws the bot a deck.
		const newSeries = table.series.phase === 'seating' || table.series.phase === 'done';
		// The bot's deck (`aiDeck`): the one its series already plays, the one a
		// Rematch plays again (the operator: "if rematch is clicked, yes the bot
		// keeps the same deck"), or the one a dealt table dealt it. Any other start
		// of a new series — after Back to room, say — draws a random one of the
		// decks the room's pool offers a player (`legalLibraryDecks` — the era's
		// own, or the whole library on Free pick), checked by the same gate as the
		// player's. A drafted pool offers no library deck, so there the bot plays
		// what a bot at that draft took (`botDeck.ts`).
		let botDeck: string | null = null;
		const held = players[0]!.state.aiDeck;
		// A Classic tournament pairing holds the deck its lock dealt that AI entrant
		// (`seatTournamentDeck`); its first game is a new series and still plays it.
		// A drafted pool's pairing deals its bot below, from that bot's own picks.
		const lockedForPairing = draftIdOfPool(pool) === null && deps.rooms?.tournamentPairingOf?.(room.id, table.id) != null;
		const botKept = vsBot && held !== undefined && (dealsDecks(room) || lockedForPairing || !newSeries || rematch);
		if (vsBot) {
			const owner = loaded[0]!.member.id;
			const draftId = draftIdOfPool(pool);
			if (botKept) {
				botDeck = held;
			} else if (draftId !== null) {
				// A pod round's bot plays its own drafted pool; any other drafted table, the bot that drafted across from its human.
				const paired = deps.rooms?.tournamentPairingOf?.(room.id, table.id)?.entrants[1];
				const draftRoom = deps.draftRooms?.find(draftId);
				const across = draftRoom === undefined ? null : botSeatAcrossFrom(draftRoom, owner);
				botDeck = paired !== undefined && isAiEntrant(paired) ? draftedBotDeck(draftId, aiEntrantSeat(paired)) : across === null ? null : draftedBotDeck(draftId, across);
				if (botDeck === null) {
					res.status(409).json({ error: 'no bot drafted in this pod, so the AI has nothing to play' });
					return;
				}
			} else {
				const picked = pickLibraryBotDeckText(pool, owner);
				if (picked === null) {
					res.status(409).json({ error: `no deck in the library is legal in ${poolName(pool)}, so the bot has nothing to play` });
					return;
				}
				botDeck = picked;
			}
		}
		const registry = deps.matches?.() ?? null;
		if (registry === null) {
			res.status(503).json({ error: 'this server cannot seat a room at a match (no match registry)' });
			return;
		}
		const playing = registry.active().filter((m) => m.status === 'starting' || m.status === 'running');
		const full = players.find((p) => playing.filter((m) => m.seatOf(p.member.id) !== null).length >= MAX_MATCHES_PER_PERSON);
		if (full !== undefined) {
			res.status(409).json({ error: `${full.member.name} is already playing ${MAX_MATCHES_PER_PERSON} matches` });
			return;
		}

		const waiting: ((status: number, payload: unknown) => void)[] = [];
		starting.set(startKey, waiting);
		let settled = false;
		/** Answer every ask that joined this start, and let the table start again. */
		const settle = (status: number, payload: unknown): void => {
			if (settled) return;
			settled = true;
			starting.delete(startKey);
			for (const join of waiting) join(status, payload);
		};
		// Play answers through `res.json`, below. A response that ends any other way
		// still frees the table. A caller who goes away mid-start (a reload) does NOT:
		// Forge is still coming up, and the reloaded page's ask joins it rather than
		// launching a second JVM.
		res.on('finish', () => settle(res.statusCode, { error: 'the match could not be started' }));

		// The next game of a series is asked play-or-draw by the LOSER of the
		// previous one (`draft-pods-plan.md`, "The loser of the previous game
		// chooses play or draw"). The first game of a series has no previous
		// game, so `chooser` stays unset and Forge's own unrigged coin toss runs
		// (`ForgeMatchSpec.chooser?: 0 | 1`, `forge-spec.ts`) — and a `done` series'
		// `games` still holds its LAST game until `setTableMatch` replaces it, so
		// `newSeries` is what keeps a brand-new series' opening game from being
		// rigged to the PREVIOUS series' loser.
		//
		// A Gauntlet keeps the same rule: its table's series is Bo3
		// (`room/series.ts`'s GAUNTLET format), and the loser of a game chooses for
		// the next one, as in any Bo3 (the operator, 2026-10-28, overturning
		// 2026-10-26's "Gauntlet flips a coin for every game": "follow the normal
		// Bo3 rules for winner/loser and choosing").
		const previousWinner = newSeries ? null : (table.series.games.at(-1)?.winner ?? null);
		const chooser: 0 | 1 | undefined = previousWinner === 0 ? 1 : previousWinner === 1 ? 0 : undefined;

		// Play answers through `res.json`, below. A response that ends any other way
		const answer = res.json.bind(res);
		res.json = ((payload: unknown) => {
			res.json = answer;
			const matchId = (payload as { matchId?: unknown }).matchId;
			if (res.statusCode === 201 && typeof matchId === 'string') {
				const refused = seatPlayers(registry, matchId, players);
				if (refused !== null) {
					log({ evt: 'room-seating-failed', room: room.id, table: table.id, matchId, error: refused });
					settle(500, { error: refused });
					res.status(500);
					return answer({ error: refused });
				}
				// The start spends both Readys (`setTableMatch`). The decks stay held: they are what a Rematch plays.
				rooms.setTableMatch(room.id, table.id, matchId);
				for (const p of players) {
					rooms.setPlayerState(room.id, p.member.id, {
						...p.state,
						seriesDeck: newSeries || p.state.seriesDeck === null ? p.state.deck : p.state.seriesDeck,
						...(botDeck === null ? {} : { aiDeck: botDeck }),
					});
				}
				log({
					evt: 'room-match-started',
					room: room.id,
					table: table.id,
					matchId,
					decks: loaded.map((p) => p.deck.verdict.deckName),
					// Which exact 75 each seat played, without the list: a name does
					// not tell a sideboarded deck from the one it came from.
					deckTexts: loaded.map((p) => createHash('sha256').update(p.deck.text).digest('hex').slice(0, 12)),
					// The bot's deck the same way, and whether it was kept or drawn for this game.
					...(botDeck === null ? {} : { opponent: 'ai', botDeck: createHash('sha256').update(botDeck).digest('hex').slice(0, 12), botDeckFrom: botKept ? 'kept' : 'drawn' }),
					...(chooser === undefined ? {} : { chooser }),
				});
				settle(200, { matchId });
				return answer(payload);
			}
			settle(res.statusCode, payload);
			return answer(payload);
		}) as typeof res.json;

		// A board-state testing room's own scenario (`room/lobby.ts`'s
		// `RoomRecord.scenario`): never from this request's body — there is no
		// field for it in `startFromRoom`'s own allow-list above — only from the
		// room, which only `room/testing-rooms.ts` can ever set it on. Marked
		// trusted on `res.locals` (never JSON, so no client can forge it) for
		// `play/socket.ts`'s probe gate, the one legitimate production path
		// around "a scenario is a TEST facility, never a production one".
		const scenario = gameOf(room).scenario;
		if (scenario !== undefined) res.locals.trustedScenario = true;
		// Everyone this start seats can read its place in the queue for a JVM (`GET /api/play/queue`).
		res.locals.startedFor = players.map((p) => p.member.id);
		// Who each seat is, for its player's art pins, resolved while the JVM boots (`play/art-pins.ts`,
		// started by `play/socket.ts`). Server-side only: `res.locals` is never JSON, so no client can
		// send pins of its own, nor lift a tournament's lock.
		res.locals.artPinSeats = artPinSeatsOf(room.id, pool, vsBot ? [loaded[0]!, null] : loaded, vsBot ? botDeck : null);

		// Play's own body. Each deck is the text its own player's rule checked. No
		// avatars: a seat's face is read from this room for as long as the match
		// runs (`seatAvatar`), so the match never holds a copy that could go stale.
		if (vsBot) {
			// Seat 1 is Forge's AI, playing as this table's character (`tableAi`: a tournament round's own AI entrant, else `room.ai`, the
			// operator, 2026-10-19: "instead of having 'Forge AI' … fake players from
			// the avatar list"). `names` stays a pair (play refuses anything else).
			req.body = {
				opponent: 'ai',
				decks: [loaded[0]!.deck.text, botDeck!],
				names: [loaded[0]!.member.name, tableAi(rooms, room, table.id)?.name],
				format: pool,
				handSmoothing: room.settings.handSmoothing,
				...startingLifeOf(room),
				...clockOf(room),
				...(chooser === undefined ? {} : { chooser }),
				...(scenario === undefined ? {} : { scenario }),
			};
			next();
			return;
		}
		req.body = {
			opponent: 'human',
			decks: loaded.map((p) => p.deck.text),
			// Seat names (wave 31 shape 1): the same order, each the member's display
			// name, so Forge's own prompts and the board say who is who.
			names: loaded.map((p) => p.member.name),
			// The pool a card-name ask is narrowed to (`play/names.ts`) — a pod's
			// own drafted pool for a draft room, never `room.format` unmodified.
			format: pool,
			handSmoothing: room.settings.handSmoothing,
			...startingLifeOf(room),
			...clockOf(room),
			...(chooser === undefined ? {} : { chooser }),
			...(scenario === undefined ? {} : { scenario }),
		};
		next();
	}

	/**
	 * Each seat as its art pins are resolved: its player's account, its deck, and whether that deck is
	 * a drafted one whose tournament still runs (its pod's room is gone-or-done otherwise, as
	 * `http/decks.ts`'s `inTournament` reads it): such a deck keeps its drafted art. `null` is the AI.
	 */
	function artPinSeatsOf(roomId: string, pool: string, seated: readonly (LoadedPlayer | null)[], aiDeck: string | null): ArtPinSeat[] {
		const users = new Map((rooms?.usersOf?.(roomId) ?? []).map((u) => [u.memberId, u.userId]));
		return seated.map((p) => {
			if (p === null) return { userId: null, deck: aiDeck, locked: false };
			const drafted = draftedDeckOf(pool, p.member.id, p.deck.text);
			const podId = drafted === undefined ? null : podOfDeckId(drafted);
			const pod = podId === null || rooms === null ? undefined : magicView(rooms.get(podId));
			return { userId: users.get(p.member.id) ?? null, deck: p.deck.text, locked: pod !== undefined && gameOf(pod).pod?.phase !== 'done' };
		});
	}

	/** A library deck's id by its exact text — what a seat's deck was picked as, read back off the spec. */
	const libraryIdByText = new Map(library.decks.map((d) => [d.text, d.id]));

	gate.post('/matches', (req: Request, res: Response, next: NextFunction) => {
		const body = (req.body ?? {}) as Record<string, unknown>;

		if (typeof body === 'object' && body !== null && !Array.isArray(body) && 'room' in body) {
			startFromRoom(req, res, next, body);
			return;
		}

		if (typeof body !== 'object' || Array.isArray(body) || !('seats' in body)) {
			const decks = (body as { decks?: unknown }).decks;
			if (Array.isArray(decks) && decks.some((d) => d !== null)) {
				log({ evt: 'unchecked-deck-refused' });
				res.status(422).json({
					error: 'a deck must be checked before a match starts: send { seats: [{ deck, rules }, { deck, rules }] }',
				});
				return;
			}
			next();
			return;
		}

		const parsed = parseStartRequest(body);
		if (!parsed.ok) {
			res.status(400).json({ error: parsed.error });
			return;
		}
		// The shape Wave 13 removed: one person choosing both people's decks.
		// Against the AI the second deck is nobody else's, so that arm stays.
		if (parsed.value.opponent === 'human') {
			log({ evt: 'two-deck-start-refused' });
			res.status(422).json({
				error:
					'a match against a person starts from a room: each player loads their own deck and readies up, ' +
					'then POST { room: <roomId> }',
			});
			return;
		}
		const ctx = context(req);
		const verdicts: SeatVerdict[] = [];
		for (const [i, seat] of parsed.value.seats.entries()) {
			const verdict = checkSeat(seat, ctx);
			if ('error' in verdict) {
				res.status(400).json({ error: `seat ${i + 1}: ${verdict.error}`, seat: i });
				return;
			}
			verdicts.push(verdict);
		}

		const illegal = verdicts.findIndex((v) => !v.legal);
		if (illegal !== -1) {
			const error = refusalLine(illegal, verdicts[illegal] as SeatVerdict);
			log({ evt: 'illegal-deck-refused', seat: illegal, issues: verdicts[illegal]?.issues.length });
			res.status(422).json({ error, seats: verdicts.map(publicVerdict) });
			return;
		}

		// Play's own body. `decks` is the checked text, byte for byte.
		req.body = { opponent: parsed.value.opponent, decks: verdicts.map((v) => v.text) };
		log({ evt: 'decks-checked', decks: verdicts.map((v) => v.deckName), rules: verdicts.map((v) => v.rulesName) });
		next();
	});

	api.use('/play', gate);

	/**
	 * A drafted deck's stats id, `draft:<podId>` — what the Decks page reads its
	 * W–L by (`http/decks.ts`). A pod table plays its own pool; on Free pick a
	 * seat brought one from "My decks", found by its saved text.
	 */
	const draftedDeckOf = (pool: string, owner: string, text: string | null): string | undefined => {
		const podId = draftIdOfPool(pool);
		if (podId !== null) return draftedDeckId(podId);
		if (pool !== FREE_PICK || text === null) return undefined;
		const draftId = deps.draftRooms?.draftOfBuild(owner, text);
		return draftId === undefined ? undefined : draftedDeckId(draftId);
	};

	/**
	 * What a match was played from, as its report's attrs (`stats/report.ts`'s `MatchStart.attrs`),
	 * read off the room: a draft room's three rounds are its pod's plan, so all three on one cube
	 * (or one set, in either style) name it, and rounds that mix are `custom`. A room that drafts
	 * nothing is `constructed`, a Free pick table with a drafted deck included. `draftId` is the pod
	 * the match's pool was drafted in; `event` is the tournament the room is playing, the id its
	 * standings are kept under (`room/pods.ts`'s `tournamentId`), once its field is dealt.
	 */
	const sourceOf = (room: RoomViewLike, pool: string): Record<string, string> => {
		const game = gameOf(room) as NonNullable<RoomViewLike['game']> & {
			draftStartedAt?: string | null;
			pod: { plan?: { rounds: readonly PoolSource[] } | null } | null;
		};
		const rounds = room.gameType === 'draft' ? (game.pod?.plan?.rounds ?? []) : [];
		const [first] = rounds;
		const attrs: Record<string, string> = { source: 'constructed' };
		if (first?.kind === 'cube') {
			const one = rounds.every((r) => r.kind === 'cube' && r.cubeId === first.cubeId);
			Object.assign(attrs, one ? { source: 'cube', cube: first.cubeId } : { source: 'custom' });
		} else if (first?.kind === 'set') {
			const one = rounds.every((r) => r.kind === 'set' && r.code === first.code);
			Object.assign(attrs, one ? { source: 'set', set: first.code } : { source: 'custom' });
		}
		const draftId = draftIdOfPool(pool);
		if (draftId !== null) attrs.draftId = draftId;
		const dealt = game.pod === null ? NaN : Date.parse(game.draftStartedAt ?? '');
		if (Number.isFinite(dealt)) attrs.event = `${room.id}-${String(dealt)}`;
		return attrs;
	};

	return {
		library,
		seriesEnded: restoreSeriesDecks,
		awardGame(roomId, tableId, winner) {
			const room = magicView(rooms?.get(roomId));
			const table = room?.tables.find((t) => t.id === tableId);
			if (room === undefined || table === undefined) return false;
			recordGame(room, table, table.matchId ?? `awarded-${String(Date.now())}`, winner);
			return true;
		},
		seatAvatar(matchId, memberId) {
			const room = rooms?.roomOfMatch(matchId);
			if (memberId === AI_SEAT_OWNER) {
				const table = room?.tables.find((t) => t.matchId === matchId);
				return room === undefined ? undefined : tableAi(rooms, room, table?.id)?.avatarId;
			}
			return room?.members.find((m) => m.id === memberId)?.avatarId;
		},
		seatLook(matchId, memberId) {
			return rooms?.roomOfMatch(matchId)?.members.find((m) => m.id === memberId)?.look;
		},
		matchStart(match) {
			const room = rooms?.roomOfMatch(match.id);
			if (room === undefined) return null;
			// A testing room's own game never reaches the real match-stats store —
			// same reason `matchStart` already answers `null` for a match no room
			// started: `matchStats.gameOver`'s `stats-skipped` log is the one place
			// this is noticed, never a silent special case elsewhere.
			if (room.testing === true) return null;
			// `match.spec` is `MatchShell`'s own field (platform-generic, bare `MatchSpec`); every
			// match this reports on is Forge's, so it is really a `ForgeMatchSpec` (w120 §K).
			const spec = match.spec as ForgeMatchSpec;
			// The pool the match was dealt in, from its own spec: the room's can move on after it.
			const pool = spec.format ?? MATCH_FORMAT.unknown;
			// The series this game was played in, as it stood when the game ended.
			const bestOf = room.tables.find((t) => t.matchId === match.id)?.series.length;
			const format = library.format(pool);
			const costs = format === undefined ? LIBRARY_CARD_COSTS : { ...LIBRARY_CARD_COSTS, ...format.fixture.manaCost };
			const family = draftIdOfPool(pool) !== null ? MATCH_FORMAT.draft : pool === FREE_PICK ? MATCH_FORMAT.free : (format?.family ?? MATCH_FORMAT.unknown);
			const deckOf = (text: string | null, id = text === null ? undefined : libraryIdByText.get(text)) =>
				text === null ? null : summarizeDeck(text, costs, id);
			// A drafted deck is reported under its pod's room's name as the match starts, so its stats row names the room;
			// the format is the match's own `source`/`cube`/`set` attrs. A pod whose room is gone keeps the deck's own name.
			const draftedOf = (text: string | null, deckId: string) => {
				const summary = deckOf(text, deckId);
				const podId = podOfDeckId(deckId);
				const roomName = podId === null ? undefined : rooms?.get(podId)?.name;
				return summary === null || roomName === undefined ? summary : { ...summary, name: roomName };
			};
			const seats: MatchStartInput['seats'] = spec.seats.map((s, i) => {
				if (s.ai) return { ai: true, memberId: null, deck: deckOf(s.deck) };
				const owner = match.seats[i]?.owner ?? null;
				const drafted = owner === null ? undefined : draftedDeckOf(pool, owner, s.deck);
				const member = owner === null ? undefined : room.members.find((m) => m.id === owner);
				// The member's own name; the seat's, for a holder who has since left the room.
				const displayName = member?.name ?? match.seats[i]?.displayName;
				return {
					ai: false,
					memberId: owner,
					...(displayName === undefined ? {} : { displayName }),
					...(member?.avatarId === undefined ? {} : { avatarId: member.avatarId }),
					deck: drafted === undefined ? deckOf(s.deck) : draftedOf(s.deck, drafted),
				};
			});
			// What it was played from, logged as well as reported: a stack with no stats key reports nothing.
			const source = sourceOf(room, pool);
			log({ evt: 'match-source', matchId: match.id, roomId: room.id, ...source });
			const roomMode = statsModeOf({ gameType: room.gameType, mode: gameOf(room).mode });
			return {
				mode: statsPoolOf(roomMode),
				roomId: room.id,
				startedAt: match.startedAt,
				attrs: {
					format: family,
					pool,
					opponent: spec.seats.some((s) => s.ai) ? 'bot' : 'human',
					mode: roomMode,
					...(bestOf === undefined ? {} : { bestOf }),
					...source,
				},
				seats,
			};
		},
		releaseGoneMatches() {
			// A room of a game Magic does not play has no tables.
			for (const room of (rooms?.list() ?? []).flatMap((r) => magicView(r) ?? [])) for (const table of room.tables) liveMatchId(room, table);
		},
		gameOver: endMatchOfTable,
		matchFreed: endMatchOfTable,
	};
}
