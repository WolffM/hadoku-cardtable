/**
 * A uniform [0,1) from `crypto`, never `Math.random`: one rule, one place, for
 * every draw the UI or the server makes. `globalThis.crypto` is the Web Crypto API in a browser and
 * in Node alike.
 */
export function secureRandom(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 2 ** 32;
}

/**
 * One of `items`, or undefined when there are none.
 *
 * `rand` is injectable so a draw can be asserted against a pinned source
 * rather than sampled and hoped about.
 */
export function pickRandom<T>(items: readonly T[], rand: () => number = secureRandom): T | undefined {
  if (items.length === 0) return undefined;
  return items[Math.min(items.length - 1, Math.floor(rand() * items.length))];
}

/**
 * A string as a 32-bit number (FNV-1a), the same on every run and in every
 * runtime: what a seeded draw is keyed by, so a draft, a room's bot faces or a
 * match's music comes out the same from the same id with nothing stored.
 */
export function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * A deterministic [0,1) from a 32-bit state (mulberry32: one multiply-xorshift
 * round). Not cryptographic and not trying to be: it is portable and identical
 * in Node and the browser, so a seed reproduces the same draws anywhere.
 */
export function mulberry32(state: number): () => number {
  let a = state >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `items` in `rand`'s order (Fisher–Yates), as a new array: the caller's list is never mutated. */
export function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * One of `items`, never `last` again while there is anything else to pick: a
 * cell of several takes varies and never plays the same one twice in a row.
 * Null when there are none.
 */
export function pickNotLast<T>(items: readonly T[], last: T | null, rand: () => number = secureRandom): T | null {
  return pickRandom(items.length > 1 && last !== null ? items.filter((item) => item !== last) : items, rand) ?? null;
}
