/**
 * The operator, 2026-10-14: *"can we have the 'end turn' do a bigger visual
 * pulse after ~10s of being 'active' (active meaning we decided the player
 * has nothing left to do)"*.
 *
 * Against real Forge: `nothing-left.state` is alice's own postcombat main
 * with nothing to decide, so End Turn carries its highlight (`data-highlight`,
 * w35 R5). Held unchanged for `END_TURN_NUDGE_MS` it escalates (`data-nudge`)
 * without moving the control box, a reduced-motion browser gets a still
 * emphasis instead, bob's screen never shows it, and pressing End Turn
 * clears it. The swell is the button's own animation and the glow its
 * `::after`'s, so neither draws on the main thread. Alice's screen waits out
 * the 10 s on a slowed CPU (`Emulation.setCPUThrottlingRate`) with Fast Mode
 * off, and her page clock times the wait from the highlight's landing.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without
 * one every test SKIPS and its title says why. Serves the prebuilt
 * `apps/ui/dist`.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';

import { makeTitled } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';
import { setPlayFastModeDefault } from './prefsLocal.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** The layout box (untransformed) of an element, so a scale never reads as a size change. */
const layoutBox = (el: Locator) =>
  el.evaluate((node) => {
    const h = node as HTMLElement;
    return { left: h.offsetLeft, top: h.offsetTop, width: h.offsetWidth, height: h.offsetHeight };
  });
const css = (el: Locator, property: string) => el.evaluate((node, p) => getComputedStyle(node).getPropertyValue(p), property);
const afterCss = (el: Locator, property: string) => el.evaluate((node, p) => getComputedStyle(node, '::after').getPropertyValue(p), property);

/** `LiveBoard.tsx`'s `END_TURN_NUDGE_MS`. */
const NUDGE_MS = 10_000;
/** How much slower than the claw alice's CPU runs while she waits. */
const THROTTLE = 6;

interface NudgeClock {
  highlight?: number;
  nudge?: number;
}

/** Fast Mode off, and End Turn's highlight and nudge stamped on the page's clock as each lands. */
async function clockTheNudge(page: Page): Promise<void> {
  await setPlayFastModeDefault(page.context(), false);
  await page.addInitScript(() => {
    const at: NudgeClock = {};
    (window as unknown as { __nudge: NudgeClock }).__nudge = at;
    new MutationObserver(() => {
      const button = document.querySelector('[data-testid="live-button-end-turn"]');
      if (button === null || !button.hasAttribute('data-highlight')) delete at.highlight;
      else at.highlight ??= performance.now();
      if (button?.hasAttribute('data-nudge')) at.nudge ??= performance.now();
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-highlight', 'data-nudge'] });
  });
}

forgeTest(titled('End Turn held highlighted with nothing left to do escalates to a bigger pulse, and pressing it clears it'), async ({ browser, stack }) => {
  test.setTimeout(3 * 60_000);
  const { alice, bob } = await startScenarioMatch(browser, stack, 'nothing-left', { beforeAlice: clockTheNudge });
  const endTurn = alice.page.getByTestId('live-button-end-turn');
  const buttons = alice.page.getByTestId('live-buttons');
  await expect(endTurn, 'End Turn is pressable').toBeEnabled({ timeout: 30_000 });
  await expect(endTurn, 'and highlighted: nothing left to decide').toHaveAttribute('data-highlight', '', { timeout: 30_000 });
  const highlightedAt = Date.now();
  expect(await endTurn.getAttribute('data-nudge'), 'no nudge the moment the highlight lands').toBeNull();
  const barBefore = await layoutBox(buttons);
  const buttonBefore = await layoutBox(endTurn);

  const cdp = await alice.context.newCDPSession(alice.page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  try {
    await expect(endTurn, 'the held highlight escalates').toHaveAttribute('data-nudge', '', { timeout: 30_000 });
    const clock = await alice.page.evaluate(() => (window as unknown as { __nudge: NudgeClock }).__nudge);
    console.log(`[et] nudge after ${Date.now() - highlightedAt} ms of observed highlight; page clock ${clock.highlight} → ${clock.nudge}`);
    expect(clock.highlight, 'the page saw the highlight land').toBeDefined();
    expect(clock.nudge! - clock.highlight!, `not before ${NUDGE_MS} ms of highlight, on a ${THROTTLE}× slower CPU`).toBeGreaterThanOrEqual(NUDGE_MS);
    expect(await css(endTurn, 'animation-name'), 'the bigger pulse runs').toBe('live-end-turn-nudge');
    expect(await afterCss(endTurn, 'animation-name'), 'its glow breathes on the button’s ::after').toBe('live-end-turn-glow');
    expect(await css(endTurn, 'filter'), 'and the button itself draws no filter').toBe('none');
    expect(await layoutBox(buttons), 'the control box keeps its place and size').toEqual(barBefore);
    expect(await layoutBox(endTurn), 'and so does the button’s own layout box').toEqual(buttonBefore);
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
  await expect(bob.page.getByTestId('live-button-end-turn'), 'never on the other seat’s screen').not.toHaveAttribute('data-nudge', '');

  await alice.page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await css(endTurn, 'animation-name'), 'reduced motion: nothing moves').toBe('none');
  expect(await afterCss(endTurn, 'animation-name'), 'reduced motion: the glow is still').toBe('none');
  expect(await afterCss(endTurn, 'box-shadow'), 'reduced motion: a still glow instead').not.toBe('none');
  expect(await afterCss(endTurn, 'opacity'), 'and it shows').toBe('1');
  await alice.page.emulateMedia({ reducedMotion: 'no-preference' });

  await endTurn.click();
  await expect(endTurn, 'pressing End Turn clears the nudge').not.toHaveAttribute('data-nudge', '', { timeout: 15_000 });
  await expect(endTurn, 'and the highlight').not.toHaveAttribute('data-highlight', '');
  console.log(`[et] after press: label=${await endTurn.textContent()} nudge=${await endTurn.getAttribute('data-nudge')}`);
});
