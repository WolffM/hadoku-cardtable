/**
 * The match log, popped out into a window of its own (Draft Major #1: "pop the match log out into its
 * own window").
 *
 * The log's panel has one more control along its top; pressed, the log opens in a window of its own,
 * wearing the board's styles, the board's panel closes, and the window keeps up with the game: a line
 * the game adds is in it. A watcher's log pops out the same way. Leaving the match closes the window.
 *
 * Scenario `menace-block` (bob attacks alice with Boggart Brute): the attack is the log's one line; alice
 * declaring no block adds Forge's next ("Alice didn't block Boggart Brute", `GameLogFormatter`'s blockers
 * entry). Moving from attackers to blockers adds none.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { makeTitled, says } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { decisionOk, passDeclareAttackers } from './play/combat.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { matchUrl, startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** Opens `page`'s log and pops it out; the window it opened, with its log drawn. */
async function popOut(page: Page, label: string): Promise<Page> {
  await page.getByTestId('live-log-toggle').click();
  await expect(page.getByTestId('live-logbook'), `${label}: the log opens`).toBeVisible();
  const [win] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('live-log-popout').click()]);
  await expect(win.getByTestId('live-log'), `${label}: the log is in its own window`).toBeVisible({ timeout: 10_000 });
  // Styled by the page's own rules, copied in: Playwright's context route never answers a popup's own
  // stylesheet fetch, so a window that linked the sheet again would be drawn bare here.
  await expect(win.locator('.game-log-window'), `${label}: the window wears the board's styles`).toHaveCSS('display', 'flex');
  await expect(page.getByTestId('live-logbook'), `${label}: and the board's panel closes`).toBeHidden();
  await expect(win.getByTestId('live-log-popout'), `${label}: a window of its own has no way further out`).toHaveCount(0);
  return win;
}

/** How many lines a log draws. */
const lines = (page: Page): Promise<number> => page.getByTestId('live-log').locator('[data-log-line]').count();

test(titled('the log pops out into a window of its own, keeps up with the game, and closes with the match'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const seated = await startScenarioMatch(browser, stack, 'menace-block');
    const alice = seated.alice.page;
    const bob = seated.bob.page;
    const aliceLog = await popOut(alice, 'alice');

    const carol = await openFriend(browser, 'carol');
    await carol.page.goto(matchUrl(stack.origin, seated.matchId));
    await expect(carol.page.locator('.live[data-role="watcher"]'), 'carol watches').toBeVisible({ timeout: 60_000 });
    const carolLog = await popOut(carol.page, 'carol');

    const before = [await lines(aliceLog), await lines(carolLog)];
    console.log(`[w131c log window] before ${JSON.stringify(before)}`);
    await passDeclareAttackers(bob);
    await expect.poll(() => says(alice), { timeout: 90_000, message: 'the block window is open for alice' }).toMatch(/select creatures to block/i);
    await expect(decisionOk(alice)).toHaveText('Done Blocking');
    await decisionOk(alice).click();
    await expect.poll(() => lines(aliceLog), { timeout: 15_000, message: "alice's window keeps up" }).toBeGreaterThan(before[0]!);
    await expect.poll(() => lines(carolLog), { timeout: 15_000, message: "and so does the watcher's" }).toBeGreaterThan(before[1]!);
    await aliceLog.screenshot({ path: test.info().outputPath('alice-log-window.png') });

    // The watcher leaves the match: its window goes with it.
    await carol.page.getByTestId('watcher-leave').click();
    await expect.poll(() => carolLog.isClosed(), { timeout: 10_000, message: "the watcher's log window closes with the match" }).toBe(true);
    await expect(alice.locator('[aria-label="Game board"]'), 'the match goes on').toBeVisible();
  } finally {
    await stack.stop();
  }
});
