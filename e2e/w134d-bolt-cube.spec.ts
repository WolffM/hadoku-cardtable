/**
 * Bolt Cube's two-player burn draft, end to end, two people in real browsers against the real built
 * server and a real Forge.
 *
 * A Bolt-shaped cube comes in from the Cube Cobra stand-in (`fixtures/w134d-bolt-cube.json`: synthetic,
 * in `cubeJSON`'s shape, the e2e catalog's own names, a "4-8 Player Draft" of 3 packs of 11 and a
 * "2-Player Draft" of 8 packs of 8 with Bolt Cube's steps — pick 1, burn 1, pass, pick 2, burn 2, pass,
 * pick 1, burn 1 at random). Its primer's life 3 and deck 25 are confirmed on the import's rules step,
 * and the room takes the cube's rules. Two people and six closed seats are two seats, so the draft
 * deals the two-player format: each drafter keeps 4 a pack round and burns 4 (one of them the server's,
 * at random), 32 and 32 over eight rounds. Each builds 25 of their 32, which the editor and the gate
 * accept with no too-few issue, and the game starts with both life totals at 3.
 *
 * Cube Cobra is a stand-in here (`CARDTABLE_E2E_CUBECOBRA_ORIGIN`, as `cube-import.spec.ts` does it):
 * the server fetches a cube itself, and no test depends on cubecobra.com.
 */
import { readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { draftActionCards } from '../games/magic/packages/draft/src/actions/index.ts';
import { trimMainDeck } from './deckBuilder.ts';
import { packCards, pickFromPack } from './draftActions.ts';
import { PREFIX } from './identities.ts';
import { arrangePod, readyPod } from './podSeats.ts';
import { enterMyGames, lifeOf, makeTitled, resizeWindow, ROOM_PAGE, roomIdFromAddress } from './play/board.ts';
import { openFriend, type Friend as Player } from './play/browser.ts';
import { forgeAvailability, PLAY_CUBES_DIR, startPlayStack } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const UI_TIMEOUT = 30_000;
const MATCH_URL = /#\/match\/(m-[0-9a-f]{12})$/;

const COBRA_ID = 'e2e-bolt';
const CUBE = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures', 'w134d-bolt-cube.json'), 'utf8')) as {
  name: string;
  cards: { mainboard: { details: { name: string } }[] };
};

/** The two-player format: 8 rounds, and each drafter keeps 4 and burns 4 of every round's two packs. */
const ROUNDS = 8;
const PER_ROUND = 4;
const KEEPS = ROUNDS * PER_ROUND;
const DECK = 25;
const LIFE = '3';

const say = (line: string): void => console.log(`[w134d-bolt] ${line}`);

