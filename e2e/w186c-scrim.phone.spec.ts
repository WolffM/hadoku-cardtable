/**
 * On a phone, the focus dim leaves what can be picked bright: an offered card in the hand and an attacker a
 * blocker goes onto are drawn over the dim, an unoffered card under it.
 *
 * The operator, 2026-12-10: *"Offered and attacking cards stay bright."* The dim is one layer over the whole
 * table (`board.css`'s `.board::after`, `--z-focus`), and what can be picked is lifted over it. A card can only
 * rise over it from a stacking context that is not itself under it, and the phone's hand is one (its own
 * `z-index`, so the raised hand covers the lower lanes): no card inside it could rise, whatever its own.
 *
 * Read as the screen draws it: the dim takes no pointer, so for one read it is made to take one, and
 * `elementsFromPoint` at a card's centre lists the board (its dim) and the card in the order they are painted.
 * Each read also logs every stacking context between the card and the board.
 *
 * - `w62-discard`: alice ends her turn with nine cards in hand; the cleanup discard offers her hand. An offered
 *   hand card is over the dim; her Plains on the battlefield, not offered, is under it.
 * - `w54-b-two-blockers`: bob attacks with two Memnites; alice's declare-blockers pick lifts them. Each is over
 *   the dim on her screen.
 *
 * Every step prints one `[w186c-scrim]` line. Needs a Forge build (`CARDTABLE_FORGE_JAR` +
 * `CARDTABLE_FORGE_RES`); without one this SKIPS and the title says why. Serves the prebuilt `apps/ui/dist`.
 */
import { expect, test, type Page } from '@playwright/test';

import { boardCard, makeTitled, offered, ownNamed, says } from './play/board.ts';
import { passDeclareAttackers, phaseOf } from './play/combat.ts';
import { forgeAvailability, forgeTest } from './play/harness.ts';
import { PHONE, pressInMenu, raiseHand } from './play/phone.ts';
import { startScenarioMatch } from './play/scenario.ts';

test.use(PHONE);

const forge = forgeAvailability();
const titled = makeTitled(forge);
const log = (step: string, data: unknown): void => console.log(`[w186c-scrim] ${JSON.stringify({ step, data })}`);

type Lit = { over: boolean; under: boolean; at: { card: number; board: number }; stack: string[]; contexts: string[] };

/** Whether card `id` is painted over the board's dim at its face's centre, the painted order there, and the stacking contexts from the card up to the board. */
function litAt(page: Page, id: number): Promise<Lit> {
  return page.evaluate((cardId) => {
    const li = document.querySelector<HTMLElement>(`[data-board-card="${cardId}"]`)!;
    const board = document.querySelector<HTMLElement>('.board')!;
    const r = li.querySelector(':scope > .board-card__face')!.getBoundingClientRect();
    const name = (el: Element): string =>
      `${el.tagName.toLowerCase()}${el.classList.length > 0 ? `.${[...el.classList].join('.')}` : ''}${el.getAttribute('data-testid') === null ? '' : `[${el.getAttribute('data-testid')}]`}`;
    const contexts: string[] = [];
    for (let el: HTMLElement | null = li; el !== null && el !== board; el = el.parentElement) {
      const s = getComputedStyle(el);
      const why = [
        s.position !== 'static' && s.zIndex !== 'auto' ? `z-index ${s.zIndex}` : '',
        s.transform !== 'none' ? 'transform' : '',
        Number(s.opacity) < 1 ? 'opacity' : '',
        s.isolation === 'isolate' ? 'isolation' : '',
        s.filter !== 'none' ? 'filter' : '',
        /paint|layout|strict|content/.test(s.contain) ? `contain ${s.contain}` : '',
        /transform|opacity|filter/.test(s.willChange) ? `will-change ${s.willChange}` : '',
        s.position === 'fixed' || s.position === 'sticky' ? s.position : '',
      ].filter(Boolean);
      if (why.length > 0) contexts.push(`${name(el)}: ${why.join(', ')}`);
    }
    // The dim takes no pointer; for this one read it does, so the hit list holds it where it is painted.
    const probe = document.createElement('style');
    probe.textContent = '.board::after { pointer-events: auto !important; }';
    document.head.append(probe);
    const hits = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    probe.remove();
    const atBoard = hits.indexOf(board);
    const atCard = hits.findIndex((el) => li.contains(el));
    const both = atCard >= 0 && atBoard >= 0;
    return { over: both && atCard < atBoard, under: both && atCard > atBoard, at: { card: atCard, board: atBoard }, stack: hits.slice(0, Math.max(atCard, atBoard) + 1).map(name), contexts };
  }, id);
}

