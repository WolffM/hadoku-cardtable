/*
 * The draft-card kit against the real schema: every card it builds parses, and `draftPool` is the
 * pool the draft engine's determinism cases were written against, field for field.
 */

import { describe, expect, it } from 'vitest';

import { DraftCardSchema, type DraftCard } from './draft.ts';
import { draftCard, draftPool } from './draft-card.testing.ts';

describe('the draft-card kit', () => {
  it('draftPool is the synthetic pool the draft engine suites share, field for field', () => {
    const colours = ['W', 'U', 'B', 'R', 'G'] as const;
    const rarities = ['common', 'uncommon', 'rare', 'mythic'] as const;
    const expected = Array.from({ length: 45 }, (_, i) => ({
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
    }));
    expect(draftPool(45)).toStrictEqual(expected);
    expect(draftPool(0)).toStrictEqual([]);
  });

  it('every card either builder makes parses with DraftCardSchema, unchanged', () => {
    const built: DraftCard[] = [
      ...draftPool(45),
      draftCard(),
      draftCard({ name: 'Grizzly Bears', manaCost: ['1', 'G'], manaValue: 2, colors: ['G'], power: '2', toughness: '2' }),
      draftCard({ cardId: 'copy-2', scryfallId: '4a2e428c-dd25-484c-bbc8-2d6ce10ef42c', rarity: 'mythic', foil: true }),
    ];
    for (const card of built) expect(DraftCardSchema.parse(card)).toStrictEqual(card);
  });

  it('draftCard names its card Card with the name as its id, and an override wins', () => {
    expect(draftCard()).toMatchObject({ cardId: 'Card', name: 'Card', manaValue: 1, colors: [], rarity: 'common', setCode: 'TST', collectorNumber: '1' });
    expect(draftCard({ name: 'Opt' }).cardId).toBe('Opt');
    expect(draftCard({ name: 'Opt', cardId: 'o1' })).toMatchObject({ cardId: 'o1', name: 'Opt' });
  });
});
