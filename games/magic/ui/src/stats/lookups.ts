/*
 * What the stats page asks this server about the rows the stats store answered: a drafted deck's
 * name and format (`GET /api/decks/drafts`, #53), and which matches can be watched as a replay
 * (`GET /api/replays/stored`, #54).
 *
 * Every row says what it wants; the ids wanted in one render are asked in one request (up to each
 * route's 50), so a page of rows costs one ask, and an answer is kept for the page.
 */

import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import { DraftedDecksResponseSchema, ReplayStoredResponseSchema, type DraftedDecksResponse } from '@hadoku/shared';

import { apiUrl, bodyOf, getJson, pageFetch, serverMessage, type Fetch } from '@hadoku/game-ui/http.ts';

/** The most ids one ask names (`http/decks.ts`' `DRAFTS_MAX`, game-server `play/recording/replays.ts`' `MAX_STORED_IDS`). */
const ASK_MAX = 50;

export type DraftName = DraftedDecksResponse['drafts'][string];
/** The pods of these the server can name; an unknown pod is left out. */
export type DraftsLoader = (podIds: readonly string[]) => Promise<Readonly<Record<string, DraftName>>>;
/** The matches of these the viewer could open as a replay now. */
export type StoredLoader = (matchIds: readonly string[]) => Promise<readonly string[]>;

async function read(path: string, fetchImpl: Fetch): Promise<unknown> {
  const res = await getJson(apiUrl(path), fetchImpl);
  const body = await bodyOf(res);
  if (!res.ok) throw new Error(serverMessage(body, res.status));
  return body;
}

export const draftsLoader =
  (fetchImpl: Fetch = pageFetch): DraftsLoader =>
  async (podIds) =>
    DraftedDecksResponseSchema.parse(await read(`decks/drafts?ids=${podIds.join(',')}`, fetchImpl)).drafts;

export const storedLoader =
  (fetchImpl: Fetch = pageFetch): StoredLoader =>
  async (matchIds) =>
    ReplayStoredResponseSchema.parse(await read(`replays/stored?ids=${matchIds.join(',')}`, fetchImpl)).stored;

export interface Lookup<T> {
  /** An id's answer; null when the server has none for it or could not say; undefined until it answers. */
  get(id: string): T | null | undefined;
  /** Ask for these ids, with every other id wanted in the same render. */
  want(ids: Iterable<string>): void;
  subscribe(listener: () => void): () => void;
  /** Changes whenever an answer lands. */
  version(): number;
}

/** A page-long lookup over `load`, which answers the ids it knows, as a record by id. */
export function batchedLookup<T>(load: (ids: readonly string[]) => Promise<Readonly<Record<string, T>>>, what: string): Lookup<T> {
  const known = new Map<string, T | null>();
  const asked = new Set<string>();
  const pending = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;
  const settle = (ids: readonly string[], answers: Readonly<Record<string, T>>): void => {
    for (const id of ids) known.set(id, answers[id] ?? null);
    version += 1;
    for (const listener of listeners) listener();
  };
  const flush = (): void => {
    const ids = [...pending];
    pending.clear();
    for (let at = 0; at < ids.length; at += ASK_MAX) {
      const chunk = ids.slice(at, at + ASK_MAX);
      load(chunk).then(
        (answers) => settle(chunk, answers),
        (err: unknown) => {
          console.warn(`[cardtable] the stats page could not ask for ${what}`, err);
          settle(chunk, {});
        },
      );
    }
  };
  return {
    get: (id) => known.get(id),
    want: (ids) => {
      const before = pending.size;
      for (const id of ids) {
        if (asked.has(id)) continue;
        asked.add(id);
        pending.add(id);
      }
      if (before === 0 && pending.size > 0) queueMicrotask(flush);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
}

export interface StatsLookups {
  drafts: Lookup<DraftName>;
  /** `true` for a match the viewer can watch. */
  stored: Lookup<true>;
}

export function statsLookups(drafts: DraftsLoader = draftsLoader(), stored: StoredLoader = storedLoader()): StatsLookups {
  return {
    drafts: batchedLookup(drafts, 'drafted decks’ names'),
    stored: batchedLookup(async (ids) => Object.fromEntries((await stored(ids)).map((id) => [id, true as const])), 'which matches can be watched'),
  };
}

export const StatsLookupsContext = createContext<StatsLookups | null>(null);

const NO_SUBSCRIBE = (): (() => void) => () => undefined;

/** One of the page's lookups, drawn again whenever an answer lands; null outside a stats page. */
export function useLookup<K extends keyof StatsLookups>(which: K): StatsLookups[K] | null {
  const lookup = useContext(StatsLookupsContext)?.[which] ?? null;
  useSyncExternalStore(lookup?.subscribe ?? NO_SUBSCRIBE, () => lookup?.version() ?? 0);
  return lookup;
}

/** `id`'s answer from one of the page's lookups, asked for once it is drawn; undefined until known, or for no id. */
export function useLookedUp<K extends keyof StatsLookups>(which: K, id: string | null): ReturnType<StatsLookups[K]['get']> | undefined {
  const lookup = useLookup(which);
  useEffect(() => {
    if (lookup !== null && id !== null) lookup.want([id]);
  }, [lookup, id]);
  return lookup === null || id === null ? undefined : (lookup.get(id) as ReturnType<StatsLookups[K]['get']>);
}
