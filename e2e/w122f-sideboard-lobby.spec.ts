/**
 * The lobby's own path into the series' sideboard step.
 *
 * The operator: *"sideboarding entered from the room lobby is exactly the in-game sideboarding
 * screen; the site's top bar does not show."* Alice stays on the match screen for HER sideboard;
 * bob leaves to the room (closing nothing — the rejoin path) and presses "Sideboard" on the room's
 * own `TableCard`. Both land on the SAME panel: `data-testid="game-result"` wrapping
 * `data-testid="sideboard-step"` inside `.live__sideboard` — the exact markup
 * `series/GameResultScreen.tsx`'s `SeriesSideboardPanel` draws either way — and both hold the
 * chrome shell as `'match'` (`chrome/shell.ts`'s `data-shell`), so a narrow portrait viewport hides
 * the site's top bar on bob's lobby path the same as it does on alice's in-game one.
 *
 * The operator, 2026-12-17: *"when i click ready, it should take me into the game immediately if my
 * opponent is also ready. otherwise it can take me back to the lobby until my opponent is ready."*
 * Alice readies first, on the match screen, and is taken to the room; bob's Ready, on the lobby's
 * step, completes the pair and walks him into game 2 from there, and the room carries alice in.
 * Neither presses "Enter game".
 *
 * `[w122f-lobby]` lines are the evidence.
 */
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

import { enterMatch, makeTitled, press, resizeWindow, roomIdOfUrl, serverLog, waitsInRoom, walkedIntoNextGame, matchIdOf } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { concede } from './play/concede.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const say = (line: string): void => console.log(`[w122f-lobby] ${line}`);

