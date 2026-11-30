/**
 * A leader's hand on a drafting seat, through the real UI (`screens/pod/DrafterTools.tsx`). Until this
 * landed a mid-draft pod had no control at all: the bracket's row menu is the rounds', and a drafter who
 * walked away with their tab open held their pod indefinitely — which the seat-tenure ruling (the
 * operator, 2026-11-28) says is right for absence, and which only a DQ, a drop or their own Leave ends.
 *
 * Three humans, the real built server, the pick timer off (the room's default). Bob closes his tab and
 * holds his pod — which is the ruling, until the leader says otherwise. Alice, the leader, finds him
 * still offered in her ⋯ although his seat is vacated and names nobody, presses "Let the bot pick for
 * Bob", and the seat moves at once. She presses "Hand Bob their seat back": nothing is picked for him
 * again. Then she DQs carol: carol's seat is the bot's from that moment and carol only watches.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { envelopesOf, type RawCapture } from './frames.ts';
import { EDGE_ORIGIN, PREFIX, SESSION_COOKIE } from './identities.ts';
import { draftEnvelopes } from './isolation.ts';
import { keepPrefsLocal } from './prefsLocal.ts';
import { roomIdFromAddress } from './play/board.ts';
import { openCreateRoom, submitCreateRoom } from './play/rooms.ts';
import { arrangePod, fillWithAi, readyPod } from './podSeats.ts';
import { pickFromPack } from './draftActions.ts';

const UI_TIMEOUT = 30_000;

interface SeatRow {
  id: number;
  pickedCount: number;
}

interface View {
  seats: SeatRow[];
  viewer: { kind: string; seatId?: number };
}

interface Player {
  name: string;
  page: Page;
  captures: RawCapture[];
}

async function open(browser: Browser, name: string): Promise<Player> {
  const context = await browser.newContext();
  await context.addCookies([{ name: SESSION_COOKIE, value: name, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' }]);
  await keepPrefsLocal(context, EDGE_ORIGIN);
  const page = await context.newPage();
  const player: Player = { name, page, captures: [] };
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => player.captures.push({ t: Date.now(), dir: 'in', via: 'ws', text: String(f.payload) }));
    ws.on('framesent', (f) => player.captures.push({ t: Date.now(), dir: 'out', via: 'ws', text: String(f.payload) }));
  });
  return player;
}

const views = (p: Player): View[] =>
  draftEnvelopes({ name: p.name, seat: -1, envelopes: envelopesOf(p.captures.filter((c) => c.dir === 'in')) })
    .map((e) => (e.msg as { view?: View }).view)
    .filter((v): v is View => v !== undefined);
const lastView = (p: Player): View | undefined => views(p).at(-1);
/** The seat `p` drafts from, by their own screen. */
const seatOf = (p: Player): number | undefined => views(p).findLast((v) => v.viewer.kind === 'seat')?.viewer.seatId;
/** How many cards `seat` has drafted, as `watcher`'s screen last showed the table. */
const pickedAt = (watcher: Player, seat: number): number => lastView(watcher)?.seats.find((s) => s.id === seat)?.pickedCount ?? 0;
/** How many cards `p` has drafted, by their own screen. */
const ownPool = (p: Player): number => {
  const v = views(p).findLast((x) => x.viewer.kind === 'seat');
  return v?.viewer.seatId === undefined ? 0 : (v.seats.find((s) => s.id === v.viewer.seatId)?.pickedCount ?? 0);
};

async function pickOne(p: Player): Promise<void> {
  const card = p.page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])').first();
  await card.waitFor({ timeout: UI_TIMEOUT });
  const before = ownPool(p);
  await pickFromPack(p.page, card);
  await expect.poll(() => ownPool(p), { timeout: UI_TIMEOUT }).toBe(before + 1);
}

/** Press `act` on `memberId`, through the leader's ⋯ in the room bar and its confirm. */
async function seatAct(leader: Page, memberId: string, act: 'pick-for-on' | 'pick-for-off' | 'dq'): Promise<void> {
  const key = `drafters-${memberId}-${act}`;
  await leader.getByTestId('drafters-more').click({ timeout: UI_TIMEOUT });
  await leader.getByTestId(key).click({ timeout: UI_TIMEOUT });
  await expect(leader.getByTestId(`${key}-confirm`)).toBeVisible({ timeout: UI_TIMEOUT });
  await leader.getByTestId(`${key}-yes`).click();
  // The modal answers in place: it is gone once the server has taken it, and shows its refusal if not.
  await expect(leader.getByTestId('drafters-tools')).toHaveCount(0, { timeout: UI_TIMEOUT });
}

