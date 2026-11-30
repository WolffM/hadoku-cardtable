/**
 * A table's turn reaches the room page, and nothing else that follows the room reads it.
 *
 * Prod, 2026-11-30 00:15–01:31Z: every turn or life change in any table pinged the room feed, and
 * every screen following the room read it again: `GET /api/rooms/r-f7a9fa976da4` 7,678 times in
 * 76 min, 86 % of the window's HTTP lines with `GET /api/tables/rooms/:id`. A turn now goes to the
 * room's live key (`roomLiveFeedKey`), which only the room page's read of the room follows.
 *
 * Alice and bob play a room's match; carol, a member with no seat, opens the room, is taken to watch
 * the match, and leaves the board for the room page (its table, the match running). Over two turns
 * the boards, hers included until she leaves, read no room at all, and carol's room page reads the
 * room (not its table) once per turn or so.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one it SKIPS and its
 * title says why. Serves the prebuilt `apps/ui/dist`.
 */

import { expect, test, type Page, type Request } from '@playwright/test';

import { roomLiveFeedKey } from '../packages/shared/src/magic-room.ts';
import { makeTitled, passOverStack } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { enterMatch } from './play/enter.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { pressInMenu } from './play/phone.ts';
import { pressIntoTurnOne, turnNumber } from './play/turn.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** Every room or table read `page` makes from now on, as `METHOD path`. */
function roomReads(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (req: Request) => {
    const path = new URL(req.url()).pathname;
    if (/\/cardtable\/api\/(rooms|tables\/rooms)\//.test(path)) seen.push(`${req.method()} ${path.replace(/^\/cardtable/, '')}`);
  });
  return seen;
}

/** Every room-feed ping `page` hears from now on, by the key it names. */
function pingsHeard(page: Page): Map<string, number> {
  const heard = new Map<string, number>();
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => {
      const m = /^42\["room-feed:changed",\{"room":"([^"]+)"\}\]/.exec(String(f.payload));
      if (m !== null) heard.set(m[1]!, (heard.get(m[1]!) ?? 0) + 1);
    });
  });
  return heard;
}

/** The cleanup discard (a seat on the draw ends its turn with eight): one card of its hand, as a person picks it. */
async function discardIfAsked(page: Page): Promise<void> {
  const says = (await page.getByTestId('live-says').textContent({ timeout: 1_000 }).catch(() => '')) ?? '';
  if (!/to discard to bring your hand down/.test(says)) return;
  await page.locator('[data-zone="hand"][data-owner="you"] [data-board-card][data-selectable] button').first().click({ timeout: 2_000 }).catch(() => undefined);
}

const turnOf = async (page: Page): Promise<number> => turnNumber(await page.getByTestId('live-turn-n').textContent({ timeout: 5_000 }).catch(() => ''));

test(titled('a table’s turn is read by the room page, and by no board'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const carol = await openFriend(browser, 'carol');
    const { roomUrl } = await enterMatch(alice, bob, stack.origin);
    const roomId = /\/room\/(r-[0-9a-f]{12})$/.exec(roomUrl)?.[1];
    if (roomId === undefined) throw new Error(`no room id in ${roomUrl}`);
    // Both at once: each seat keeps its own hand, and turn 1 waits on both.
    await Promise.all([alice.page, bob.page].map(pressIntoTurnOne));

    const carolPings = pingsHeard(carol.page);
    await carol.page.goto(roomUrl);
    // A room with a match on takes its member to watch it; Leave is the room page, with the match running at its table.
    await carol.page.getByTestId('watcher-leave').click({ timeout: 30_000 });
    await expect(carol.page.getByTestId('start-state'), 'carol’s room page: its table’s match is running').toHaveText(/Match running/, { timeout: 30_000 });
    // Settled: the page's first reads are over before anything is counted.
    await carol.page.waitForTimeout(3_000);

    const boards = [alice.page, bob.page].map(roomReads);
    const roomPage = roomReads(carol.page);
    const pingsBefore = new Map(carolPings);
    const from = await turnOf(alice.page);
    await expect
      .poll(
        async () => {
          for (const page of [alice.page, bob.page]) {
            if ((await page.locator('[data-testid="live-button-end-turn"]:enabled').count()) > 0) await pressInMenu(page, 'live-button-end-turn').catch(() => undefined);
            await discardIfAsked(page);
            await passOverStack(page);
          }
          return (await turnOf(alice.page)) - from;
        },
        { timeout: 120_000, intervals: [250], message: 'two turns go by' },
      )
      .toBeGreaterThanOrEqual(2);
    // The room page's read of the last turn has landed.
    await carol.page.waitForTimeout(2_000);

    const heard = (key: string): number => (carolPings.get(key) ?? 0) - (pingsBefore.get(key) ?? 0);
    const live = roomLiveFeedKey(roomId);
    console.log(
      `[w130c] turns ${from}→${await turnOf(alice.page)}: boards ${JSON.stringify(boards)} room page ${JSON.stringify(roomPage)} pings room=${heard(roomId)} live=${heard(live)}`,
    );
    // A board still reads on the feed's slow resilience timer (`FALLBACK_MS`), at most once here.
    for (const [i, reads] of boards.entries()) expect(reads.length, `${['alice', 'bob'][i]}'s board reads no room for a turn: ${JSON.stringify(reads)}`).toBeLessThanOrEqual(1);
    expect(heard(live), 'the room page hears every turn on the live key').toBeGreaterThanOrEqual(2);
    expect(roomPage.filter((r) => r === `GET /api/rooms/${roomId}`).length, 'and reads the room for them').toBeGreaterThanOrEqual(1);
    expect(
      roomPage.filter((r) => r.startsWith('GET /api/tables/rooms/')).length,
      'its table is read only for a change of the room, never for a turn',
    ).toBeLessThanOrEqual(heard(roomId) + 1);
  } finally {
    await stack.stop();
  }
});
