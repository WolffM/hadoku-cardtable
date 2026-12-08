/**
 * The saved-room codec: `RoomRecord`/`TableRecord` (the shape a
 * `FileLobby` instance holds in memory) and `StoredApp`/`StoredMagicGame` (the
 * shape `@wolffm/rooms-server/store` persists them as), with the codec that
 * reads one back into the other — `decodeMagicGame`, `decodeMagicApp`.
 * An unreadable or future-format record is QUARANTINED (`room/lobby.ts`'s own
 * doc), never half-applied.
 *
 * Moved out of `room/lobby.ts` (split, wave 99 §L). `room/lobby.ts` still
 * holds every mutation (`FileLobby`'s own methods); this file only decodes
 * and encodes the record those mutations act on.
 */

import {
	ClientModeSchema,
	currentMode,
	DraftPlanSchema,
	MAGIC_ROOM_STORED_KEYS,
	PoolVerdictSchema,
	RoomModeSchema,
	ROOM_SETTINGS,
	SeriesPhaseSchema,
	type ClientMode,
	type ConstructedMode,
	type DraftPlan,
	type GameType,
	type ModeOptions,
	type PoolVerdict,
	type RoomSettings,
} from '@hadoku/shared';
import type { PodStructure } from '@hadoku/draft';
import type { GauntletState } from './gauntlet.ts';
import type { TableSeats } from '@hadoku/game-server/room/seats';
import type { SeriesGame, SeriesRecord } from './series.ts';
import {
	copySplit,
	isStoredGauntlets,
	isStoredLockedDecks,
	isStoredPodRecord,
	isStoredPodSeats,
	isStoredPodSplit,
	type PodRecord,
	type PodSplit,
} from './pods.ts';
import type { GameSeats, PlatformRoomRecord } from '@hadoku/game-server/room/record';
import type { LobbyMember, StoredRoomApp } from '@hadoku/game-server/room/lobby';
import type { FormatId } from './format-id.ts';

// ── the stored record ────────────────────────────────────────────────────────

/** One of a room's tables: who sits at it and their Readys (`seats.ts`), its live match and its series. */
export interface TableRecord extends TableSeats {
	id: string;
	matchId: string | null;
	series: SeriesRecord;
}

/**
 * Magic's part of a room's record (`RoomRecord.game`): every field a Magic room has that a room of
 * another game would not. The room's own fields, and its game seats (the pod's seats), are the
 * platform's (`PlatformRoomRecord`, `docs/planning/room-record-generic.md`).
 */
