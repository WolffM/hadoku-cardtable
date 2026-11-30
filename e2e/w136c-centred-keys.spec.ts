/**
 * The decision window opens centred across the board, and the board's key map on a real one.
 *
 * `w52-e-island`: alice's own Main 2, nothing to cast, so the decision box offers one answer, Next Phase.
 * A fresh browser has no remembered spot, so the box opens with its middle on the board's. Typed into the
 * room's chat, neither Space nor End Turn's key (`Ctrl+E`, Forge's own) does anything on the board; with
 * nothing focused, `Ctrl+E` presses End Turn and the game leaves Main 2.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test } from '@playwright/test';

import { boxOf, mainTwoMatch, phaseOf } from './mana-floating.ts';
import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** Long enough for a key the board took to have moved Forge off Main 2. */
const SETTLE_MS = 2_000;

test(titled('the decision opens centred; a key typed in chat is the chat’s, and Ctrl+E presses End Turn'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const page = await mainTwoMatch(browser, stack, 'w52-e-island');
    const decision = page.getByTestId('live-decision');
    await expect(decision.getByTestId('live-decision-ok'), 'one answer: Next Phase').toHaveText('Next Phase');

    // Centred across the board, at the height the column gives it.
    const board = await boxOf(page.locator('.live'));
    await expect
      .poll(async () => {
        const sheet = await boxOf(decision);
        return Math.round(Math.abs((sheet.left + sheet.right) / 2 - (board.left + board.right) / 2));
      }, { message: 'the box’s middle is the board’s' })
      .toBeLessThanOrEqual(2);
    await page.screenshot({ path: test.info().outputPath('centred.png') });

    // Typing in the room's chat: its keys are the chat's.
    const chat = page.getByPlaceholder('Send a message');
    await chat.click();
    await page.keyboard.press('Space');
    await page.keyboard.press('Control+e');
    await page.waitForTimeout(SETTLE_MS);
    expect(await phaseOf(page), 'nothing pressed from the chat').toBe('MAIN2');
    await expect(chat).toHaveValue(' ');

    // Nothing focused: Ctrl+E is End Turn's.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Control+e');
    await expect.poll(() => phaseOf(page), { timeout: 30_000, message: 'Ctrl+E ended the turn' }).not.toBe('MAIN2');
  } finally {
    await stack.stop();
  }
});
