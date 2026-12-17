/**
 * What a real-room test of a card that changes the draft is written with
 * (`draft-actions.spec.ts` and its per-family siblings): a seeded cube that
 * puts the card under test in the first pack, a dealt pod of two people and
 * six AI, and readers for the pack, the public log and a card's controls.
 *
 * ## The seeded cube
 *
 * No cube on a claw holds these cards, so a spec writes its own into the
 * server's import store before the stack boots (`draft-pools.spec.ts` has the
 * mechanism): `SEEDED_COPIES` of the card under test, the rest distinct Innistrad
 * cards, both from the stack's catalog fixture (`fixtures/build-sets-catalog.ts`
 * keeps every card with a draft action by name). The first pack
 * in front of alice all but surely holds that card, and any other card is a name
 * that occurs once in the whole draft, which is what lets the pack bob receives
 * be told apart from any other. A pack holds as many copies as the shuffle gave
 * it (`deal.ts`), about six of fifteen, so a test never counts on one a pack.
 * A cube with `spare` cards more than the pod deals leaves a pack unopened.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, type Locator, type Page } from '@playwright/test';

import { pickRadio } from './click-trail.ts';
import { fillWithAi, readyPod, sitPodAt, spectate } from './podSeats.ts';
import { PREFIX } from './identities.ts';
import { resizeWindow, roomIdFromAddress } from './play/board.ts';
import type { Friend as Player } from './play/browser.ts';
import { PLAY_CATALOG, PLAY_CUBES_DIR } from './play/harness.ts';
import { submitCreateRoom } from './play/rooms.ts';
import { readRoom } from './play/api.ts';

export const UI_TIMEOUT = 30_000;
/** A bot seat's pick is on a clock, and a pack reaches a person through up to six of them. */
export const PACK_TIMEOUT = 90_000;

export const CUBE_ID = 'e2e-draft-actions';
export const CUBE_NAME = 'E2E Draft Actions';
/** Eight seats, three packs of fifteen. */
const CUBE_SIZE = 360;
/**
 * Copies of the card under test. Fewer, and a first pack may hold none (2.5e-4 here); more, and a pack may be
 * nearly nothing else, when a test wants two other cards from it (two or fewer of fifteen: 3.5e-4 here, 3.1e-3
 * at half the cube, which failed a run).
 */
const SEEDED_COPIES = 150;

/**
 * A cube of `CUBE_SIZE + spare` cards: `copies` of them are `name`
 * (`SEEDED_COPIES` unless told), the rest Innistrad cards, distinct for as long as
 * the catalog has more (it has for the usual cube). A test whose card must be
 * scarce asks for fewer copies, and then looks for it pack by pack.
 */
export function seedCube(name: string, spare = 0, copies = SEEDED_COPIES): void {
  const catalog = JSON.parse(readFileSync(PLAY_CATALOG, 'utf8')) as { cards: Record<string, { name: string; setCode: string; typeLine: string }> };
  const wanted = CUBE_SIZE - copies + spare;
  const innistrad = Object.values(catalog.cards)
    .filter((c) => c.setCode === 'ISD' && !c.typeLine.startsWith('Basic Land'))
    .map((c) => c.name)
    .sort();
  if (innistrad.length < CUBE_SIZE - SEEDED_COPIES + spare) throw new Error(`the catalog fixture has only ${innistrad.length} Innistrad cards`);
  const others = Array.from({ length: wanted }, (_, i) => innistrad[i % innistrad.length]!);
  const names = [...others, ...Array.from({ length: copies }, () => name)];
  rmSync(PLAY_CUBES_DIR, { recursive: true, force: true });
  mkdirSync(PLAY_CUBES_DIR, { recursive: true });
  writeFileSync(
    resolve(PLAY_CUBES_DIR, `${CUBE_ID}.json`),
    JSON.stringify({
      id: CUBE_ID,
      name: CUBE_NAME,
      cubeCobraId: 'e2e-fixture',
      importedBy: 'fk:e2e-fixture',
      importedAt: new Date().toISOString(),
      refreshedAt: null,
      verdict: null,
      cards: names.map((name) => ({ name, scryfallId: null })),
    }),
  );
}

export const packCards = (page: Page) => page.locator('[data-testid="pack"] button[data-testid="card"]:not([disabled])');

/** The names in the pack in front of the viewer, off each tile's own label ("Pick <name>"). */
export async function packNames(page: Page): Promise<string[]> {
  const labels = await packCards(page).evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''));
  return labels.map((l) => l.replace(/^Pick /, ''));
}

/** Waits for a pack of exactly `size` cards to be in front of the viewer, and returns its names. */
export async function packOfSize(page: Page, size: number, what: string): Promise<string[]> {
  await expect(packCards(page), what).toHaveCount(size, { timeout: PACK_TIMEOUT });
  return packNames(page);
}

/** The app's own phone breakpoint (`PackView.tsx`'s `PHONE_MAX_WIDTH`): below it a pack is taken by taps. */
const PHONE_QUERY = '(max-width: 700px)';

/**
 * Takes a card from the pack in front of `page` the way a player does. On a pointer project a click only
 * opens a card and a double-click takes it; on a phone a tap opens a fan's card and a tap on the open one
 * takes it (a grid's card goes on one tap). `which` is the card's name, its index among the pickable
 * cards, or the card's own button. Every e2e pick goes through here, so a change to the gesture is one edit.
 */
