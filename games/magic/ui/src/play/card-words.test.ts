/*
 * The Mana font's ability glyph a keyword tag wears (`symbols/mana.css`'s `ms-ability-*`): the keyword's
 * own name, a space written as a hyphen, for every keyword the board draws as a tag and a held card's Flash.
 */
import { describe, expect, it } from 'vitest';

import { keywordGlyph } from './card-words.ts';

describe('keywordGlyph', () => {
  it('every tagged keyword and Flash wears the glyph of its own name, a space as a hyphen', () => {
    const keywords = [
      'flying', 'reach', 'first strike', 'double strike', 'deathtouch', 'lifelink', 'trample', 'menace', 'vigilance', 'defender', 'hexproof',
      'indestructible', 'flash',
    ];
    expect(keywords.map((k) => keywordGlyph(k))).toEqual([
      'flying', 'reach', 'first-strike', 'double-strike', 'deathtouch', 'lifelink', 'trample', 'menace', 'vigilance', 'defender', 'hexproof',
      'indestructible', 'flash',
    ]);
  });

  it('reads Forge’s word for the keyword: any case, any parameter after a colon', () => {
    expect(keywordGlyph('First Strike')).toBe('first-strike');
    expect(keywordGlyph('Hexproof:Card.Black:black')).toBe('hexproof');
  });

  it('a keyword with no glyph wears none', () => {
    for (const keyword of ['haste', 'storm', 'affinity:Mountain', 'first', '']) expect(keywordGlyph(keyword), keyword).toBeUndefined();
  });
});
