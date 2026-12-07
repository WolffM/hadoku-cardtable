/*
 * Test support, never the wire: a draft card any test can build and the draft engine's synthetic
 * pool, both parsed by the real `DraftCardSchema` in `draft-card.test.ts`.
 */

import type { DraftCard } from './draft.ts';

/** A common 1-mana colourless `Creature — Test` named `Card` (its `cardId` its name, printed as `TST` 1); `over` wins. */
export function draftCard(over: Partial<DraftCard> = {}): DraftCard {
  const name = over.name ?? 'Card';
  return {
    cardId: name,
    name,
    manaCost: ['1'],
    manaValue: 1,
    colors: [],
    typeLine: 'Creature — Test',
    oracleText: '',
    setCode: 'TST',
    collectorNumber: '1',
    rarity: 'common',
    ...over,
  };
}

/** `size` distinguishable cards (`c0`, `c1`, …) cycling the colours, rarities and costs, the same every call. */
export function draftPool(size: number): DraftCard[] {
  const colours = ['W', 'U', 'B', 'R', 'G'] as const;
  const rarities = ['common', 'uncommon', 'rare', 'mythic'] as const;
  return Array.from({ length: size }, (_, i) => ({
    cardId: `c${i}`,
    name: `Card ${i}`,
    manaCost: [String(i % 6), colours[i % 5] as string],
    manaValue: (i % 6) + 1,
    colors: [colours[i % 5]],
    typeLine: i % 3 === 0 ? 'Creature — Test' : 'Instant',
    oracleText: `Test card ${i}.`,
    setCode: 'TST',
    collectorNumber: String(i + 1),
    rarity: rarities[i % 4],
  })) as DraftCard[];
}
