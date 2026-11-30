/**
 * The room's page draws what a person played (the operator, 2026-11-29: *"i dont want bots to show here if
 * they did not play"*): no game between two bots, in the bracket, at a table or in the round's progress,
 * and no standings row or podium place for a bot who never met a person, in every phase. The server sends
 * the room that way (`room/pods.ts`'s `podForPeople`, on every room body), so the body is read first and the
 * page is held to it.
 *
 * - The seeded eight-entrant rooms (one person, seven bots; `room/testing-rooms.ts`): finished, and in round
 *   2 of 3 with its bots' games settled.
 * - A leader's own tournament against three bots, in round 1: the two bots paired together settle at once.
 *
 * Plain harness, no Forge: nothing here starts a game.
 */
import { expect, test, type Page } from '@playwright/test';

import type { PodView } from '../packages/shared/src/pod.ts';
import { isPodAi } from '../packages/shared/src/pod.ts';
import { EDGE_ORIGIN, PREFIX } from './identities.ts';
import { openFriend, type Friend } from './play/browser.ts';

const UI_TIMEOUT = 30_000;
const DONE = 'Testing: Tournament — finished (8 players)';
const MID = 'Testing: Tournament — round 2 of 3 (8 players)';

async function podOf(f: Friend, roomId: string): Promise<PodView> {
  const res = await f.context.request.get(`${EDGE_ORIGIN}${PREFIX}/api/rooms/${roomId}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { game: { pod: PodView } }).game.pod;
}

/** What the body must hold: every match and pairing has a person in it, no bot game or bot's bye, and only people and the bots they met are ranked. */
function expectForPeople(pod: PodView, where: string): void {
  console.log(`[w132a] ${where}: ${pod.phase} round ${pod.round}; results ${JSON.stringify(pod.results.map((r) => [r.round, r.playerA, r.playerB]))}; pairings ${JSON.stringify(pod.pairings.map((p) => p.players))}; standings ${JSON.stringify(pod.standings.map((s) => [s.rank, s.id, s.matchPoints, s.record]))}`);
  const person = (a: string, b: string | null) => !isPodAi(a) || (b !== null && !isPodAi(b));
  expect(pod.results.filter((r) => !person(r.playerA, r.playerB)), `${where}: no result without a person`).toEqual([]);
  expect(pod.pairings.filter((p) => !person(p.players[0], p.players[1])), `${where}: no pairing of two bots`).toEqual([]);
  expect(pod.botGames ?? [], `${where}: no bot game`).toEqual([]);
  expect(pod.bye === null || !isPodAi(pod.bye), `${where}: no bot's bye`).toBe(true);
  const met = new Set([...pod.results.flatMap((r) => [r.playerA, r.playerB ?? r.playerA]), ...pod.pairings.flatMap((p) => p.players)]);
  expect(pod.standings.filter((s) => isPodAi(s.id) && !met.has(s.id)).map((s) => s.id), `${where}: no bot ranked who met no person`).toEqual([]);
  // Each row's record is its whole one, so it agrees with its points.
  for (const s of pod.standings) expect(s.record === undefined ? -1 : 3 * s.record.w + s.record.d, `${where}: ${s.id}'s record agrees with its points`).toBe(s.matchPoints);
}

async function openSeeded(page: Page, name: string): Promise<string> {
  await page.goto(`${EDGE_ORIGIN}${PREFIX}/`);
  const row = page.getByTestId('room-row').filter({ has: page.getByTestId('room-name').getByText(name, { exact: true }) });
  await expect(row, `${name} is listed for an admin`).toBeVisible({ timeout: UI_TIMEOUT });
  await row.getByTestId('room-enter').click();
  await page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: UI_TIMEOUT });
  return /\/room\/(r-[0-9a-f]{12})$/.exec(page.url())![1]!;
}

