/**
 * A room with two live tables: whoever is in it may watch any of its games and come back, and every
 * board keeps the room's one chat.
 *
 * - The operator, 2026-10-23: *"even people who are seated and have an active game to play should be
 *   able to spectate other people and their games"*. A player whose own game is live opens the other
 *   table's game by its link and is a watcher there, with nothing of a seat; their own game's link puts
 *   them back in their seat with its controls.
 * - A watcher moves from one table's board to the other's by its link.
 * - The operator, 2026-11-11: *"rooms should maintain their chat"*. The room’s page and both boards join the
 *   same chat room, the room's own.
 *
 * A room's tables beyond its first come from a tournament's pairings, so the room is an All Random
 * tournament of four (dealt decks, so nobody loads one): round 1 pairs them onto two tables, and both
 * games start. Erin is in the room and never sits. A watcher carried into a game from a plain room, and back out, is `watcher-leave.spec.ts`;
 * the hub's own Watch is `room-hub.spec.ts`.
 *
 * ## Proving "the same room chat"
 *
 * This harness runs our server and our Forge and nothing else: there is no watchparty backend behind
 * `/watchparty`, so the chat's socket never connects and nothing it would send reaches a wire this
 * spec can read. What does fire with no backend is watchparty's own debug log of the join,
 * `d("room-chrome", "Joining room", { roomKey: e, … })` (`room-chrome.js`), a synchronous `console.log`
 * the moment the chat mounts, gated on `localStorage['wp:debug']` and read fresh on each call. Set
 * before Erin's first navigation and read back off her `console` events, it is a direct read of the key
 * `RoomShell` computed for each screen. One key per room (`cardtable-<roomId>`) is the rule; one per
 * match (`cardtable-m-<matchId>`) is what it replaced.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS and
 * its title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { enterFromTablePage, makeTitled, resizeWindow } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const MATCH = /#\/match\/(m-[0-9a-f]{12})$/;

/** `@wolffm/watchparty-ui`'s chat compose box: no `data-testid`, but a stable accessible placeholder. */
const chatBoxOf = (page: Page) => page.getByPlaceholder('Send a message');

const board = (page: Page) => page.locator('[aria-label="Game board"]');
const watching = (page: Page) => page.locator('.live[data-role="watcher"]');

/** Opens a match on this page by its link, in-page, as a link press does. */
async function openMatch(page: Page, matchId: string): Promise<void> {
  await page.evaluate((hash) => (window.location.hash = hash), `#/match/${matchId}`);
  await page.waitForURL(new RegExp(`#/match/${matchId}$`), { timeout: UI_TIMEOUT });
}

/**
 * Every `roomKey` watchparty's chat logs joining on `page`, from now on: see the header for why this is a
 * console read. The flag is set by an init script, so the app's very first render on the next
 * navigation already sees it.
 */
async function watchChatJoins(page: Page): Promise<string[]> {
  await page.context().addInitScript(() => {
    try {
      window.localStorage.setItem('wp:debug', 'true');
    } catch {
      // No localStorage (a locked-down profile): the flag stays off, and the capture below stays empty, which the spec reports.
    }
  });
  const keys: string[] = [];
  page.on('console', (msg) => {
    const m = /"roomKey":"([^"]+)"/.exec(msg.text());
    if (m) keys.push(m[1]!);
  });
  return keys;
}

