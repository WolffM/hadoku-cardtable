/**
 * Tournament mode, end to end, against the REAL built server and real Forge —
 * `docs/planning/tournament-mode-plan.md`'s own operator sequence (2026-10-22):
 * *"basically we want the pairing and lobby logic of how the draft rooms work
 * but for constructed gameplay… lock all the seats first, construct a bracket
 * and then split players off to play their games."*
 *
 * Alice leads a Constructed room, turns Tournament on (Classic, Locked), she
 * and Bob sit and pick decks; the field locks BY ITSELF the instant Bob's own
 * Ready completes it (ruling 7, 2026-10-22 — "the seats lock when all players
 * are ready", no Lock seats button). Round 1 pairs them, both reach their
 * table, the game is played to a result (concede, twice — the same move
 * `e2e/w72-pod.spec.ts` uses to settle a round fast, since the acceptance
 * text only needs the round to RESOLVE, not a full game), the round settles,
 * and standings show.
 *
 * A second, lighter test exercises the operator's 2026-10-22 AI-entrant
 * ruling (*"AI can sit in the tournament, but we can also allow byes…"*): an
 * AI entrant, seated and never readying its own seat, never blocks the lock
 * — only Bob's final Ready (the last HUMAN) does, with the AI already
 * seated. It stops after round 1 pairs — it does NOT play the AI's own
 * match to a result, because which of the three entrants round 1 gives the
 * bye to is the real server's Swiss engine's own choice (`@hadoku/draft`'s
 * `pairRound`, tour-s's to build), not something this lane can pin down
 * without one to run against.
 *
 * Classic's deck choice is the SAME `PUT /api/tables/rooms/:roomId/deck` the
 * 1v1 table always used — tour-s's landed contract (`tournament-s`,
 * f828588c), not a guess. The lock itself is `room/lobby.ts`'s
 * `#maybeLockTournament`, called from the SAME `setReady`/`sitPod`/`aiPod`
 * writes these tests already make — ruling 7's own doc.
 */
import { spectate } from './podSeats.ts';
import { expect, test } from '@playwright/test';

import type { PodView, Tournament } from '../packages/shared/src/pod.ts';

import { PREFIX } from './identities.ts';
import { makeTitled, MATCH_URL } from './play/board.ts';
import { type Friend as Player } from './play/browser.ts';
import { concede } from './play/concede.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { openMyTable } from './play/rooms.ts';
import { enterFromTablePage, enterMyGames, litCard, matchIdOf, ROOM_PAGE, serverLog, sideboardFromTablePage, toMyTable } from './play/board.ts';
import { concedeToResult, enableTournament, openRoomWithLeader, pickDeck, ready, sit, sitPickReady } from './play/tournament.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
/**
 * The longest a bot game may hold its round (`http/table-hooks.ts`'s `BOT_GAME_TIMEOUT_MS`): two Forge AIs
 * play it out for real, and past this the room settles it without them.
 */
const BOT_GAME_MS = 12 * 60_000;
const tablePage = /#\/room\/[^/]+\/table\/t-[0-9a-f]+$/;