/** Cube Cobra's `cubeJSON` for the one cube this spec imports; 404 for any other, as the real one answers. */
async function startCubeCobra(): Promise<Server> {
  const body = JSON.stringify(CUBE);
  const server = createServer((req, res) => {
    if (req.url !== `/cube/api/cubeJSON/${COBRA_ID}`) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

/** The room as its own API answers it, read from inside the page (the edge's path, the page's own session). */
async function roomOf(page: Page, roomId: string): Promise<{ members: { id: string; name: string }[]; settings: { ruleset?: unknown } }> {
  return (await page.evaluate(
    (id) => fetch(`${window.location.pathname.replace(/(\/room\/[^/]+)?\/?$/, '/')}api/rooms/${id}`).then((r) => r.json()),
    roomId,
  )) as { members: { id: string; name: string }[]; settings: { ruleset?: unknown } };
}

/** The seat's own burn pile, by its count; no pile drawn is none burned. */
async function burnedCount(page: Page): Promise<number> {
  const pile = page.getByTestId('draft-burned');
  if ((await pile.count()) === 0) return 0;
  return Number((await pile.getAttribute('data-count')) ?? '0');
}

/** Each seat's burned count as the seat bar shows it to everyone (its flame pips), seats with none left out. */
async function seatBarBurns(page: Page): Promise<number[]> {
  const counts = await page.locator('[data-testid^="seat-"][data-testid$="-burned"]').evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-count') ?? '0')));
  return counts.sort((a, b) => a - b);
}

/**
 * `podSeats.ts`'s `draftUntilDone`, with the burn pile read as the draft goes: when a round's first pack
 * is up, the pile holds every earlier round's 4, and the seat bar shows both seats at that count; with the own pack back for its last keep of the last
 * round, it holds 31 (that pack's random burn comes after the keep, and the draft ends with it).
 * Presses the first card whatever the step is: the step decides whether a press keeps or burns.
 * Kept local to this spec (the shared drivers are nobody's this wave).
 */
async function draftBoltUntilDone(page: Page, who: string): Promise<void> {
  const grid = page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' });
  if ((await grid.getAttribute('aria-pressed')) !== 'true') await grid.click();
  let round = 0;
  let sawLastKeep = false;
  for (;;) {
    const next = await page.waitForFunction(
      () => {
        if (window.location.hash.startsWith('#/deck/')) return 'done';
        return document.querySelector('[data-testid="pack"] button[data-testid="card"]:not([disabled])') !== null ? 'pick' : null;
      },
      null,
      { timeout: 90_000, polling: 50 },
    );
    if ((await next.jsonValue()) === 'done') break;
    const now = Number(await page.getByTestId('pack-number').textContent());
    if (now !== round) {
      round = now;
      const want = PER_ROUND * (round - 1);
      await expect.poll(() => burnedCount(page), { timeout: UI_TIMEOUT, message: `${who}: ${String(want)} burned when pack ${String(round)} is up` }).toBe(want);
      await expect
        .poll(() => seatBarBurns(page), { timeout: UI_TIMEOUT, message: `${who}: the seat bar shows both seats' ${String(want)} burned` })
        .toEqual(want === 0 ? [] : [want, want]);
      say(`${who}: pack ${String(round)}, ${String(want)} burned`);
    }
    const step = page.getByTestId('draft-step');
    if (round === ROUNDS && !sawLastKeep && (await packCards(page).count()) === 2 && (await step.count()) > 0 && (await step.getAttribute('data-kind')) === 'pick') {
      sawLastKeep = true;
      const want = KEEPS - 1;
      await expect.poll(() => burnedCount(page), { timeout: UI_TIMEOUT, message: `${who}: ${String(want)} burned before the last keep` }).toBe(want);
      say(`${who}: last keep, ${String(want)} burned`);
    }
    await pickFromPack(page, 0);
    // Paced under the server's own pick rate limit (15 burst, then one per 250 ms — `PICK_RATE_LIMIT`).
    await page.waitForTimeout(400);
  }
  expect(round, `${who}: the draft ran ${String(ROUNDS)} pack rounds`).toBe(ROUNDS);
  expect(sawLastKeep, `${who}: the own pack came back for the last keep of the last round`).toBe(true);
}

test(
  titled('Bolt Cube’s two-player burn draft: its rules come in with the cube, each drafter keeps 32, builds 25, and the game starts at 3 life'),
  async ({ browser }) => {
    test.skip(!forge.ok, forge.ok ? '' : forge.reason);
    if (!forge.ok) return;
    test.setTimeout(12 * 60_000);
    expect(CUBE.cards.mainboard.length, 'the cube has enough cards for 16 packs of 8 with none repeated').toBeGreaterThanOrEqual(2 * ROUNDS * 8);
    // A card that changes the draft (an Archdemon face up, a Cogwork Librarian's swap) changes what a pick screen offers,
    // and the counts below are a plain draft's: a Bolt-shaped cube has none.
    const actions = new Set(draftActionCards());
    expect(CUBE.cards.mainboard.map((c) => c.details.name).filter((n) => actions.has(n)), 'the cube has no card that changes the draft').toEqual([]);

    // The store reads this directory once, at boot: an import left by an earlier run would be in the picker.
    rmSync(PLAY_CUBES_DIR, { recursive: true, force: true });
    const cubeCobra = await startCubeCobra();
    const stack = await startPlayStack(forge, { env: { CARDTABLE_E2E_CUBECOBRA_ORIGIN: `http://127.0.0.1:${String((cubeCobra.address() as AddressInfo).port)}` } });
    const origin = stack.origin;
    try {
      const alice: Player = await openFriend(browser, 'alice');
      const bob: Player = await openFriend(browser, 'bob');
      const players = [alice, bob];

      await alice.page.goto(`${origin}${PREFIX}/`);
      await submitCreateRoom(alice.page, { name: `e2e bolt ${String(Date.now())}`, gameType: 'draft' });
      const roomId = await roomIdFromAddress(alice.page);
      await bob.page.goto(`${origin}${PREFIX}/#/room/${roomId}`);
      await expect(bob.page.getByTestId('draft-lobby'), 'bob: joined the room').toBeVisible({ timeout: UI_TIMEOUT });

      // Each page's own member id, so "which seat is mine" resolves (`e2e/w72-pod.spec.ts` says why).
      const members = (await roomOf(alice.page, roomId)).members;
      for (const p of players) {
        const me = members.find((m) => m.name === `e2e-${p.name}`);
        if (me === undefined) throw new Error(`${p.name}: not found among the room’s own members`);
        await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: `e2e-${p.name}` } }));
        await p.page.reload();
        await resizeWindow(p.page, { width: 1280, height: 800 });
      }

      /* ── the import: the cube, its two formats, and its primer's life and deck ── */
      const page = alice.page;
      await expect(page.getByTestId('pool-picker-cubes'), 'the pool picker is up').toBeVisible({ timeout: UI_TIMEOUT });
      const verdict = page.getByTestId('pool-picker-verdict');
      await page.getByTestId('pool-picker-import-link').fill(`https://cubecobra.com/cube/overview/${COBRA_ID}`);
      await page.getByTestId('pool-picker-import-go').click();
      const confirm = page.getByTestId('import-rules');
      await expect(confirm, 'a cube that brings rules opens them to confirm').toBeVisible({ timeout: UI_TIMEOUT });
      await expect(confirm.getByTestId('ruleset-startingLife'), 'the primer’s starting life, suggested').toHaveValue(LIFE);
      await expect(confirm.getByTestId('ruleset-minMain'), 'the primer’s minimum deck, suggested').toHaveValue(String(DECK));
      await expect(confirm.getByTestId('ruleset-formats').locator('input[type="radio"]'), 'by seats, and the cube’s two formats').toHaveCount(3);
      await expect(confirm.getByTestId('import-rules-primer'), 'the primer is beside its suggestions').toBeVisible();
      await confirm.getByTestId('import-rules-save').click();
      await expect(confirm, 'saved').toHaveCount(0, { timeout: UI_TIMEOUT });
      await expect(page.getByTestId(`pool-picker-cubes-cc-${COBRA_ID}`), 'the imported cube is the room’s').toBeChecked({ timeout: UI_TIMEOUT });
      await expect(verdict, 'every card of the cube is one Forge plays').toHaveText(`${String(CUBE.cards.mainboard.length)} cards`, { timeout: UI_TIMEOUT });
      await expect(verdict).toHaveAttribute('data-state', 'ready');

      await expect
        .poll(
          async () => {
            const ruleset = (await roomOf(page, roomId)).settings.ruleset as
              | { deck: { minMain?: number }; game: { startingLife?: number }; draft: { formats: { title: string; packs: unknown[] }[] } }
              | null
              | undefined;
            return ruleset === null || ruleset === undefined
              ? null
              : { minMain: ruleset.deck.minMain, life: ruleset.game.startingLife, formats: ruleset.draft.formats.map((f) => `${f.title}: ${String(f.packs.length)}`) };
          },
          { timeout: UI_TIMEOUT, message: 'the room took the cube’s rules, as confirmed' },
        )
        .toEqual({ minMain: DECK, life: Number(LIFE), formats: ['4-8 Player Draft: 3', '2-Player Draft: 8'] });

      /* ── two people and six closed seats: two seats ─────────────────── */
      await arrangePod([
        [alice.page, 0],
        [bob.page, 1],
      ]);
      for (const seat of [2, 3, 4, 5, 6, 7]) await alice.page.locator(`[data-testid="pod-seat-close"][data-seat="${seat}"]`).click();
      await expect(alice.page.locator('[data-testid^="pod-seat-"][data-closed]')).toHaveCount(6);
      for (const p of players) await readyPod(p.page);

      /* ── the burn draft, to the end ─────────────────────────────────── */
      for (const p of players) {
        await expect(p.page.getByTestId('draft-screen'), `${p.name}: the pack is up`).toBeVisible({ timeout: UI_TIMEOUT });
        await expect(p.page.getByTestId('pick-number').locator('xpath=..'), `${p.name}: a round keeps ${String(PER_ROUND)}`).toContainText(`of ${String(PER_ROUND)}`);
      }
      await Promise.all(players.map((p) => draftBoltUntilDone(p.page, p.name)));

      /* ── the deck builder: 32 kept, 25 played ───────────────────────── */
      for (const p of players) {
        await expect(p.page.getByTestId('deck-editor'), `${p.name}: the finished draft opens the editor`).toBeVisible({ timeout: UI_TIMEOUT });
        await expect(p.page.getByTestId('main-count'), `${p.name}: every keep and no burn is in the deck`).toHaveText(String(KEEPS), { timeout: UI_TIMEOUT });
        await trimMainDeck(p.page, DECK, p.name);
        const play = p.page.getByTestId('play-deck');
        await expect(play, `${p.name}: ${String(DECK)} cards is a deck here`).toBeVisible({ timeout: UI_TIMEOUT });
        await expect(play, `${p.name}: the server’s verdict is legal`).toHaveAttribute('data-verdict', 'legal', { timeout: UI_TIMEOUT });
        await expect(p.page.getByTestId('deck-rules'), `${p.name}: no rule refuses it`).toHaveCount(0);
        await expect(p.page.getByTestId('deck-fault'), `${p.name}: no fault`).toHaveCount(0);
        await play.click();
        // The gate took the deck: Play leads to the room's page.
        await p.page.waitForURL(ROOM_PAGE, { timeout: UI_TIMEOUT });
      }

      /* ── the game: both at 3 life ───────────────────────────────────── */
      await enterMyGames([alice.page, bob.page], MATCH_URL, UI_TIMEOUT);
      for (const p of players) {
        await expect(p.page.locator('[aria-label="Game board"]'), `${p.name}: at the table`).toBeVisible({ timeout: UI_TIMEOUT });
        await expect(lifeOf(p.page, 'me'), `${p.name}: own life`).toHaveText(LIFE, { timeout: UI_TIMEOUT });
        await expect(lifeOf(p.page, 'opp'), `${p.name}: the opponent’s life`).toHaveText(LIFE, { timeout: UI_TIMEOUT });
      }
      say('imported with its rules, drafted 32 kept and 32 burned each, built 25, and the game started at 3 life');
    } finally {
      // `stack.stop()` closes every `openFriend` context itself (`e2e/w72-pod.spec.ts`).
      await stack.stop();
      await new Promise<void>((done) => cubeCobra.close(() => done()));
    }
  },
);
