/**
 * The format tab selector, end to end, against the REAL built server and the
 * real deck library.
 *
 * Operator, 2026-10-05: *"i'll need a tab selector at the top for picking the
 * format as well obviously."* `games/magic/ui/src/screens/constructed.test.ts` proves
 * the control against a stubbed `/api/tables/formats`; this proves the real
 * one — that the server's `family` field is what the catalog actually carries
 * for a Legacy era, that the leader's browser can drive Standard → Modern →
 * Vintage → Legacy, and that picking an era in Legacy actually moves the ROOM's pool
 * (read back from the server, not assumed from the click).
 *
 * One browser, one leader: nobody else's control is exercised here (that is
 * `games/magic/server/src/http/rooms.test.ts`'s "a NON-leader" cases and
 * `constructed.test.ts`'s own leader/non-leader split), so this needs no
 * second friend.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { EDGE_ORIGIN, PREFIX, SESSION_COOKIE } from './identities.ts';
import { createRoom } from './play/board.ts';
import { choosePool, expectPoolOn, poolEras, poolValue } from './play/pool.ts';
import { keepPrefsLocal } from './prefsLocal.ts';
import { isArtRequest, isProductImage } from './art.ts';

test.describe.configure({ mode: 'serial' });

/** Hosts card art may come from (CLAUDE.md, D15; unrestricted since D18) — the deck list's own art, excused the same way every other spec does. */

interface Friend {
  context: BrowserContext;
  page: Page;
  /** Requests that tried to leave 127.0.0.1 — blocked, and asserted on at the end. */
  blocked: string[];
}

async function open(browser: Browser, name: string): Promise<Friend> {
  const context = await browser.newContext();
  await context.addCookies([
    { name: SESSION_COOKIE, value: name, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' },
  ]);
  await keepPrefsLocal(context, EDGE_ORIGIN);
  const page = await context.newPage();
  const friend: Friend = { context, page, blocked: [] };
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' && !isArtRequest(url)) return route.continue();
    friend.blocked.push(url.href);
    return route.abort('blockedbyclient');
  });
  return friend;
}

test('the leader switches Standard → Modern → Vintage → Legacy and picking a Legacy era moves the room', async ({ browser }) => {
  const alice = await open(browser, 'alice');
  await alice.page.goto(`${PREFIX}/`);
  await expect(alice.page.getByTestId('room-create-open')).toBeVisible();
  const roomId = await createRoom(alice, `w48 tabs ${Date.now()}`);
  expect(roomId.length).toBeGreaterThan(0);

  const tabs = alice.page.getByTestId('format-tabs');
  await expect(tabs).toBeVisible();

  // The tab opens on the room's own era's format. In production a fresh room draws
  // a random era (`room/lobby.ts`'s `randomFormat`); this harness pins it to the
  // newest STANDARD era (`CARDTABLE_NEW_ROOM_FORMAT=newest`), so Standard is the
  // one open on arrival.
  await expect(alice.page.getByTestId('format-tab-standard')).toHaveAttribute('aria-selected', 'true');
  await expect(alice.page.getByTestId('format-tab-modern')).toHaveAttribute('aria-selected', 'false');
  await expect(alice.page.getByTestId('format-tab-legacy')).toHaveAttribute('aria-selected', 'false');
  await expect(alice.page.getByTestId('format-tab-vintage')).toHaveAttribute('aria-selected', 'false');
  const standardEras = await poolEras(alice.page);
  expect(standardEras.length).toBeGreaterThan(0);

  // Switching to Modern changes which years the slider offers AND moves the room onto Modern's
  // newest era, since its Standard pool is not one of them (the operator, 2026-10-07:
  // "selecting modern should default the year selection to the first available").
  await alice.page.getByTestId('format-tab-modern').click();
  await expect(alice.page.getByTestId('format-tab-modern')).toHaveAttribute('aria-selected', 'true');
  const modernEras = await poolEras(alice.page);
  expect(modernEras.length).toBeGreaterThan(0);
  expect(modernEras).not.toEqual(standardEras);
  await expectPoolOn(alice.page, modernEras.at(-1)!, 'Modern’s newest era is chosen for the room at once');

  // Vintage, the same way: its own years, and its newest chosen for the room.
  await alice.page.getByTestId('format-tab-vintage').click();
  await expect(alice.page.getByTestId('format-tab-vintage')).toHaveAttribute('aria-selected', 'true');
  const vintageIds = await poolEras(alice.page);
  expect(vintageIds.length).toBeGreaterThan(0);
  for (const id of vintageIds) expect(id.startsWith('vintage-')).toBe(true);
  await expectPoolOn(alice.page, vintageIds.at(-1)!, 'Vintage’s newest era is chosen for the room at once');

  // Legacy, the same way, then an actual pick of another era: the room's pool must move, proven
  // by reading it back rather than trusting the gesture.
  await alice.page.getByTestId('format-tab-legacy').click();
  await expect(alice.page.getByTestId('format-tab-legacy')).toHaveAttribute('aria-selected', 'true');
  const legacyIds = await poolEras(alice.page);
  const newestLegacy = legacyIds.at(-1)!;
  await expectPoolOn(alice.page, newestLegacy, 'Legacy’s newest era is chosen for the room at once');
  expect(legacyIds.length).toBeGreaterThan(0);
  for (const id of legacyIds) expect(id.startsWith('legacy-')).toBe(true);

  const chosen = legacyIds.at(-2) ?? newestLegacy;
  expect(chosen, 'a second Legacy era exists to move to').not.toBe(newestLegacy);
  const patched = alice.page.waitForResponse(
    (res) => res.request().method() === 'PATCH' && res.url().includes('/api/rooms/') && res.status() === 200,
  );
  await choosePool(alice.page, chosen);
  await patched;

  // Read the room back from a FRESH page — not the one that made the change —
  // so this proves the server's record moved, not merely this browser's local
  // state. A second friend is unnecessary: re-navigating is enough to force a
  // fresh read of `GET /api/tables/rooms/:roomId`.
  await alice.page.reload();
  await expectPoolOn(alice.page, chosen);
  // And the tab re-opened on Legacy, matching the room's own era, not Standard.
  await expect(alice.page.getByTestId('format-tab-legacy')).toHaveAttribute('aria-selected', 'true');

  // Card art is the only thing a deck row tries to reach off-host, and this
  // spec is not a network allow-list regression: assert the excuse, not the
  // absence.
  for (const url of alice.blocked) expect(isProductImage(url), url).toBe(true);
});

