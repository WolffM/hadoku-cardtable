/*
 * One list the page reads from the server and every reader shares (the front page's events and
 * polls): a read tells every reader at once, and only the newest read or `publish` may set the
 * list, so a slow read never overwrites a newer one.
 */

import { useEffect, useState } from 'react';

import { rereadWhileVisible } from '../visible.ts';

/** The list `read` answers, re-read every `refreshMs` while a reader is mounted and the tab is shown (`../visible.ts`). */
export function createSharedList<T>(read: () => Promise<T[]>, refreshMs: number) {
  /** `null` until the first read answers; the last good list after a failed read. */
  let current: T[] | null = null;
  const listeners = new Set<(items: T[] | null) => void>();
  /** Bumped by every read, publish and reset: only the newest may set the list. */
  let generation = 0;
  const tell = (items: T[]): void => {
    current = items;
    for (const listener of listeners) listener(current);
  };

  const list = {
    current: (): T[] | null => current,
    /** Tell `listener` the list now and on every change; answers the unsubscribe. */
    subscribe(listener: (items: T[] | null) => void): () => void {
      listeners.add(listener);
      listener(current);
      return () => listeners.delete(listener);
    },
    /** Re-read the list and tell every reader. A failed read keeps what they have; a read overtaken by a newer one changes nothing. */
    async refresh(): Promise<void> {
      const mine = ++generation;
      let next: T[];
      try {
        next = await read();
      } catch {
        // Not reachable for a moment: the page keeps what it showed, or, never read at all, an empty list.
        if (current !== null || mine !== generation) return;
        next = [];
      }
      if (mine === generation) tell(next);
    },
    /** Set the list now: a read begun before it cannot take it away. */
    publish(items: T[]): void {
      generation += 1;
      tell(items);
    },
    /** Back to unread, and any read in flight overtaken (tests swap their client here). */
    reset(): void {
      current = null;
      generation += 1;
    },
    /** The list, kept fresh while mounted and shown: `null` until the first read answers. */
    use(): T[] | null {
      const [items, setItems] = useState(current);
      useEffect(() => {
        const stop = list.subscribe(setItems);
        const stopReread = rereadWhileVisible(() => void list.refresh(), refreshMs);
        return () => {
          stop();
          stopReread();
        };
      }, []);
      return items;
    },
  };
  return list;
}
