/**
 * The card statistics' records for what was played before they were kept: each person's picks
 * onto a draft record that has none, from the draft's own saved state, and a match card record
 * for each recorded game that has none, from its recording. `cli/card-stats-backfill.ts` reads
 * the files and writes what this answers; everything here is pure.
 *
 * - A draft's picks come from its pool's order (`drafts.ts`'s `takenOf`), so they are marked
 *   inexact: no draft saved before the pick log has one.
 * - A match comes from its action log's header (the seats, the `.dck` each played, the pool it was
 *   dealt in) and its public stream (who won, each seat's account, the decks' colours, and every
 *   frame, folded through the same tally a live game keeps, for the cards played; a deck's colours
 *   folded as the live report folds them when the stream predates the recorder naming them). A recording
 *   with no public stream says nobody won, and a scenario's game is a testing room's: neither is kept,
 *   unless the stats store says who won (`matchCardRecordOfStoredResult`). A game restored after a
 *   restart also starts from a scenario, its own (`restore`): it is a real game, kept as the live
 *   report keeps it, its played cards those seen from the restore on.
 */

import type { DraftState } from '@hadoku/draft';
import { applyPacket, gameOf, idsOf, intOf } from '@hadoku/forge-wire';

import { LIBRARY_CARD_COSTS } from '@hadoku/deck/library';

import { createPlayTally } from '../stats/facts.js';
import { summarizeDeck } from '../stats/report.js';
import type { WireObj } from '../play/visibility.js';
import { takenOf, type DraftRecord } from './drafts.js';
import { matchCardSeatOf, type MatchCardRecord } from './matches.js';

/** A draft's saved state (`<stateDir>/drafts/*.json`), as far as the backfill reads it. */
export interface DraftSnapshot {
	createdAt: number;
	app: { state: DraftState | null };
}

/**
 * The records with each person's picks added where a record has none and its draft's saved state
 * is found (by its `draftId` and the deal's `startedAt`); a bot's seat is never given any.
 */
export function withBackfilledPicks(records: readonly DraftRecord[], snapshots: readonly DraftSnapshot[]): { records: DraftRecord[]; filled: number; missing: number } {
	const byDeal = new Map<string, DraftState>();
	for (const s of snapshots) if (s.app.state !== null) byDeal.set(`${s.app.state.draftId}\0${s.createdAt}`, s.app.state);
	let filled = 0;
	let missing = 0;
	const out = records.map((r) => {
		if (!r.seats.some((s) => s.kind === 'user' && s.taken === undefined)) return r;
		const state = byDeal.get(`${r.draftId}\0${r.startedAt}`);
		if (state === undefined) {
			missing++;
			return r;
		}
		filled++;
		return { ...r, seats: r.seats.map((s, seat) => (s.kind === 'user' && s.taken === undefined ? { ...s, taken: takenOf(state, seat) } : s)) };
	});
	return { records: out, filled, missing };
}

interface RecordedSeatSpec {
	name: string;
	displayName?: string;
	ai: boolean;
	deck: string | null;
}

/** An action log's first line, as far as the backfill reads it. */
export interface ActionsHeader {
	t: 'header';
	matchId: string;
	roomId?: string;
	startedAt: string;
	/** `scenario` is the state a game was started from: a testing room's, or, with `restore`, a real game's own as a restart left it. */
	spec: { seats: RecordedSeatSpec[]; format?: string; scenario?: unknown; restore?: boolean };
}

type PublicLine =
	| { t: 'header'; game?: { decks?: string[][] } }
	| { t: 'env'; env: { frame?: { method?: string; payload?: Record<string, unknown>; lost?: { player: number; reason: string }[] } } }
	| { t: 'end'; endedAt: string; winner: number | null; seats: { seat: number; playerId: number | null; userId?: string }[] }
	| { t: string };

/** Forge's `GameLossReason`, as the stats' end reasons (`stats/facts.ts`'s `EndReason`) name it. */
const END_REASON: Record<string, string> = { LifeReachedZero: 'life', Poisoned: 'poison', Milled: 'decking', Conceded: 'concede' };

