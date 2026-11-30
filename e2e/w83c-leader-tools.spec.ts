/**
 * The room leader's tools in a tournament (the operator, 2026-10-30: *"there is no concept of an admin
 * for now. the room leader is the admin"*), against the real built server and real Forge:
 * - **DQ a player:** their current match is a loss, every remaining pairing is a bye for its opponent,
 *   and they stay in the standings with their record, marked dropped;
 * - **Reset a game:** the game in play restarts from scratch with the same decks, the series score kept;
 * - each works whether the leader is seated or watching, each asks for a confirmation in the page, and
 *   nobody else may use them;
 * - an entrant who leaves the room mid-round has dropped out the same way, and their opponent's board
 *   ends on the result.
 *
 * All Random tournaments, set up through each member's own API calls (`w79d-tournament.spec.ts`'s way):
 * the field locks on the last Ready and each entrant's table page starts its game by itself.
 *
 * `[w83c]` lines are the evidence: match ids before and after, the results and the standings.
 */
import { expect, test, type Page } from '@playwright/test';

import { door, intoReplacedGame } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = (t: string) => (forge.ok ? t : `${t} — SKIPPED: ${forge.reason}`);
const PREFIX = '/cardtable';
const UI_TIMEOUT = 30_000;
const matchUrl = /#\/match\/(m-[0-9a-f]{12})$/;

interface RoomBody {
  members: { id: string; name: string }[];
  tables: { id: string; matchId: string | null; players: { memberId: string }[]; series: { wins: [number, number]; games: unknown[]; phase: string } }[];
  game: {
    pod: {
      phase: string;
      round: number;
      pairings: { tableId: string; players: [string, string] }[];
      results: { round: number; playerA: string; playerB: string | null; gamesA: number; gamesB: number }[];
      standings: { id: string }[];
      dropped?: string[];
    };
  };
}

async function call<T>(f: Friend, origin: string, method: 'GET' | 'POST' | 'PATCH', path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const res = await f.context.request.fetch(`${origin}${PREFIX}/api${path}`, { method, ...(method === 'GET' ? {} : { data: data ?? {} }) });
  return { status: res.status(), body: (await res.json().catch(() => null)) as T };
}

/** An All Random tournament `leader` creates; `entrants` sit at seats 0.. in order, then `ai` AI seats; everyone readies. */
async function tournament(origin: string, leader: Friend, members: Friend[], entrants: Friend[], ai: number): Promise<string> {
  await leader.page.goto(`${origin}${PREFIX}/`);
  const made = await call<{ id: string }>(leader, origin, 'POST', '/rooms', { name: `e2e w83c ${Date.now()}`, gameType: 'constructed-1v1', mode: 'random', modeOptions: { pool: 'modern' } });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const roomId = made.body.id;
  expect((await call(leader, origin, 'PATCH', `/rooms/${roomId}`, { settings: { tournament: true, tournamentDecks: 'per-round' } })).status).toBe(200);
  for (const m of members) if (m !== leader) expect((await call(m, origin, 'POST', `/rooms/${roomId}/join`)).status).toBe(200);
  // Entering seats people (`room/lobby.ts`'s `#autoSeat`); the seats below are the spec's own choice.
  for (const m of members) expect((await call(m, origin, 'POST', `/rooms/${roomId}/seats/stand`)).status).toBe(200);
  for (const [seat, e] of entrants.entries()) expect((await call(e, origin, 'POST', `/rooms/${roomId}/seats/sit`, { seat })).status).toBe(200);
  for (let seat = entrants.length; seat < entrants.length + ai; seat++) expect((await call(leader, origin, 'POST', `/rooms/${roomId}/seats/bot-on`, { seat })).status).toBe(200);
  // The e2e edge serves no `/session/whoami`: each browser is told its own member id, so its screens know whose seat and whose room it is.
  const { body } = await call<RoomBody>(leader, origin, 'GET', `/rooms/${roomId}`);
  for (const m of members) {
    const me = body.members.find((x) => x.name === `e2e-${m.name}`)!;
    await m.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: me.name } }));
  }
  for (const e of entrants) expect((await call(e, origin, 'POST', `/rooms/${roomId}/ready`, { ready: true })).status).toBe(200);
  return roomId;
}

