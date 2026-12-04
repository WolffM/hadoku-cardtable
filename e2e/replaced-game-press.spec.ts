/**
 * Into the next game from a board whose game the room replaced, when the room carries the player in
 * while their press of Enter game is still on its way: `intoReplacedGame` (`play/board.ts`) returns
 * within its own timeout, with no press of its own still pending. A press left retrying holds the step
 * past its timeout, and presses the next link that wears the same door (`game-result-enter` is
 * `data-door="enter"` too).
 *
 * Page only, no Forge: the replaced game's table page whose Enter game is covered, so the press keeps
 * retrying; the carry 300 ms later takes the link away; then a fresh Enter game that counts its presses.
 */
import { expect, test } from '@playwright/test';

import { intoReplacedGame } from './play/board.ts';

const ORIGIN = 'http://table.test';
const REPLACED = 'm-000000000001';
const NEXT = '#/match/m-000000000002';
const STEP_TIMEOUT = 10_000;

test('a press of Enter game that the carry overtook does not outlive intoReplacedGame', async ({ page }) => {
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><div data-testid="table-page"><a data-door="enter" href="${NEXT}">Enter game</a></div><div id="cover" style="position:fixed;inset:0"></div>`,
    }),
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(
    ([replaced, next]) => {
      location.hash = `#/match/${replaced}`;
      setTimeout(() => {
        document.querySelector('a[data-door]')?.remove();
        document.getElementById('cover')?.remove();
        location.hash = next;
      }, 300);
    },
    [REPLACED, NEXT],
  );
  await intoReplacedGame(page, (hash) => /^#\/match\/m-[0-9a-f]{12}$/.test(hash) && !hash.endsWith(REPLACED), STEP_TIMEOUT);

  await page.evaluate(() => {
    const next = document.createElement('a');
    next.dataset.door = 'enter';
    next.href = '#/after';
    next.textContent = 'Enter game';
    next.addEventListener('click', (event) => {
      event.preventDefault();
      next.dataset.presses = String(Number(next.dataset.presses ?? 0) + 1);
    });
    document.body.append(next);
  });
  await page.waitForTimeout(3_000);
  expect(await page.locator('a[data-door="enter"]').getAttribute('data-presses'), 'no press the step started is still on its way').toBeNull();
});