export interface MagicRoomGame {
	format: FormatId;
	settings: RoomSettings;
	mode: ConstructedMode | null;
	modeOptions: ModeOptions | null;
	clientMode: ClientMode;
	/** Always at least one — wave 71. The first table's id is stable for the room's life. */
	tables: TableRecord[];
	/** Every match ANY of this room's tables started, newest last, at most `ROOM_MATCHES_KEPT`. See `roomOfMatch`. */
	matches: string[];
	/** ms since epoch once the draft was dealt; null in the lobby phase. */
	draftStartedAt: number | null;
	/**
	 * A draft room's pool choice (wave 73 §A) — the Settled default (Vintage
	 * Cube 2025-12 × 3) until the leader picks otherwise. Meaningful only while
	 * `draftStartedAt === null` — `PUT …/pod/plan` refuses once it is set, so
	 * `podDraft`'s own read of this is frozen by construction from there, same
	 * as the room's seats.
	 */
	plan: DraftPlan;
	/** The last verdict run on `plan` — null while a check is in flight, or before the first one ever ran. */
	planVerdict: PoolVerdict | null;
	/** The character each AI seat plays as, by pod seat — null where no AI sits. Kept the tournament through. */
	podAi: (string | null)[];
	/**
	 * The drafters of each pod, fixed when a room of more than one pod's seats starts its draft (the
	 * leader's `podSplit`); pod `k` drafts on `podDraftId(id, k)`. Null for a room that drafts as one pod on
	 * its own id, as every room did before multi-pod rooms.
	 */
	podDrafts: string[][] | null;
	/**
	 * The leader's Split & randomize in the lobby of a room of more than 8 drafters: the seed and the
	 * pods it made (`splitIntoPods`). It stands only while its pods hold exactly the drafters seated
	 * (`heldSplit`); it fixes every seat and Ready, and a split drafter leaving clears it (`leave`).
	 * The leader's `startDraft` deals from it. Null before a split and once the draft is dealt.
	 */
	podSplit: PodSplit | null;
	/** The pod's rounds, once dealt. Null until every drafter has pressed Play (`playPod`). */
	pod: PodRecord | null;
	/**
	 * Every human entrant's registry userId, fixed the moment the tournament begins (the draft is
	 * dealt, or a constructed tournament locks) and kept whatever happens afterwards (the operator,
	 * 2026-11-20: *"as soon as a tournament begins, the players are locked in regardless of what
	 * happens afterwards"*). What names an entrant who has left the room: in the room
	 * (`departed`) and in the tournament it is archived as (`Tournament.users`). Absent before it begins.
	 */
	entrants?: Record<string, string>;
	/**
	 * The entrants (`entrants`) no longer in the room, as their account shows them. In memory only, never
	 * stored (R12): taken from the member as they leave, and read again from their account after a restart.
	 */
	departed: Record<string, DepartedEntrant>;
	/** Who has pressed Play in `building` (`playPod`). Persisted with `pod`, so a restart mid-build keeps the presses. */
	podPlaying: string[];
	/**
	 * Drafters out of the event before its rounds start: disqualified (`dqPlayer`) or left on their own word, while
	 * drafting or building. The draft bot picks for their seat from then on, and the deal starts them dropped
	 * (`PodRecord.dropped`, which takes the list over). Persisted, so a restart or a rejoin never puts them back.
	 */
	podDropped: string[];
	/**
	 * A tournament's locked deck(s) by entrant id, meaningful only with
	 * `settings.tournament` on and `tournamentDecks === 'locked'` — empty
	 * otherwise. Classic / All Random: each entrant's one deck choice,
	 * opaque to this file (the same discipline `LobbyMember.state` already
	 * keeps), snapshotted at the lock (`#lockTournament`) and read back by
	 * `#seatTournamentDeck` every round. A Gauntlet tournament locks none
	 * (`tournamentDecksOf`); a record stored before that may still hold a
	 * Gauntlet entrant's deck-id array here, which nothing reads.
	 */
	lockedDecks: Record<string, unknown>;
	/**
	 * A Gauntlet room's Gauntlet (`gauntlet.ts`), kept whole so a reconnect
	 * replays the same draw — one per TABLE, keyed by table id, so a
	 * tournament round's several Gauntlet tables each keep their own
	 * (`docs/planning/tournament-mode-plan.md`: Gauntlet in tournament mode).
	 * A plain Gauntlet room has exactly one key, `tables[0].id`. Absent for a
	 * table that has never moved.
	 */
	gauntlets: Record<string, GauntletState>;
	/** A board-state testing room's own scenario (`CreateRoomInput.scenario`'s doc). Absent for every room that is not one. */
	scenario?: string;
	/** The scenario picker room (`CreateRoomInput.scenarioPicker`'s doc). */
	scenarioPicker?: boolean;
	/** The picker's current board: the shipped scenario `scenario` was read from (`Lobby.pickScenario`). */
	scenarioName?: string;
	/** A testing room whose AI gives every game up at the start of its second turn (`CreateRoomInput.aiConcedes`'s doc). */
	aiConcedes?: boolean;
	/** A historical-tournament replay room (`CreateRoomInput.historical`'s doc). Born locked. */
	historical?: boolean;
	/** Entrant id → library deck id, the decks the real event's players played (`CreateRoomInput.aiDeckAssignments`'s doc). */
	aiDeckAssignments?: Record<string, string>;
	/** A historical room's open seat → its real player's list (`CreateRoomInput.seatDecks`'s doc). */
	seatDecks?: Record<string, string>;
	/** A historical room's tournament structure (`PodStructure`): Swiss rounds then a single-elimination cut. Absent: Swiss only, no cut. */
	historicalStructure?: PodStructure;
}

