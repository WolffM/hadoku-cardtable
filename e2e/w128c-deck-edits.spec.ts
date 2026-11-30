/**
 * Deck edits between matches, a draft room's setting, on by default (the operator, 2026-11-29:
 * *"between rounds before entering your next match you are able to edit and resubmit your deck"*).
 *
 * Two drafters and one AI seat, the other five closed: three entrants, two rounds. Round 1 pairs the
 * two people (people before bots), and bob concedes it 2–0 through the sideboard step; round 2 is
 * alice against the AI, who had the bye. Between the two, alice opens her deck, adds a Mountain and
 * presses Play. The deck each of her matches plays is read off the match itself
 * (`GET /api/play/matches/:id/deck`, the seat's own list), never off the room:
 *
 * - on: round 2 plays one Mountain more than round 1;
 * - off: the room offers no Edit deck, Play on the edited build is refused with its sentence, and
 *   round 2 plays exactly round 1's deck.
 *
 * `[w128c]` lines are the evidence.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';

import { trimMainDeck } from './deckBuilder.ts';
import { PREFIX } from './identities.ts';
import { arrangePod, draftUntilDone, readyPod } from './podSeats.ts';
import { enterMyGame, enterMyGames, makeTitled, pressIntoGame2, resizeWindow, roomIdFromAddress, ROOM_PAGE, sideboardFromTablePage } from './play/board.ts';
import { openFriend, type Friend } from './play/browser.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { openHub, openMyTable, submitCreateRoom } from './play/rooms.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const matchUrl = /#\/match\/(m-[0-9a-f]{12})$/;
const board = (f: Friend) => f.page.locator('[aria-label="Game board"]');

interface PodRead {
  round: number;
  pairings: { tableId: string; players: [string, string] }[];
}
interface DeckList {
  main: { count: number; name: string }[];
}

async function api<T>(f: Friend, origin: string, method: 'GET' | 'POST' | 'PATCH', path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const res = await f.context.request.fetch(`${origin}${PREFIX}/api${path}`, { method, ...(method === 'GET' ? {} : { data: data ?? {} }) });
  return { status: res.status(), body: (await res.json().catch(() => null)) as T };
}

async function podOf(f: Friend, origin: string, roomId: string): Promise<PodRead> {
  const r = await api<{ game: { pod: PodRead } }>(f, origin, 'GET', `/rooms/${roomId}`);
  expect(r.status, 'the room reads').toBe(200);
  return r.body.game.pod;
}

/** How many Mountains the deck `f`'s seat plays in the match on their page. */
async function mountainsInMatch(f: Friend, origin: string): Promise<{ matchId: string; mountains: number; main: number }> {
  const matchId = matchUrl.exec(f.page.url())?.[1];
  if (matchId === undefined) throw new Error(`${f.name} is not on a match: ${f.page.url()}`);
  const r = await api<DeckList>(f, origin, 'GET', `/play/matches/${matchId}/deck`);
  expect(r.status, `${f.name}: the match answers their own deck`).toBe(200);
  const mountains = r.body.main.filter((l) => l.name === 'Mountain').reduce((n, l) => n + l.count, 0);
  return { matchId, mountains, main: r.body.main.reduce((n, l) => n + l.count, 0) };
}

/** `loser` concedes a pod table's Bo3 2–0, through the sideboard step between the games. */
async function concedeMatch(winner: Friend, loser: Friend, roomUrl: string): Promise<void> {
  for (let game = 0; game < 2; game++) {
    await loser.page.getByTestId('live-concede').click({ timeout: UI_TIMEOUT });
    await loser.page.getByTestId('live-concede-yes').click();
    await expect(winner.page.getByTestId('game-result'), `${winner.name}: game ${game + 1} ends`).toBeVisible({ timeout: UI_TIMEOUT });
    if (game === 1) return;
    for (const p of [winner, loser]) {
      await openMyTable(p.page, roomUrl);
      await sideboardFromTablePage(p.page, UI_TIMEOUT);
      await p.page.getByTestId('sideboard-ready').click({ timeout: UI_TIMEOUT });
    }
    for (const p of [winner, loser]) await pressIntoGame2(p.page, matchUrl, UI_TIMEOUT);
    for (const p of [winner, loser]) await expect(board(p), `${p.name}: on game 2`).toBeVisible({ timeout: UI_TIMEOUT });
    await loser.page.getByTestId('live-play-or-draw-play').click({ timeout: UI_TIMEOUT }).catch(() => undefined);
  }
}

