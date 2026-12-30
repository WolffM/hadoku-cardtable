/**
 * The match card record: one line per finished room game, `<stateDir>/history/matches.jsonl`, so
 * a cube's owner can be shown how its cards play (the operator, 2026-12-30: *"played rate, win
 * rate when played, win rate by color"*).
 *
 * The game-stats store is told a deck's colours and size, never its list (`stats/report.ts`): this
 * is where the list is kept, ours and on our own disk. Each seat names its main deck and sideboard
 * card by card, as the `.dck` Forge was handed them, and the cards it played (`stats/facts.ts`:
 * cast, or put onto the battlefield), each matched to the deck's own name for it so a
 * double-faced card played as its back face counts under the card the deck lists.
 *
 * Every seat is kept, Forge's AI too, with its kind: a reader decides whether a bot's games count
 * (the operator: card win rates against bots are included, with a toggle to leave every bot stat out).
 *
 * A testing room's game is nobody's and never reaches here (`tables.matchStart` answers null for it).
 */

import { parseDck } from '@hadoku/carddata/dck';
import { z } from 'zod';

import { createJsonlStore } from './jsonl.js';

export const MATCH_RECORDS_FILE = 'matches.jsonl';

/** A card and how many copies. */
const CardCountSchema = z.tuple([z.string().min(1), z.number().int().positive()]);
export type CardCount = z.infer<typeof CardCountSchema>;

const MatchCardSeatSchema = z.strictObject({
	seat: z.number().int().nonnegative(),
	kind: z.enum(['user', 'guest', 'bot']),
	userId: z.string().nullable(),
	displayName: z.string(),
	/** 1 = won; both 1 for a draw. */
	placement: z.number().int().positive(),
	colors: z.array(z.string()),
	/** The main deck, the commander zone with it. */
	main: z.array(CardCountSchema),
	side: z.array(CardCountSchema),
	/** The cards of the deck the seat played, each once, by the deck's own name for it. */
	played: z.array(z.string()),
});
export type MatchCardSeat = z.infer<typeof MatchCardSeatSchema>;

export const MatchCardRecordSchema = z.strictObject({
	v: z.literal(1),
	matchId: z.string().min(1),
	roomId: z.string().nullable(),
	startedAt: z.number(),
	endedAt: z.number(),
	/** The rating pool: `draft` or `constructed` (`stats/report.ts`'s `statsPoolOf`). */
	pool: z.string(),
	/** What it was played from (`http/routes.ts`'s `sourceOf`): `cube` | `set` | `custom` | `constructed`. */
	source: z.string().nullable(),
	cube: z.string().nullable(),
	set: z.string().nullable(),
	/** The pod it was drafted in, and its tournament: the draft record's `draftId` and `eventId`. */
	draftId: z.string().nullable(),
	eventId: z.string().nullable(),
	turns: z.number().int().nullable(),
	endReason: z.string().nullable(),
	seats: z.array(MatchCardSeatSchema),
	backfilled: z.literal(true).optional(),
	/** No board stream of the game survives (its winner came from the stats store), so every seat's `played` is empty for want of one, not because nothing was played. */
	playedUnknown: z.literal(true).optional(),
});
export type MatchCardRecord = z.infer<typeof MatchCardRecordSchema>;

/** The deck's sections as the record keeps them: main (with the commander zone) and sideboard, a card's copies summed. */
export function deckCardsOf(text: string): { main: CardCount[]; side: CardCount[] } {
	const file = parseDck(text);
	const fold = (...names: string[]): CardCount[] => {
		const counts = new Map<string, number>();
		for (const name of names) for (const e of file.sections.get(name) ?? []) counts.set(e.card.name, (counts.get(e.card.name) ?? 0) + e.count);
		return [...counts];
	};
	return { main: fold('main', 'commander'), side: fold('sideboard') };
}

/**
 * The played names that are the deck's cards, by the deck's name for each: a card's own name, or
 * one face of a `A // B` card. A name the deck has no card for (a copy of someone else's spell) is
 * left out.
 */
export function playedOfDeck(played: readonly string[], deck: { main: readonly CardCount[]; side: readonly CardCount[] }): string[] {
	const byName = new Map<string, string>();
	for (const [name] of [...deck.main, ...deck.side]) {
		byName.set(name, name);
		for (const face of name.split(' // ')) if (!byName.has(face)) byName.set(face, name);
	}
	const out: string[] = [];
	for (const name of played) {
		const card = byName.get(name);
		if (card !== undefined && !out.includes(card)) out.push(card);
	}
	return out;
}

export interface MatchCardSeatInput {
	seat: number;
	kind: MatchCardSeat['kind'];
	userId: string | null;
	displayName: string;
	placement: number;
	colors: readonly string[];
	/** The `.dck` the seat played; null when the match had none for it. */
	deckText: string | null;
	played: readonly string[];
}

export function matchCardSeatOf(s: MatchCardSeatInput): MatchCardSeat {
	const deck = s.deckText === null ? { main: [], side: [] } : deckCardsOf(s.deckText);
	return {
		seat: s.seat,
		kind: s.kind,
		userId: s.userId,
		displayName: s.displayName,
		placement: s.placement,
		colors: [...s.colors],
		...deck,
		played: playedOfDeck(s.played, deck),
	};
}

type Log = (entry: Record<string, unknown>) => void;

export interface MatchCardStore {
	append(r: MatchCardRecord): Promise<void>;
	/** A record for this match is kept already, or is being written. */
	has(matchId: string): boolean;
	readonly records: readonly MatchCardRecord[];
	anonymise(userIds: ReadonlySet<string>): Promise<number>;
	move(renames: ReadonlyMap<string, string>): Promise<number>;
}

/** The store over `<dir>/matches.jsonl` (`jsonl.ts`): a match recorded twice is kept once. */
export function createMatchCardStore(dir: string, log: Log): MatchCardStore {
	const matches = new Set<string>();
	const file = createJsonlStore<MatchCardRecord, MatchCardSeat>({
		dir,
		file: MATCH_RECORDS_FILE,
		what: 'match',
		schema: MatchCardRecordSchema,
		seatsOf: (r) => r.seats,
		log,
		// Only ever added to: a rewrite reads the file again, and an append still writing is not on it yet.
		loaded(records) {
			for (const r of records) matches.add(r.matchId);
		},
		added: (r) => matches.add(r.matchId),
	});
	return {
		append(r) {
			if (matches.has(r.matchId)) return Promise.resolve();
			matches.add(r.matchId);
			return file.append(r).catch((err: unknown) => {
				matches.delete(r.matchId);
				throw err;
			});
		},
		has: (matchId) => matches.has(matchId),
		get records() {
			return file.records;
		},
		anonymise: (userIds) => file.anonymise(userIds),
		move: (renames) => file.move(renames),
	};
}