forgeTest(
  titled('Alice leads a Classic tournament, locked decks: lock, round 1, a played result, and standings'),
  async ({ browser, stack }) => {
    test.setTimeout(8 * 60_000);

    let alice: Player | undefined;
    let bob: Player | undefined;
    const opened = await openRoomWithLeader(browser, stack.origin, `e2e tournament ${Date.now()}`);
    alice = opened.alice;
    bob = opened.bob;
    const { roomUrl, roomId } = opened;

    /* ── the leader turns Tournament on, Classic stays, Decks stays Locked ── */
    await enableTournament(alice, bob, 'locked');

    /* ── both sit and pick a deck; Ready lights once it is legal ──────── */
    await sitPickReady(alice, 0);
    // Bob's own Ready is the last thing the field needed: it locks by
    // itself, with nothing for anyone to press (ruling 7).
    await sitPickReady(bob, 1);

    /* ── round 1 pairs the only two entrants: both stay on the room's page, their table lit, and reach its game by their own presses ──── */
    for (const p of [alice, bob]) {
      await expect(litCard(p.page), `${p.name}: their own table is lit`).toHaveCount(1, { timeout: UI_TIMEOUT });
      await expect(p.page, `${p.name}: paired, and not moved`).toHaveURL(ROOM_PAGE);
    }
    await enterMyGames([alice.page, bob.page], MATCH_URL, UI_TIMEOUT);
    for (const p of [alice, bob]) await expect(p.page.locator('[aria-label="Game board"]'), `${p.name}: at the tournament table`).toBeVisible({ timeout: UI_TIMEOUT });

    /* ── settle the round by concede, twice, the same winner — 2-0, no game 3 ── */
    const winner = alice;
    const loser = bob;
    // Each game's own id, read off the address it is played at.
    const games = [matchIdOf(winner.page.url())];
    await concedeToResult(loser, winner);
    for (const p of [winner, loser]) {
      await p.page.getByTestId('game-result-next').click({ timeout: UI_TIMEOUT });
      await expect(p.page.getByTestId('sideboard-step'), `${p.name}: Next opens the sideboard step`).toBeVisible({ timeout: UI_TIMEOUT });
    }
    // The loser leaves and comes back by their table's page: its one way on is the sideboard step.
    await openMyTable(loser.page, roomUrl);
    await sideboardFromTablePage(loser.page, UI_TIMEOUT);
    for (const p of [winner, loser]) await p.page.getByTestId('sideboard-ready').click();
    // The next game exists once both are ready, but neither screen opens it by itself.
    for (const p of [winner, loser]) {
      const enter = p.page.getByTestId('game-result-enter');
      await expect(enter, `${p.name}: Enter game is offered`).toBeVisible({ timeout: UI_TIMEOUT });
      await enter.click();
    }
    await loser.page.waitForURL(MATCH_URL, { timeout: UI_TIMEOUT });
    await expect(loser.page.locator('[aria-label="Game board"]'), 'game 2, back at the table').toBeVisible({ timeout: UI_TIMEOUT });
    games.push(matchIdOf(loser.page.url()));
    await concedeToResult(loser, winner);

    /* ── the round settles; standings show ─────────────────────────── */
    await winner.page.goto(roomUrl);
    await expect(winner.page.getByTestId('pod-standings'), 'standings after round 1').toBeVisible({ timeout: UI_TIMEOUT });
    await expect(winner.page.getByTestId(/^pod-standings-row-\d+$/)).toHaveCount(2);
    // The seat strip is gone (replaced by the bracket/standings), but the
    // header's Tournament choice stays visible, reading the room's actual
    // state — just frozen (the plan's own "locked once seats lock", not hidden).
    await expect(winner.page.getByTestId('pod-lock-seats')).toHaveCount(0);
    await expect(winner.page.getByTestId('room-event-tournament')).toBeDisabled();

    /*
     * What a tournament keeps. Its games move the Constructed rating like any room's (two signed-in
     * people, neither a test account: the server's own `stats-report` line says what it reported, on a
     * stack with no stats key too), and the pod itself is kept as a tournament: its one round was the
     * last, so it is recorded the moment the round settles, and the Tournaments page lists it.
     */
    await test.step('its result reaches the stats and the Tournaments page', async () => {
      const reports = (): Record<string, unknown>[] => serverLog(stack).filter((r) => r.evt === 'stats-report');
      expect(games, 'both games were played at an address of their own').toEqual([expect.stringMatching(/^m-/), expect.stringMatching(/^m-/)]);
      // The stats.
      await expect
        .poll(() => reports().filter((r) => games.includes(r.matchId as string)).map((r) => [r.matchId, r.mode, r.rated]), { message: 'each game is reported once, rated, in the Constructed pool', timeout: UI_TIMEOUT })
        .toEqual(games.map((id) => [id, 'constructed', true]));
      await expect
        .poll(() => reports().filter((r) => r.roomId === roomId).map((r) => [r.matchId, r.mode, r.rated]), { message: 'their series is reported once, beside them', timeout: UI_TIMEOUT })
        .toEqual([[`${games[0]}-series`, 'constructed-series', true]]);
      // The Tournaments page.
      await expect
        .poll(() => serverLog(stack).some((r) => r.event === 'tournament-recorded' && String(r.id).startsWith(`${roomId}-`)), { message: 'the finished pod is recorded as a tournament', timeout: UI_TIMEOUT })
        .toBe(true);
      const { tournaments } = (await (await winner.page.request.get(`${stack.origin}${PREFIX}/api/tournaments`)).json()) as { tournaments: Tournament[] };
      const listed = tournaments.filter((t) => t.id.startsWith(`${roomId}-`));
      expect(
        listed.map((t) => ({ closed: t.closed, rounds: t.rounds, results: t.results.map((r) => [r.round, Math.max(r.gamesA, r.gamesB), Math.min(r.gamesA, r.gamesB)]), places: t.standings.map((s) => s.rank) })),
        'the Tournaments page lists it once, played to its last round, with the round’s 2–0 and both places',
      ).toEqual([{ closed: false, rounds: 1, results: [[1, 2, 0]], places: [1, 2] }]);
      const [result] = listed[0]!.results;
      expect(result!.gamesA > result!.gamesB ? result!.playerA : result!.playerB, 'whoever took the round is first').toBe(listed[0]!.standings[0]!.id);
    });
  },
);

