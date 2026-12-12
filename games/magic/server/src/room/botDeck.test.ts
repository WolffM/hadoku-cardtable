import { describe, expect, it } from 'vitest';
import { parseDck } from '@hadoku/carddata/dck';
import { LIMITED_DECK_SIZE } from '@hadoku/draft';
import { deckFromDeckFile, deckIssues, isBasicLand, mainDeckSize } from '@hadoku/deck';
import type { DraftCard, ManaColor } from '@hadoku/shared';
import { draftCard } from '@hadoku/shared/draft-card.testing';

import { botDeckText } from './botDeck.ts';

let next = 0;
function card(colour: ManaColor | null, typeLine = 'Creature — Bear'): DraftCard {
	next += 1;
	const colors = colour === null ? [] : [colour];
	return draftCard({ cardId: `c${String(next).padStart(3, '0')}`, name: `Card ${next}`, manaCost: colour === null ? ['2'] : ['1', colour], manaValue: 2, colors, typeLine, collectorNumber: String(next) });
}

/** A bot's 45: mostly red and green, a splash of blue, two colourless, three lands. */
function pool(): DraftCard[] {
	return [
		...Array.from({ length: 16 }, () => card('R')),
		...Array.from({ length: 14 }, () => card('G')),
		...Array.from({ length: 10 }, () => card('U')),
		card(null),
		card(null),
		...Array.from({ length: 3 }, () => card(null, 'Land')),
	];
}

describe("the AI's deck from a bot's drafted pool", () => {
	it('writes a legal 40-card .dck out of its own pool, the same every time', () => {
		const p = pool();
		const text = botDeckText(p, 'Bot draft');
		const deck = deckFromDeckFile(parseDck(text));
		expect(mainDeckSize(deck)).toBe(LIMITED_DECK_SIZE);
		expect(deckIssues(deck)).toEqual([]);
		expect(botDeckText(p, 'Bot draft')).toBe(text);
	});

	it('plays the colours it drafted most, with their basics', () => {
		const deck = deckFromDeckFile(parseDck(botDeckText(pool(), 'Bot draft')));
		expect(deck.main.filter((e) => isBasicLand(e.card)).map((e) => e.card.name).sort()).toEqual(['Forest', 'Mountain']);
	});

	it('still makes 40 cards out of a short pool', () => {
		const short = Array.from({ length: 5 }, () => card('W'));
		const deck = deckFromDeckFile(parseDck(botDeckText(short, 'Bot draft')));
		expect(mainDeckSize(deck)).toBe(LIMITED_DECK_SIZE);
		expect(deck.main.find((e) => e.card.name === 'Plains')?.count).toBe(35);
	});
});
