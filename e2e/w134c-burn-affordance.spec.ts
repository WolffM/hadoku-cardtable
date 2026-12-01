/**
 * A cube format's burn step on the draft screen (wave 134, decision 12), two drafters and a watcher, the
 * real UI against the real built server.
 *
 * The room's leader gives it a two-seat format whose packs keep one, burn one, then pass (Bolt Cube's
 * 2-player steps) with the room's own PATCH, before the deal, and closes seats 2–7: alice and bob draft
 * it alone, carol watches alice. On the keep step alice's pack looks as any pack does; on the burn step
 * every card in it wears the burn treatment (a ring and a flame) and the step mark says burn. The card
 * she burns, with the same double-click (two taps on a phone), goes out marked as a burn, lands in her
 * burn pile and not her picks; bob's seat bar shows her burn as a flame; carol, watching her, sees the
 * same pack treatment and the burned card in her pile.
 *
 * The pile is SEEN, not only there (wave 135 B1): for alice on her burn step and after it, and for carol,
 * its box is inside the window and the point at its middle is the pile's, so no scrolling column holds it
 * out of sight or clips it. On a phone that is the first screen: the page at its top.
 *
 * Once at a desktop window (1280×800), once at a phone's, each in a room of its own. `[w134c]` lines are
 * the evidence.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { EDGE_ORIGIN, PREFIX, SESSION_COOKIE } from './identities.ts';
import { keepPrefsLocal } from './prefsLocal.ts';
import { resizeWindow, roomIdFromAddress } from './play/board.ts';
import { PHONE } from './play/phone.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { arrangePod, readyPod, spectate } from './podSeats.ts';
import { packCards, pickFromPack, PACK_TIMEOUT, UI_TIMEOUT } from './draftActions.ts';

/** Bolt Cube's two-player steps: each pack of 8 keeps 1, burns 1, passes, keeps 2, burns 2, passes, keeps 1, loses 1 at random. */
const STEPS = [
  { kind: 'pick', n: 1 },
  { kind: 'burn', n: 1 },
  { kind: 'pass' },
  { kind: 'pick', n: 2 },
  { kind: 'burn', n: 2 },
  { kind: 'pass' },
  { kind: 'pick', n: 1 },
  { kind: 'burn-random', n: 1 },
] as const;
const RULES = {
  deck: {},
  game: {},
  draft: { formats: [{ title: 'Two-seat burn', seats: [2, 2], packs: [{ size: 8, steps: STEPS }, { size: 8, steps: STEPS }] }], choice: 0 },
};

const say = (line: string): void => console.log(`[w134c] ${line}`);

interface Player {
  name: string;
  context: BrowserContext;
  page: Page;
  /** Every socket frame this page sent, as text. */
  sent: string[];
}

