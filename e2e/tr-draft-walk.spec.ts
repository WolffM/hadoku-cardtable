/**
 * "Testing: Draft pod — one pick left" (`games/magic/server/src/room/testing-rooms.ts`), walked as the
 * operator asked to walk it, 2026-11-19: *"something that lets me get through every single phase (one
 * pick left in draft, opponent concedes after turn1) that way i can see all of it."*
 *
 * An admin opens the seeded room from the front page and is its drafter: one card is in front of them,
 * the last of the draft. They take it, build and press Play, which lands on the room's page; their own
 * table's card is lit there, and its press and then Enter game on the table's page open game 1.
 * The AI gives the game up at the start of its second turn (`play/ai-concedes.ts`), so the board ends
 * on a win nobody pressed Concede for; the sideboard step and game 2 follow, the AI gives that up too,
 * and the pod's round 2 is paired: back on the room's page, the round-2 table is the one lit. Every
 * step between two games is pressed through `play/board.ts`'s own drivers. Real Forge throughout: the turn the server reads and the end it
 * makes of a game Forge is still playing are what this proves.
 *
 * `[draft-walk]` lines are the evidence, one per step.
 */
import { expect, test, type APIRequestContext } from '@playwright/test';

import type { PodView } from '../packages/shared/src/pod.ts';

import { trimMainDeck } from './deckBuilder.ts';
import { PREFIX } from './identities.ts';
import { ROOM_PAGE, enterMyGame, litCard, makeTitled, pressIntoGame2, readyFromSideboard, resizeWindow, roomIdOfUrl, says, serverLog } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { connectHands } from './play/hands.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { answerPrompt } from './play/prompts.ts';
import { pickFromPack } from './draftActions.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const ROOM_NAME = 'Testing: Draft pod — one pick left';
const UI_TIMEOUT = 30_000;
/** A game the AI gives up: the opening, a turn each, and the AI's second turn beginning. */
const GAME_TIMEOUT = 4 * 60_000;
const MATCH_URL = /#\/match\/(m-[0-9a-f]{12})$/;
const say = (line: string): void => console.log(`[draft-walk] ${line}`);

interface RoomBody {
  members: { id: string; name: string }[];
  game: { pod: PodView };
}

async function roomOf(request: APIRequestContext, origin: string, roomId: string): Promise<RoomBody> {
  return (await (await request.get(`${origin}${PREFIX}/api/rooms/${roomId}`)).json()) as RoomBody;
}

/**
 * The admin's seat, played forward until the game is over by the hands every spec's filler play uses
 * (`play/hands.ts`: the coin toss, the keep, a land, a spell, a discard to seven), with the dialogs
 * those hands leave to the board answered as `grindPriority` answers them (`answerPrompt`).
 */
async function playUntilOver(admin: Friend): Promise<void> {
  const { page } = admin;
  const hands = await connectHands(admin, 0);
  const deadline = Date.now() + GAME_TIMEOUT;
  try {
    while ((await page.getByTestId('game-result').count()) === 0) {
      if (Date.now() > deadline) throw new Error(`the game did not end in ${GAME_TIMEOUT} ms — says "${await says(page)}"; the hands' last acts:\n${hands.log.slice(-12).join('\n')}`);
      await answerPrompt(page);
      await page.waitForTimeout(250);
    }
  } finally {
    await hands.close();
  }
}

