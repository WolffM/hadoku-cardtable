/*
 * The pool while the seat waits for a pack (Draft Major #1: players spent most of the draft waiting, and
 * pressed their picks all through it). Bob picks and then waits on alice, who holds the pack he is
 * passed; while he waits his picks still enlarge under the pointer and still drag to the sideboard.
 * Only the pack, which he has none of, is inert.
 */
import { expect, test } from '@playwright/test';

import { dealPod, PACK_TIMEOUT, packCards, pickFromPack, seedCube, UI_TIMEOUT } from './draftActions.ts';
import { makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

test(titled('waiting for a pack, the picks still enlarge and still drag to the sideboard'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);

  seedCube('Abbey Griffin', 0, 1);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    // Pack 1 passes from seat to seat + 1: bob, at 1, is passed alice's pack, and she does not pick.
    await dealPod(alice, bob, stack.origin);
    const page = bob.page;
    await expect(packCards(page).first()).toBeVisible({ timeout: PACK_TIMEOUT });
    await pickFromPack(page, 0);
    await expect(page.getByTestId('pool-count')).toHaveText('1', { timeout: UI_TIMEOUT });
    const waiting = page.getByTestId('pack');
    await expect(waiting, 'bob waits on alice’s pack').toHaveClass(/pack--empty/, { timeout: UI_TIMEOUT });

    // Hovered, a pick enlarges in the shared inspector.
    const tile = page.locator('[data-testid="pool-main"] .pool__tile').first();
    const name = (await tile.locator('.card__name').first().textContent())!.trim();
    await tile.hover();
    await expect(page.getByTestId('card-view'), 'a pick enlarges while he waits').toBeVisible({ timeout: 5_000 });
    await page.mouse.move(0, 0);

    // Dragged, it goes to the sideboard, and is saved there.
    const saved = page.waitForResponse((r) => r.url().includes('/api/drafts/') && r.url().endsWith('/deck') && r.request().method() === 'PUT', { timeout: UI_TIMEOUT });
    await tile.dragTo(page.getByTestId('pool-sideboard'), { sourcePosition: { x: 12, y: 6 } });
    await expect(page.getByTestId('pool-side').locator('.card__name'), 'a pick drags to the sideboard while he waits').toHaveText([name], { timeout: 5_000 });
    expect((await saved).status(), 'and the split is saved').toBe(200);
    await expect(waiting, 'still waiting: the pack never came').toHaveClass(/pack--empty/);
  } finally {
    // `stack.stop()` closes every `openFriend` context itself (`w72-pod.spec.ts`'s note).
    await stack.stop();
  }
});