forgeTest(titled('a room with two live tables: a seated player watches the other game and comes back to her seat, a watcher moves between boards, and every board keeps the room’s one chat'), async ({ browser, stack }) => {
  test.setTimeout(8 * 60_000);

  const players: Friend[] = [];
  for (const name of ['alice', 'bob', 'carol', 'dana']) players.push(await openFriend(browser, name));
  const [alice] = players as [Friend, ...Friend[]];
  const erin = await openFriend(browser, 'erin');
  const chatJoins = await watchChatJoins(erin.page);

  /* ── an All Random tournament of four; round 1 is two tables ── */
  const [, bob, carol, dana] = players as [Friend, Friend, Friend, Friend];
  const call = async <T>(f: Friend, method: 'GET' | 'POST' | 'PATCH', path: string, data?: unknown): Promise<{ status: number; body: T }> => {
    const res = await f.context.request.fetch(`${stack.origin}${PREFIX}/api${path}`, { method, ...(method === 'GET' ? {} : { data: data ?? {} }) });
    return { status: res.status(), body: (await res.json().catch(() => null)) as T };
  };
  await alice.page.goto(`${stack.origin}${PREFIX}/`);
  const made = await call<{ id: string }>(alice, 'POST', '/rooms', { name: `e2e two tables ${Date.now()}`, gameType: 'constructed-1v1', mode: 'random', modeOptions: { pool: 'modern' } });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const roomId = made.body.id;
  expect((await call(alice, 'PATCH', `/rooms/${roomId}`, { settings: { tournament: true, tournamentDecks: 'per-round' } })).status).toBe(200);
  for (const p of [bob, carol, dana, erin]) expect((await call(p, 'POST', `/rooms/${roomId}/join`)).status, `${p.name}: joined the room`).toBe(200);
  // Joining seats a newcomer: everyone stands, the four take seats 0 to 3, and erin stays standing.
  for (const p of [...players, erin]) expect((await call(p, 'POST', `/rooms/${roomId}/seats/stand`)).status).toBe(200);
  for (const [seat, p] of players.entries()) expect((await call(p, 'POST', `/rooms/${roomId}/seats/sit`, { seat })).status, `${p.name}: seat ${seat}`).toBe(200);
  // The e2e edge serves no `/session/whoami`: each browser is told its own member id, so its screens know whose seat it is.
  const { body: room } = await call<{ members: { id: string; name: string }[] }>(alice, 'GET', `/rooms/${roomId}`);
  for (const p of [...players, erin]) {
    const me = room.members.find((m) => m.name === `e2e-${p.name}`)!;
    await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: me.name } }));
  }
  for (const p of players) expect((await call(p, 'POST', `/rooms/${roomId}/ready`, { ready: true })).status, `${p.name}: ready`).toBe(200);

  const { body: locked } = await call<{ game: { pod: { phase: string; pairings: { tableId: string; players: string[] }[] } } }>(alice, 'GET', `/rooms/${roomId}`);
  expect(locked.game.pod.phase, 'the field locked').toBe('rounds');
  const tableOf = new Map<Friend, string>();
  for (const p of players) {
    const id = room.members.find((m) => m.name === `e2e-${p.name}`)!.id;
    tableOf.set(p, locked.game.pod.pairings.find((x) => x.players.includes(id))!.tableId);
  }
  const tables = [...new Set(tableOf.values())];
  expect(tables, 'round 1 is two tables').toHaveLength(2);

  // Erin, in the room and holding no seat, sees both tables on its page.
  await resizeWindow(erin.page, { width: 1280, height: 800 });
  await erin.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
  await expect(erin.page.getByTestId('pod-tables-row'), 'erin: the round’s two tables').toHaveCount(2, { timeout: UI_TIMEOUT });
  await expect(erin.page.locator('[data-testid^="pod-seat-"][data-mine]'), 'erin holds no seat').toHaveCount(0);

  // A round's first game starts once both its players are at the table, so all four go at once.
  await Promise.all(players.map(async (p) => {
    await p.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}/table/${tableOf.get(p)!}`);
    await enterFromTablePage(p.page, MATCH, UI_TIMEOUT);
  }));
  const matchOf = new Map<string, string>();
  for (const p of players) {
    await expect(board(p.page), `${p.name}: in their own game`).toBeVisible({ timeout: UI_TIMEOUT });
    matchOf.set(tableOf.get(p)!, MATCH.exec(p.page.url())![1]!);
  }
  const [mine, other] = [matchOf.get(tableOf.get(alice)!)!, matchOf.get(tables.find((t) => t !== tableOf.get(alice))!)!];
  expect(mine, 'two games, one per table').not.toBe(other);
  console.log(`[w71-boards] room ${roomId}: alice's game ${mine}, the other table's ${other}`);

  /* ── alice, her own game live, watches the other table's and comes back to hers ── */
  await openMatch(alice.page, other);
  await expect(watching(alice.page), 'alice watches the other table').toBeVisible({ timeout: UI_TIMEOUT });
  await expect(alice.page.getByTestId('live-concede'), 'nothing of a seat at a table she is not at').toHaveCount(0);
  await openMatch(alice.page, mine);
  await expect(board(alice.page), 'alice is back at her table').toBeVisible({ timeout: UI_TIMEOUT });
  await expect(watching(alice.page), 'her own seat, not a watcher’s').toHaveCount(0);
  await expect(alice.page.getByTestId('live-concede'), 'her seat’s own controls are back').toBeVisible({ timeout: UI_TIMEOUT });

  /* ── erin, never seated, moves from one board to the other by their links, the room's chat beside each ── */
  await openMatch(erin.page, mine);
  await expect(watching(erin.page), 'erin watches alice’s table').toBeVisible({ timeout: UI_TIMEOUT });
  await expect(chatBoxOf(erin.page), 'erin’s chat is up beside the board').toBeVisible({ timeout: UI_TIMEOUT });
  const switched = Date.now();
  await openMatch(erin.page, other);
  await expect(watching(erin.page), 'erin watches the other table').toBeVisible({ timeout: UI_TIMEOUT });
  await expect(board(erin.page), 'the other table’s board').toBeVisible({ timeout: UI_TIMEOUT });
  console.log(`[w71-switch-ms] ${Date.now() - switched}`);
  await expect(chatBoxOf(erin.page), 'and the chat beside it').toBeVisible({ timeout: UI_TIMEOUT });
  for (const p of players) await expect(board(p.page), `${p.name}: their own game is untouched by the watchers`).toBeVisible();

  /* ── one chat for the room: the room’s page and both boards ── */
  console.log(`[w71-boards] erin's chat joins: ${JSON.stringify(chatJoins)}`);
  expect(chatJoins.length, 'erin’s chat joined at all').toBeGreaterThan(0);
  expect(new Set(chatJoins), `erin’s chat joins: ${JSON.stringify(chatJoins)}`).toEqual(new Set([`cardtable-${roomId}`]));
});