/** An entrant who has left the room, as a screen draws them. */
interface DepartedEntrant {
	name: string;
	avatarId?: string;
}

/**
 * A Magic lobby's room: the platform's record with Magic's part under `game`. Its `seats` are the
 * pod's seats (8 at first, by member id or `ai`/`closed`), meaningful while `game.draftStartedAt`
 * is null and frozen from there — `#dealPodRounds`'s own `PodRecord.humans` is what the pod plays.
 * A room that plays one two-seat table keeps its seats on `game.tables[0]`.
 */
export interface RoomRecord extends PlatformRoomRecord<MagicRoomGame, LobbyMember> {
	gameType: GameType;
}

/**
 * Magic's part of the room-level `app` blob, nested under `game` on disk: what `storedMagicGame`
 * writes. Version 1 kept these fields flat beside the rest, and `liftV1` lifts them.
 */
interface StoredMagicGame {
	format: FormatId;
	mode: ConstructedMode | null;
	modeOptions: ModeOptions | null;
	clientMode: ClientMode;
	/**
	 * Restored with the pod (`openLobby`): the draft itself is on disk too
	 * (`draftRooms.ts`'s snapshots), so a restart resumes it. A room whose draft
	 * did NOT come back is put back in its lobby (`releaseLostDrafts`).
	 */
	draftStartedAt: number | null;
	plan: DraftPlan;
	/** Null while a check is in flight, or before the first one ever ran. */
	planVerdict: PoolVerdict | null;
	/** Each setting has a default (`SETTING_KEYS`). */
	settings: RoomSettings;
	tables: TableRecord[];
	/** A finished match's result screen still asks which room it was. */
	matches: string[];
	podAi: (string | null)[];
	/** Absent for a room that drafts as one pod (`RoomRecord.podDrafts`). */
	podDrafts?: string[][];
	/** Absent for a room with no split standing (`RoomRecord.podSplit`). */
	podSplit?: PodSplit;
	pod: PodRecord | null;
	podPlaying: string[];
	/** Absent for a room written before it was kept, or that nobody left mid-draft. */
	podDropped?: string[];
	/** Absent before the tournament begins, and for a room that began before it was kept (`RoomRecord.entrants`'s doc). */
	entrants?: Record<string, string>;
	lockedDecks: Record<string, unknown>;
	/** One per table, keyed by table id (`RoomRecord.gauntlets`'s own doc). */
	gauntlets: Record<string, GauntletState>;
	/** Absent for a room written before board-state testing rooms existed, or that is not one: every such room has no scenario. */
	scenario?: string;
	/** Absent for every room but the scenario picker (`RoomRecord.scenarioPicker`'s doc). */
	scenarioPicker?: boolean;
	/** Absent until the picker's first pick (`RoomRecord.scenarioName`'s doc). */
	scenarioName?: string;
	/** Absent for every room not seeded with it (`RoomRecord.aiConcedes`'s doc). */
	aiConcedes?: boolean;
	/** Absent for every room that is not a historical replay (`RoomRecord.historical`'s doc). */
	historical?: boolean;
	/** A historical room's tournament structure (`RoomRecord.historicalStructure`'s doc). */
	historicalStructure?: { swiss: number; cut: number };
	/** Absent for a room with no entrant deck assignments (`RoomRecord.aiDeckAssignments`'s doc). */
	aiDeckAssignments?: Record<string, string>;
	/** Absent for every room that is not a historical replay (`RoomRecord.seatDecks`'s doc). */
	seatDecks?: Record<string, string>;
}

/**
 * A Magic room's `app` blob as the codec reads it back: the platform's fields at the top
 * (`StoredRoomApp`), the game seats in `seats`, Magic's under `game` (`docs/planning/room-record-generic.md`).
 */
export interface StoredApp extends StoredRoomApp {
	gameType: GameType;
	game: StoredMagicGame;
}

