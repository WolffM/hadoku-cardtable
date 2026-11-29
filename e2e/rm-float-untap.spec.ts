/**
 * Mana abilities are played with priority or inside a payment (CR 605.3a), never in the middle of a
 * resolution. thyeggman, 2026-11-29, under Frantic Search's "untap up to three lands": *"can't tap
 * lands while a spell is resolving"* — the choice offered the tapped lands and turned away the
 * untapped ones he pressed to tap (match m-f07f007d1e45). The legal line is to tap them while the spell
 * waits on the stack: that mana stays in the pool through the resolution, to the end of the step.
 *
 * `rm-float-untap.state`: alice, under full control in her own Main 1, casts Cloud of Faeries (its cast, not its
 * Cycling) paying by taps on her two Islands, taps both Mountains for {R}{R} while it is on the stack, and passes. Its
 * "untap up to two lands" choice offers her tapped lands; she picks the Mountains. They untap, and the
 * {R}{R} is still hers.
 */
import { expect, test } from '@playwright/test';

import { clickHandCard, clickPermanent, clickTarget, handCardNamed, isTapped, makeTitled, manaPool, ownNamed, passOverStack, says, selectionOpen, stackCount } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { phaseOf, tapForMana } from './mana-floating.ts';
import { startScenarioMatch, type ScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

test(titled('lands tapped for mana in answer to your own spell are untapped by it, and their mana is still in the pool'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  let seated: ScenarioMatch | null = null;
  try {
    seated = await startScenarioMatch(browser, stack, 'rm-float-untap');
    const { alice, bob } = seated;
    const page = alice.page;
    await expect.poll(() => phaseOf(page), { timeout: 30_000 }).toBe('MAIN1');
    await page.getByTestId('live-full-control').click();
    await expect(page.getByTestId('live-full-control'), 'full control is on').toHaveAttribute('aria-pressed', 'true');
    const islands = await ownNamed(page, 'Island');
    const mountains = await ownNamed(page, 'Mountain');
    expect(islands, 'two Islands').toHaveLength(2);
    expect(mountains, 'two Mountains').toHaveLength(2);

    const cloud = await handCardNamed(page, 'Cloud of Faeries');
    if (cloud === undefined) throw new Error('no Cloud of Faeries in alice’s hand');
    expect(await clickHandCard(page, cloud), 'Cloud of Faeries lifted out of alice’s hand').toBe(true);
    // Its Cycling makes the press a choice of two abilities: the cast is the one that makes a Creature.
    const cast = page.locator('section[data-prompt="getAbilityToPlay"] [data-testid="prompt-choice"]').filter({ hasText: 'Creature' });
    await expect(cast, 'the cast is offered beside Cycling').toBeVisible({ timeout: 15_000 });
    await cast.click();
    for (const island of islands) {
      if ((await stackCount(page)) > 0) break;
      expect(await clickPermanent(page, island, 15_000), `Island ${island} taps for Cloud of Faeries’ payment`).toBe(true);
    }
    await expect.poll(() => stackCount(page), { timeout: 15_000, message: 'Cloud of Faeries is on the stack' }).toBe(1);
    for (const mountain of mountains) expect(await isTapped(page, mountain), 'the Islands paid; the Mountains are untapped').toBe(false);

    for (const mountain of mountains) await tapForMana(page, mountain, 'R');
    expect((await manaPool(page)).R, '{R}{R} floats while Cloud of Faeries waits on the stack').toBe(2);

    // Cloud of Faeries, then its trigger: two windows that read alike ("Stack: 1 to Resolve"), each passed in turn.
    const deadline = Date.now() + 60_000;
    while (!(await selectionOpen(page))) {
      if (Date.now() > deadline) throw new Error(`the untap choice never opened — says "${await says(page)}"`);
      for (const p of [page, bob.page]) if (!(await selectionOpen(page))) await passOverStack(p);
      await page.waitForTimeout(100);
    }
    for (const mountain of mountains) expect(await clickTarget(page, mountain), `the untap choice offers tapped Mountain ${mountain}`).toBe(true);
    // Two picks fill "up to two": the choice answers itself, and an OK pressed after it would pass Main 1 and take the pool.
    await expect.poll(() => selectionOpen(page), { timeout: 15_000, message: 'the untap choice closes' }).toBe(false);
    for (const mountain of mountains) await expect.poll(() => isTapped(page, mountain), { timeout: 10_000, message: `Mountain ${mountain} untapped` }).toBe(false);
    expect((await manaPool(page)).R, 'the {R}{R} tapped in answer to the spell is still in the pool').toBe(2);
    expect(await phaseOf(page), 'still alice’s Main 1').toBe('MAIN1');
    console.log(`[rm-float-untap] pool=${JSON.stringify(await manaPool(page))} islands tapped=${await Promise.all(islands.map((i) => isTapped(page, i)))}`);
  } finally {
    await seated?.alice.context.close();
    await seated?.bob.context.close();
    await stack.stop();
  }
});
