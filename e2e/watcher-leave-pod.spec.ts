/**
 * A watcher's Leave in a tournament room (the operator, 2026-11-29: *"does that work in spectating
 * tournament rooms and regular rooms the same?"*). `watcher-leave.spec.ts` proves it in a plain 1v1
 * room; this is the pod's hub, the rounds view a tournament (and a draft pod) shows once its seats lock.
 *
 * Alice and Bob play round 1 of a Classic tournament. Carol at a desktop and Erin on a phone held
 * upright each open the live table from the hub's Watch, find Leave beside the log's button, press it,
 * and are back on that hub's rounds, and stay there. Then each opens the match by its link alone, a
 * new page, and Leave takes them to the match's room: the same hub.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { enterMyGames, makeTitled } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { PHONE } from './play/phone.ts';
import { matchUrl } from './play/scenario.ts';
import { enableTournament, openRoomWithLeader, sitPickReady } from './play/tournament.ts';
import { expectLeaveBesideLog } from './play/watch.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const MATCH = /#\/match\/(m-[0-9a-f]{12})$/;

/** Pressed as its device presses: a tap on a phone, a click at a desk. */
const press = (page: Page, testId: string, phone: boolean) => (phone ? page.getByTestId(testId).tap() : page.getByTestId(testId).click());

/**
 * On the room's hub, its rounds drawn, the live table's Watch back into `matchId`; and still there a moment
 * later. A room is matched by its route, not its spelling: the app moves `#/room/<id>` to its path.
 */
async function expectOnHub(page: Page, roomId: string, matchId: string, label: string): Promise<void> {
  await page.waitForURL(new RegExp(`/room/${roomId}$`), { timeout: 15_000 });
  const at = page.url();
  console.log(`[watcher leave pod] ${label}: left to ${at}`);
  await expect(page.getByTestId('pod-tables'), `${label}: the hub's rounds, not the lobby or a blank room`).toBeVisible({ timeout: UI_TIMEOUT });
  await expect(page.getByTestId('pod-tables-watch'), `${label}: the live table's Watch is the way back in`).toHaveAttribute('href', `#/match/${matchId}`);
  await page.waitForTimeout(3_000);
  expect(page.url(), `${label}: still on the hub`).toBe(at);
  await expect(page.locator('.live'), `${label}: no board behind the hub`).toHaveCount(0);
}

test(titled('a tournament hub’s watcher, at a desk and on a phone, leaves back to the hub, and one who came by the match’s link lands on it too'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(6 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice, bob, roomId, roomUrl } = await openRoomWithLeader(browser, stack.origin, `e2e watcher leave pod ${Date.now()}`);
    await enableTournament(alice, bob, 'locked');
    await sitPickReady(alice, 0);
    await sitPickReady(bob, 1);
    await enterMyGames([alice.page, bob.page], MATCH, UI_TIMEOUT);
    const matchId = MATCH.exec(alice.page.url())![1]!;
    await expect(alice.page.locator('[aria-label="Game board"]'), 'round 1 is live').toBeVisible({ timeout: UI_TIMEOUT });

    const watchers: [Friend, boolean][] = [
      [await openFriend(browser, 'carol'), false],
      [await openFriend(browser, 'erin', PHONE), true],
    ];
    for (const [w, phone] of watchers) {
      const label = `${w.name} (${phone ? 'phone' : 'desktop'})`;
      // From the hub: the round's live table, by its Watch.
      await w.page.goto(roomUrl);
      await expect(w.page.getByTestId('pod-tables'), `${label}: the hub shows the round`).toBeVisible({ timeout: UI_TIMEOUT });
      await press(w.page, 'pod-tables-watch', phone);
      await w.page.waitForURL(new RegExp(`#/match/${matchId}$`), { timeout: UI_TIMEOUT });
      await expect(w.page.locator('.live[data-role="watcher"]'), `${label}: watching`).toBeVisible({ timeout: 60_000 });
      await expect(w.page.locator('[data-testid="watcher-status"][data-placed]'), `${label}: the watching line is placed`).toBeVisible();
      await expectLeaveBesideLog(w.page, label);
      await press(w.page, 'watcher-leave', phone);
      await expectOnHub(w.page, roomId, matchId, `${label}, from the hub`);

      // By the match's link alone, in a page of its own: Leave finds the match's room.
      const direct = await w.context.newPage();
      await direct.goto(matchUrl(stack.origin, matchId));
      await expect(direct.locator('.live[data-role="watcher"]'), `${label}: watching by the link`).toBeVisible({ timeout: 60_000 });
      await expectLeaveBesideLog(direct, `${label}, by the link`);
      await press(direct, 'watcher-leave', phone);
      await expectOnHub(direct, roomId, matchId, `${label}, by the link`);
      await direct.close();
    }
    await expect(alice.page.locator('[aria-label="Game board"]'), 'the match goes on').toBeVisible();
  } finally {
    await stack.stop();
  }
});
