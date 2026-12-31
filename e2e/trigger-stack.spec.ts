/**
 * Against real Forge. The operator, 2026-12-30: *"when multiple triggers happen at the same time, the
 * active player should be able to stack them … it should behave somewhat like how scry works where
 * you can drag things around to choose the order, but instead of left/right it should be stacking
 * them top/bottom … there should also be a way to defer and let it auto stack."*
 *
 * `two-triggers`: alice's upkeep, with Dark Confidant and Phyrexian Arena — two different upkeep
 * triggers, so Forge asks her their order and the server lets it through (`stop-policy.ts`'s
 * `orderSimultaneous: 'distinct'`). Her prompt is one column of ability chips; the chip dragged to
 * the top is the one the board's stack puts on top (`data-placed-next`), on both screens. Bob takes
 * Full Control while the prompt is open so that he holds priority over both triggers and the stack
 * can be read before it resolves.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS
 * and its title says why.
 */

import { expect, type Locator, type Page } from '@playwright/test';

import { enabledOk, makeTitled } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { pressInMenu } from './play/phone.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const column = (page: Page): Locator => page.getByTestId('trigger-stack');
const chipNames = (page: Page): Promise<string[]> =>
  column(page)
    .locator(':scope > li .placed__chip-name')
    .evaluateAll((els) => els.map((e) => e.textContent ?? ''));
/** The source named on the stack's top chip, the one Forge resolves next. */
const topOfStack = (page: Page): Locator => page.locator('[data-placed-next]:not([data-placed-leaving]) .placed__chip-name');

/** Press either seat's OK until alice is asked the order of her two upkeep triggers. */
async function toTheOrder(alice: Page, bob: Page): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && (await column(alice).count()) === 0) {
    for (const page of [bob, alice]) {
      const ok = enabledOk(page);
      if ((await ok.count()) > 0) await ok.click({ timeout: 1_000 }).catch(() => undefined);
    }
    await alice.waitForTimeout(100);
  }
  await expect(column(alice), 'alice is asked the order of her two upkeep triggers, as the trigger stack').toBeVisible({ timeout: 5_000 });
}

/** Bob holds priority from here on, so the triggers stay on the stack to be read. */
async function bobHolds(bob: Page): Promise<void> {
  await pressInMenu(bob, 'live-full-control');
  await expect(bob.getByTestId('live-full-control')).toHaveAttribute('aria-pressed', 'true');
}

/** A real drag of the column's last chip to above its first, past the slop, in steps. */
async function dragLastToTop(page: Page): Promise<void> {
  const rows = column(page).locator(':scope > li');
  const from = (await rows.last().boundingBox())!;
  const to = (await rows.first().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    const y = from.y + from.height / 2 + ((to.y + 4 - (from.y + from.height / 2)) * i) / 12;
    await page.mouse.move(from.x + from.width / 2, y);
  }
  await page.mouse.up();
}

forgeTest(titled('two different upkeep triggers: the chip dragged to the top of the column is the top of the stack, on both screens'), async ({ browser, stack }) => {
  forgeTest.setTimeout(3 * 60_000);
  const { alice, bob } = await startScenarioMatch(browser, stack, 'two-triggers');
  await toTheOrder(alice.page, bob.page);

  const offered = await chipNames(alice.page);
  expect([...offered].sort(), 'one chip per trigger, named by its source').toEqual(['Dark Confidant', 'Phyrexian Arena']);
  const sizes = await column(alice.page).evaluate((ol) => {
    const prompt = ol.closest('[data-testid="live-prompt"]')!;
    const rows = [...ol.querySelectorAll(':scope > li')].map((li) => li.getBoundingClientRect());
    return { sideways: prompt.scrollWidth - prompt.clientWidth, stacked: rows.every((r, i) => i === 0 || r.top >= rows[i - 1]!.bottom - 1) };
  });
  expect(sizes.sideways, 'the prompt never scrolls sideways').toBeLessThanOrEqual(0);
  expect(sizes.stacked, 'the chips are one column, top to bottom').toBe(true);

  await bobHolds(bob.page);
  await dragLastToTop(alice.page);
  const chosen = [offered[1]!, offered[0]!];
  await expect.poll(() => chipNames(alice.page), { message: 'the dragged chip is first' }).toEqual(chosen);
  await expect(column(alice.page).locator(':scope > li').first()).toHaveAttribute('data-first', '');
  await alice.page.getByTestId('prompt-submit').click();

  for (const [who, page] of [['alice', alice.page], ['bob', bob.page]] as const) {
    await expect(topOfStack(page), `${who}: the chip alice put on top resolves first`).toHaveText(chosen[0]!, { timeout: 20_000 });
  }
});

forgeTest(titled('two different upkeep triggers: Auto stacks them in Forge’s own order'), async ({ browser, stack }) => {
  forgeTest.setTimeout(3 * 60_000);
  const { alice, bob } = await startScenarioMatch(browser, stack, 'two-triggers');
  await toTheOrder(alice.page, bob.page);
  const offered = await chipNames(alice.page);
  await bobHolds(bob.page);
  await alice.page.getByTestId('trigger-stack-auto').click();
  await expect(column(alice.page), 'Auto answers the order').toHaveCount(0);
  await expect(topOfStack(alice.page), 'the first chip Forge offered resolves first').toHaveText(offered[0]!, { timeout: 20_000 });
});
