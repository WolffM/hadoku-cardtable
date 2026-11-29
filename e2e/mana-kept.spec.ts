/**
 * The operator, 2026-11-28: the mana-floating ask fired for mana that was not about to be lost, mana a card
 * says stays as steps and phases end. The ask now counts only what the step's end would take, by Forge's
 * own rules for emptying the pool (the bridge's `manaLostAtStepEnd`, the bar's `manaLost`).
 *
 * `mana-kept`: alice's own Main 2 with Omnath, Locus of Mana (green stays), a Forest, an Island, and {R}
 * that stays until end of turn. Her pool already holds that {R}. She taps the Island and presses Next
 * Phase: the blue would be lost, so the pass asks, and Untap takes the tap back. She taps the Forest and
 * presses Next Phase: red and green both stay, so the pass goes through unasked, and the green is still in
 * her pool once the step has ended.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test } from '@playwright/test';

import { isTapped, makeTitled, manaPool as pool, nextPhaseLive, ownNamed } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { mainTwoMatch, manaAsk, phaseOf, tapForMana } from './mana-floating.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

test(titled('mana a card keeps never asks: only the blue the step would take holds the pass'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const page = await mainTwoMatch(browser, stack, 'mana-kept');
    const [forest] = await ownNamed(page, 'Forest');
    const [island] = await ownNamed(page, 'Island');
    if (forest === undefined || island === undefined) throw new Error('no Forest or Island on the viewer battlefield');
    await expect.poll(async () => (await pool(page)).R, { timeout: 10_000, message: 'the {R} that stays until end of turn' }).toBe(1);

    await tapForMana(page, island, 'U');
    await nextPhaseLive(page).click();
    const ask = manaAsk(page);
    await expect(ask, 'the blue would be lost: the pass asks').toBeVisible({ timeout: 10_000 });
    await ask.getByTestId('live-mana-untap').click();
    await expect(ask).toHaveCount(0);
    await expect.poll(() => isTapped(page, island), { timeout: 10_000, message: 'Untap untapped the Island' }).toBe(false);
    await expect.poll(async () => (await pool(page)).U, { timeout: 10_000, message: 'Untap took the blue back' }).toBe(0);
    expect((await pool(page)).R, 'and left the red').toBe(1);
    expect(await phaseOf(page), 'Untap did not pass: still Main 2').toBe('MAIN2');

    await tapForMana(page, forest, 'G');
    await nextPhaseLive(page).click();
    await expect.poll(() => phaseOf(page), { timeout: 30_000, message: 'red and green stay: the pass went through unasked' }).not.toBe('MAIN2');
    await expect(ask, 'no ask for mana that stays').toHaveCount(0);
    expect((await pool(page)).G, 'Omnath kept the green through the step’s end').toBe(1);
  } finally {
    await stack.stop();
  }
});
