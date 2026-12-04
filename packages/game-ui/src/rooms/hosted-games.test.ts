/*
 * The page's read of the server's hosted-games list: once per page, shared by every reader, an
 * unreadable answer read as an empty list (and asked again), and each entry then named by id.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Fetch } from '../http.ts';
import { hostedGame, loadHostedGames } from './hosted-games.ts';

const ENTRY = { id: 'relay-game', label: 'Relay Game', embedSrc: '/games/relay-game/embed.js', relay: true, friendsOnly: false };

/** A server that answers `status` and `body` to every GET, counting them. */
function server(status: number, body: unknown) {
  const urls: string[] = [];
  const fetchImpl: Fetch = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, urls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('loadHostedGames', () => {
  it("reads the list once for the page, and names each entry by id after it lands", async () => {
    const { fetchImpl, urls } = server(200, { games: [ENTRY] });
    expect(hostedGame('relay-game')).toBeUndefined();
    const [first, second] = await Promise.all([loadHostedGames(fetchImpl, '/cardtable/api/'), loadHostedGames(fetchImpl, '/cardtable/api/')]);
    expect(first).toEqual([ENTRY]);
    expect(second).toEqual([ENTRY]);
    expect(urls).toEqual(['/cardtable/api/external-games']);
    expect(hostedGame('relay-game')).toEqual(ENTRY);
    expect(hostedGame('not-listed')).toBeUndefined();
  });

  it('reads a refused answer as no games, says why, and asks again next time', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fetchImpl, urls } = server(500, { error: 'boom' });
    expect(await loadHostedGames(fetchImpl, '/api/')).toEqual([]);
    expect(warned).toHaveBeenCalledWith('[rooms] external games not loaded:', 'Could not load the games: boom.');
    expect(await loadHostedGames(fetchImpl, '/api/')).toEqual([]);
    expect(urls).toHaveLength(2);
  });

  it('refuses an answer whose entry does not say where its bundle is', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fetchImpl } = server(200, { games: [{ id: 'no-bundle', label: 'No Bundle', relay: false, friendsOnly: false }] });
    expect(await loadHostedGames(fetchImpl, '/api/')).toEqual([]);
    expect(warned).toHaveBeenCalledWith('[rooms] external games not loaded:', 'Could not load the games: the server sent something that is not a list of games.');
    expect(hostedGame('no-bundle')).toBeUndefined();
  });
});