/** The entrant's own current table, from the room. */
function tableOf(room: RoomBody, memberId: string): RoomBody['tables'][number] {
  const pairing = room.game.pod.pairings.find((p) => p.players.includes(memberId));
  const table = room.tables.find((t) => t.id === pairing?.tableId);
  if (table === undefined) throw new Error(`${memberId}: no table this round`);
  return table;
}

/** Into my table's game from its page: a round's first game carries its players in, a later one waits on the page's one way on; returns its match id. */
async function intoGame(p: Friend, origin: string, roomId: string, tableId: string): Promise<string> {
  await p.page.goto(`${origin}${PREFIX}/#/room/${roomId}/table/${tableId}`);
  const way = door(p.page);
  const arrived = (): boolean => matchUrl.test(p.page.url());
  await expect.poll(async () => arrived() || (await way.count()) === 1, { timeout: UI_TIMEOUT, message: `${p.name}: carried into the game, or the table page's one way on` }).toBe(true);
  // Between games of the series, the sideboard step first, on its own screen (a later game: never carried in).
  const sideboarding = !arrived() && (await door(p.page, 'sideboard').count()) === 1;
  if (sideboarding) await way.click();
  // The carry may still land while the press is on its way (the link leaves with the page): the URL below decides.
  else if (!arrived()) await Promise.race([way.click().catch(() => undefined), p.page.waitForURL(matchUrl, { timeout: UI_TIMEOUT })]);
  if (sideboarding) {
    await p.page.getByTestId('sideboard-ready').click({ timeout: UI_TIMEOUT });
    // Even alone against the AI, the next game does not open by itself.
    await p.page.getByTestId('game-result-enter').click({ timeout: UI_TIMEOUT });
  }
  await p.page.waitForURL(matchUrl, { timeout: UI_TIMEOUT });
  await expect(p.page.locator('[aria-label="Game board"]'), `${p.name}: in the game`).toBeVisible({ timeout: UI_TIMEOUT });
  return matchUrl.exec(p.page.url())![1]!;
}

/** The hub's card for the table `tableId`. */
const card = (page: Page, tableId: string) => page.locator(`[data-testid="pod-tables-row"][data-table-id="${tableId}"]`);

/** A table card's tools, behind its ⋯, in a modal: opened, or left open. */
async function tools(page: Page, tableId: string) {
  const more = card(page, tableId).getByTestId('pod-tables-row-more');
  if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
  return page.getByTestId('pod-tables-row-tools').getByRole('menu');
}

/** Offers, confirms and answers a leader tool on a table card. */
async function confirmOnCard(page: Page, tableId: string, offer: RegExp): Promise<void> {
  await (await tools(page, tableId)).getByRole('menuitem', { name: offer }).click();
  const confirm = page.getByTestId('pod-tables-row-tools').locator('.table-card__confirm');
  await expect(confirm, 'a destructive tool asks first').toBeVisible();
  await confirm.locator('[data-testid$="-yes"]').click();
  await expect(confirm).toHaveCount(0, { timeout: UI_TIMEOUT });
}