test('the leader hands an absent drafter’s seat to the bot and takes it back, and DQs a drafter, from the room bar’s own ⋯', async ({ browser }) => {
  test.setTimeout(240_000);
  const alice = await open(browser, 'fiona'); // the leader
  const bob = await open(browser, 'gus');
  const carol = await open(browser, 'hana');
  await alice.page.goto(`${EDGE_ORIGIN}${PREFIX}/`);
  await openCreateRoom(alice.page);
  await submitCreateRoom(alice.page, { name: `e2e drafter tools ${Date.now()}`, gameType: 'draft' });
  const roomId = await roomIdFromAddress(alice.page);
  const api = (path: string): string => `${EDGE_ORIGIN}${PREFIX}/api/rooms/${roomId}${path}`;
  try {
    for (const p of [bob, carol]) await p.page.goto(`${EDGE_ORIGIN}${PREFIX}/#/room/${roomId}`);
    for (const p of [alice, bob, carol]) await expect(p.page.getByTestId('pod-seats')).toBeVisible({ timeout: UI_TIMEOUT });
    // Entering a room seats a newcomer at the first open seat, so who lands where is the order their
    // joins arrived in: `arrangePod` moves them, rather than each asking for a seat another may hold.
    await arrangePod([[alice.page, 0], [bob.page, 1], [carol.page, 2]]);
    for (const p of [alice, bob, carol]) await expect(p.page.getByTestId('seat-stand')).toBeVisible({ timeout: UI_TIMEOUT });
    for (const p of [alice, bob, carol]) await readyPod(p.page);
    await fillWithAi(alice.page, UI_TIMEOUT);

    // Everyone takes their first card: the draft is under way, each seat on one.
    for (const p of [alice, bob, carol]) await pickOne(p);
    const bobSeat = seatOf(bob);
    const carolSeat = seatOf(carol);
    if (bobSeat === undefined || carolSeat === undefined) throw new Error('bob and carol are seated');
    await expect.poll(() => [pickedAt(alice, bobSeat), pickedAt(alice, carolSeat)], { timeout: UI_TIMEOUT }).toEqual([1, 1]);

    const room = (await (await alice.page.request.get(api(''))).json()) as { members: { id: string; name: string }[] };
    const idOf = (name: string): string => {
      const found = room.members.find((m) => m.name === name || m.name === `e2e-${name}`);
      if (found === undefined) throw new Error(`${name} is a member: ${JSON.stringify(room.members.map((m) => m.name))}`);
      return found.id;
    };
    const bobId = idOf('gus');
    const carolId = idOf('hana');

    // Only the leader's: carol drafts in the same pod and her bar carries no such menu.
    await expect(carol.page.getByTestId('drafters-more'), 'a drafter has no hand on anyone else').toHaveCount(0);
    await expect(alice.page.getByTestId('drafters-more'), 'the leader has one').toHaveCount(1);

    // Bob closes his tab and holds his pod: that is the ruling, and nothing picks for him on its own.
    await bob.page.context().close();
    await alice.page.waitForTimeout(8_000);
    expect(pickedAt(alice, bobSeat), 'an absent drafter is waited on until the leader says otherwise').toBe(1);

    // His page is gone and his seat is vacated, so no chair names him any more — the menu is keyed on
    // the drafter, which is exactly why it still offers him (`DrafterTools.tsx`).
    await alice.page.getByTestId('drafters-more').click({ timeout: UI_TIMEOUT });
    await expect(alice.page.getByTestId(`drafters-${bobId}-pick-for-on`), 'an absent drafter is still offered').toHaveCount(1);
    await alice.page.keyboard.press('Escape');

    // The leader lets the bot pick for his seat: it moves at once, and the seat is still his.
    await seatAct(alice.page, bobId, 'pick-for-on');
    await expect.poll(() => pickedAt(alice, bobSeat), { message: 'the bot picks for the seat the leader handed it', timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    await expect(alice.page.getByTestId(`seat-${bobSeat}`), 'the seat is held for him, not given away').toHaveAttribute('data-occupant', /human|held/);

    // And hands it back: from here nothing is picked for him again. The baseline is read only once
    // the seat has stopped moving, so a rope pick still in flight as the hand-back landed cannot be
    // mistaken for one taken after it.
    await seatAct(alice.page, bobId, 'pick-for-off');
    let handedBack = -1;
    await expect
      .poll(
        () => {
          const now = pickedAt(alice, bobSeat);
          const still = now === handedBack;
          handedBack = now;
          return still ? now : -1;
        },
        { message: 'the seat handed back settles', timeout: 20_000, intervals: [1_000] },
      )
      .toBeGreaterThanOrEqual(2);
    for (let i = 0; i < 4; i++) {
      const card = alice.page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])').first();
      if (await card.isVisible()) await pickFromPack(alice.page, card);
      await alice.page.waitForTimeout(2_000);
    }
    expect(pickedAt(alice, bobSeat), 'the seat handed back is waited on again').toBe(handedBack);

    // The leader DQs carol from her own seat's ⋯: her seat is the bot's at once and she only watches.
    const carolWas = pickedAt(alice, carolSeat);
    await seatAct(alice.page, carolId, 'dq');
    await expect.poll(() => pickedAt(alice, carolSeat), { message: 'the bot picks for the seat carol was disqualified from', timeout: 20_000 }).toBeGreaterThan(carolWas);
    // She holds no seat from here: a watcher. That the server also refuses a pick from her open page is
    // `socket.test.ts`'s ("a disqualified drafter's seat is the draft bot's at once, their open page can
    // no longer pick") — this spec's claim is the leader's control and the pod moving on without her.
    await expect.poll(() => lastView(carol)?.viewer.kind, { message: 'carol only watches', timeout: UI_TIMEOUT }).toBe('watcher');
    // Out of the event: nothing is left to take from her, so no DQ is offered for her again — while
    // her seat still is, because the bot holding it is a thing the leader can still change.
    await alice.page.getByTestId('drafters-more').click({ timeout: UI_TIMEOUT });
    await expect(alice.page.getByTestId(`drafters-${carolId}-dq`), 'nothing left to DQ her from').toHaveCount(0);
    await expect(alice.page.getByTestId(`drafters-${carolId}-pick-for-on`), 'her seat is still the leader’s to hand about').toHaveCount(1);
    await expect(alice.page.getByTestId(`drafters-${bobId}-dq`), 'bob is still in the event').toHaveCount(1);
  } finally {
    const closed = await alice.page.request.post(api('/close'), { data: {} });
    for (const p of [alice, carol]) await p.page.context().close();
    expect(closed.status(), `room ${roomId} closed by its owner`).toBe(200);
  }
});
