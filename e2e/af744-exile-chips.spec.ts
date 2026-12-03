/**
 * A player, 2026-12-03: "Cards that exile other cards and stay on the battlefield but don't care about what
 * they exiled don't need to have the overlay (e.g. Food Chain)". The overlay is the chips a permanent wears
 * for the cards it holds (`data-held`).
 *
 * Scenario `af744-exile-chips`: alice's Food Chain with a Hill Giant it exiled to pay its cost, Banisher Priest
 * holding bob's Serra Angel, and Oblivion Ring holding his Sol Ring. On both screens Food Chain wears no chip,
 * and Banisher Priest and Oblivion Ring each wear one, the same card on both.
 *
 * Every step prints one `[af744]` line. Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`);
 * without one this SKIPS and the title says why. Serves the prebuilt `apps/ui/dist` — rebuild before running.
 */
import { expect, test, type Page } from '@playwright/test';

import { makeTitled, ownNamed } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[af744] ${JSON.stringify({ step, data })}`);

/** The ids of the cards `page` draws as chips on permanent `keeper`. */
function heldOn(page: Page, keeper: number): Promise<string[]> {
  return page
    .locator(`[data-board-card="${keeper}"] [data-held]`)
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-held') ?? ''));
}

forgeTest(titled('Food Chain wears no chip for the creature its cost exiled; Banisher Priest and Oblivion Ring wear theirs, on both screens'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const { alice: a, bob: b } = await startScenarioMatch(browser, stack, 'af744-exile-chips');
  const alice = a.page;
  const bob = b.page;
  const keepers = await expect
    .poll(async () => [...(await ownNamed(alice, 'Food Chain')), ...(await ownNamed(alice, 'Banisher Priest')), ...(await ownNamed(alice, 'Oblivion Ring'))], {
      timeout: 30_000,
      message: 'Food Chain, Banisher Priest and Oblivion Ring are on alice’s battlefield',
    })
    .toHaveLength(3)
    .then(async () => [(await ownNamed(alice, 'Food Chain'))[0]!, (await ownNamed(alice, 'Banisher Priest'))[0]!, (await ownNamed(alice, 'Oblivion Ring'))[0]!]);
  const [foodChain, priest, ring] = keepers as [number, number, number];

  const seen = async () => {
    const out: Record<string, string[]> = {};
    for (const [who, page] of [['alice', alice], ['bob', bob]] as const) {
      out[`${who} Food Chain`] = await heldOn(page, foodChain);
      out[`${who} Banisher Priest`] = await heldOn(page, priest);
      out[`${who} Oblivion Ring`] = await heldOn(page, ring);
    }
    return out;
  };
  // One packet draws every chip: once Banisher Priest's is on both screens, the rest are too.
  await expect
    .poll(async () => [(await heldOn(alice, priest)).length, (await heldOn(bob, priest)).length], { timeout: 20_000, message: 'Banisher Priest’s chip on both screens' })
    .toEqual([1, 1]);
  const drawn = await seen();
  log('chips', drawn);
  expect(drawn['alice Food Chain'], 'alice: no chip on Food Chain').toEqual([]);
  expect(drawn['bob Food Chain'], 'bob: no chip on Food Chain').toEqual([]);
  for (const keeper of ['Banisher Priest', 'Oblivion Ring']) {
    expect(drawn[`alice ${keeper}`], `alice: one chip on ${keeper}`).toEqual([expect.stringMatching(/^\d+$/)]);
    expect(drawn[`bob ${keeper}`], `bob: the same chip on ${keeper}`).toEqual(drawn[`alice ${keeper}`]);
  }
});
