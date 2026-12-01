/*
 * The Decks page's client: `GET /api/decks`, `PATCH`/`DELETE /api/decks/:podId`
 * (`games/magic/server/src/http/decks.ts`, contract in `@hadoku/shared`'s draft.ts).
 * A deck's build is still saved through `deckStore.ts` — the pod's one save
 * path — so this lists, renames and deletes, and nothing else.
 */

import { MyDeckSchema, MyDecksSchema, type MyDeck } from '@hadoku/shared';
import { z } from 'zod';
import { apiBase, readJson, replyAs, writeJson, type Fetch } from '@hadoku/game-ui/http.ts';

export type { MyDeck };

export type DeckChange = { ok: true } | { ok: false; message: string };

export interface MyDecksClient {
  list(): Promise<MyDeck[]>;
  rename(id: string, name: string): Promise<{ ok: true; deck: MyDeck } | { ok: false; message: string }>;
  remove(id: string): Promise<DeckChange>;
}

export function myDecksClient(fetchImpl: Fetch = (input, init) => fetch(input, init), base: string = apiBase()): MyDecksClient {
  const url = (id?: string): string => `${base}decks${id === undefined ? '' : `/${encodeURIComponent(id)}`}`;

  return {
    list: async () => (await readJson(url(), MyDecksSchema, 'your decks', fetchImpl)).decks,

    async rename(id, name) {
      const sent = replyAs(await writeJson(url(id), 'PATCH', { name }, null, fetchImpl), z.object({ deck: MyDeckSchema }), 'The server sent something this app cannot read as a deck.');
      return sent.ok ? { ok: true, deck: sent.data.deck } : sent;
    },

    async remove(id) {
      const sent = await writeJson(url(id), 'DELETE', undefined, null, fetchImpl);
      return sent.ok ? { ok: true } : sent;
    },
  };
}
