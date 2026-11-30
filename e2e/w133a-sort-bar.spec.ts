/*
 * One sort and filter for drafting and deck building (Draft Major #1). Over the picks: choosing a sort
 * lays the piles out again by it, a pick dragged onto a pile stays where it was let go while new picks
 * land in their sorted piles, the colour filter hides the rest, the counts are by type, and the
 * arrangement is the build's, so a refresh opens on it. The deck builder draws the same bar.
 */
import { expect, test, type Page } from '@playwright/test';

import { dealPod, PACK_TIMEOUT, packCards, pickFromPack, seedCube, UI_TIMEOUT } from './draftActions.ts';
import { draftUntilDone } from './podSeats.ts';
import { makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const pileIds = (page: Page): Promise<string[]> =>
  page.locator('[data-testid="pool-main"] [data-testid^="pool-bucket-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice('pool-bucket-'.length)));
const pileNames = (page: Page, id: string): Promise<string[]> =>
  page
    .getByTestId(`pool-bucket-${id}`)
    .locator('.pool__tile')
    .evaluateAll((els) => els.map((e) => (e.querySelector('.card__name')?.textContent ?? '').trim()));

test(titled('the picks: one sort bar lays them out, keeps a hand-made pile, filters, counts, and the builder has the same bar'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(8 * 60_000);

  seedCube('Abbey Griffin', 0, 1);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    // Bob watches: the AI passes alice every pack.
    await dealPod(alice, bob, stack.origin, 'watch');
    const page = alice.page;
    const pick = async (n: number): Promise<void> => {
      await expect(packCards(page).first()).toBeVisible({ timeout: PACK_TIMEOUT });
      await pickFromPack(page, 0);
      await expect(page.getByTestId('pool-count')).toHaveText(String(n), { timeout: PACK_TIMEOUT });
    };
    for (let n = 1; n <= 6; n++) await pick(n);

    /* ── a sort lays the piles out again ── */
    await expect(page.getByTestId('card-sort-mv'), 'mana value until she chooses').toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('card-sort-type').click();
    await expect(page.getByTestId('card-sort-type')).toHaveAttribute('aria-pressed', 'true');
    const types = await pileIds(page);
    expect(types.every((id) => ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'].includes(id)), `type piles: ${types.join(' ')}`).toBe(true);
    // The counts are the picks outside the sideboard, a type with none not drawn.
    const counted = await page.locator('[data-testid^="card-sort-count-"]').evaluateAll((els) => els.reduce((n, e) => n + Number(e.textContent!.trim()), 0));
    expect(counted, 'every pick is counted once').toBe(6);

    /* ── a hand-made pile: one card dragged onto the first pile, before its first card ── */
    await page.getByTestId('card-sort-pick').click();
    await expect(page.getByTestId('card-sort-pick')).toHaveAttribute('aria-pressed', 'true');
    const [only] = await pileIds(page);
    const order = await pileNames(page, only!);
    expect(order, 'one pile, in pick order').toHaveLength(6);
    const moved = order.at(-1)!;
    const saved = page.waitForResponse((r) => r.url().includes('/api/drafts/') && r.url().endsWith('/deck') && r.request().method() === 'PUT');
    await page
      .getByTestId(`pool-bucket-${only}`)
      .locator('.pool__tile')
      .last()
      .dragTo(page.getByTestId(`pool-bucket-${only}`).locator('.pool__tile').first(), { sourcePosition: { x: 12, y: 6 }, targetPosition: { x: 12, y: 6 } });
    await expect.poll(() => pileNames(page, only!), { message: 'the last pick now heads the pile' }).toEqual([moved, ...order.slice(0, -1)]);
    expect((await saved).status(), 'the arrangement is saved with the build').toBe(200);

    // A new pick lands at its sorted place (the end, in pick order); the moved card stays put.
    await pick(7);
    const grown = await pileNames(page, only!);
    expect(grown.slice(0, 6), 'the hand-made order stands').toEqual([moved, ...order.slice(0, -1)]);
    expect(grown).toHaveLength(7);

    /* ── a refresh opens on the same arrangement ── */
    await page.reload();
    await expect(page.getByTestId('card-sort-pick'), 'the sort came back with the build').toHaveAttribute('aria-pressed', 'true', { timeout: UI_TIMEOUT });
    await expect.poll(() => pileNames(page, only!), { message: 'and the hand-made pile', timeout: UI_TIMEOUT }).toEqual(grown);

    /* ── the colour filter hides the rest ── */
    const all = await page.locator('[data-testid="pool-main"] .pool__tile').count();
    for (const c of ['W', 'U', 'B', 'R', 'G', 'M', 'C']) {
      await page.getByTestId(`card-sort-color-${c}`).click();
      const shown = await page.locator('[data-testid="pool-main"] .pool__tile').count();
      await page.getByTestId(`card-sort-color-${c}`).click();
      expect(shown, `${c}: no more than every pick`).toBeLessThanOrEqual(all);
    }
    await expect(page.locator('[data-testid="pool-main"] .pool__tile'), 'nothing chosen shows every pick').toHaveCount(all);

    /* ── the builder draws the same bar ── */
    await draftUntilDone(page);
    await expect(page.getByTestId('deck-editor')).toBeVisible({ timeout: UI_TIMEOUT });
    for (const id of ['card-sort-type', 'card-sort-mv', 'card-sort-color', 'card-sort-pick', 'card-sort-color-W']) await expect(page.getByTestId(id), id).toBeVisible();
    await page.getByTestId('card-sort-pick').click();
    await expect(page.getByTestId('card-sort-pick')).toHaveAttribute('aria-pressed', 'true');
  } finally {
    // `stack.stop()` closes every `openFriend` context itself (`w72-pod.spec.ts`'s note).
    await stack.stop();
  }
});