export async function pickFromPack(page: Page, which: string | number | Locator, options: { timeout?: number } = {}): Promise<void> {
  const card =
    typeof which === 'string'
      ? packCards(page).and(page.getByLabel(`Pick ${which}`, { exact: true })).first()
      : typeof which === 'number'
        ? packCards(page).nth(which)
        : which;
  const { phone, touch } = await page.evaluate((query) => ({ phone: window.matchMedia(query).matches, touch: navigator.maxTouchPoints > 0 }), PHONE_QUERY);
  if (!phone) return card.dblclick(options);
  const press = (): Promise<void> => (touch ? card.tap(options) : card.click(options));
  const pack = page.getByTestId('pack');
  const before = await pack.getAttribute('data-card-count');
  const fan = ((await pack.getAttribute('class')) ?? '').includes('pack--fan');
  await press();
  if (!fan) return;
  // A tap that only opened the card leaves it in the pack, open: the next tap takes it.
  const opened = await card
    .locator('xpath=..')
    .getAttribute('data-focused', { timeout: 1_000 })
    .then((v) => v !== null, () => false);
  if (opened && (await pack.getAttribute('data-card-count')) === before) await press();
}

export const pickNamed = (page: Page, name: string) => pickFromPack(page, name);

export const useOf = (page: Page, name: string) => page.locator(`[data-testid="draft-use"][data-card="${name}"]`);
/** How many of the log's latest lines the screen draws (`DraftScreen.tsx`'s `LOG_LINES`): an older line is on no page. */
export const LOG_LINES = 6;
export const logLines = (page: Page) => page.getByTestId('draft-log').locator('li');

/**
 * The log's lines once two readings a moment apart agree: the AI seats have run out of packs. They log what
 * they draft too, so until then any line may be pushed off the screen by theirs.
 */
export async function settledLog(page: Page): Promise<string[]> {
  let last: string[] | null = null;
  await expect
    .poll(
      async () => {
        const now = await logLines(page).allTextContents();
        const same = last !== null && now.join('\n') === last.join('\n');
        last = now;
        return same;
      },
      { message: 'the AI seats stop drafting once every pack waits on a person', timeout: UI_TIMEOUT, intervals: [1_500] },
    )
    .toBe(true);
  return last ?? [];
}

/**
 * A draft room on the seeded cube, dealt: alice at seat 0, bob at `bobSeat` (1 unless told; `'watch'`
 * gives his seat back and watches), AI in the rest, both on the pack grid, and the AI seats done with
 * every pack they can reach before alice picks.
 */
export async function dealPod(alice: Player, bob: Player, origin: string, bobSeat: number | 'watch' = 1): Promise<void> {
  const players = [alice, bob];
  await alice.page.goto(`${origin}${PREFIX}/`);
  await submitCreateRoom(alice.page, { name: `e2e draft-actions ${Date.now()}`, gameType: 'draft' });
  const roomId = await roomIdFromAddress(alice.page);
  await bob.page.goto(`${origin}${PREFIX}/#/room/${roomId}`);
  for (const p of players) await expect(p.page.getByTestId('draft-lobby'), `${p.name}: joined the room`).toBeVisible({ timeout: UI_TIMEOUT });

  // Which seat is whose reads the room's own member ids (`draft-pools.spec.ts`'s own note), once both
  // are members: a page draws the room's lobby before its own join is written (CI 11-27: bob's lobby
  // was up and the room still listed alice alone).
  let roomBody: { members: { id: string; name: string }[] } = { members: [] };
  await expect
    .poll(
      async () => {
        roomBody = await readRoom<typeof roomBody>(alice.page, roomId);
        return players.every((p) => roomBody.members.some((m) => m.name === `e2e-${p.name}`));
      },
      { timeout: UI_TIMEOUT, message: 'both players are the room’s members' },
    )
    .toBe(true);
  for (const p of players) {
    const me = roomBody.members.find((m) => m.name === `e2e-${p.name}`)!;
    await p.context.route('**/session/whoami', (route) => route.fulfill({ json: { valid: true, userId: me.id, userType: 'guest', name: `e2e-${p.name}` } }));
    await p.page.reload();
    await resizeWindow(p.page, { width: 1280, height: 800 });
  }

  await expect(alice.page.getByTestId(`pool-picker-cubes-${CUBE_ID}`), 'the seeded cube is listed').toBeVisible({ timeout: UI_TIMEOUT });
  // The picker is the room's plan, so checked means the server stored it. The verdict alone proves nothing:
  // the default cube already reads ready (CI, 11-22..11-24: four pods dealt on the default cube, no plan PUT).
  await pickRadio(alice.page, `pool-picker-cubes-${CUBE_ID}`, 'the room’s plan is the seeded cube', UI_TIMEOUT);
  await expect(alice.page.getByTestId('pool-picker-verdict'), 'Forge plays every card in it').toHaveAttribute('data-state', 'ready', { timeout: UI_TIMEOUT });

  await sitPodAt(alice.page, 0);
  if (bobSeat === 'watch') await spectate(bob.page, UI_TIMEOUT);
  else await sitPodAt(bob.page, bobSeat);
  for (const p of bobSeat === 'watch' ? [alice] : players) await readyPod(p.page);
  await fillWithAi(alice.page, UI_TIMEOUT);
  for (const p of players) {
    await expect(p.page.getByTestId('pod'), `${p.name}: the pod is dealt`).toBeVisible({ timeout: UI_TIMEOUT });
    if (p === bob && bobSeat === 'watch') continue;
    // The grid: every card is a tile a click lands on (`podSeats.ts`'s `draftUntilDone`).
    const grid = p.page.getByRole('group', { name: 'Pack layout' }).getByRole('button', { name: 'grid' });
    if ((await grid.getAttribute('aria-pressed')) !== 'true') await grid.click();
  }
  await settledLog(alice.page);
}
