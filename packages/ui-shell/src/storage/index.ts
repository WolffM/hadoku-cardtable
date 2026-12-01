/** What this browser remembers between pages: one `localStorage` value per key. */

/** The value under `key` as `parse` reads it; null when nothing is stored, or the store or `parse` throws. */
export function remembered<T>(key: string, parse: (raw: string) => T | null): T | null {
  try {
    const raw = globalThis.localStorage?.getItem(key) ?? null;
    return raw === null ? null : parse(raw);
  } catch {
    return null;
  }
}

/** Stores `value` under `key`, or forgets the key on `null`. */
export function remember(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    // A private window or blocked storage must still draw the page: unremembered is the whole fallback.
  }
}
