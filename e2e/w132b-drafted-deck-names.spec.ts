/**
 * A drafted deck's name (the operator, 2026-11-30: *"a combination of the player's name, the date and
 * the set name … numbered if they created multiple in the same day"*), from a draft the real server
 * finishes: the admin makes the last pick of "Testing: Draft pod — one pick left", and
 * `GET /api/decks/drafts` names their deck "<their name> <day> <what it drafted>", the same name their
 * Library (`GET /api/decks`) shows. Their profile's stats page asks once and draws that name on the
 * row, whose records under two old names are one deck.
 *
 * The stats store is stubbed (it lives in prefs-api, not this server); the room, its draft and both
 * routes are the server's own.
 *
 * `[w132b]` lines are the evidence: what each route answered and the row the page drew.
 */
import { expect, test, type Page } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled, roomIdOfUrl } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { pickFromPack } from './draftActions.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const ROOM_NAME = 'Testing: Draft pod — one pick left';
const UI_TIMEOUT = 30_000;

const totals = (wins: number, losses: number) => ({ games: wins + losses, wins, losses, draws: 0 });

async function getJson<T>(page: Page, url: string): Promise<T> {
  return page.evaluate(async (u) => (await (await fetch(u, { credentials: 'same-origin' })).json()) as unknown, url) as Promise<T>;
}

test(titled("a drafted deck is named by its drafter, its day and what it drafted, alike in the Library and the stats"), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const admin = await openFriend(browser, 'admin');
    const { page, context } = admin;
    await page.goto(`${stack.origin}${PREFIX}/`);
    const listed = page.getByTestId('room-row').filter({ has: page.getByTestId('room-name').getByText(ROOM_NAME, { exact: true }) });
    // Seeded after `listen`, behind the other testing rooms: the list is read again until it is there.
    await expect(async () => {
      if ((await listed.count()) === 0) await page.reload();
      await expect(listed).toBeVisible({ timeout: 5_000 });
    }, 'the Testing section lists the one-pick room for an admin').toPass({ timeout: 90_000 });
    await listed.getByTestId('room-enter').click();
    await page.waitForURL(/\/room\/r-[0-9a-f]{12}/, { timeout: UI_TIMEOUT });
    const podId = roomIdOfUrl(page.url());
    const room = await getJson<{ members: { id: string; name: string }[] }>(page, `${stack.origin}${PREFIX}/api/rooms/${podId}`);
    const me = room.members.find((m) => m.name === 'e2e-admin');
    if (me === undefined) throw new Error('the admin is not among the room’s own members');
    // `useWhoami()` is how the pod knows which seat is mine; this edge serves no `/session/whoami`.
    await context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: 'e2e-admin' } }));
    await page.reload();

    // The draft's last card, which finishes it.
    await expect(page.getByTestId('pod'), 'the draft, under way').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(page.locator('[data-testid="pack"] button[data-testid="card"]'), 'one card left').toHaveCount(1, { timeout: UI_TIMEOUT });
    await pickFromPack(page, 0);
    await expect(page.getByTestId('deck-editor'), 'the draft is over: the builder opens').toBeVisible({ timeout: UI_TIMEOUT });

    const answered = await getJson<{ drafts: Record<string, { name: string; format: { kind: string } | null; decks: Record<string, string> }> }>(page, `${stack.origin}${PREFIX}/api/decks/drafts?ids=${podId}`);
    console.log(`[w132b] drafts answered ${JSON.stringify(answered)}`);
    const pod = answered.drafts[podId];
    expect(pod?.format?.kind, 'the one-pick room drafts a cube').toBe('cube');
    expect(pod?.name, 'the pod’s own part: its day and its cube').toMatch(/^[A-Z][a-z]{2} \d{1,2} \S/);
    expect(pod?.decks, 'the admin’s deck, by their name now').toEqual({ 'e2e-admin': `e2e-admin ${pod?.name ?? ''}` });

    const library = await getJson<{ decks: { id: string; name: string }[] }>(page, `${stack.origin}${PREFIX}/api/decks`);
    console.log(`[w132b] library ${JSON.stringify(library.decks.map((d) => [d.id, d.name]))}`);
    expect(library.decks.find((d) => d.id === podId)?.name, 'the Library names it alike').toBe(pod?.decks['e2e-admin']);

    // The stats store's answers: the pod's deck under the names its games were reported by before and after wave 132.
    const deckId = `draft:${podId}`;
    const decks = [
      { value: `Cube draft ${podId}`, ...totals(1, 1), attrs: { colors: ['B'], deckId }, lastPlayedAt: 1_000 },
      { value: ROOM_NAME, ...totals(2, 0), attrs: { colors: ['B', 'R'], deckId }, lastPlayedAt: 2_000 },
    ];
    await context.route('**/prefs/api/v1/_games/**', (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/_games\/cardtable/, '');
      if (path === '/profile') return route.fulfill({ json: { name: 'e2e-admin', isMe: true, totals: totals(3, 1), ratings: [], counters: {}, lastPlayedAt: 2_000 } });
      if (path === '/matches') return route.fulfill({ json: { matches: [], nextBefore: null } });
      if (path === '/leaderboard') return route.fulfill({ json: { by: url.searchParams.get('by'), rows: [] } });
      const attr = url.searchParams.get('attr');
      return route.fulfill({ json: { attr, rows: attr === 'deck' ? decks : [] } });
    });
    const asked: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes(`${PREFIX}/api/decks/drafts`)) asked.push(req.url());
    });
    await page.goto('about:blank');
    await page.goto(`${stack.origin}${PREFIX}/#/profile`);

    const table = page.getByTestId('stats-decks-table');
    await expect(table).toBeVisible({ timeout: 30_000 });
    const row = table.locator(`[data-testid="stats-deck"][data-deck-id="${deckId}"]`);
    await expect(row.locator('.ct-stats-deck__name'), 'my profile’s row: my deck, named as my Library names it').toHaveText(pod?.decks['e2e-admin'] ?? '', { timeout: 15_000 });
    await expect(row.locator('[data-testid="tournament-format"]'), 'a cube’s name is in the deck’s: no chip says it again').toHaveCount(0);
    await expect(table.getByTestId('stats-deck'), 'one deck, not one per name').toHaveCount(1);
    await expect(table.locator('tbody tr').first().locator('td').nth(1), 'both names counted as one deck').toHaveText('4');
    expect(asked, 'one ask for the page').toHaveLength(1);
    expect(new URL(asked[0]!).searchParams.get('ids')).toBe(podId);
    console.log(`[w132b] row: ${(await row.textContent()) ?? ''}`);
  } finally {
    await stack.stop();
  }
});
