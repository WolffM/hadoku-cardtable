/**
 * A room's Rules row locks with the event, one member, the real UI against the real built server. A
 * draft room draws only the draft once it is dealt, so the row is read where it is still drawn once
 * the event locks: a Constructed room whose seated player is ready. The PATCH is refused
 * (409 mode-locked), and Room settings' Rules row reads locked, its editor read-only.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { EDGE_ORIGIN, PREFIX, SESSION_COOKIE } from './identities.ts';
import { keepPrefsLocal } from './prefsLocal.ts';
import { roomIdFromAddress } from './play/board.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { UI_TIMEOUT } from './draftActions.ts';

const RULES = { deck: { minMain: 30 }, game: { startingLife: 7 }, draft: { formats: [], choice: null } };

const patch = (page: Page, roomId: string, settings: unknown) => page.request.patch(`${EDGE_ORIGIN}${PREFIX}/api/rooms/${roomId}`, { data: { settings } });
const rulesOf = async (page: Page, roomId: string): Promise<unknown> => {
  const res = await page.request.get(`${EDGE_ORIGIN}${PREFIX}/api/rooms/${roomId}`);
  expect(res.status(), 'GET the room').toBe(200);
  return ((await res.json()) as { settings: { ruleset?: unknown } }).settings.ruleset;
};

async function openAlice(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await context.addCookies([{ name: SESSION_COOKIE, value: 'alice', domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' }]);
  await keepPrefsLocal(context, EDGE_ORIGIN);
  return { context, page: await context.newPage() };
}

test('once a seated player is ready the Rules row is locked: the editor reads them, nobody saves', async ({ browser }) => {
  const { context, page } = await openAlice(browser);
  try {
    await page.goto(`${EDGE_ORIGIN}${PREFIX}/`);
    await submitCreateRoom(page, { name: `e2e ruleset row ${Date.now()}`, mode: 'classic' });
    const roomId = await roomIdFromAddress(page);
    expect((await patch(page, roomId, { ruleset: RULES })).status(), 'PATCH the rules before anyone is ready').toBe(200);

    await expect(page.getByTestId('deck-random')).toBeEnabled({ timeout: UI_TIMEOUT });
    await page.getByTestId('deck-random').click();
    await expect(page.getByTestId('ready-toggle')).toBeEnabled();
    await page.getByTestId('ready-toggle').click();
    await expect(page.getByTestId('ready-toggle')).toHaveAttribute('aria-pressed', 'true');

    const refused = await patch(page, roomId, { ruleset: null });
    expect(refused.status(), 'PATCH the rules once a seated player is ready').toBe(409);
    expect(await refused.text()).toContain('mode-locked');
    expect(await rulesOf(page, roomId)).toEqual(RULES);

    await page.getByTestId('match-rules').click({ timeout: UI_TIMEOUT });
    const popover = page.getByTestId('match-rules-popover');
    await expect(popover.locator('.room-settings__label[data-locked="true"]', { hasText: 'Rules' })).toBeVisible({ timeout: UI_TIMEOUT });
    await page.getByTestId('room-ruleset').click();
    await expect(page.getByTestId('ruleset-minMain')).toHaveValue('30');
    await expect(page.getByTestId('ruleset-minMain')).toBeDisabled();
    await expect(page.getByTestId('room-rules-save')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
