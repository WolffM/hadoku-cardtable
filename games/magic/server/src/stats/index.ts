/**
 * Match stats: what is reported when Forge says a room's match is over.
 * `index.ts` builds one and hands `gameOver` to play.
 *
 * The start half of a report is read at the end, from where each of its facts
 * already lives — the room that started the match and the match's own spec
 * (`deps.startOf`, the table routes' `matchStart`), and each player's key from
 * the key book — never from a copy taken at the start. Both survive a restart
 * (the room on disk, the spec in the JVM's record), so a match taken back by a
 * later process is recorded like any other.
 *
 * A match no room started — the deck builder's AI game, the dev tooling — has
 * no players to report, and is skipped with a log line.
 *
 * Every report built is logged as `stats-report` (its id, its pool, whether it is
 * rated) as it is handed to the reporter, which says nothing per match when it
 * holds no key: the log shows what was reported, sent or not.
 *
 * The same moment stamps "last played" (`played`): each seat a person held with
 * a deck id (`draft:<podId>`, a library deck's id), or with the text of a deck
 * they built (`built:<uuid>`, found in their document), sets that deck's `lastPlayedAt` in the person's own document in the per-person store
 * (`users/`), bot games included. It is our own record, written here, so the
 * Library sorts by it without asking anyone else (operator, 2026-11-23).
 */

import type { Match } from '../play/match.js';
import type { SeriesEnd } from '../room/pods.js';
import { matchFacts } from './facts.js';
import type { KeyBook } from '@hadoku/game-server/stats/keys';
import { buildMatchReport, buildSeriesReport, type MatchStart, type SeatStart, type SeriesSeatStart } from './report.js';
import type { StatsReporter } from '@hadoku/game-server/stats/reporter';
import { BUILT_ID_PREFIX, type MagicUserDoc, type MagicUserStore } from '../users/index.js';
import { matchCardSeatOf, type MatchCardRecord, type MatchCardStore } from '../history/matches.js';
import type { MatchFacts } from './facts.js';

export { createKeyBook, type KeyBook } from '@hadoku/game-server/stats/keys';
export { statsPoolOf, summarizeDeck, type DeckSummary, type MatchStart } from './report.js';

/** A seat as the room knows it: Forge's AI, or the member holding it (whose key the book holds), and the `.dck` it played, which is never reported. */
export type SeatStartInput = Omit<SeatStart, 'kind' | 'userKey'> & { ai: boolean; memberId: string | null; deckText?: string };

export type MatchStartInput = Omit<MatchStart, 'seats'> & { seats: SeatStartInput[] };

/** The person's newest built deck whose `.dck` is `text`: a deck picked from "My decks" is sent as its text, not its id. */
function builtByText(doc: MagicUserDoc, text: string | undefined): string | undefined {
	let newest: [string, number] | undefined;
	for (const [id, built] of Object.entries(doc.built)) if (built.dck === text && (newest === undefined || built.updatedAt > newest[1])) newest = [id, built.updatedAt];
	return newest?.[0];
}

export interface MatchStats {
	gameOver(match: Match): void;
	/** A room's series ended (`Lobby`'s `SeriesEnd`): recorded as one report of its own. */
	seriesEnd(end: SeriesEnd): void;
}

