/**
 * The operator, 2026-12-17: *"for artifacts with conditional costs, it should show the updated cost on
 * the card (similar to how updated mana costs are shown on cards in hand) eg: Tamiyo's logbook."*
 *
 * Tamiyo's Logbook: "{5}{U}, {T}: Draw a card. This ability costs {1} less to activate for each other
 * artifact you control."
 *
 *  1. With two other artifacts the Logbook on the battlefield wears {3}{U} in pips, marked cheaper,
 *     and its tip names the Logbook; the Ornithopters wear none. Bob's screen draws the same cost on
 *     it: a permanent's cost is public.
 *  2. With five other artifacts, tapped, it wears {U}.
 *  3. With no other artifact it wears nothing.
 *
 * In every case the cost is drawn inside the card's own box, on both screens, and a picture of the
 * Logbook is kept beside the run's videos (`<RUN_DIR>/videos/<spec>/logbook-<n>-<seat>.png`).
 *
 * Every step prints one `[w187c-ability-cost]` line.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one each test
 * SKIPS and its title says why. Serves the prebuilt `apps/ui/dist` — rebuild before running.
 */

import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type Browser, type Page } from '@playwright/test';

import { battlefieldNamed, holdsLiveWindow, makeTitled, ownNamed } from './play/board.ts';
import { specVideoSlug } from './play/browser.ts';
import { forgeAvailability, forgeTest, RUN_DIR, type ForgeFixtures, type PlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w187c-ability-cost] ${JSON.stringify({ step, data })}`);

const LOGBOOK = "Tamiyo's Logbook";

const cardOf = (owner: 'you' | 'them', id: number): string => `[data-zone="battlefield"][data-owner="${owner}"] [data-board-card="${id}"]`;
const costsOf = (owner: 'you' | 'them', id: number): string => `${cardOf(owner, id)} > .board-card__tags > .board-card__cost`;

interface CostDrawn {
  cost: string;
  change: string;
  tip: string;
  pips: string[];
}

/** Every changed ability cost a permanent wears, as drawn: its tokens, whether it is cheaper or dearer, its tip and its pips. */
function costsDrawn(page: Page, owner: 'you' | 'them', id: number): Promise<CostDrawn[]> {
  return page.locator(costsOf(owner, id)).evaluateAll((els) =>
    els.map((el) => ({
      cost: el.getAttribute('data-cost') ?? '',
      change: el.getAttribute('data-cost-change') ?? '',
      tip: el.getAttribute('data-tip') ?? '',
      pips: [...el.querySelectorAll('.pip[data-token]')].map((p) => p.getAttribute('data-token') ?? ''),
    })),
  );
}

/** How far each drawn cost reaches past its card's own box, in px: nothing over 1 is inside. */
async function overflow(page: Page, owner: 'you' | 'them', id: number): Promise<number> {
  const card = await page.locator(cardOf(owner, id)).boundingBox();
  if (card === null) throw new Error(`card ${id} is not drawn`);
  let worst = 0;
  for (const chip of await page.locator(costsOf(owner, id)).all()) {
    const box = await chip.boundingBox();
    if (box === null) throw new Error(`a cost of card ${id} is not drawn`);
    worst = Math.max(worst, card.x - box.x, card.y - box.y, box.x + box.width - (card.x + card.width), box.y + box.height - (card.y + card.height));
  }
  return worst;
}

/** The Logbook as each screen draws it, kept beside the run's videos. */
async function lookShot(pages: { alice: Page; bob: Page }, id: number, others: number): Promise<void> {
  const dir = resolve(RUN_DIR, 'videos', specVideoSlug());
  mkdirSync(dir, { recursive: true });
  for (const [seat, page, owner] of [['alice', pages.alice, 'you'], ['bob', pages.bob, 'them']] as const) {
    const path = resolve(dir, `logbook-${others}-${seat}.png`);
    await page.locator(cardOf(owner, id)).screenshot({ path });
    log('look shot', { others, seat, path });
  }
}

/** Start the scenario with `others` other artifacts and wait for alice to hold priority with the Logbook drawn on both screens. */
async function logbookWith(
  { browser, stack, seat }: { browser: Browser; stack: PlayStack; seat: ForgeFixtures['seat'] },
  others: 0 | 2 | 5,
): Promise<{ alice: Page; bob: Page; id: number }> {
  const seated = seat(await startScenarioMatch(browser, stack, `w187c-logbook-${others}`));
  const alice = seated.alice.page;
  const bob = seated.bob.page;
  const id = await battlefieldNamed(alice, 'you', LOGBOOK);
  expect(await battlefieldNamed(bob, 'them', LOGBOOK), 'both screens draw the same Logbook').toBe(id);
  await expect.poll(async () => (await ownNamed(alice, 'Ornithopter')).length, { timeout: 30_000, message: `${others} Ornithopters are out` }).toBe(others);
  await expect.poll(() => holdsLiveWindow(alice), { timeout: 45_000, message: 'alice holds priority' }).toBe(true);
  return { alice, bob, id };
}

/** Wait for the Logbook to wear exactly `cost` (cheaper, named for the Logbook, as pips, inside its card) on both screens. */
async function expectLogbookCost(pages: { alice: Page; bob: Page }, id: number, cost: string): Promise<void> {
  for (const [seat, page, owner] of [['alice', pages.alice, 'you'], ['bob', pages.bob, 'them']] as const) {
    let seen: CostDrawn[] = [];
    try {
      await expect
        .poll(async () => (seen = await costsDrawn(page, owner, id)).map((c) => c.cost), {
          timeout: 30_000,
          message: `${seat}'s screen: Tamiyo's Logbook shows what its ability costs now`,
        })
        .toEqual([cost]);
    } finally {
      log('logbook cost', { seat, id, seen });
    }
    expect(seen[0]!.pips, `${seat}'s screen: the cost is drawn as pips`).toEqual(cost.split(' '));
    expect(seen[0]!.change, `${seat}'s screen: it is marked cheaper`).toBe('less');
    expect(seen[0]!.tip, `${seat}'s screen: the tip names what changed it`).toMatch(/Tamiyo's Logbook/);
    const past = await overflow(page, owner, id);
    log('logbook cost box', { seat, id, past });
    expect(past, `${seat}'s screen: the cost is drawn inside the card`).toBeLessThanOrEqual(1);
  }
}