/** What a backfilled game was played from, read off the draft record of its room: the last draft dealt there before it started. */
function sourceOf(header: ActionsHeader, startedAt: number, drafts: readonly DraftRecord[]): Pick<MatchCardRecord, 'pool' | 'source' | 'cube' | 'set' | 'draftId' | 'eventId'> {
	const format = header.spec.format ?? '';
	const draftId = format.startsWith('draft:') ? format.slice('draft:'.length) : null;
	let draft: DraftRecord | undefined;
	for (const r of drafts) {
		if (r.roomId !== header.roomId || r.startedAt > startedAt) continue;
		if (draft === undefined || r.startedAt > draft.startedAt) draft = r;
	}
	if (draft === undefined) return { pool: 'constructed', source: 'constructed', cube: null, set: null, draftId, eventId: null };
	const [first] = draft.rounds;
	let source = 'constructed';
	let cube: string | null = null;
	let set: string | null = null;
	if (first?.kind === 'cube') {
		const one = draft.rounds.every((r) => r.kind === 'cube' && r.cubeId === first.cubeId);
		source = one ? 'cube' : 'custom';
		if (one) cube = first.cubeId;
	} else if (first?.kind === 'set') {
		const one = draft.rounds.every((r) => r.kind === 'set' && r.code === first.code);
		source = one ? 'set' : 'custom';
		if (one) set = first.code;
	}
	return { pool: 'draft', source, cube, set, draftId, eventId: draft.eventId };
}

/** The stats store's report agrees with the action log on the seats: as many, each a bot exactly where the log has one. */
function seatsAgree(header: ActionsHeader, result: StoredResult): boolean {
	const seats = header.spec.seats;
	return result.matchId === header.matchId && result.seats.length === seats.length && result.seats.every((r) => seats[r.seat] !== undefined && (r.kind === 'bot') === seats[r.seat]!.ai);
}

/**
 * The match card record of one recorded game, or why it is not kept. A stream that stops before
 * the game finished (an older server's concede, a lost tail) says nobody won; `stored`, the stats
 * store's report of the game, says who did, and the cards the stream saw played are kept as played.
 */
