/**
 * thyeggman, 2026-11-29: *"When I float mana on an opponent's turn I'm not warned when I'll lose it."*
 * The mana-floating ask is the board's, on its own pass; every pass the server made for a seat (a phase
 * it skips, a window with nothing left to do, Auto Yield) went by without it. A pass that would end the
 * step with mana the step's end takes is now the seat's own, on either turn, in every step.
 *
 * Two real browsers. `float-their-end`: bob's own Main 2; alice's only land is Ghost Quarter, a real play
 * in bob's End step, which holds her there. She taps it for {C} instead, which leaves her nothing to do:
 * the window still holds, and Next Phase asks before the {C} goes. `float-their-kept`: the same turn with
 * {R} in alice's pool that stays until end of turn and nothing to do: bob's turn goes by with no window of
 * alice's held and no ask.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test, type Page } from '@playwright/test';

import { clickOnce, clickPermanent, enabledOk, isTapped, makeTitled, manaPool as pool, nextPhaseLive, ownNamed, says, serverLog } from './play/board.ts';
import { railAt, type RailAt } from './play/combat.ts';
import { forgeAvailability, startPlayStack, type PlayStack } from './play/harness.ts';
import { abilityChoices, chooseAbility } from './play/prompts.ts';
import { startScenarioMatch, type ScenarioMatch } from './play/scenario.ts';
import { manaAsk } from './mana-floating.ts';
import { PASS_WITH_MANA_GLOBAL } from './prefsLocal.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const at = async (page: Page): Promise<RailAt> => (await railAt(page)) ?? { phase: '', whose: '', turn: 0, live: false };
const heldAtTheirEnd = (a: RailAt): boolean => a.phase === 'END_OF_TURN' && a.whose === 'theirs' && a.live;
const atOwnMain = (a: RailAt): boolean => a.phase === 'MAIN1' && a.whose === 'yours' && a.turn === 2;

/** Alice's server rows from `from` on, as `evt kind/phase why rule`. */
const aliceRows = (stack: PlayStack, from: number): string[] =>
  serverLog(stack)
    .slice(from)
    .filter((r) => r.seat === 0 && /auto-passed|prompt-(withheld|forwarded)/.test(String(r.evt)))
    .map((r) => [r.evt, r.kind ?? r.phase, r.why, r.rule].filter((x) => x !== undefined).join(' '));

/** The match, with alice's page a player's: every e2e seat passes unasked (`passWithManaUnasked`). */
async function playersMatch(browser: Parameters<typeof startScenarioMatch>[0], stack: PlayStack, scenario: string): Promise<ScenarioMatch> {
  const m = await startScenarioMatch(browser, stack, scenario);
  await m.alice.page.evaluate((key) => delete (globalThis as Record<string, unknown>)[key], PASS_WITH_MANA_GLOBAL);
  await expect.poll(async () => `${(await at(m.alice.page)).whose}:${(await at(m.alice.page)).phase}`, { timeout: 60_000 }).toBe('theirs:MAIN2');
  return m;
}

/**
 * Bob passes his own Main 2; alice is never pressed for. Returns once alice holds a live bar in bob's
 * End step, or once the game has carried her to her own Main 1, and whether the End step held her.
 */
async function bobEndsHisTurn({ alice, bob }: ScenarioMatch, page = alice.page): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const now = await at(page);
    if (heldAtTheirEnd(now)) return true;
    if (atOwnMain(now)) return false;
    const line = await says(bob.page);
    if (/^Priority:/.test(line) && /Main phase, postcombat/i.test(line) && (await enabledOk(bob.page).count()) > 0) await clickOnce(bob.page, line, 'ok');
    await page.waitForTimeout(40);
  }
  return false;
}

test(titled("mana floated on the opponent's turn asks before the pass that ends the step takes it"), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const m = await playersMatch(browser, stack, 'float-their-end');
    const page = m.alice.page;
    const [quarter] = await ownNamed(page, 'Ghost Quarter');
    if (quarter === undefined) throw new Error('no Ghost Quarter on the viewer battlefield');
    expect(await bobEndsHisTurn(m), "Ghost Quarter holds alice's priority in bob's End step").toBe(true);

    const logFrom = serverLog(stack).length;
    expect(await clickPermanent(page, quarter, 10_000), 'Ghost Quarter is offered in the End step').toBe(true);
    // A land with an ability that makes no mana is asked in the list of abilities, its {C} among them.
    await expect.poll(() => abilityChoices(page), { timeout: 10_000, message: 'a click on Ghost Quarter asks which ability: its {C} is listed' }).toContainEqual(expect.stringMatching(/Add/));
    await chooseAbility(page, /Add/);
    await expect.poll(() => isTapped(page, quarter), { timeout: 10_000, message: 'Ghost Quarter tapped' }).toBe(true);
    await expect.poll(async () => (await pool(page)).C, { timeout: 10_000, message: 'its {C} floats' }).toBe(1);

    await expect(nextPhaseLive(page), 'with nothing left to do, the window still holds for the floating {C}').toBeVisible({ timeout: 10_000 });
    expect(heldAtTheirEnd(await at(page)), "still bob's End step").toBe(true);
    expect(aliceRows(stack, logFrom).filter((r) => r.startsWith('auto-passed')), 'nothing passed for alice').toEqual([]);
    await nextPhaseLive(page).click();
    const ask = manaAsk(page);
    await expect(ask, 'the pass that ends the step asks first').toBeVisible({ timeout: 10_000 });
    await ask.getByTestId('live-mana-pass').click();
    await expect.poll(async () => atOwnMain(await at(page)), { timeout: 30_000, message: 'Pass anyway passed: on to her own Main 1' }).toBe(true);
    expect((await pool(page)).C, 'and the step’s end took the {C}').toBe(0);
  } finally {
    await stack.stop();
  }
});

test(titled("mana that stays holds no window of the opponent's turn and never asks"), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const m = await playersMatch(browser, stack, 'float-their-kept');
    const page = m.alice.page;
    await expect.poll(async () => (await pool(page)).R, { timeout: 10_000, message: 'the {R} that stays until end of turn' }).toBe(1);
    const logFrom = serverLog(stack).length;
    expect(await bobEndsHisTurn(m), "nothing holds alice in bob's End step").toBe(false);
    expect(atOwnMain(await at(page)), "bob's turn went by to alice's own Main 1").toBe(true);
    await expect(manaAsk(page), 'no ask for mana that stays').toHaveCount(0);
    const rows = aliceRows(stack, logFrom);
    expect(rows.filter((r) => r.endsWith('mana-floating')), `no window held for it: [${rows.join(' | ')}]`).toEqual([]);
  } finally {
    await stack.stop();
  }
});