export function createMatchStats(deps: {
	keys: KeyBook;
	reporter: StatsReporter;
	/** The match's start as the room that started it sees it, or null for a match no room started. */
	startOf(match: Match): MatchStartInput | null;
	log(entry: Record<string, unknown>): void;
	now?: () => number;
	/** Where "last played" is stamped, and who holds a room member's seat (their registry userId). Absent: nothing is stamped. */
	played?: {
		users: Pick<MagicUserStore, 'update'>;
		userOf(roomId: string, memberId: string): string | null;
	};
	/** Where the match card record is kept, and who holds a room member's seat. Absent: nothing is kept. */
	cards?: {
		store: Pick<MatchCardStore, 'append'>;
		userOf(roomId: string, memberId: string): string | null;
	};
}): MatchStats {
	const now = deps.now ?? Date.now;
	/** Each person's seat with a deck id, or a built deck's text: that deck was played now. Never in the way of the report. */
	const stampPlayed = (match: Match, input: MatchStartInput): void => {
		const played = deps.played;
		if (played === undefined || input.roomId === undefined) return;
		const at = now();
		for (const seat of input.seats) {
			const known = seat.deck?.id;
			if (seat.ai || seat.memberId === null || (known === undefined && seat.deckText === undefined)) continue;
			const userId = played.userOf(input.roomId, seat.memberId);
			if (userId === null) continue;
			played.users
				.update(userId, (doc) => {
					const deckId = known ?? builtByText(doc, seat.deckText);
					if (deckId === undefined) return;
					// A built deck deleted while it was played keeps no trace: its stamp went with it.
					if (deckId.startsWith(BUILT_ID_PREFIX) && doc.built[deckId] === undefined) return;
					doc.decks[deckId] = { lastPlayedAt: Math.max(at, doc.decks[deckId]?.lastPlayedAt ?? 0) };
				})
				.catch((err: unknown) => deps.log({ evt: 'last-played-failed', matchId: match.id, deckId: known, reason: (err as Error).message }));
		}
	};
	/** Every seat's deck and played cards, kept on our own disk. Never in the way of the report. */
	const keepCards = (facts: MatchFacts, input: MatchStartInput): void => {
		const cards = deps.cards;
		if (cards === undefined) return;
		const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
		const record: MatchCardRecord = {
			v: 1,
			matchId: facts.matchId,
			roomId: input.roomId ?? null,
			startedAt: input.startedAt,
			endedAt: facts.endedAt,
			pool: input.mode,
			source: str(input.attrs.source),
			cube: str(input.attrs.cube),
			set: str(input.attrs.set),
			draftId: str(input.attrs.draftId),
			eventId: str(input.attrs.event),
			turns: facts.turns,
			endReason: facts.endReason,
			seats: facts.seats.map((f) => {
				const s = input.seats[f.seat];
				const userId = s === undefined || s.ai || s.memberId === null || input.roomId === undefined ? null : cards.userOf(input.roomId, s.memberId);
				return matchCardSeatOf({
					seat: f.seat,
					kind: (s?.ai ?? f.ai) ? 'bot' : userId === null ? 'guest' : 'user',
					userId,
					displayName: s?.displayName ?? f.name,
					placement: f.placement,
					colors: s?.deck?.colors ?? [],
					deckText: s?.deckText ?? null,
					played: f.played,
				});
			}),
		};
		cards.store.append(record).catch((err: unknown) => deps.log({ evt: 'match-cards-failed', matchId: facts.matchId, reason: (err as Error).message }));
	};
	/** Forge's AI, a member with a key the book holds (a user), or one without (a guest). */
	const kindOf = (ai: boolean, memberId: string | null): Pick<SeatStart, 'kind' | 'userKey'> => {
		if (ai) return { kind: 'bot' };
		const userKey = memberId === null ? null : deps.keys.keyOf(memberId);
		return userKey === null ? { kind: 'guest' } : { kind: 'user', userKey };
	};
	return {
		gameOver(match) {
			try {
				const input = deps.startOf(match);
				if (input === null) {
					deps.log({ evt: 'stats-skipped', matchId: match.id, reason: 'no room started this match' });
					return;
				}
				stampPlayed(match, input);
				const seats = input.seats.map(({ ai, memberId, deckText: _deckText, ...rest }): SeatStart => ({ ...rest, ...kindOf(ai, memberId) }));
				const start: MatchStart = { ...input, seats };
				const facts = matchFacts(match);
				if (facts !== null) {
					try {
						keepCards(facts, input);
					} catch (err) {
						deps.log({ evt: 'match-cards-failed', matchId: match.id, reason: (err as Error).message });
					}
				}
				const report = facts === null ? null : buildMatchReport(facts, start);
				if (report === null) {
					deps.log({ evt: 'stats-skipped', matchId: match.id, reason: 'the result could not be read' });
					return;
				}
				deps.log({ evt: 'stats-report', matchId: report.matchId, mode: report.mode, rated: report.rated });
				void deps.reporter.report(report);
			} catch (err) {
				deps.log({ evt: 'stats-skipped', matchId: match.id, reason: (err as Error).message });
			}
		},
		seriesEnd(end) {
			const seat = (s: SeriesEnd['seats'][number]): SeriesSeatStart =>
				s === null ? { ...kindOf(true, null), displayName: 'Forge AI' } : { ...kindOf(false, s.memberId), displayName: s.name };
			const report = buildSeriesReport({
				roomId: end.roomId,
				mode: end.mode,
				bestOf: end.bestOf,
				seats: [seat(end.seats[0]), seat(end.seats[1])],
				wins: end.wins,
				games: end.games.map((g) => g.matchId),
				winner: end.winner,
				endedAt: now(),
			});
			if (report === null) {
				deps.log({ evt: 'stats-skipped', roomId: end.roomId, reason: 'the series has no game to key it' });
				return;
			}
			deps.log({ evt: 'stats-report', matchId: report.matchId, roomId: end.roomId, mode: report.mode, rated: report.rated });
			void deps.reporter.report(report);
		},
	};
}
