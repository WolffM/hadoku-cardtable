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

/** What the page draws at a point: the testid'd or classed element on top, for a message. */
async function onTop(page: Page, x: number, y: number): Promise<string> {
  return page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px!, py!);
    if (el === null) return 'nothing';
    const named = el.closest('[data-testid], [class]');
    return named === null ? el.tagName : `${named.tagName.toLowerCase()}${named.getAttribute('data-testid') ? `[${named.getAttribute('data-testid')}]` : ''}.${named.getAttribute('class') ?? ''}`;
  }, [x, y]);
}

/** Where `row` is drawn and can be pressed: its middle, or `dy` down from its top; the row itself must be on top there. */
async function pressPoint(page: Page, row: Locator, dy?: number): Promise<{ x: number; y: number }> {
  const b = (await row.boundingBox())!;
  const at = { x: b.x + b.width / 2, y: b.y + (dy ?? b.height / 2) };
  const hits = await row.evaluate((li, [x, y]) => li.contains(document.elementFromPoint(x!, y!)), [at.x, at.y]);
  expect(hits, `the row is drawn where it is pressed (on top there: ${await onTop(page, at.x, at.y)})`).toBe(true);
  return at;
}

/** A real drag of the column's last chip to the top of its first, past the slop, in steps; both in view at once, as a player sees them. */
async function dragLastToTop(page: Page): Promise<void> {
  const rows = column(page).locator(':scope > li');
  await rows.last().scrollIntoViewIfNeeded();
  const from = await pressPoint(page, rows.last());
  const to = await pressPoint(page, rows.first(), 4);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
  await page.waitForTimeout(100);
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
    const view = ol.closest('.prompt__body')!.getBoundingClientRect();
    return {
      sideways: prompt.scrollWidth - prompt.clientWidth,
      stacked: rows.every((r, i) => i === 0 || r.top >= rows[i - 1]!.bottom - 1),
      shown: rows.every((r) => r.top >= view.top - 1 && r.bottom <= view.bottom + 1),
    };
  });
  expect(sizes.sideways, 'the prompt never scrolls sideways').toBeLessThanOrEqual(0);
  expect(sizes.stacked, 'the chips are one column, top to bottom').toBe(true);
  expect(sizes.shown, 'both triggers show at once, neither scrolled out of the sheet').toBe(true);

  await bobHolds(bob.page);
  await dragLastToTop(alice.page);
  const chosen = [offered[1]!, offered[0]!];
  await expect.poll(() => chipNames(alice.page), { message: 'the dragged chip is first' }).toEqual(chosen);
  await expect(column(alice.page).locator(':scope > li').first()).toHaveAttribute('data-first');
  await alice.page.getByTestId('prompt-submit').click();

  for (const [who, page] of [['alice', alice.page], ['bob', bob.page]] as const) {
    await expect(topOfStack(page), `${who}: the chip alice put on top resolves first`).toHaveText(chosen[0]!, { timeout: 20_000 });
  }
});

// Forge's AI (`AiController.orderPlaySa`) resolves a draw before an ability it has no bucket for, so
// Phyrexian Arena's draw goes before Dark Confidant's reveal, the reverse of the order Forge offers.
forgeTest(titled('two different upkeep triggers: Auto stacks them as Forge’s AI would, Phyrexian Arena’s draw first'), async ({ browser, stack }) => {
  forgeTest.setTimeout(3 * 60_000);
  const { alice, bob } = await startScenarioMatch(browser, stack, 'two-triggers');
  await toTheOrder(alice.page, bob.page);
  expect(await chipNames(alice.page), 'Forge offers Dark Confidant first').toEqual(['Dark Confidant', 'Phyrexian Arena']);
  await bobHolds(bob.page);
  await alice.page.getByTestId('trigger-stack-auto').click();
  await expect(column(alice.page), 'Auto answers the order').toHaveCount(0);
  for (const [who, page] of [['alice', alice.page], ['bob', bob.page]] as const) {
    await expect(topOfStack(page), `${who}: the AI's order puts Phyrexian Arena on top`).toHaveText('Phyrexian Arena', { timeout: 20_000 });
  }
});
