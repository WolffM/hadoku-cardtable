/**
 * A decision's one answer from a key, and a decision left alone, on a real board.
 *
 * `w52-e-island`: alice's own Main 2, nothing to cast, so the decision box offers one answer, Next Phase.
 * Left untouched for `IDLE_MS` the box is marked idle and the table dims around it; the pointer moving wakes
 * it. Space then presses Next Phase (nothing focused, no pointer near it) and the game leaves Main 2.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test } from '@playwright/test';

import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { mainTwoMatch, phaseOf } from './mana-floating.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** `games/magic/ui/src/play/prompts/idle.ts`'s `IDLE_MS`. */
const IDLE_MS = 5_000;

test(titled('a decision left alone dims the table around it, and Space presses its one answer'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const page = await mainTwoMatch(browser, stack, 'w52-e-island');
    const decision = page.getByTestId('live-decision');
    await expect(decision.getByTestId('live-decision-ok'), 'one answer: Next Phase').toHaveText('Next Phase');
    await expect(decision.locator('.answers button:enabled')).toHaveCount(1);

    // Untouched: idle after IDLE_MS, and the box outlined in the dim.
    await expect(decision).toHaveAttribute('data-idle', '', { timeout: IDLE_MS + 5_000 });
    expect(await decision.evaluate((el) => getComputedStyle(el).outlineStyle), 'the table is dimmed around the box').toBe('solid');
    await page.screenshot({ path: test.info().outputPath('idle.png') });
    await page.mouse.move(10, 10);
    await expect(decision, 'the pointer wakes it').not.toHaveAttribute('data-idle');

    // Nothing focused: Space is the decision's.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Space');
    await expect.poll(() => phaseOf(page), { timeout: 30_000, message: 'Space passed Main 2' }).not.toBe('MAIN2');
  } finally {
    await stack.stop();
  }
});
