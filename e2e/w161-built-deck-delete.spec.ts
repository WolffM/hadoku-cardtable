/**
 * Deleting a deck you built keeps what it played (the operator, 2026-12-04: *"make sure this doesn't
 * break replays"*). A built deck, starred, is sat against the AI in Free play; while the match runs,
 * the builder in a second tab deletes it (`built-delete`, pressed twice). The match plays on to a
 * concede. Then the server built the match's stats report at its end, the Library and the person's
 * document hold nothing for the deleted id (no deck, no star, no last-played stamp), and the match's
 * replay opens and plays to its end. A friend opens it: a Bo1 open to a Rematch is still its player's
 * series, whose replay is withheld from them (`Lobby.stillPlaying`), deck or no deck.
 *
 * A seat holds its deck's text, never the built id (`http/routes.ts`'s `matchStart`), and the report
 * names the deck by the `Name=` in that text (`stats/report.ts`'s `summarizeDeck`). A built deck kept
 * after its match is found by that text and stamped last played (`stats/index.ts`), which its Library
 * tile reads. This stack has no
 * stats store, so the report is read as built from the server's log: `match-source` for the match
 * and no `stats-skipped`. How the stats page draws that row is `StatsDecks.test.ts`'s.
 *
 * Needs a Forge build (`CARDTABLE_FORGE_JAR` + `CARDTABLE_FORGE_RES`); without one the test SKIPS
 * and its title says why. `[w161-delete]` lines are the evidence.
 */
import { expect, test } from '@playwright/test';

import { PREFIX } from './identities.ts';
import { makeTitled, serverLog } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { pressIntoTurnOne } from './play/turn.ts';
import { playBuiltDeckVsBot } from './play/vs-bot.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);
/** A one-mana creature in the fixture catalog (`e2e/fixtures/sets-catalog.json`). */
const CARD = 'Goblin Mountaineer';

interface MyLibrary {
  favourites: Record<string, number>;
  decks: Record<string, unknown>;
  built: { id: string; name: string }[];
}

