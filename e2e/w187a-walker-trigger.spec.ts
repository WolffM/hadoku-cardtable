/**
 * Against real Forge. The operator, 2026-12-17: "passive planeswalker abilities should not open the
 * planeswalker menu when they trigger, they should behave like normal triggered effects."
 *
 * Scenario `w187a-walker-trigger`: alice has Saheeli, Sublime Artificer ("Whenever you cast a
 * noncreature spell, create a 1/1 Servo") and Professor Onyx at 1 loyalty, and a Lotus Petal in hand.
 *
 *   1. She casts the Petal. Saheeli's trigger goes on the stack and her Servo arrives with no list of
 *      abilities on her screen: a trigger is nobody's click.
 *   2. She clicks Professor Onyx. The menu opens with every loyalty ability in card order, +1 live and
 *      the −3 and −8 she cannot pay greyed (the 2026-11-27 ruling, which is about a click); None backs
 *      out and Onyx is still at 1.
 *
 * Every step prints one `[w187a]` line. Needs a Forge build (`CARDTABLE_FORGE_JAR` +
 * `CARDTABLE_FORGE_RES`); without one this SKIPS and the title says why.
 */
import { expect, test, type Page } from '@playwright/test';

import { boardCard, clickHandCard, clickPermanent, handCardNamed, makeTitled, ownNamed } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w187a] ${JSON.stringify({ step, data })}`);

const picker = (page: Page) => page.locator('[data-testid="live-prompt"][data-method="getAbilityToPlay"]');
/** The open list's rows by their words, each with whether it is greyed; [] when no list is open. */
const rows = (page: Page) => picker(page).getByTestId('prompt-choice').evaluateAll((els) => els.map((e) => [(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 60), (e as HTMLButtonElement).disabled] as const));
/** How many Servos alice's own battlefield draws. */
const servos = (page: Page) => page.locator('.seat[data-viewer] [data-zone="battlefield"] [data-board-card] .card__name').evaluateAll((els) => els.filter((e) => /^Servo/.test(e.textContent?.trim() ?? '')).length);

forgeTest(titled('a planeswalker’s own trigger opens no ability picker, and a click on a planeswalker still lists every loyalty ability'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const { alice: a } = await startScenarioMatch(browser, stack, 'w187a-walker-trigger');
  const alice = a.page;
  await expect.poll(() => ownNamed(alice, 'Saheeli, Sublime Artificer'), { timeout: 30_000, message: 'Saheeli is on alice’s battlefield' }).toHaveLength(1);
  const petal = await handCardNamed(alice, 'Lotus Petal');
  if (petal === undefined) throw new Error('no Lotus Petal in hand');
  await expect.poll(() => boardCard(alice, petal).evaluate((e) => e.hasAttribute('data-selectable')), { timeout: 45_000, message: 'the Petal is offered at alice’s priority' }).toBe(true);
  expect(await clickHandCard(alice, petal), 'alice casts the Petal').toBe(true);

  // Saheeli's trigger is on the stack next. Whichever comes first: her Servo, or a list nobody clicked open.
  let seen: 'waiting' | 'picker' | 'servo' = 'waiting';
  await expect
    .poll(async () => (seen = (await picker(alice).count()) > 0 ? 'picker' : (await servos(alice)) > 0 ? 'servo' : 'waiting'), { timeout: 45_000, intervals: [100], message: 'Saheeli’s trigger: her Servo arrives, or a picker opens' })
    .not.toBe('waiting');
  log('after the cast', { seen, rows: await rows(alice) });
  expect(seen, 'a planeswalker’s own trigger opened the ability picker').toBe('servo');
  await expect(picker(alice), 'and no list of abilities is on screen').toHaveCount(0);

  const [onyx] = await ownNamed(alice, 'Professor Onyx');
  expect(await clickPermanent(alice, onyx!), 'alice clicks Professor Onyx').toBe(true);
  await expect(picker(alice).getByTestId('prompt-choice'), 'the menu opens with every loyalty ability').toHaveCount(3, { timeout: 15_000 });
  const drawn = await rows(alice);
  log('a click on Onyx', drawn);
  expect(drawn.map(([, off]) => off), '+1 live, −3 and −8 greyed, in card order').toEqual([false, true, true]);
  await picker(alice).getByTestId('prompt-cancel').click();
  await expect(picker(alice), 'None backs out').toHaveCount(0, { timeout: 10_000 });
  await expect(boardCard(alice, onyx!).locator('.board-card__pt'), 'Onyx is still at 1').toHaveText('1');
});
