/**
 * The constructed table's HTTP surface, and the gate in front of play's start
 * route. `attachTables` is the one call `plugins/tables.ts` makes. It holds the
 * table routes and helpers, and builds the `TablesContext` the rest is attached
 * over: the catalog (`table-library.ts`), the room hooks (`table-hooks.ts`) and
 * the gate (`table-start.ts`). What a seat holds is `table-state.ts`.
 *
 * ## Routes
 *
 * All on the `api` router the server mounts behind `requireMinTier`, so every
 * one of them is behind the same member-tier floor as everything else. There is
 * no public tier here and nothing to configure one.
 *
 *   GET    /api/tables/formats                          the frozen pools (Standard, Modern, Legacy), each carrying its `family`
 *   GET    /api/tables/decks                            the deck library, with each list
 *   GET    /api/tables/legal/:format                    the library decks legal in that pool, by id
 *   POST   /api/tables/check                            `{ deck, rules }` → the verdict, without starting anything
 *   GET    /api/tables/rooms/:roomId                    both players' state at ONE of a room's tables (`?table=`, default `tables[0]`)
 *   GET    /api/tables/rooms/:roomId/my-deck            the caller's own deck in the room, as a list: what they sit down with next
 *   PUT    /api/tables/rooms/:roomId/deck               `{ deck, table? }` → check MY deck in the TABLE's pool and hold it
 *   PUT    /api/tables/rooms/:roomId/ai-deck            `{ deck: DeckRef | null, table? }` → the AI's deck, picked by the table's one player; null is Random again
 *   POST   /api/tables/rooms/:roomId/ready              `{ ready, table? }` → I am (not) ready
 *   POST   /api/tables/rooms/:roomId/sit                `{ table?, seat? }` → take that seat, or the first free one (a deck may come later)
 *   POST   /api/tables/rooms/:roomId/stand              `{ table? }` → give my seat back; refused once the table is locked
 *   POST   /api/tables/rooms/:roomId/tables             leader only: add an empty table, answers its `RoomTable`
 *   DELETE /api/tables/rooms/:roomId/tables/:tableId    leader only: remove an empty, idle table other than the first
 *   POST   /api/play/matches                            GATED: see below (`{ room, bot?, table? }`)
 *
 * The Gauntlet's routes (`/api/tables/gauntlet/eras`, `/api/tables/rooms/:roomId/gauntlet…`) are
 * on the same router, written in `http/gauntlet.ts`. A refusal is one `refuse(res, status, error)`:
 * the status and `{ error }`, and nothing else.
 *
 * `/check` still takes `{ deck, rules }`: it starts nothing and belongs to no
 * room, and it is what the deck builder and the screen's legality sweep ask.
 *
 * ## A room holds several tables, and a table plays a SERIES
 *
 * Every table-scoped route above takes an optional `table` (a body field, or
 * `?table=` on the GET); absent means `tables[0]`. `resolveTable` is the one
 * place a request's `table` becomes a `RoomTable`, and `tableView` builds this
 * file's own table-view body for whichever one that is.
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
 * **Eager.** `TablesHandle.gameOver` does the same `over` work the moment play
 * says a match ended (`plugins/play.ts` composes it onto the one `onGameOver` line,
 * beside `matchStats.gameOver`), so every reader of `GET /api/rooms/:id` sees
 * the result at once rather than only after some request happens to hit a
 * `/api/tables` route first. `liveMatchId`'s own `over` arm is the boot
 * sweep's path (`releaseGoneMatches`).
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
 * The pool is the ROOM's (`room/lobby.ts`, `RoomView.format`), it is the rules
 * for both seats, and a `PUT …/deck` body carrying `rules` is refused with 400
 * rather than accepted and ignored: that is `http/rooms.ts`'s PATCH
 * discipline, and a caller who thinks they chose a format has to be told they
 * did not. Two players can never load decks legal in two different pools.
 *
 * The leader moves the pool (`PATCH /api/rooms/:id { format }`), and moving it
 * drops every deck hold and both readiness flags — so the verdict this file
 * holds was always taken in the pool the room is on now.
 *
 * ## A pod's tables play a DRAFTED pool
 *
 * A `draft` room's tables play `draft:<podId>` (`effectivePoolOf`, from the
 * room's game type — never its stored format), and `rulesOf` turns that into
 * the gate's own `{ kind: 'draft' }`. A constructed room is never on a pod:
 * a drafted deck is played there on Free pick.
 *
 * **The room owns the POD; each player owns their own 45.** That is the whole
 * property, and it is why the resolution belongs to the person, not the
 * request. A `{ kind: 'draft' }` rule resolves the pool of one named participant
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
 * Nobody chooses both decks: the room holds per-player state — a checked deck
 * and a ready flag, one per member — and the server assembles the two decks
 * once both players are ready. Nobody can name anybody else's deck: `PUT
 * …/deck` writes the CALLER's slot, found by `identityFromHeaders`, and there
 * is no field in any body that names a member.
 *
 * **A deck is checked when it is loaded AND again at the start, both times
 * against the room's pool.** The re-check is what makes the pool a property of
 * the table rather than of a seat: it is the same RULE for both decks and it
 * does not depend on who pressed the button, so it cannot answer two players
 * two different things. The rule is re-checked once PER PLAYER, each in that
 * player's own context, so a drafted pool is a room's pool like any other.
 *
 * What goes to Forge is the stored text, byte for byte the text the gate
 * validated, so there is still exactly one reader.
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
 *   - the same `seats` body against a HUMAN opponent — refused with **422**: a
 *     match against a person starts from a room.
 *   - play's raw body with a non-null `decks` entry — refused with 422. A deck
 *     nobody checked does not reach Forge by the side door.
 *   - play's raw body with no decks, or null decks — handed on untouched. Those
 *     are Forge's own random precons, which belong to no format of ours, and it
 *     is what the dev tooling and the live check send.
 *
 * **This makes mount order load-bearing**: `attachTables` must be called BEFORE
 * `attachPlay`, or play's handler answers first and the gate never runs.
 * The server's plugin list places the tables before play, and `tables.test.ts`
 * mounts the two in the same order against the real `attachPlay`.
 */

import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { deckFromDeckFile, isBasicLand, poolOf, withDraftNotes } from '@hadoku/deck';
import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';
import { parseDck, type DeckEntry } from '@hadoku/carddata/dck';
import { clockOn, CONSTRUCTED_GAME_TYPE, DECK_EDITS_OFF, DEFAULT_ROOM_SETTINGS, draftedDeckId, FREE_PICK, GAME_CLOCK_MS, givenCommander, MATCH_FORMAT, RandomOptionsSchema, seatDeckRule, seatedDecks, secureRandom, type ClockStart, type DeckRef, type DraftCard, type RandomPool, type RoomTable, type Look, type Ruleset, type RulesetDeck, type SeatDeckRow, type TableViewRow } from '@hadoku/shared';

