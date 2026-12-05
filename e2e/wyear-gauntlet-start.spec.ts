/**
 * A Gauntlet room readied over the API never asks for a match during its ban/pick.
 *
 * A Gauntlet seat's Ready is its table seat's (`games/magic/server/src/http/routes.ts`'s `seated`), so the
 * table reads both players ready from the moment both seats ready, long before the Gauntlet deals.
 * The room screen starts a match off that readiness in every mode but the Gauntlet. A page that knew
 * the table before its room record once asked `POST /api/play/matches`, the server refused it (409),
 * and the room showed Try again over the ban/pick.
 *
 * `apps/ui/src/screens/RoomRoute.tsx` now reads the room record before it mounts Magic's room screen,
 * so no table read can come first. Here Alice's room record is held while both seats ready: her page
 * reads no table and asks for no match. Then it lands; the Gauntlet's board is drawn, the Gauntlet is
 * still before its deal, and nothing asked for a match. No Forge: no match starts.
 * `[wyear-gauntlet-start]` lines are the evidence.
 */
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

import type { GauntletView } from '../packages/shared/src/gauntlet.ts';
import { EDGE_ORIGIN, PREFIX, SESSION_COOKIE } from './identities.ts';
import { keepPrefsLocal } from './prefsLocal.ts';

interface Seat {
  context: BrowserContext;
  page: Page;
  call: <T>(method: 'GET' | 'POST', path: string, data?: unknown) => Promise<{ status: number; body: T }>;
}

async function send<T>(request: APIRequestContext, method: 'GET' | 'POST', path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const res = method === 'GET' ? await request.get(`${EDGE_ORIGIN}${PREFIX}/api${path}`) : await request.post(`${EDGE_ORIGIN}${PREFIX}/api${path}`, { data: data ?? {} });
  return { status: res.status(), body: (await res.json()) as T };
}

async function seatFor(browser: Browser, name: string): Promise<Seat> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([{ name: SESSION_COOKIE, value: name, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' }]);
  await keepPrefsLocal(context, EDGE_ORIGIN);
  const page = await context.newPage();
  return { context, page, call: (method, path, data) => send(context.request, method, path, data) };
}

test('a Gauntlet readied over the API: a page holding no room record reads no table and asks for no match', async ({ browser }) => {
  test.setTimeout(90_000);
  const alice = await seatFor(browser, 'alice');
  const bob = await seatFor(browser, 'bob');
  try {
    await alice.page.goto(`${PREFIX}/`);
    const created = await alice.call<{ id: string }>('POST', '/rooms', {
      name: `e2e gauntlet start ${Date.now()}`,
      gameType: 'constructed-1v1',
      mode: 'gauntlet',
      modeOptions: { family: 'modern', year: 2012 },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const roomId = created.body.id;
    expect((await bob.call('POST', `/rooms/${roomId}/join`)).status).toBe(200);
    for (const seat of [alice, bob]) expect((await seat.call('POST', `/tables/rooms/${roomId}/sit`)).status).toBe(200);

    const asked: string[] = [];
    alice.page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/api/play/matches')) asked.push(req.postData() ?? '');
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await alice.page.route(
      (url) => url.pathname.endsWith(`/api/rooms/${roomId}`),
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        held += 1;
        await released;
        return route.fallback();
      },
    );
    let tableReads = 0;
    alice.page.on('request', (request) => {
      if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith(`/api/tables/rooms/${roomId}`)) tableReads += 1;
    });

    await alice.page.goto(`${PREFIX}/#/room/${roomId}`);
    await expect.poll(() => held, { timeout: 20_000, message: 'her room read is held' }).toBeGreaterThan(0);
    for (const seat of [alice, bob]) expect((await seat.call<GauntletView>('POST', `/tables/rooms/${roomId}/gauntlet/ready`, { ready: true })).status).toBe(200);
    // Both seats are ready at the table; her page still has no room record. Give it time to do
    // anything it would do about that, then two frames and a task.
    await alice.page.waitForTimeout(2_000);
    await alice.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))));
    console.log(`[wyear-gauntlet-start] room read held (${held}): ${tableReads} table read(s); asked so far ${JSON.stringify(asked)}`);
    expect(tableReads, 'no table read before her room record').toBe(0);
    expect(asked, 'no match asked before her room record').toEqual([]);
    release();

    // Her room record lands: the Gauntlet's own board is drawn, and it is the Gauntlet's to start.
    await expect(alice.page.getByTestId('gauntlet-pool').getByTestId('gauntlet-deck')).toHaveCount(10, { timeout: 20_000 });
    const phase = (await alice.call<GauntletView>('GET', `/tables/rooms/${roomId}/gauntlet`)).body.phase;
    console.log(`[wyear-gauntlet-start] gauntlet phase ${phase}; match asks ${JSON.stringify(asked)}`);
    expect(['reveal', 'banpick'], 'still before the Gauntlet deals').toContain(phase);
    expect(asked, 'nothing asked for a match before the Gauntlet dealt').toEqual([]);
    await expect(alice.page.getByTestId('start-retry')).toHaveCount(0);
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});
