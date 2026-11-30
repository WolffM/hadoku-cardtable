/**
 * A round's first game carries its two players into it, once (the operator, 2026-10-19: *"the initial
 * force into the game should only happen once when the game starts"*). At Cardtable Draft Major #1 every
 * round's first game opened while its players stood outside it, each waiting on their own Enter game,
 * and the opponent sat on Play/Draw and Keep meanwhile, once for over four minutes.
 *
 * Alice and Bob play a locked-deck Classic tournament; Carol is in the room and never sits. Alice opens
 * her table's page first, then goes back to the hub. Bob's arrival at the table starts the game, and
 * both are carried onto its board with no press: Bob from the table's page, Alice from the hub. Carol,
 * watching from the hub, is moved nowhere. Alice goes back to the hub by choice and stays, through a
 * reload: a game she has been at is never walked into again. Game 2 and later wait for the player's own
 * press (`room-hub.spec.ts`, `table-door-walk.spec.ts`).
 *
 * Every page records each address it is on and every press on a table's way in, so "carried" is read
 * off the page's own history: no press of a door, and the game's address straight after.
 */
import { expect, test, type Page } from '@playwright/test';
import { sitPodAt } from './podSeats.ts';

import { PREFIX } from './identities.ts';
import { litCard, makeTitled, ROOM_PAGE, toMyTable, resizeWindow, roomIdFromAddress } from './play/board.ts';
import { openFriend, type Friend as Player } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { pickRadio } from './click-trail.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const matchUrl = /#\/match\/(m-[0-9a-f]{12})$/;

interface Trail {
  hashes: string[];
  doorPresses: number;
}

/** Every address this page has been on, and how many times a table's way in (`a[data-door]`) was pressed. */
async function trail(page: Page): Promise<Trail> {
  return page.evaluate(() => {
    const w = window as unknown as { __hashes?: string[]; __doorPresses?: number };
    return { hashes: w.__hashes ?? [], doorPresses: w.__doorPresses ?? 0 };
  });
}

async function recordTrail(p: Player): Promise<void> {
  await p.context.addInitScript(() => {
    const w = window as unknown as { __hashes: string[]; __doorPresses: number };
    const seen = (): void => void w.__hashes.push(`${location.pathname}${location.hash}`);
    w.__hashes = [];
    w.__doorPresses = 0;
    seen();
    for (const method of ['pushState', 'replaceState'] as const) {
      const real = history[method].bind(history);
      history[method] = (...args: Parameters<History['pushState']>) => {
        real(...args);
        seen();
      };
    }
    addEventListener('hashchange', seen);
    addEventListener('popstate', seen);
    addEventListener(
      'click',
      (e) => {
        if (e.target instanceof Element && e.target.closest('a[data-door]') !== null) w.__doorPresses += 1;
      },
      true,
    );
  });
}

/** `/session/whoami` answers with this member's own id (`tournament.spec.ts`'s own fix), then a reload. */
async function routeRealIdentity(p: Player, roomId: string): Promise<void> {
  const roomBody = (await p.page.evaluate(
    (id) => fetch(`${window.location.pathname.replace(/(\/room\/[^/]+)?\/?$/, '/')}api/rooms/${id}`).then((r) => r.json()),
    roomId,
  )) as { members: { id: string; name: string }[] };
  const me = roomBody.members.find((m) => m.name === `e2e-${p.name}`);
  if (me === undefined) throw new Error(`${p.name}: not found among the room’s own members`);
  await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: `e2e-${p.name}` } }));
  await p.page.reload();
  await resizeWindow(p.page, { width: 1280, height: 800 });
}

async function sitPickReady(p: Player, seat: number): Promise<void> {
  await sitPodAt(p.page, seat);
  await expect(p.page.getByTestId('seat-stand'), `${p.name}: holds a pod seat`).toBeVisible({ timeout: UI_TIMEOUT });
  await p.page.getByTestId('deck-mine').getByTestId('deck-option').first().click();
  await expect(p.page.getByTestId('ready-toggle'), `${p.name}: a legal deck enables Ready`).toBeEnabled({ timeout: UI_TIMEOUT });
  await p.page.getByTestId('ready-toggle').click();
}

