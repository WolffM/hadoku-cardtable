/**
 * thyeggman, 2026-11-28: *"The popup should tell the second player whether the first player has
 * mulliganed and how many cards they kept."* Against real Forge.
 *
 * Forge asks Keep/Mulligan in rounds, from the starting player round the table
 * (`MulliganService.runPlayerMulligans`). Both seats mulligan once and then keep:
 *
 *   round 1  first: no word of the other (nothing is known yet) — mulligans
 *            second: "<first> mulliganed" — mulligans
 *   round 2  first: "<second> mulliganed" — keeps, puts one card on the bottom
 *            second: "<first> mulliganed and kept 6" — keeps
 *
 * The words are the line under the popup's question (`prompt-source-text`), read with each
 * question. The match is started like `af64-mulligan-order.spec.ts` starts one: the mulligan runs on
 * the dealt hand before the scenario applies.
 *
 * `[mulligan-others]` lines are the evidence. Needs a Forge build; without one the test SKIPS and its
 * title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { enabledOk, makeTitled, says } from './play/board.ts';
import { openFriend } from './play/browser.ts';
import { confirmNo, confirmYes } from './play/confirm.ts';
import { forgeAvailability, startPlayStack } from './play/harness.ts';
import { matchUrl, readScenario } from './play/scenario.ts';

const forge = forgeAvailability();
const titled = makeTitled(forge);

const PREFIX = '/cardtable';
const handCards = (page: Page) => page.locator('[data-zone="hand"][data-owner="you"] [data-board-card]');
const contextLine = async (page: Page): Promise<string | null> => {
  const line = page.getByTestId('live-confirm').getByTestId('prompt-source-text');
  return (await line.count()) === 0 ? null : ((await line.textContent()) ?? '').trim();
};

test(titled("the Keep/Mulligan popup says whether the other player mulliganed and how many cards they kept"), async ({ browser }, testInfo) => {
  test.skip(!forge.ok, forge.ok ? '' : forge.reason);
  if (!forge.ok) return;
  test.setTimeout(4 * 60_000);
  const stack = await startPlayStack(forge);
  const alice = await openFriend(browser, 'alice');
  const bob = await openFriend(browser, 'bob');
  try {
    const res = await alice.context.request.post(`${stack.origin}${PREFIX}/api/play/matches`, {
      data: { opponent: 'human', decks: [null, null], names: ['Alice', 'Bob'], scenario: readScenario('order-drag-ponder') },
    });
    expect(res.status()).toBe(201);
    const { matchId } = (await res.json()) as { matchId: string };
    await alice.page.goto(matchUrl(stack.origin, matchId));
    await expect(alice.page.locator('[aria-label="Game board"]')).toBeVisible({ timeout: 30_000 });
    await bob.page.goto(matchUrl(stack.origin, matchId));
    await expect(bob.page.locator('[aria-label="Game board"]')).toBeVisible({ timeout: 30_000 });

    const name = new Map<Page, string>([
      [alice.page, 'Alice'],
      [bob.page, 'Bob'],
    ]);
    let first: Page | null = null;
    /** Each page's Keep/Mulligan questions in order, with the line under each. */
    const asked = new Map<Page, (string | null)[]>([
      [alice.page, []],
      [bob.page, []],
    ]);
    const answered = new Map<Page, string>();
    let bottomed = false;
    /** The bottom pick's card is pressed once: a second press takes it back. */
    let picked = false;
    await expect
      .poll(
        async () => {
          for (const page of [alice.page, bob.page]) {
            const play = page.getByTestId('live-play-or-draw-play');
            if ((await play.count()) > 0) {
              first ??= page;
              await play.click().catch(() => undefined);
              continue;
            }
            const text = await says(page);
            // Forge counts its line down as the pick narrows ("Return 1 card(s)…", then "Return 0…").
            if (/return \d+ card/i.test(text) && !bottomed) {
              if (!picked) picked = await handCards(page).first().click().then(() => true, () => false);
              else if ((await enabledOk(page).count()) > 0) bottomed = await enabledOk(page).click().then(() => true, () => false);
              continue;
            }
            if ((await confirmYes(page).count()) === 0 || !/keep your hand/i.test(text)) continue;
            // One answer per hand: a mulligan changes the hand, so key on it.
            const hand = (await handCards(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-board-card')))).join();
            if (answered.get(page) === hand) continue;
            answered.set(page, hand);
            const seen = asked.get(page)!;
            seen.push(await contextLine(page));
            await page.screenshot({ path: testInfo.outputPath(`${name.get(page)}-keep-${seen.length}.png`) });
            await (seen.length === 1 ? confirmNo(page) : confirmYes(page)).click().catch(() => undefined);
          }
          return [...asked.values()].every((a) => a.length === 2) && bottomed;
        },
        { timeout: 120_000, intervals: [250], message: 'both seats mulligan once and keep' },
      )
      .toBe(true);

    const firstPage = first!;
    const secondPage = firstPage === alice.page ? bob.page : alice.page;
    const [firstName, secondName] = [name.get(firstPage)!, name.get(secondPage)!];
    console.log(`[mulligan-others] first ${firstName}: ${JSON.stringify(asked.get(firstPage))} second ${secondName}: ${JSON.stringify(asked.get(secondPage))}`);
    expect(asked.get(firstPage), `${firstName}, asked first: nothing known in round 1, then ${secondName}'s mulligan`).toEqual([null, `${secondName} mulliganed`]);
    expect(asked.get(secondPage), `${secondName}, asked second: ${firstName}'s mulligan, then the six kept`).toEqual([`${firstName} mulliganed`, `${firstName} mulliganed and kept 6`]);
  } finally {
    await alice.context.close();
    await bob.context.close();
    await stack.stop();
  }
});