async function join(browser: Browser, name: string, phone: boolean): Promise<Player> {
  const context = await browser.newContext(phone ? PHONE : {});
  await context.addCookies([{ name: SESSION_COOKIE, value: name, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' }]);
  await keepPrefsLocal(context, EDGE_ORIGIN);
  const page = await context.newPage();
  const player: Player = { name, context, page, sent: [] };
  page.on('websocket', (ws) => ws.on('framesent', (f) => player.sent.push(String(f.payload))));
  page.on('request', (req) => {
    if (req.url().includes('/socket.io/') && req.url().includes('transport=polling') && req.method() === 'POST') player.sent.push(req.postData() ?? '');
  });
  return player;
}

/** The pick messages this page sent, parsed out of socket.io's frames. */
function picksSent(p: Player): { cardId: string; burn?: true }[] {
  const out: { cardId: string; burn?: true }[] = [];
  for (const frame of p.sent) {
    for (const m of frame.matchAll(/\{[^{}]*"type":"pick"[^{}]*\}/g)) out.push(JSON.parse(m[0]) as { cardId: string; burn?: true });
  }
  return out;
}

const step = (page: Page) => page.getByTestId('draft-step');
const burned = (page: Page, cardId: string) => page.locator(`[data-testid="draft-burned"] [data-testid="card"][data-card-id="${cardId}"]`);
const inPool = (page: Page, cardId: string) => page.locator(`[data-testid="pool"] [data-testid="card"][data-card-id="${cardId}"]`);

/**
 * `p`'s burn pile is seen: its box inside the window, and what is drawn at its middle is the pile (a column
 * that scrolls it away or clips it draws something else there). On a phone, the first screen: every
 * scrolled box back at its top, as a player who has not scrolled sees it.
 */
async function expectPileSeen(p: Player, phone: boolean, when: string): Promise<void> {
  const pile = p.page.getByTestId('draft-burned');
  await expect(pile, `${p.name}: the burn pile is drawn ${when}`).toHaveCount(1, { timeout: UI_TIMEOUT });
  let last = '';
  await expect
    .poll(
      async () => {
        const seen = await pile.evaluate((el, top) => {
          if (top) {
            for (let box: Element | null = el.parentElement; box !== null; box = box.parentElement) box.scrollTop = 0;
            window.scrollTo(0, 0);
          }
          const r = el.getBoundingClientRect();
          const inside = r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
          const root = el.getRootNode() as Document | ShadowRoot;
          const hit = root.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          const ours = hit !== null && el.contains(hit);
          return { inside, ours, box: [r.left, r.top, r.right, r.bottom].map(Math.round), view: [window.innerWidth, window.innerHeight], hit: hit === null ? null : `${hit.tagName.toLowerCase()}.${String(hit.className)}` };
        }, phone);
        last = JSON.stringify(seen);
        return seen.inside && seen.ours;
      },
      { timeout: UI_TIMEOUT, message: `${p.name}: the burn pile is in the window and nothing covers or clips it ${when}` },
    )
    .toBe(true)
    .catch((error: unknown) => {
      say(`${p.name}: pile not seen ${when}: ${last}`);
      throw error;
    });
  say(`${p.name}: pile seen ${when}: ${last}`);
}

/** A two-seat room on the burn format: alice leads at seat 0, bob at seat 1, carol among the spectators, seats 2–7 closed, dealt. */
async function dealBurnPod(alice: Player, bob: Player, carol: Player, phone: boolean): Promise<string> {
  const players = [alice, bob, carol];
  await alice.page.goto(`${EDGE_ORIGIN}${PREFIX}/`);
  await submitCreateRoom(alice.page, { name: `e2e burn ${phone ? 'phone' : 'desktop'} ${Date.now()}`, gameType: 'draft' });
  const roomId = await roomIdFromAddress(alice.page);
  const patched = await alice.page.request.patch(`${EDGE_ORIGIN}${PREFIX}/api/rooms/${roomId}`, { data: { settings: { ruleset: RULES } } });
  expect(patched.status(), 'the leader sets the burn format before the deal').toBe(200);

  for (const p of [bob, carol]) await p.page.goto(`${EDGE_ORIGIN}${PREFIX}/#/room/${roomId}`);
  for (const p of players) await expect(p.page.getByTestId('draft-lobby'), `${p.name}: joined the room`).toBeVisible({ timeout: UI_TIMEOUT });

  // Each page's own member id, so "which seat is mine" resolves (`draftActions.ts`'s `dealPod` says why).
  const readRoom = async () =>
    (await alice.page.evaluate(
      (id) => fetch(`${window.location.pathname.replace(/(\/room\/[^/]+)?\/?$/, '/')}api/rooms/${id}`).then((r) => r.json()),
      roomId,
    )) as { members: { id: string; name: string }[] };
  let roomBody: Awaited<ReturnType<typeof readRoom>> = { members: [] };
  await expect
    .poll(
      async () => {
        roomBody = await readRoom();
        return players.every((p) => roomBody.members.some((m) => m.name === `e2e-${p.name}`));
      },
      { timeout: UI_TIMEOUT, message: 'all three are the room’s members' },
    )
    .toBe(true);
  for (const p of players) {
    const me = roomBody.members.find((m) => m.name === `e2e-${p.name}`)!;
    await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: `e2e-${p.name}` } }));
    await p.page.reload();
    if (!phone) await resizeWindow(p.page, { width: 1280, height: 800 });
  }

  await expect(carol.page.getByTestId('pod-seats')).toBeVisible({ timeout: UI_TIMEOUT });
  // Entering may have sat carol (`room/lobby.ts`'s `#autoSeat`): she watches instead.
  if ((await carol.page.locator('[data-testid^="pod-seat-"][data-mine]').count()) > 0) await spectate(carol.page, UI_TIMEOUT);
  await arrangePod([
    [alice.page, 0],
    [bob.page, 1],
  ]);
  for (const seat of [2, 3, 4, 5, 6, 7]) await alice.page.locator(`[data-testid="pod-seat-close"][data-seat="${seat}"]`).click();
  await expect(alice.page.locator('[data-testid^="pod-seat-"][data-closed]')).toHaveCount(6, { timeout: UI_TIMEOUT });
  for (const p of [alice, bob]) await readyPod(p.page);
  for (const p of players) await expect(p.page.getByTestId('draft-screen'), `${p.name}: the pod is dealt`).toBeVisible({ timeout: PACK_TIMEOUT });
  return roomId;
}

test.describe.configure({ mode: 'serial' });

