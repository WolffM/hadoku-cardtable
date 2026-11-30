/**
 * A table page's face-off at phone width: both players' avatars whole. At 390px the page leaves the
 * arena about 290px, and two 112px avatars resting 34% of it either side of the middle ran past its
 * edges, where the arena clips (the pre-tournament tour, a Bloomburrow pod's round-1 table).
 *
 * Its way on (`GoLink`, an anchor in the primary button's paint) drew its label underlined, beside the
 * Concede and Drop buttons that are not. The round's first game carries the player in by itself, so the
 * way on is read on the way back from it: Return to game.
 *
 * One browser and one AI: a one-round Classic tournament, built as `tournament-table-page.spec.ts`
 * builds its Gauntlet one. Needs a Forge build; without one the test SKIPS with a title that says why.
 */
import { expect, test } from '@playwright/test';

import { makeTitled, toMyTable } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { PHONE } from './play/phone.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const PREFIX = '/cardtable';
const UI_TIMEOUT = 30_000;

test.use(PHONE);

test(titled('a table page at 390px: the face-off keeps both avatars whole, and the way on is a button, not underlined link text'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(3 * 60_000);
  const stack = await startPlayStack(forge);
  const alice = await openFriend(browser, 'alice');
  try {
    const page = alice.page;
    await page.goto(`${stack.origin}${PREFIX}/`);
    const api = async (method: 'POST' | 'PATCH', path: string, data: unknown): Promise<{ id?: string }> => {
      const res = await alice.context.request.fetch(`${stack.origin}${PREFIX}/api${path}`, { method, data });
      expect(res.ok(), `${method} ${path}: ${res.status()}`).toBe(true);
      return (await res.json()) as { id?: string };
    };
    // Classic: a deck in the lobby to ready, and one on the table page, whose Ready makes the match at once.
    const { id: roomId } = await api('POST', '/rooms', { name: `e2e face-off fit ${Date.now()}`, gameType: 'constructed-1v1', mode: 'classic' });
    await api('PATCH', `/rooms/${roomId}`, { settings: { tournament: true, tournamentDecks: 'per-round' } });
    await api('POST', `/rooms/${roomId}/seats/sit`, { seat: 0 });
    await api('POST', `/rooms/${roomId}/seats/bot-on`, { seat: 1 });
    await page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
    await page.getByTestId('deck-mine').getByTestId('deck-option').first().click({ timeout: UI_TIMEOUT });
    await page.locator('[data-testid="ready-toggle"]:enabled').click({ timeout: UI_TIMEOUT });
    expect(await toMyTable(page, UI_TIMEOUT), 'my lit table opens its page').toBe('table');
    const seats = page.getByTestId('table-seats');
    await expect(seats, 'the reveal comes to rest').not.toHaveAttribute('data-revealing', /.*/, { timeout: UI_TIMEOUT });

    const fit = await seats.evaluate((el) => {
      const arena = el.querySelector('.face-off__arena')!.getBoundingClientRect();
      return Array.from(el.querySelectorAll('.face-off__avatar')).map((a) => {
        const r = a.getBoundingClientRect();
        return { left: Math.round(r.left - arena.left), right: Math.round(arena.right - r.right), width: Math.round(r.width), arena: Math.round(arena.width) };
      });
    });
    console.log(`[face-off-fit] ${JSON.stringify(fit)}`);
    expect(fit, 'two avatars').toHaveLength(2);
    for (const [i, f] of fit.entries()) {
      expect(f.left, `avatar ${i}: inside the arena's left edge (${JSON.stringify(f)})`).toBeGreaterThanOrEqual(0);
      expect(f.right, `avatar ${i}: inside the arena's right edge (${JSON.stringify(f)})`).toBeGreaterThanOrEqual(0);
    }

    // A deck and the table's Ready: the match exists and carries me in. Back at the table, the page offers the
    // way in again. It is a link drawn as the primary button, and reads as one, as the hub's and the table card's do.
    const tableHash = new URL(page.url()).hash;
    await page.getByTestId('deck-option').first().click({ timeout: UI_TIMEOUT });
    const ready = page.locator('[data-testid="ready-toggle"]:enabled');
    const matchUrl = /#\/match\/m-[0-9a-f]{12}$/;
    await expect.poll(async () => matchUrl.test(page.url()) || (await ready.isVisible()), { timeout: UI_TIMEOUT, message: 'carried into the game, or Ready offered' }).toBe(true);
    console.log(`[face-off-fit] after the deck: ${page.url()}, ready ${await ready.count()}`);
    if (!matchUrl.test(page.url())) await ready.click({ timeout: UI_TIMEOUT });
    await page.waitForURL(matchUrl, { timeout: UI_TIMEOUT });
    await page.evaluate((hash) => (window.location.hash = hash), tableHash);
    const go = page.getByTestId('table-way').locator('a[data-door="return"]');
    await expect(go).toBeVisible({ timeout: UI_TIMEOUT });
    expect(await go.evaluate((el) => getComputedStyle(el).textDecorationLine), 'Return to game is not underlined').toBe('none');
  } finally {
    await alice.context.close();
    await stack.stop();
  }
});
