/**
 * A question whose words run long still shows every answer, and a player's click on one ticks it.
 *
 * Full Forge run, 2026-12-09: the AI's Palantír of Orthanc asked its target opponent "Choose 1" (let its
 * controller draw, or let it mill and cost you life) and the answers were never drawn. The sheet's words
 * (its title, and the trigger's own thirteen-line text as its effect line) kept their full height, the
 * answers' body took what room was left, and there was none: both rows sat in a body zero pixels tall,
 * so nothing a player could see or press, and OK stayed off on "choose at least 1".
 *
 * Scenario `pl-palantir`: seat 1 (the AI) passes from its Main Phase 2 to its end step, where the
 * Palantír's trigger asks alice. Every answer must show in the sheet's body at the default viewport,
 * and a click on a row (the way a player answers, never `force`) ticks it, enables OK, and the answer
 * reaches the server. `[pl]` lines are the evidence: each row's height and how much of it shows.
 */
import { expect, test } from '@playwright/test';

import { makeTitled, passOverStack, says, serverLog } from './play/board.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { startScenarioVsAi } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** A row this tall or more showing is a row a player can see and press. */
const SHOWN_PX = 16;

forgeTest(titled('a Palantír of Orthanc question with a long effect line shows both answers, and a click on one answers it'), async ({ browser, stack }) => {
  test.setTimeout(3 * 60_000);
  const { alice } = await startScenarioVsAi(browser, stack, 'pl-palantir');
  const page = alice.page;
  const host = page.locator('[data-testid="live-prompt"][data-method="getChoices"]');
  await expect
    .poll(
      async () => {
        if ((await host.count()) > 0) return true;
        await passOverStack(page);
        return false;
      },
      { timeout: 90_000, intervals: [250], message: `the Palantír asks alice — says: "${await says(page)}"` },
    )
    .toBe(true);
  const sheet = host.locator('.prompt');
  await expect(sheet).toBeVisible();

  // How much of each answer row shows: the part of its box inside the body, the sheet and the window.
  const rows = await sheet.evaluate((el) => {
    const clip = [el.querySelector('.prompt__body')!, el].map((e) => e.getBoundingClientRect());
    return [...el.querySelectorAll('[data-testid="prompt-choice"]')].map((input) => {
      const row = input.closest('label')!;
      const box = row.getBoundingClientRect();
      const top = Math.max(box.top, 0, ...clip.map((c) => c.top));
      const bottom = Math.min(box.bottom, window.innerHeight, ...clip.map((c) => c.bottom));
      return { text: (row.textContent ?? '').trim(), height: Math.round(box.height), shown: Math.max(0, Math.round(bottom - top)), body: Math.round(clip[0]!.height) };
    });
  });
  for (const r of rows) console.log(`[pl] row "${r.text.slice(0, 48)}…" height ${r.height}px, shown ${r.shown}px, body ${r.body}px`);
  expect(rows.map((r) => r.text), 'both of the Palantír’s answers are offered').toEqual([expect.stringMatching(/draws a card/), expect.stringMatching(/mills X cards/)]);
  for (const r of rows) expect(r.shown, `"${r.text.slice(0, 40)}…" shows in the sheet`).toBeGreaterThanOrEqual(Math.min(SHOWN_PX, r.height));

  // Answer as a player does: a click on the row, then OK.
  const draw = sheet.locator('label').filter({ hasText: 'draws a card' });
  await draw.click();
  await expect(draw.getByTestId('prompt-choice'), 'the click ticked the row').toBeChecked();
  const from = serverLog(stack).length;
  await sheet.getByTestId('prompt-submit').click();
  await expect(host, 'the question closes once answered').toHaveCount(0, { timeout: 10_000 });
  await expect
    .poll(() => serverLog(stack).slice(from).some((r) => r.evt === 'ask-answered' && r.seat === 0 && r.method === 'getChoices'), {
      timeout: 10_000,
      message: 'the server got alice’s answer',
    })
    .toBe(true);
});
