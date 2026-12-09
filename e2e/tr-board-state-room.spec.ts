/**
 * Lane testing-states — the operator, 2026-10-23: "construct some more
 * complex board states … that i can jump into." This is the UI-level proof
 * for one of them: an admin presses Enter on "Testing: Board — Nonbasic lands" in the
 * front page's Testing section and lands straight in a REAL Forge match against
 * the AI whose battlefield already carries the scenario's permanents — no deck to
 * pick, no coin toss, no mulligan (the operator, 2026-10-23: "i would have
 * expected to see an active game here") — and, played again (back to the room and
 * the AI again, or a Rematch), lands on the scripted board afresh each time: the
 * operator, 2026-10-23, "just make sure that it resets properly when i try it
 * again". `scenario-tr-board-states.jvm.test.ts`
 * is the exhaustive per-scenario proof against Forge directly; this is the
 * one end-to-end path through the room and the UI that gets there. Every other
 * board room is listed and opens on its own board too (the last test here).
 */
import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { ownNamed, matchIdOf } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { concede } from './play/concede.ts';
import { confirmYes } from './play/confirm.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';

const forge = forgeAvailability();
const ROOM_NAME = 'Testing: Board — Nonbasic lands';

forgeTest(forge.ok ? 'an admin starts a board-state testing room vs the AI and lands on the scripted board' : `an admin starts a board-state testing room — SKIPPED: ${forge.reason}`, async ({ browser, stack }) => {
  test.setTimeout(3 * 60_000);

  const admin = await openFriend(browser, 'admin');

  await admin.page.goto(`${stack.origin}${PREFIX}/`);
  const row = admin.page.getByTestId('room-row').filter({ has: admin.page.getByTestId('room-name').getByText(ROOM_NAME, { exact: true }) });
  await expect(row, 'the Testing section lists the board-state room for an admin').toBeVisible({ timeout: 15_000 });
  await row.getByTestId('room-enter').click();
  const first = await onScriptedBoard();

  // Played again from the room: conceded, back to the room, the AI again — a new match on the scripted board, not the old one.
  await adminConcedes();
  await admin.page.getByTestId('game-result-room').click();
  await admin.page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: 15_000 });
  await expect(admin.page.getByTestId('play-vs-bot'), 'the board can be played again').toBeEnabled({ timeout: 15_000 });
  await admin.page.getByTestId('play-vs-bot').click();
  const second = await onScriptedBoard(first);
  expect(second, 'a new match, not the conceded one').not.toBe(first);

  // And by Rematch, from the result screen.
  await adminConcedes();
  await admin.page.getByTestId('game-result-rematch').click();
  // Even alone against the AI, the next game does not open by itself.
  await admin.page.getByTestId('game-result-enter').click();
  const third = await onScriptedBoard(second);
  expect(new Set([first, second, third]).size, 'every start is its own match').toBe(3);

  /** The match the page moves to (never `previous`, the one it was on), on the whole scripted board with nothing answered on the way. */
  async function onScriptedBoard(previous: string | null = null): Promise<string> {
    await admin.page.waitForURL((url) => ![undefined, previous].includes(matchIdOf(url.href)), { timeout: 60_000 });
    await expect(admin.page.locator('[aria-label="Game board"]'), 'the match board is up').toBeVisible({ timeout: 30_000 });
    // No coin toss and no mulligan: the board room's match opens on the board.
    await expect.poll(() => ownNamed(admin.page, 'Castle Locthwain'), 'the scripted board, unasked').not.toHaveLength(0);
    await expect(admin.page.getByTestId('live-play-or-draw-play'), 'no coin toss').toHaveCount(0);
    await expect(confirmYes(admin.page), 'no mulligan').toHaveCount(0);

    // tr-lands.state: the rest of the scripted board, not a fresh deal — a
    // fresh game never has five lands out before its first land drop.
    for (const name of ['Tundra', 'Sunbaked Canyon', 'Glacial Fortress']) {
      await expect.poll(() => ownNamed(admin.page, name), `the scripted ${name} is on the board`).not.toHaveLength(0);
    }
    return matchIdOf(admin.page.url())!;
  }

  async function adminConcedes(): Promise<void> {
    await concede(admin.page, { timeout: 30_000 });
    await expect(admin.page.getByTestId('game-result-room'), 'the game is over').toBeVisible({ timeout: 30_000 });
  }
});