forgeTest(titled("Tamiyo's Logbook with two other artifacts shows {3}{U} on the permanent, on both screens"), async ({ browser, stack, seat }) => {
  test.setTimeout(2 * 60_000);
  const { alice, bob, id } = await logbookWith({ browser, stack, seat }, 2);
  await expectLogbookCost({ alice, bob }, id, '3 U');
  for (const thopter of await ownNamed(alice, 'Ornithopter')) {
    expect(await costsDrawn(alice, 'you', thopter), 'an Ornithopter wears no cost').toEqual([]);
  }
  await lookShot({ alice, bob }, id, 2);
});

forgeTest(titled("Tamiyo's Logbook, tapped, with five other artifacts shows {U} on the permanent, on both screens"), async ({ browser, stack, seat }) => {
  test.setTimeout(2 * 60_000);
  const { alice, bob, id } = await logbookWith({ browser, stack, seat }, 5);
  await expectLogbookCost({ alice, bob }, id, 'U');
  await lookShot({ alice, bob }, id, 5);
});

forgeTest(titled("Tamiyo's Logbook with no other artifact shows no cost on the permanent"), async ({ browser, stack, seat }) => {
  test.setTimeout(2 * 60_000);
  const { alice, bob, id } = await logbookWith({ browser, stack, seat }, 0);
  // The window is live and the board drawn: a cost that was coming would be here.
  await alice.waitForTimeout(1_500);
  const seen = { alice: await costsDrawn(alice, 'you', id), bob: await costsDrawn(bob, 'them', id) };
  log('logbook cost', { id, seen });
  expect(seen, 'a Logbook that costs what is printed wears no cost').toEqual({ alice: [], bob: [] });
  await lookShot({ alice, bob }, id, 0);
});