/** Any non-blank string. Whether it names a pool THIS server has is not this file's question. */
function isFormatId(v: unknown): v is FormatId {
	return typeof v === 'string' && v.trim() !== '';
}

/**
 * A stored mode and its options: both null (unchosen), or a pair `RoomModeSchema` accepts. A Classic
 * room on Free pick's pool, written while Free play was Classic's switch, reads back as Free play (`currentMode`).
 */
function storedMode(a: Record<string, unknown>, format: string): Pick<StoredMagicGame, 'mode' | 'modeOptions'> {
	if (a.mode === null && a.modeOptions === null) return { mode: null, modeOptions: null };
	const parsed = RoomModeSchema.safeParse({ mode: a.mode, modeOptions: a.modeOptions });
	if (!parsed.success) throw new Error('app.game.mode is not a known mode with its options');
	return currentMode(parsed.data, format);
}

function isStoredGame(v: unknown): v is SeriesGame {
	if (typeof v !== 'object' || v === null) return false;
	const g = v as Record<string, unknown>;
	return typeof g.matchId === 'string' && (g.winner === 0 || g.winner === 1 || g.winner === null) && (g.ms === undefined || typeof g.ms === 'number');
}

const isSeat = (s: unknown): s is string | null => s === null || typeof s === 'string';
const isSeatPair = (v: unknown): v is [string | null, string | null] => Array.isArray(v) && v.length === 2 && v.every(isSeat);

/** `gameStartedAt` may be absent: a series written before it, with no game running (`storedTable`). */
type StoredSeries = Omit<SeriesRecord, 'gameStartedAt'> & Partial<Pick<SeriesRecord, 'gameStartedAt'>>;

function isStoredSeries(v: unknown): v is StoredSeries {
	if (typeof v !== 'object' || v === null) return false;
	const s = v as Record<string, unknown>;
	if (s.length !== 1 && s.length !== 3) return false;
	if (!Array.isArray(s.wins) || s.wins.length !== 2 || !s.wins.every((n) => typeof n === 'number')) return false;
	if (!Array.isArray(s.games) || !s.games.every(isStoredGame)) return false;
	if (!isSeatPair(s.played) || typeof s.settled !== 'boolean' || typeof s.mode !== 'string') return false;
	if (s.gameStartedAt !== undefined && s.gameStartedAt !== null && typeof s.gameStartedAt !== 'number') return false;
	return SeriesPhaseSchema.safeParse(s.phase).success;
}

function isStoredTable(v: unknown): v is Omit<TableRecord, 'series'> & { series: StoredSeries } {
	if (typeof v !== 'object' || v === null) return false;
	const t = v as Record<string, unknown>;
	if (typeof t.id !== 'string' || !isSeatPair(t.seats)) return false;
	if (!(Array.isArray(t.ready) && t.ready.length === 2 && t.ready.every((r) => typeof r === 'boolean'))) return false;
	if (t.matchId !== null && typeof t.matchId !== 'string') return false;
	return isStoredSeries(t.series);
}

/** A stored table as this build holds it. A series written before `gameStartedAt` existed has no game running. */
function storedTable(t: Omit<TableRecord, 'series'> & { series: StoredSeries }): TableRecord {
	const { length, wins, games, phase, played, mode, settled, gameStartedAt } = t.series;
	return {
		id: t.id,
		seats: [...t.seats],
		ready: [...t.ready],
		matchId: t.matchId,
		series: { length, wins: [...wins], games: games.map((g) => ({ ...g })), phase, played: [...played], mode, settled, gameStartedAt: gameStartedAt ?? null },
	};
}

/** Where version 1 kept what version 2 keeps under `game`: Magic's fields, and the room's settings, tables and matches. */
const V1_GAME_KEYS: ReadonlySet<string> = new Set([...MAGIC_ROOM_STORED_KEYS, 'settings', 'tables', 'matches']);

/**
 * A version-1 app (written before 2026-11-13; a testing room is never swept, so prod and PPE still
 * hold some): Magic's fields, settings, tables and matches flat beside the rest and the game seats in
 * `podSeats`, lifted into the version-2 shape. Its `matchId` (`tables[0].matchId`) is dropped.
 */
