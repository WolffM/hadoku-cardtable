/*
 * A reversible card is a printing of the card on its sides (`reversible.ts`): the index, the
 * catalog and a set's pool know it under that card's name, never under Scryfall's doubled one.
 * The three records are Scryfall's own shapes, cut to the fields read here.
 */

import { describe, expect, it } from 'vitest';
import { buildCatalog } from './catalog-build.ts';
import { parseCardRequest } from './dck.ts';
import { buildPrintingIndex } from './formats/standard.ts';
import { buildCardIndex, resolveCard } from './resolve.ts';
import { printedCard } from './reversible.ts';
import type { GameplayCard } from './scryfall/project.ts';

const SOL_RING_ORACLE = '6ad8011d-3471-4369-9d68-b264cc027487';
const REGENT_ORACLE = '099b8d2c-b482-48dd-b6bc-dedf546d66c5';

const SOL_RING_LEA: GameplayCard = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  oracle_id: SOL_RING_ORACLE,
  name: 'Sol Ring',
  lang: 'en',
  layout: 'normal',
  released_at: '1993-08-05',
  mana_cost: '{1}',
  cmc: 1,
  type_line: 'Artifact',
  oracle_text: '{T}: Add {C}{C}.',
  colors: [],
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '269',
  rarity: 'uncommon',
  digital: false,
  artist: 'Mark Tedin',
};

const solRingFace = { oracle_id: SOL_RING_ORACLE, name: 'Sol Ring', mana_cost: '{1}', cmc: 1, type_line: 'Artifact', oracle_text: '{T}: Add {C}{C}.', colors: [], layout: 'normal', artist: 'Nana Qi' };
/** Both sides the same card. */
const SOL_RING_SLD: GameplayCard = {
  id: 'd74a72a2-d46a-41c2-a400-70571197b020',
  name: 'Sol Ring // Sol Ring',
  lang: 'en',
  layout: 'reversible_card',
  released_at: '2024-01-22',
  card_faces: [solRingFace, { ...solRingFace }],
  set: 'sld',
  set_name: 'Secret Lair Drop',
  collector_number: '1512',
  rarity: 'rare',
  digital: false,
  artist: 'Nana Qi',
};

/** A card with two parts: Scryfall lists one side's parts and names the card three times over. */
const REGENT_TDM: GameplayCard = {
  id: '484b5580-b179-4dce-8bdf-d714eb4635e5',
  name: 'Marang River Regent // Coil and Catch // Marang River Regent',
  lang: 'en',
  layout: 'reversible_card',
  released_at: '2025-04-11',
  card_faces: [
    { oracle_id: REGENT_ORACLE, name: 'Marang River Regent', mana_cost: '{4}{U}{U}', cmc: 6, type_line: 'Creature — Dragon', oracle_text: 'Flying', power: '6', toughness: '7', colors: ['U'], layout: 'adventure' },
    { oracle_id: REGENT_ORACLE, name: 'Coil and Catch', mana_cost: '{3}{U}', cmc: 6, type_line: 'Instant — Omen', oracle_text: 'Draw three cards, then discard a card.', colors: ['U'], layout: 'adventure' },
  ],
  set: 'tdm',
  set_name: 'Tarkir: Dragonstorm',
  collector_number: '378',
  rarity: 'rare',
  digital: false,
};

const mechtitanFace = { name: 'Mechtitan', mana_cost: '', cmc: 0, type_line: 'Token Legendary Artifact Creature — Construct', oracle_text: 'Flying', colors: [], layout: 'token' };
/** A token on both sides. */
const MECHTITAN: GameplayCard = {
  id: '5d02dee4-2071-448f-9fd3-58d63635d712',
  name: 'Mechtitan // Mechtitan',
  lang: 'en',
  layout: 'reversible_card',
  released_at: '2025-02-10',
  card_faces: [mechtitanFace, { ...mechtitanFace }],
  set: 'sld',
  collector_number: '1969',
  rarity: 'common',
  digital: false,
};

