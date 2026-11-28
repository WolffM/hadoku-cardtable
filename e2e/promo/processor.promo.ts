/**
 * Clip: a BFZ processor eats an Oblivion Ring'd card (a Discord rules question). The hero Rings the rival's
 * Serra Angel, casts Blight Herder and puts the Angel and an exiled Bolt into the rival's graveyard for three
 * Scions; Scavenging Ooze exiles the Angel again, and Disenchant on the Ring returns nothing.
 * `processor-oring.state` has the board; `processor-oring.jvm.test.ts` proves the rules in Forge.
 */
import { test, type Locator, type Page } from '@playwright/test';

import { clickPermanent, ownNamed, pressPaymentAuto, stackCount } from '../play/board.ts';
import { answerPrompt } from '../play/prompts.ts';
import { SLOW } from './mouse.ts';
import { PROMO_DIR } from './rig.ts';
import { autoYield, cast, deliberateClick, humanMove, humanRest, okEnabled, pickTiles, pressIfThere, restCursor, selectionTiles, shootScenario, theirCard, until, wrap, type Shoot } from './drive.ts';

const pile = (page: Page, zone: 'graveyard' | 'exile', owner: 'you' | 'them'): Locator => page.locator(`.seat [data-zone="${zone}"][data-owner="${owner}"]`).first();
const pileView = (page: Page): Locator => page.getByTestId('pile-view');
const shot = (page: Page, name: string) => (process.env.PROMO_SHOTS === '1' ? page.screenshot({ path: `${PROMO_DIR}/processor/shot-${name}.png` }) : Promise.resolve());

/** The rival's seat, which passes whenever it holds priority: Auto Yield alone left the Herder waiting on it. */
let rivalPage: Page | null = null;

/**
 * A pointer drawn on the filmed page (the screencast shows no OS cursor), following the driver's own mouse,
 * so a viewer sees what is about to be pressed. Pointer-transparent: it never takes a press.
 */
async function drawCursor(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:0;top:0;width:28px;height:28px;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px);filter:drop-shadow(0 1px 2px rgba(0,0,0,.7))';
    el.innerHTML = '<svg viewBox="0 0 24 24" width="28" height="28"><path d="M3 2 L3 19 L7.5 14.8 L10.6 21.6 L13.4 20.3 L10.4 13.7 L16.6 13.4 Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>';
    document.body.appendChild(el);
    window.addEventListener('mousemove', (e) => (el.style.transform = `translate(${e.clientX - 3}px, ${e.clientY - 2}px)`), { capture: true, passive: true });
  });
}

