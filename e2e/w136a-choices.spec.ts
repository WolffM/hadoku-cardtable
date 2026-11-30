/**
 * Against real Forge. Draft Major #1, two asks about choices the board did not show:
 *
 *  - "Lands with non-mana abilities always show their choices." A click on a land whose other ability
 *    it could not pay was a question with one answer, so the land tapped for mana with nothing shown, and
 *    a land's press ring drew its mana alone. `w136a-land-choices`: alice's Castle Locthwain (one mana
 *    ability) and Raging Ravine (R or G), with only each other for mana. A click on either opens its ring
 *    with the other ability greyed beside the mana, and the land taps only for the disc she picks.
 *  - Season of Loss: "can't stop under 5 paw prints. Modes come as 3 separate questions with no budget
 *    shown." `w136a-season`: alice casts it with two creatures out. One question shows the five
 *    pawprints and each mode's cost; she picks one sacrifice, and that is all it does.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and its
 * title says why.
 */

import { expect, test, type Page } from '@playwright/test';

import { boardCard, clickHandCard, enabledOk, handCardNamed, isTapped, makeTitled, manaPool as pool, ownNamed, pressOffered, selectionOpen } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { answerPrompt } from './play/prompts.ts';
import { startScenarioMatch } from './play/scenario.ts';
import { expectRingOn, pressPoint, ring, ringOption, ringOptions } from './mana-ring.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const genericBox = (page: Page) => page.locator('[data-testid="live-prompt"], [data-testid="live-confirm"]');
const chips = (page: Page) => ring(page).getByTestId('mana-ring-chip');

test(titled('a land shows every choice: its ability it cannot pay is greyed on the ring, and the land taps only for the disc picked'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice } = await startScenarioMatch(browser, stack, 'w136a-land-choices');
    const page = alice.page;
    const [castle] = await ownNamed(page, 'Castle Locthwain');
    const [ravine] = await ownNamed(page, 'Raging Ravine');
    if (castle === undefined || ravine === undefined) throw new Error('the scenario board is not drawn');
    await expect.poll(() => boardCard(page, castle).evaluate((e) => e.hasAttribute('data-selectable')), { timeout: 45_000, message: 'the castle is offered at alice’s priority' }).toBe(true);

    // Castle Locthwain: one mana ability, so a click used to tap it with nothing shown.
    const onCastle = await pressPoint(page, castle);
    await page.mouse.click(onCastle.x, onCastle.y);
    await expectRingOn(page, onCastle, 'Castle Locthwain');
    await expect(ringOptions(page), 'its {B}').toHaveCount(1);
    await expect(ringOption(page, 'B')).toBeVisible();
    await expect(chips(page), 'and its draw').toHaveCount(1);
    await expect(chips(page).first(), 'greyed: two lands cannot pay it').toHaveAttribute('data-dim', '');
    await expect(chips(page).first()).toHaveAttribute('title', /Draw a card/);
    await expect(genericBox(page), 'no generic decision box').toHaveCount(0);
    // Clicked as a player clicks it: a greyed chip is aria-disabled, which Playwright otherwise waits out.
    await chips(page).first().click({ force: true });
    await page.waitForTimeout(500);
    await expect(ring(page), 'a greyed ability is no pick: the ring stays').toHaveCount(1);
    expect(await isTapped(page, castle), 'and nothing tapped the castle').toBe(false);
    await ringOption(page, 'B').click();
    await expect(ring(page), 'the ring closed').toHaveCount(0);
    await expect.poll(async () => (await pool(page)).B, { timeout: 10_000, message: 'the castle added {B}' }).toBe(1);
    expect(await isTapped(page, castle)).toBe(true);

    // Raging Ravine: R or G, and its animation greyed beside them.
    const onRavine = await pressPoint(page, ravine);
    await page.mouse.click(onRavine.x, onRavine.y);
    await expectRingOn(page, onRavine, 'Raging Ravine');
    await expect(ringOptions(page), 'R and G').toHaveCount(2);
    await expect(chips(page), 'and its animation').toHaveCount(1);
    await expect(chips(page).first()).toHaveAttribute('data-dim', '');
    await expect(chips(page).first()).toHaveAttribute('title', /becomes a 3\/3/);
    await ringOption(page, 'G').click();
    await expect(ring(page), 'the ring closed').toHaveCount(0);
    await expect.poll(async () => (await pool(page)).G, { timeout: 10_000, message: 'the ravine added {G}' }).toBe(1);
    await expect(genericBox(page), 'no generic decision box').toHaveCount(0);
  } finally {
    await stack.stop();
  }
});

test(titled('Season of Loss: one question with the five pawprints, and one sacrifice is all it does'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice } = await startScenarioMatch(browser, stack, 'w136a-season');
    const page = alice.page;
    const creatures = async () => [...(await ownNamed(page, 'Grizzly Bears')), ...(await ownNamed(page, 'Savannah Lions'))];
    await expect.poll(async () => (await creatures()).length, { timeout: 45_000, message: 'alice’s two creatures are out' }).toBe(2);
    const season = await handCardNamed(page, 'Season of Loss');
    if (season === undefined) throw new Error('no Season of Loss in hand');
    await expect.poll(() => boardCard(page, season).evaluate((e) => e.hasAttribute('data-selectable')), { timeout: 45_000, message: 'the Season is offered' }).toBe(true);
    expect(await clickHandCard(page, season), 'alice casts the Season').toBe(true);

    const modes = page.getByTestId('prompt-modes');
    await expect(modes, 'one question for every mode').toBeVisible({ timeout: 30_000 });
    const sheet = page.getByTestId('live-prompt');
    const callId = await sheet.getAttribute('data-call-id');
    const budget = page.getByTestId('prompt-paw-budget');
    await expect(budget.locator('.ms-paw'), 'five pawprints to spend').toHaveCount(5);
    await expect(budget.locator('[data-lit]'), 'none spent').toHaveCount(0);
    const rows = modes.getByTestId('prompt-mode');
    expect(await rows.evaluateAll((els) => els.map((e) => e.querySelectorAll('.ms-paw').length)), 'each mode’s cost').toEqual([1, 2, 3]);
    await rows.nth(0).getByTestId('prompt-mode-more').click();
    await expect(budget.locator('[data-lit]'), 'one spent').toHaveCount(1);
    await sheet.getByTestId('prompt-submit').click();

    // Alice sacrifices one of her two; nothing more is asked of the Season.
    let modeQuestions = 1;
    const asked = new Set<string>();
    await expect
      .poll(
        async () => {
          const open = (await sheet.count()) > 0 ? await sheet.getAttribute('data-call-id').catch(() => null) : null;
          if (open !== null && open !== callId && !asked.has(open)) {
            asked.add(open);
            if (/Choose a mode/.test((await sheet.textContent()) ?? '')) modeQuestions += 1;
            await answerPrompt(page).catch(() => null);
          }
          const left = await creatures();
          if (left.length === 2 && (await selectionOpen(page))) await pressOffered(boardCard(page, left[0]!));
          if (left.length === 2) await enabledOk(page).click({ timeout: 500 }).catch(() => undefined);
          return left.length === 1 && (await handCardNamed(page, 'Season of Loss')) === undefined;
        },
        { timeout: 45_000, intervals: [250], message: 'the Season resolved with one sacrifice' },
      )
      .toBe(true);
    expect(modeQuestions, 'the Season asked its modes once').toBe(1);
    await page.waitForTimeout(1_500);
    expect(await creatures(), 'and alice keeps her other creature').toHaveLength(1);
  } finally {
    await stack.stop();
  }
});