forgeTest(
  titled(
    'sideboarding from the room lobby is the same panel as the in-game step, and Ready walks both into game 2 from either',
  ),
  async ({ browser, stack }) => {
    test.setTimeout(6 * 60_000);
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');

    const { matchId: match1, roomUrl } = await enterMatch(alice, bob, stack.origin);
    const roomId = roomIdOfUrl(roomUrl);
    say(`game 1 live: ${match1}`);

    /* ── game 1 ends; both press Rematch (bob is the loser) ──────────── */
    await concede(bob.page);
    for (const f of [alice, bob]) await expect(f.page.getByTestId('game-result'), `${f.name}: result`).toBeVisible({ timeout: 45_000 });
    for (const f of [alice, bob]) await expect(f.page.getByTestId('game-result-rematch'), `${f.name}: Rematch offered`).toBeEnabled({ timeout: 15_000 });
    for (const f of [alice, bob]) await press(f.page, 'game-result-rematch');
    say('game 1 ended, bob conceded; both pressed Rematch');

    /* ── alice stays on the match screen: in-game sideboard ───────────── */
    await expect(alice.page.getByTestId('game-result-next'), 'alice: outcome with Next').toBeVisible({ timeout: 20_000 });
    await press(alice.page, 'game-result-next');
    await expect(alice.page.getByTestId('sideboard-step'), 'alice: in-game sideboard step').toBeVisible({ timeout: 20_000 });
    const aliceDom = await alice.page.getByTestId('game-result').evaluate((el) => ({
      tag: el.tagName,
      className: el.className,
      panel: el.querySelector('.live__sideboard')?.className ?? null,
      hasStep: el.querySelector('[data-testid="sideboard-step"]') !== null,
    }));
    say(`alice (in-game) panel: ${JSON.stringify(aliceDom)}`);
    await alice.page.screenshot({ path: fileURLToPath(new URL('../docs/handoff/w122-F2/desktop-ingame-sideboard.png', import.meta.url)) });

    /* ── bob leaves to the room, then presses "Sideboard" on the table card ── */
    await bob.page.goto(roomUrl);
    await expect(bob.page.getByTestId('room-table-link'), 'bob: the room draws Sideboard, not the board').toBeVisible({ timeout: 20_000 });
    // A real `<a href>`, same as `e2e/af33-back-to-room.spec.ts` and `e2e/w71-bo3.spec.ts` click it:
    // a plain Playwright `.click()`, not the `press()` helper above (that one is for the ActionButtons
    // `w69-rematch.spec.ts`'s own discipline covers; a synthetic mouse click at a computed bounding box
    // does not reliably carry an anchor's own navigation).
    await expect(bob.page.getByTestId('room-table-link'), 'bob: the card’s way on is the sideboard step').toHaveAttribute('data-door', 'sideboard');
    await bob.page.getByTestId('room-table-link').click();
    await bob.page.waitForURL(new RegExp(`/room/${roomId}/table/[^/]+/sideboard$`), { timeout: 20_000 });
    await expect(bob.page.getByTestId('table-sideboard-page').getByTestId('table-sideboard'), 'bob: the sideboard step, on its own screen').toBeVisible({ timeout: 20_000 });
    await expect(bob.page.getByTestId('table-page'), 'bob: the step is not held by the table page').toHaveCount(0);
    await expect(bob.page.getByTestId('sideboard-step'), 'bob: the lobby path reaches the same sideboard step').toBeVisible({ timeout: 20_000 });
    const bobDom = await bob.page.getByTestId('game-result').evaluate((el) => ({
      tag: el.tagName,
      className: el.className,
      panel: el.querySelector('.live__sideboard')?.className ?? null,
      hasStep: el.querySelector('[data-testid="sideboard-step"]') !== null,
    }));
    say(`bob (room lobby) panel: ${JSON.stringify(bobDom)}`);
    await bob.page.screenshot({ path: fileURLToPath(new URL('../docs/handoff/w122-F2/desktop-lobby-sideboard.png', import.meta.url)) });

    // The SAME panel, not a lookalike — same tag, same class on the outer section and the inner
    // `.live__sideboard`, both carrying a `sideboard-step`.
    expect(bobDom, "bob's lobby-entered panel matches alice's in-game one").toEqual(aliceDom);

    /* ── the site header: not drawn while the sideboard step is, on either path, a phone included ──
     * (`@hadoku/game-ui`'s toolbar page: its controls are in the chat's toolbar). */
    const header = (page: Page) => page.locator('.cardtable-chrome[data-shell="match"] > .app-header');
    const aliceViewport = alice.page.viewportSize();
    const bobViewport = bob.page.viewportSize();
    const phone = { width: 390, height: 844 };
    await resizeWindow(alice.page, phone);
    await resizeWindow(bob.page, phone);
    await expect(header(alice.page), 'alice (in-game): no header on a narrow phone').toBeHidden({ timeout: 10_000 });
    await expect(header(bob.page), 'bob (room lobby): none there either').toBeHidden({ timeout: 10_000 });
    await alice.page.screenshot({ path: fileURLToPath(new URL('../docs/handoff/w122-F2/phone-ingame-sideboard.png', import.meta.url)) });
    await bob.page.screenshot({ path: fileURLToPath(new URL('../docs/handoff/w122-F2/phone-lobby-sideboard.png', import.meta.url)) });
    say('both paths hide the top bar on a narrow phone');
    if (aliceViewport !== null) await resizeWindow(alice.page, aliceViewport);
    if (bobViewport !== null) await resizeWindow(bob.page, bobViewport);

    /* ── Ready is the way into game 2, from either path ── */
    await alice.page.getByTestId('sideboard-step').getByTestId('sideboard-ready').click();
    await waitsInRoom(alice.page);
    expect(bob.page.url(), 'bob: still on his sideboard step').toMatch(new RegExp(`/room/${roomId}/table/[^/]+/sideboard$`));
    say('alice readied first: she waits in the room');
    await bob.page.getByTestId('sideboard-step').getByTestId('sideboard-ready').click();
    for (const f of [alice, bob]) await walkedIntoNextGame(f.page);
    const isNewMatch = (url: string): boolean => ![undefined, match1].includes(matchIdOf(url));
    await alice.page.waitForURL((u) => isNewMatch(u.href), { timeout: 60_000 });
    await bob.page.waitForURL((u) => isNewMatch(u.href), { timeout: 60_000 });
    const match2 = matchIdOf(alice.page.url());
    expect(match2, 'a fresh match, not game 1 again').not.toBe(match1);
    expect(matchIdOf(bob.page.url())).toBe(match2);
    say(`game 2 live: ${match2}, both walked in by their Ready`);
    expect(serverLog(stack).find((r) => r.evt === 'room-match-started' && r.matchId === match2), 'the server actually started game 2').toBeTruthy();
  },
);
