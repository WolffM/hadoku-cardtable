/** What a table holds for each player and the helpers that read it, and `TablesContext`: the table router's state, built in `attachTables`. */
import type { Request, Response } from 'express';
import type { ClockStart, RandomPool, RoomTable, SeatDeckRow } from '@hadoku/shared';
import { notesForParticipant, viewForParticipant, type DraftRooms } from '../room/draftRooms.js';
import type { MagicRoomView } from '../room/lobby.js';
import { magicView, type MagicViewGame } from '../room/magic-view.js';
import { cubePackOf } from '../play/cube-pack.js';
import type { CubePack } from '../play/forge-spec.js';
import { parseDeckRef, type DeckRef, type DeckRules, type DraftPoolLookup, type GateContext, type SeatVerdict } from './gate.js';
import type { GauntletHandle } from './gauntlet.js';
import type { TablesLibrary } from './library.js';
import type { TablesDeps, TablesLog, TablesMatches, TablesRooms } from './routes.js';

/** Magic's part of the room, the fields of it a table reads: `format` and `pod` at their fallbacks for a room of another game. */
type TableGame = Pick<MagicViewGame, 'format' | 'pod'> & Partial<MagicViewGame>;

/** Magic's part of a room with every field at its fallback: what `gameOf` reads for a room of another game. */
const NO_MAGIC_PART: TableGame = Object.freeze({ format: '', pod: null });

/** Magic's part of the room (`MagicRoomView.game`), or every field at its fallback for a room of another game. */
export function gameOf(room: MagicRoomView): TableGame {
	return room.game ?? NO_MAGIC_PART;
}

/** What Booster Tutor opens at a table drafted as `draftId` (`play/cube-pack.ts`): null off a cube draft, or with no cube store. */
export function tableCubePack(deps: Pick<TablesDeps, 'cubeCards' | 'draftRooms'>, rooms: Pick<TablesRooms, 'podDraft'>, draftId: string | null): CubePack | null {
	const plan = draftId === null ? undefined : rooms.podDraft(draftId)?.plan;
	if (draftId === null || plan === undefined || deps.cubeCards === undefined) return null;
	return cubePackOf(plan, deps.cubeCards, deps.draftRooms?.find(draftId)?.app.state?.roundSizes);
}

/** The AI a table plays as: a tournament round's own AI entrant at its table, else the room's character. */
export function tableAi(rooms: TablesRooms, room: MagicRoomView, tableId: string | undefined): { name: string; avatarId: string } | undefined {
	return (tableId === undefined ? undefined : rooms.tournamentPairingOf(room.id, tableId)?.ai) ?? room.game?.ai;
}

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

/**
 * A table's seats: two at every table of both of Magic's types, a Forge match, however big the
 * room. Only a Magic room has tables (`tableFor`).
 */
export const TABLE_SEATS = 2;

/**
 * One member's deck at a table, as it is persisted through the room's
 * `setPlayerState`. Opaque to the lobby, owned here, and read back defensively
 * (`readPlayerState`) because it survives a restart and a deploy.
 */
