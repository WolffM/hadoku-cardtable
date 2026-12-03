/**
 * A Phyrexian cost paid with life, the rest from floating mana, is the player's to finish. Reported
 * from prod (v0.90.0): a {2}{W/P} creature cast with {W}{W} floating and no untapped land. Life paid
 * the {W/P}, and the server cancelled the payment at once (`auto-cancelled`, "nothing can pay {2} (2
 * life paid for phyrexian mana)"): its unpayable check counted highlighted cards and Forge's Auto,
 * and neither sees the pool. The player could not cast the creature any way but with three lands.
 *
 * `phyrexian-pool.state`: alice taps Sunbaked Canyon for {W} (1 life) and then her Plains, floating
 * {W}{W} with only the Plains' tap left to undo, as the reporter's board was; casts Porcelain
 * Legionnaire, presses the payment window's life button, then the {W} in her pool until it is paid.
 * `[phyrexian-pool]` lines are the evidence.
 */
import { expect, test, type Page } from '@playwright/test';

import { clickHandCard, clickPermanent, handCardNamed, isOffered, lifeOf, makeTitled, manaPool, offered, ownNamed, says, serverLog, stackCount } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { abilityChoices, answerPrompt, chooseAbility } from './play/prompts.ts';
import { startScenarioMatch } from './play/scenario.ts';
import { pressPoint, ringOption } from './mana-ring.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const pool = (page: Page) => page.locator('.seat[data-viewer] [data-mana-pool]');

forgeTest(titled('a {W/P} paid with life leaves the {2} to the {W}{W} floating, never cancelled'), async ({ browser, stack, seat }) => {
  test.setTimeout(4 * 60_000);
  const seated = seat(await startScenarioMatch(browser, stack, 'phyrexian-pool'));
  const page = seated.alice.page;
  const payment = page.getByTestId('live-payment');
  const ownLife = lifeOf(page, 'me');

  const [canyon] = await ownNamed(page, 'Sunbaked Canyon');
  const [plains] = await ownNamed(page, 'Plains');
  if (canyon === undefined || plains === undefined) throw new Error('the scenario board is not drawn');
  await expect.poll(() => isOffered(page, canyon), { timeout: 45_000, message: 'the Canyon is offered at alice’s priority' }).toBe(true);

  // The Canyon: its {R}-or-{W} from the list of its abilities, {W} on the ring, and its 1 life.
  const onCanyon = await pressPoint(page, canyon);
  await page.mouse.click(onCanyon.x, onCanyon.y);
  await expect.poll(() => abilityChoices(page), { timeout: 15_000, message: 'the Canyon’s abilities are listed' }).toContainEqual(expect.stringMatching(/Add/));
  await chooseAbility(page, /Add/);
  await expect
    .poll(
      async () => {
        if ((await manaPool(page)).W === 1) return true;
        if (await ringOption(page, 'W').isVisible().catch(() => false)) await ringOption(page, 'W').click();
        else await answerPrompt(page);
        return false;
      },
      { timeout: 20_000, intervals: [250], message: `the Canyon added {W} — says: "${await says(page)}"` },
    )
    .toBe(true);
  await expect.poll(() => ownLife.textContent(), { timeout: 10_000, message: 'the Canyon took 1 life' }).toBe('19');

  expect(await clickPermanent(page, plains), 'the Plains took the click').toBe(true);
  await expect.poll(async () => (await manaPool(page)).W, { timeout: 15_000, message: `{W}{W} floats — says: "${await says(page)}"` }).toBe(2);

  const legionnaire = (await handCardNamed(page, 'Porcelain Legionnaire'))!;
  await expect.poll(() => offered(page), { timeout: 20_000, message: 'Porcelain Legionnaire is offered' }).toContain(legionnaire);
  expect(await clickHandCard(page, legionnaire), 'Porcelain Legionnaire lifted out of alice’s hand').toBe(true);
  await expect(payment, 'the payment window opened').toBeVisible({ timeout: 15_000 });
  console.log(`[phyrexian-pool] window: ${JSON.stringify(await payment.textContent())} pool=${JSON.stringify(await manaPool(page))}`);

  const life = page.getByTestId('live-payment-life');
  await expect(life, 'the payment window offers life').toBeEnabled({ timeout: 10_000 });
  await life.click();

  // From here the {2} is the pool's: press a floating {W} whenever the window offers one, until the
  // creature is out. A window the server cancelled offers nothing (and gives the life back), and the
  // creature never arrives.
  const resolved = await expect
    .poll(
      async () => {
        const resolved =
          (await payment.count()) === 0 &&
          (await stackCount(page)) === 0 &&
          (await handCardNamed(page, 'Porcelain Legionnaire')) === undefined &&
          (await ownNamed(page, 'Porcelain Legionnaire')).length === 1;
        if (resolved) return true;
        const pip = pool(page).locator('[data-pool-pay][data-mana="W"]');
        if ((await payment.count()) > 0 && (await pip.count()) > 0) await pip.first().click();
        return false;
      },
      { timeout: 30_000, intervals: [250] },
    )
    .toBe(true)
    .then(
      () => true,
      () => false,
    );

  const cancelled = serverLog(stack).filter((r) => r.evt === 'auto-cancelled' && r.seat === 0);
  const paying = serverLog(stack)
    .filter((r) => r.seat === 0 && (r.kind === 'payment' || r.evt === 'auto-cancelled' || r.evt === 'ask-unanswerable' || r.evt === 'auto-paid'))
    .map((r) => `${String(r.evt)} ${String(r.why ?? r.rule ?? '')} ${JSON.stringify(r.cards ?? r.cost ?? '')}`);
  console.log(`[phyrexian-pool] server, seat 0's payment: ${paying.join(' | ')}`);
  console.log(
    `[phyrexian-pool] after: resolved=${resolved} life=${await ownLife.textContent()} pool=${JSON.stringify(await manaPool(page))} stack=${await stackCount(page)} auto-cancelled=[${cancelled.map((r) => String(r.cost)).join(', ')}] says="${await says(page)}"`,
  );
  expect(cancelled.map((r) => r.cost), 'the server never cancelled a payment the pool could finish').toEqual([]);
  expect(resolved, 'Porcelain Legionnaire resolved, paid with 2 life and the {W}{W} floating').toBe(true);
  expect(await ownLife.textContent(), 'the life stayed paid: 1 to the Canyon, 2 for the {W/P}').toBe('17');
  expect((await manaPool(page)).W, 'the pool paid the {2}').toBe(0);
});
