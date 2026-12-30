/**
 * A cube's card statistics (`@hadoku/shared`'s `CubeStats`), folded from the server's own records:
 * the draft record's picks (`history/drafts.ts`) and the match card record (`history/matches.ts`).
 * Pure: the route (`http/cube-stats.ts`) hands it the records and the cube's cards.
 *
 * - **Draft** numbers count a person's picks only (the operator, 2026-12-30: no draft stats by
 *   bots), from completed drafts, and only the rounds the cube itself dealt (a mixed-source draft
 *   counts its rounds from this cube). A record kept before picks were (`taken` absent) counts nothing.
 * - **Play** numbers count every game drafted from the cube (`cube` on the record), each seat
 *   with its own deck, Forge's AI seats too. `bots: false` leaves out every game a bot sat in
 *   (the operator: "allow for a toggle to exclude all bot stats").
 * - A test account's seats count in neither (`isTestAccount`, the leaderboard's own rule), nor the
 *   server's own service identity's.
 *
 * A deck is counted once however many games it played: a seat's deck is the same deck across a
 * series' games, so decks are told apart by their draft, their player and their list.
 */

import type { CubeCardStats, CubeStats, DraftCard } from '@hadoku/shared';
import { DECK_COLORS } from '@hadoku/deck';

import type { DraftRecord } from '../history/drafts.js';
import type { MatchCardRecord, MatchCardSeat } from '../history/matches.js';
import { isTestAccount } from './report.js';

/**
 * A seat no statistic counts: a test account, or the server's own service identity, which the
 * automation drafts as (prod's draft record, 2026-12-30: two drafts by `cardtable-service-key`, no account).
 */
const notAPlayer = (seat: { displayName: string; userId: string | null }): boolean =>
	isTestAccount(seat.displayName) || (seat.userId === null && seat.displayName === 'cardtable-service-key');

type Totals = CubeCardStats['inDeck'];

const none = (): Totals => ({ games: 0, wins: 0, losses: 0, draws: 0 });

/** A seat's result, from every placement of its game: a draw when nobody placed apart. */
function outcomeOf(seat: MatchCardSeat, seats: readonly MatchCardSeat[]): 'wins' | 'losses' | 'draws' {
	if (seats.every((s) => s.placement === seat.placement)) return 'draws';
	return seat.placement === 1 ? 'wins' : 'losses';
}

function add(t: Totals, outcome: 'wins' | 'losses' | 'draws'): void {
	t.games += 1;
	t[outcome] += 1;
}

/** A deck's colours as one combination, in WUBRG order: `C` for none. */
export function comboOf(colors: readonly string[]): string {
	const combo = DECK_COLORS.filter((c) => colors.includes(c)).join('');
	return combo === '' ? 'C' : combo;
}

interface Acc {
	drafted: number;
	pickSum: number;
	firstPicks: number;
	decks: number;
	maindecked: number;
	combos: Map<string, number>;
	inDeck: Totals;
	played: Totals;
}

const blank = (): Acc => ({ drafted: 0, pickSum: 0, firstPicks: 0, decks: 0, maindecked: 0, combos: new Map(), inDeck: none(), played: none() });

/** The games played from cube `cubeId` this read counts. */
export function gamesOf(matches: readonly MatchCardRecord[], cubeId: string, bots: boolean): MatchCardRecord[] {
	return matches.filter((m) => m.cube === cubeId && (bots || m.seats.every((s) => s.kind !== 'bot')));
}

/** People's completed drafts of cube `cubeId`: one per person, with the picks of that cube's rounds. */
export function draftsOf(drafts: readonly DraftRecord[], cubeId: string): { picks: { name: string; pick: number }[] }[] {
	const out: { picks: { name: string; pick: number }[] }[] = [];
	for (const r of drafts) {
		if (r.outcome !== 'complete') continue;
		const rounds = new Set(r.rounds.flatMap((src, i) => (src.kind === 'cube' && src.cubeId === cubeId ? [i + 1] : [])));
		if (rounds.size === 0) continue;
		for (const seat of r.seats) {
			if (seat.kind !== 'user' || seat.taken === undefined || notAPlayer(seat)) continue;
			out.push({ picks: seat.taken.cards.filter((c) => rounds.has(c.round)).map((c) => ({ name: c.name, pick: c.pick })) });
		}
	}
	return out;
}