function liftV1(a: Record<string, unknown>): Record<string, unknown> {
	const app: Record<string, unknown> = {};
	const game: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(a)) if (k !== 'matchId') (V1_GAME_KEYS.has(k) ? game : app)[k] = v;
	const { podSeats, ...rest } = game;
	return { ...app, seats: podSeats, game: rest };
}

/** Magic's half of the app codec: its `game` blob, every field as `storedMagicGame` writes it. */
function decodeMagicGame(g: Record<string, unknown>): Omit<StoredMagicGame, 'settings' | 'tables' | 'matches'> {
	// A field that is absent or unknown is a record this build did not write: it quarantines.
	const clientMode = ClientModeSchema.safeParse(g.clientMode);
	if (!clientMode.success) throw new Error('app.game.clientMode is not a known client mode');
	if (!isFormatId(g.format)) throw new Error('app.game.format is not a format id');
	if (g.draftStartedAt !== null && typeof g.draftStartedAt !== 'number') throw new Error('app.game.draftStartedAt is not a number');
	if (!DraftPlanSchema.safeParse(g.plan).success) throw new Error('app.game.plan is invalid');
	if (g.planVerdict !== null && !PoolVerdictSchema.safeParse(g.planVerdict).success) throw new Error('app.game.planVerdict is invalid');
	if (!isStoredPodSeats(g.podAi)) throw new Error('app.game.podAi is invalid');
	if (g.podDrafts !== undefined && !(Array.isArray(g.podDrafts) && g.podDrafts.every((p) => Array.isArray(p) && p.every((m) => typeof m === 'string')))) {
		throw new Error('app.game.podDrafts is invalid');
	}
	if (g.podSplit !== undefined && !isStoredPodSplit(g.podSplit)) throw new Error('app.game.podSplit is invalid');
	if (g.pod !== null && !isStoredPodRecord(g.pod)) throw new Error('app.game.pod is invalid');
	if (!(Array.isArray(g.podPlaying) && g.podPlaying.every((m) => typeof m === 'string'))) throw new Error('app.game.podPlaying is not a list of member ids');
	if (g.podDropped !== undefined && !(Array.isArray(g.podDropped) && g.podDropped.every((m) => typeof m === 'string'))) {
		throw new Error('app.game.podDropped is not a list of member ids');
	}
	// Each locked deck's own shape (a Classic/Random deck) is opaque here, the same discipline
	// `LobbyMember.state` already keeps.
	if (!isStoredLockedDecks(g.lockedDecks)) throw new Error('app.game.lockedDecks is invalid');
	if (!isStoredGauntlets(g.gauntlets)) throw new Error('app.game.gauntlets is invalid');
	if (g.scenario !== undefined && typeof g.scenario !== 'string') throw new Error('app.game.scenario is invalid');
	if (g.scenarioPicker !== undefined && typeof g.scenarioPicker !== 'boolean') throw new Error('app.game.scenarioPicker is invalid');
	if (g.scenarioName !== undefined && typeof g.scenarioName !== 'string') throw new Error('app.game.scenarioName is invalid');
	if (g.aiConcedes !== undefined && typeof g.aiConcedes !== 'boolean') throw new Error('app.game.aiConcedes is invalid');
	if (g.historical !== undefined && typeof g.historical !== 'boolean') throw new Error('app.game.historical is invalid');
	if (
		g.historicalStructure !== undefined &&
		(typeof g.historicalStructure !== 'object' ||
			g.historicalStructure === null ||
			typeof (g.historicalStructure as Record<string, unknown>).swiss !== 'number' ||
			typeof (g.historicalStructure as Record<string, unknown>).cut !== 'number')
	) {
		throw new Error('app.game.historicalStructure is invalid');
	}
	if (
		g.aiDeckAssignments !== undefined &&
		(typeof g.aiDeckAssignments !== 'object' || g.aiDeckAssignments === null || Array.isArray(g.aiDeckAssignments))
	) {
		throw new Error('app.game.aiDeckAssignments is invalid');
	}
	if (g.seatDecks !== undefined && (typeof g.seatDecks !== 'object' || g.seatDecks === null || Array.isArray(g.seatDecks))) {
		throw new Error('app.game.seatDecks is invalid');
	}
	if (
		g.entrants !== undefined &&
		(typeof g.entrants !== 'object' || g.entrants === null || Array.isArray(g.entrants) || !Object.values(g.entrants).every((u) => typeof u === 'string'))
	) {
		throw new Error('app.game.entrants is not a map of member id to userId');
	}
	return {
		format: g.format,
		...storedMode(g, g.format),
		clientMode: clientMode.data,
		draftStartedAt: g.draftStartedAt as number | null,
		plan: g.plan as DraftPlan,
		planVerdict: g.planVerdict as PoolVerdict | null,
		podAi: [...(g.podAi as (string | null)[])],
		...(g.podDrafts === undefined ? {} : { podDrafts: (g.podDrafts as string[][]).map((p) => [...p]) }),
		...(g.podSplit === undefined ? {} : { podSplit: copySplit(g.podSplit as PodSplit) }),
		pod: g.pod as PodRecord | null,
		podPlaying: [...(g.podPlaying as string[])],
		...(g.podDropped === undefined ? {} : { podDropped: [...(g.podDropped as string[])] }),
		...(g.entrants === undefined ? {} : { entrants: { ...(g.entrants as Record<string, string>) } }),
		lockedDecks: { ...(g.lockedDecks as Record<string, unknown>) },
		gauntlets: { ...(g.gauntlets as Record<string, GauntletState>) },
		...(g.scenario === undefined ? {} : { scenario: g.scenario as string }),
		...(g.scenarioPicker === true ? { scenarioPicker: true } : {}),
		...(g.scenarioName === undefined ? {} : { scenarioName: g.scenarioName as string }),
		...(g.aiConcedes === true ? { aiConcedes: true } : {}),
		...(g.historical === true ? { historical: true } : {}),
		...(g.historicalStructure === undefined ? {} : { historicalStructure: { swiss: (g.historicalStructure as { swiss: number }).swiss, cut: (g.historicalStructure as { cut: number }).cut } }),
		...(g.aiDeckAssignments === undefined ? {} : { aiDeckAssignments: { ...(g.aiDeckAssignments as Record<string, string>) } }),
		...(g.seatDecks === undefined ? {} : { seatDecks: { ...(g.seatDecks as Record<string, string>) } }),
	};
}