test(titled('the walk room: an admin makes the draft’s last pick, builds, and wins two games the AI gives up on its second turn'), async ({ browser }) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(15 * 60_000);

  const stack = await startPlayStack(forge);
  try {
    const admin = await openFriend(browser, 'admin');
    const page = admin.page;

    /* ── the seeded room, from the front page ────────────────────────── */
    await page.goto(`${stack.origin}${PREFIX}/`);
    const row = page.getByTestId('room-row').filter({ has: page.getByTestId('room-name').getByText(ROOM_NAME, { exact: true }) });
    // Seeded after `listen`, behind the other testing rooms: the list is read again until it is there.
    await expect(async () => {
      if ((await row.count()) === 0) await page.reload();
      await expect(row).toBeVisible({ timeout: 5_000 });
    }, 'the Testing section lists the walk room for an admin').toPass({ timeout: 90_000 });
    await row.getByTestId('room-enter').click();
    await page.waitForURL(/\/room\/r-[0-9a-f]{12}/, { timeout: UI_TIMEOUT });
    const roomId = roomIdOfUrl(page.url());
    const entered = await roomOf(admin.context.request, stack.origin, roomId);
    const me = entered.members.find((m) => m.name === 'e2e-admin');
    if (me === undefined) throw new Error('the admin is not among the room’s own members');
    expect(entered.members, 'the stand-in gave its place up: the admin is the room’s one member').toHaveLength(1);
    expect(entered.game.pod.phase).toBe('drafting');
    // `useWhoami()` is how the pod knows which seat is mine; this edge serves no `/session/whoami`.
    await admin.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: 'e2e-admin' } }));
    await page.reload();
    await resizeWindow(page, { width: 1280, height: 800 });

    /* ── one pick left: the draft's last card ────────────────────────── */
    await expect(page.getByTestId('pod'), 'the draft, under way').toBeVisible({ timeout: UI_TIMEOUT });
    const grid = page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' });
    if ((await grid.getAttribute('aria-pressed')) !== 'true') await grid.click();
    const pack = page.locator('[data-testid="pack"] button[data-testid="card"]');
    await expect(pack, 'one card in front of me: the last pick of the draft').toHaveCount(1, { timeout: UI_TIMEOUT });
    await pickFromPack(page, 0);
    await expect(page.getByTestId('deck-editor'), 'that pick finishes the draft: the builder opens').toBeVisible({ timeout: UI_TIMEOUT });
    say(`room ${roomId}: the one pick made, the builder is open`);
    await trimMainDeck(page, 40, 'admin');

    /* ── Play → the room's page → my lit card → my table's page → Enter game ── */
    await page.getByTestId('play-deck').click();
    await enterMyGame(page, MATCH_URL, UI_TIMEOUT);
    await expect(page.locator('[aria-label="Game board"]'), 'game 1').toBeVisible({ timeout: UI_TIMEOUT });
    const game1 = new URL(page.url()).hash;
    say(`entered ${game1}`);

    /* ── game 1: the AI gives it up on its second turn ───────────────── */
    await playUntilOver(admin);
    await expect(page.locator('[data-testid="game-result"][data-result="victory"]'), 'game 1 is mine: the AI conceded').toBeVisible({ timeout: UI_TIMEOUT });
    const conceded = (): Record<string, unknown>[] => serverLog(stack).filter((l) => l.evt === 'ai-conceded');
    expect(conceded(), 'the server ended it for the AI, once').toHaveLength(1);
    say(`game 1 won: ai-conceded ${JSON.stringify(conceded()[0])}`);

    /* ── sideboard, then game 2 behind Enter game ────────────────────── */
    await readyFromSideboard(page);
    await pressIntoGame2(page, MATCH_URL, UI_TIMEOUT);
    await page.waitForURL((url) => MATCH_URL.test(url.toString()) && url.hash !== game1, { timeout: UI_TIMEOUT });
    await expect(page.locator('[aria-label="Game board"]'), 'game 2').toBeVisible({ timeout: UI_TIMEOUT });
    say(`entered ${new URL(page.url()).hash}`);

    /* ── game 2: given up too; the series is mine 2–0 and round 2 is paired ── */
    await playUntilOver(admin);
    await expect(page.locator('[data-testid="game-result"][data-result="victory"]'), 'game 2 is mine').toBeVisible({ timeout: UI_TIMEOUT });
    expect(conceded(), 'every game of the series, not only the first').toHaveLength(2);
    expect(serverLog(stack).filter((l) => l.evt === 'concede-forced'), 'no concede was left for the watchdog').toEqual([]);
    await expect
      .poll(async () => (await roomOf(admin.context.request, stack.origin, roomId)).game.pod.round, { timeout: UI_TIMEOUT, message: 'the series is over: the pod is on round 2' })
      .toBe(2);
    const pod = (await roomOf(admin.context.request, stack.origin, roomId)).game.pod;
    const mine = pod.results.find((r) => r.round === 1 && (r.playerA === me.id || r.playerB === me.id));
    expect(mine, 'round 1 has my result').toBeDefined();
    expect(mine!.playerA === me.id ? [mine!.gamesA, mine!.gamesB] : [mine!.gamesB, mine!.gamesA], 'won 2–0').toEqual([2, 0]);
    say(`series won 2–0; round ${pod.round} of ${pod.rounds} paired`);

    /* ── the series over: the room's page, where round 2's table is mine and lit ── */
    if (!ROOM_PAGE.test(page.url())) await page.getByTestId('game-result-room').click();
    await expect(page, 'after the series, the room’s page').toHaveURL(ROOM_PAGE, { timeout: UI_TIMEOUT });
    await expect(litCard(page), 'round 2’s table is lit for the seat the stand-in handed over').toHaveCount(1, { timeout: UI_TIMEOUT });
    await expect(page.locator('[data-testid="pod-tables-row"][data-phase="done"][data-mine]'), 'and round 1’s is on the bracket as mine').toHaveCount(1, { timeout: UI_TIMEOUT });
    say('back on the room’s page: round 2’s table is lit');
  } finally {
    await stack.stop();
  }
});
