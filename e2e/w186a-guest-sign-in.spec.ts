/**
 * A guest joining a tournament is asked to sign in (the operator, 2026-12-10: *"Ask a guest to sign in
 * when joining a tournament."*): one line beside Ready in the tournament's lobby, a link through the
 * edge's sign-in (`/auth?switch=1&return=…`) that comes back to this room. It blocks nothing, a member
 * is asked nothing, and once the rounds have begun nobody is: a new account then would leave the
 * guest's seat behind.
 *
 * An All Random tournament of three, set up through each member's own API calls (`w83c-leader-tools`'
 * way); every seat taken and every Ready pressed on the page. Alice and Bob are the edge's guests,
 * Carol a member (`/session/whoami` stubbed, as the e2e edge serves none). The link is read, not
 * followed: the edge's sign-in is not in this harness.
 */
import { expect, test } from '@playwright/test';

import { apiCall } from './play/api.ts';
import { makeTitled } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { sitPodAt } from './podSeats.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const PREFIX = '/cardtable';
const UI_TIMEOUT = 30_000;

interface RoomBody {
  members: { id: string; name: string }[];
  game: { pod: { phase: string } };
}

forgeTest(titled('a guest in a tournament’s lobby is asked to sign in, back to the room; a member is not; Sit and Ready work for all three; the rounds ask nobody'), async ({ browser, stack }) => {
  test.setTimeout(4 * 60_000);
  const [alice, bob, carol] = await Promise.all(['alice', 'bob', 'carol'].map((n) => openFriend(browser, n)));
  const players: [Friend, 'guest' | 'member'][] = [
    [alice, 'guest'],
    [bob, 'guest'],
    [carol, 'member'],
  ];

  await alice.page.goto(`${stack.origin}${PREFIX}/`);
  const made = await apiCall<{ id: string }>(alice, stack.origin, 'POST', '/rooms', { name: `e2e w186a ${Date.now()}`, gameType: 'constructed-1v1', mode: 'random', modeOptions: { pool: 'modern' } });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const roomId = made.body.id;
  expect((await apiCall(alice, stack.origin, 'PATCH', `/rooms/${roomId}`, { settings: { tournament: true, tournamentDecks: 'per-round' } })).status).toBe(200);
  for (const p of [bob, carol]) expect((await apiCall(p, stack.origin, 'POST', `/rooms/${roomId}/join`)).status).toBe(200);
  // Entering seats people (`room/lobby.ts`'s `#autoSeat`): stood up here, so each takes their seat on the page.
  for (const [p] of players) expect((await apiCall(p, stack.origin, 'POST', `/rooms/${roomId}/seats/stand`)).status).toBe(200);
  const { body } = await apiCall<RoomBody>(alice, stack.origin, 'GET', `/rooms/${roomId}`);
  for (const [p, userType] of players) {
    const me = body.members.find((m) => m.name === `e2e-${p.name}`)!;
    await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType, name: me.name } }));
  }

  const roomHash = `#/room/${roomId}`;
  for (const [seat, [p, userType]] of players.entries()) {
    await p.page.goto(`${stack.origin}${PREFIX}/${roomHash}`);
    // A page asks who its viewer is once: loaded again, so it asks the stub.
    await p.page.reload();
    await expect(p.page.getByTestId('tournament-lobby'), `${p.name}: the tournament’s lobby`).toBeVisible({ timeout: UI_TIMEOUT });
    await sitPodAt(p.page, seat, UI_TIMEOUT);
    const ask = p.page.getByTestId('guest-sign-in');
    if (userType === 'guest') {
      await expect(ask, `${p.name}, a guest: asked to sign in`).toBeVisible({ timeout: UI_TIMEOUT });
      // Back to this very page, however the app spells its address (a path, or a fragment on the sign-in's own URL).
      const here = new URL(p.page.url());
      expect(`${here.pathname}${here.hash}`, `${p.name}: the page is the room`).toContain(`room/${roomId}`);
      await expect(ask).toHaveAttribute('href', `/auth?switch=1&return=${encodeURIComponent(here.pathname + here.search)}${here.hash}`);
      await expect(ask).toHaveText('Sign in');
      console.log(`[w186a] ${p.name} (guest): ${await ask.getAttribute('href')}`);
    } else {
      await expect(p.page.getByTestId('ready-toggle'), `${p.name}: the lobby drawn`).toBeVisible({ timeout: UI_TIMEOUT });
      await expect(ask, `${p.name}, a member: asked nothing`).toHaveCount(0);
    }
  }

  // Ready, on the page, for all three: the last one locks the field.
  for (const [p] of players.slice(0, 2)) {
    const ready = p.page.getByTestId('ready-toggle');
    await expect(ready, `${p.name}: Ready on offer beside the ask`).toBeEnabled({ timeout: UI_TIMEOUT });
    await ready.click();
    await expect(ready, `${p.name}: ready`).toHaveAttribute('aria-pressed', 'true', { timeout: UI_TIMEOUT });
  }
  await expect(carol.page.getByTestId('ready-toggle')).toBeEnabled({ timeout: UI_TIMEOUT });
  await carol.page.getByTestId('ready-toggle').click();
  await expect.poll(async () => (await apiCall<RoomBody>(alice, stack.origin, 'GET', `/rooms/${roomId}`)).body.game.pod.phase, { timeout: UI_TIMEOUT, message: 'the field locked' }).toBe('rounds');

  for (const [p] of players) {
    await expect(p.page.getByTestId('pod-rounds'), `${p.name}: the rounds`).toBeVisible({ timeout: UI_TIMEOUT });
    await expect(p.page.getByTestId('guest-sign-in'), `${p.name}: nobody is asked once the rounds have begun`).toHaveCount(0);
  }
});
