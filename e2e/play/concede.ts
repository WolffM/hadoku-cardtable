/**
 * Conceding, through the UI: the board's Concede and its confirmation. The waits after a concede (a result
 * screen, a room, the next game) belong to the caller, which says what it expects to see.
 */
import { expect, type Page } from '@playwright/test';

import { pressIntoGame2, sideboardFromTablePage } from './board.ts';
import type { Friend } from './browser.ts';
import { pressInMenu } from './phone.ts';
import { openMyTable } from './rooms.ts';

const UI_TIMEOUT = 30_000;

/**
 * Presses Concede and then its confirmation. `timeout` is each press's budget; `viaMenu` finds Concede
 * where the action bar's menu keeps it (`pressInMenu`), as a phone does.
 */
export async function concede(page: Page, { timeout, viaMenu = false }: { timeout?: number; viaMenu?: boolean } = {}): Promise<void> {
  if (viaMenu) await pressInMenu(page, 'live-concede');
  else await page.getByTestId('live-concede').click({ timeout });
  await page.getByTestId('live-concede-yes').click({ timeout });
}

/**
 * `loser` concedes a pod table's Bo3 2–0, through the sideboard step between the games. `matchUrl` anchors
 * the match route (`pressIntoGame2`'s own rule).
 */
export async function concedeBo3Match(winner: Friend, loser: Friend, roomUrl: string, matchUrl: RegExp): Promise<void> {
  for (let game = 0; game < 2; game++) {
    await concede(loser.page, { timeout: UI_TIMEOUT });
    await expect(winner.page.getByTestId('game-result'), `${winner.name}: game ${game + 1} ends`).toBeVisible({ timeout: UI_TIMEOUT });
    if (game === 1) return;
    for (const p of [winner, loser]) {
      await openMyTable(p.page, roomUrl);
      await sideboardFromTablePage(p.page, UI_TIMEOUT);
      await p.page.getByTestId('sideboard-ready').click({ timeout: UI_TIMEOUT });
    }
    // The next game exists once both are ready; each enters it by their own press.
    for (const p of [winner, loser]) await pressIntoGame2(p.page, matchUrl, UI_TIMEOUT);
    for (const p of [winner, loser]) await expect(p.page.locator('[aria-label="Game board"]'), `${p.name}: on game 2`).toBeVisible({ timeout: UI_TIMEOUT });
    await loser.page.getByTestId('live-play-or-draw-play').click({ timeout: UI_TIMEOUT }).catch(() => undefined);
  }
}