forgeTest(titled('a built deck deleted mid-match keeps its match, its replay and its report, and leaves the Library'), async ({ browser, stack }) => {
  test.setTimeout(6 * 60_000);
  const { page, context } = await openFriend(browser, 'alice');
  const api = context.request;
  const library = async (): Promise<MyLibrary> => (await (await api.get(`${stack.origin}${PREFIX}/api/me/library`)).json()) as MyLibrary;

  const name = `w161 delete ${Date.now()}`;
  await playBuiltDeckVsBot(page, api, stack.origin, name, `[metadata]\nName=${name}\n[Main]\n4 ${CARD}\n56 Mountain\n`);
  const matchId = /#\/match\/(m-[0-9a-f]{12})$/.exec(page.url())?.[1];
  expect(matchId, 'the match has an id').toBeDefined();
  const builtId = (await library()).built.find((b) => b.name === name)?.id;
  expect(builtId, 'the deck is one of my built decks').toBeDefined();
  const starred = await api.put(`${stack.origin}${PREFIX}/api/me/favourites/${encodeURIComponent(builtId!)}`, { data: { on: true } });
  expect(starred.status(), await starred.text()).toBe(200);
  await pressIntoTurnOne(page);
  console.log(`[w161-delete] ${builtId} is playing ${matchId}`);

  // The builder, in a second tab, while the match runs: the Library shows the deck, and Delete takes it.
  const builder = await context.newPage();
  const tile = builder.locator(`[data-testid="library"] [data-deck-id="${builtId}"]`);
  await builder.goto(`${stack.origin}${PREFIX}/#/library`);
  await expect(tile, 'the Library shows the deck before it is deleted').toBeVisible({ timeout: 30_000 });
  await builder.goto(`${stack.origin}${PREFIX}/#/decks/${encodeURIComponent(builtId!)}`);
  const del = builder.getByTestId('built-delete');
  await expect(del).toHaveText('Delete', { timeout: 30_000 });
  await del.click();
  await expect(del).toHaveText('Delete?');
  await del.click();
  await builder.waitForURL(/#\/decks$/, { timeout: 15_000 });
  expect((await library()).built.map((b) => b.id), 'the deck is gone').not.toContain(builtId);

  // The match did not notice: it plays on, and ends.
  await page.bringToFront();
  await expect(page.locator('[aria-label="Game board"]'), 'the match is still on').toBeVisible();
  await page.getByTestId('live-concede').click();
  await page.getByTestId('live-concede-yes').click();
  await expect(page.getByTestId('game-result'), 'the match ends').toBeVisible({ timeout: 30_000 });

  // Its report was built at its end, after the delete.
  await expect.poll(() => serverLog(stack).some((r) => r.evt === 'match-source' && r.matchId === matchId), { timeout: 30_000, message: 'the report read the match at its end' }).toBe(true);
  expect(serverLog(stack).filter((r) => r.evt === 'stats-skipped' && r.matchId === matchId), 'the report was not skipped').toEqual([]);

  // Nothing of the deck is left in the person's document, the stamp at the match's end included.
  const after = await library();
  expect(after.built.map((b) => b.id)).not.toContain(builtId);
  expect(Object.keys(after.favourites), 'no star').not.toContain(builtId);
  expect(Object.keys(after.decks), 'no last-played stamp').not.toContain(builtId);
  await builder.goto(`${stack.origin}${PREFIX}/#/library`);
  await expect(builder.getByTestId('library-tab-decks').locator('.library__count'), 'the Library has answered').toBeVisible({ timeout: 30_000 });
  await expect(tile, 'the Library lists no deck for the id').toHaveCount(0);
  console.log(`[w161-delete] after the match: ${after.built.length} built decks, none ${builtId}; decks stamped ${JSON.stringify(Object.keys(after.decks))}`);

  // The replay opens and plays to its end.
  const carol = await openFriend(browser, 'carol');
  await expect
    .poll(async () => ((await (await carol.context.request.get(`${stack.origin}${PREFIX}/api/replays/stored?ids=${matchId}`)).json()) as { stored: string[] }).stored, { timeout: 30_000, message: 'the recording is kept' })
    .toEqual([matchId]);
  await carol.page.goto(`${stack.origin}${PREFIX}/#/replay/${matchId}`);
  await expect(carol.page.getByTestId('replay-bar'), 'the replay opens').toBeVisible({ timeout: 30_000 });
  await carol.page.getByTestId('replay-bar-speed-4').click();
  await expect.poll(() => carol.page.getByTestId('game-result').isVisible(), { timeout: 120_000, message: 'the replay plays to the same ending' }).toBe(true);
  console.log(`[w161-delete] the replay of ${matchId} played to its end`);
});

forgeTest(titled('a built deck kept after its match reads as played on its Library tile'), async ({ browser, stack }) => {
  test.setTimeout(5 * 60_000);
  const { page, context } = await openFriend(browser, 'alice');
  const api = context.request;
  const library = async (): Promise<MyLibrary> => (await (await api.get(`${stack.origin}${PREFIX}/api/me/library`)).json()) as MyLibrary;

  const name = `w161 kept ${Date.now()}`;
  await playBuiltDeckVsBot(page, api, stack.origin, name, `[metadata]\nName=${name}\n[Main]\n4 ${CARD}\n56 Mountain\n`);
  const builtId = (await library()).built.find((b) => b.name === name)?.id;
  expect(builtId, 'the deck is one of my built decks').toBeDefined();
  expect(Object.keys((await library()).decks), 'not played before this match').not.toContain(builtId);
  await pressIntoTurnOne(page);
  await page.getByTestId('live-concede').click();
  await page.getByTestId('live-concede-yes').click();
  await expect(page.getByTestId('game-result'), 'the match ends').toBeVisible({ timeout: 30_000 });

  await expect.poll(async () => Object.keys((await library()).decks), { timeout: 30_000, message: 'the deck is stamped last played' }).toContain(builtId);
  await page.goto(`${stack.origin}${PREFIX}/#/library`);
  const tile = page.locator(`[data-testid="library"] [data-deck-id="${builtId}"]`);
  await expect(tile, 'its Library tile says when it was last played').toContainText('Last played', { timeout: 30_000 });
  console.log(`[w161-delete] ${builtId} kept after its match: ${await tile.textContent()}`);
});
