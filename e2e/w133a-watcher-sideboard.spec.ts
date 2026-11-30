/*
 * A draft watcher sees the drafter's sideboard (Draft Major #1): someone watching a seat was shown every
 * pick as one pool, the cards the drafter had moved to their sideboard among them, because the watcher's
 * pool drew no split and no route answered a watcher the seat's saved one. The drafter here moves a pick
 * to the sideboard, picks on, and the watcher finds the drafter's own split, where nothing drags.
 */
import { expect, test, type Page } from '@playwright/test';

import { dealPod, PACK_TIMEOUT, packCards, pickFromPack, seedCube, UI_TIMEOUT } from './draftActions.ts';
import { makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const pileNames = (page: Page, testid: string): Promise<string[]> =>
  page
    .getByTestId(testid)
    .locator('.card__name')
    .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()).sort());

test(titled('a draft watcher sees the watched seat’s sideboard, and moves none of it'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);

  seedCube('Abbey Griffin', 0, 1);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    await dealPod(alice, bob, stack.origin, 'watch');
    await expect(bob.page.getByTestId('draft-screen'), 'bob watches').toHaveAttribute('data-viewer', 'watcher', { timeout: UI_TIMEOUT });

    const pick = async (n: number): Promise<void> => {
      await expect(packCards(alice.page).first()).toBeVisible({ timeout: PACK_TIMEOUT });
      await pickFromPack(alice.page, 0);
      await expect(alice.page.getByTestId('pool-count')).toHaveText(String(n), { timeout: PACK_TIMEOUT });
    };
    for (let n = 1; n <= 3; n++) await pick(n);

    // Alice moves a pick to her sideboard, and it is saved as her pod's build.
    const tile = alice.page.locator('[data-testid="pool-main"] .pile__stack > .pool__tile').last();
    const sided = (await tile.locator('.card__name').first().textContent())!.trim();
    const saved = alice.page.waitForResponse((r) => r.url().includes('/api/drafts/') && r.url().endsWith('/deck') && r.request().method() === 'PUT');
    await tile.dragTo(alice.page.getByTestId('pool-sideboard'), { sourcePosition: { x: 12, y: 6 } });
    await expect(alice.page.getByTestId('pool-side').locator('.card__name')).toHaveText([sided]);
    expect((await saved).status(), 'the split is saved').toBe(200);
    console.log(`[w133a] alice sideboarded ${sided}`);

    // She picks on: the watcher's view of her picks reads her build again with it.
    await pick(4);
    await expect(bob.page.getByTestId('pool-count'), 'bob sees her fourth pick').toHaveText('4', { timeout: UI_TIMEOUT });

    await expect(bob.page.getByTestId('pool-side'), 'the watched seat’s sideboard pile').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(bob.page.getByTestId('pool-side').locator('.card__name'), 'holding the card she moved there').toHaveText([sided], { timeout: UI_TIMEOUT });
    expect(await pileNames(bob.page, 'pool-main'), 'and her deck as she has it').toEqual(await pileNames(alice.page, 'pool-main'));
    await expect(bob.page.locator('[data-testid="pool"] [draggable="true"]'), 'nothing of hers drags for him').toHaveCount(0);
  } finally {
    // `stack.stop()` closes every `openFriend` context itself (`w72-pod.spec.ts`'s note).
    await stack.stop();
  }
});
