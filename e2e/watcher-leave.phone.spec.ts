/**
 * A watcher on a phone held upright: Leave is beside the log's button (the operator, 2026-11-28: "let's
 * put the leave button next to the log button"), both on the bottom edge beside the watching line,
 * and a tap on Leave goes where it goes on a desktop (`watcher-leave.spec.ts`).
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist` — rebuild before running.
 */
import { expect, test } from '@playwright/test';

import { openFriend } from './play/browser.ts';
import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { PHONE } from './play/phone.ts';
import { matchUrl, startScenarioMatch } from './play/scenario.ts';
import { expectLeaveBesideLog } from './play/watch.ts';

test.use(PHONE);

const forge = forgeAvailability();
const titled = makeTitled(forge);

test(titled('a watcher on a phone has Leave beside the log’s button, and the log opens'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { matchId } = await startScenarioMatch(browser, stack, 'w67-outlines');
    const carol = await openFriend(browser, 'carol');
    await carol.page.goto(matchUrl(stack.origin, matchId));
    await expect(carol.page.locator('.live[data-role="watcher"]'), 'carol watches').toBeVisible({ timeout: 60_000 });
    await expect(carol.page.locator('[data-testid="watcher-status"][data-placed]'), 'the watching line is placed').toBeVisible();
    await expectLeaveBesideLog(carol.page, 'phone');

    const log = carol.page.getByTestId('live-log-toggle');
    await log.tap();
    await expect(log, 'the log opens').toHaveAttribute('aria-expanded', 'true');
    await expect(carol.page.getByTestId('live-logbook'), 'the log is drawn').toBeVisible();
    await log.tap();
    await expect(log, 'and closes').toHaveAttribute('aria-expanded', 'false');

    await carol.page.getByTestId('watcher-leave').tap();
    await carol.page.waitForURL((url) => !url.hash.startsWith('#/match/'), { timeout: 15_000 });
    expect(new URL(carol.page.url()).pathname, 'the front page').toBe('/cardtable/');
  } finally {
    await stack.stop();
  }
});
