/* `@wolffm/prefs-client/react` in a test: one saved row every `usePrefs` reads, and a `save` that records the patch, merges it and re-renders every reader, as the real hook does.
 * A test mocks that module with `() => import('@hadoku/game-ui/settings/prefs-stub.testing.ts')`, `set`s the row, reads `saved` and `reset`s after each case. */
import { useSyncExternalStore } from 'react';
import type { UsePrefsResult } from '@wolffm/prefs-client/react';

type Prefs = Record<string, unknown>;

const readers = new Set<() => void>();
const tell = (): void => {
  for (const reader of [...readers]) reader();
};
const subscribe = (reader: () => void): (() => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

export const prefsStub = {
  /** What is saved: null until a test sets it or a reader saves. */
  prefs: null as Prefs | null,
  /** Every patch saved, in order. */
  saved: [] as Prefs[],
  set(prefs: Prefs | null): void {
    prefsStub.prefs = prefs;
    tell();
  },
  reset(): void {
    prefsStub.prefs = null;
    prefsStub.saved = [];
    readers.clear();
  },
};

const save = (patch: Prefs): Promise<void> => {
  prefsStub.saved.push(patch);
  prefsStub.prefs = { ...prefsStub.prefs, ...patch };
  tell();
  return Promise.resolve();
};

export function usePrefs(): UsePrefsResult<Prefs> {
  return { prefs: useSyncExternalStore(subscribe, () => prefsStub.prefs), save, loading: false, error: null };
}