async function adjustDeckEdits(page: Page, on: boolean): Promise<void> {
  await page.getByTestId('match-rules').click();
  const toggle = page.getByTestId('deck-edits');
  if ((await toggle.getAttribute('aria-pressed')) !== String(on)) await toggle.click();
  await expect(toggle, `Deck edits between matches ${on ? 'on' : 'off'}`).toHaveAttribute('aria-pressed', String(on), { timeout: UI_TIMEOUT });
  await page.getByTestId('match-rules-popover-close').click();
}

/** Adds a Mountain to the open build and waits for its save. */
async function addMountain(page: Page): Promise<void> {
  const count = page.getByTestId('basic-Mountain-count');
  const before = Number(await count.textContent());
  await page.getByTestId('basic-Mountain-more').click();
  await expect(count).toHaveText(String(before + 1));
  await expect(page.getByTestId('deck-editor'), 'the edit is saved').toHaveAttribute('data-save', 'saved', { timeout: UI_TIMEOUT });
}

async function deckEditsCell(browser: Browser, jar: { jar: string; res: string }, deckEdits: boolean): Promise<void> {
  const stack = await startPlayStack(jar);
  const origin = stack.origin;
  const tag = deckEdits ? 'on' : 'off';
  try {
    const alice = await openFriend(browser, 'alice');
    const bob = await openFriend(browser, 'bob');
    const players = [alice, bob];

    await alice.page.goto(`${origin}${PREFIX}/`);
    await submitCreateRoom(alice.page, { name: `e2e w128c deck edits ${tag} ${Date.now()}`, gameType: 'draft' });
    const roomId = await roomIdFromAddress(alice.page);
    const roomUrl = `${origin}${PREFIX}/#/room/${roomId}`;
    await bob.page.goto(roomUrl);
    await expect(bob.page.getByTestId('draft-lobby'), 'bob: joined the room').toBeVisible({ timeout: UI_TIMEOUT });
    await expect
      .poll(async () => (await api<{ members: { name: string }[] }>(alice, origin, 'GET', `/rooms/${roomId}`)).body.members.map((m) => m.name).sort(), { timeout: UI_TIMEOUT })
      .toEqual(['e2e-alice', 'e2e-bob']);
    // `useWhoami()` reads the real `fk:` id, which this edge serves no `/session/whoami` for (`w72-pod.spec.ts`).
    const members = (await api<{ members: { id: string; name: string }[] }>(alice, origin, 'GET', `/rooms/${roomId}`)).body.members;
    const idOf = new Map<Friend, string>();
    for (const p of players) {
      const me = members.find((m) => m.name === `e2e-${p.name}`)!;
      idOf.set(p, me.id);
      await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: `e2e-${p.name}` } }));
      await p.page.reload();
      await resizeWindow(p.page, { width: 1280, height: 800 });
    }
    for (const p of players) await expect(p.page.getByTestId('pod-seats'), `${p.name}: the pod's seats are up`).toBeVisible({ timeout: UI_TIMEOUT });
    await arrangePod([
      [alice.page, 0],
      [bob.page, 1],
    ]);
    expect((await api(alice, origin, 'POST', `/rooms/${roomId}/pod/ai`, { seat: 2, on: true })).status, 'the AI takes seat 2').toBe(200);
    for (let seat = 3; seat < 8; seat++) await alice.page.locator(`[data-testid="pod-seat-close"][data-seat="${seat}"]`).click();
    await expect(alice.page.locator('[data-testid^="pod-seat-"][data-closed]')).toHaveCount(5);
    if (!deckEdits) await adjustDeckEdits(alice.page, false);
    for (const p of players) await readyPod(p.page);
    for (const p of players) await expect(p.page.getByTestId('pod'), `${p.name}: the pod is dealt`).toBeVisible({ timeout: UI_TIMEOUT });

    await Promise.all(players.map((p) => draftUntilDone(p.page)));
    for (const p of players) {
      await trimMainDeck(p.page, 40, p.name);
      await p.page.getByTestId('play-deck').click();
      await p.page.waitForURL(ROOM_PAGE, { timeout: UI_TIMEOUT });
    }

    /* ── round 1: alice and bob; bob concedes it 2–0 ─────────────────── */
    const r1 = await podOf(alice, origin, roomId);
    expect(r1.pairings.find((x) => x.players.includes(idOf.get(alice)!))?.players.includes(idOf.get(bob)!), 'round 1 pairs the two people').toBe(true);
    await enterMyGames([alice.page, bob.page], matchUrl, UI_TIMEOUT);
    for (const p of players) await expect(board(p), `${p.name}: on round 1's board`).toBeVisible({ timeout: UI_TIMEOUT });
    const first = await mountainsInMatch(alice, origin);
    console.log(`[w128c] ${tag}: round 1 ${first.matchId} alice plays ${first.main} cards, ${first.mountains} Mountain`);
    await concedeMatch(alice, bob, roomUrl);
    await expect.poll(async () => (await podOf(alice, origin, roomId)).round, { timeout: UI_TIMEOUT, message: 'round 2 pairs' }).toBe(2);
    const r2 = await podOf(alice, origin, roomId);
    const hers = r2.pairings.find((x) => x.players.includes(idOf.get(alice)!));
    expect(hers?.players.some((id) => id.startsWith('ai:')), 'round 2: alice against the AI').toBe(true);

    /* ── between the matches: alice edits her deck ───────────────────── */
    await openHub(alice.page, roomUrl);
    if (deckEdits) {
      await alice.page.getByTestId('pod-edit-deck').click({ timeout: UI_TIMEOUT });
      await addMountain(alice.page);
      await alice.page.getByTestId('play-deck').click();
      await alice.page.waitForURL(ROOM_PAGE, { timeout: UI_TIMEOUT });
      console.log(`[w128c] on: alice added a Mountain and pressed Play`);
    } else {
      await expect(alice.page.getByTestId('pod-tables'), 'the hub is up').toBeVisible();
      await expect(alice.page.getByTestId('pod-edit-deck'), 'off: the room offers no Edit deck once she has played').toHaveCount(0);
      // Straight to the builder by its address: Play on an edited build is refused with its sentence.
      await alice.page.goto(`${origin}${PREFIX}/#/deck/${roomId}`);
      await addMountain(alice.page);
      await alice.page.getByTestId('play-deck').click();
      const refusal = alice.page.getByTestId('deck-play-error');
      await expect(refusal, 'off: the resubmission is refused, and says why').toContainText('deck edits between matches are off in this room', { timeout: UI_TIMEOUT });
      console.log(`[w128c] off: Play refused: ${(await refusal.textContent()) ?? ''}`);
      await openHub(alice.page, roomUrl);
    }

    /* ── round 2: the deck alice's next match plays ──────────────────── */
    await enterMyGame(alice.page, matchUrl, UI_TIMEOUT);
    await expect(board(alice), 'alice: on round 2’s board').toBeVisible({ timeout: UI_TIMEOUT });
    const second = await mountainsInMatch(alice, origin);
    console.log(`[w128c] ${tag}: round 2 ${second.matchId} alice plays ${second.main} cards, ${second.mountains} Mountain`);
    expect(second.matchId, 'a new match').not.toBe(first.matchId);
    if (deckEdits) {
      expect(second.mountains, 'on: the next match plays the edited deck').toBe(first.mountains + 1);
      expect(second.main).toBe(first.main + 1);
    } else {
      expect(second.mountains, 'off: the next match plays the deck she started with').toBe(first.mountains);
      expect(second.main).toBe(first.main);
    }
  } finally {
    await stack.stop();
  }
}

async function runCell(browser: Browser, deckEdits: boolean): Promise<void> {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(14 * 60_000);
  await deckEditsCell(browser, forge, deckEdits);
}

test(titled('deck edits on (the default): finish a match, edit the deck, Play, and the next match plays the edited deck'), ({ browser }) => runCell(browser, true));
test(titled('deck edits off: the edit is refused with a sentence, and the next match plays the deck she started with'), ({ browser }) => runCell(browser, false));
