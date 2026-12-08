/**
 * Wave 72 §R.4's acceptance sequence (`docs/planning/wave72-2026-10-17.md`,
 * §Acceptance 1): a pod of three humans drafts, each builds a deck, round 1
 * pairs across the table with a bye, a watcher switches boards with the
 * strip, standings show, and round 2 pairs by score.
 *
 * Nobody presses anything between the editor and the game (the operator,
 * 2026-10-18: draft → deck building → inside a game already ready to play).
 * Each drafter's Play in the editor says they are done (`…/pod/play`); the
 * last one's deals round 1, and the pod screen readies and starts each table
 * by itself (`PodScreen.tsx`'s `startMyTable`) — the second of a table's two
 * players to land on the pod is the one whose start succeeds.
 *
 * The run for `-f video=true` ×1 still needs the claw dispatch per the
 * wave file; this file's own local run (jar, no video) is what found and
 * fixed the two gaps above.
 *
 * Games end by concede (not a real finish) to keep the run fast — the
 * acceptance text only needs a round to RESOLVE, not a full game.
 */
import { trimMainDeck } from './deckBuilder.ts';
import { arrangePod, draftUntilDone, readyPod } from './podSeats.ts';
import { expect, test } from '@playwright/test';

import type { Tournament } from '../packages/shared/src/pod.ts';

import { PREFIX } from './identities.ts';
import { enterMyGames, litCard, makeTitled, matchIdOf, pressEnterGame, ROOM_PAGE, pressIntoGame2, roomIdFromAddress, serverLog, sideboardFromTablePage, MATCH_URL } from './play/board.ts';
import { openFriend, type Friend as Player } from './play/browser.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { myTableThisRound, openHub, openMyTable, submitCreateRoom } from './play/rooms.ts';
import { routeRealIdentity } from './play/tournament.ts';
import { concede } from './play/concede.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;

