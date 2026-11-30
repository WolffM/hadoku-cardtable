/**
 * Wave 132 #53: a drafted deck's stats row reads the room's name and what the room drafted, for every
 * record. The stats store answers a player's decks with the same pod's deck twice, once under the name
 * a game before wave 132 reported ("Cube draft <roomId>") and once under the room's own; the page asks
 * the real server's `GET /api/decks/drafts` once and draws one row, named by the room, with its format.
 *
 * The stats store is stubbed (it lives in prefs-api, not this server); the room, its plan and the
 * drafts route are the server's own.
 *
 * `[w132b]` lines are the evidence: what the drafts route answered and the row the page drew.
 */
import { expect, test, type Page } from '@playwright/test';

import { makeTitled } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const PREFIX = '/cardtable';
const forge = forgeAvailability();
const titled = makeTitled(forge);

const totals = (wins: number, losses: number) => ({ games: wins + losses, wins, losses, draws: 0 });

async function createRoom(page: Page, url: string, body: unknown): Promise<{ status: number; id: string }> {
  return page.evaluate(
    async ({ url, body }) => {
      const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = (await res.json()) as { id?: string };
      return { status: res.status, id: json.id ?? '' };
    },
    { url, body },
  );
}

test(titled("a drafted deck's stats row names its room and what it drafted, whatever name its games were reported under"), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const { page, context } = alice;
    await page.goto(`${stack.origin}${PREFIX}/`);
    const roomName = `e2e Friday cube ${Date.now()}`;
    const made = await createRoom(page, `${stack.origin}${PREFIX}/api/rooms`, { name: roomName, gameType: 'draft', clientMode: 'builtin' });
    expect(made.status, 'the draft room is made').toBe(201);
    const deckId = `draft:${made.id}`;

    // Signed in, and the stats store's answers: the pod's deck under its old name and its new one.
    await context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: 'e2e-alice-id', userType: 'member', name: 'alice' } }));
    const decks = [
      { value: `Cube draft ${made.id}`, ...totals(1, 1), attrs: { colors: ['B'], deckId }, lastPlayedAt: 1_000 },
      { value: roomName, ...totals(2, 0), attrs: { colors: ['B', 'R'], deckId }, lastPlayedAt: 2_000 },
    ];
    await context.route('**/prefs/api/v1/_games/**', (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/_games\/cardtable/, '');
      if (path === '/profile') return route.fulfill({ json: { name: 'alice', isMe: true, totals: totals(3, 1), ratings: [], counters: {}, lastPlayedAt: 2_000 } });
      if (path === '/matches') return route.fulfill({ json: { matches: [], nextBefore: null } });
      if (path === '/leaderboard') return route.fulfill({ json: { by: url.searchParams.get('by'), rows: [] } });
      const attr = url.searchParams.get('attr');
      return route.fulfill({ json: { attr, rows: attr === 'deck' ? decks : [] } });
    });
    const asked: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes(`${PREFIX}/api/decks/drafts`)) asked.push(req.url());
    });
    page.on('console', (msg) => {
      if (msg.text().includes('[cardtable] the stats page')) console.log(`[w132b] page ${msg.type()}: ${msg.text()}`);
    });
    const answer = page.waitForResponse((res) => res.url().includes(`${PREFIX}/api/decks/drafts`), { timeout: 30_000 });

    // A new page, signed in: the lobby asked whoami before the stub, and keeps that answer.
    await page.goto('about:blank');
    await page.goto(`${stack.origin}${PREFIX}/#/profile`);
    const res = await answer;
    const body = await res.text();
    console.log(`[w132b] drafts answered ${String(res.status())} ${body}`);
    expect(res.status()).toBe(200);
    const answered = JSON.parse(body) as { drafts: Record<string, { name: string; format: { kind: string } | null }> };
    expect(answered.drafts[made.id]?.name).toBe(roomName);
    expect(answered.drafts[made.id]?.format?.kind).toBe('cube');

    const table = page.getByTestId('stats-decks-table');
    await expect(table).toBeVisible({ timeout: 30_000 });
    const row = table.locator(`[data-testid="stats-deck"][data-deck-id="${deckId}"]`);
    await expect(row.locator('[data-testid="tournament-format"]'), 'what the room drafts: its default cube').toBeVisible({ timeout: 15_000 });
    await expect(row.locator('.ct-stats-deck__name')).toHaveText(roomName);
    await expect(table.getByTestId('stats-deck'), 'one deck, not one per name').toHaveCount(1);
    await expect(table.locator('tbody tr').first().locator('td').nth(1), 'both names counted as one deck').toHaveText('4');

    expect(asked, 'one ask for the page').toHaveLength(1);
    expect(new URL(res.url()).searchParams.get('ids')).toBe(made.id);
    console.log(`[w132b] row: ${(await row.textContent()) ?? ''}`);
    await page.screenshot({ path: test.info().outputPath('w132b-drafted-deck-row.png'), fullPage: false });
  } finally {
    await stack.stop();
  }
});
