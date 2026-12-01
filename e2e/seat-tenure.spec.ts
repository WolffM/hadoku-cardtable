/**
 * A tournament draft seat never expires (the operator, 2026-11-28): only a DQ, a drop or the drafter's own
 * Leave ends it, and then the draft bot takes the seat. Three humans, the real UI against the real built
 * server, the pick timer off (the room's default).
 *
 * Bob closes his tab mid-draft and stays away past every hold the server has (the 5 s disconnect grace,
 * the 120 s seat hold): nobody picks for him, and when he opens the room again he is in his own seat and
 * picks. Carol is disqualified by the leader mid-draft: her seat is picked for at once, without her.
 */

import { expect, test } from '@playwright/test';

import { envelopesOf } from './frames.ts';
import { EDGE_ORIGIN, PREFIX } from './identities.ts';
import { draftSent } from './isolation.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { roomIdFromAddress } from './play/board.ts';
import { openCreateRoom, submitCreateRoom } from './play/rooms.ts';
import { arrangePod, fillWithAi, lastView, pickedAt, pickOne, readyPod, seatOf } from './podSeats.ts';
import { pickFromPack } from './draftActions.ts';

const UI_TIMEOUT = 30_000;
/** Past the draft seat's 120 s hold (`draftRooms.ts` `reservationTtlMs`), with room to spare. */
const AWAY_MS = 130_000;

/** How many picks `f`'s page has sent. */
const picksSent = (f: Friend): number => draftSent(envelopesOf(f.captures), 'pick');

test('an absent drafter keeps their seat past every hold and picks on return; a disqualified drafter’s seat is the bot’s at once', async ({ browser }) => {
  test.setTimeout(AWAY_MS + 180_000);
  const alice = await openFriend(browser, 'alice', { origin: EDGE_ORIGIN });
  const bob = await openFriend(browser, 'bob', { origin: EDGE_ORIGIN });
  const carol = await openFriend(browser, 'carol', { origin: EDGE_ORIGIN });
  await alice.page.goto(`${EDGE_ORIGIN}${PREFIX}/`);
  await openCreateRoom(alice.page);
  await submitCreateRoom(alice.page, { name: `e2e seat tenure ${Date.now()}`, gameType: 'draft' });
  const roomId = await roomIdFromAddress(alice.page);
  const api = (path: string): string => `${EDGE_ORIGIN}${PREFIX}/api/rooms/${roomId}${path}`;
  let back: Friend | null = null;
  try {
    for (const p of [bob, carol]) await p.page.goto(`${EDGE_ORIGIN}${PREFIX}/#/room/${roomId}`);
    // Entering seats each of them wherever the room had room, in whatever order the two joins
    // landed: whoever is not at their own seat gives theirs back first.
    await arrangePod([[alice.page, 0], [bob.page, 1], [carol.page, 2]], UI_TIMEOUT);
    for (const p of [alice, bob, carol]) await readyPod(p.page);
    await fillWithAi(alice.page, UI_TIMEOUT);

    // Everyone takes their first card: the draft is under way, each seat on one.
    for (const p of [alice, bob, carol]) await pickOne(p, UI_TIMEOUT);
    const bobSeat = seatOf(bob);
    const carolSeat = seatOf(carol);
    if (bobSeat === undefined || carolSeat === undefined) throw new Error('bob and carol are seated');
    await expect.poll(() => [pickedAt(alice, bobSeat), pickedAt(alice, carolSeat)], { timeout: UI_TIMEOUT }).toEqual([1, 1]);

    // Bob closes his tab.
    await bob.page.context().close();
    const bobGoneAt = Date.now();

    // The leader disqualifies carol: the draft bot picks for her seat at once, her own page sending nothing.
    const room = (await (await alice.page.request.get(api(''))).json()) as { members: { id: string; name: string }[] };
    const carolId = room.members.find((m) => m.name === 'carol' || m.name === 'e2e-carol')?.id;
    if (carolId === undefined) throw new Error(`carol is a member: ${JSON.stringify(room.members.map((m) => m.name))}`);
    const dq = await alice.page.request.post(api('/pod/dq'), { data: { memberId: carolId } });
    expect(dq.status(), 'the leader disqualifies carol mid-draft').toBe(200);
    await expect.poll(() => pickedAt(alice, carolSeat), { message: 'the bot picks for the seat carol was disqualified from', timeout: 15_000 }).toBeGreaterThanOrEqual(2);
    await expect.poll(() => lastView(carol)?.viewer.kind, { message: 'carol only watches', timeout: UI_TIMEOUT }).toBe('watcher');
    // A watcher's page draws the watched seat's pack to browse (`visiblePack`, `PackView`'s `browsing`), so
    // there may be cards on it; a press on one sends no pick, and the server would refuse one (`socket.test.ts`).
    const picksBefore = picksSent(carol);
    expect(picksBefore, 'her own first pick is counted').toBeGreaterThanOrEqual(1);
    const shown = carol.page.locator('[data-testid="pack"] button[data-testid="card"]').first();
    if (await shown.isVisible()) {
      // A double-click is the desktop pick (`PackView`'s `pick`); a single press only opens the card. Forced: the fan overlaps its cards.
      await shown.dblclick({ force: true });
    }
    await carol.page.waitForTimeout(1_000);
    expect(picksSent(carol), 'carol sends no pick once she only watches').toBe(picksBefore);

    // Bob stays away past the seat's hold. Alice drafts on as far as the packs let her; nothing is picked for bob.
    while (Date.now() - bobGoneAt < AWAY_MS) {
      const card = alice.page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])').first();
      if (await card.isVisible()) await pickFromPack(alice.page, card);
      expect(pickedAt(alice, bobSeat), 'nothing is picked for an absent drafter').toBe(1);
      await alice.page.waitForTimeout(2_000);
    }
    console.log(`[seat-tenure] bob away ${Math.round((Date.now() - bobGoneAt) / 1000)} s; carol's seat at ${pickedAt(alice, carolSeat)} picks, alice's at ${pickedAt(alice, 0)}`);
    expect(pickedAt(alice, bobSeat), 'nothing was picked for bob while he was away').toBe(1);

    // Bob opens the room again: his own seat, his packs waiting, and the next pick is his.
    back = await openFriend(browser, 'bob', { origin: EDGE_ORIGIN });
    await back.page.goto(`${EDGE_ORIGIN}${PREFIX}/#/room/${roomId}`);
    await expect.poll(() => seatOf(back!), { message: 'bob is back in his own seat', timeout: UI_TIMEOUT }).toBe(bobSeat);
    await pickOne(back, UI_TIMEOUT);
    await expect.poll(() => pickedAt(alice, bobSeat), { message: 'bob’s own pick lands', timeout: UI_TIMEOUT }).toBe(2);
  } finally {
    const closed = await alice.page.request.post(api('/close'), { data: {} });
    for (const p of [alice, carol, ...(back === null ? [] : [back])]) await p.page.context().close();
    expect(closed.status(), `room ${roomId} closed by its owner`).toBe(200);
  }
});
