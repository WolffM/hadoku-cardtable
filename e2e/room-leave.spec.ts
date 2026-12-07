/*
 * Leaving a room, and going home from one (the operator, 2026-11-24: *"leave buttons seem good"*;
 * and 2026-12-07: going home must not leave the room).
 *
 * The room's Leave calls the room's `/leave` and then goes to the front page. The top bar's title
 * only goes to the front page: the player stays a member (from 2026-11-24 to 2026-12-07 it left
 * too). The server's own member list is what says so — read from the other player's page
 * (`data-members`) and from the room record itself.
 *
 * Alice makes a room, Bob joins. Bob presses Leave; Bob comes back and clicks the top bar, and is
 * still a member; Alice, the leader, presses Leave. The lead is permanent (the operator,
 * 2026-11-29), so Bob is never offered Close, and Alice is offered it again when she is back.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled, roomIdFromAddress } from './play/board.ts';
import { openFriend, specVideoSlug, type Friend } from './play/browser.ts';
import { forgeAvailability, forgeTest, RUN_DIR } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { readRoom } from './play/api.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;

/** The room record's member names, as the server holds them, read with this page's own identity. */
async function memberNames(page: Page, roomId: string): Promise<string[]> {
  const body = await readRoom<{ members: { name: string }[] }>(page, roomId);
  return body.members.map((m) => m.name).sort();
}

async function enterRoom(f: Friend, origin: string, roomId: string): Promise<void> {
  await f.page.goto(`${origin}${PREFIX}/#/room/${roomId}`);
  await expect(f.page.getByTestId('room-leave'), `${f.name}: the room's Leave is drawn`).toBeVisible({ timeout: UI_TIMEOUT });
}

async function onFrontPage(f: Friend, how: string): Promise<void> {
  await expect.poll(() => f.page.evaluate(() => window.location.pathname), { message: `${f.name} left the room's page by ${how}`, timeout: UI_TIMEOUT }).not.toMatch(/\/room\//);
  await expect(f.page.getByTestId('constructed'), `${f.name}: the room is no longer drawn`).toHaveCount(0);
}

forgeTest(titled("a room's Leave leaves the room, the top bar's title only goes home, and the leader's Leave keeps her the lead"), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  await alice.page.goto(`${stack.origin}${PREFIX}/`);
  await submitCreateRoom(alice.page, { name: `e2e leave ${Date.now()}` });
  const roomId = await roomIdFromAddress(alice.page);
  const aliceRoom = alice.page.getByTestId('constructed');

  // Leave, in the room's head row beside the room's own tools.
  await enterRoom(bob, stack.origin, roomId);
  await expect(aliceRoom, 'alice sees bob join').toHaveAttribute('data-members', '2', { timeout: UI_TIMEOUT });
  const head = bob.page.locator('.shell__head');
  await expect(head.locator('.shell__tools').getByTestId('room-leave')).toHaveText('Leave');
  // Beside the run's videos, so a `video: true` dispatch keeps it on a green run too (forge.yml).
  const shots = resolve(RUN_DIR, 'videos', specVideoSlug());
  mkdirSync(shots, { recursive: true });
  const shot = resolve(shots, 'room-leave-head.png');
  await bob.page.screenshot({ path: shot });
  console.log(`[room-leave] screenshot ${shot}`);
  await bob.page.getByTestId('room-leave').click();
  await onFrontPage(bob, 'Leave');
  await expect(aliceRoom, 'alice sees bob go: Leave ended his membership').toHaveAttribute('data-members', '1', { timeout: UI_TIMEOUT });
  expect(await memberNames(alice.page, roomId), 'the server holds alice alone').toEqual(['e2e-alice']);

  // The top bar's title, on the room's page, only goes home: Bob is still a member.
  await enterRoom(bob, stack.origin, roomId);
  await expect(aliceRoom).toHaveAttribute('data-members', '2', { timeout: UI_TIMEOUT });
  await bob.page.getByTestId('chrome-home').click();
  await onFrontPage(bob, 'the top bar');
  // Long enough for a leave to have reached alice's page, had one been sent.
  await alice.page.waitForTimeout(3_000);
  await expect(aliceRoom, 'the top bar kept bob a member').toHaveAttribute('data-members', '2');
  expect(await memberNames(alice.page, roomId), 'the server holds both').toEqual(['e2e-alice', 'e2e-bob']);

  // The leader's Leave: she is gone from the room but still leads it, and leads it again when back.
  await enterRoom(bob, stack.origin, roomId);
  await expect(aliceRoom).toHaveAttribute('data-members', '2', { timeout: UI_TIMEOUT });
  await expect(bob.page.getByTestId('room-close'), 'bob is not the leader').toHaveCount(0);
  await alice.page.getByTestId('room-leave').click();
  await onFrontPage(alice, 'Leave');
  await expect(bob.page.getByTestId('constructed'), 'bob sees alice go').toHaveAttribute('data-members', '1', { timeout: UI_TIMEOUT });
  expect(await memberNames(bob.page, roomId)).toEqual(['e2e-bob']);
  await expect(bob.page.getByTestId('room-close'), 'the room did not pass to bob').toHaveCount(0);
  await enterRoom(alice, stack.origin, roomId);
  await expect(alice.page.getByTestId('room-close'), 'alice is back leading').toBeVisible({ timeout: UI_TIMEOUT });
  await expect(bob.page.getByTestId('room-close'), 'bob is still not the leader').toHaveCount(0);
});
