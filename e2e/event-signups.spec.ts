/**
 * Who has signed up for an event, against the real built server: the calendar row and the event's
 * room draw the same chip (the first faces and the count) and open the same list. Everyone in the
 * room is signed up, so the organizer is from the start, and the list's own Sign up joins the room
 * and counts the joiner on both screens. The organizer's Remove takes the joiner out again.
 *
 * Rally is never reached from this harness (`events.spec.ts`), so no form respondent is listed here;
 * `games/magic/server/src/http/events.test.ts` covers them against a stand-in Rally.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { EDGE_ORIGIN, FRIENDS, PREFIX, SESSION_COOKIE } from './identities.ts';
import { keepPrefsLocal } from './prefsLocal.ts';

/** Tomorrow at 20:00 in the browser's own zone, as a `datetime-local` value. */
function tomorrowEvening(): string {
  const d = new Date(Date.now() + 24 * 60 * 60_000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T20:00`;
}

async function openAs(browser: Browser, name: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([{ name: SESSION_COOKIE, value: name, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' }]);
  await keepPrefsLocal(context, EDGE_ORIGIN);
  return context.newPage();
}

/**
 * In room is who has the room open now (the room view's `here`), and the list re-reads when that
 * changes: a list opened as someone arrives draws them a round trip later. Well under the events
 * store's own 60 s re-read, so a list that only that re-read would correct still fails.
 */
const PRESENCE = { timeout: 10_000 };

async function names(page: Page): Promise<{ name: string; inRoom: boolean }[]> {
  const rows = page.getByTestId('event-signups-person');
  return Promise.all(
    (await rows.all()).map(async (row) => ({
      name: (await row.locator('.signups__name').textContent()) ?? '',
      inRoom: (await row.getByTestId('event-signups-in-room').count()) === 1,
    })),
  );
}

test('the calendar and the room open the same sign-up list, and its Sign up joins the room', async ({ browser }) => {
  const alice = await openAs(browser, 'alice');
  const bob = await openAs(browser, 'bob');
  const { name: aliceName } = FRIENDS.alice!;
  const { name: bobName } = FRIENDS.bob!;
  const title = `Signups ${Date.now()}`;
  try {
    await alice.goto(`${PREFIX}/`);
    await alice.getByTestId('event-create-open').click();
    await expect(alice.getByTestId('event-create')).toBeVisible();
    await alice.getByTestId('event-create-title').fill(title);
    await alice.getByTestId('event-create-starts').fill(tomorrowEvening());
    await alice.getByTestId('event-create-type-draft').click();
    await alice.getByTestId('event-create-submit').click();
    await expect(alice).toHaveURL(/\/room\/r-[0-9a-f]{12}/);

    // The room: the chip beside its title, the organizer in it.
    await expect(alice.getByTestId('room-name')).toHaveText(title);
    const roomChip = alice.locator('.shell__head').getByTestId('event-signups');
    await expect(roomChip).toContainText('1 signed up');
    await roomChip.click();
    await expect(alice.getByTestId('event-signups-modal')).toContainText('Signed up · 1');
    await expect.poll(() => names(alice), PRESENCE).toEqual([{ name: aliceName, inRoom: true }]);
    // In the room there is no room to view and nothing to sign up for.
    await expect(alice.getByTestId('event-signups-view')).toHaveCount(0);
    await expect(alice.getByTestId('event-signups-signup')).toHaveCount(0);
    await alice.keyboard.press('Escape');
    await expect(alice.getByTestId('event-signups-modal')).toHaveCount(0);

    // The calendar: the same chip on the event's row, the same list, with the row's Sign up.
    await bob.goto(`${PREFIX}/`);
    const row = bob.getByTestId('front-calendar-event').filter({ hasText: title });
    await expect(row.getByTestId('event-signups')).toContainText('1 signed up', { timeout: 30_000 });
    await row.getByTestId('event-signups').click();
    const modal = bob.getByTestId('event-signups-modal');
    await expect(modal).toContainText('Signed up · 1');
    await expect(modal).toContainText(title);
    await expect.poll(() => names(bob), PRESENCE).toEqual([{ name: aliceName, inRoom: true }]);
    await expect(bob.getByTestId('event-signups-view')).toBeVisible();
    await bob.getByTestId('event-signups-signup').click();
    await expect(bob).toHaveURL(/\/room\/r-[0-9a-f]{12}/);
    expect(bob.url()).toBe(alice.url());

    // Bob is in: both rooms count him.
    const bobChip = bob.locator('.shell__head').getByTestId('event-signups');
    await expect(bobChip).toContainText('2 signed up');
    await expect(roomChip).toContainText('2 signed up');
    await bobChip.click();
    await expect.poll(() => names(bob), PRESENCE).toEqual([
      { name: aliceName, inRoom: true },
      { name: bobName, inRoom: true },
    ]);
    // Only the organizer removes, and never themselves.
    await expect(bob.getByTestId('event-signups-remove')).toHaveCount(0);
    await bob.keyboard.press('Escape');

    // Alice removes Bob: a second press confirms, and he is out of the sign-ups and the room.
    await roomChip.click();
    const aliceRows = alice.getByTestId('event-signups-person');
    await expect(aliceRows).toHaveCount(2);
    await expect(aliceRows.nth(0).getByTestId('event-signups-remove')).toHaveCount(0);
    await aliceRows.nth(1).getByTestId('event-signups-remove').click();
    await aliceRows.nth(1).getByTestId('event-signups-remove-confirm').click();
    await expect(alice.getByTestId('event-signups-modal')).toContainText('Signed up · 1');
    await expect.poll(() => names(alice), PRESENCE).toEqual([{ name: aliceName, inRoom: true }]);
    await alice.keyboard.press('Escape');
    await expect(roomChip).toContainText('1 signed up');
    const members = await alice.evaluate(async (path) => {
      const res = await fetch(path, { credentials: 'same-origin' });
      return ((await res.json()) as { members: { name: string }[] }).members.map((m) => m.name);
    }, `${PREFIX}/api/rooms/${alice.url().split('/room/')[1]!.split(/[?#]/)[0]!}`);
    expect(members).toEqual([aliceName]);
  } finally {
    await alice.context().close();
    await bob.context().close();
  }
});