export function cubeStats(input: {
	cubeId: string;
	name: string;
	/** The cube's cards now; null when the server no longer has the cube. */
	cards: readonly DraftCard[] | null;
	drafts: readonly DraftRecord[];
	matches: readonly MatchCardRecord[];
	bots: boolean;
}): CubeStats {
	const byName = new Map<string, Acc>();
	const acc = (name: string): Acc => {
		let a = byName.get(name);
		if (a === undefined) byName.set(name, (a = blank()));
		return a;
	};
	const listed = new Map<string, DraftCard>();
	for (const card of input.cards ?? []) {
		if (listed.has(card.name)) continue;
		listed.set(card.name, card);
		acc(card.name);
	}

	const drafts = draftsOf(input.drafts, input.cubeId);
	for (const d of drafts) {
		for (const p of d.picks) {
			const a = acc(p.name);
			a.drafted += 1;
			a.pickSum += p.pick;
			if (p.pick === 1) a.firstPicks += 1;
		}
	}

	const games = gamesOf(input.matches, input.cubeId, input.bots);
	const colours = new Map<string, Totals>();
	const decksSeen = new Set<string>();
	for (const game of games) {
		for (const seat of game.seats) {
			if (notAPlayer(seat)) continue;
			const outcome = outcomeOf(seat, game.seats);
			const combo = comboOf(seat.colors);
			const byColour = colours.get(combo) ?? none();
			colours.set(combo, byColour);
			add(byColour, outcome);

			const main = new Set(seat.main.map(([name]) => name));
			const played = new Set(seat.played);
			for (const name of main) add(acc(name).inDeck, outcome);
			for (const name of played) add(acc(name).played, outcome);

			const deck = [game.draftId ?? game.matchId, seat.userId ?? seat.displayName, [...main].sort().join('\n')].join('\0');
			if (decksSeen.has(deck)) continue;
			decksSeen.add(deck);
			for (const name of new Set([...main, ...seat.side.map(([n]) => n)])) {
				const a = acc(name);
				a.decks += 1;
				if (!main.has(name)) continue;
				a.maindecked += 1;
				a.combos.set(combo, (a.combos.get(combo) ?? 0) + 1);
			}
		}
	}

	const basics = /^(Plains|Island|Swamp|Mountain|Forest|Wastes|Snow-Covered (Plains|Island|Swamp|Mountain|Forest))$/;
	const cards: CubeCardStats[] = [];
	for (const [name, a] of byName) {
		// A basic land is in every deck and no cube's card: it says nothing about the cube.
		if (basics.test(name) && !listed.has(name)) continue;
		const card = listed.get(name);
		cards.push({
			name,
			...(card === undefined ? {} : { card }),
			drafted: a.drafted,
			avgPick: a.drafted === 0 ? null : a.pickSum / a.drafted,
			firstPicks: a.firstPicks,
			decks: a.decks,
			maindecked: a.maindecked,
			combos: [...a.combos].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])),
			inDeck: a.inDeck,
			played: a.played,
		});
	}
	cards.sort((x, y) => y.drafted - x.drafted || (x.avgPick ?? Infinity) - (y.avgPick ?? Infinity) || x.name.localeCompare(y.name));

	return {
		cubeId: input.cubeId,
		name: input.name,
		bots: input.bots,
		drafts: drafts.length,
		games: games.length,
		colours: [...colours].map(([value, t]) => ({ value, ...t })).sort((x, y) => y.games - x.games || x.value.localeCompare(y.value)),
		cards,
	};
}