test(titled('a watching leader resets a game (the score stands, a fresh game follows) and DQs a player (a loss, byes after, marked in the standings); nobody else may'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(8 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const carol = await openFriend(browser, 'carol');
    const third = await openFriend(browser, 'drafter3');
    // Humans first (AF627): bob, carol and a third member (drafter3) in seats 0–2 and the AI in seat 3 pair bob with that member and
    // carol, the human left over, with the AI — bob's and carol's are two different tables.
    const roomId = await tournament(stack.origin, alice, [alice, bob, carol, third], [bob, carol, third], 1);
    const room = async () => (await call<RoomBody>(alice, stack.origin, 'GET', `/rooms/${roomId}`)).body;
    let r = await room();
    expect(r.game.pod.phase, 'the field locked').toBe('rounds');
    const id = (f: Friend) => r.members.find((m) => m.name === `e2e-${f.name}`)!.id;
    const [bobId, carolId] = [id(bob), id(carol)];
    const bobs = tableOf(r, bobId);
    const carols = tableOf(r, carolId);
    expect(bobs.id, 'bob and carol play at different tables').not.toBe(carols.id);
    expect(r.game.pod.pairings.find((p) => p.players.includes(carolId))!.players.some((id) => id.startsWith('ai:')), 'carol plays the AI').toBe(true);

    // Carol loses game 1, so a reset of game 2 has a score to keep.
    await intoGame(carol, stack.origin, roomId, carols.id);
    await carol.page.getByTestId('live-concede').click();
    await carol.page.getByTestId('live-concede-yes').click();
    await expect(carol.page.getByTestId('game-result')).toBeVisible({ timeout: UI_TIMEOUT });
    await expect.poll(async () => tableOf(await room(), carolId).series.wins, { timeout: UI_TIMEOUT }).toEqual([0, 1]);
    const game2 = await intoGame(carol, stack.origin, roomId, carols.id);
    const [bobGame] = await Promise.all([intoGame(bob, stack.origin, roomId, bobs.id), intoGame(third, stack.origin, roomId, bobs.id)]);

    // Nobody but the leader: no tool on a player's hub, and the server refuses one asked for.
    expect((await call(carol, stack.origin, 'POST', `/rooms/${roomId}/pod/dq`, { memberId: bobId })).status, 'a player may not DQ').toBe(403);
    expect((await call(carol, stack.origin, 'POST', `/rooms/${roomId}/tables/${bobs.id}/reset`)).status, 'a player may not reset').toBe(403);

    // The leader, watching, resets Carol's game 2.
    await alice.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
    await expect(card(alice.page, carols.id)).toBeVisible({ timeout: UI_TIMEOUT });
    await confirmOnCard(alice.page, carols.id, /^Reset game$/);
    // Carol's board lets go of the reset game and she is in a fresh game 2: a new match, the series still 0–1.
    await intoReplacedGame(carol.page, (hash) => matchUrl.test(hash) && !hash.endsWith(game2), UI_TIMEOUT);
    await expect(carol.page.locator('[aria-label="Game board"]'), 'carol: a fresh game').toBeVisible({ timeout: UI_TIMEOUT });
    r = await room();
    const afterReset = tableOf(r, carolId);
    console.log(`[w83c] reset: ${game2} -> ${afterReset.matchId} series ${JSON.stringify(afterReset.series)}`);
    expect(afterReset.matchId).not.toBe(game2);
    expect(afterReset.series).toMatchObject({ wins: [0, 1], phase: 'playing' });
    expect(afterReset.series.games, 'the reset game is not counted').toHaveLength(1);
    await expect(card(alice.page, carols.id).locator('.swiss__score')).toHaveText(['0', '1']);

    // The leader DQs Bob mid-game: his board ends on the result, his match a 0–2 loss.
    await confirmOnCard(alice.page, bobs.id, /^DQ e2e-bob$/);
    await expect(bob.page.getByTestId('game-result'), 'bob: his game ends at once').toBeVisible({ timeout: 15_000 });
    r = await room();
    console.log(`[w83c] after DQ: results ${JSON.stringify(r.game.pod.results)} dropped ${JSON.stringify(r.game.pod.dropped)} (game ${bobGame})`);
    expect(r.game.pod.dropped).toEqual([bobId]);
    const lost = r.game.pod.results.find((x) => x.round === 1 && (x.playerA === bobId || x.playerB === bobId))!;
    expect(lost.playerA === bobId ? [lost.gamesA, lost.gamesB] : [lost.gamesB, lost.gamesA], 'a loss').toEqual([0, 2]);

    // Carol finishes round 1; round 2 does not pair Bob, and the odd field left gives one bye.
    await carol.page.getByTestId('live-concede').click();
    await carol.page.getByTestId('live-concede-yes').click();
    await expect.poll(async () => (await room()).game.pod.round, { timeout: UI_TIMEOUT }).toBeGreaterThan(1);
    r = await room();
    console.log(`[w83c] round 2: pairings ${JSON.stringify(r.game.pod.pairings)} results ${JSON.stringify(r.game.pod.results.filter((x) => x.round === 2))}`);
    expect(r.game.pod.pairings.flatMap((p) => p.players)).not.toContain(bobId);
    expect(r.game.pod.results.filter((x) => x.round === 2 && (x.playerA === bobId || x.playerB === bobId)), 'his record is kept as it was').toEqual([]);
    // The field he left is odd and its bye is the AI's, which the room's page does not draw (a bot's game with no person, w132 #18).
    expect(r.game.pod.pairings.flatMap((p) => p.players).sort(), 'the two people left play each other; the AI sits out').toEqual([carolId, id(third)].sort());

    // The standings keep him, marked.
    await alice.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
    const dropped = alice.page.locator('[data-testid^="pod-standings-row-"][data-dropped]');
    await expect(dropped, 'one row marked dropped').toHaveCount(1, { timeout: UI_TIMEOUT });
    await expect(dropped).toContainText('e2e-bob');
    await expect(alice.page.getByTestId(/^pod-standings-row-\d+$/)).toHaveCount(4);
  } finally {
    await stack.stop();
  }
});

