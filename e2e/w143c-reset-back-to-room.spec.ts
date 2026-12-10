/**
 * A plain 1v1 room's leader resets the game in play (`POST /rooms/:id/tables/:tid/reset`, the table
 * card's Reset game): both boards go back to the room's lobby (the operator, 2026-12-10: *"Reset puts
 * both players back in the room's lobby, ready to Ready."*), never to its table page, each seated with
 * Ready on offer and not pressed. Both Ready, and the room carries them into the game that replaces
 * it. The leader then opens the room from her board, on the same page, and the room is where she
 * stays: a room carries its players into a game once.
 *
 * Two real browsers, a real Forge match. `[w143c]` lines are the evidence: each screen's addresses
 * after the reset, the new match, and the leader's address while she is in the room.
 */
import { expect, test } from '@playwright/test';

import { makeTitled, roomIdOfUrl, matchIdOf } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { enterMatch } from './play/enter.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const PREFIX = '/cardtable';

const matchOf = (f: Friend): string | null => matchIdOf(f.page.url()) ?? null;

/** The page's address as the app routes it: a path, a fragment, or both. */
const addressOf = (url: string): string => `${new URL(url).pathname}${new URL(url).hash}`;

/** Every address the page is on from now on. */
function road(f: Friend): string[] {
  const seen: string[] = [];
  f.page.on('framenavigated', (frame) => {
    if (frame === f.page.mainFrame()) seen.push(addressOf(frame.url()));
  });
  return seen;
}

/**
 * After the reset: the room's lobby, never the table page; seated, Ready on offer and not pressed.
 * The player readies, and the room carries both into the game that replaced `old`.
 */
async function intoTheNextGame(f: Friend, old: string, seen: string[]): Promise<string> {
  const onNext = (): boolean => {
    const now = matchOf(f);
    return now !== null && now !== old;
  };
  const ready = f.page.getByTestId('ready-toggle');
  const where = async (): Promise<string | null> =>
    (await f.page.getByTestId('table-page').isVisible()) || addressOf(f.page.url()).includes('/table/') ? 'table page' : (await ready.isVisible()) ? 'lobby' : null;
  await expect.poll(where, { timeout: 60_000, message: `${f.name}: off the reset board` }).not.toBeNull();
  console.log(`[w143c] ${f.name} after the reset: ${addressOf(f.page.url())} (road ${JSON.stringify(seen)})`);
  expect(await where(), `${f.name}: the reset leaves them in the room’s lobby`).toBe('lobby');
  expect(seen.filter((at) => at.includes('/table/')), `${f.name}: never on the table page`).toEqual([]);
  expect(matchOf(f), `${f.name}: no game until both Ready`).toBeNull();
  await expect(f.page.getByTestId('constructed'), `${f.name}: the room’s lobby`).toBeVisible();
  await expect(ready, `${f.name}: seated, Ready on offer`).toBeEnabled({ timeout: 30_000 });
  await expect(ready, `${f.name}: not ready`).toHaveAttribute('aria-pressed', 'false');
  await ready.click();
  await expect.poll(onNext, { timeout: 120_000, message: `${f.name} reaches the next game` }).toBe(true);
  await expect(f.page.locator('[aria-label="Game board"]'), `${f.name}: the next game's board`).toBeVisible({ timeout: 60_000 });
  return matchOf(f)!;
}

forgeTest(titled('after the leader resets a plain room’s game, both players are back in its lobby, not ready; both Ready into the next game, and the leader who opens the room stays in it'), async ({ browser, stack }) => {
  test.setTimeout(6 * 60_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  const { matchId, roomUrl } = await enterMatch(alice, bob, stack.origin);
  const roomId = roomIdOfUrl(roomUrl);
  const api = `${stack.origin}${PREFIX}/api/rooms/${roomId}`;
  const room = (await (await alice.context.request.get(api)).json()) as { tables: { id: string; matchId: string | null }[] };
  const table = room.tables.find((t) => t.matchId === matchId);
  expect(table, 'the room’s table plays the game on both boards').toBeDefined();

  // Alice made the room, so she leads it.
  const [aliceRoad, bobRoad] = [road(alice), road(bob)];
  const reset = await alice.context.request.post(`${api}/tables/${table!.id}/reset`, { data: {} });
  expect(reset.status(), await reset.text()).toBe(200);

  const [a, b] = await Promise.all([intoTheNextGame(alice, matchId, aliceRoad), intoTheNextGame(bob, matchId, bobRoad)]);
  console.log(`[w143c] reset: ${matchId} -> alice ${a}, bob ${b}`);
  expect(b, 'one next game, on both boards').toBe(a);

  // The room, opened from her board on the same page: a reload would be a new page, which the room carries in again.
  await alice.page.evaluate((id) => {
    window.location.hash = `#/room/${id}`;
  }, roomId);
  await expect(alice.page.getByTestId('constructed'), 'alice is in the room').toBeVisible({ timeout: 15_000 });
  await alice.page.waitForTimeout(10_000);
  console.log(`[w143c] alice 10 s after opening the room: ${alice.page.url()}`);
  expect(matchOf(alice), 'alice was not carried back into the game').toBeNull();
  expect(roomIdOfUrl(alice.page.url()), 'alice is still in the room').toBe(roomId);
  await expect(alice.page.getByTestId('constructed'), 'the room is still on her screen').toBeVisible();
  expect(matchOf(bob), 'bob plays on').toBe(a);
});