forgeTest(
  titled('a pod of three humans drafts, builds, plays round 1 with a bye, a watcher switches boards, and round 2 pairs by score'),
  async ({ browser, stack }) => {
    test.setTimeout(8 * 60_000);

    const origin = stack.origin;
    let alice: Player | undefined;
    let bob: Player | undefined;
    let carol: Player | undefined;
    /*
     * `openFriend` (not a hand-rolled context): it already records video
     * under `CARDTABLE_E2E_VIDEO=1` (`play/browser.ts`'s own
     * `specVideoSlug`-named directory — AE20, the operator's acceptance
     * gate), the same way `e2e/w71-boards.spec.ts` already does, which a
     * hand-rolled context here skipped — the claw run that found this
     * uploaded no video at all. `/session/whoami` is routed once each
     * real `fk:` id is known, below, since `useWhoami()` is what
     * `PodSeats` uses to resolve "which seat is mine" — this e2e edge
     * stamps identity on every request but serves no `/session/whoami`
     * of its own (`e2e/embed.spec.ts`'s own note).
     */
    alice = await openFriend(browser, 'alice');
    bob = await openFriend(browser, 'bob');
    carol = await openFriend(browser, 'carol');
    const players = [alice, bob, carol];

    /* ── alice makes the pod, bob and carol find it ────────────────── */
    await alice.page.goto(`${origin}${PREFIX}/`);
    const podName = `e2e w72 pod ${Date.now()}`;
    await submitCreateRoom(alice.page, { name: podName, gameType: 'draft' });
    const roomId = await roomIdFromAddress(alice.page);
    const roomUrl = `${origin}${PREFIX}/#/room/${roomId}`;
    await bob.page.goto(roomUrl);
    await carol.page.goto(roomUrl);
    // `goto` only waits for the page to load, not for `ConstructedScreen`'s
    // own join-on-mount effect — the room has to see them as members
    // before the id lookup below can find them (`e2e/w71-boards.spec.ts`
    // hit the same race for a table-scoped PUT).
    for (const p of [bob, carol]) await expect(p.page.getByTestId('draft-lobby'), `${p.name}: joined the room`).toBeVisible({ timeout: UI_TIMEOUT });

    /*
     * `useWhoami()`'s real id is `fk:<hash of X-User-Key>`
     * (`packages/game-server/src/room/identity.ts`) — NOT the `e2e-<name>-id` this
     * harness's `X-User-Id` carries, which is the DEVICE tier's fallback
     * material and unused once a friend key is present. This reads each
     * member's REAL id off the room (already a member, by their joined
     * name) and routes `/session/whoami` to it, then reloads so
     * `useWhoami()`'s mount-only effect re-fires against it — otherwise
     * "which seat is mine" never resolves and `PodSeats` shows nobody's
     * own seat.
     */
    for (const p of players) await routeRealIdentity(p, roomId);

    /* ── all three sit — the new 8-seat lobby, not the old auto-join ── */
    for (const p of players) await expect(p.page.getByTestId('pod-seats'), `${p.name}: the pod's 8 seats are up`).toBeVisible({ timeout: UI_TIMEOUT });
    // Entering seats each at the first open seat, in whatever order the three pages got there (closing run
    // 42362641307: carol took seat 1 before bob): arranged, not sat in turn.
    await arrangePod([
      [alice.page, 0],
      [bob.page, 1],
      [carol.page, 2],
    ]);
    for (const p of players) await expect(p.page.getByTestId('seat-stand'), `${p.name}: holds their own seat`).toBeVisible({ timeout: UI_TIMEOUT });

    /* ── ready, deal, draft, build ──────────────────────────────────── */
    // A pod of three humans and no bot: every bot seated is a Swiss entrant (the operator, 2026-11-07),
    // so the owner closes the other five seats, and the three of them pair with a bye each round.
    for (const seat of [3, 4, 5, 6, 7]) await alice.page.locator(`[data-testid="pod-seat-close"][data-seat="${seat}"]`).click();
    await expect(alice.page.locator('[data-testid^="pod-seat-"][data-closed]')).toHaveCount(5);
    for (const p of players) await readyPod(p.page);
    for (const p of players) await expect(p.page.getByTestId('pod'), `${p.name}: the pod is dealt`).toBeVisible({ timeout: UI_TIMEOUT });
    await Promise.all(players.map((p) => draftUntilDone(p.page)));
    for (const p of players) {
      await expect(p.page.getByTestId('deck-editor'), `${p.name}: the finished draft opens the editor`).toBeVisible({ timeout: UI_TIMEOUT });
      await trimMainDeck(p.page, 40, p.name);
      // Play: done building, and to the room's page.
      await p.page.getByTestId('play-deck').click();
      await p.page.waitForURL(ROOM_PAGE, { timeout: UI_TIMEOUT });
    }
    // The first two wait on the room's page, shown as ready; the third's Play dealt round 1, and
    // all three are still on the room's page: nobody is carried to a table.

    /*
     * Round 1: two play, one has the bye. `pod-tables-bye` is drawn for
     * EVERYONE on the pod screen (it names the bye, it does not mean
     * "I am the bye"), so who plays is read off the room's own pairings, and
     * the page is held to it: a paired drafter's own card is lit, the bye's
     * page lights none.
     */
    const seated: Player[] = [];
    let bye: Player | undefined;
    for (const p of players) {
      await expect(p.page.getByTestId('pod-rounds'), `${p.name}: round 1, on the room’s page`).toBeVisible({ timeout: UI_TIMEOUT });
      if ((await myTableThisRound(p.page, roomId)) === null) bye = p;
      else seated.push(p);
    }
    expect(seated, 'exactly two of the three play round 1').toHaveLength(2);
    expect(bye, 'the third has the bye').not.toBeUndefined();
    for (const p of seated) await expect(litCard(p.page), `${p.name}: their own table is lit`).toHaveCount(1, { timeout: UI_TIMEOUT });
    await expect(litCard(bye!.page), 'the bye has no table: nothing is lit').toHaveCount(0);
    for (const p of players) await expect(p.page, `${p.name}: still on the room’s page`).toHaveURL(ROOM_PAGE);
    // Each of the two presses their lit card; with both at the table its game starts, and each enters it by their own press.
    await enterMyGames(seated.map((p) => p.page), MATCH_URL, UI_TIMEOUT);
    for (const p of seated) await expect(p.page.locator('[aria-label="Game board"]'), `${p.name}: at their own table`).toBeVisible({ timeout: UI_TIMEOUT });

    /* ── the bye watches via the pod's table cards, then back to the room ── */
    await bye!.page.getByTestId('pod-tables-watch').click();
    await expect(bye!.page.locator('[aria-label="Game board"]'), 'the bye is watching round 1’s table').toBeVisible({ timeout: UI_TIMEOUT });
    await bye!.page.evaluate((hash) => (window.location.hash = hash), new URL(roomUrl).hash);
    await expect(bye!.page.getByTestId('pod-tables'), 'back on the pod').toBeVisible({ timeout: UI_TIMEOUT });

    /*
     * End round 1 by concede, twice, the SAME winner both times — a clean
     * 2-0 sweep, so the series is decided after game 2 and never needs a
     * third. Fast, not a real finish: the acceptance text only needs the
     * round to RESOLVE.
     */
    const winner = seated[0]!;
    const loser = seated[1]!;
    // Each game's own id, read off the address it is played at.
    const games: (string | undefined)[] = [];
    for (let game = 0; game < 2; game++) {
      games.push(matchIdOf(winner.page.url()));
      await concede(loser.page);
      await expect(winner.page.getByTestId('game-result')).toBeVisible({ timeout: UI_TIMEOUT });
      if (game === 0) {
        // Pod tables are bo3 WITH sideboarding (every pod series is,
        // `room/series.ts`'s `seriesFormatOf`), so after game 1 the result screen opens the
        // sideboard step directly — no Rematch button in a pod (the
        // manager's own note). Both players press Ready with their
        // unchanged 75 before game 2 is dealt.
        for (const p of seated) {
          await p.page.getByTestId('game-result-next').click({ timeout: UI_TIMEOUT });
          await expect(p.page.getByTestId('sideboard-step'), `${p.name}: Next opens the sideboard step`).toBeVisible({ timeout: UI_TIMEOUT });
        }
        // The loser leaves and comes back to their table page: its one way on is
        // their sideboard step, a full screen of its own in a pod too (the rejoin
        // audit, 2026-10-19, stranded them on the round screen while the winner waited).
        await openMyTable(loser.page, roomUrl);
        await sideboardFromTablePage(loser.page, UI_TIMEOUT);
        // Q's sideboard layout fix (`8fc0f75f`) put the Ready button back
        // in the viewport — a real click again, not `dispatchEvent`.
        for (const p of seated) await p.page.getByTestId('sideboard-ready').click();
        // Game 2 starts from the two Readys; each player enters it with a press (AF639), the winner
        // from the finished game's own gate, the loser from their sideboard screen's.
        const game1Url = winner.page.url();
        await pressEnterGame(winner.page);
        await pressIntoGame2(loser.page, MATCH_URL, UI_TIMEOUT);
        await winner.page.waitForURL((url) => MATCH_URL.test(url.toString()) && url.toString() !== game1Url, { timeout: UI_TIMEOUT });
        await expect(loser.page.locator('[aria-label="Game board"]'), 'the loser is back at the table for game 2').toBeVisible({ timeout: UI_TIMEOUT });
        // Game 2: the loser of game 1 is asked play or draw — no coin (the operator, 2026-10-19: "please check").
        await expect(loser.page.getByTestId('live-play-or-draw-host'), 'game 1’s loser chooses play or draw').toBeVisible({ timeout: 30_000 });
        await expect(winner.page.getByTestId('live-play-or-draw-host'), 'the winner is not asked').toHaveCount(0);
        await expect(winner.page.getByTestId('coin-toss'), 'no coin is flipped for game 2').toHaveCount(0);
        await loser.page.getByTestId('live-play-or-draw-play').click();
      }
    }

    /* ── standings show, and round 2 pairs by score ────────────────── */
    await openHub(bye!.page, roomUrl);
    await expect(bye!.page.getByTestId('pod-standings'), 'standings after round 1').toBeVisible({ timeout: UI_TIMEOUT });
    const rows = bye!.page.getByTestId(/^pod-standings-row-\d+$/);
    await expect(rows).toHaveCount(3);
    // Round 1's table stays as its result; round 2's are the ones still to play.
    await expect.poll(
      async () => bye!.page.locator('[data-testid="pod-tables-row"]:not([data-phase="done"])').count(),
      { timeout: UI_TIMEOUT, message: 'round 2’s tables are up' },
    ).toBeGreaterThan(0);
    await expect(bye!.page.locator('[data-testid="pod-tables-row"][data-phase="done"]'), 'round 1’s table is still on show, finished').toHaveCount(1);

    /*
     * What a draft room of three keeps. Its games move the Draft rating (two signed-in people, neither
     * a test account: the server's own `stats-report` line says what it reported, on a stack with no
     * stats key too). The pod is practice, under the four people that make a draft room a tournament:
     * when the leader closes the room it is recorded, and the Tournaments page does not list it.
     */
    const leader = alice;
    await test.step("a practice draft pod's result reaches the Draft rating, not the Tournaments page", async () => {
      const reports = (): Record<string, unknown>[] => serverLog(stack).filter((r) => r.evt === 'stats-report');
      expect(games, 'both games were played at an address of their own').toEqual([expect.stringMatching(/^m-/), expect.stringMatching(/^m-/)]);
      // The Draft rating.
      await expect
        .poll(() => reports().filter((r) => games.includes(r.matchId as string)).map((r) => [r.matchId, r.mode, r.rated]), { message: 'each game is reported once, rated, in the Draft pool', timeout: UI_TIMEOUT })
        .toEqual(games.map((id) => [id, 'draft', true]));
      await expect
        .poll(() => reports().filter((r) => r.roomId === roomId).map((r) => [r.matchId, r.mode, r.rated]), { message: 'their series is reported once, beside them', timeout: UI_TIMEOUT })
        .toEqual([[`${games[0]}-series`, 'draft-series', true]]);
      // Not the Tournaments page: the pod is kept once its room ends, and is not listed.
      const closed = await leader.page.request.post(`${origin}${PREFIX}/api/rooms/${roomId}/close`, { data: {} });
      expect(closed.status(), 'the leader closes the room').toBe(200);
      await expect
        .poll(() => serverLog(stack).some((r) => r.event === 'tournament-recorded' && String(r.id).startsWith(`${roomId}-`)), { message: 'the pod is recorded when its room ends', timeout: UI_TIMEOUT })
        .toBe(true);
      const { tournaments } = (await (await leader.page.request.get(`${origin}${PREFIX}/api/tournaments`)).json()) as { tournaments: Tournament[] };
      expect(tournaments.filter((t) => t.id.startsWith(`${roomId}-`)), 'a pod of three people is practice: kept, and off the Tournaments page').toEqual([]);
    });
  },
);
