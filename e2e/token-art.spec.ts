/**
 * Token art picks end to end in real Forge: a player searches "goblin" in the Library's Cards tab,
 * opens the 1/1 red Goblin token by its key (`t:r_1_1_goblin`, what Dragon Fodder makes), and picks a
 * printing that is not its default. The pick is the server's (`/api/me/art`'s `tokenPicks`). They sit
 * a deck of Mountains and Dragon Fodder against the AI, play a Mountain each turn and cast Dragon
 * Fodder once Forge offers it: both Goblins it makes are drawn as the printing picked.
 *
 * The opening hand is random, so the seat mulligans until it holds two Mountains and two Dragon Fodders.
 * The bot's deck is random too (`pickLibraryBotDeckId`), so no one turn is promised for the Fodder: a
 * Lodestone Golem makes it cost three (forge-e2e 47195326977 and 47465094785, both on its first turn),
 * a counterspell (Chancellor of the Annex) answers the first. Each of my turns tries again.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS
 * and its title says why.
 */
import { expect, test, type Page } from '@playwright/test';

import { ART_ROUTE } from './art.ts';
import { PREFIX } from './identities.ts';
import { castAndPassUntil, clickHandCard, grindPriority, makeTitled, offeredCard, offeredNamed, ownNamed, serverLog } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { railAt } from './play/combat.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { keepHandWith, playBuiltDeckVsBot } from './play/vs-bot.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
const TOKEN = 't:r_1_1_goblin';
const MAKER = 'Dragon Fodder';
const LAND = 'Mountain';
/** How many of my turns the Fodder has to make its Goblins in: a taxed one is cast a turn later, a countered one the turn after. */
const MY_TURNS = 5;
/** How long a main phase waits for Forge to offer a card before taking it as unpayable this turn. */
const OFFER_MS = 10_000;

/** Every art request answered at once with a stand-in: the claim is which id each tile asks for, not the CDN. */
const ART_STAND_IN = '<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680"><rect width="488" height="680" fill="#2a3a5a"/></svg>';

/** My battlefield's Goblins, each with the art it draws. */
const goblins = (page: Page): Promise<{ name: string; src: string }[]> =>
  page
    .locator('.seat[data-viewer] [data-zone="battlefield"] [data-board-card]')
    .evaluateAll((els) =>
      els
        .map((el) => ({ name: el.querySelector('.card__name')?.textContent?.trim() ?? '', src: el.querySelector('img.card__art')?.getAttribute('src') ?? '' }))
        .filter((c) => /goblin/i.test(c.name)),
    );

/** Pass on until it is my own first main phase of a turn after `after`; that turn. */
async function myMainAfter(page: Page, after: number): Promise<number> {
  let turn = 0;
  await grindPriority(
    [page],
    async () => {
      const at = await railAt(page);
      if (at === null || at.whose !== 'yours' || at.phase !== 'MAIN1' || at.turn <= after) return false;
      turn = at.turn;
      return true;
    },
    { timeoutMs: 120_000 },
  );
  return turn;
}

/** My hand's `name`, once Forge offers it within {@link OFFER_MS}; undefined when it does not, a turn whose mana cannot pay for it. */
async function offeredWithin(page: Page, name: string): Promise<number | undefined> {
  const until = Date.now() + OFFER_MS;
  for (;;) {
    const id = await offeredNamed(page, name, 'hand');
    if (id !== undefined || Date.now() >= until) return id;
    await page.waitForTimeout(250);
  }
}

/** Play a Mountain from my hand and wait for it on my battlefield. */
async function playLand(page: Page): Promise<void> {
  const before = (await ownNamed(page, LAND)).length;
  await clickHandCard(page, await offeredCard(page, LAND, { zone: 'hand', message: `the hand's ${LAND} is offered` }));
  await expect.poll(async () => (await ownNamed(page, LAND)).length, { timeout: 15_000, message: `${LAND} on my battlefield` }).toBe(before + 1);
}

