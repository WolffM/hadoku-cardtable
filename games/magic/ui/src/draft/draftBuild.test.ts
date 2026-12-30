/*
 * The drafter's one build (`draftBuild`, `splitPicks`): picks are the deck in
 * progress and the drafter sideboards what they will not play (the operator,
 * 2026-10-21, Arena-style: "the deck builder opens with picks = main deck and
 * the dragged ones in the sideboard").
 */
import { describe, expect, it } from 'vitest';
import { cardKey, commandSize, mainDeckSize, moveToSideboard, poolOf, sideboardSize, cardRequestOf, totalCards } from '@hadoku/deck';

import { fromCommand, toCommand } from '../deck/build.ts';

import { dckTextOf, draftBuild, savedBuild, splitPicks } from './deckFromPool.ts';
import { loadFixtures } from './fixtures.ts';
import type { DraftCard } from './types.ts';

function picks(n: number): DraftCard[] {
  const out = new Map<string, DraftCard>();
  for (const view of loadFixtures()) {
    if (view.viewer.kind !== 'seat') continue;
    for (const card of [...view.viewer.pack, ...view.viewer.pool]) out.set(card.name, card);
  }
  const cards = [...out.values()];
  return Array.from({ length: n }, (_, i) => ({ ...cards[i % cards.length]!, cardId: `c${i}` }));
}

describe('a drafter’s build', () => {
  it('with nothing saved, every pick is in the main deck', () => {
    const pool = picks(45);
    const build = draftBuild('pod', pool, null);
    expect(mainDeckSize(build)).toBe(45);
    expect(sideboardSize(build)).toBe(0);
  });

  it('keeps a sideboarded pick in the sideboard, and later picks join the main deck', () => {
    const early = picks(10);
    const sided = moveToSideboard(draftBuild('pod', early, null), cardRequestOf(early[3]!));
    // Saved as the draft saves it: the sideboard only.
    const saved = savedBuild(dckTextOf({ ...sided, main: [] }), true);
    const later = picks(20);
    const build = draftBuild('pod', later, saved);
    expect(sideboardSize(build)).toBe(1);
    expect(mainDeckSize(build)).toBe(19);
    expect(build.sideboard.map((e) => e.card.name)).toEqual([early[3]!.name]);
  });

  it('never counts a card twice, and drops what the pool does not hold', () => {
    const pool = picks(5);
    const sided = moveToSideboard(draftBuild('pod', pool, null), cardRequestOf(pool[0]!));
    const doubled = { ...sided, sideboard: sided.sideboard.map((e) => ({ ...e, count: 9 })) };
    const build = draftBuild('pod', pool, doubled);
    const copies = pool.filter((c) => cardKey(cardRequestOf(c)) === cardKey(cardRequestOf(pool[0]!))).length;
    expect(sideboardSize(build)).toBe(copies);
    expect(mainDeckSize(build) + sideboardSize(build)).toBe(5);
    expect(mainDeckSize(draftBuild('pod', [], sided)) + sideboardSize(draftBuild('pod', [], sided))).toBe(0);
  });

  it('keeps a drafted commander in the command zone when it opens again, and never counts it twice', () => {
    const pool = picks(10);
    const led = toCommand(draftBuild('pod', pool, null), cardRequestOf(pool[0]!));
    const build = draftBuild('pod', pool, savedBuild(dckTextOf(led), true));
    expect(build.command?.map((e) => e.card.name)).toEqual([pool[0]!.name]);
    expect(mainDeckSize(build) + sideboardSize(build) + commandSize(build)).toBe(10);
    // A commander the pool does not hold leaves the build, as any card does.
    expect(draftBuild('pod', pool.slice(1), savedBuild(dckTextOf(led), true)).command).toBeUndefined();
  });

  it('moves a drafted card into the command zone and back without the pool gaining or losing one', () => {
    const pool = picks(6);
    const card = cardRequestOf(pool[1]!);
    const sided = moveToSideboard(draftBuild('pod', pool, null), card);
    const total = (d: ReturnType<typeof draftBuild>): number => totalCards(poolOf(d));
    for (const from of [draftBuild('pod', pool, null), sided]) {
      const led = toCommand(from, card);
      expect(commandSize(led)).toBe(1);
      expect(total(led), 'from the main deck or the sideboard, it moves').toBe(6);
      expect(total(fromCommand(led, card, 'sideboard')), 'pressed out, it goes back to the pool').toBe(6);
      expect(total(fromCommand(led, card, 'main')), 'dragged to the deck, it is one of the deck').toBe(6);
    }
    expect(total(fromCommand(toCommand(sided, card), card, 'out')), "a built deck's leaves it").toBe(5);
  });

  it('splits the picks card by card, in pick order', () => {
    const pool = picks(8);
    const build = moveToSideboard(draftBuild('pod', pool, null), cardRequestOf(pool[2]!));
    const { main, side } = splitPicks(pool, build);
    expect(side.map((c) => c.cardId)).toEqual(['c2']);
    expect(main).toHaveLength(7);
  });
});
