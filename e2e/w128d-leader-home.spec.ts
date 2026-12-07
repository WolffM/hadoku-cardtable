/*
 * The leader is permanent (the operator, 2026-11-29: whoever made the room stays leader unless they
 * pass it; the home button does not take it away). The top bar's Home used to send the room's leave,
 * and a leave used to hand the lead to the longest member, so an organiser who stepped out to the
 * front page came back a plain member. Since 2026-12-07 Home does not leave at all (the operator:
 * going home keeps you in the room); a leave keeping the lead is `room-leave.spec.ts`'s.
 *
 * Alice makes a room and Bob joins. Alice presses Home and is on the front page; while she is away
 * she is still a member, Bob is never offered the leader's controls and the server names Alice its
 * leader. Alice comes back and has the leader's controls again. Bob's page watches for the leader's
 * Close the whole time, so a control drawn for a moment and taken away again still fails it.
 */
import { expect, test, type Page } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled, roomIdFromAddress } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { readRoom } from './play/api.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;

interface RoomBody {
  leader: string;
  members: { id: string; name: string }[];
  you: { id: string; leader: boolean };
}

async function enterRoom(f: Friend, origin: string, roomId: string): Promise<void> {
  await f.page.goto(`${origin}${PREFIX}/#/room/${roomId}`);
  await expect(f.page.getByTestId('room-leave'), `${f.name}: the room's Leave is drawn`).toBeVisible({ timeout: UI_TIMEOUT });
}

/** From now on, whether this page has ever drawn the leader's Close. */
async function watchForLeaderClose(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __sawLeaderClose: boolean };
    w.__sawLeaderClose = document.querySelector('[data-testid="room-close"]') !== null;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="room-close"]') !== null) w.__sawLeaderClose = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
}

async function sawLeaderClose(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as { __sawLeaderClose: boolean }).__sawLeaderClose);
}

forgeTest(titled('the leader presses Home, comes back still leading, and the other player never had the leader’s controls'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  await alice.page.goto(`${stack.origin}${PREFIX}/`);
  await submitCreateRoom(alice.page, { name: `e2e w128d ${Date.now()}` });
  const roomId = await roomIdFromAddress(alice.page);
  const aliceRoom = alice.page.getByTestId('constructed');
  const bobRoom = bob.page.getByTestId('constructed');
  await expect(alice.page.getByTestId('room-close'), 'alice made the room, so she leads it').toBeVisible({ timeout: UI_TIMEOUT });

  await enterRoom(bob, stack.origin, roomId);
  await expect(aliceRoom, 'alice sees bob join').toHaveAttribute('data-members', '2', { timeout: UI_TIMEOUT });
  await watchForLeaderClose(bob.page);
  const leaderId = (await readRoom<RoomBody>(alice.page, roomId)).you.id;

  // Alice goes home: the front page, and nothing else.
  await alice.page.getByTestId('chrome-home').click();
  await expect.poll(() => alice.page.evaluate(() => window.location.pathname), { message: 'alice is on the front page', timeout: UI_TIMEOUT }).not.toMatch(/\/room\//);
  // Long enough for a leave to have reached bob's page, had one been sent.
  await bob.page.waitForTimeout(3_000);
  await expect(bobRoom, 'alice is still in the room').toHaveAttribute('data-members', '2');
  const away = await readRoom<RoomBody>(bob.page, roomId);
  expect(away.members.map((m) => m.id), 'Home kept her membership').toContain(leaderId);
  expect(away.leader, 'alice still leads while she is away').toBe(leaderId);
  expect(away.you.leader, 'bob does not lead').toBe(false);
  // A refusal from the server, not only a missing button: bob may not hand the room to himself.
  const taken = await bob.context.request.post(`${stack.origin}${PREFIX}/api/rooms/${roomId}/leader`, { data: { memberId: away.you.id } });
  expect(taken.status(), 'bob cannot take the lead').toBe(403);

  // Alice comes back and has the leader's controls again.
  await enterRoom(alice, stack.origin, roomId);
  await expect(bobRoom).toHaveAttribute('data-members', '2', { timeout: UI_TIMEOUT });
  await expect(alice.page.getByTestId('room-close'), 'alice is back leading').toBeVisible({ timeout: UI_TIMEOUT });
  const back = await readRoom<RoomBody>(alice.page, roomId);
  expect(back.leader).toBe(leaderId);
  expect(back.you.leader).toBe(true);
  await expect(bob.page.getByTestId('room-close')).toHaveCount(0);
  expect(await sawLeaderClose(bob.page), 'bob never drew the leader’s Close').toBe(false);
});
