/**
 * A draft room's rules (`settings.ruleset`) lock with the deal, one member, the real UI against the
 * real built server: before the deal the leader sets them with the room's own PATCH, after it the
 * same PATCH is refused (409) and the rules stay as they were. The Rules row's own lock is
 * `w133d-rules-row-lock.spec.ts`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { EDGE_ORIGIN, PREFIX, SESSION_COOKIE } from './identities.ts';
import { keepPrefsLocal } from './prefsLocal.ts';
import { roomIdFromAddress } from './play/board.ts';
import { openCreateRoom, submitCreateRoom } from './play/rooms.ts';
import { fillWithAi, readyPod, sitPodAt } from './podSeats.ts';
import { packCards, pickFromPack, PACK_TIMEOUT, UI_TIMEOUT } from './draftActions.ts';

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

test('a draft room’s rules are the leader’s until the deal, then the PATCH is refused', async ({ browser }) => {
  test.setTimeout(150_000);
  const { context, page } = await openAlice(browser);
  try {
    await page.goto(`${EDGE_ORIGIN}${PREFIX}/`);
    await openCreateRoom(page);
    await submitCreateRoom(page, { name: `e2e ruleset lock ${Date.now()}`, gameType: 'draft' });
    const roomId = await roomIdFromAddress(page);

    expect(await rulesOf(page, roomId), 'a new room has no rules of its own').toBeNull();
    const before = await patch(page, roomId, { ruleset: RULES });
    expect(before.status(), 'PATCH the rules before the deal').toBe(200);
    expect(await rulesOf(page, roomId)).toEqual(RULES);

    await expect(page.getByTestId('pod-seats')).toBeVisible({ timeout: UI_TIMEOUT });
    await sitPodAt(page, 0);
    await readyPod(page);
    await fillWithAi(page, UI_TIMEOUT);
    await pickFromPack(page, packCards(page).first(), { timeout: PACK_TIMEOUT });

    const after = await patch(page, roomId, { ruleset: null });
    expect(after.status(), 'PATCH the rules after the deal').toBe(409);
    expect(await rulesOf(page, roomId), 'the refused PATCH changed nothing').toEqual(RULES);
  } finally {
    await context.close();
  }
});
