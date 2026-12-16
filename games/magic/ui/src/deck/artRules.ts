/*
 * The caller's own art rules, from the browser's side (`games/magic/server/src/http/me.ts`):
 *
 *   `GET /api/me/art`              → `{ oldest, picks, tokenPicks? }`
 *   `PUT /api/me/art`              `{ oldest, picks, tokenPicks? }` → the rules as stored
 *   `GET /api/cards/printings?name=` → `{ name, printings }`, oldest first (`server/src/http/cards.ts`)
 *
 * `picks` maps a card's normalised name (trimmed, lower case: `normaliseName`) to the Scryfall id of
 * the printing its owner picked; `oldest` is "Always use oldest art". The server resolves them at
 * match start: a deck's own chosen printing first, then a pick, then "oldest", then the default
 * printing (`server/src/play/art-pins.ts`).
 * `tokenPicks` maps a token's key (`t:<tokenscript>`, its `cardId` in a search) the same way; under
 * "oldest" a token is drawn as the printing whose set came out first (`oldestOf`), and its printings
 * are its key's (`printings('t:…')`).
 *
 * The PUT replaces the whole document, so every change is a read, the change, then the write
 * (`changeArt`): a change made in another tab since this page last read is kept, not overwritten.
 * The server refuses the whole PUT when any pick is not a printing of its card, and the caller then
 * shows the rules as they were.
 */

import { z } from 'zod';

import { apiBase, pageFetch, readJson, replyAs, writeJson, type Fetch } from '@hadoku/game-ui/http.ts';

import { forgetOwnArt } from '../screens/libraryPeek.ts';

const ArtRulesSchema = z.object({ oldest: z.boolean(), picks: z.record(z.string(), z.string()), tokenPicks: z.record(z.string(), z.string()).optional() });
export type ArtRules = z.infer<typeof ArtRulesSchema>;

const PrintingSchema = z.object({
  scryfallId: z.string(),
  set: z.string(),
  collectorNumber: z.string(),
  releasedAt: z.string().nullable(),
  artist: z.string().nullable(),
  /** The set's name; absent from a server that predates it. */
  setName: z.string().nullable().default(null),
});
export type CardPrinting = z.infer<typeof PrintingSchema>;

/**
 * The printing "always use oldest art" draws. A card's printings come oldest first, so it is the
 * first; a token's come default first, each dated by its set, so it is the earliest dated (none when
 * no set of its is dated).
 */
export function oldestOf(printings: readonly CardPrinting[], token: boolean): string | undefined {
  if (!token) return printings[0]?.scryfallId;
  let oldest: CardPrinting | undefined;
  for (const p of printings) if (p.releasedAt !== null && (oldest === undefined || p.releasedAt < oldest.releasedAt!)) oldest = p;
  return oldest?.scryfallId;
}

export type ArtChange = { ok: true; rules: ArtRules } | { ok: false; message: string };

export interface ArtClient {
  getArt(): Promise<ArtRules>;
  putArt(rules: ArtRules): Promise<ArtChange>;
  /** A card's printings, oldest first, or a token's by its key (`artKey`). */
  printings(name: string): Promise<CardPrinting[]>;
}

/** The key a card's pick is stored under: the server's `normaliseName` (`@hadoku/carddata`, whose index reads files and stays out of the browser). */
const pickKey = (name: string): string => name.trim().toLowerCase();

/** A token's key, `t:<tokenscript>`: its `cardId` in a search, and what its pick is stored under. */
const TOKEN_KEY = /^t:[a-z0-9_]+$/;

/** What a search result's art is asked and picked by: a token's key, else the card's name. Tokens share names, never keys. */
export const artKey = (card: { cardId: string; name: string }): string => (TOKEN_KEY.test(card.cardId) ? card.cardId : card.name);

/** Whether `key` (an {@link artKey}) names a token. */
export const isTokenKey = (key: string): boolean => TOKEN_KEY.test(key);

/** The printing picked for `key` (an {@link artKey}), if one is. */
export function pickOf(rules: ArtRules, key: string): string | undefined {
  return isTokenKey(key) ? rules.tokenPicks?.[key] : rules.picks[pickKey(key)];
}

/** `rules` with the pick for `key` (an {@link artKey}) set to `scryfallId`, or cleared by `null`. */
export function withPick(rules: ArtRules, key: string, scryfallId: string | null): ArtRules {
  const token = isTokenKey(key);
  const stored = token ? key : pickKey(key);
  const { [stored]: _dropped, ...rest } = (token ? rules.tokenPicks : rules.picks) ?? {};
  const next = scryfallId === null ? rest : { ...rest, [stored]: scryfallId };
  return token ? { ...rules, tokenPicks: next } : { ...rules, picks: next };
}

export function artClient(fetchImpl: Fetch = pageFetch, base: string = apiBase()): ArtClient {
  return {
    getArt: () => readJson(`${base}me/art`, ArtRulesSchema, 'your card art', fetchImpl),

    async putArt(rules) {
      const stored = replyAs(await writeJson(`${base}me/art`, 'PUT', rules, null, fetchImpl), ArtRulesSchema, 'The server sent something this app cannot read as your card art.');
      if (stored.ok) forgetOwnArt();
      return stored.ok ? { ok: true, rules: stored.data } : stored;
    },

    async printings(name) {
      const found = await readJson(`${base}cards/printings?${new URLSearchParams({ name }).toString()}`, z.object({ printings: z.array(PrintingSchema) }), 'its printings', fetchImpl);
      return found.printings;
    },
  };
}

/**
 * One change to the stored rules: read them fresh, apply `edit`, write the result. On a refusal the
 * answer carries the message, and the caller draws the rules it held before the change.
 */
export async function changeArt(client: ArtClient, edit: (rules: ArtRules) => ArtRules): Promise<ArtChange> {
  let current: ArtRules;
  try {
    current = await client.getArt();
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  return client.putArt(edit(current));
}
