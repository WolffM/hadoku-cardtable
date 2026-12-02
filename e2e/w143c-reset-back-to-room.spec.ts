/**
 * A plain 1v1 room's leader resets the game in play (`POST /rooms/:id/tables/:tid/reset`, the table
 * card's Reset game): both boards go on to the game that replaces it. The leader then opens the room
 * from her board, on the same page, and the room is where she stays: a room carries its players into
 * a game once, and a reset game walked into from the board counts as that once.
 *
 * Two real browsers, a real Forge match. `[w143c]` lines are the evidence: each screen's address
 * after the reset, the new match, and the leader's address while she is in the room.
 */
import { expect, test } from '@playwright/test';

import { makeTitled, roomIdOfUrl } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { enterMatch } from './play/enter.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const PREFIX = '/cardtable';
const MATCH_URL = /#\/match\/(m-[0-9a-f]{12})$/;

const matchOf = (f: Friend): string | null => MATCH_URL.exec(f.page.url())?.[1] ?? null;

/**
 * Into the game that replaced `old`, the way this screen offers: the board follows the room by itself
 * to the next game once it is up; a board left on the table page with no game yet goes back to the
 * room and readies, as a player would.
 */
async function intoTheNextGame(f: Friend, old: string): Promise<string> {
  const onNext = (): boolean => {
    const now = matchOf(f);
    return now !== null && now !== old;
  };
  await expect
    .poll(async () => onNext() || (await f.page.getByTestId('table-page').isVisible()) || (await f.page.getByTestId('ready-toggle').isVisible()), {
      timeout: 60_000,
      message: `${f.name}: the next game's board, or a way to start it`,
    })
    .toBe(true);
  console.log(`[w143c] ${f.name} after the reset: ${new URL(f.page.url()).hash || new URL(f.page.url()).pathname}`);
  if (!onNext()) {
    if (await f.page.getByTestId('table-page').isVisible()) await f.page.getByTestId('table-hub').click();
    const ready = f.page.getByTestId('ready-toggle');
    await expect(ready, `${f.name}: back in the room, seated`).toBeEnabled({ timeout: 30_000 });
    if ((await ready.getAttribute('aria-pressed')) !== 'true') await ready.click();
  }
  await expect.poll(onNext, { timeout: 120_000, message: `${f.name} reaches the next game` }).toBe(true);
  await expect(f.page.locator('[aria-label="Game board"]'), `${f.name}: the next game's board`).toBeVisible({ timeout: 60_000 });
  return matchOf(f)!;
}

test(titled('after the leader resets a plain room’s game, both boards go on to the next game, and the leader who opens the room stays in it'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(6 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const { matchId, roomUrl } = await enterMatch(alice, bob, stack.origin);
    const roomId = roomIdOfUrl(roomUrl);
    const api = `${stack.origin}${PREFIX}/api/rooms/${roomId}`;
    const room = (await (await alice.context.request.get(api)).json()) as { tables: { id: string; matchId: string | null }[] };
    const table = room.tables.find((t) => t.matchId === matchId);
    expect(table, 'the room’s table plays the game on both boards').toBeDefined();

    // Alice made the room, so she leads it.
    const reset = await alice.context.request.post(`${api}/tables/${table!.id}/reset`, { data: {} });
    expect(reset.status(), await reset.text()).toBe(200);

    const [a, b] = await Promise.all([intoTheNextGame(alice, matchId), intoTheNextGame(bob, matchId)]);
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
  } finally {
    await stack.stop();
  }
});
