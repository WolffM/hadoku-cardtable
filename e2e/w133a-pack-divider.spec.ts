/*
 * The line between the pack and the picks (Draft Major #1): dragged down, the pack's row grows and its
 * cards grow with it; the place is kept in this browser, so a reload opens on it; the arrow keys move it
 * once it is focused; a double-click puts it back where the screen had it.
 */
import { expect, test, type Page } from '@playwright/test';

import { dealPod, PACK_TIMEOUT, packCards, seedCube, UI_TIMEOUT } from './draftActions.ts';
import { makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const packHeight = (page: Page): Promise<number> => page.getByTestId('pack').evaluate((el) => el.getBoundingClientRect().height);
const cardHeight = (page: Page): Promise<number> => packCards(page).first().evaluate((el) => el.getBoundingClientRect().height);

test(titled('the divider: dragged, the pack takes the height above it; kept over a reload; arrow keys move it; a double-click resets it'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);

  seedCube('Abbey Griffin', 0, 1);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    await dealPod(alice, bob, stack.origin, 'watch');
    const page = alice.page;
    // The grid fits its cards to the row in both directions: a taller row draws taller cards.
    await page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' }).click();
    await expect(packCards(page).first()).toBeVisible({ timeout: PACK_TIMEOUT });

    const divider = page.getByTestId('pack-divider');
    await expect(divider).toBeVisible();
    const before = { pack: await packHeight(page), card: await cardHeight(page) };

    // Dragged up 120 px: the pack's row is that much shorter, its cards smaller.
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 60, { steps: 4 });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 120, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => packHeight(page), { message: 'the pack row gave up the height' }).toBeLessThan(before.pack - 100);
    await expect.poll(() => cardHeight(page), { message: 'and its cards fit the smaller row' }).toBeLessThan(before.card);
    const dragged = await packHeight(page);

    // Kept in this browser: a reload opens on it.
    await page.reload();
    await expect(packCards(page).first()).toBeVisible({ timeout: UI_TIMEOUT });
    await expect.poll(() => packHeight(page), { message: 'the reload opens where it was left' }).toBeCloseTo(dragged, 0);

    // The arrow keys move it once focused.
    await page.getByTestId('pack-divider').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => packHeight(page), { message: 'ArrowDown gives the pack more' }).toBeGreaterThan(dragged + 5);

    // A double-click puts it back.
    await page.getByTestId('pack-divider').dblclick();
    await expect.poll(() => packHeight(page), { message: 'the screen’s own split again' }).toBeCloseTo(before.pack, 0);
    expect(await page.evaluate(() => localStorage.getItem('cardtable.draft.pack-share')), 'nothing kept').toBeNull();
  } finally {
    // `stack.stop()` closes every `openFriend` context itself (`w72-pod.spec.ts`'s note).
    await stack.stop();
  }
});
