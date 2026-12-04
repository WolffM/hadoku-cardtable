/*
 * The games this site hosts besides its own, as its server lists them (`GET /api/external-games`):
 * each one's name, bundle and how it plays. The list is the server's, which reads it from the
 * site's own data and offers each caller only what their tier may play, so a browser never carries
 * a copy of it.
 *
 * Read once per page (`readOnce`) and shared by every reader: the room screen's hosted slot, the
 * create form's radio, the room cards' names. A list that cannot be read is an empty one, with a
 * warning, and is read again by the next caller.
 */

import { z } from 'zod';
import { HostedGameEntrySchema, type HostedGameEntry } from '@hadoku/platform-wire/external-game-spec';

import { apiBase, pageFetch, readJson, readOnce, type Fetch } from '../http.ts';

const ListSchema = z.object({ games: z.array(HostedGameEntrySchema) });

const WORDING = { failed: 'Could not load the games', miss: 'Could not load the games: the server sent something that is not a list of games.' };

/** Every entry any read has answered, by id: what `hostedGame` reads. */
const known = new Map<string, HostedGameEntry>();

/** The hosted games this caller may play, or none when the list cannot be read. */
export async function loadHostedGames(fetchImpl: Fetch = pageFetch, base: string = apiBase()): Promise<readonly HostedGameEntry[]> {
  const url = `${base}external-games`;
  try {
    const { games } = await readOnce(fetchImpl, url, () => readJson(url, ListSchema, WORDING, fetchImpl));
    for (const game of games) known.set(game.id, game);
    return games;
  } catch (err) {
    console.warn('[rooms] external games not loaded:', err instanceof Error ? err.message : err);
    return [];
  }
}

/** `gameType`'s entry, once a read has answered it; undefined before, or for a game not listed. */
export function hostedGame(gameType: string): HostedGameEntry | undefined {
  return known.get(gameType);
}