/** Glide onto `target` and rest there, so the inspector opens over it. */
async function inspect(page: Page, target: Locator, ms: number): Promise<void> {
  const box = await target.boundingBox();
  if (box === null) throw new Error('promo: nothing to inspect');
  await humanMove(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await humanRest(page, ms);
}

/** Open one of the board's piles, hold on it, and close it again. */
async function showPile(page: Page, zone: 'graveyard' | 'exile', owner: 'you' | 'them', ms: number): Promise<void> {
  const box = await pile(page, zone, owner).boundingBox();
  if (box === null) throw new Error(`promo: no ${owner} ${zone} pile`);
  await humanMove(page, { x: box.x + box.width / 2, y: box.y + Math.min(12, box.height / 2) });
  await humanRest(page, 350);
  await page.mouse.click(box.x + box.width / 2, box.y + Math.min(12, box.height / 2));
  await pileView(page).waitFor({ timeout: 5_000 * SLOW });
  await humanRest(page, ms);
  await page.keyboard.press('Escape');
  await pileView(page).waitFor({ state: 'detached', timeout: 3_000 * SLOW }).catch(() => undefined);
}

/** Open the game log and hold on it; the next press elsewhere closes it. */
async function showLog(page: Page, ms: number): Promise<void> {
  const toggle = page.getByTestId('live-log-toggle');
  await deliberateClick(page, toggle, { hover: 250 });
  await page.getByTestId('live-logbook').waitFor({ state: 'visible', timeout: 5_000 * SLOW });
  await humanRest(page, ms);
  await page.keyboard.press('Escape');
}

/** Pass priority until the stack is empty, picking every offered tile matching `pick` and saying yes. */
async function resolveAll(page: Page, what: string, pick: RegExp | null = null, pickGap = 700): Promise<void> {
  await until(what, async () => {
    // A move window (the processor's "Not chosen" / "To graveyard"): click each matching card across, then OK.
    const order = page.locator('section[data-prompt="order"]');
    if (pick !== null && (await order.count()) > 0) {
      await humanRest(page, 1_600);
      for (;;) {
        const next = order.locator('[data-testid="zone-source"] > li').filter({ hasText: pick }).first();
        if ((await next.count()) === 0) break;
        await deliberateClick(page, next, { hover: pickGap });
      }
      await humanRest(page, 1_200);
      await deliberateClick(page, order.getByRole('button', { name: 'OK', exact: true }).first(), { hover: 500 });
      return false;
    }
    const tiles = pick === null ? [] : (await selectionTiles(page)).filter((t) => pick.test(t.text));
    if (tiles.length > 0) {
      await humanRest(page, 1_400);
      await pickTiles(page, tiles.map((t) => t.id), pickGap, 900);
      return false;
    }
    await pressPaymentAuto(page);
    if ((await page.locator('[data-testid="prompt-confirm-yes"]:enabled').count()) > 0) {
      await deliberateClick(page, page.locator('[data-testid="prompt-confirm-yes"]:enabled').first(), { hover: 500 });
      return false;
    }
    if ((await stackCount(page)) > 0) {
      if (rivalPage !== null) await pressIfThere(okEnabled(rivalPage));
      await humanRest(page, 600);
      await pressIfThere(okEnabled(page));
      return false;
    }
    return (await page.getByTestId('live-prompt').count()) === 0;
  }, 60_000 * SLOW, 300, page);
}

test('processor: Blight Herder takes the Oblivion Ring’d card', async ({ browser }) => {
  let shoot: Shoot | undefined;
  try {
    shoot = await shootScenario(browser, 'processor', 'processor-oring');
    const { film, hero, rival } = shoot;
    const page = hero.page;
    rivalPage = rival.page;
    await drawCursor(page);
    await autoYield(rival.page);
    film.mark('board');
    await shot(page, '0-board');
    await film.beat(1_500);

    // 1. Oblivion Ring exiles the Angel.
    film.mark('a:oring');
    await cast(page, 'Oblivion Ring', { hover: 1_400 });
    await until('the Ring asks for its target', async () => (await theirCard(page, 'Serra Angel').getAttribute('data-selectable')) !== null, 30_000 * SLOW, 150, page);
    await shot(page, '1-ring-target');
    await deliberateClick(page, theirCard(page, 'Serra Angel').locator('button').first(), { hover: 700 });
    await restCursor(page);
    await resolveAll(page, 'the Ring exiles the Angel');
    film.mark('a:exiled');
    await film.beat(900);
    await showPile(page, 'exile', 'them', 2_200);
    await shot(page, '2-exiled');

    // 2. Blight Herder: read it, cast it, its trigger takes both of the rival's exiled cards.
    film.mark('a:herder');
    await cast(page, 'Blight Herder', { hover: 3_200 });
    await resolveAll(page, 'Blight Herder and its trigger resolve', /Serra Angel|Lightning Bolt/);
    film.mark('a:processed');
    await shot(page, '3-processed');
    await film.beat(1_200);
    await showPile(page, 'graveyard', 'them', 2_600);
    await showLog(page, 3_000);
    film.mark('a:end');
    await film.beat(1_200);

    // 3. Scavenging Ooze exiles the Angel from the graveyard again.
    film.mark('b:ooze');
    const [ooze] = await ownNamed(page, 'Scavenging Ooze');
    if (ooze === undefined) throw new Error('promo: no Ooze');
    await inspect(page, page.locator(`[data-board-card="${ooze}"]`), 1_600);
    if (!(await clickPermanent(page, ooze))) throw new Error('promo: the Ooze is not offered');
    await until('the Ooze takes the Angel', async () => {
      const tiles = (await selectionTiles(page)).filter((t) => /Serra Angel/.test(t.text));
      if (tiles.length > 0) {
        await shot(page, '4-ooze-pick');
        await humanRest(page, 1_000);
        await pickTiles(page, [tiles[0]!.id], 600, 700);
        return false;
      }
      const angel = page.locator('.seat:not([data-viewer]) [data-zone="graveyard"] [data-selectable]', { hasText: 'Serra Angel' }).first();
      if ((await angel.count()) > 0) {
        await deliberateClick(page, angel, { hover: 600 });
        return false;
      }
      await answerPrompt(page).catch(() => null);
      await pressPaymentAuto(page);
      if ((await stackCount(page)) > 0) {
        await pressIfThere(okEnabled(rival.page));
        await humanRest(page, 600);
        await pressIfThere(okEnabled(page));
        return false;
      }
      return (await pile(page, 'exile', 'them').locator('.card__name', { hasText: 'Serra Angel' }).count()) > 0 && (await stackCount(page)) === 0;
    }, 60_000 * SLOW, 300, page);
    film.mark('b:reexiled');
    await shot(page, '5-reexiled');
    await film.beat(900);
    await showPile(page, 'exile', 'them', 2_200);

    // 4. Disenchant the Ring: it leaves, its trigger finds nothing to return.
    film.mark('b:disenchant');
    await cast(page, 'Disenchant', { hover: 1_400 });
    const [ring] = await ownNamed(page, 'Oblivion Ring');
    if (ring === undefined) throw new Error('promo: no Ring');
    await until('Disenchant asks for its target', async () => (await page.locator(`[data-board-card="${ring}"][data-selectable]`).count()) > 0, 30_000 * SLOW, 150, page);
    await deliberateClick(page, page.locator(`[data-board-card="${ring}"] button`).first(), { hover: 700 });
    await restCursor(page);
    await resolveAll(page, 'Disenchant and the Ring’s trigger resolve');
    film.mark('b:ringgone');
    await shot(page, '6-ring-gone');
    await film.beat(1_500);
    await showPile(page, 'exile', 'them', 2_600);
    await showLog(page, 3_500);
    film.mark('b:end');
    await film.beat(1_500);
    film.mark('end');
  } finally {
    await wrap(shoot ?? {});
  }
});
