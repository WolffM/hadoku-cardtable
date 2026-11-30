/**
 * A seat's "held" mark follows the table's real hold, on every other screen, with no reload.
 *
 * Bob drafts beside alice in a dealt pod and closes his tab: once the disconnect grace runs out the table
 * holds his seat, and alice's seat row marks it held. He comes back inside the hold, and her row shows him
 * seated again. He closes it a second time and stays away: when the hold runs out (shortened here through
 * `CARDTABLE_DRAFT_HOLD_MS`), her row stops marking it held, without her reloading anything. Before this,
 * the mark was inferred from the seat keeping its name, so it read "held" for as long as he was away.
 */
import { expect, test } from '@playwright/test';

import { dealPod, seedCube, UI_TIMEOUT } from './draftActions.ts';
import { PREFIX } from './identities.ts';
import { makeTitled, resizeWindow, roomIdFromAddress } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

/** The table's hold on a dropped drafter's seat, for this stack only. */
const HOLD_MS = 15_000;
/** The server's disconnect grace (`plugins/rooms.ts`), after which the hold starts, and slack for the broadcast. */
const HOLD_STARTS_WITHIN = 5_000 + UI_TIMEOUT;

test(titled('a dropped drafter’s seat reads held while the table holds it, and stops when they return or the hold runs out'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(6 * 60_000);

  seedCube('Lore Seeker');
  const stack = await startPlayStack(forge, { env: { CARDTABLE_DRAFT_HOLD_MS: String(HOLD_MS) } });
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    await dealPod(alice, bob, stack.origin);
    const roomId = await roomIdFromAddress(alice.page);
    const bobsSeat = alice.page.getByTestId('seat-1');
    const heldMark = alice.page.getByTestId('seat-1-held');
    await expect(bobsSeat, 'bob is seated beside alice').toHaveAttribute('data-occupant', 'human', { timeout: UI_TIMEOUT });

    const bobReturns = async (): Promise<void> => {
      const page = await bob.context.newPage();
      await page.goto(`${stack.origin}${PREFIX}/#/room/${roomId}`);
      await resizeWindow(page, { width: 1280, height: 800 });
      await expect(page.getByTestId('pod'), 'bob is back at the pod').toBeVisible({ timeout: UI_TIMEOUT });
    };

    /* ── he drops: held; he returns inside the hold: seated ── */
    await bob.page.close();
    await expect(bobsSeat, 'the table holds the seat he dropped').toHaveAttribute('data-occupant', 'held', { timeout: HOLD_STARTS_WITHIN });
    await expect(heldMark).toBeVisible();
    await bobReturns();
    await expect(bobsSeat, 'his return shows on alice’s row with no reload').toHaveAttribute('data-occupant', 'human', { timeout: UI_TIMEOUT });
    await expect(heldMark).toHaveCount(0);

    /* ── he drops and stays away: held, then not, when the hold runs out ── */
    for (const page of bob.context.pages()) await page.close();
    await expect(bobsSeat, 'held again').toHaveAttribute('data-occupant', 'held', { timeout: HOLD_STARTS_WITHIN });
    await expect(bobsSeat, 'the hold ran out, and alice’s row says so with no reload').not.toHaveAttribute('data-occupant', 'held', { timeout: HOLD_MS + UI_TIMEOUT });
    await expect(heldMark).toHaveCount(0);
    await expect(alice.page.getByTestId('pod'), 'alice was never sent away from the pod').toBeVisible();

    /* ── and a pod's seat is still his: he sits straight back down ── */
    await bobReturns();
    await expect(bobsSeat, 'the drafter takes his seat back after the hold').toHaveAttribute('data-occupant', 'human', { timeout: UI_TIMEOUT });
  } finally {
    await stack.stop();
  }
});
