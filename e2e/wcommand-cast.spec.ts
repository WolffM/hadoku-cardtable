/**
 * A commander is offered in its command zone and cast from it, on a wide table: the zone at the end
 * of the hand row wears the offer's ring while Forge offers the commander, and a click on the card
 * casts it. Scenario: `phone-command` (the phone's own check of the same zone is
 * `wphone-command.phone.spec.ts`).
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist` — rebuild before running.
 */
import { expect, test } from '@playwright/test';

import { makeTitled, passOverStack, pressPaymentAuto } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioVsAi } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

forgeTest(titled('a commander in its command zone is offered there, and a click casts it'), async ({ browser, stack }) => {
  test.setTimeout(5 * 60_000);
  const { alice } = await startScenarioVsAi(browser, stack, 'phone-command');
  const page = alice.page;
  const zone = page.locator('.seat[data-viewer] > .zone--command');
  const commander = zone.locator('[data-board-card]');
  await expect(commander.locator('.card__name')).toHaveText('Smokestack');
  await expect(commander, 'Forge offers the commander').toHaveAttribute('data-can-act', 'true', { timeout: 30_000 });
  await commander.click();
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
  await expect(zone, 'an empty command zone is not drawn').toHaveCount(0);
});