test(titled('a round’s first game carries both its players onto its board once, from the table’s page and from the hub; a watcher is moved nowhere, and a player back on the hub stays there'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(6 * 60_000);

  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const carol = await openFriend(browser, 'carol');
    for (const p of [alice, bob, carol]) await recordTrail(p);
    await alice.page.goto(`${stack.origin}${PREFIX}/`);
    await submitCreateRoom(alice.page, { name: `e2e first game ${Date.now()}`, gameType: 'constructed-1v1', mode: 'classic' });
    const roomId = await roomIdFromAddress(alice.page);
    const roomUrl = `${stack.origin}${PREFIX}/#/room/${roomId}`;
    for (const p of [bob, carol]) {
      await p.page.goto(roomUrl);
      await expect(p.page.getByTestId('constructed'), `${p.name}: joined the room`).toBeVisible({ timeout: UI_TIMEOUT });
    }
    for (const p of [alice, bob, carol]) await routeRealIdentity(p, roomId);

    await pickRadio(alice.page, 'room-event-tournament', 'the app took the choice');
    for (const p of [alice, bob]) await expect(p.page.getByTestId('tournament-lobby'), `${p.name}: the pod lobby`).toBeVisible({ timeout: UI_TIMEOUT });
    await sitPickReady(alice, 0);
    await sitPickReady(bob, 1);

    /* ── paired: nobody is moved before a game exists ── */
    for (const p of [alice, bob]) await expect(litCard(p.page), `${p.name}: their own table is lit on the hub`).toHaveCount(1, { timeout: UI_TIMEOUT });
    await expect(carol.page.getByTestId('pod-rounds'), 'carol: the hub').toBeVisible({ timeout: UI_TIMEOUT });

    /* ── alice at her table first, then back to the hub; bob's arrival starts the game ── */
    expect(await toMyTable(alice.page, UI_TIMEOUT), 'alice: her card opens her table’s page').toBe('table');
    await expect(alice.page.getByTestId('table-status-waiting'), 'alice: first at the table, it waits on bob').toContainText('e2e-bob', { timeout: UI_TIMEOUT });
    await alice.page.getByTestId('table-hub').click();
    await expect(alice.page, 'alice: back on the hub').toHaveURL(ROOM_PAGE, { timeout: UI_TIMEOUT });
    expect(await toMyTable(bob.page, UI_TIMEOUT), 'bob: his card opens the same table’s page').not.toBe('sideboard');

    /* ── both carried onto the board, with no press of a door ── */
    for (const p of [alice, bob]) {
      await p.page.waitForURL(matchUrl, { timeout: 2 * UI_TIMEOUT });
      await expect(p.page.locator('[aria-label="Game board"]'), `${p.name}: on the board`).toBeVisible({ timeout: UI_TIMEOUT });
      await expect(p.page.locator('.live[data-role="watcher"]'), `${p.name}: in their seat, not watching`).toHaveCount(0);
    }
    const matchId = matchUrl.exec(alice.page.url())![1]!;
    expect(matchUrl.exec(bob.page.url())![1], 'the same game').toBe(matchId);
    const [a, b] = await Promise.all([alice, bob].map((p) => trail(p.page)));
    console.log(`[w132a] carried: alice ${JSON.stringify(a)} bob ${JSON.stringify(b)}`);
    expect(a.doorPresses, 'alice pressed no way in').toBe(0);
    expect(b.doorPresses, 'bob pressed no way in').toBe(0);
    const intoGame = (t: Trail): string | undefined => t.hashes[t.hashes.findIndex((h) => matchUrl.test(h)) - 1];
    expect(intoGame(a), 'alice was carried from the hub').toMatch(/\/room\/r-[0-9a-f]+(#\/room\/r-[0-9a-f]+)?$/);
    expect(intoGame(b), 'bob was carried from the table’s page').toMatch(/\/table\/t-[0-9a-f]+$/);

    /* ── carol, never seated: moved nowhere ── */
    await carol.page.waitForTimeout(2_000);
    const c = await trail(carol.page);
    expect(c.hashes.some((h) => matchUrl.test(h)), 'carol was never carried into the game').toBe(false);
    await expect(carol.page, 'carol: still on the hub').toHaveURL(ROOM_PAGE);
    await expect(carol.page.getByTestId('pod-tables-watch'), 'carol watches from the hub').toHaveAttribute('href', `#/match/${matchId}`);

    /* ── alice back on the hub by choice: she stays, through a reload ── */
    await alice.page.evaluate((hash) => (window.location.hash = hash), `#/room/${roomId}`);
    await expect(alice.page.getByTestId('pod-rounds'), 'alice: the hub').toBeVisible({ timeout: UI_TIMEOUT });
    await alice.page.waitForTimeout(3_000);
    await expect(alice.page, 'alice stays on the hub').toHaveURL(ROOM_PAGE);
    await alice.page.reload();
    await expect(alice.page.getByTestId('pod-rounds'), 'alice: the hub, after a reload').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(alice.page.getByTestId('pod-tables-play'), 'her way back is her own press').toHaveText('Return to game', { timeout: UI_TIMEOUT });
    await alice.page.waitForTimeout(3_000);
    await expect(alice.page, 'a game she has been at never walks her back in').toHaveURL(ROOM_PAGE);
  } finally {
    await stack.stop();
  }
});
