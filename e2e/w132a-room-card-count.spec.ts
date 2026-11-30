/**
 * A room card counts the room's players, never its watchers (the Major, 2026-11-29: a pod of 8 drafters
 * read "19" on its card, one per member). Who counts (`games/magic/ui/src/front/roomCard.ts`'s `players`):
 * a pod in its lobby, its taken seats; past it, its drafters; a 1v1 room, its table's players.
 *
 * - A pod's lobby with one member taken off his seat: the card counts one, and still waits for players.
 * - A 1v1 room whose table is full and a third member stands by: the card counts 2 of 2.
 *
 * Plain harness, no Forge: nothing here starts a game.
 */
import { expect, test, type Page } from '@playwright/test';

import { FRIENDS, PREFIX } from './identities.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { submitCreateRoom } from './play/rooms.ts';

const UI_TIMEOUT = 20_000;

async function create(f: Friend, name: string, gameType: 'draft' | 'constructed-1v1'): Promise<string> {
  await f.page.goto(`${PREFIX}/`);
  await submitCreateRoom(f.page, { name, gameType });
  await f.page.waitForURL(/\/room\/[a-z0-9-]+$/, { timeout: UI_TIMEOUT });
  return f.page.url();
}

async function join(f: Friend, roomUrl: string): Promise<void> {
  await f.page.goto(roomUrl);
  await expect(f.page.locator('.room-shell'), `${f.name} is a member`).toBeVisible({ timeout: UI_TIMEOUT });
}

/** The room's card on a front page that is not a member's: its count (after the seat icon) and its state line. */
function card(page: Page, name: string) {
  const row = page.getByTestId('room-row').filter({ has: page.getByTestId('room-name').getByText(name, { exact: true }) });
  return {
    row,
    count: async (): Promise<string> => /[\d/]+$/.exec((await row.getByTestId('room-seats').textContent()) ?? '')?.[0] ?? '',
    detail: row.locator('.room-card__state-detail'),
  };
}

test('a pod’s lobby counts its taken seats: a member off his seat is not counted or enough to stop waiting for players', async ({ browser }) => {
  test.setTimeout(90_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  const dana = await openFriend(browser, 'dana');
  try {
    const name = `e2e w132a pod count ${Date.now()}`;
    const roomUrl = await create(alice, name, 'draft');
    await join(bob, roomUrl);
    await expect(alice.page.getByTestId('pod-seat-1'), 'bob is auto-seated').toContainText(FRIENDS.bob!.name, { timeout: UI_TIMEOUT });
    await alice.page.getByTestId('pod-seat-1').getByTestId('pod-seat-remove').click();
    await expect(alice.page.locator('[data-testid="room-spectator"]').filter({ hasText: FRIENDS.bob!.name }), 'bob stands by, still a member').toBeVisible({ timeout: UI_TIMEOUT });

    await dana.page.goto(`${PREFIX}/`);
    const c = card(dana.page, name);
    await expect(c.row, 'the room is listed').toBeVisible({ timeout: UI_TIMEOUT });
    await expect.poll(c.count, { timeout: UI_TIMEOUT, message: 'the card counts alice alone' }).toBe('1');
    await expect(c.detail, 'one player sits: still waiting').toHaveText('Waiting for players');
    await c.row.scrollIntoViewIfNeeded();
    await dana.page.waitForTimeout(1_500);
  } finally {
    await alice.context.close();
    await bob.context.close();
    await dana.context.close();
  }
});

test('a full 1v1 table with a third member standing by counts its two players', async ({ browser }) => {
  test.setTimeout(90_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  const carol = await openFriend(browser, 'carol');
  const dana = await openFriend(browser, 'dana');
  try {
    const name = `e2e w132a duel count ${Date.now()}`;
    const roomUrl = await create(alice, name, 'constructed-1v1');
    await join(bob, roomUrl);
    await expect(alice.page.getByTestId('room-seat-1'), 'bob is auto-seated opposite alice').toContainText(FRIENDS.bob!.name, { timeout: UI_TIMEOUT });
    await join(carol, roomUrl);
    await expect(alice.page.locator('[data-testid="room-spectator"]').filter({ hasText: FRIENDS.carol!.name }), 'carol stands by, a member with no seat').toBeVisible({ timeout: UI_TIMEOUT });

    await dana.page.goto(`${PREFIX}/`);
    const c = card(dana.page, name);
    await expect(c.row, 'the room is listed').toBeVisible({ timeout: UI_TIMEOUT });
    await expect.poll(c.count, { timeout: UI_TIMEOUT, message: 'the card counts the table’s two players' }).toBe('2/2');
    await c.row.scrollIntoViewIfNeeded();
    await dana.page.waitForTimeout(1_500);
  } finally {
    for (const f of [alice, bob, carol, dana]) await f.context.close();
  }
});
