/*
 * Decks built from nothing, from the browser's side: a client of the caller's own document on our
 * server (`games/magic/server/src/http/me.ts`, wave 125's contract):
 *
 *   `GET    /api/me/library`          → `{ favourites, decks, built }`; `built` is every built deck,
 *                                       `{ id, name, format, dck, createdAt, updatedAt }`
 *   `PUT    /api/me/built/:builtId`   `{ name, format, dck }` → `{ built }`, the deck as stored
 *   `DELETE /api/me/built/:builtId`   → 204
 *
 * A built deck's id is `built:<uuid>`, minted here on its first save, so it never collides with a
 * pod id in the Library's one grid or in the favourites keyed by deck id. `format` is the era id the
 * deck was built for (`TableFormat.id`), or `FREE_PICK` for "Any card".
 *
 * The builder's card search is here too (`cardSearch`, `GET /api/cards/search`), asked per
 * keystroke, and its lookup by name (`cardLookup`, `POST /api/cards/named`), asked once for every
 * card of a saved deck as it opens (`facesForNames`) and of a pasted list (`PasteDeck.tsx`).
 *
 * The answers are parsed with one Zod schema each, never trusted: a document the server wrote under
 * an older shape is a deck this screen skips, not a crash of the whole Library.
 */

import { z } from 'zod';
import { DraftCardSchema, type DraftCard } from '@hadoku/shared';
import { ZONE_SEPARATOR, type CardFilter, type SortKey } from '@hadoku/deck';

import { apiBase, pageFetch, readJson, replyAs, writeJson, type Fetch } from '@hadoku/game-ui/http.ts';

import { meLibrary } from '../rooms/api.ts';

/** The prefix every built deck's id carries. */
export const BUILT_PREFIX = 'built:';

