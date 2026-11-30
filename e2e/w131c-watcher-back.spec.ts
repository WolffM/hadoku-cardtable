/**
 * The browser's Back from a watched match lands on the room it was watched from (Draft Major #1:
 * "browser Back from a spectated match lands on the front page, not the room").
 *
 * The walk the Major's watcher took, every time: the front page's Watch on the room's row, the room's
 * hub, the live table's Watch, the board; then Back. Alice and Bob play round 1 of a Classic tournament;
 * Carol walks in that way at a desk and presses Back, and must be on the hub's rounds, on the same page
 * (no new page load), and stay there. Then Back once more is the front page she came from, and Forward
 * the hub again.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { enterMyGames, makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { enableTournament, openRoomWithLeader, sitPickReady } from './play/tournament.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const MATCH = /#\/match\/(m-[0-9a-f]{12})$/;

/** How many documents `page` has loaded since `markLoads`: a Back that leaves the app is a load. */
async function markLoads(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => sessionStorage.setItem('w131c-loads', '0'));
  await page.addInitScript(() => sessionStorage.setItem('w131c-loads', String(Number(sessionStorage.getItem('w131c-loads') ?? '0') + 1)));
  return async () => Number(await page.evaluate(() => sessionStorage.getItem('w131c-loads')));
}

test(titled('Back from a match watched from a tournament hub lands on that hub, on the same page'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(6 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const name = `e2e watcher back ${Date.now()}`;
    const { alice, bob, roomId } = await openRoomWithLeader(browser, stack.origin, name);
    await enableTournament(alice, bob, 'locked');
    await sitPickReady(alice, 0);
    await sitPickReady(bob, 1);
    await enterMyGames([alice.page, bob.page], MATCH, UI_TIMEOUT);
    const matchId = MATCH.exec(alice.page.url())![1]!;

    const carol = await openFriend(browser, 'carol');
    const page = carol.page;
    await page.goto(`${stack.origin}/cardtable/`);
    const loads = await markLoads(page);
    const front = page.url();
    await page.getByRole('button', { name: `Watch ${name}` }).click();
    await page.waitForURL(new RegExp(`/room/${roomId}$`), { timeout: UI_TIMEOUT });
    const hub = page.url();
    await expect(page.getByTestId('pod-tables'), 'the hub shows the round').toBeVisible({ timeout: UI_TIMEOUT });
    await page.getByTestId('pod-tables-watch').click();
    await page.waitForURL(new RegExp(`#/match/${matchId}$`), { timeout: UI_TIMEOUT });
    await expect(page.locator('.live[data-role="watcher"]'), 'carol watches').toBeVisible({ timeout: 60_000 });

    await page.goBack();
    await page.waitForURL(hub, { timeout: 15_000 });
    await expect(page.getByTestId('pod-tables'), 'Back: the hub’s rounds, not the front page').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(page.locator('.live'), 'no board behind the hub').toHaveCount(0);
    await page.waitForTimeout(3_000);
    expect(page.url(), 'still on the hub').toBe(hub);
    expect(await loads(), 'the same page all along: Back loaded nothing').toBe(0);

    await page.goBack();
    await page.waitForURL(front, { timeout: 15_000 });
    await page.goForward();
    await page.waitForURL(hub, { timeout: 15_000 });
    await expect(page.getByTestId('pod-tables'), 'Forward: the hub again').toBeVisible({ timeout: UI_TIMEOUT });
    expect(await loads(), 'still the same page').toBe(0);
    console.log(`[w131c back] front ${front} hub ${hub} loads ${String(await loads())}`);
  } finally {
    await stack.stop();
  }
});