import { botPoolAt, notesAt, type DraftRooms } from '../room/draftRooms.js';
import { botDeckText } from '../room/botDeck.js';
import { httpCaller } from '@hadoku/game-server/http/request';
import { noMatch, refuse, testingAdmits } from '@hadoku/game-server/http/room-core';
import { isStorableUserId } from '@hadoku/game-server/users/store';
import { draftIdOfPool, draftPoolId } from '../room/format-id.js';
import type { Lobby, MagicRoomView } from '../room/lobby.js';
import { magicView } from '../room/magic-view.js';
import { podOfDraftId, SEATS_SHUT } from '../room/pods.js';
import type { BotGameInput, BotGameOutcome } from '../play/botgames.js';
import { drawRandomDecks } from '../room/random-decks.js';
import { statsModeOf } from '../room/series.js';
import type { MatchSpec } from '@hadoku/game-server/play/match-host';
import type { ForgeMatchSpec } from '../play/forge-spec.js';
import { deckListOf, type DeckCosts } from '../play/deck-colors.js';
import type { GameOutcome } from '../play/match.js';
import { AI_SEAT_OWNER } from '../play/match/forge-frames.js';
import type { ForgeSession } from '../play/match/forge-session.js';
import { statsPoolOf, summarizeDeck, type MatchStartInput } from '../stats/index.js';
import { bringsCommandZone, checkSeat, legalLibraryDecks, publicVerdict, refusalLine, type DeckRules, type GateContext, type SeatRequest } from './gate.js';
import { attachGauntlet, type GauntletHandle } from './gauntlet.js';
import type { TablesLibrary } from './library.js';
import { poolLabel } from '../pools/pool-label.js';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { tableHooks } from './table-hooks.js';
import { attachTableLibrary } from './table-library.js';
import { attachTableStart } from './table-start.js';
import { draftPoolForMember, EMPTY_SEAT, gameOf, ownDeckView, parseDeckBody, parseSitBody, parseTableBody, playersOf, readDeck, readPlayerState, relayAvatarToMatch, seriesTextOf, TABLE_SEATS, tableAi, type GameRules, type TableDeck, type TablePlayer, type TablePlayerState, type TablesContext } from './table-state.js';

export { BOT_GAME_RETRY_MS, BOT_GAME_TIMEOUT_MS } from './table-hooks.js';
export { MAX_MATCHES_PER_PERSON } from './table-start.js';
export { draftPoolForMember, holdsSeriesDeck, relayAvatarToMatch } from './table-state.js';

export type TablesLog = (entry: Record<string, unknown>) => void;

/* ── the room, as this file needs it ─────────────────────────────────── */

/** The part of `room/lobby.ts`'s `Lobby` a table uses. */
export type TablesRooms = Pick<
	Lobby,
	| 'get' | 'list' | 'roomOfMatch' | 'playerState' | 'setPlayerState' | 'seats' | 'sit' | 'seatsShutUntil' | 'nextDeck' | 'deckEditsClosed' | 'tournamentFieldOpen'
	| 'rulesetOf' | 'usersOf' | 'stand' | 'setSeatReady' | 'setTableMatch' | 'releaseTableMatch' | 'recordGameResult' | 'beginSideboarding'
	| 'onAvatarChange' | 'podDraft' | 'useGameHooks' | 'gauntlet' | 'setGauntlet' | 'tournamentPairingOf'
>;