export interface TableDeck {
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
 * is its own act (a crowded room needs a way to take a seat that is not a race
 * on the deck picker), so `deck` is null between `POST …/sit` and the first
 * `PUT …/deck`. Rows written before sitting was its own act are flat —
 * `choice`/`verdict`/`text` at the top — and `readPlayerState` migrates them on
 * read, because they survive a deploy.
 * A row from before the room held the seats still carries `table`,
 * `seatedAt` and `ready`, which nothing reads.
 */
export interface TablePlayerState {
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
	 * plays it: a Rematch keeps the bot's deck, and Back to room draws a new one.
	 */
	aiDeck?: string;
	/**
	 * The AI's deck as its one human PICKED it (`PUT …/ai-deck`), beside the `aiDeck` it is: the
	 * deck's name for the table to show, and the mark that makes every series play it — a drawn
	 * `aiDeck` is drawn again by a new series. `{ deck: null }` clears it, and so does a deal,
	 * which deals the AI's deck itself.
	 */
	aiDeckPicked?: { name: string };
}

/**
 * A seat's deck as its OWNER reads it at the table (`tableView`): no `.dck`
 * text, and its faults as a count. Nobody else is ever sent this.
 */
export function ownDeckView(deck: TableDeck | null): SeatDeckRow | null {
	if (deck === null) return null;
	const { deckName: name, rulesName, legal, issues } = deck.verdict;
	return { name, rulesName, legal, issueCount: issues.length, choice: deck.choice };
}

/** The registered deck's text, whichever shape the row holds it in. */
export function seriesTextOf(state: TablePlayerState): string | null {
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
export interface LoadedPlayer extends TablePlayer {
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
export function parseDeckBody(raw: unknown): { ok: true; deck: DeckRef; table: unknown } | { ok: false; error: string } {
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
export function parseTableBody(raw: unknown): { ok: true; table: unknown } | { ok: false; error: string } {
	if (raw === undefined) return { ok: true, table: undefined };
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'body is {} or { table }' };
	const extra = Object.keys(raw as Record<string, unknown>).find((k) => k !== 'table');
	if (extra !== undefined) return { ok: false, error: `body: unknown field ${extra}` };
	return { ok: true, table: (raw as { table?: unknown }).table };
}

/** `POST …/sit`'s body: `parseTableBody`'s, plus the seat to take (absent: the first free one). */
export function parseSitBody(raw: unknown): { ok: true; table: unknown; seat: number | undefined } | { ok: false; error: string } {
	if (raw === undefined) return { ok: true, table: undefined, seat: undefined };
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'body is {} or { table?, seat? }' };
	const { seat, ...rest } = raw as { seat?: unknown };
	if (seat !== undefined && (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 0 || seat >= TABLE_SEATS)) {
		return { ok: false, error: `seat must be a seat number below ${TABLE_SEATS}` };
	}
	const table = parseTableBody(rest);
	return table.ok ? { ...table, seat } : table;
}

export function readDeck(raw: unknown): TableDeck | null {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
	const d = raw as Partial<TableDeck>;
	if (typeof d.text !== 'string') return null;
	if (typeof d.verdict !== 'object' || d.verdict === null || typeof d.verdict.legal !== 'boolean') return null;
	if (typeof d.choice !== 'object' || d.choice === null) return null;
	return { choice: d.choice, verdict: d.verdict, text: d.text };
}

/** What a seat holds before anything is loaded into it. */
export const EMPTY_SEAT: TablePlayerState = { v: 1, deck: null, seriesDeck: null };

export function readPlayerState(raw: unknown): TablePlayerState | null {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
	const s = raw as Partial<TablePlayerState> & Partial<TableDeck>;
	if (s.v !== 1) return null;
	const seriesDeck = typeof s.seriesDeck === 'string' ? s.seriesDeck : readDeck(s.seriesDeck);
	const ai = typeof s.aiDeck === 'string' ? { aiDeck: s.aiDeck } : {};
	const picked = typeof s.aiDeckPicked === 'object' && s.aiDeckPicked !== null && typeof s.aiDeckPicked.name === 'string' ? { aiDeckPicked: s.aiDeckPicked } : {};
	// A row written before seats were their own act: the deck's fields sit flat
	// at the top. It still reads as a seat that holds that deck.
	const deck = 'deck' in s ? (s.deck === null ? null : readDeck(s.deck)) : readDeck(s);
	return { v: 1, deck, seriesDeck, ...ai, ...picked };
}

/** The players whose seats hold a deck, in seat order; a seat without one is left out. */
export function loadedOf(players: TablePlayer[]): LoadedPlayer[] {
	const out: LoadedPlayer[] = [];
	for (const p of players) if (p.state.deck !== null) out.push({ ...p, deck: p.state.deck });
	return out;
}

export interface TablePlayer {
	/** The room's member row, verbatim — `playersOf` does not rebuild it. */
	member: MagicRoomView['members'][number];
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
export function playersOf(rooms: TablesRooms, room: MagicRoomView, tableId: string = room.tables[0]!.id): TablePlayer[] {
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
	// Every table with a live match, not only the first: a member
	// holds at most one seat at a time, but checking every table is cheap and
	// correct even if that ever changes.
	for (const table of room.tables) {
		if (table.matchId === null) continue;
		const match = registry.get(table.matchId);
		if (match === undefined || (match.status !== 'starting' && match.status !== 'running')) continue;
		const seat = match.seatOf(change.memberId);
		if (seat === null) continue;
		match.session.seatAvatarChanged(seat);
	}
}

/** A room ruleset's game as play's start body carries it (`StartMatchBody`): `routes.ts`'s `gameRulesOf`. */
export interface GameRules {
	startingLife?: number;
	command?: 'commander' | 'oathbreaker';
	sharedCommander?: string;
}

/** The table router's state and the helpers its other files call: `attachTables`' own, so every file reads the same rooms, registry and Gauntlets. */
export interface TablesContext {
	deps: TablesDeps;
	rooms: TablesRooms;
	library: TablesLibrary;
	log: TablesLog;
	random: () => number;
	gauntlets: GauntletHandle;
	contextFor(memberId: string): GateContext;
	context(req: Request): GateContext;
	tableFor(req: Request, res: Response, roomId: string): { room: MagicRoomView; me: string } | null;
	resolveTable(res: Response, room: MagicRoomView, raw: unknown): RoomTable | null;
	wrongGameType(room: MagicRoomView, res: Response): boolean;
	unknownPool(room: MagicRoomView, res: Response): boolean;
	liveMatchId(room: MagicRoomView, table: RoomTable): string | null;
	tablePoolOf(room: MagicRoomView, players: TablePlayer[]): string;
	randomPoolOf(room: MagicRoomView): RandomPool | null;
	dealsDecks(room: MagicRoomView): boolean;
	dealRandom(room: MagicRoomView, tableId: string, players: TablePlayer[], vsBot: boolean, rematch: boolean): { ok: true; players: TablePlayer[] } | { ok: false; error: string };
	seatOnBoard(room: MagicRoomView, tableId: string, me: string): string | null;
	rulesOf(pool: string): DeckRules;
	draftRulesOf(draftId: string): DeckRules;
	/** A seat's deck rules at one of the room's tables: the pool's, the room ruleset's deck part over them (`routes.ts`). */
	seatRulesOf(room: MagicRoomView, pool: string, seat: DeckRef): DeckRules;
	gameRulesOf(room: MagicRoomView): GameRules | { error: string };
	clockOf(room: MagicRoomView): { clockMs?: [number, number]; clockStart?: ClockStart };
	poolName(pool: string): string;
	tableDeckOfLibrary(deckId: string, rules: DeckRules, owner: string): TableDeck | null;
	pickLibraryBotDeckId(pool: string, owner: string): string | null;
	/**
	 * The AI's deck for a new series, drawn from what the room's pool offers a player: in a command
	 * zone's room one of `owner`'s own legal command decks (`playing`, the one they are playing, left
	 * out when another is legal — no library deck has a commander), anywhere else a random library deck
	 * legal in the pool. Null when there is nothing to play; `startFromRoom` names the pool.
	 */
	pickBotDeckText(room: MagicRoomView, pool: string, owner: string, userId: string | null, playing: string): Promise<string | null>;
	draftedBotDeck(draftId: string, seat: number): string | null;
	draftedDeckOf(pool: string, owner: string, text: string | null): string | undefined;
}