forgeTest(
  titled('an AI entrant seats before Lock, counts toward it without blocking it, and no AI action exists once seats lock'),
  async ({ browser, stack }) => {
    test.setTimeout(5 * 60_000);

    let alice: Player | undefined;
    let bob: Player | undefined;
    const opened = await openRoomWithLeader(browser, stack.origin, `e2e tournament ai ${Date.now()}`);
    alice = opened.alice;
    bob = opened.bob;

    await enableTournament(alice, bob, 'locked');
    // Alice sits, with no deck yet: Classic's own readiness for the lock
    // is the deck (`pickDeck`'s own doc), not the seat, so the field is
    // nowhere near complete.
    await sit(alice, 0);

    /*
     * ── the leader seats an AI on a second, still-open seat — ≥ 2
     * entrants now, but it changes NOTHING about the lock: Alice herself
     * has no deck yet ──────────────────────────────────────────────────
     *
     * `isPodAi` (tour-s's fix) is true for a tournament pod's own `ai:<seat>`
     * entrant too, so `PodSeats.tsx` now draws the AI look and the Remove
     * action for it, same as the draft pod's shared `ai` — asserted here.
     */
    const openSeats = alice.page.locator('[data-testid="pod-seat-sit"]');
    const before = await openSeats.count();
    await alice.page.getByTestId('pod-seat-ai').first().click();
    await expect(openSeats, 'one fewer open seat: the AI took it').toHaveCount(before - 1, { timeout: UI_TIMEOUT });
    await expect(alice.page.getByTestId('pod-seat-ai-remove'), 'the seat now offers Remove, not AI').toHaveCount(1, { timeout: UI_TIMEOUT });
    await expect(alice.page.getByTestId('pod-tables'), 'the AI entrant alone never locks the field — Alice has no deck yet').toHaveCount(0);

    // Bob holds the seat Tournament carried him into (seat 1, so the AI took 2), and both
    // humans pick their decks — Classic's own readiness, still short of anything
    // instrumented re-checking the lock.
    await sit(bob, 1);
    await pickDeck(alice);
    await pickDeck(bob);
    await expect(alice.page.getByTestId('pod-tables'), 'both decks held, but nothing has re-checked the lock yet').toHaveCount(0);

    // Bob's own Ready is the last thing the field needed: it locks by
    // itself, with the AI entrant counted but never asked for its own.
    await ready(bob);

    /*
     * Round 1 pairs two of the three entrants; which one gets the bye is
     * the real Swiss engine's call (not proven here — see the file
     * header), so this only asserts the pod moved past its lobby for
     * both humans: no more seats, no more AI action, somewhere to watch.
     */
    for (const p of [alice, bob]) {
      await expect(p.page.getByTestId('pod-seats'), `${p.name}: the seat strip is gone once seats lock`).toHaveCount(0, { timeout: UI_TIMEOUT });
      await expect(p.page.getByTestId('pod-seat-ai'), `${p.name}: no AI action exists after lock`).toHaveCount(0);
      // Paired or with the bye, everyone is on the hub.
      await expect(p.page.getByTestId('pod-tables'), `${p.name}: the round is up`).toBeVisible({ timeout: UI_TIMEOUT });
      await expect(p.page, `${p.name}: on the room’s page`).toHaveURL(ROOM_PAGE);
    }
  },
);

