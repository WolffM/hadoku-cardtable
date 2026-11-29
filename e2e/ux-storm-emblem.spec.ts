/**
 * The operator, 2026-11-28, on Ral, Crackling Wit's emblem ("Instant and sorcery spells you cast have
 * storm"): *"cards in your hand that would get storm should show the storm keyword, and a storm count
 * should appear in the spot underneath the life bar whenever any card in hand benefits."*
 *
 * Against real Forge: `ux-storm-emblem.state` is alice's own main phase with Ral (loyalty 11), and
 * Lightning Bolt, Divination and Grizzly Bears in hand — no Storm card, so no storm count. She
 * activates Ral's emblem ability. The emblem's static gives the instants and sorceries she casts
 * storm on the stack (`AffectedZone$ Stack`), so nothing on her hand cards' own keywords changes:
 * the bridge asks Forge's own `Affected$` test of each held card as cast (`PlayBridge.java`'s
 * `onceCast`). Then the Bolt and the Divination wear a Storm tag naming Ral, the Bears does not, and
 * her seat's status zone carries the storm count (0: Ral's ability is no spell). Bob's screen shows
 * neither.
 *
 * `[ux-storm-emblem]` lines are the evidence. Needs a Forge build (`CARDTABLE_FORGE_JAR` +
 * `CARDTABLE_FORGE_RES`); without one this SKIPS and its title says why. Serves the prebuilt
 * `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { clickPermanent, handCardNamed, makeTitled, offeredCard, passOverStack, stackCount } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[ux-storm-emblem] ${JSON.stringify({ step, data })}`);

const OWN_STATUS = '.seat[data-viewer] [data-player-bar] > [data-seat-status]';
const stormOn = (page: Page) => page.locator(`${OWN_STATUS} [data-testid="storm-count"]`).evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-storm'))));
const anyStorm = (page: Page) => page.locator('[data-testid="storm-count"]').count();
const stormTag = (page: Page, id: number) => page.locator(`[data-zone="hand"][data-owner="you"] [data-board-card="${id}"] > .board-card__tags > [data-keyword="storm"]`);

async function held(page: Page, name: string): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => (id = await handCardNamed(page, name)), { timeout: 45_000, message: `${name} is in hand` }).not.toBeUndefined();
  return id!;
}

test(titled('under Ral’s emblem the instants and sorceries in hand wear storm and the storm count shows; a creature does not, and the opponent sees neither'), async ({ browser }, testInfo) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  let seated: Awaited<ReturnType<typeof startScenarioMatch>> | null = null;
  try {
    seated = await startScenarioMatch(browser, stack, 'ux-storm-emblem');
    const { alice, bob } = seated;
    const a = alice.page;
    const bolt = await held(a, 'Lightning Bolt');
    const divination = await held(a, 'Divination');
    const bears = await held(a, 'Grizzly Bears');

    const before = { bolt: await stormTag(a, bolt).count(), count: await anyStorm(a) };
    log('before the emblem', before);
    expect(before, 'no Storm card and no emblem: no storm tag and no count').toEqual({ bolt: 0, count: 0 });

    const ral = await offeredCard(a, 'Ral, Crackling Wit');
    expect(await clickPermanent(a, ral), 'Ral is offered').toBe(true);
    const emblem = a.locator('section[data-prompt="getAbilityToPlay"] [data-testid="prompt-choice"]').filter({ hasText: 'You get an emblem' });
    await expect(emblem, 'the emblem ability is among his abilities').toHaveCount(1, { timeout: 15_000 });
    await emblem.click();
    await expect
      .poll(
        async () => {
          for (const p of [a, bob.page]) await passOverStack(p);
          return `stack ${await stackCount(a)} | ${(await a.locator('[data-zone="hand"][data-owner="you"] [data-board-card]').count()) >= 6}`;
        },
        { timeout: 45_000, message: 'the emblem ability resolved: three cards drawn, the stack empty' },
      )
      .toBe('stack 0 | true');

    for (const [name, id] of [
      ['Lightning Bolt', bolt],
      ['Divination', divination],
    ] as const) {
      await expect(stormTag(a, id), `${name} wears a Storm tag`).toHaveCount(1, { timeout: 30_000 });
      const tip = await stormTag(a, id).getAttribute('data-tip');
      log(`${name} tag`, { tip });
      expect(tip, `${name}'s tag names the emblem's planeswalker`).toMatch(/^Storm\b.*Ral, Crackling Wit/);
    }
    expect(await stormTag(a, bears).count(), 'a creature wears none').toBe(0);
    await expect.poll(() => stormOn(a), { timeout: 15_000, message: 'the storm count in alice’s status zone' }).toEqual([0]);
    expect(await anyStorm(bob.page), 'bob never sees a storm count').toBe(0);
    expect(await bob.page.locator('[data-keyword="storm"]').count(), 'nor a storm tag on alice’s hand').toBe(0);
    log('after the emblem', { storm: await stormOn(a), bob: await anyStorm(bob.page) });
    await a.screenshot({ path: testInfo.outputPath('alice-storm-emblem.png') });
  } finally {
    await seated?.alice.context.close();
    await seated?.bob.context.close();
    await stack.stop();
  }
});
