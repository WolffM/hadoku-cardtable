/*
 * One read a component shows: the value it answered, or the error it failed with.
 *
 * The state belongs to the read and to nothing else. A component whose value is also written by a
 * press, a feed or another read keeps its own state instead.
 */

import { useEffect, useState, type DependencyList } from 'react';

/** What a failure says: an `Error`'s message, or the thrown value as text. */
export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface Loaded<T> {
  value: T | null;
  error: string | null;
}

const NOTHING: Loaded<never> = { value: null, error: null };

/** Whether two dependency lists name the same things, as React compares them. */
const sameDeps = (a: DependencyList, b: DependencyList): boolean => a.length === b.length && a.every((dep, i) => Object.is(dep, b[i]));

/**
 * Runs `load` on mount and again whenever `deps` change, and returns what it answered. `null`
 * starts nothing and reads as nothing.
 *
 * A change of `deps` clears the value and the error in the render that sees it, so no frame shows
 * the last read's answer for the new deps. A read that answers after unmount, or after a newer read
 * started, is dropped. A rejection is `error`; a read that warns or falls back instead does that in
 * its own `load` and resolves.
 */
export function useLoad<T>(load: (() => Promise<T>) | null, deps: DependencyList): Loaded<T> {
  const [landed, setLanded] = useState<{ deps: DependencyList; loaded: Loaded<T> } | null>(null);
  useEffect(() => {
    // A read for older deps is gone for good: coming back to them reads again.
    setLanded(null);
    if (load === null) return;
    let live = true;
    load().then(
      (value) => live && setLanded({ deps, loaded: { value, error: null } }),
      (err: unknown) => live && setLanded({ deps, loaded: { value: null, error: messageOf(err) } }),
    );
    return () => {
      live = false;
    };
    // The caller's deps are the effect's: `load` is a fresh closure on every render.
  }, deps);
  return load === null || landed === null || !sameDeps(landed.deps, deps) ? NOTHING : landed.loaded;
}