test('a reload on a Legacy room opens the Legacy tab with its era chosen when the room answers before the catalogue', async ({
  browser,
}) => {
  const alice = await open(browser, 'alice');
  await alice.page.goto(`${PREFIX}/`);
  await expect(alice.page.getByTestId('room-create-open')).toBeVisible();
  const roomId = await createRoom(alice, `w48 reload ${Date.now()}`);

  await alice.page.getByTestId('format-tab-legacy').click();
  await expect(alice.page.getByTestId('format-tab-legacy')).toHaveAttribute('aria-selected', 'true');
  const firstLegacy = (await poolEras(alice.page)).at(-1)!;
  await expectPoolOn(alice.page, firstLegacy);

  // On a reload the room record can answer before the deck catalogue (CI, 1 run in ~40). Holding
  // the catalogue until the room has answered makes that ordering the only one.
  const roomAnswered = alice.page.waitForResponse(
    (res) => res.request().method() === 'GET' && new URL(res.url()).pathname.endsWith(`/rooms/${encodeURIComponent(roomId)}`),
  );
  await alice.page.route('**/api/tables/decks', async (route) => {
    await roomAnswered;
    console.log('[w48-reload] room answered; releasing the deck catalogue');
    await route.continue();
  });
  await alice.page.reload();
  await expect(alice.page.getByTestId('format')).toBeVisible();
  const tab = await alice.page.locator('[data-testid^="format-tab-"][aria-selected="true"]').getAttribute('data-testid');
  console.log(`[w48-reload] room on ${firstLegacy}: open tab ${tab}, slider reads "${await poolValue(alice.page)}"`);
  await expect(alice.page.getByTestId('format-tab-legacy')).toHaveAttribute('aria-selected', 'true');
  await expectPoolOn(alice.page, firstLegacy);
});

// The operator, 2026-10-13: "let's go further back with the formats, try to back as far as
// possible." Type 2's 1995 summer is the earliest Standard era Forge's archive and mtgtop8 both
// reach; it is offered, it moves the room, and its decks load into the chooser.
test('the Standard tab reaches back to Type 2’s 1995 summer and its decks load', async ({ browser }) => {
  const alice = await open(browser, 'alice');
  await alice.page.goto(`${PREFIX}/`);
  await expect(alice.page.getByTestId('room-create-open')).toBeVisible();
  await createRoom(alice, `af41 oldest ${Date.now()}`);

  await expect(alice.page.getByTestId('format-tab-standard')).toHaveAttribute('aria-selected', 'true');
  const ids = await poolEras(alice.page);
  console.log(`[af41] Standard eras ${ids[0]} .. ${ids.at(-1)} (${ids.length})`);
  expect(ids[0], 'the oldest Standard era is the slider’s left end').toBe('1995-07-01');

  const patched = alice.page.waitForResponse(
    (res) => res.request().method() === 'PATCH' && res.url().includes('/api/rooms/') && res.status() === 200,
  );
  await choosePool(alice.page, '1995-07-01');
  await patched;

  const picker = alice.page.getByTestId('deck-mine');
  await expect(picker).toBeEnabled();
  const decks = picker.getByTestId('deck-option');
  await expect.poll(() => decks.count(), { timeout: 30_000 }).toBeGreaterThan(0);
  const deckIds = await decks.evaluateAll((els) => els.map((el) => el.getAttribute('data-deck-id') ?? ''));
  console.log(`[af41] 1995 offers ${deckIds.length} decks: ${deckIds.join(' ')}`);
  for (const id of deckIds) expect(id.startsWith('power-1995-'), id).toBe(true);

  await decks.first().click();
  await expect(decks.first()).toHaveAttribute('aria-checked', 'true');
  await expect(alice.page.getByTestId('ready-toggle')).toBeEnabled();
  for (const url of alice.blocked) expect(isProductImage(url), url).toBe(true);
});
