/*
 * Seeded randomness.
 *
 * `Math.random` is banned in this package. Replay is the entire test strategy —
 * "the same seed twice produces a byte-identical pick log" is the engine's
 * headline guarantee — and it is also what lets a draft be reproduced from a
 * bug report, or restored after a restart without storing every shuffled pack.
 *
 * The hash, the generator and the shuffle are the platform's (`@hadoku/shared`
 * re-exports them), so a draft's seed deals the same packs wherever it is read.
 * Seeds are strings because they are user-facing: a draft is reproduced by
 * typing the seed back in, and `"friday-cube"` is a better thing to type than
 * `2654435761`.
 */
import { hashSeed, mulberry32 as mulberry32Rand, shuffle as shuffleRand } from '@hadoku/shared';

export { hashSeed };

/** A deterministic source of numbers in [0, 1). */
export interface Rng {
  next(): number;
  /** Integer in [0, maxExclusive). */
  int(maxExclusive: number): number;
}

/** A generator from a numeric state. */
export function mulberry32(state: number): Rng {
  const next = mulberry32Rand(state);
  return {
    next,
    int(maxExclusive: number): number {
      if (maxExclusive <= 0) return 0;
      return Math.floor(next() * maxExclusive);
    },
  };
}

/** A generator from a string seed. */
export function rngFromSeed(seed: string): Rng {
  return mulberry32(hashSeed(seed));
}

/**
 * Fisher-Yates, returning a new array: the caller's cube list, which is parsed
 * data shared between drafts, is never mutated.
 */
export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  return shuffleRand(items, rng.next);
}

/**
 * A sub-generator keyed by a label.
 *
 * Bot picks use one of these per (seat, pack, pick) so a bot's choice depends
 * only on the draft's seed and where it is in the draft — never on how many
 * times anything else has drawn from a shared stream. Without this, a human
 * picking in a different order would silently change what the bots do, and the
 * replay guarantee would hold only when the humans replayed identically too.
 */
export function derive(seed: string, ...parts: Array<string | number>): Rng {
  return rngFromSeed(`${seed}::${parts.join(':')}`);
}