for (const phone of [false, true]) {
  const where = phone ? 'phone' : 'desktop';
  test(`a burn step wears the burn treatment, and a burn goes to the burn pile, seen by the pod and the watcher (${where})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const alice = await join(browser, 'alice', phone);
    const bob = await join(browser, 'bob', phone);
    const carol = await join(browser, 'carol', phone);
    try {
      const roomId = await dealBurnPod(alice, bob, carol, phone);
      say(`${where}: room ${roomId} dealt, two seats on the burn format`);

      // The keep step: an 8-card pack that looks as any pack does.
      await expect(step(alice.page), 'alice: the keep step’s mark').toHaveAttribute('data-kind', 'pick', { timeout: PACK_TIMEOUT });
      await expect(step(alice.page)).toHaveAttribute('data-n', '1');
      await expect(alice.page.getByTestId('pack')).toHaveAttribute('data-card-count', '8', { timeout: PACK_TIMEOUT });
      await expect(alice.page.locator('[data-testid="pack"] [data-testid="card"][data-burn]'), 'no card wears the burn on a keep step').toHaveCount(0);
      await expect(alice.page.getByTestId('pick-number').locator('xpath=following-sibling::*[1]'), 'the counter counts keeps: 4 a round').toHaveText('of 4');
      const kept = (await packCards(alice.page).first().getAttribute('data-card-id'))!;
      await pickFromPack(alice.page, 0, { timeout: PACK_TIMEOUT });
      await expect(inPool(alice.page, kept), 'the keep is in alice’s picks').toHaveCount(1, { timeout: UI_TIMEOUT });
      say(`${where}: alice kept ${kept}`);

      // The burn step, on the same pack: every card wears the burn treatment, and the mark says burn.
      await expect(step(alice.page), 'alice: the burn step’s mark').toHaveAttribute('data-kind', 'burn', { timeout: PACK_TIMEOUT });
      await expect(alice.page.getByTestId('pack')).toHaveAttribute('data-card-count', '7', { timeout: PACK_TIMEOUT });
      const tiles = alice.page.locator('[data-testid="pack"] [data-testid="card"]');
      await expect(tiles).toHaveCount(7);
      await expect(alice.page.locator('[data-testid="pack"] [data-testid="card"][data-burn]'), 'every card wears the burn').toHaveCount(7);
      await expect(alice.page.locator('[data-testid="pack"] [data-testid="card-burn"]'), 'every card carries the flame').toHaveCount(7);
      await expect(carol.page.getByTestId('draft-screen'), 'carol watches').toHaveAttribute('data-viewer', 'watcher', { timeout: UI_TIMEOUT });
      if ((await carol.page.getByTestId('seat-0').getAttribute('data-watched')) === null) await carol.page.getByTestId('seat-0-watch').click();
      await expect(carol.page.getByTestId('seat-0'), 'carol watches alice').toHaveAttribute('data-watched', '', { timeout: UI_TIMEOUT });
      await expect(carol.page.locator('[data-testid="pack"] [data-testid="card"][data-burn]'), 'carol sees alice’s pack in the burn treatment').toHaveCount(7, { timeout: UI_TIMEOUT });
      await expectPileSeen(alice, phone, 'on her burn step');

      const burnt = (await packCards(alice.page).first().getAttribute('data-card-id'))!;
      await pickFromPack(alice.page, 0, { timeout: PACK_TIMEOUT });
      await expect(burned(alice.page, burnt), 'the burn is in alice’s burn pile').toHaveCount(1, { timeout: UI_TIMEOUT });
      await expect(inPool(alice.page, burnt), 'and not in her picks').toHaveCount(0);
      await expectPileSeen(alice, phone, 'after her burn');
      expect(picksSent(alice).find((m) => m.cardId === burnt), 'the press went out as a burn').toMatchObject({ cardId: burnt, burn: true });
      expect(picksSent(alice).find((m) => m.cardId === kept)?.burn, 'the keep went out with no burn').toBeUndefined();
      say(`${where}: alice burned ${burnt}`);

      // Everyone sees the count: bob's seat bar shows alice's burn as a flame.
      await expect(bob.page.getByTestId('seat-0-burned'), 'bob sees alice’s burn count').toHaveAttribute('data-count', '1', { timeout: UI_TIMEOUT });
      await expect(bob.page.locator('[data-testid="seat-0-burned"] .seatbar__burn-pip')).toHaveCount(1);
      // And bob never sees alice's burned card: only the count.
      await expect(burned(bob.page, burnt), 'bob never sees the card alice burned').toHaveCount(0);

      // The watcher of the burning seat sees her burn pile.
      await expect(burned(carol.page, burnt), 'carol sees the burn in alice’s pile').toHaveCount(1, { timeout: UI_TIMEOUT });
      await expect(inPool(carol.page, burnt), 'and not in her picks').toHaveCount(0);
      await expect(carol.page.getByTestId('seat-0-burned')).toHaveAttribute('data-count', '1');
      await expectPileSeen(carol, phone, 'watching alice');
      say(`${where}: bob reads 1 burned at seat 0; carol sees the card in alice's pile`);
    } finally {
      for (const p of [alice, bob, carol]) await p.context.close();
    }
  });
}