test(titled('a seated leader resets their own game and both seats are back in a fresh one; an opponent who leaves the room is a drop, and the board ends on the result'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(6 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const roomId = await tournament(stack.origin, alice, [alice, bob], [alice, bob], 0);
    const room = async () => (await call<RoomBody>(alice, stack.origin, 'GET', `/rooms/${roomId}`)).body;
    const r = await room();
    const bobId = r.members.find((m) => m.name === 'e2e-bob')!.id;
    const table = tableOf(r, bobId);
    await Promise.all([intoGame(alice, stack.origin, roomId, table.id), intoGame(bob, stack.origin, roomId, table.id)]);
    const game1 = tableOf(await room(), bobId).matchId!;

    // Alice, seated, steps out to the hub and resets it there; Bob's board lets go of the reset game for the fresh one, and hers starts from her table.
    await alice.page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
    await expect(card(alice.page, table.id)).toBeVisible({ timeout: UI_TIMEOUT });
    await expect((await tools(alice.page, table.id)).getByRole('menuitem', { name: /^Drop match$/ }), 'her own tools beside the leader’s').toBeVisible();
    await confirmOnCard(alice.page, table.id, /^Reset game$/);
    await intoGame(alice, stack.origin, roomId, table.id);
    await intoReplacedGame(bob.page, (hash) => matchUrl.test(hash) && !hash.endsWith(game1), UI_TIMEOUT);
    await expect(bob.page.locator('[aria-label="Game board"]'), 'bob: in the fresh game').toBeVisible({ timeout: UI_TIMEOUT });
    expect(matchUrl.exec(alice.page.url())![1], 'both in the same fresh game').toBe(matchUrl.exec(bob.page.url())![1]);
    const after = tableOf(await room(), bobId);
    console.log(`[w83c] seated reset: ${game1} -> ${after.matchId} series ${JSON.stringify(after.series)}`);
    expect(after.series).toMatchObject({ wins: [0, 0], phase: 'playing' });

    // Bob leaves the room mid-game: a drop. Alice's board ends on her win within seconds.
    expect((await call(bob, stack.origin, 'POST', `/rooms/${roomId}/leave?drop=1`)).status).toBe(200);
    await expect(alice.page.getByTestId('game-result'), 'alice: the game ends on the leave').toBeVisible({ timeout: 15_000 });
    await expect(alice.page.getByTestId('game-result')).toHaveAttribute('data-result', 'victory');
    const done = await room();
    console.log(`[w83c] after leave: ${JSON.stringify(done.game.pod)}`);
    expect(done.game.pod.dropped).toEqual([bobId]);
    expect(done.game.pod.results).toHaveLength(1);
    expect(done.game.pod.phase).toBe('done');
  } finally {
    await stack.stop();
  }
});
