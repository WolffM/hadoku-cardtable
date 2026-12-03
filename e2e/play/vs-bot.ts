/**
 * A built deck against the AI in a Free play room, through to turn 1 with a hand that holds what the
 * spec needs: the art pick specs' road from the Library to a board (`w126-cards-art.spec.ts`,
 * `token-art.spec.ts`). The room path is the one that resolves a seat's art pins at match start.
 */
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

import { PREFIX } from '../identities.ts';
import { enabledOk, says } from './board.ts';
import { answerConfirm, confirmOpen } from './confirm.ts';
import { submitCreateRoom } from './rooms.ts';
import { turnNumber } from './turn.ts';

/** My hand's tiles on the board, each with its name and the art it draws. */
export const handTiles = (page: Page) => page.locator('.seat[data-viewer] [data-zone="hand"] [data-board-card]');

async function handNames(page: Page): Promise<string[]> {
  return handTiles(page).locator('.card__name').allTextContents();
}

/** Save `dck` as one of my built decks, and sit it against the AI in a new Free play room, to its board. */
export async function playBuiltDeckVsBot(page: Page, api: APIRequestContext, origin: string, name: string, dck: string): Promise<void> {
  const builtId = `built:${randomUUID()}`;
  const saved = await api.put(`${origin}${PREFIX}/api/me/built/${encodeURIComponent(builtId)}`, { data: { name, format: 'free', dck } });
  expect(saved.status(), await saved.text()).toBe(200);
  await page.goto(`${origin}${PREFIX}/`);
  await submitCreateRoom(page, { name: `${name} room`, mode: 'freeplay' });
  await page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: 30_000 });
  await page.getByTestId('freeplay-shelf-tab-mine').click();
  const deckTile = page.getByTestId('deck-mine').locator(`[data-deck-id="mine:${builtId}"]`);
  await expect(deckTile, 'the built deck is one of My decks').toBeVisible({ timeout: 30_000 });
  await deckTile.click();
  await expect(page.getByTestId('ready-toggle'), 'the deck is legal here').toBeEnabled({ timeout: 30_000 });
  await expect(page.getByTestId('play-vs-bot')).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId('play-vs-bot').click();
  await page.waitForURL(/#\/match\/m-[0-9a-f]{12}$/, { timeout: 90_000 });
  await expect(page.locator('[aria-label="Game board"]')).toBeVisible({ timeout: 30_000 });
}

/**
 * Through the play-or-draw and the mulligan to turn 1, keeping only a hand that holds at least
 * `need[name]` of each name. A London bottom pick sets aside a copy of the name held furthest past
 * its need, so every need stays met.
 */
export async function keepHandWith(page: Page, need: Readonly<Record<string, number>>): Promise<void> {
  const names = Object.keys(need);
  const held = (hand: readonly string[], name: string): number => hand.filter((n) => n === name).length;
  await expect
    .poll(
      async () => {
        const text = await says(page);
        const playOrDraw = page.getByTestId('live-play-or-draw-play');
        if ((await playOrDraw.count()) > 0) {
          await playOrDraw.click({ timeout: 2_000 }).catch(() => undefined);
        } else if (/return \d+ card/i.test(text)) {
          const ok = enabledOk(page);
          if ((await ok.count()) > 0 && (await ok.isEnabled())) {
            await ok.click({ timeout: 2_000 }).catch(() => undefined);
          } else {
            const hand = await handNames(page);
            const most = names.reduce((a, b) => (held(hand, b) - need[b]! > held(hand, a) - need[a]! ? b : a));
            const spare = handTiles(page).filter({ has: page.locator('.card__name', { hasText: most }) }).and(page.locator('[data-selectable="true"]:not([data-picked="true"])'));
            if ((await spare.count()) > 0) await spare.first().locator('button').click({ timeout: 2_000 }).catch(() => undefined);
          }
        } else if (await confirmOpen(page)) {
          const hand = await handNames(page);
          const keep = !/keep your hand/i.test(text) || names.every((n) => held(hand, n) >= need[n]!);
          await answerConfirm(page, keep ? 'yes' : 'no').catch(() => undefined);
        }
        return turnNumber(await page.getByTestId('live-turn-n').textContent());
      },
      { message: `the match reaches turn 1 with a hand holding ${names.map((n) => `${need[n]} ${n}`).join(' and ')}`, timeout: 120_000, intervals: [250] },
    )
    .toBeGreaterThanOrEqual(1);
}
