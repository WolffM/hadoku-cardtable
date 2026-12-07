/**
 * A server restart keeps what a seat set for itself. Two real browsers at a real Forge match, turn 1,
 * Alice's main phase: Alice turns on full control, and the server restarts as a deploy restarts it
 * (the edge stand-in stays up, the JVM is handed over and the next server adopts the match). Both
 * screens come back live, Alice plays a land and Bob sees it, so the rejoin has told Alice's screen
 * everything it tells a seat, and her full control is still on.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test
 * SKIPS and its title says why. Serves the prebuilt `apps/ui/dist`: rebuild before running.
 */

import { expect, test, type Page } from '@playwright/test';

import { clickHandCard, handCardNamed, makeTitled, serverLog } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { pressInMenu } from './play/phone.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const battlefieldLands = (page: Page, whose: 'mine' | 'theirs') =>
  page.locator(`.seat${whose === 'mine' ? '[data-viewer]' : ':not([data-viewer])'} [data-zone="battlefield"] [data-board-card]`);

forgeTest(titled('full control turned on before a server restart is still on after it'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const { alice, bob } = await startScenarioMatch(browser, stack, 'rt-restart-turn');
  for (const page of [alice.page, bob.page]) await expect(page.getByTestId('live-status'), 'live before the restart').toHaveCount(0, { timeout: 30_000 });
  await pressInMenu(alice.page, 'live-full-control');
  await expect(alice.page.getByTestId('live-full-control'), 'full control is on for alice').toHaveAttribute('aria-pressed', 'true');
  // The button shows the press as it is sent; the restart waits until the server has it.
  await expect
    .poll(() => serverLog(stack).some((r) => r.evt === 'full-control' && r.seat === 0 && r.on === true), { timeout: 10_000, message: "the server logged alice's full control on" })
    .toBe(true);

  await stack.restart();

  for (const [name, page] of [['alice', alice.page], ['bob', bob.page]] as const) {
    await expect(page.getByTestId('live-status'), `${name} is live again after the restart`).toHaveCount(0, { timeout: 30_000 });
  }
  const forest = await handCardNamed(alice.page, 'Forest');
  expect(forest, 'Alice still holds her Forest').toBeDefined();
  await clickHandCard(alice.page, forest!);
  await expect(battlefieldLands(alice.page, 'mine'), 'the Forest on her battlefield').toHaveCount(1, { timeout: 15_000 });
  await expect(battlefieldLands(bob.page, 'theirs'), "and on Bob's screen").toHaveCount(1, { timeout: 15_000 });

  await expect(alice.page.getByTestId('live-full-control'), "alice's full control after the restart").toHaveAttribute('aria-pressed', 'true');
});
