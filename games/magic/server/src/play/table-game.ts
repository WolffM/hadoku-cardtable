/*
 * A table's game, as the table card draws it (`docs/planning/table-card-plan.md`,
 * `@hadoku/shared`'s `TableGameSchema`): each seat's deck from the `.dck` the
 * match was started with, and while the game runs, where it stands — read off the
 * watcher's projector, which holds only what is on the table for everyone.
 *
 * A match's seats are its table's seats, in order: the series records Forge's
 * winning seat as the table seat (`room/series.ts`), and so does this.
 */
import { cardRef, parseCardRef } from '@hadoku/carddata/art';
import { parseDck } from '@hadoku/carddata/dck';
import { manaValueOf } from '@hadoku/deck';
import type { TableGame, TableGameLive, TableSeatDeck } from '@hadoku/shared';

import { artPinKey } from './art-ids.js';
import { seatDeckColors, type DeckCosts } from './deck-colors.js';
import type { ForgeMatchSpec } from './forge-spec.js';
import type { RoomView } from '../room/lobby.js';
import { magicView } from '../room/magic-view.js';

/**
 * The card whose art stands for a deck: its most-played spell, the dearer one
 * on a tie, then by name, so a re-read never flickers. A card with no cost in
 * the format's map is not a candidate, which is how lands are left out
 * (`deck-colors.ts`'s cost maps hold no land). A card ref (`cardRef`: the name and
 * the set the deck pins), looked up for its art on the screen that draws it, so it
 * is the printing the deck plays — never a URL.
 */
export function deckArtCard(main: readonly { card: { name: string; set?: string | null }; count: number }[], costs: Readonly<Record<string, string>>): string | null {
	let best: { name: string; ref: string; count: number; value: number } | null = null;
	for (const entry of main) {
		const cost = costs[entry.card.name];
		if (cost === undefined) continue;
		const candidate = { name: entry.card.name, ref: cardRef(entry.card.name, entry.card.set), count: entry.count, value: manaValueOf(cost) };
		if (
			best === null ||
			candidate.count > best.count ||
			(candidate.count === best.count && (candidate.value > best.value || (candidate.value === best.value && candidate.name < best.name)))
		) {
			best = candidate;
		}
	}
	return best?.ref ?? null;
}

/** `seat`'s deck as the card draws it, or null when the server never saw it (a random Forge precon). */
export function seatDeck(spec: Pick<ForgeMatchSpec, 'seats' | 'format'>, seat: number, costs: DeckCosts): TableSeatDeck | null {
	const text = spec.seats[seat]?.deck ?? null;
	if (text === null) return null;
	const deck = parseDck(text);
	const main = deck.sections.get('main') ?? [];
	const art = deckArtCard(main, costs(spec.format));
	// The printing the match drew that card as for this seat, when its player's art rules chose one.
	const artId = art === null ? undefined : spec.seats[seat]?.artPins?.[artPinKey(null, parseCardRef(art).name)];
	return { name: deck.name ?? '', colors: seatDeckColors(spec, seat, costs) ?? [], art, ...(artId === undefined ? {} : { artId }) };
}

/** What `tableGame` reads of a match. */
export interface TableGameSource {
	spec: Pick<ForgeMatchSpec, 'seats' | 'format'>;
	/** The game under way, or null once it is over. */
	live(): TableGameLive | null;
	/** By seat: whether its person has been at this game. */
	entered(): boolean[];
}

export function tableGame(match: TableGameSource, costs: DeckCosts): TableGame {
	return { decks: [seatDeck(match.spec, 0, costs), seatDeck(match.spec, 1, costs)], live: match.live(), entered: [match.entered()[0] === true, match.entered()[1] === true] };
}

/**
 * Each table's game for the table card, by table id: the decks its latest match was started with and,
 * while it runs, where it stands. A finished match still answers for its decks. A room of a game Magic
 * does not play has no tables, so it has none.
 */
export function tableGamesOf(room: RoomView, find: (matchId: string) => TableGameSource | undefined, costs: DeckCosts): Record<string, TableGame> {
	const games: Record<string, TableGame> = {};
	for (const table of magicView(room)?.tables ?? []) {
		const matchId = table.matchId ?? table.series.games.at(-1)?.matchId;
		const match = matchId === undefined ? undefined : find(matchId);
		if (match !== undefined) games[table.id] = tableGame(match, costs);
	}
	return games;
}