/**
 * Magic's half of the room-level codec (`RoomTypeHooks.decode`): the game seats and Magic's `game`,
 * the platform's fields being the core's (`roomAppCodec`). Its errors name the FIELD, never a value.
 */
export function decodeMagicApp(raw: Record<string, unknown>, version: number): Pick<StoredApp, 'seats' | 'game'> {
	const a = version === 1 ? liftV1(raw) : raw;
	if (typeof a.game !== 'object' || a.game === null || Array.isArray(a.game)) throw new Error('app.game is not an object');
	const g = a.game as Record<string, unknown>;
	// A single setting that is absent reads back on its default; a value of the wrong type, or a
	// setting this build does not know, quarantines; a retired one is dropped (`ROOM_SETTINGS`).
	const settings = typeof g.settings === 'object' && g.settings !== null ? ROOM_SETTINGS.readStored(g.settings) : null;
	if (settings === null) throw new Error('app.settings is invalid');
	if (!(Array.isArray(g.matches) && g.matches.every((m) => typeof m === 'string'))) throw new Error('app.matches is not a list of match ids');
	if (!(Array.isArray(g.tables) && g.tables.length > 0 && g.tables.every(isStoredTable))) throw new Error('app.tables is not a list of tables');
	if (!isStoredPodSeats(a.seats)) throw new Error('app.seats is invalid');
	return {
		seats: [...(a.seats as GameSeats)],
		game: { ...decodeMagicGame(g), settings, tables: g.tables.map(storedTable), matches: [...g.matches] },
	};
}
