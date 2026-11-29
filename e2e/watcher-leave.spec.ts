/**
 * A watcher's way out of a match (the operator's playtest, 2026-11-28: "a spectator has no button to
 * leave spectator mode"). Leave is beside the log's button (the operator, 2026-11-28: "let's put the
 * leave button next to the log button"), and goes back to where the watcher came from: the room they
 * were carried in from, and stays there; a match opened by its link alone, the match's room, else the
 * front page.
 */
import { expect, test } from '@playwright/test';

import { openFriend } from './play/browser.ts';
import { enterMatch } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { matchUrl, startScenarioMatch } from './play/scenario.ts';
import { expectLeaveBesideLog } from './play/watch.ts';

test.describe.configure({ mode: 'serial' });

const forge = forgeAvailability();

test('a watcher carried in from the room leaves back to the room, and stays there', async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const { matchId, roomUrl } = await enterMatch(alice, bob, stack.origin);

    const carol = await openFriend(browser, 'carol');
    await carol.page.goto(roomUrl);
    await carol.page.waitForURL(new RegExp(`#/match/${matchId}$`), { timeout: 60_000 });
    await expect(carol.page.locator('.live[data-role="watcher"]'), 'carol watches').toBeVisible({ timeout: 30_000 });
    const leave = carol.page.getByTestId('watcher-leave');
    await expectLeaveBesideLog(carol.page, 'a watcher');
    await expect(alice.page.getByTestId('watcher-leave'), 'a seat has none').toHaveCount(0);

    await leave.click();
    await carol.page.waitForURL((url) => url.href === roomUrl, { timeout: 15_000 });
    await expect(carol.page.getByTestId('constructed'), 'the room, not the board').toBeVisible({ timeout: 15_000 });
    // Carried in once: the room does not walk the watcher back into the match.
    await carol.page.waitForTimeout(3_000);
    expect(carol.page.url(), 'still in the room').toBe(roomUrl);
    await expect(carol.page.getByTestId('room-match-link'), 'the way back in is the room’s own door').toHaveAttribute('href', `#/match/${matchId}`);
    await expect(alice.page.locator('[aria-label="Game board"]'), 'the match goes on').toBeVisible();
  } finally {
    await stack.stop();
  }
});

test('a watcher who opened the match by its link leaves to the front page when no room holds it', async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { matchId } = await startScenarioMatch(browser, stack, 'w67-outlines');
    const carol = await openFriend(browser, 'carol');
    await carol.page.goto(matchUrl(stack.origin, matchId));
    await expect(carol.page.locator('.live[data-role="watcher"]'), 'carol watches').toBeVisible({ timeout: 60_000 });
    await carol.page.getByTestId('watcher-leave').click();
    await carol.page.waitForURL((url) => !url.hash.startsWith('#/match/'), { timeout: 15_000 });
    expect(new URL(carol.page.url()).pathname, 'the front page').toBe('/cardtable/');
  } finally {
    await stack.stop();
  }
});