/**
 * The regression this lane's priority fix needed (room r-228e5e39987e, a
 * real run): one human and three AI entrants, Classic, Decks "each round",
 * auto-locked (ruling 7) the instant Alice's own Ready completes the field
 * — no Lock seats press. `roundsFor(4) === 2`, so this plays TWO rounds:
 * round 1 pairs Alice against one AI (the other two AI settle each other
 * without a table); Alice picks THAT round's own deck, the match starts,
 * and a concede settles it; round 2 pairs her again (a new AI, the Swiss
 * engine's own call), and the SAME re-pick → match → result repeats.
 *
 * Before the fix, `tables[0]` — the room's own stale, never-played 1v1
 * table — was what the screen read for "my table": the round's own table,
 * and its per-round deck chooser, never surfaced, and the match never
 * started. This is why that bug existed at all.
 */
forgeTest(
  titled('a Classic, per-round, mostly-AI tournament: auto-lock, round 1’s own table and deck pick, a result, and round 2 again'),
  async ({ browser, stack }) => {
    test.setTimeout(8 * 60_000 + BOT_GAME_MS);

    let alice: Player | undefined;
    let bob: Player | undefined;
    const opened = await openRoomWithLeader(browser, stack.origin, `e2e tournament per-round ai ${Date.now()}`);
    alice = opened.alice;
    bob = opened.bob;
    const { roomUrl, roomId } = opened;

    await enableTournament(alice, bob, 'per-round');
    // Bob spectates (entering seated him): one human, three AI — entrants enough for two rounds
    // (`roundsFor(4) === 2`), none of Bob's own doing. Alice sits with NO
    // deck yet (Classic's own readiness for the lock, `pickDeck`'s own
    // doc) — otherwise the very first AI seated would already complete a
    // 2-entrant field and lock before the loop seats the other two.
    await spectate(bob.page, UI_TIMEOUT);
    await sit(alice, 0);
    // One AI at a time: a second click before the feed redraws lands on the same seat.
    for (let seat = 1; seat <= 3; seat++) {
      await alice.page.getByTestId('pod-seat-ai').first().click();
      await expect(alice.page.getByTestId('pod-seat-ai-remove')).toHaveCount(seat, { timeout: UI_TIMEOUT });
    }
    await pickDeck(alice);

    // Alice's own Ready is the last thing the field needed: it locks by itself.
    await ready(alice);

    /**
     * Round N's own table, vs the AI: picks THAT round's deck, waits for
     * the match, concedes — Bo3 with sideboarding (ruling 4), so ONE
     * concede is a Bo1 and the series is not yet decided (`#settleSeries`'s
     * own doc); a second, after the sideboard step, is what decides it
     * 0–2. The AI's own "ready" for sideboarding is the server's, with
     * nothing for a browser to press.
     */
    const playRound = async (round: number): Promise<void> => {
      // Paired: her own table is lit on the room's page; her press opens its page, where the round's deck is picked.
      expect(await toMyTable(alice!.page, UI_TIMEOUT), `round ${round}: no game before the deck is picked, so the card opens the table’s page`).toBe('table');
      await alice!.page.waitForURL(tablePage, { timeout: UI_TIMEOUT });
      await expect(alice!.page.getByTestId('table-round'), `round ${round} is current`).toHaveText(`Round ${round} of 2`, { timeout: UI_TIMEOUT });
      await expect(alice!.page.getByTestId('deck-mine'), `round ${round}: the round’s OWN deck chooser — never tables[0]’s`).toBeVisible({ timeout: UI_TIMEOUT });
      await alice!.page.getByTestId('deck-mine').getByTestId('deck-option').first().click();
      // The pick starts the game; she enters it by her own press.
      await enterFromTablePage(alice!.page, MATCH_URL, UI_TIMEOUT);
      await expect(alice!.page.locator('[aria-label="Game board"]'), `round ${round}: at the round’s own table`).toBeVisible({ timeout: UI_TIMEOUT });
      await concede(alice!.page);
      await expect(alice!.page.getByTestId('game-result')).toBeVisible({ timeout: UI_TIMEOUT });
      await alice!.page.getByTestId('game-result-next').click({ timeout: UI_TIMEOUT });
      await expect(alice!.page.getByTestId('sideboard-step'), `round ${round}: game 1 alone is a Bo1 — Next opens the sideboard step`).toBeVisible({ timeout: UI_TIMEOUT });
      await openMyTable(alice!.page, roomUrl);
      await sideboardFromTablePage(alice!.page, UI_TIMEOUT);
      await alice!.page.getByTestId('sideboard-ready').click();
      // Even alone against the AI, the next game does not open by itself.
      const enter = alice!.page.getByTestId('game-result-enter');
      await expect(enter, `round ${round}: Enter game is offered`).toBeVisible({ timeout: UI_TIMEOUT });
      await enter.click();
      await alice!.page.waitForURL(MATCH_URL, { timeout: UI_TIMEOUT });
      await expect(alice!.page.locator('[aria-label="Game board"]'), `round ${round}: game 2`).toBeVisible({ timeout: UI_TIMEOUT });
      await concede(alice!.page);
      await expect(alice!.page.getByTestId('game-result')).toBeVisible({ timeout: UI_TIMEOUT });
      await alice!.page.goto(roomUrl);
    };

    await playRound(1);
    /*
     * Round 1's other pairing is the two AIs', a bot game played out in Forge (the operator,
     * 2026-11-07), and round 2 pairs only once it reports. The room's page is sent no game between
     * two bots (the operator, 2026-11-29), so it is waited on by what is sent: while round 1 stands,
     * every person's match has its result, and the round moves on by itself within the bot game's clock.
     */
    const deadline = Date.now() + BOT_GAME_MS;
    for (;;) {
      const pod = ((await (await alice.context.request.get(`${stack.origin}${PREFIX}/api/rooms/${roomId}`)).json()) as { game: { pod: PodView } }).game.pod;
      if (pod.round >= 2) break;
      const decided = pod.pairings.every((p) => pod.results.some((r) => r.round === 1 && r.playerB !== null && p.players.includes(r.playerA) && p.players.includes(r.playerB)));
      expect(decided, 'round 1 still stands with every person’s match decided: on the bots’ own game').toBe(true);
      expect(pod.botGames ?? [], 'the bots’ own game is not sent').toEqual([]);
      expect(Date.now(), 'the bot game reports within its clock').toBeLessThan(deadline);
      await alice.page.waitForTimeout(2_000);
    }
    await playRound(2);

    await expect(alice.page.getByTestId('pod-standings'), 'standings after round 2').toBeVisible({ timeout: UI_TIMEOUT });
  },
);