test('the finished eight-entrant room draws its person, the three bots they met and their three matches, and nothing of the bots’ own', async ({ browser }) => {
  const admin = await openFriend(browser, 'admin');
  try {
    const roomId = await openSeeded(admin.page, DONE);
    const pod = await podOf(admin, roomId);
    expect(pod.phase).toBe('done');
    expectForPeople(pod, 'finished');
    await expect(admin.page.getByTestId('pod-podium'), 'the podium').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(admin.page.getByTestId('pod-tables-row'), 'one card per match a person played').toHaveCount(pod.results.filter((r) => r.playerB !== null).length);
    await expect(admin.page.getByTestId('pod-final-row'), 'the final column is the standings sent').toHaveCount(pod.standings.length);
    await expect(admin.page.getByTestId(/^pod-standings-row-\d+$/), 'the standings table is the standings sent').toHaveCount(pod.standings.length);
    // The podium's places are the first three sent, each with its own whole record.
    for (const [i, s] of pod.standings.slice(0, 3).entries()) await expect(admin.page.getByTestId(`pod-podium-${i + 1}`)).toContainText(`${s.record!.w}–${s.record!.l}`);
    await admin.page.getByTestId('pod-standings').scrollIntoViewIfNeeded();
    await admin.page.waitForTimeout(1_500);
  } finally {
    await admin.context.close();
  }
});

test('the room in round 2 of 3 draws its person’s matches and live table, and none of the bots’ settled games', async ({ browser }) => {
  const admin = await openFriend(browser, 'admin');
  try {
    const roomId = await openSeeded(admin.page, MID);
    const pod = await podOf(admin, roomId);
    expect([pod.phase, pod.round]).toEqual(['rounds', 2]);
    expectForPeople(pod, 'round 2');
    await expect(admin.page.getByTestId('pod-round')).toHaveText('Round 2 of 3', { timeout: UI_TIMEOUT });
    await expect(admin.page.getByTestId('pod-tables-row'), 'round 1’s one match with a person, and round 2’s live table').toHaveCount(pod.results.length + pod.pairings.length);
    await expect(admin.page.getByTestId(/^pod-standings-row-\d+$/)).toHaveCount(pod.standings.length);
    await admin.page.waitForTimeout(1_500);
  } finally {
    await admin.context.close();
  }
});

test('a leader’s tournament against three bots, in round 1: the bots’ game settles at once and is never drawn', async ({ browser }) => {
  const alice = await openFriend(browser, 'alice');
  try {
    const api = async (method: 'POST' | 'PATCH', path: string, data?: unknown): Promise<number> =>
      (await alice.context.request.fetch(`${EDGE_ORIGIN}${PREFIX}/api${path}`, { method, data: data ?? {} })).status();
    const created = await alice.context.request.fetch(`${EDGE_ORIGIN}${PREFIX}/api/rooms`, { method: 'POST', data: { name: `e2e bots unseen ${Date.now()}`, gameType: 'constructed-1v1', mode: 'gauntlet', modeOptions: {} } });
    expect(created.status()).toBe(201);
    const roomId = ((await created.json()) as { id: string }).id;
    expect(await api('PATCH', `/rooms/${roomId}`, { settings: { tournament: true } })).toBe(200);
    for (const seat of [1, 2, 3]) expect(await api('POST', `/rooms/${roomId}/seats/bot-on`, { seat })).toBe(200);
    expect(await api('POST', `/rooms/${roomId}/ready`, { ready: true })).toBe(200);

    await alice.page.goto(`${EDGE_ORIGIN}${PREFIX}/#/room/${roomId}`);
    if (await alice.page.getByTestId('table-hub').isVisible()) await alice.page.getByTestId('table-hub').click();
    await expect(alice.page.getByTestId('pod-round')).toHaveText('Round 1 of 2', { timeout: UI_TIMEOUT });
    const pod = await podOf(alice, roomId);
    expectForPeople(pod, 'round 1');
    expect(pod.results, 'the bots’ settled game is not sent').toEqual([]);
    expect(pod.pairings).toHaveLength(1);
    await expect(alice.page.getByTestId('pod-tables-row'), 'my live match alone').toHaveCount(1);
    await alice.page.waitForTimeout(1_500);
  } finally {
    await alice.context.close();
  }
});
