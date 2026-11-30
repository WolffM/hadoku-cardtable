/**
 * On a phone, the decision is the action bar's: a decision left alone dims the table around it, and Space
 * presses its one answer, as the desktop box does (`w131a-confirm-key.spec.ts`).
 *
 * `w52-e-island`: alice's own Main 2, nothing to cast, so the bar offers one answer, Next Phase.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test } from '@playwright/test';

import { mainTwoMatch, phaseOf } from './mana-floating.ts';
import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { PHONE } from './play/phone.ts';

test.use(PHONE);

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** `games/magic/ui/src/play/prompts/idle.ts`'s `IDLE_MS`. */
const IDLE_MS = 5_000;

test(titled('on a phone the bar’s lone answer dims the table when left alone, and Space presses it'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const page = await mainTwoMatch(browser, stack, 'w52-e-island');
    await expect(page.locator('html'), 'the portrait board').toHaveAttribute('data-layout', 'portrait');
    const bar = page.getByTestId('action-bar');
    const decision = bar.getByTestId('live-decision');
    await expect(decision.getByTestId('live-decision-ok'), 'one answer: Next Phase').toBeVisible();
    await expect(decision.locator('button:enabled')).toHaveCount(1);

    await expect.soft(decision, 'left alone, the decision is marked idle').toHaveAttribute('data-idle', '', { timeout: IDLE_MS + 5_000 });
    expect.soft(await decision.evaluate((el) => getComputedStyle(el).outlineStyle), 'the table is dimmed around the bar').toBe('solid');
    await page.screenshot({ path: test.info().outputPath('idle.png') });

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Space');
    await expect.poll(() => phaseOf(page), { timeout: 30_000, message: 'Space passed Main 2' }).not.toBe('MAIN2');
  } finally {
    await stack.stop();
  }
});
