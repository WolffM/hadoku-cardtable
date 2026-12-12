/*
 * Where a card sits in Forge's cube pick order (`cube-rankings.generated.ts`).
 *
 * Names are matched loosely: case, accents and spacing are ignored, so `Nazgûl` and `Nazgul` are one
 * card. The list writes a split card whole (`Fire // Ice`) and a double-faced or adventure card by
 * its front face (`Fable of the Mirror-Breaker`), while a resolved card carries Scryfall's full
 * name (`Fable of the Mirror-Breaker // Reflection of Kiki-Jiki`). So the whole name is tried
 * first, then the front face.
 */

import type { DraftCard } from '@hadoku/shared';
import { CUBE_RANKING } from './cube-rankings.generated.ts';

/** How many cards the order ranks; rank `CUBE_RANKING_SIZE` is the last. */
export const CUBE_RANKING_SIZE = CUBE_RANKING.length;

function rankingKey(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

let ranks: ReadonlyMap<string, number> | null = null;

/** Built on first use, so a bundle that never ranks a card never pays for the table. */
function rankTable(): ReadonlyMap<string, number> {
  if (ranks === null) {
    const table = new Map<string, number>();
    CUBE_RANKING.forEach((name, i) => {
      const key = rankingKey(name);
      if (!table.has(key)) table.set(key, i + 1);
    });
    ranks = table;
  }
  return ranks;
}

/** A card's 1-based rank (1 is the best card), or null when the order does not rank it. */
export function cubeRank(name: string): number | null {
  const table = rankTable();
  const whole = table.get(rankingKey(name));
  if (whole !== undefined) return whole;
  const split = name.indexOf(' // ');
  return split === -1 ? null : (table.get(rankingKey(name.slice(0, split))) ?? null);
}

/**
 * Quality of the best-ranked card. Ranked cards fall linearly from here to 0 at
 * the last rank, as Forge's own `100 − 100·rank/size` does. Six sits against
 * the colour weights (`bot.ts`) so that, once a pool is committed, an off-colour card wins
 * only over on-colour cards from the bottom quarter of the order: the top card off
 * colour (6 − 1.6) beats an on-colour card worth less than 1.4 (+3), that is
 * ranked below about 3100 of 4000. Before commitment it is the whole score.
 */
const QUALITY_SPAN = 6;

/**
 * Where an unranked card sits on that scale, by rarity: a common as a card
 * ranked three quarters of the way down, a mythic as one ranked 40% down.
 * Unranked is not the same as bad — the order leaves out cube staples — so the
 * band is the lower middle, not the floor.
 */
const UNRANKED_FLOOR = 0.25;
const UNRANKED_CEILING = 0.6;

/** Rarity as a stand-in for quality, 0 (common) to 1 (mythic). */
const RARITY_STANDING: Record<DraftCard['rarity'], number> = {
  common: 0,
  uncommon: 0.25,
  special: 0.25,
  rare: 0.75,
  mythic: 1,
};

/**
 * Card quality from 0 to `QUALITY_SPAN`: Forge's cube pick order, or the rarity band for a card it
 * does not rank. Colours and curve play no part; what a bot burns is judged by this alone.
 */
export function cardQuality(card: DraftCard): number {
  const rank = cubeRank(card.name);
  const standing =
    rank === null
      ? UNRANKED_FLOOR + RARITY_STANDING[card.rarity] * (UNRANKED_CEILING - UNRANKED_FLOOR)
      : 1 - rank / CUBE_RANKING_SIZE;
  return QUALITY_SPAN * standing;
}