/** The other board rooms, each by a few of the permanents its own `tr-*.state` puts on the admin's side. */
const OTHER_BOARDS: readonly { name: string; own: Record<string, number> }[] = [
  { name: 'Testing: Board — Exiled-card chips', own: { 'Food Chain': 1, 'Banisher Priest': 1, 'Mosswort Bridge': 1 } },
  // A fresh game never has four lands out on turn 1.
  { name: 'Testing: Board — Fact or Fiction piles', own: { Island: 4 } },
];

for (const board of OTHER_BOARDS) {
  forgeTest(forge.ok ? `an admin starts "${board.name}" vs the AI and lands on its board` : `an admin starts "${board.name}" — SKIPPED: ${forge.reason}`, async ({ browser, stack }) => {
    test.setTimeout(2 * 60_000);
    const admin = await openFriend(browser, 'admin');
    await admin.page.goto(`${stack.origin}${PREFIX}/`);
    const row = admin.page.getByTestId('room-row').filter({ has: admin.page.getByTestId('room-name').getByText(board.name, { exact: true }) });
    await expect(row, 'the Testing section lists the room for an admin').toBeVisible({ timeout: 15_000 });
    await row.getByTestId('room-enter').click();
    await admin.page.waitForURL((url) => matchIdOf(url.href) !== undefined, { timeout: 60_000 });
    await expect(admin.page.locator('[aria-label="Game board"]'), 'the match board is up').toBeVisible({ timeout: 30_000 });
    for (const [name, count] of Object.entries(board.own)) {
      await expect.poll(() => ownNamed(admin.page, name).then((ids) => ids.length), `the scripted ${name} is on the board`).toBe(count);
    }
    await expect(admin.page.getByTestId('live-play-or-draw-play'), 'no coin toss').toHaveCount(0);
    await expect(confirmYes(admin.page), 'no mulligan').toHaveCount(0);
  });
}

/**
 * The scenario picker room: any board the server ships, opened against the AI with no room of its own.
 * Searched by words of its header's first line, picked, and the match opens on that board.
 */
forgeTest(forge.ok ? 'an admin picks a shipped scenario in the scenario picker room and lands on its board' : `an admin picks a shipped scenario — SKIPPED: ${forge.reason}`, async ({ browser, stack }) => {
  test.setTimeout(2 * 60_000);
  const admin = await openFriend(browser, 'admin');
  await admin.page.goto(`${stack.origin}${PREFIX}/`);
  const row = admin.page.getByTestId('room-row').filter({ has: admin.page.getByTestId('room-name').getByText('Testing: Board — pick a scenario', { exact: true }) });
  await expect(row, 'the Testing section lists the picker for an admin').toBeVisible({ timeout: 15_000 });
  await row.getByTestId('room-enter').click();
  await admin.page.waitForURL(/\/room\/r-[0-9a-f]{12}$/, { timeout: 15_000 });

  const options = admin.page.getByTestId('scenario-option');
  await expect(options.first(), 'the picker lists the shipped scenarios').toBeVisible({ timeout: 15_000 });
  const listed = await options.count();
  // af744-exile-chips.state's header: "… permanents beside the cards exiled with them."
  await admin.page.getByTestId('scenario-search').fill('exiled with them');
  await expect.poll(() => options.count(), 'the search narrows the list').toBeLessThan(listed);
  await admin.page.locator('[data-testid="scenario-option"][data-scenario="af744-exile-chips"]').click();

  await admin.page.waitForURL((url) => matchIdOf(url.href) !== undefined, { timeout: 60_000 });
  await expect(admin.page.locator('[aria-label="Game board"]'), 'the match board is up').toBeVisible({ timeout: 30_000 });
  for (const name of ['Food Chain', 'Banisher Priest', 'Mosswort Bridge', 'Grizzly Bears']) {
    await expect.poll(() => ownNamed(admin.page, name).then((ids) => ids.length), `the scripted ${name} is on the board`).toBe(1);
  }
  await expect(admin.page.getByTestId('live-play-or-draw-play'), 'no coin toss').toHaveCount(0);
  await expect(confirmYes(admin.page), 'no mulligan').toHaveCount(0);
});