forgeTest(titled('a picked token printing is what the board draws the tokens a card makes as'), async ({ browser, stack }) => {
  test.setTimeout(5 * 60_000);

  const alice = await openFriend(browser, 'alice');
  const page = alice.page;
  const api = alice.context.request;
  await page.route(ART_ROUTE, (route) => route.fulfill({ contentType: 'image/svg+xml', body: ART_STAND_IN }));

  const printings = ((await (await api.get(`${stack.origin}${PREFIX}/api/cards/printings?name=${TOKEN}`)).json()) as { printings: { scryfallId: string }[] }).printings.map((p) => p.scryfallId);
  expect(printings.length, `${TOKEN} has printings to choose from`).toBeGreaterThan(1);
  const picked = printings.at(-1)!;
  console.log(`[token-art] ${TOKEN}: ${printings.length} printings, default ${printings[0]}, picking ${picked}`);

  // The Library finds the token by a word of its name, and opens it by its key.
  await page.goto(`${stack.origin}${PREFIX}/#/library`);
  await page.getByTestId('library-tab-cards').click();
  await page.getByTestId('library-cards-search').fill('goblin');
  const result = page.locator(`[data-testid="library-card"]:has([data-card-id="${TOKEN}"])`);
  await expect(result, 'the search answers the token').toBeVisible({ timeout: 15_000 });
  await result.locator(`[data-card-id="${TOKEN}"]`).click();
  await expect(result).toHaveAttribute('data-open', '');
  const strip = page.getByTestId('library-printing');
  await expect(strip.first()).toBeVisible({ timeout: 15_000 });
  expect(await strip.evaluateAll((els) => els.map((el) => el.getAttribute('data-scryfall-id'))), "the token's own printings").toEqual(printings);
  await expect(strip.first(), 'its default first').toHaveAttribute('data-default', '');
  await expect(page.locator('[data-testid="library-printing"][data-oldest]'), 'a token has no oldest printing').toHaveCount(0);

  // A pick is pressed, and the server holds it under the token's key.
  const tile = page.locator(`[data-testid="library-printing"][data-scryfall-id="${picked}"]`);
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => ((await (await api.get(`${stack.origin}${PREFIX}/api/me/art`)).json()) as { tokenPicks?: Record<string, string> }).tokenPicks?.[TOKEN]).toBe(picked);

  // Mountains and Dragon Fodder, against the AI, to turn 1 with two Mountains and two Fodders in hand.
  const name = `token art ${Date.now()}`;
  await playBuiltDeckVsBot(page, api, stack.origin, name, `[metadata]\nName=${name}\n[Main]\n30 ${LAND}\n30 ${MAKER}\n`);
  await keepHandWith(page, { [LAND]: 2, [MAKER]: 2 });

  // Forge's word to my seat that a spell of mine went to the graveyard countered, not resolved: a
  // resolved Fodder goes there too, so the graveyard's count cannot tell the two apart.
  const countered = (): number => serverLog(stack).filter((r) => r.evt === 'wire-frame' && r.seat === 0 && r.message === 'Send countered spell to Graveyard').length;
  /** Cast a Fodder and pass until its Goblins are on my battlefield or it is countered: whether it was. */
  const castFodder = async (): Promise<boolean> => {
    const before = countered();
    await castAndPassUntil([page], stack, await offeredCard(page, MAKER, { zone: 'hand' }), [], async () => (await goblins(page)).length >= 2 || countered() > before);
    return countered() > before;
  };

  let turn = 0;
  for (let mine = 1; (await goblins(page)).length < 2; mine++) {
    expect(mine, `Dragon Fodder made its Goblins within my first ${MY_TURNS} turns`).toBeLessThanOrEqual(MY_TURNS);
    turn = await myMainAfter(page, turn);
    if ((await offeredWithin(page, LAND)) !== undefined) await playLand(page);
    if ((await offeredWithin(page, MAKER)) !== undefined && (await castFodder())) console.log(`[token-art] the Dragon Fodder of turn ${turn} was countered; casting another next turn`);
  }

  const drawn = await goblins(page);
  console.log(`[token-art] my Goblins draw: ${drawn.map((d) => `${d.name} ${d.src}`).join(', ')}`);
  expect(drawn, 'Dragon Fodder made two Goblins').toHaveLength(2);
  for (const { src } of drawn) expect(src, 'a Goblin is drawn as the picked printing').toContain(`/api/art/${picked}`);
});