const BuiltDeckSchema = z.object({
  id: z.string().refine(isBuiltDeckId),
  name: z.string(),
  format: z.string(),
  dck: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export interface BuiltDeck {
  /** `built:<uuid>`. */
  id: string;
  name: string;
  format: string;
  dck: string;
  createdAt: number;
  updatedAt: number;
}

/** What a save sends: an id for a deck already stored, none for a new one. */
export interface BuiltDeckDraft {
  id?: string;
  name: string;
  format: string;
  dck: string;
}

export type BuiltSave = { ok: true; deck: BuiltDeck } | { ok: false; message: string };
export type BuiltDelete = { ok: true } | { ok: false; message: string };

export interface BuiltDecksClient {
  /** Newest change first. */
  list(): Promise<BuiltDeck[]>;
  save(deck: BuiltDeckDraft): Promise<BuiltSave>;
  remove(id: string): Promise<BuiltDelete>;
}

export function isBuiltDeckId(id: string): boolean {
  return id.startsWith(BUILT_PREFIX) && id.length > BUILT_PREFIX.length;
}

export function newBuiltDeckId(): string {
  return `${BUILT_PREFIX}${crypto.randomUUID()}`;
}

/** The `built` list of a library answer, newest change first. An entry that does not parse is left out. */
export function builtDecksOf(built: unknown): BuiltDeck[] {
  if (!Array.isArray(built)) return [];
  const out: BuiltDeck[] = [];
  for (const raw of built) {
    const deck = BuiltDeckSchema.safeParse(raw);
    if (deck.success) out.push(deck.data);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function builtDecksClient(fetchImpl: Fetch = pageFetch, base: string = apiBase()): BuiltDecksClient {
  const builtUrl = (id: string): string => `${base}me/built/${encodeURIComponent(id)}`;

  return {
    async list() {
      return builtDecksOf((await meLibrary('your decks', fetchImpl, base)).built);
    },

    async save({ id = newBuiltDeckId(), name, format, dck }) {
      if (!isBuiltDeckId(id)) return { ok: false, message: `${JSON.stringify(id)} is not a built deck.` };
      const stored = replyAs(await writeJson(builtUrl(id), 'PUT', { name, format, dck }, null, fetchImpl), z.object({ built: BuiltDeckSchema }), 'The server sent something this app cannot read as your deck.');
      return stored.ok ? { ok: true, deck: stored.data.built } : stored;
    },

    async remove(id) {
      const sent = await writeJson(builtUrl(id), 'DELETE', undefined, null, fetchImpl);
      return sent.ok ? { ok: true } : sent;
    },
  };
}

/** The caller's built decks, newest change first. Throws when the server cannot answer. */
export function listBuiltDecks(): Promise<BuiltDeck[]> {
  return builtDecksClient().list();
}

/* ── the builder's card search: `GET /api/cards/search` (`server/src/http/cards.ts`) ── */

/** The most results one search shows. */
export const SEARCH_LIMIT = 40;

/**
 * Cards by name, prefix matches first; `sets` narrows them to an era's sets (none: any card).
 * `tokens` adds the tokens the text finds after them, each `cardId` its `t:<tokenscript>`: the
 * Library's art picker asks for them, a deck never holds one.
 */
export type CardSearch = (q: string, sets: readonly string[], limit?: number, tokens?: boolean) => Promise<DraftCard[]>;

export function cardSearch(fetchImpl: Fetch = pageFetch, base: string = apiBase()): CardSearch {
  return async (q, sets, limit = SEARCH_LIMIT, tokens = false) => {
    const params = new URLSearchParams({ q, limit: String(limit) });
    if (tokens) params.set('tokens', '1');
    return searchCards(params, sets, fetchImpl, base);
  };
}

/** One page of the builder's list: its sort, its chips, and how many cards the pages before it held. */
export interface BrowsePage {
  readonly sort: SortKey;
  readonly filter: CardFilter;
  readonly offset: number;
}

/** How many cards one page of the builder's list holds: a full page says there may be more. */
export const BROWSE_PAGE = 60;

/**
 * The builder's card list a page at a time: every card whose name contains `q` (empty: every card),
 * in `sets` (none: any card), passing the page's chips, in its sort's order, from its offset
 * (`GET /api/cards/search` with a `sort`).
 */
export type CardBrowse = (q: string, sets: readonly string[], page: BrowsePage) => Promise<DraftCard[]>;

export function cardBrowse(fetchImpl: Fetch = pageFetch, base: string = apiBase()): CardBrowse {
  return async (q, sets, { sort, filter, offset }) => {
    const params = new URLSearchParams({ q, sort, offset: String(offset), limit: String(BROWSE_PAGE) });
    if (filter.type !== null) params.set('type', filter.type);
    if (filter.mv !== null) params.set('mv', String(filter.mv));
    if (filter.colors.size > 0) params.set('colors', [...filter.colors].join(''));
    if (filter.commandZone !== undefined) params.set('zone', filter.commandZone.names.join(ZONE_SEPARATOR));
    return searchCards(params, sets, fetchImpl, base);
  };
}

async function searchCards(params: URLSearchParams, sets: readonly string[], fetchImpl: Fetch, base: string): Promise<DraftCard[]> {
  if (sets.length > 0) params.set('sets', sets.join(','));
  const what = { failed: null, miss: 'The server sent something this app cannot read as cards.' };
  return (await readJson(`${base}cards/search?${params.toString()}`, z.object({ cards: z.array(DraftCardSchema) }), what, fetchImpl)).cards;
}

/** Cards by name, in the order asked, `null` for a name that is no deck card; `sets` prefers an era's printing. */
export type CardLookup = (names: readonly string[], sets: readonly string[]) => Promise<(DraftCard | null)[]>;

/** The most names one lookup sends: the server's own cap (`server/src/http/cards.ts`'s `NAMED_MAX`). */
const LOOKUP_MAX = 250;

export function cardLookup(fetchImpl: Fetch = pageFetch, base: string = apiBase()): CardLookup {
  return async (names, sets) => {
    const out: (DraftCard | null)[] = [];
    for (let at = 0; at < names.length; at += LOOKUP_MAX) {
      const asked = replyAs(
        await writeJson(`${base}cards/named`, 'POST', { names: names.slice(at, at + LOOKUP_MAX), ...(sets.length > 0 ? { sets } : {}) }, 'Could not look the cards up', fetchImpl),
        z.object({ cards: z.array(DraftCardSchema.nullable()) }),
        'The server sent something this app cannot read as cards.',
      );
      if (!asked.ok) throw new Error(asked.message);
      out.push(...asked.data.cards);
    }
    return out;
  };
}

/**
 * The faces of a deck's cards, in one lookup. A name the catalog does not know stays unanswered, and
 * the editor draws it by its name alone.
 */
export async function facesForNames(lookup: CardLookup, names: readonly string[], sets: readonly string[]): Promise<DraftCard[]> {
  const asked = [...new Set(names)];
  if (asked.length === 0) return [];
  return (await lookup(asked, sets)).filter((card): card is DraftCard => card !== null);
}
