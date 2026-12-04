/**
 * An attack Forge would refuse cannot be declared, against a real Forge match.
 *
 * The same class of rule as a menace block: Forge's `InputAttack` enables its OK whatever is
 * declared, and `PhaseHandler` checks the declaration only after the press
 * (`CombatUtil.validateAttackers`, `PhaseHandler.java:545-550`), asking again on a failure. The
 * bridge sends that validator's verdict on every bar (`refusal1`, `SeatGuiOffers.java`'s
 * `buttonOneRefusal`) with which rule it breaks (`refusalCause1`, `CombatRefusal.java`); Done
 * Attacking is drawn refused while it is set, and a press on it sends nothing and says the rule in
 * the seat's mistake bubble (#12053, 2026-12-04; no tooltip, the operator's ruling of 2026-10-27).
 *
 * Scenario `must-attack`: alice (seat 0) holds Juggernaut ("attacks each combat if able") and
 * Grizzly Bears; bob has no creature.
 *
 * - Nothing declared, then the Bears alone: Done Attacking is refused; a press says "That creature
 *   has to attack." and the window stays open.
 * - Juggernaut joins: enabled; Done; both attack, and bob takes 7.
 *
 * Every step prints one `[must-attack]` line.
 */

import { expect, test, type Page } from '@playwright/test';

import { boardCard, clickOnce, enabledOk, makeTitled, says } from './play/board.ts';
import { clickCombat, decisionOk, decisionOkRefused, ownBattlefieldCards, passToDeclareAttackers, pressRefusedOk } from './play/combat.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[must-attack] ${JSON.stringify({ step, data })}`);

/** The id of the viewer's own battlefield card of this name. */
async function ownNamed(page: Page, name: string): Promise<number> {
  const ids = await ownBattlefieldCards(page).evaluateAll(
    (els, want) => els.filter((e) => e.querySelector('.card__name')?.textContent?.trim() === want).map((e) => Number(e.getAttribute('data-board-card'))),
    name,
  );
  if (ids.length !== 1) throw new Error(`expected one ${name} on alice's battlefield, found ${ids.length}`);
  return ids[0]!;
}

/** The viewer's own life total, as their screen draws it. */
const ownLife = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const seat = Array.from(document.querySelectorAll('[data-testid="player"]')).find((s) => s.hasAttribute('data-viewer'));
    return seat?.querySelector('[data-testid="life"]')?.textContent?.trim() ?? null;
  });

/** Done Attacking refused: a press says which rule, and the declaration stays open. */
async function refused(page: Page, step: string): Promise<void> {
  try {
    await expect(decisionOk(page), `${step}: Done Attacking is drawn refused`).toHaveAttribute('aria-disabled', 'true', { timeout: 5_000 });
  } finally {
    log(step, { label: await decisionOk(page).textContent(), refused: await decisionOkRefused(page), says: await says(page) });
  }
  const said = await pressRefusedOk(page);
  log(`${step} press`, said);
  expect(said, 'a press says why').toEqual({ key: 'must-attack', line: 'That creature has to attack.' });
  await expect(decisionOk(page), `${step}: the declaration is still open`).toHaveText('Done Attacking');
  expect(await decisionOkRefused(page), `${step}: and still refused`).toBe(true);
}

forgeTest(titled('Juggernaut must attack: Done Attacking is refused and a press says why until Juggernaut is declared, then Forge takes the attack'), async ({ browser, stack, seat }) => {
  test.setTimeout(4 * 60_000);
  const seated = seat(await startScenarioMatch(browser, stack, 'must-attack'));
  const alice = seated.alice.page;
  const bob = seated.bob.page;
  await expect(ownBattlefieldCards(alice), 'alice holds Juggernaut and the Bears').toHaveCount(2);
  const juggernaut = await ownNamed(alice, 'Juggernaut');
  const bears = await ownNamed(alice, 'Grizzly Bears');
  await passToDeclareAttackers(alice);
  await expect(decisionOk(alice)).toHaveText('Done Attacking');

  await refused(alice, 'nothing declared');

  await clickCombat(boardCard(alice, bears));
  await expect(alice.locator(`[data-board-card="${bears}"]`), 'the Bears are declared').toHaveAttribute('data-attacking', 'true', { timeout: 10_000 });
  await refused(alice, 'bears only');

  await clickCombat(boardCard(alice, juggernaut));
  await expect(alice.locator(`[data-board-card="${juggernaut}"]`), 'Juggernaut is declared').toHaveAttribute('data-attacking', 'true', { timeout: 10_000 });
  await expect(decisionOk(alice), 'Juggernaut attacking: Done Attacking is on').not.toHaveAttribute('aria-disabled', 'true', { timeout: 5_000 });
  await expect(decisionOk(alice)).toBeEnabled();
  log('juggernaut declared', { refused: await decisionOkRefused(alice) });

  await decisionOk(alice).click();
  await expect
    .poll(
      async () => {
        const line = await says(alice);
        if (/^Priority:/.test(line) && (await enabledOk(alice).count()) > 0) await clickOnce(alice, line, 'ok');
        return ownLife(bob);
      },
      { timeout: 30_000, message: 'Juggernaut and the Bears deal bob 7' },
    )
    .toBe('13');
  log('declared', { bobLife: await ownLife(bob) });
});
