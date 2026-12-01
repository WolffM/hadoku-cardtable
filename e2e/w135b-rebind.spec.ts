/**
 * The board's keys, chosen in the settings, on a real board (wave 135 B2).
 *
 * `w52-e-island`: alice's own Main 2, nothing to cast, so the decision box offers one answer, Next Phase.
 * In the settings' Gameplay tab, Confirm answers to Space and Enter; she presses its row and then K, and
 * Confirm answers to K alone. With nothing focused, Space and Enter then leave the game on Main 2, and K
 * presses Next Phase.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test } from '@playwright/test';

import { mainTwoMatch, phaseOf } from './mana-floating.ts';
import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { closeSettings, openSettings } from './play/w32.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** Long enough for a key the board took to have moved Forge off Main 2. */
const SETTLE_MS = 2_000;

test(titled('Confirm given K in the settings: Space and Enter no longer press the lone answer, and K does'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const page = await mainTwoMatch(browser, stack, 'w52-e-island');
    const decision = page.getByTestId('live-decision');
    await expect(decision.getByTestId('live-decision-ok'), 'one answer: Next Phase').toHaveText('Next Phase');
    await expect(decision.locator('.answers button:enabled')).toHaveCount(1);

    // The settings' Keys rows: Confirm's row pressed, then K.
    await openSettings(page, 'Gameplay');
    const confirm = page.getByTestId('settings-key-confirm');
    await expect(confirm, 'Confirm answers to Space and Enter').toHaveText('Space · Enter');
    await confirm.click();
    await expect(confirm, 'the row waits for a key').toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('k');
    await expect(confirm, 'Confirm answers to K alone').toHaveText('K');
    await page.screenshot({ path: test.info().outputPath('keys.png') });
    await closeSettings(page);

    // Nothing focused: the old keys are nobody's on the board now.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(SETTLE_MS);
    expect(await phaseOf(page), 'Space and Enter no longer confirm').toBe('MAIN2');
    await expect(decision.getByTestId('live-decision-ok'), 'the answer is still waiting').toHaveText('Next Phase');

    // The new key presses the one answer.
    await page.keyboard.press('k');
    await expect.poll(() => phaseOf(page), { timeout: 30_000, message: 'K passed Main 2' }).not.toBe('MAIN2');
  } finally {
    await stack.stop();
  }
});