export function matchCardRecordOfRecording(
	header: ActionsHeader,
	publicLines: readonly PublicLine[],
	drafts: readonly DraftRecord[],
	stored?: StoredResult,
): { record: MatchCardRecord } | { skipped: string } {
	if (header.spec.scenario !== undefined && header.spec.restore !== true) return { skipped: 'scenario' };
	const end = publicLines.find((l): l is Extract<PublicLine, { t: 'end' }> => l.t === 'end' && 'endedAt' in l);
	if (end === undefined) return { skipped: 'no public stream' };
	const finished = publicLines.some((l) => l.t === 'env' && (l as Extract<PublicLine, { t: 'env' }>).env.frame?.method === 'finishGame');
	const result = finished ? undefined : stored;
	if (!finished && result === undefined) return { skipped: 'unfinished' };
	if (result !== undefined && !seatsAgree(header, result)) return { skipped: 'stats store disagrees on its seats' };

	const board = new Map<string, WireObj>();
	const tally = createPlayTally();
	let reason: string | null = null;
	for (const line of publicLines) {
		if (line.t !== 'env') continue;
		const frame = (line as Extract<PublicLine, { t: 'env' }>).env.frame;
		if (frame?.method === 'setGameView') {
			board.clear();
			const view = (frame.payload?.gameView ?? {}) as Record<string, unknown>;
			for (const [key, obj] of Object.entries(view)) if (obj !== null && typeof obj === 'object' && '_type' in obj) board.set(key, obj as WireObj);
			tally.note(board);
		} else if (frame?.method === 'applyDelta') {
			applyPacket(board, frame.payload!.packet as Parameters<typeof applyPacket<WireObj>>[1]);
			tally.note(board);
		} else if (frame?.method === 'finishGame') {
			const lost = frame.lost?.[0]?.reason;
			reason = lost === undefined ? null : (END_REASON[lost] ?? 'other');
		}
	}

	const startedAt = Date.parse(header.startedAt);
	const colors = (publicLines.find((l) => l.t === 'header') as Extract<PublicLine, { t: 'header' }> | undefined)?.game?.decks ?? [];
	const players = idsOf(gameOf(board), 'Players');
	const known = new Set(end.seats.map((s) => s.playerId).filter((id): id is number => id !== null));
	const playerOf = (seat: number): number | null => {
		const own = end.seats.find((s) => s.seat === seat)?.playerId ?? null;
		if (own !== null) return own;
		const left = players.filter((id) => !known.has(id));
		return left.length === 1 ? left[0]! : null;
	};
	const game = gameOf(board);
	return {
		record: {
			v: 1,
			matchId: header.matchId,
			roomId: header.roomId ?? null,
			startedAt,
			endedAt: Date.parse(end.endedAt),
			...sourceOf(header, startedAt, drafts),
			turns: game === undefined ? null : (intOf(game, 'Turn') ?? null),
			endReason: result !== undefined ? (typeof result.attrs.endReason === 'string' ? result.attrs.endReason : null) : end.winner === null ? null : reason,
			seats: header.spec.seats.map((s, seat) => {
				const userId = s.ai ? null : (end.seats.find((e) => e.seat === seat)?.userId ?? null);
				const pid = playerOf(seat);
				return matchCardSeatOf({
					seat,
					kind: s.ai ? 'bot' : userId === null ? 'guest' : 'user',
					userId,
					displayName: s.displayName ?? s.name,
					placement: result !== undefined ? result.seats.find((r) => r.seat === seat)!.placement : end.winner === null || end.winner === seat ? 1 : 2,
					// The recorder's own, else what the live report folds them from (`stats/report.ts`), for a recording older than the recorder's.
					colors: colors[seat] ?? (s.deck === null ? [] : summarizeDeck(s.deck, LIBRARY_CARD_COSTS).colors),
					deckText: s.deck,
					played: pid === null ? [] : tally.playedBy(pid),
				});
			}),
			backfilled: true,
		},
	};
}

/** One match as the game-stats store answers it (`GET …/_games/cardtable/matches/<id>`), as far as the backfill reads it. */
export interface StoredResult {
	matchId: string;
	endedAt: number;
	attrs: { endReason?: unknown };
	counters: { turns?: unknown };
	seats: { seat: number; kind: string; placement: number }[];
}

/**
 * The match card record of a game whose public stream is gone, from its action log's header (the
 * decks) and the stats store's report of it (who won, when it ended, its turns and end reason).
 * No board survives, so nothing says which cards were played: `playedUnknown`. `null` when the two
 * disagree on the seats, which would put a deck under the wrong result.
 */
export function matchCardRecordOfStoredResult(
	header: ActionsHeader,
	result: StoredResult,
	users: ReadonlyMap<number, string>,
	drafts: readonly DraftRecord[],
): MatchCardRecord | null {
	const seats = header.spec.seats;
	if (!seatsAgree(header, result)) return null;
	const startedAt = Date.parse(header.startedAt);
	const reason = typeof result.attrs.endReason === 'string' ? result.attrs.endReason : null;
	const turns = result.counters.turns;
	return {
		v: 1,
		matchId: header.matchId,
		roomId: header.roomId ?? null,
		startedAt,
		endedAt: result.endedAt,
		...sourceOf(header, startedAt, drafts),
		turns: typeof turns === 'number' && Number.isInteger(turns) ? turns : null,
		endReason: reason,
		seats: seats.map((s, seat) => {
			const userId = s.ai ? null : (users.get(seat) ?? null);
			return matchCardSeatOf({
				seat,
				kind: s.ai ? 'bot' : userId === null ? 'guest' : 'user',
				userId,
				displayName: s.displayName ?? s.name,
				placement: result.seats.find((r) => r.seat === seat)!.placement,
				colors: s.deck === null ? [] : summarizeDeck(s.deck, LIBRARY_CARD_COSTS).colors,
				deckText: s.deck,
				played: [],
			});
		}),
		backfilled: true,
		playedUnknown: true,
	};
}
