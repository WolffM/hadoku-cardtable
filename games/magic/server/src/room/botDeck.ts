/**
 * The AI's deck at a pod table: built from a bot drafter's own pool.
 *
 * The one human of a pod of bots plays Forge's AI (`AI_SEAT`), and
 * a drafted room offers the AI no library deck — so it plays what a bot at the
 * same draft took, built the way the deck editor's Auto build builds a person's
 * (`@hadoku/draft`'s `buildLimitedDeck`: the colours that play best, a curve, a
 * share of creatures, lands by the curve). Deterministic: every game of a series
 * meets the same deck.
 */

import { buildLimitedDeck } from '@hadoku/draft';
import { cardRequestOf, newDeck, playingOnly, poolEntries, toDeckFile, writeDck } from '@hadoku/deck';
import type { DraftCard } from '@hadoku/shared';

/** The `.dck` text of a bot's deck from its drafted pool. */
export function botDeckText(pool: readonly DraftCard[], name: string): string {
	const built = buildLimitedDeck(pool);
	const deck = playingOnly(newDeck(name, poolEntries(pool)), [...built.spells, ...built.lands].map(cardRequestOf), built.basics);
	return writeDck(toDeckFile(deck));
}
