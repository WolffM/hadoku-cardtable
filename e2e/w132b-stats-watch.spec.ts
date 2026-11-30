/**
 * Wave 132 #54: the stats link every kept replay and show your past games. A real match is played to
 * its end and recorded; the stats store (prefs-api, stubbed here) answers that match and one this
 * server never recorded. On Your profile and on the Leaderboard the recorded match's row ends with
 * Watch, which opens its replay, the other row with nothing; the page asks the real server's
 * `GET /api/replays/stored` once for the page's rows. Your own recent matches are read unrated,
 * another player's rated only.
 *
 * `[w132b]` lines are the evidence: what the stored route answered and the rows the page drew.
 */
import { expect, test, type Page, type Request } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled } from './play/board.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const totals = (wins: number, losses: number) => ({ games: wins + losses, wins, losses, draws: 0 });
/** A match the stats store holds and this server never recorded. */
const UNRECORDED = 'm-w132b-not-recorded';

const seat = (n: number, name: string, isMe: boolean, outcome: 'win' | 'loss') => ({
  seat: n,
  kind: 'user' as const,
  name,
  isMe,
  placement: outcome === 'win' ? 1 : 2,
  outcome,
  ratingBefore: 1500,
  ratingAfter: 1500,
  attrs: { deck: 'Test deck', colors: ['G'] },
  counters: {},
});

const matchView = (matchId: string, endedAt: number) => ({
  matchId,
  gameId: 'cardtable',
  mode: 'constructed',
  startedAt: endedAt - 600_000,
  endedAt,
  rated: false,
  attrs: { endReason: 'concede', format: 'free' },
  counters: { turns: 1 },
  seats: [seat(0, 'alice', true, 'win'), seat(1, 'bob', false, 'loss')],
});

async function storedAnswer(page: Page, ids: readonly string[]): Promise<string[]> {
  return page.evaluate(async (url) => ((await (await fetch(url, { credentials: 'same-origin' })).json()) as { stored: string[] }).stored, `${PREFIX}/api/replays/stored?ids=${ids.join(',')}`);
}

test(titled('a kept replay ends its stats row with Watch, and your profile lists your unrated games'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(5 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { bob, alice, matchId } = await startScenarioMatch(browser, stack, 'w67-outlines');
    await bob.page.getByTestId('live-concede').click();
    await bob.page.getByTestId('live-concede-yes').click();
    await expect(alice.page.getByTestId('game-result'), 'the match ends').toBeVisible({ timeout: 30_000 });
    await expect.poll(() => storedAnswer(alice.page, [matchId, UNRECORDED]), { timeout: 30_000, message: 'the recording is kept' }).toEqual([matchId]);

    const { page, context } = alice;
    await context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: 'e2e-alice-id', userType: 'member', name: 'alice' } }));
    const now = Date.now();
    const matches = [matchView(matchId, now - 60_000), matchView(UNRECORDED, now - 3_600_000)];
    const feeds: URL[] = [];
    await context.route('**/prefs/api/v1/_games/**', (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/_games\/cardtable/, '');
      if (path === '/profile') return route.fulfill({ json: { name: url.searchParams.get('player') ?? 'alice', isMe: !url.searchParams.has('player'), totals: totals(1, 1), ratings: [], counters: {}, lastPlayedAt: now } });
      if (path === '/matches') {
        if (url.searchParams.get('limit') === '10') feeds.push(url);
        return route.fulfill({ json: { matches, nextBefore: null } });
      }
      if (path === '/leaderboard') return route.fulfill({ json: { by: url.searchParams.get('by'), rows: [] } });
      return route.fulfill({ json: { attr: url.searchParams.get('attr'), rows: [] } });
    });
    const asked: Request[] = [];
    page.on('request', (req) => {
      if (req.url().includes(`${PREFIX}/api/replays/stored`)) asked.push(req);
    });

    // A new page, signed in: the match's page asked whoami before the stub, and keeps that answer.
    await page.goto('about:blank');
    const answer = page.waitForResponse((res) => res.url().includes(`${PREFIX}/api/replays/stored`), { timeout: 30_000 });
    await page.goto(`${stack.origin}${PREFIX}/#/profile`);
    const recent = page.getByTestId('stats-recent');
    const watched = recent.locator(`[data-match="${matchId}"]`);
    const watch = watched.getByTestId('stats-watch');
    await expect(watch).toBeVisible({ timeout: 30_000 });
    await expect(watch).toHaveText('Watch');
    await expect(watch).toHaveAttribute('href', `#/replay/${matchId}`);
    await expect(recent.locator(`[data-match="${UNRECORDED}"]`), 'the unrecorded match is listed').toBeVisible();
    await expect(recent.locator(`[data-match="${UNRECORDED}"]`).getByTestId('stats-watch'), 'and offers no Watch').toHaveCount(0);

    const res = await answer;
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ stored: [matchId] });
    expect(new URL(res.url()).searchParams.get('ids')?.split(',').sort(), 'one ask names the page’s rows').toEqual([matchId, UNRECORDED].sort());
    expect(asked, 'one ask for the page').toHaveLength(1);
    const own = feeds.filter((u) => !u.searchParams.has('player'));
    expect(own.length, 'your recent matches are read').toBeGreaterThan(0);
    expect(own.map((u) => u.searchParams.get('rated')), 'unrated').toEqual(own.map(() => null));
    console.log(`[w132b] stored answered ${body}; Your profile row: ${(await watched.textContent()) ?? ''}`);
    await page.screenshot({ path: test.info().outputPath('w132b-profile-watch.png'), fullPage: false });

    await watch.click();
    await expect(page).toHaveURL(new RegExp(`#/replay/${matchId}$`));
    await expect(page.getByTestId('replay'), 'Watch opens the replay').toBeVisible({ timeout: 30_000 });
    console.log(`[w132b] Watch opened ${page.url()}`);

    await page.goto(`${stack.origin}${PREFIX}/#/stats`);
    await expect(page.getByTestId('stats-history').locator(`[data-match="${matchId}"]`).getByTestId('stats-watch'), 'the Leaderboard’s row too').toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('stats-history').getByTestId('stats-watch')).toHaveCount(1);

    feeds.length = 0;
    await page.goto(`${stack.origin}${PREFIX}/#/stats/bob`);
    await expect(page.getByTestId('stats-recent').locator(`[data-match="${matchId}"]`)).toBeVisible({ timeout: 30_000 });
    const bobs = feeds.filter((u) => u.searchParams.get('player') === 'bob');
    expect(bobs.length, 'bob’s recent matches are read').toBeGreaterThan(0);
    expect(bobs.map((u) => u.searchParams.get('rated')), 'another player’s are rated only').toEqual(bobs.map(() => '1'));
    console.log('[w132b] the Leaderboard row has Watch; bob’s profile reads rated=1');
  } finally {
    await stack.stop();
  }
});
