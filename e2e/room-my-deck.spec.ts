/**
 * My own deck, from the room (the operator's playtest, 2026-11-28: "there is no way to see your own
 * deck in the lobby", between the draft and the matches and in a tournament room). A Classic
 * tournament with locked decks, me and one AI, on the plain harness (nothing here starts a game):
 * once the field locks, the room's bar has Deck, and Deck opens the board's own deck peek with the
 * list the lock took — the deck I picked, line for line. Nobody else in the room has the button.
 */
import { expect, test, type Page } from '@playwright/test';

import { EDGE_ORIGIN, PREFIX } from './identities.ts';
import { openFriend } from './play/browser.ts';

const UI_TIMEOUT = 30_000;

const peekLines = (page: Page): Promise<string[]> =>
  page
    .getByTestId('deck-peek')
    .locator('.peek__line')
    .evaluateAll((ls) => ls.map((l) => `${l.querySelector('.peek__n')?.textContent ?? ''} ${l.querySelector('.peek__name')?.textContent ?? ''}`));

test('a locked tournament in its rounds: Deck in the room’s bar opens the list the lock took, for its entrant alone', async ({ browser }) => {
  test.setTimeout(3 * 60_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  try {
    const page = alice.page;
    const api = async <T>(method: 'GET' | 'POST' | 'PATCH', path: string, data?: unknown): Promise<{ status: number; body: T }> => {
      const res = await alice.context.request.fetch(`${EDGE_ORIGIN}${PREFIX}/api${path}`, { method, ...(method === 'GET' ? {} : { data: data ?? {} }) });
      return { status: res.status(), body: (await res.json()) as T };
    };
    const created = await api<{ id: string }>('POST', '/rooms', { name: `e2e my deck ${Date.now()}`, gameType: 'constructed-1v1', mode: 'classic' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const roomId = created.body.id;
    expect((await api('PATCH', `/rooms/${roomId}`, { settings: { tournament: true, tournamentDecks: 'locked' } })).status).toBe(200);
    expect((await api('POST', `/rooms/${roomId}/pod/sit`, { seat: 0 })).status).toBe(200);
    expect((await api('POST', `/rooms/${roomId}/pod/ai`, { seat: 1, on: true })).status).toBe(200);

    await page.goto(`${EDGE_ORIGIN}${PREFIX}/#/room/${roomId}`);
    const pick = page.getByTestId('deck-mine').getByTestId('deck-option').first();
    await pick.click({ timeout: UI_TIMEOUT });
    await expect(page.getByTestId('room-my-deck'), 'no Deck while the field is open').toHaveCount(0);
    await page.locator('[data-testid="ready-toggle"]:enabled').click({ timeout: UI_TIMEOUT });
    await expect(page.getByTestId('pod-rounds'), 'locked, and on the hub').toBeVisible({ timeout: UI_TIMEOUT });

    const deck = page.getByTestId('room-my-deck');
    await expect(deck, 'Deck in the room’s bar').toBeVisible({ timeout: UI_TIMEOUT });
    await deck.click();
    const peek = page.getByTestId('deck-peek');
    await expect(peek, 'the deck peek opens').toBeVisible({ timeout: UI_TIMEOUT });
    const lines = await peekLines(page);
    console.log(`[room-my-deck] ${lines.length} lines: ${lines.slice(0, 6).join(' | ')}`);
    // What the lock took is what the server seats me with: the same list, line for line.
    const held = await api<{ name: string; main: { name: string; count: number }[]; sideboard: { name: string; count: number }[] }>('GET', `/tables/rooms/${roomId}/my-deck`);
    expect(held.status).toBe(200);
    const want = [...held.body.main, ...held.body.sideboard].map((l) => `${l.count} ${l.name}`).sort();
    expect([...lines].sort(), 'the peek draws the locked list').toEqual(want);
    expect(lines.length).toBeGreaterThan(5);
    // Pressed again: closed. Escape closes it too.
    await deck.click();
    await expect(peek).toHaveCount(0);
    await deck.click();
    await expect(peek).toBeVisible({ timeout: UI_TIMEOUT });
    await page.keyboard.press('Escape');
    await expect(peek).toHaveCount(0);

    // Bob is in the room and watches the rounds: not an entrant, no deck, no button.
    await bob.page.goto(`${EDGE_ORIGIN}${PREFIX}/#/room/${roomId}`);
    await expect(bob.page.getByTestId('pod-rounds'), 'bob is on the hub').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(bob.page.getByTestId('room-my-deck')).toHaveCount(0);
    const bobs = await bob.context.request.get(`${EDGE_ORIGIN}${PREFIX}/api/tables/rooms/${roomId}/my-deck`);
    expect(bobs.status(), 'the server has no deck of his here').toBe(404);
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});