const ALL = [SOL_RING_LEA, SOL_RING_SLD, REGENT_TDM, MECHTITAN];

describe('a reversible card is the card it prints', () => {
  it('a card that is not reversible is handed back as it is', () => {
    expect(printedCard(SOL_RING_LEA)).toBe(SOL_RING_LEA);
  });

  it('one card on both sides reads as that card, single-faced, with its own printing', () => {
    expect(printedCard(SOL_RING_SLD)).toMatchObject({
      id: SOL_RING_SLD['id'],
      name: 'Sol Ring',
      layout: 'normal',
      oracle_id: SOL_RING_ORACLE,
      mana_cost: '{1}',
      cmc: 1,
      type_line: 'Artifact',
      oracle_text: '{T}: Add {C}{C}.',
      set: 'sld',
      collector_number: '1512',
    });
    expect('card_faces' in printedCard(SOL_RING_SLD)).toBe(false);
  });

  it('a two-part card keeps both parts and is named once', () => {
    const regent = printedCard(REGENT_TDM);
    expect(regent['name']).toBe('Marang River Regent // Coil and Catch');
    expect(regent['layout']).toBe('adventure');
    expect((regent['card_faces'] as Array<{ name: string }>).map((f) => f.name)).toEqual(['Marang River Regent', 'Coil and Catch']);
  });

  it('the catalog holds one Sol Ring, and the reversible printing is one of its printings', () => {
    const catalog = buildCatalog(buildCardIndex(ALL));
    expect(Object.keys(catalog.cards).sort()).toEqual(['marang river regent // coil and catch', 'sol ring']);
    expect(catalog.printings['LEA:269']).toMatchObject({ key: 'sol ring', scryfallId: SOL_RING_LEA['id'] });
    expect(catalog.printings['SLD:1512']).toMatchObject({ key: 'sol ring', scryfallId: SOL_RING_SLD['id'], artist: 'Nana Qi' });
    expect(catalog.printings['TDM:378']).toMatchObject({ key: 'marang river regent // coil and catch' });
    expect(catalog.aliases['marang river regent']).toBe('marang river regent // coil and catch');
    expect((catalog.cards['sol ring'] as { setCode: string }).setCode).toBe('LEA');
  });

  it('a list that pins the reversible printing gets it, named as the card', () => {
    const got = resolveCard(parseCardRequest('Sol Ring|SLD|[1512]'), buildCardIndex(ALL));
    expect(got).toMatchObject({ ok: true, tier: 'name+set+collector', matchedBy: 'name' });
    expect(got.ok && got.card['name']).toBe('Sol Ring');
    expect(got.ok && got.card['id']).toBe(SOL_RING_SLD['id']);
  });

  it("Scryfall's doubled name still finds the card, as a weaker spelling of it", () => {
    const index = buildCardIndex(ALL);
    const got = resolveCard(parseCardRequest('Sol Ring // Sol Ring'), index);
    expect(got).toMatchObject({ ok: true, tier: 'name', matchedBy: 'front-face' });
    expect(got.ok && got.card['id']).toBe(SOL_RING_SLD['id']);
    const catalog = buildCatalog(index);
    expect(catalog.aliases['sol ring // sol ring']).toBe('sol ring');
    expect(catalog.aliases['marang river regent // coil and catch // marang river regent']).toBe('marang river regent // coil and catch');
  });

  it('a token on both sides is a token: not indexed', () => {
    const index = buildCardIndex(ALL);
    expect(index.byName.has('mechtitan')).toBe(false);
    expect(index.byName.has('mechtitan // mechtitan')).toBe(false);
    expect(index.skipped['non-gameplay-layout']).toBe(1);
  });

  it("a set's pool names the card once too", () => {
    const tdm = buildPrintingIndex(ALL).bySet.get('TDM') ?? [];
    expect(tdm.map((c) => c['name'])).toEqual(['Marang River Regent // Coil and Catch']);
  });
});
