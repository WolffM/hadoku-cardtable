/**
 * Alice's Clone entering as a copy of her Grizzly Bears, the opening the copy-mark specs share.
 */
import { expect, type Page } from '@playwright/test';

import { castCard, handCardNamed, ownNamed, passOverStack } from './board.ts';
import { confirmOpen, confirmYes } from './confirm.ts';
import { answerPrompt } from './prompts.ts';

const onBattlefield = (page: Page, id: number) => page.locator(`[data-zone="battlefield"] [data-board-card="${id}"]`);

/** The name a battlefield card is drawn with: a copy's is the card it copies. */
export const nameOf = (page: Page, id: number): Promise<string> =>
  onBattlefield(page, id).locator('.card__name').first().textContent().then((t) => (t ?? '').trim());

/** Find the Bears and Clone, cast Clone, say yes to the copy and pick the Bears; the ids once it is a Bears on the battlefield. */
export async function cloneTheBears(alice: Page, bob: Page): Promise<{ bears: number; clone: number }> {
  let bears: number | undefined;
  await expect.poll(async () => (bears = (await ownNamed(alice, 'Grizzly Bears'))[0]), { timeout: 30_000, message: 'the Bears are on alice’s battlefield' }).not.toBeUndefined();
  let clone: number | undefined;
  await expect.poll(async () => (clone = await handCardNamed(alice, 'Clone')), { timeout: 30_000, message: 'Clone is in alice’s hand' }).not.toBeUndefined();

  await castCard(alice, clone!);
  // Both pass until Clone resolves; alice says yes to the copy and picks the Bears (the one creature it may copy).
  const resolved = async () => (await onBattlefield(alice, clone!).count()) > 0 && (await alice.locator('[data-zone="stack"][data-count="0"]').count()) > 0;
  const deadline = Date.now() + 90_000;
  while (!(await resolved()) && Date.now() < deadline) {
    if (await confirmOpen(alice)) {
      await confirmYes(alice).click({ timeout: 1_000 }).catch(() => undefined);
      await alice.waitForTimeout(150);
      continue;
    }
    for (const p of [alice, bob]) await answerPrompt(p);
    for (const p of [alice, bob]) await passOverStack(p);
    await alice.waitForTimeout(60);
  }
  expect(await resolved(), 'Clone resolved onto alice’s battlefield').toBe(true);
  await expect.poll(() => nameOf(alice, clone!), { timeout: 10_000, message: 'the Clone entered as a copy of the Bears' }).toBe('Grizzly Bears');
  return { bears: bears!, clone: clone! };
}