forgeTest(titled('a phone’s focus dim: an offered card in the hand is drawn over it, an unoffered card under it'), async ({ browser, stack, seat }) => {
  test.setTimeout(4 * 60_000);
  const { alice } = seat(await startScenarioMatch(browser, stack, 'w62-discard'));
  const page = alice.page;
  const hand = page.locator('[data-zone="hand"][data-owner="you"] [data-board-card]');
  await expect(hand, 'nine in hand').toHaveCount(9, { timeout: 45_000 });
  const plains = (await ownNamed(page, 'Plains'))[0]!;

  // End Turn into cleanup, nine in hand: the discard is the turn's only question. The first act after a scenario
  // applies is sometimes dropped, so End Turn is pressed again while the turn has not moved.
  const asked = async (ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(250)) if (/discard/i.test(await says(page))) return true;
    return false;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    if ([undefined, 'MAIN1'].includes((await phaseOf(page))?.phase)) await pressInMenu(page, 'live-button-end-turn');
    if (await asked(20_000)) break;
  }
  await expect(page.getByTestId('live-says'), 'the cleanup discard is asked').toHaveText(/discard/i);
  await expect(page.locator('.board[data-focus]'), 'a pick is open: the dim is on').toHaveCount(1);
  await raiseHand(page);
  const handIds = await hand.evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-board-card'))));
  await expect.poll(async () => (await offered(page)).filter((id) => handIds.includes(id)).length, { message: 'her hand is offered' }).toBeGreaterThan(0);
  const pick = (await offered(page)).find((id) => handIds.includes(id))!;
  await expect(boardCard(page, pick), 'the offered card is in her hand').toHaveAttribute('data-selectable', /.*/);

  const offeredLit = await litAt(page, pick);
  const plainsLit = await litAt(page, plains);
  log('hand', { pick, offeredLit, plains, plainsLit });
  expect(offeredLit.over, `an offered hand card is drawn over the dim (${offeredLit.stack.join(' > ')}; contexts ${offeredLit.contexts.join(' | ')})`).toBe(true);
  expect(plainsLit.under, `her unoffered Plains is drawn under the dim (${plainsLit.stack.join(' > ')})`).toBe(true);
  log('green', {});
});

forgeTest(titled('a phone’s focus dim: the attackers a blocker goes onto are drawn over it'), async ({ browser, stack, seat }) => {
  test.setTimeout(4 * 60_000);
  const { alice, bob } = seat(await startScenarioMatch(browser, stack, 'w54-b-two-blockers'));
  const page = alice.page;

  await passDeclareAttackers(bob.page);
  const attackers = page.locator('[data-zone="battlefield"] li.board-card[data-attacking]');
  await expect(attackers, 'bob attacks with two Memnites').toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('.board[data-focus]'), 'her declare-blockers pick is open: the dim is on').toHaveCount(1, { timeout: 30_000 });

  for (const id of await attackers.evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-board-card'))))) {
    const lit = await litAt(page, id);
    log('attacker', { id, lit });
    expect(lit.over, `an attacker is drawn over the dim (${lit.stack.join(' > ')}; contexts ${lit.contexts.join(' | ')})`).toBe(true);
  }
  log('green', {});
});