/** The subset of `play`'s `MatchRegistry` a table uses, for the same reason. */
export interface TablesMatches {
	/** Every match the registry still holds, finished ones included; see `MAX_MATCHES_PER_PERSON`. */
	active(): readonly { status: string; seatOf(participantId: string): number | null }[];
	get(id: string):
		| {
				status: string;
				claim(participantId: string): { ok: true; seat: number } | { ok: false; error: string };
				seatOf(participantId: string): number | null;
				/** `seatAvatarChanged`: the seat's holder changed their avatar, so `forge:seats` goes again to every socket. */
				session: Pick<ForgeSession, 'seatAvatarChanged'>;
				stop(): void;
				/** See `play/match.ts`'s `gameOutcome`. */
				outcome(): GameOutcome | null;
		  }
		| undefined;
	/** See `play/match.ts`'s `MatchRegistry.botGame`. Optional: a registry without it plays no bot game. */
	botGame?(input: BotGameInput, timeoutMs: number): Promise<BotGameOutcome>;
}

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
	/** The room registry: every table is a room's, and every room route and `{ room }` start reads it. */
	rooms: TablesRooms;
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
	/** A card's text by name (the card catalog), for the gate's command zone rules. Absent, every commander is refused. */
	cards?: (name: string) => DraftCard | null;
	/** A cube's cards by its id (the cube store), for what Booster Tutor opens at a drafted table (`play/cube-pack.ts`). Absent, Forge's own booster. */
	cubeCards?: (cubeId: string) => readonly { name: string }[] | null;
	/**
	 * A member's own built decks (the Decks page's), as the `.dck` text of each; null for a person the
	 * store does not know. Read when a table starts against the AI in a command zone's room, whose
	 * pool offers a player their own command decks and no library one. Absent, the AI draws a library
	 * deck there, as it does anywhere else.
	 */
	builtDecks?: (userId: string) => Promise<readonly { dck: string }[] | null>;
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
	 * A table's match ACTUALLY ended, from play's own end event (`onGameOver`, composed with
	 * `matchStats.gameOver`) — called at once, so a table's series ledger and `matchId` are current
	 * for EVERY reader of `GET /api/rooms/:id`. `liveMatchId`'s own `over` arm is the boot sweep's
	 * path (`releaseGoneMatches`); both running for one game is harmless, since `recordGameResult`
	 * has already cleared the table's `matchId` by the second.
	 */
	gameOver(match: GameOverMatch): void;
	/**
	 * The registry let go of a match (`play/socket.ts`'s `onFreed`). A table still naming it lets go
	 * too, recording its game if Forge had called one: the same letting-go `liveMatchId` does on
	 * the table's next act, done now, so a room never shows a game the server no longer has (a
	 * match freed after its player left in the mulligan would read "playing", and the player's
	 * return be refused `unknown-match`).
	 */
	matchFreed(match: GameOverMatch): void;
	/**
	 * A table's series ended off the board (the table card's Abandon or Drop match,
	 * `http/table-actions.ts`): its seats go back to their registered decks, as a series that
	 * finished by its games does (`recordGame`).
	 */
	seriesEnded(roomId: string, tableId: string): void;
	/**
	 * A game of the table's series won by `winner` with no game to say so (an admin's award when the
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
	clockLeft?(): number[] | null;
}

const defaultLog = jsonLogger('cardtable-tables');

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
		...(deps.cards === undefined ? {} : { cardFacts: (name: string) => deps.cards!(name) ?? undefined }),
	});

	/** The gate as the CALLER sees it: for the routes whose deck is the caller's own. */
	const context = (req: Request): GateContext => contextFor(httpCaller(req));

	/* ── the catalog ────────────────────────────────────────────────── */

	const tables = express.Router();
	tables.use(express.json({ limit: '256kb' }));

	attachTableLibrary(tables, { library, context, draftRulesOf });

	/* ── a room's table: one slot per player, each their own ────────── */

	const { rooms } = deps;

	/**
	 * A testing room, to anyone it does not admit (`testingAdmits`), is as if it did not exist — one guard
	 * for every `/rooms/:roomId…` route on this router, same discipline as
	 * `http/rooms.ts`'s own `rooms.param('id', …)`. Checked here rather than
	 * per route because every route below reaches a room through this one
	 * param name.
	 */
	tables.param('roomId', (req: Request, res: Response, next: NextFunction, roomId: string) => {
		const room = magicView(rooms.get(roomId));
		if (room !== undefined && room.testing === true && !testingAdmits(req, room)) return noMatch(res);
		next();
	});

	// A seat's avatar is its holder's, read from the room. A member who changes
	// theirs mid-match is heard by the room alone, so the match is told to re-send
	// its roster. Subscribed here because this is the one place that holds both the
	// room registry and play's match registry.
	rooms.onAvatarChange((change) => {
		relayAvatarToMatch(rooms, deps.matches?.() ?? null, change);
	});

	// A Gauntlet deals each game's decks the way All Random does (`dealDecks`),
	// and readies the seat: from there the match starts as any room match does.
	const gauntlets: GauntletHandle = attachGauntlet(tables, {
		rooms: {
			get: (id) => magicView(rooms.get(id)),
			list: () => rooms.list().flatMap((r) => magicView(r) ?? []),
			gauntlet: (id, tableId) => rooms.gauntlet(id, tableId),
			setGauntlet: (id, g, tableId) => rooms.setGauntlet(id, g, tableId),
			tournamentPairingOf: (id, tableId) => rooms.tournamentPairingOf(id, tableId),
		},
		library,
		// `tableId` defaults to `tables[0]`'s — a plain (non-tournament)
		// Gauntlet room's only one, same as always; a tournament table's
		// own moves (`http/gauntlet.ts`'s routes) always pass the real one.
		seated: (room, tableId = room.tables[0]!.id) => playersOf(rooms, room as MagicRoomView, tableId).map((p) => ({ memberId: p.member.id, name: p.member.name, ready: p.ready })),
		setReady: (room, memberId, ready, tableId = room.tables[0]!.id) => void rooms.setSeatReady(room.id, tableId, memberId, ready),
		dealGame: (dealt, decks, players, era, tableId) => {
			const room = magicView(rooms.get(dealt.id));
			if (room === undefined) return;
			const table = tableId === undefined ? room.tables[0] : room.tables.find((t) => t.id === tableId);
			if (table === undefined) return;
			const out = dealDecks(room, table.id, playersOf(rooms, room, table.id), decks, era, { vsBot: players[1].memberId === null, ready: true });
			if (!out.ok) log({ evt: 'gauntlet-deal-failed', room: room.id, error: out.error });
		},
		callerOf: httpCaller,
		random: deps.random ?? secureRandom,
		log,
		...(deps.schedule === undefined ? {} : { schedule: deps.schedule }),
	});
	gauntlets.resume();

	/**
	 * The room this caller may act in, or null with `noMatch` answered, as every room route does. One
	 * answer covers "no such room" and "you are not in it": a different one
	 * would say which rooms exist to someone who is in none of them.
	 */
	function tableFor(req: Request, res: Response, roomId: string): { room: MagicRoomView; me: string } | null {
		// A room of a game Magic does not play has no table: it is no room here.
		const room = magicView(rooms.get(roomId));
		const me = httpCaller(req);
		if (room === undefined || !room.members.some((m) => m.id === me)) {
			noMatch(res);
			return null;
		}
		return { room, me };
	}

	/**
	 * The table a request names, or `tables[0]` when it names none — the wire
	 * contract's rule for every table-scoped route (`?table=` on a GET, a
	 * `table` body field otherwise). A value that names no table of THIS room
	 * is its own 404, distinct from `noMatch`'s, so a client can tell "wrong
	 * room" from "wrong table". Null once that refusal is answered.
	 */
	function resolveTable(res: Response, room: MagicRoomView, raw: unknown): RoomTable | null {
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
	function answerTable(res: Response, me: string, room: MagicRoomView, table: RoomTable): void {
		const after = magicView(rooms.get(room.id)) ?? room;
		res.json(tableView(after, me, after.tables.find((t) => t.id === table.id) ?? table));
	}

	/**
	 * A table's game ACTUALLY ended: the ledger records it, and once that
	 * makes the series `done`, every seat goes back to its registered deck
	 * (`TablePlayerState.seriesDeck`). MTG's own rule: sideboarding lasts for
	 * one match. A row with nothing to put back (a registered deck persisted
	 * as text alone, or none) keeps whatever it holds.
	 */
	function recordGame(room: MagicRoomView, table: RoomTable, matchId: string, winner: 0 | 1 | null, clock: { clockMs?: number[]; timedOut?: boolean } = {}): void {
		// The clock's last reading is the log's alone: every game starts from the whole clock (`clockOf`).
		rooms.recordGameResult(room.id, table.id, { matchId, winner });
		log({ evt: 'table-game-over', room: room.id, table: table.id, matchId, winner, ...clock });
		const after = magicView(rooms.get(room.id));
		gauntlets.afterGame(room.id, { seriesOver: after?.tables.find((t) => t.id === table.id)?.series.phase === 'done', winner }, table.id);
		if (after?.tables.find((t) => t.id === table.id)?.series.phase !== 'done') return;
		restoreSeriesDecks(room.id, table.id);
	}

	/**
	 * The play body's chess clock for a table's next game (`MatchSpec.clockMs`): each seat's whole
	 * {@link GAME_CLOCK_MS}, every game of a series alike (the clock is per game, not per match),
	 * and when it may first run (`settings.clockStart`). Nothing when the room
	 * runs no clock.
	 */
	function clockOf(room: MagicRoomView): { clockMs?: [number, number]; clockStart?: ClockStart } {
		if (!clockOn({ clock: room.settings.clock ?? DEFAULT_ROOM_SETTINGS.clock, tournament: room.settings.tournament === true }, room.gameType)) return {};
		return { clockMs: [GAME_CLOCK_MS, GAME_CLOCK_MS], clockStart: room.settings.clockStart ?? DEFAULT_ROOM_SETTINGS.clockStart };
	}

	/** The table's series is over: every seat goes back to its registered deck (see `recordGame`). */
	function restoreSeriesDecks(roomId: string, tableId: string): void {
		const after = magicView(rooms.get(roomId));
		if (after === undefined) return;
		for (const p of playersOf(rooms, after, tableId)) {
			const registered = p.state.seriesDeck;
			if (registered === null || typeof registered === 'string') continue;
			rooms.setPlayerState(roomId, p.member.id, { ...p.state, deck: registered });
			log({ evt: 'room-deck-restored', room: roomId, table: tableId, deck: registered.verdict.deckName });
		}
	}

	/** The table still naming `match` lets go of it (`endTableMatch`); none, nothing. */
	function endMatchOfTable(match: GameOverMatch): void {
		const room = rooms.roomOfMatch(match.id);
		const table = room?.tables.find((t) => t.matchId === match.id);
		if (room === undefined || table === undefined) return;
		endTableMatch(room, table, match.id, match);
	}

	/**
	 * A table's match is not live any more. **Two different letting-go's:** a game
	 * that finished (`gameOutcome`: Forge called
	 * a victory and a defeat, a concede among them, or a draw) advances the
	 * series ledger (`recordGameResult` — the game is appended, a seat's `wins`
	 * may increment, the phase may become `sideboarding` or `done`); one that
	 * did not (the server stopped it, the JVM failed, or the registry has no
	 * record at all) has no outcome to record (`releaseTableMatch` — the
	 * series' phase is untouched).
	 */
	function endTableMatch(room: MagicRoomView, table: RoomTable, matchId: string, match: Omit<GameOverMatch, 'id'> | undefined): void {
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
	 * **`over` releases too, not only `stopped`/`failed`:** a finished match sits in `over` for
	 * `overGraceMs` before its host stops, and the room must not send a returning player back into
	 * it or refuse a Rematch's Ready meanwhile. The match itself is untouched: a player still on
	 * the match screen mid-grace is unaffected.
	 *
	 * This is the one place in the server that can ask play's match registry
	 * about a table's match, so it is also where the table is told to let go
	 * of it (`endTableMatch`). Either way the decks stay held — a Rematch
	 * plays them again — and nobody is ready, because the start that made this
	 * match spent both Readys.
	 */
	function liveMatchId(room: MagicRoomView, table: RoomTable): string | null {
		if (table.matchId === null) return null;
		const registry = deps.matches?.() ?? null;
		// No registry to ask: report what the table holds rather than clearing it.
		if (registry === null) return table.matchId;
		const match = registry.get(table.matchId);
		if (match?.status === 'starting' || match?.status === 'running') return table.matchId;
		endTableMatch(room, table, table.matchId, match);
		return null;
	}

	/**
	 * The pool a room's TABLE actually plays — `room.format` for a constructed
	 * room, and the pod's own drafted pool for a `draft` one.
	 *
	 * `room.format` is a constructed room's own setting (`PATCH /api/rooms/:id
	 * { format }`) and nothing a `draft` room's leader ever points at its own
	 * pod with, so it is typically some unrelated frozen era. A pod's tables play the pod
	 * EVERYONE THERE drafted, and `room.id` IS that pod's id (one door, one id),
	 * so this never has to ask the draft registry which pod a
	 * draft room's table plays.
	 */
	function effectivePoolOf(room: MagicRoomView): string {
		return room.gameType === 'draft' ? draftPoolId(room.id) : gameOf(room).format;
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
	const poolName = (pool: string): string => poolLabel(pool, library, 'their');

	/**
	 * A pod's drafted-pool rules, with its room ruleset's deck part laid over Limited's (`rulesetDeckOf`).
	 * The ruleset comes off the stored room (`rulesetOf`), never its view: building a pod room's view
	 * asks `GameHooks.built`, which asks this.
	 */
	function draftRulesOf(draftId: string): DeckRules {
		return { kind: 'draft', draftId, ...rulesetDeckOf(rooms.rulesetOf(podOfDraftId(draftId).roomId)) };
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

	/**
	 * Both seats ready, a match live, or a Gauntlet drawn and not yet decided:
	 * the table is nobody's to leave: a player may give up their seat, but not
	 * once both players are ready; from there they are locked in until they
	 * concede. A decided series or Gauntlet holds nothing.
	 */
	function tableLocked(room: MagicRoomView, players: TablePlayer[], matchId: string | null, tableId: string): boolean {
		return matchId !== null || (players.length >= TABLE_SEATS && players.every((p) => p.ready)) || gauntlets.holdsTable(room, tableId);
	}

	/**
	 * The table as ONE caller may see it: every seat's name and ready flag, and
	 * the caller's own deck — never anybody else's.
	 *
	 * The deck someone picked is hidden information; whether they are ready is
	 * all anyone else needs. So another seat carries no deck
	 * field at all — not its name, its legality, its fault count or its choice —
	 * for the other player and for a member with no seat alike. Ready is enough
	 * to know who is being waited on, and it already implies a legal deck:
	 * `POST …/ready` refuses without one, and every deck load clears it.
	 *
	 * Your own deck's faults are a count; the list is named once, by the
	 * refusal when you try to ready.
	 */
	function tableView(room: MagicRoomView, me: string, table: RoomTable): TableViewRow {
		// `liveMatchId` FIRST: it can write the table (`recordGameResult` /
		// `releaseTableMatch`), and `playersOf` has to read the room AFTER that
		// write or this very response could describe a room it also reports as
		// changed.
		const matchId = liveMatchId(room, table);
		const players = playersOf(rooms, room, table.id);
		const held = readPlayerState(rooms.playerState(room.id, me));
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
				seats: TABLE_SEATS,
				// Once both players are ready, or a
				// match is live, the seats are locked and nobody stands up. One fact,
				// so the screen draws Stand up disabled from the same bit the server
				// refuses on (`tableLocked`).
				locked: tableLocked(room, players, matchId, table.id),
				// The table's series phase, read AFTER `liveMatchId`'s own write, so a
				// table read that just recorded a game already says where it led. A
				// screen that follows the table learns of a move into `sideboarding`
				// here even when nobody's ready flag changed: the agreement that
				// begins it spends both Readys, so the flags read as they did before.
				phase: magicView(rooms.get(room.id))?.tables.find((t) => t.id === table.id)?.series.phase ?? table.series.phase,
			},
			// `player` is "I have a deck at this table"; `leader` is "this room's
			// settings are mine to change". A member can be either, both or neither,
			// and no client can derive the second one for itself: `room.leader` is a
			// hashed ParticipantId and nothing tells a caller which id is theirs.
			// `deck` is the deck I hold, which a tournament's entrant holds unseated.
			// `aiDeck`: the AI's deck the caller picked for this table, by name; null for Random.
			you: { player: players.some((p) => p.member.id === me), leader: room.leader === me, deck: held === null ? null : ownDeckOf(room, held, matchId, me), aiDeck: held?.aiDeckPicked?.name ?? null },
			// In seat order. `seat` is the seat they sit in, which a screen draws them at; with the
			// first seat empty, the one player's `seat` is 1.
			players: players.map((p) => ({
				seat: p.seat,
				name: p.member.name,
				// The character this player picked, when they have one: a face is not
				// hidden information. Spread, so the key is ABSENT rather than
				// present-and-undefined for an in-process reader as well as over JSON.
				...(p.member.avatarId === undefined ? {} : { avatarId: p.member.avatarId }),
				you: p.member.id === me,
				ready: p.ready,
				// Yours alone; null for a seat you took ahead of a deck, and for an
				// All Random deck not yet played (`dealtUnseen`).
				...(p.member.id === me ? { deck: ownDeckOf(room, p.state, matchId, me) } : {}),
			})),
		};
	}

	/** My own deck as I am told it: none while it is an All Random deck I have not seen played. */
	function ownDeckOf(room: MagicRoomView, state: TablePlayerState, matchId: string | null, me: string): SeatDeckRow | null {
		return dealtUnseen(room, state, matchId, me) ? null : ownDeckView(state.deck);
	}

	/**
	 * An All Random deck its player has not yet seen played: dealt (a deal registers no series deck
	 * until its game starts, `dealDecks`), or in a match still running. Its name waits until the game
	 * has concluded and the players are back in the room.
	 */
	function dealtUnseen(room: MagicRoomView, state: TablePlayerState, matchId: string | null, memberId: string): boolean {
		if (randomPoolOf(room) === null) return false;
		if (matchId !== null) return true;
		if (seriesTextOf(state) !== null) return false;
		// A locked tournament seats the same deck every round, with no series deck yet: its entrant has
		// seen it once they have finished a match with it. A bye is not a match.
		const lockedTournament = room.settings.tournament === true && room.settings.tournamentDecks === 'locked';
		return !(lockedTournament && (gameOf(room).pod?.results ?? []).some((r) => r.playerB !== null && (r.playerA === memberId || r.playerB === memberId)));
	}

	/** A room made for an event seats nobody until its seats open (`Lobby.seatsShutUntil`): answered 409 here. */
	function seatsShut(room: MagicRoomView, res: Response): boolean {
		if (rooms.seatsShutUntil(room.id) === null) return false;
		res.status(409).json({ error: SEATS_SHUT });
		return true;
	}

	function wrongGameType(room: MagicRoomView, res: Response): boolean {
		if (room.gameType === CONSTRUCTED_GAME_TYPE) return false;
		if (room.gameType === 'draft' && (gameOf(room).pod?.phase === 'rounds' || gameOf(room).pod?.phase === 'done')) return false;
		res.status(409).json({ error: `this room plays ${room.gameType}, not ${CONSTRUCTED_GAME_TYPE} or a pod at its tables` });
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

	/**
	 * What a seat's deck at one of the room's tables is checked by, as `seatDeckRule` answers for it: the
	 * pool's own rules with the room ruleset's deck part over them, or the pool's alone for a deck without
	 * a command zone that a command zone format seats beside its own (`plainDecks`). A deck the room seats
	 * not at all is checked by the deck part too, which refuses it (no commander, or a command zone the
	 * room has none of). A command zone format brings its own card pool, any card under its rules
	 * (Forge's Commander is every card but its banned list), so in a constructed room it is checked on
	 * Free pick's arm and the room's era does not narrow it: no era's library deck has a commander, and a
	 * deck built for one is built from every card. A drafted pool is still the pool.
	 */
	function seatRulesOf(room: MagicRoomView, pool: string, seat: DeckRef): DeckRules {
		const ruleset = room.settings.ruleset;
		if (seatDeckRule(ruleset, bringsCommandZone(seat, library)) === 'pool') return rulesOf(pool);
		const deck = rulesetDeckOf(ruleset);
		const own = deck.deck?.command !== undefined && draftIdOfPool(pool) === null;
		return { ...(own ? { kind: 'free' as const } : rulesOf(pool)), ...deck };
	}

	/** The life Forge starts a Constructed game at (`RegisteredPlayer`'s own), which its Commander adds 20 to. */
	const DEFAULT_STARTING_LIFE = 20;

	/**
	 * The room ruleset's game for play's start body: its starting life (`StartMatchBody.startingLife`) and its
	 * command zone's game type (`StartMatchBody.command`). Nothing of either when the room sets none.
	 *
	 * The table's commander (`game.sharedCommander`, `StartMatchBody.sharedCommander`) is played as Forge's
	 * Commander, whose rules for a commander are the ones it asks for, at the room's own life: Forge's
	 * Commander adds 20, so a room that says nothing is sent Forge's 20 by name. It goes by the catalog's
	 * own spelling of it, and a name no card has is an error here, before a JVM is committed to the match.
	 */
	function gameRulesOf(room: MagicRoomView): GameRules | { error: string } {
		const ruleset = room.settings.ruleset;
		// A Commander deck's commander the table gives (`deck.commander`) plays at Forge's Commander life, as any Commander deck does.
		const given = givenCommander(ruleset?.deck);
		const named = given ?? ruleset?.game.sharedCommander;
		const startingLife = ruleset?.game.startingLife;
		if (named !== undefined) {
			const card = deps.cards?.(named);
			if (card === null || card === undefined) return { error: `this room's rules put ${JSON.stringify(named)} in every command zone, and no card has that name` };
			const life = startingLife ?? (given === undefined ? DEFAULT_STARTING_LIFE : undefined);
			return { ...(life === undefined ? {} : { startingLife: life }), command: 'commander', sharedCommander: card.name };
		}
		const command = ruleset?.deck.command;
		return { ...(startingLife === undefined ? {} : { startingLife }), ...(command === undefined ? {} : { command }) };
	}

	function rulesOf(pool: string): DeckRules {
		if (pool === FREE_PICK) return { kind: 'free' };
		const draftId = draftIdOfPool(pool);
		return draftId === null ? { kind: 'standard', format: pool } : { kind: 'draft', draftId };
	}

	/** An All Random room's pool, or null for every other room. */
	function randomPoolOf(room: MagicRoomView): RandomPool | null {
		if (room.gameType !== CONSTRUCTED_GAME_TYPE || gameOf(room).mode !== 'random') return null;
		const options = RandomOptionsSchema.safeParse(gameOf(room).modeOptions);
		return options.success ? options.data.pool : null;
	}

	/** A room whose decks the server deals rather than its seats pick: All Random and Gauntlet. */
	function dealsDecks(room: MagicRoomView): boolean {
		return randomPoolOf(room) !== null || gauntlets.isGauntlet(room);
	}

	/**
	 * The pool ONE table plays: the room's (`effectivePoolOf`), except at a table
	 * whose decks the server dealt, where it is the era they were dealt in. Every
	 * deck `dealDecks` holds records that era in its `choice.rules`, so two tables
	 * of one room play their own eras and a Rematch keeps its own.
	 */
	function tablePoolOf(room: MagicRoomView, players: TablePlayer[]): string {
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
		room: MagicRoomView,
		tableId: string,
		players: TablePlayer[],
		ids: readonly string[],
		era: string,
		opts: { vsBot: boolean; ready?: boolean },
	): { ok: true; players: TablePlayer[] } | { ok: false; error: string } {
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
			// A deal deals the AI's deck itself: a pick of it does not survive.
			delete state.aiDeckPicked;
			rooms.setPlayerState(room.id, p.member.id, state);
			if (opts.ready !== undefined) rooms.setSeatReady(room.id, tableId, p.member.id, opts.ready);
		}
		return { ok: true, players: playersOf(rooms, room, tableId) };
	}

	/** Whether an All Random room keeps each table's first deal for every game (`RandomOptions.lock`). */
	function randomLocked(room: MagicRoomView): boolean {
		const options = RandomOptionsSchema.safeParse(gameOf(room).modeOptions);
		return options.success && options.data.lock === true;
	}

	/**
	 * Deal an All Random table: one random era of the room's
	 * pool, and a different deck from it for each seat, the AI's included.
	 * A series keeps its deal: between its games (a Rematch's sideboarding
	 * included) the seats play the decks they hold; a re-deal waits for the
	 * room, with no game in progress. So does a Rematch (`rematch`, the
	 * result screen's own press) of a decided series. Each new series started
	 * from the room deals fresh, unless the room locks its decks: then a table
	 * whose seats already hold theirs plays the same two. A tournament's table always keeps what it holds: a
	 * locked tournament seats each entrant's locked deck there, and a per-round
	 * one seats none, so its first game deals (a Bo3 of Classic or All Random
	 * plays the same deck, `tournament-mode-plan.md`).
	 *
	 * A no-op for any other room.
	 */
	function dealRandom(
		room: MagicRoomView,
		tableId: string,
		players: TablePlayer[],
		vsBot: boolean,
		rematch: boolean,
	): { ok: true; players: TablePlayer[] } | { ok: false; error: string } {
		const pool = randomPoolOf(room);
		if (pool === null) return { ok: true, players };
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
		// `Math.random`, not the injected `random`: `tables.test.ts`'s vs-bot Rematch
		// test pins `Math.random` to prove a re-draw cannot land on the same deck by luck.
		return offered.length === 0 ? null : offered[Math.floor(Math.random() * offered.length)]!;
	}

	/**
	 * `startFromRoom`'s vs-bot draw for a new series (no drafted or kept deck): what the room's pool
	 * offers a player. In a command zone's room that is `owner`'s own legal command decks — the Decks
	 * page's, under the same gate as the seat they play — with `playing` left out when another is
	 * legal, so the AI is not their mirror; with none, and anywhere a deck without a command zone sits
	 * (`seatedDecks`), a random library deck legal in the pool (`pickLibraryBotDeckId`). Null when
	 * there is nothing to play.
	 */
	async function pickBotDeckText(room: MagicRoomView, pool: string, owner: string, userId: string | null, playing: string): Promise<string | null> {
		const seated = seatedDecks(room.settings.ruleset);
		const fromLibrary = (): string | null => {
			if (!seated.plain) return null;
			const id = pickLibraryBotDeckId(pool, owner);
			return id === null ? null : library.deck(id)!.text;
		};
		// A caller with no storable user id has no decks to read.
		if (!seated.command || deps.builtDecks === undefined || userId === null || !isStorableUserId(userId)) return fromLibrary();
		const legal = ((await deps.builtDecks(userId)) ?? [])
			.map((b) => b.dck)
			.filter((dck) => {
				if (!bringsCommandZone({ dck }, library) && givenCommander(room.settings.ruleset?.deck) === undefined) return false;
				const verdict = checkSeat({ deck: { dck }, rules: seatRulesOf(room, pool, { dck }) }, contextFor(owner));
				return !('error' in verdict) && verdict.legal;
			});
		// The same deck by its cards, not its text: a seat's deck and the saved one it came from can be spelled differently.
		const others = legal.filter((dck) => !sameCards(dck, playing));
		const offered = others.length > 0 ? others : legal;
		return offered.length === 0 ? fromLibrary() : offered[Math.floor(Math.random() * offered.length)]!;
	}

	/** Whether two `.dck` texts hold the same commander, main deck and sideboard, by card name and count. */
	function sameCards(a: string, b: string): boolean {
		const da = deckFromDeckFile(parseDck(a));
		const db = deckFromDeckFile(parseDck(b));
		return (['command', 'main', 'sideboard'] as const).every((part) => sameMultiset(multisetOf(da[part] ?? [], false), multisetOf(db[part] ?? [], false)));
	}

	/** Seat `me` at a board-state room's empty table with the deck they hold, or a legal library one. The reason it could not, or null. */
	function seatOnBoard(room: MagicRoomView, tableId: string, me: string): string | null {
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
	function unknownPool(room: MagicRoomView, res: Response): boolean {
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
	 * …/deck` runs during a table's `sideboarding` phase. Basic
	 * lands are excluded from the comparison when the room's pool is a DRAFTED
	 * one (`draftIdOfPool`): a draft's deck editor treats basics as free and
	 * unlimited, so sideboarding one does too. For every other pool a basic is
	 * part of the fixed 75 like any other card. `null` when it is legal.
	 */
	function sideboardIssue(room: MagicRoomView, previousText: string, nextText: string): string | null {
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
	 * The caller's own deck in this room, as the deck peek draws it: the build their pod's next table seats,
	 * a locked tournament's snapshot, or what their seat holds (`Lobby.nextDeck`). Only ever the
	 * caller's: anyone else's is hidden information, and nobody else's is asked for here.
	 */
	tables.get('/rooms/:roomId/my-deck', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const next = rooms.nextDeck(found.room.id, found.me);
		const deck = next === null ? null : 'deck' in next ? readDeck(next.deck) : (readPlayerState(next.state)?.deck ?? null);
		if (deck === null) return refuse(res, 404, 'no deck of yours in this room');
		const costs = deps.deckCosts?.()?.(effectivePoolOf(found.room)) ?? LIBRARY_CARD_COSTS;
		res.json(deckListOf(deck.text, costs, draftedDeckOf(effectivePoolOf(found.room), found.me, deck.text) !== undefined));
	});

	tables.put('/rooms/:roomId/deck', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const parsed = parseDeckBody(req.body);
		if (!parsed.ok) return refuse(res, 400, parsed.error);
		const table = resolveTable(res, room, parsed.table);
		if (table === null) return;
		if (liveMatchId(room, table) !== null) return refuse(res, 409, 'the match has already started');
		if (unknownPool(room, res)) return;
		// A dealt table's decks are the server's (`dealDecks`); a seat changes its own
		// only by sideboarding it, in the era it was dealt — and a Gauntlet never sideboards.
		if (dealsDecks(room) && (gauntlets.isGauntlet(room) || table.series.phase !== 'sideboarding')) return refuse(res, 409, "this table's decks are dealt");
		// A draft room with `deckEdits` off: a player who has played keeps that deck, and only re-splits it while sideboarding.
		if (table.series.phase !== 'sideboarding' && rooms.deckEditsClosed(room.id, me)) return refuse(res, 409, DECK_EDITS_OFF);
		// A tournament whose field is open holds each deck on its member, which is where its lock reads an
		// entrant's: the room's table seats nobody for it, so it is never full for a third entrant.
		const fieldOpen = rooms.tournamentFieldOpen(room.id);
		const players = playersOf(rooms, room, table.id);
		const seat: SeatRequest = { deck: parsed.deck, rules: seatRulesOf(room, tablePoolOf(room, players), parsed.deck) };
		const mine = players.find((p) => p.member.id === me);
		const takesSeat = mine === undefined && !fieldOpen;
		if (takesSeat && players.length >= TABLE_SEATS) return refuse(res, 409, 'this table already has two players');
		if (mine === undefined && seatsShut(room, res)) return;
		const verdict = checkSeat(seat, context(req));
		if ('error' in verdict) return refuse(res, 400, verdict.error);
		// Sideboarding: a resubmission is accepted only when it is
		// the SAME 75(ish) the series started with, differently split — never a
		// different deck wearing the room's legality check.
		const registered = mine === undefined ? null : seriesTextOf(mine.state);
		if (table.series.phase === 'sideboarding' && registered !== null) {
			const issue = sideboardIssue(room, registered, verdict.text);
			if (issue !== null) return refuse(res, 409, issue);
		}
		// A new deck un-readies you: what you readied with is not what you hold.
		// `choice` keeps the room's rules beside the deck, so the hold records which
		// pool its verdict was taken in even after the leader moves the room.
		//
		// Loading a deck while unseated takes a free seat (`takesSeat`, and the
		// table not full, above): a browser that goes Random → Ready without
		// sitting first still plays, and so does every spec written before
		// `POST …/sit` existed. An open tournament field's deck takes none.
		const state: TablePlayerState = {
			v: 1,
			deck: { choice: seat, verdict: publicVerdict(verdict), text: verdict.text },
			seriesDeck: mine?.state.seriesDeck ?? null,
			// The bot's deck stays with the seat: a sideboarded 75 is the same series.
			...(mine?.state.aiDeck === undefined ? {} : { aiDeck: mine.state.aiDeck }),
			...(mine?.state.aiDeckPicked === undefined ? {} : { aiDeckPicked: mine.state.aiDeckPicked }),
		};
		if ((!fieldOpen && !rooms.sit(room.id, table.id, me)) || !rooms.setPlayerState(room.id, me, state)) {
			noMatch(res);
			return;
		}
		rooms.setSeatReady(room.id, table.id, me, false);
		log({ evt: 'room-deck-loaded', room: room.id, table: table.id, deck: verdict.deckName, rules: verdict.rulesName, legal: verdict.legal, sat: takesSeat });
		answerTable(res, me, room, table);
	});

	/**
	 * The AI's deck, picked by the table's one seated player: the deck Play the AI then plays, every
	 * series — where a drawn one is drawn again by a new one — or, with `{ deck: null }`, Random again.
	 * Checked by the rule the seat's own deck is checked by (`seatRulesOf`) and refused by name when it
	 * is not legal; never at a table that deals its decks, that a match has locked, or that someone
	 * else sits at — the AI's deck is the one human's to pick, as Play the AI is theirs to press.
	 */
	tables.put('/rooms/:roomId/ai-deck', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const body = (req.body ?? {}) as Record<string, unknown>;
		if (typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'deck' && k !== 'table')) return refuse(res, 400, 'body is { deck: DeckRef | null, table? }');
		const table = resolveTable(res, room, body.table);
		if (table === null) return;
		if (liveMatchId(room, table) !== null) return refuse(res, 409, 'the match has already started');
		if (dealsDecks(room)) return refuse(res, 409, "this table's decks are dealt");
		const players = playersOf(rooms, room, table.id);
		if (players.length !== 1 || players[0]!.member.id !== me) return refuse(res, 409, "the AI's deck is the table's one seated player's to pick");
		const mine = players[0]!;
		if (body.deck === null) {
			const state: TablePlayerState = { ...mine.state };
			delete state.aiDeck;
			delete state.aiDeckPicked;
			if (!rooms.setPlayerState(room.id, me, state)) {
				noMatch(res);
				return;
			}
			log({ evt: 'room-ai-deck-cleared', room: room.id, table: table.id });
			answerTable(res, me, room, table);
			return;
		}
		const parsed = parseDeckBody(body);
		if (!parsed.ok) return refuse(res, 400, parsed.error);
		if (unknownPool(room, res)) return;
		const pool = tablePoolOf(room, players);
		const seat: SeatRequest = { deck: parsed.deck, rules: seatRulesOf(room, pool, parsed.deck) };
		const verdict = checkSeat(seat, context(req));
		if ('error' in verdict) return refuse(res, 400, verdict.error);
		// A guard in the player's own words: the sentence names the deck and the pool, never a card.
		if (!verdict.legal) return refuse(res, 422, `the AI's deck "${verdict.deckName}" is not legal in ${poolName(pool)}`);
		const state: TablePlayerState = { ...mine.state, aiDeck: verdict.text, aiDeckPicked: { name: verdict.deckName } };
		if (!rooms.setPlayerState(room.id, me, state)) {
			noMatch(res);
			return;
		}
		log({ evt: 'room-ai-deck-picked', room: room.id, table: table.id, deck: verdict.deckName, rules: verdict.rulesName });
		answerTable(res, me, room, table);
	});

	tables.post('/rooms/:roomId/ready', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const body = (req.body ?? {}) as Record<string, unknown>;
		const keys = Object.keys(body);
		if (typeof body.ready !== 'boolean' || keys.some((k) => k !== 'ready' && k !== 'table' && k !== 'rematch') || (body.rematch !== undefined && body.rematch !== true)) return refuse(res, 400, 'body is { ready: boolean, table?, rematch?: true }');
		// Pressed on a finished game's Rematch, not the room's Ready: the decks are kept, even into a new series.
		const rematch = body.rematch === true;
		const table = resolveTable(res, room, body.table);
		if (table === null) return;
		if (liveMatchId(room, table) !== null) return refuse(res, 409, 'the match has already started');
		const players = playersOf(rooms, room, table.id);
		const seat = players.findIndex((p) => p.member.id === me);
		const mine = players[seat];
		// A seat without a deck readies nothing: the same sentence for "not
		// seated" and "seated, no deck", because the fix is the same. An All
		// Random seat readies with none: both Readys deal the decks, below.
		const dealt = randomPoolOf(room) !== null;
		if (mine === undefined || (mine.state.deck === null && !dealt)) return refuse(res, 409, dealt ? 'take a seat before you ready up' : 'load a deck before you ready up');
		// An illegal deck blocks THIS player's ready and nobody else's, and says
		// which card did it — the same sentence the gate refuses a match with.
		if (body.ready && mine.state.deck !== null && !mine.state.deck.verdict.legal) {
			const line = refusalLine(seat, { ...mine.state.deck.verdict, text: mine.state.deck.text });
			log({ evt: 'room-ready-refused', room: room.id, table: table.id, issues: mine.state.deck.verdict.issues.length });
			res.status(422).json({ error: line });
			return;
		}
		if (!rooms.setSeatReady(room.id, table.id, me, body.ready)) {
			noMatch(res);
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
				} else if (nowPlayers.length === TABLE_SEATS) {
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
	 * Sitting is its own act. `seat` picks the seat, as a pod's
	 * seats do; absent, the first free one. Someone already seated moves to the
	 * seat they pick (their deck goes with them). Idempotent: a seat you hold is
	 * answered 200 with the table as it stands. A deck is NOT required to sit,
	 * and `PUT …/deck` still seats an unseated caller, so neither path is the
	 * only way in.
	 */
	tables.post('/rooms/:roomId/sit', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const parsedBody = parseSitBody(req.body);
		if (!parsedBody.ok) return refuse(res, 400, parsedBody.error);
		const table = resolveTable(res, room, parsedBody.table);
		if (table === null) return;
		if (liveMatchId(room, table) !== null) return refuse(res, 409, 'the match has already started');
		const { seat } = parsedBody;
		const players = playersOf(rooms, room, table.id);
		const mine = players.find((p) => p.member.id === me);
		if (mine !== undefined && (seat === undefined || mine.seat === seat)) {
			res.json(tableView(room, me, table));
			return;
		}
		if (gauntlets.holdsTable(room, table.id)) return refuse(res, 409, 'the Gauntlet has started');
		if (mine !== undefined && tableLocked(room, players, null, table.id)) return refuse(res, 409, 'both players are ready — the table is locked');
		if (seat !== undefined && players.some((p) => p.seat === seat)) return refuse(res, 409, 'that seat is already taken');
		if (seatsShut(room, res)) return;
		if (mine === undefined && players.length >= TABLE_SEATS) return refuse(res, 409, 'this table already has two players');
		// A move keeps the deck the player already holds; only someone new to the table starts empty.
		if (!rooms.sit(room.id, table.id, me, seat) || (mine === undefined && !rooms.setPlayerState(room.id, me, EMPTY_SEAT))) {
			noMatch(res);
			return;
		}
		const sat = rooms.seats(room.id, table.id).find((s) => s.memberId === me)?.seat;
		log({ evt: 'room-sat', room: room.id, table: table.id, seat: sat, ...(mine === undefined ? {} : { from: mine.seat }) });
		answerTable(res, me, room, table);
	});

	/**
	 * Giving the seat back, with the deck and the ready flag that sat on it.
	 * Refused once the table is locked (`tableLocked`): the server enforces the
	 * lock, the screen only mirrors it. Nobody can stand somebody else up —
	 * the seat row is the caller's own, as every other write here is.
	 */
	tables.post('/rooms/:roomId/stand', (req: Request, res: Response) => {
		const found = tableFor(req, res, String(req.params.roomId));
		if (found === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const parsedBody = parseTableBody(req.body);
		if (!parsedBody.ok) return refuse(res, 400, parsedBody.error);
		const table = resolveTable(res, room, parsedBody.table);
		if (table === null) return;
		const matchId = liveMatchId(room, table);
		if (matchId !== null) return refuse(res, 409, 'the match has already started');
		const players = playersOf(rooms, room, table.id);
		const seat = players.findIndex((p) => p.member.id === me);
		if (seat < 0) {
			res.json(tableView(room, me, table));
			return;
		}
		if (tableLocked(room, players, matchId, table.id)) return refuse(res, 409, 'both players are ready — the table is locked');
		if (!rooms.stand(room.id, table.id, me) || !rooms.setPlayerState(room.id, me, undefined)) {
			noMatch(res);
			return;
		}
		log({ evt: 'room-stood', room: room.id, table: table.id, seat, hadDeck: players[seat]!.state.deck !== null });
		answerTable(res, me, room, table);
	});

	api.use('/tables', tables);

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

	const ctx: TablesContext = {
		deps, rooms, library, log, random, gauntlets, contextFor, context, tableFor, resolveTable, wrongGameType, unknownPool, liveMatchId, tablePoolOf, randomPoolOf, dealsDecks, dealRandom, seatOnBoard,
		rulesOf, draftRulesOf, seatRulesOf, gameRulesOf, clockOf, poolName, tableDeckOfLibrary, pickLibraryBotDeckId, pickBotDeckText, draftedBotDeck, draftedDeckOf,
	};
	rooms.useGameHooks(tableHooks(ctx));
	deps.draftRooms?.setPodLookup((podId) => rooms.podDraft(podId));
	attachTableStart(api, ctx);

	/** A library deck's id by its exact text — what a seat's deck was picked as, read back off the spec. */
	const libraryIdByText = new Map(library.decks.map((d) => [d.text, d.id]));

	/**
	 * What a match was played from, as its report's attrs (`stats/report.ts`'s `MatchStart.attrs`),
	 * read off the room: a draft room's three rounds are its pod's plan, so all three on one cube
	 * (or one set, in either style) name it, and rounds that mix are `custom`. A room that drafts
	 * nothing is `constructed`, a Free pick table with a drafted deck included. `draftId` is the pod
	 * the match's pool was drafted in; `event` is the tournament the room is playing, the id its
	 * standings are kept under (`room/pods.ts`'s `tournamentId`), once its field is dealt.
	 */
	const sourceOf = (room: MagicRoomView, pool: string): Record<string, string> => {
		const game = gameOf(room);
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
			const room = magicView(rooms.get(roomId));
			const table = room?.tables.find((t) => t.id === tableId);
			if (room === undefined || table === undefined) return false;
			recordGame(room, table, table.matchId ?? `awarded-${String(Date.now())}`, winner);
			return true;
		},
		seatAvatar(matchId, memberId) {
			const room = rooms.roomOfMatch(matchId);
			if (memberId === AI_SEAT_OWNER) {
				const table = room?.tables.find((t) => t.matchId === matchId);
				return room === undefined ? undefined : tableAi(rooms, room, table?.id)?.avatarId;
			}
			return room?.members.find((m) => m.id === memberId)?.avatarId;
		},
		seatLook(matchId, memberId) {
			return rooms.roomOfMatch(matchId)?.members.find((m) => m.id === memberId)?.look;
		},
		matchStart(match) {
			const room = rooms.roomOfMatch(match.id);
			if (room === undefined) return null;
			// A testing room's own game never reaches the real match-stats store —
			// same reason `matchStart` already answers `null` for a match no room
			// started: `matchStats.gameOver`'s `stats-skipped` log is the one place
			// this is noticed, never a silent special case elsewhere.
			if (room.testing === true) return null;
			// `match.spec` is `MatchShell`'s own field (platform-generic, bare `MatchSpec`); every
			// match this reports on is Forge's, so it is really a `ForgeMatchSpec`.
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
			const seats: MatchStartInput['seats'] = spec.seats.map((s, i) => {
				if (s.ai) return { ai: true, memberId: null, deck: deckOf(s.deck), ...(s.deck === null ? {} : { deckText: s.deck }) };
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
					// A drafted deck's stats row is named by its drafter, day and set when drawn (`http/decks.ts`), by its id.
					deck: deckOf(s.deck, drafted),
					...(s.deck === null ? {} : { deckText: s.deck }),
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
			for (const room of rooms.list().flatMap((r) => magicView(r) ?? [])) for (const table of room.tables) liveMatchId(room, table);
		},
		gameOver: endMatchOfTable,
		matchFreed: endMatchOfTable,
	};
}
