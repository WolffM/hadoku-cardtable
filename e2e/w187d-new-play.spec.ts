/**
 * The operator, 2026-12-17 (m-790382ea648a): *"i should be able to respond to the question 'Use
 * triggered ability of Summoning Station?' by activating my summoning station to make a new token.
 * however, it's not clickable."*
 *
 * Nothing can be activated under that question itself: Forge is resolving the trigger. The window
 * the seat lost is the one BETWEEN its two untap triggers, which the server passed as the seat's own
 * (`own-spell`) although the first trigger had just untapped the Station.
 *
 * Two real browsers. `w187d-station`: alice's own Main 1, Pyroclasm in hand, a tapped Summoning
 * Station and two Memnites. Pyroclasm kills both Memnites at once, so two untap triggers go on the
 * stack. She says Yes to the first, holds priority with the Station offered, makes a Pincher, and
 * only then is asked the second.
 *
 * Needs a Forge build; without one the test SKIPS and its title says why.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

import { battlefieldNamed, castUntilOnStack, clickPermanent, isOffered, isTapped, makeTitled, offeredCard, serverLog, stackCount } from './play/board.ts';
import { decisionOk } from './play/combat.ts';
import { confirmYes } from './play/confirm.ts';
import { forgeAvailability, forgeTest, type PlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const STATION = 'Summoning Station';
const confirm = (page: Page): Locator => page.getByTestId('live-confirm');
/** Alice's Pinchers, by the card's own name: the Station's text names a Pincher too. */
const pinchers = (page: Page): Locator =>
  page.locator('[data-zone="battlefield"][data-owner="you"] [data-board-card]').filter({ has: page.locator('.card__name', { hasText: 'Pincher' }) });

/** Alice's priority judgements from `from` on, as `evt rule plays`. */
const aliceStops = (stack: PlayStack, from: number): string[] =>
  serverLog(stack)
    .slice(from)
    .filter((r) => r.seat === 0 && ((r.evt === 'prompt-forwarded' && r.kind === 'priority') || r.evt === 'auto-passed'))
    .map((r) => [r.evt, r.rule, r.plays === undefined ? undefined : JSON.stringify(r.plays)].filter((x) => x !== undefined).join(' '));

forgeTest(titled('between a seat’s two untap triggers, the Summoning Station the first one untapped is offered: it makes a Pincher before the second asks'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const { alice } = await startScenarioMatch(browser, stack, 'w187d-station');
  const page = alice.page;
  const station = await battlefieldNamed(page, 'you', STATION);
  expect(await isTapped(page, station), 'the Station starts tapped').toBe(true);

  // Pyroclasm kills both Memnites at once: two untap triggers, both alice's.
  const pyroclasm = await offeredCard(page, 'Pyroclasm', { zone: 'hand' });
  await castUntilOnStack(page, stack, pyroclasm, []);
  await expect(confirm(page), 'the first untap trigger asks alice').toContainText(STATION, { timeout: 45_000 });
  expect(await isTapped(page, station), 'the Station is still tapped under the first question').toBe(true);

  // Yes to the first untap, with the second still on the stack.
  const from = serverLog(stack).length;
  await confirmYes(page).click();
  let first = '';
  await expect.poll(() => (first = aliceStops(stack, from)[0] ?? ''), { timeout: 30_000, message: 'alice’s window between her two triggers was judged' }).not.toBe('');
  console.log(`[w187d] between the triggers: ${first}; rows [${aliceStops(stack, from).join(' | ')}]`);
  expect(first, 'after Yes to the first untap, with the second untap trigger still on the stack, alice holds priority with the Station offered').toMatch(
    /^prompt-forwarded new-play .*"name":"Summoning Station"/,
  );
  await expect
    .poll(
      async () =>
        (await stackCount(page)) === 1 && (await confirm(page).count()) === 0 && (await decisionOk(page, { enabled: true }).count()) === 1 && (await isOffered(page, station)) && !(await isTapped(page, station)),
      { timeout: 15_000, message: 'alice holds priority over her second trigger, the untapped Station offered and no question up' },
    )
    .toBe(true);

  // She makes a Pincher in that window; only then does the second untap ask.
  expect(await clickPermanent(page, station), 'the Station takes her click').toBe(true);
  await expect(pinchers(page), 'a Pincher is on alice’s battlefield').toHaveCount(1, { timeout: 45_000 });
  await expect(confirm(page), 'the second untap trigger asks').toContainText(STATION, { timeout: 30_000 });
  expect(await isTapped(page, station), 'the Station tapped for the Pincher').toBe(true);
  const kept = aliceStops(stack, from).filter((r) => r.startsWith('prompt-forwarded'));
  console.log(`[w187d] kept windows over her own stack: [${kept.join(' | ')}]`);
  expect(kept, 'the one window she was given over her own stack is the Station’s').toHaveLength(1);

  await confirmYes(page).click();
  await expect.poll(async () => (await stackCount(page)) === 0 && !(await isTapped(page, station)), { timeout: 30_000, message: 'the second untap resolved: the Station is untapped again' }).toBe(true);
  await expect(pinchers(page)).toHaveCount(1);
});
