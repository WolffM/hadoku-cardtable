/**
 * The phone's Command zone: a button on each seat's chip in the top band, after the library, drawn
 * while that zone holds a card. A real match against the AI, on a phone held upright, 360px wide:
 *
 *   - both chips draw graveyard, exile, library and the Command zone, and nothing leaves either chip;
 *   - your own button is ringed while Forge offers your commander, and opens the zone as a pile;
 *   - the commander is cast from that pile as a card is from a graveyard's, and the button goes
 *     with it.
 *
 * Scenario: `phone-command`. Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`);
 * without one the test SKIPS and its title says why. Serves the prebuilt `apps/ui/dist` — rebuild
 * before running.
 */
import { expect, test } from '@playwright/test';

import { clickHandCard, makeTitled, passOverStack, pressPaymentAuto, resizeWindow } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { chipOverflow, noSideways, PHONE } from './play/phone.ts';
import { startScenarioVsAi } from './play/scenario.ts';

test.use(PHONE);

const forge = forgeAvailability();
const titled = makeTitled(forge);

forgeTest(titled('360×800: the Command zone is a button on each chip; yours opens the zone and the commander is cast from it'), async ({ browser, stack }) => {
  test.setTimeout(5 * 60_000);
  const { alice } = await startScenarioVsAi(browser, stack, 'phone-command', {
    beforeKeep: async (f) => resizeWindow(f.page, { width: 360, height: 800 }),
  });
  const page = alice.page;
  const mine = page.locator('[data-testid="seat-chip-me"] [data-count="command"]');
  await expect(mine, 'your chip draws the Command zone').toBeVisible({ timeout: 30_000 });
  await expect(mine).toHaveAttribute('aria-label', 'command 1');

  for (const side of ['opp', 'me']) {
    const order = await page.locator(`[data-testid="seat-chip-${side}"] .seat-chip__zone`).evaluateAll((els) => els.map((el) => el.getAttribute('data-count')));
    expect.soft(order, `${side}: graveyard, exile, library, command`).toEqual(['graveyard', 'exile', 'library', 'command']);
  }
  const overflow = await chipOverflow(page);
  const widths = await page.locator('.seat-chip__zone').evaluateAll((els) => els.map((el) => `${el.getAttribute('data-count')}=${Math.round(el.getBoundingClientRect().width)}${el.scrollWidth > el.clientWidth ? ' spills' : ''}`));
  console.log(`[command] zones ${widths.join(' ')}; overflow ${JSON.stringify(overflow)}`);
  expect.soft(overflow, 'nothing leaves either chip').toEqual([]);
  expect.soft(widths.filter((w) => w.endsWith('spills')), 'no count spills its button').toEqual([]);
  const phases = (await page.locator('[data-testid="live-phases"]').boundingBox())!;
  expect.soft(phases.y + phases.height, 'the band stays at most 80px').toBeLessThanOrEqual(80);
  await expect(mine, 'ringed while Forge offers the commander').toHaveAttribute('data-can-act', 'true', { timeout: 30_000 });

  // Theirs opens too: a public zone.
  await page.locator('[data-testid="seat-chip-opp"] [data-count="command"]').tap();
  const pile = page.getByTestId('pile-view');
  await expect(pile).toHaveAttribute('data-zone-view', 'command');
  await expect(pile).toHaveAttribute('data-owner', 'them');
  await page.keyboard.press('Escape');
  await expect(pile).toBeHidden();

  // Yours: the commander, cast from the opened zone.
  await mine.tap();
  await expect(pile).toHaveAttribute('data-owner', 'you');
  const commander = pile.locator('[data-board-card]');
  await expect(commander).toHaveCount(1);
  await expect(commander.locator('.card__name')).toHaveText('Smokestack');
  const id = Number(await commander.getAttribute('data-board-card'));
  expect(await clickHandCard(page, id), 'the card view offers the cast, and it is pressed').toBe(true);
  await expect(pile, 'the opened zone gives way to the cast').toBeHidden();
  // Paid for, then let resolve: each poll presses whatever the cast is waiting on.
  const landed = page.locator('.seat[data-viewer] [data-zone="battlefield"] [data-board-card] .card__name', { hasText: 'Smokestack' });
  await expect
    .poll(
      async () => {
        if (!(await pressPaymentAuto(page))) await passOverStack(page).catch(() => undefined);
        return landed.count();
      },
      { timeout: 90_000, message: 'Smokestack is on your battlefield' },
    )
    .toBe(1);
  await expect(mine, 'an empty Command zone draws no button').toHaveCount(0);
  await expect(page.locator('[data-testid="seat-chip-me"] .seat-chip__zone')).toHaveCount(3);
  await noSideways(page);
});
