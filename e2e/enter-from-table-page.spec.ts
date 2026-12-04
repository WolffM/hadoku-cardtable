/**
 * Into a game from the table's page when the room carries the player in while their press of Enter
 * game is still on its way: `enterFromTablePage` (`play/board.ts`) returns with no press of its own
 * still pending. A press left retrying presses the next link that wears the same door, and a series'
 * next-game gate (`game-result-enter`) is `data-door="enter"` too: a full Forge run's eight-drafter
 * round lost its second game's gate that way, pressed by the first game's leftover click 17 s after
 * the carry, before the test's own press of it.
 *
 * Page only, no Forge: a table page whose Enter game is covered, so the press keeps retrying; the
 * carry 300 ms later takes the link away; then a fresh Enter game that counts its presses.
 */
import { expect, test } from '@playwright/test';

import { enterFromTablePage } from './play/board.ts';

const ORIGIN = 'http://table.test';
const MATCH = '#/match/m-000000000001';

test('a press of Enter game that the carry overtook does not outlive the step', async ({ page }) => {
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><div data-testid="table-page"><a data-door="enter" href="${MATCH}">Enter game</a></div><div id="cover" style="position:fixed;inset:0"></div>`,
    }),
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((hash) => {
    setTimeout(() => {
      document.querySelector('a[data-door]')?.remove();
      document.getElementById('cover')?.remove();
      location.hash = hash;
    }, 300);
  }, MATCH);
  await enterFromTablePage(page, /#\/match\/(m-[0-9a-f]{12})$/, 30_000);

  await page.evaluate(() => {
    const next = document.createElement('a');
    next.dataset.door = 'enter';
    next.href = '#/next';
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
