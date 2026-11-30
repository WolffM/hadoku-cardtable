/**
 * The room's chat hides and shows the same way in every phase of a room: the lobby, the draft, the deck
 * builder, the podium and the match. The operator's playtest, 2026-11-28: the chat could not be hidden
 * during the draft. One control does it everywhere, watchparty's own Hide chat / Show chat on the chat
 * column (`RoomShell.tsx`), drawn at the same place on the column in each phase.
 *
 * The plain harness's seeded rooms (`games/magic/server/src/room/testing-rooms.ts`) hold every phase but
 * the match: "Testing: Draft pod — one pick left" is the draft and, after its last pick, the builder; the
 * cube draft room is a lobby; the finished tournament is the podium. The match is a scenario on the
 * Forge stack.
 *
 * `[chat-phase]` lines are the evidence: the control's place on the column in each phase.
 */
import { expect, test, type Page } from '@playwright/test';

import { EDGE_ORIGIN, PREFIX } from './identities.ts';
import { makeTitled, resizeWindow, roomIdOfUrl } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { startScenarioMatch } from './play/scenario.ts';
import { pickFromPack } from './draftActions.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const CHROME = '.wp-room-chrome';
const WALK = 'Testing: Draft pod — one pick left';
const LOBBY = 'Testing: Cube draft (MTGO Vintage Cube 2025-04)';
const PODIUM = 'Testing: Tournament — finished (8 players)';

/** Where the control sits on the chat column: its right edge from the column's, its top from the column's. */
type Place = { right: number; top: number };

async function openSeeded(page: Page, origin: string, name: string): Promise<void> {
  await page.goto(`${origin}${PREFIX}/`);
  const row = page.getByTestId('room-row').filter({ has: page.getByTestId('room-name').getByText(name, { exact: true }) });
  // Seeded after `listen`, behind the other testing rooms: the list is read again until it is there.
  await expect(async () => {
    if ((await row.count()) === 0) await page.reload();
    await expect(row).toBeVisible({ timeout: 5_000 });
  }, `the Testing section lists ${name}`).toPass({ timeout: 90_000 });
  await row.getByTestId('room-enter').click();
  await page.waitForURL(/\/room\/r-[0-9a-f]{12}/, { timeout: UI_TIMEOUT });
}

/** Hide chat takes the column away and Show chat brings it back; returns where Hide chat sits on the column. */
async function hidesAndShows(page: Page, phase: string): Promise<Place> {
  const composer = page.getByPlaceholder('Send a message');
  await expect(composer, `${phase}: the chat is open`).toBeVisible({ timeout: UI_TIMEOUT });
  const hide = page.locator(`${CHROME} button[aria-label="Hide chat"]`);
  await expect(hide, `${phase}: the chat has its Hide chat control`).toBeVisible({ timeout: UI_TIMEOUT });
  const place = await hide.evaluate((button) => {
    const column = button.closest('.wp-room-chrome')!.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return { right: Math.round(column.right - box.right), top: Math.round(box.top - column.top) };
  });
  console.log(`[chat-phase] ${phase}: Hide chat ${place.right}px from the column's right, ${place.top}px from its top`);
  await hide.click();
  await expect(composer, `${phase}: hidden, the chat column is gone`).toHaveCount(0);
  await page.locator(`${CHROME} button[aria-label="Show chat"]`).click();
  await expect(composer, `${phase}: shown again`).toBeVisible({ timeout: UI_TIMEOUT });
  return place;
}

function expectSamePlace(places: Record<string, Place>): void {
  const [first, ...rest] = Object.entries(places);
  for (const [phase, place] of rest) {
    expect(Math.abs(place.right - first![1].right), `${phase}: Hide chat is as far from the column's right as in the ${first![0]}`).toBeLessThanOrEqual(4);
    expect(Math.abs(place.top - first![1].top), `${phase}: and as far from its top`).toBeLessThanOrEqual(4);
  }
}

test('the chat hides and shows with one control in the same place in the lobby, the draft, the builder and on the podium', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const admin = await openFriend(browser, 'admin');
  const { page } = admin;
  try {
    await resizeWindow(page, { width: 1280, height: 800 });
    const places: Record<string, Place> = {};

    /* ── the draft: the walk room's last pick ─────────────────────────── */
    await openSeeded(page, EDGE_ORIGIN, WALK);
    const room = (await (await admin.context.request.get(`${EDGE_ORIGIN}${PREFIX}/api/rooms/${roomIdOfUrl(page.url())}`)).json()) as { members: { id: string; name: string }[] };
    const me = room.members.find((m) => m.name === 'e2e-admin');
    if (me === undefined) throw new Error('the admin is not among the walk room’s members');
    // `useWhoami()` is how the pod knows which seat is mine; this edge serves no `/session/whoami`.
    await admin.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: 'e2e-admin' } }));
    await page.reload();
    await expect(page.getByTestId('pod'), 'the draft, under way').toBeVisible({ timeout: UI_TIMEOUT });
    places.draft = await hidesAndShows(page, 'draft');

    /* ── the builder: that pick finishes the draft ────────────────────── */
    const pack = page.locator('[data-testid="pack"] button[data-testid="card"]');
    await expect(pack, 'one card in front of me').toHaveCount(1, { timeout: UI_TIMEOUT });
    await pickFromPack(page, 0);
    await expect(page.getByTestId('deck-editor'), 'the builder').toBeVisible({ timeout: UI_TIMEOUT });
    places.builder = await hidesAndShows(page, 'builder');

    /* ── a room's lobby ───────────────────────────────────────────────── */
    await openSeeded(page, EDGE_ORIGIN, LOBBY);
    places.lobby = await hidesAndShows(page, 'lobby');

    /* ── the podium: a finished tournament ────────────────────────────── */
    await openSeeded(page, EDGE_ORIGIN, PODIUM);
    await expect(page.getByTestId('pod-podium'), 'the podium').toBeVisible({ timeout: UI_TIMEOUT });
    places.podium = await hidesAndShows(page, 'podium');

    expectSamePlace(places);
  } finally {
    await admin.context.close();
  }
});

test(titled('the chat hides and shows in a match with the same control'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  try {
    const { alice } = await startScenarioMatch(browser, stack, 'af141-mox-opal');
    await resizeWindow(alice.page, { width: 1280, height: 800 });
    await expect(alice.page.locator('[aria-label="Game board"]'), 'the match').toBeVisible({ timeout: UI_TIMEOUT });
    await hidesAndShows(alice.page, 'match');
  } finally {
    await stack.stop();
  }
});
