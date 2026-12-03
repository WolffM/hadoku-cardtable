/**
 * Against real Forge. A split into two piles names its zones the way the pile choice names them.
 *
 * Fact or Fiction: the caster reveals five, an opponent divides them into two piles, and the caster
 * picks one (`TwoPilesEffect`). Forge asks the divider a `many` (an `order`) whose answer is pile 1 and
 * whose caption for it is "Chosen Cards", and the rest were drawn as "Not chosen". A player read those
 * words as a forecast of what the other player would pick. The divider's two zones now read "Pile 1"
 * (the answer) and "Pile 2", the names the caster then picks between (`arrange.ts`, `rules.ts`'s
 * `pileChoiceOf`, both reading forge-wire's one pair of names).
 *
 * `fof-pile.state`: alice holds Fact or Fiction and four Islands, her library's top five are Llanowar
 * Elves, Lightning Bolt, Brainstorm, Opt and Ponder. Bob divides: Llanowar Elves and Lightning Bolt into
 * Pile 1. Alice's pile choice shows those two under "Pile 1" and the other three under "Pile 2", and
 * picking "Pile 1" puts the two in her hand.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';

import { castAndPassUntil, handIds, livePrompt, makeTitled, offeredCard, promptMethod, resizeWindow } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** The two cards bob puts in Pile 1. */
const PILE_1 = ['Llanowar Elves', 'Lightning Bolt'];

/** A zone's heading: the one over the list with this testid. */
const headOf = (page: Page, testid: string): Locator => page.getByTestId(testid).locator('xpath=ancestor::section[1]').locator('.prompt__col-head');

/** The cards of a list, by id and by the name drawn on each. */
const cardsIn = (list: Locator): Promise<{ id: number; name: string }[]> =>
  list.locator(':scope > li').evaluateAll((els) =>
    els.map((e) => ({ id: Number(e.getAttribute('data-card-id')), name: e.querySelector('.card__name')?.textContent?.trim() || (e.getAttribute('aria-label') ?? '?') })),
  );

const sorted = (ids: readonly number[]): number[] => [...ids].sort((a, b) => a - b);

forgeTest(
  titled('Fact or Fiction: the divider’s two zones read “Pile 1” and “Pile 2”, and the caster picks between the same two piles holding the same cards'),
  async ({ browser, stack }) => {
    test.setTimeout(4 * 60_000);
    const { alice, bob } = await startScenarioMatch(browser, stack, 'fof-pile');
    for (const p of [alice.page, bob.page]) await resizeWindow(p, { width: 1280, height: 800 });

    const fof = await offeredCard(alice.page, 'Fact or Fiction', { zone: 'hand', timeout: 30_000, message: 'alice is offered Fact or Fiction' });
    console.log(`[fof] alice casts Fact or Fiction ${fof}`);
    await castAndPassUntil([alice.page, bob.page], stack, fof, [], async () => (await promptMethod(bob.page)) === 'order');
    await expect.poll(() => promptMethod(bob.page), { message: 'bob is asked to divide the five' }).toBe('order');

    const source = bob.page.getByTestId('zone-source');
    const dest = bob.page.getByTestId('zone-dest');
    console.log(`[fof] bob's split: title ${JSON.stringify(await livePrompt(bob.page).locator('.prompt__title').allInnerTexts())} headings ${JSON.stringify(await livePrompt(bob.page).locator('.prompt__col-head').allInnerTexts())}`);
    await expect(headOf(bob.page, 'zone-dest'), 'the answer zone is Pile 1').toHaveText('Pile 1');
    await expect(headOf(bob.page, 'zone-source'), 'the zone the cards start in is Pile 2').toHaveText('Pile 2');
    await expect(livePrompt(bob.page), 'no "Chosen Cards" on a split').not.toContainText('Chosen Cards');
    await expect(livePrompt(bob.page), 'no "Not chosen" on a split').not.toContainText('Not chosen');

    await expect(source.locator(':scope > li'), 'all five start in Pile 2').toHaveCount(5);
    const five = await cardsIn(source);
    console.log(`[fof] the five ${JSON.stringify(five)}`);
    const into1 = PILE_1.map((name) => {
      const found = five.find((c) => c.name === name);
      if (found === undefined) throw new Error(`${name} is not among the five bob divides: ${JSON.stringify(five)}`);
      return found.id;
    });
    for (const id of into1) {
      await source.locator(`:scope > li[data-card-id="${id}"]`).click();
      await expect(dest.locator(`:scope > li[data-card-id="${id}"]`), `card ${id} moved into Pile 1`).toHaveCount(1);
    }
    console.log(`[fof] bob put ${JSON.stringify(PILE_1)} in Pile 1: ${JSON.stringify(await cardsIn(dest))}`);
    await bob.page.getByTestId('prompt-submit').click();

    const piles = alice.page.getByTestId('prompt-piles');
    await expect(piles, 'alice is asked to choose a pile').toBeVisible({ timeout: 30_000 });
    const pile = (label: string): Locator => piles.locator('.prompt__pile').filter({ has: alice.page.getByRole('button', { name: label, exact: true }) });
    const idsOf = async (label: string): Promise<number[]> => (await cardsIn(pile(label).getByTestId('prompt-cards'))).map((c) => c.id);
    const rest = five.map((c) => c.id).filter((id) => !into1.includes(id));
    console.log(`[fof] alice's piles: 1 ${JSON.stringify(await cardsIn(pile('Pile 1').getByTestId('prompt-cards')))} 2 ${JSON.stringify(await cardsIn(pile('Pile 2').getByTestId('prompt-cards')))}`);
    await expect.poll(() => idsOf('Pile 1').then(sorted), { message: 'Pile 1 holds the two bob put in it' }).toEqual(sorted(into1));
    await expect.poll(() => idsOf('Pile 2').then(sorted), { message: 'Pile 2 holds the other three' }).toEqual(sorted(rest));

    await pile('Pile 1').getByRole('button', { name: 'Pile 1', exact: true }).click();
    console.log('[fof] alice picked Pile 1');
    await expect.poll(() => handIds(alice.page), { timeout: 20_000, message: 'Pile 1 reached alice’s hand' }).toEqual(expect.arrayContaining(into1));
    console.log(`[fof] alice's hand ${JSON.stringify(await handIds(alice.page))}`);
  },
);
