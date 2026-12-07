/**
 * What every "wave-N" spec file reads off the board, drives on the board, or
 * uses to get two browsers into a room or a match — one copy of each, in
 * place of the same function pasted into every spec file that needed it.
 *
 * `enterMatch` and `twoLegalDecks` already had one shared home
 * (`play/enter.ts`) before this file existed; they are re-exported from here
 * rather than copied again, so every caller can import everything it needs
 * from this one module.
 */

import { readFileSync } from 'node:fs';

import { expect, type Locator, type Page } from '@playwright/test';

import { ZONE_BOXES } from '../../games/magic/ui/src/play/zone-box.ts';
import { E2E_ERA, enterMatch, twoLegalDecks } from './enter.ts';
export { MATCH_URL, matchIdOf } from './enter.ts';
import { isPhone, pressInMenu, raiseHand } from './phone.ts';
import { createStreamedRoomByApi, submitCreateRoom } from './rooms.ts';
import type { ForgeAvailability } from './harness.ts';
import { answerPrompt } from './prompts.ts';

/**
 * Tap `cardId` to open the card view (Settled 5; D's `card-view`/`card-view-action`), then tap
 * whichever of `verbs` the view offers. The phone twin of a desktop click/lift: Settled 5 — "a tap
 * reads; it never plays" — so every phone-side act goes through the view's own buttons, never a tap
 * straight on the card. `false` when the view never opens (D's gesture install hasn't landed, or this
 * card offers none of `verbs`), so a caller fails with its own message rather than hanging.
 */
async function tapCardView(page: Page, cardId: number, verbs: readonly string[]): Promise<boolean> {
  await raiseHand(page, cardId);
  const face = page.locator(`[data-board-card="${cardId}"] button`).first();
  // A docked decision stands over the hand (Settled 6): to answer it with a hand card a player shrinks it first.
  const docked = await face.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('[data-testid="decision-dock"][data-mode="dock"]') != null;
  });
  if (docked) await page.getByTestId('decision-minimize').tap();
  await face.tap();
  const view = page.getByTestId('card-view');
  if ((await view.count()) === 0) return false;
  const action = view.locator(verbs.map((v) => `[data-testid="card-view-action"][data-verb="${v}"]`).join(', ')).first();
  if ((await action.count()) === 0) return false;
  await action.tap();
  return true;
}

export { E2E_ERA, enterMatch, twoLegalDecks };

/* ── gating a test on a Forge build ──────────────────────────────────── */

/**
 * A test's own title, with " — SKIPPED: <reason>" appended when no Forge
 * build is configured. A factory, not a one-argument function, so each spec
 * file's own `forge = forgeAvailability()` plugs in once
 * (`const titled = makeTitled(forge);`) and every `titled('…')` call at a
 * test's own definition is unchanged.
 */
export function makeTitled(forge: ForgeAvailability): (t: string) => string {
  return (t: string) => (forge.ok ? t : `${t} — SKIPPED: ${forge.reason}`);
}

/* ── sizing the window ───────────────────────────────────────────────── */

/**
 * Resize a page's window and wait until the board has measured the new one. A card's size comes from
 * its zone's `--zone-w`/`--zone-h`, which `zone-box.ts` writes from the window's `resize` event at the
 * page's next frame — so a read straight after `setViewportSize` lays the board out at the new window
 * with the old window's card size (bob's empty hand read 73.5 px, its 1280×720 size, while his screen
 * drew 84.8 at 900×800). Returns once every measured box's written size is its content box again.
 *
 * Boxes a `ResizeObserver` sizes (the draft screen's `--draft-h`, from `window.innerHeight`) are
 * written in the frame after the resize's layout, so it first waits two frames: the pick screen read
 * straight after a 1440×900 → 1280×800 shrink still had the old 819 px of content (run 42467467573).
 */
export async function resizeWindow(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ boxes, width, height }) => {
            if (window.innerWidth !== width || window.innerHeight !== height) return [`window ${window.innerWidth}x${window.innerHeight}`];
            return Array.from(document.querySelectorAll<HTMLElement>(boxes)).flatMap((el) => {
              const written = { w: Number.parseFloat(el.style.getPropertyValue('--zone-w')), h: Number.parseFloat(el.style.getPropertyValue('--zone-h')) };
              if (!Number.isFinite(written.w) || !Number.isFinite(written.h)) return [];
              const s = getComputedStyle(el);
              const w = el.clientWidth - Number.parseFloat(s.paddingLeft) - Number.parseFloat(s.paddingRight);
              const h = el.clientHeight - Number.parseFloat(s.paddingTop) - Number.parseFloat(s.paddingBottom);
              return Math.abs(written.w - w) > 1 || Math.abs(written.h - h) > 1 ? [`${el.className} ${written.w}x${written.h} drawn ${w}x${h}`] : [];
            });
          },
          { boxes: ZONE_BOXES, ...size },
        ),
      { timeout: 5_000, message: `the board has measured its ${size.width}×${size.height} window` },
    )
    .toEqual([]);
}

/* ── what a page shows ───────────────────────────────────────────────── */

/** The control bar's own line (`live-says`), or `''` if nothing is rendered yet. */
export const says = async (page: Page): Promise<string> => (await page.getByTestId('live-says').textContent()) ?? '';

/**
 * The whitespace-folded text of the first visible element with `testId`, or `null` when none is drawn.
 * One read in the page, so it never waits: a pop-up that closes between a visibility check and a
 * locator `textContent()` would otherwise block that read for its whole timeout.
 */
export async function drawnText(page: Page, testId: string): Promise<string | null> {
  const texts = await page
    .getByTestId(testId)
    .evaluateAll((els) => els.filter((e) => e.checkVisibility()).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()));
  return texts[0] ?? null;
}

/**
 * Forge's button one wherever the page draws it, only while it is pressable:
 * the payment window's or a selection pop-up's own, and the decision pop-up's
 * OK for every other input — the empty-stack priority pass included, since
 * wave 75 moved that off the control box's `Next Phase` and into the pop-up
 * (`Proceed to <next step>?` / `Resolve <name>?`). At most one of them at a
 * time.
 */
export const BUTTON_ONE =
  '[data-testid="live-decision-ok"]:enabled:not([aria-disabled="true"]), [data-testid="live-payment-ok"]:enabled, [data-testid="selection-done"]:enabled';
/** Forge's button two, the same way: the box's `End Turn`, or the pop-up that owns the input. */
export const BUTTON_TWO =
  '[data-testid="live-button-end-turn"]:enabled, [data-testid="live-decision-cancel"]:enabled, [data-testid="live-payment-cancel"]:enabled, [data-testid="selection-cancel"]:enabled';

/** Forge's button one, enabled: on a phone the decision's own OK stands in the bottom bar, under the same testid. */
export const enabledOk = (page: Page): Locator => page.locator(BUTTON_ONE).first();

/** How many cards are in a seat's graveyard, as the screen says: its chip's count in portrait, its zone's on a wider table. */
export async function graveyardCount(page: Page, who: 'me' | 'opp'): Promise<string | null> {
  const chip = page.getByTestId(who === 'me' ? 'seat-chip-me' : 'seat-chip-opp').locator('[data-count="graveyard"]');
  if (await chip.isVisible().catch(() => false)) return /\d+/.exec((await chip.getAttribute('aria-label')) ?? '')?.[0] ?? null;
  return page.locator(`[data-zone="graveyard"][data-owner="${who === 'me' ? 'you' : 'them'}"]`).getAttribute('data-count');
}

/** A seat's life as the screen shows it: its chip in the portrait band, or its seat on a wider table. */
export const lifeOf = (page: Page, who: 'me' | 'opp'): Locator =>
  page
    .locator(who === 'me' ? '[data-testid="seat-chip-me"] [data-testid="life"], .seat[data-viewer] [data-testid="life"]' : '[data-testid="seat-chip-opp"] [data-testid="life"], .seat:not([data-viewer]) [data-testid="life"]')
    .filter({ visible: true })
    .first();
export const enabledCancel = (page: Page): Locator => page.locator(BUTTON_TWO);

/**
 * The seat's own empty-stack priority pass, specifically — the replacement for the removed
 * `[data-testid="live-button-next-phase"]:enabled` (wave 75 moved it into the decision pop-up).
 * `enabledOk` alone is not narrow enough here: it also matches the resolve route (something on the
 * stack) and every other decision with an enabled OK. The pop-up's button is labelled `Next Phase`
 * ONLY for the pass route (`passLabel` in `LiveBoard.tsx`), so the label is read rather than
 * guessed from the phase or the stack.
 */
export const nextPhaseLive = (page: Page): Locator =>
  page.locator('[data-testid="live-decision-ok"]:enabled', { hasText: /^Next Phase$/ }).first();

/** `[data-zone="stack"]`'s own `data-count` (`Board.tsx`) — never counted from children. */
export const stackCount = (page: Page): Promise<number> =>
  page.locator('[data-zone="stack"]').evaluate((el) => Number(el.getAttribute('data-count') ?? '0'));

/**
 * The ids Forge currently offers (`data-selectable`), ascending — for asking whether a card is among
 * them, never for picking one by position: at priority Forge also offers every untapped land's mana
 * ability (`setWeaklySelectable`), so the first id can be a land in play rather than the spell a
 * spec means (w34, run 40657055879: an Island was tapped in place of Mana Leak). `offeredCard`
 * picks by name; eslint refuses a positional pick from this.
 */
export async function offered(page: Page): Promise<number[]> {
  const ids = await page
    .locator('[data-board-card][data-selectable]')
    .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-board-card'))));
  return ids.sort((a, b) => a - b);
}

/**
 * The OFFERED card named `name`, or `undefined` if it is not (yet) among them. `zone: 'hand'` reads
 * the viewer's own hand only, for a name that is also on the battlefield (a land drop from a hand of
 * Plains beside a Plains in play, whose mana ability Forge offers too).
 */
export async function offeredNamed(page: Page, name: string, zone?: 'hand'): Promise<number | undefined> {
  const scope = zone === 'hand' ? '[data-zone="hand"][data-owner="you"] ' : '';
  const cards = await page
    .locator(`${scope}[data-board-card][data-selectable]`)
    .evaluateAll((els) => els.map((e) => ({ id: Number(e.getAttribute('data-board-card')), name: e.querySelector('.card__name')?.textContent?.trim() ?? '' })));
  return cards.find((c) => c.name === name)?.id;
}

/** Wait until Forge offers the card named `name` (`offeredNamed`) and return its id. */
export async function offeredCard(page: Page, name: string, opts: { zone?: 'hand'; timeout?: number; message?: string } = {}): Promise<number> {
  let id: number | undefined;
  await expect
    .poll(async () => (id = await offeredNamed(page, name, opts.zone)), { timeout: opts.timeout ?? 45_000, message: opts.message ?? `${name} is offered` })
    .not.toBeUndefined();
  return id!;
}

/** The decision-area prompt sheet, if one is showing. */
/** One seat's turn marks, as painted: the edge light along its own table edge, and the spotlight's shade. */
export interface SeatTurnMark {
  id: string;
  who: 'you' | 'them';
  /** Its edge light is on: the first (edge) shadow of the seat is drawn at full strength. */
  lit: boolean;
  /** Its battlefield is darker than the theme's own ground: the other player's turn. */
  shaded: boolean;
  /**
   * The theme colour its edge light and glow are drawn in (`board.css`'s `--turn-line` and
   * `--turn-glow`): the success on the viewer's own seat (wave 75; was the accent), the danger on
   * the other's; `other` when neither pair matches.
   */
  hue: 'success' | 'danger' | 'other';
}

/**
 * Whose turn the table says it is (`board.css`'s `--turn-lit` and `--turn-shade`), read off the
 * paint: each colour is resolved through a 1×1 canvas, so the reading does not depend on how the
 * browser serialises a mixed or relative colour. One evaluate, one frame.
 */
export function turnMarks(page: Page): Promise<SeatTurnMark[]> {
  return page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (colour: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const light = (colour: string): number => {
      const [r, g, b] = rgba(colour);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const board = document.querySelector<HTMLElement>('.board')!;
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--bg)';
    board.append(probe);
    const ground = light(getComputedStyle(probe).backgroundColor);
    const token = (name: string): [number, number, number, number] => {
      probe.style.backgroundColor = `var(${name})`;
      return rgba(getComputedStyle(probe).backgroundColor);
    };
    const pairs = { success: [token('--turn-edge'), token('--success')], danger: [token('--danger-ink'), token('--danger')] } as const;
    probe.remove();
    const near = (a: readonly number[], b: readonly number[]): boolean => [0, 1, 2].every((i) => Math.abs(a[i]! - b[i]!) <= 6);
    return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="player"]')).map((seat) => {
      const [edge, glow] = getComputedStyle(seat).boxShadow.match(/(?:rgba?|color|oklch|oklab|lab|lch)\([^()]*\)/g) ?? [];
      const field = seat.querySelector<HTMLElement>(':scope > [data-zone="battlefield"]');
      const drawn = edge === undefined || glow === undefined ? null : [rgba(edge), rgba(glow)];
      const hue = (['success', 'danger'] as const).find((h) => drawn !== null && near(drawn[0]!, pairs[h][0]) && near(drawn[1]!, pairs[h][1])) ?? ('other' as const);
      return {
        id: seat.getAttribute('data-player-id') ?? '?',
        who: seat.hasAttribute('data-viewer') ? ('you' as const) : ('them' as const),
        lit: edge !== undefined && rgba(edge)[3] >= 0.9,
        shaded: field !== null && light(getComputedStyle(field).backgroundColor) < ground - 2,
        hue,
      };
    });
  });
}

export const livePrompt = (page: Page): Locator => page.getByTestId('live-prompt');

/** The method of the prompt showing, if any. */
export async function promptMethod(page: Page): Promise<string | null> {
  if ((await livePrompt(page).count()) === 0) return null;
  return livePrompt(page).first().getAttribute('data-method');
}

/**
 * The server's own JSONL log for a stack, parsed into one object per line.
 * Takes `{ serverLogFile }` rather than the full `PlayStack`: a `PlayStack`
 * satisfies it structurally, and a caller that only carries the log path
 * (`w34.spec.ts`'s own `driveToOrderDecision`, for one) does not need to
 * fake the rest of the interface to call this.
 */
export function serverLog(stack: { serverLogFile: string }): Record<string, unknown>[] {
  return readFileSync(stack.serverLogFile, 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/* ── pressing Forge's two buttons ────────────────────────────────────── */

/**
 * Click Forge's button one or two (`enabledOk`/`enabledCancel`) once for this exact board message, on this
 * page — never a second time for the same text. A bare `.click()` would
 * auto-wait out Playwright's full default action timeout on a lost race
 * (the button disabling again between the count check above and the click
 * landing), which is routine, not an error, so the short 1s timeout here
 * lets the next tick retry instead of burning tens of seconds on one miss.
 */
const lastClicked = new WeakMap<Page, string>();
export async function clickOnce(page: Page, text: string, which: 'ok' | 'cancel'): Promise<boolean> {
  const key = `${which}:${text}`;
  if (lastClicked.get(page) === key) return false;
  const loc = (which === 'ok' ? enabledOk(page) : enabledCancel(page)).first();
  if ((await loc.count()) === 0) return false;
  lastClicked.set(page, key);
  try {
    await loc.click({ timeout: 1_000 });
  } catch {
    lastClicked.delete(page);
    return false;
  }
  return true;
}

/**
 * What a seat is being asked, read in one task in the page: the board's line, button one's label, the open
 * ask's and the mana ring's call ids, and the rail's step. With `press` (an earlier read's `now`), button one
 * is pressed in that same task, and only if the page still shows exactly that: nothing can open between the
 * read and the press. Self-contained, because it runs in the page (`page.evaluate`).
 */
function readAsking({ buttonOne, press }: { buttonOne: string; press: string | null }): { now: string; pressed: boolean; button: boolean } {
  const ok = Array.from(document.querySelectorAll<HTMLButtonElement>(buttonOne)).find((b) => b.checkVisibility()) ?? null;
  const rail = document.querySelector('[data-testid="live-phases"]');
  const now = JSON.stringify([
    document.querySelector('[data-testid="live-says"]')?.textContent ?? '',
    ok?.textContent ?? null,
    document.querySelector('[data-testid="live-prompt"]')?.getAttribute('data-call-id') ?? null,
    document.querySelector('[data-testid="mana-ring"]')?.getAttribute('data-call-id') ?? null,
    rail?.getAttribute('data-phase') ?? null,
    rail?.getAttribute('data-turn') ?? null,
  ]);
  const pressed = ok !== null && press === now;
  if (pressed) ok.click();
  return { now, pressed, button: ok !== null };
}

/** What became of one `pressOkWhileAsking`: pressed, or why not. */
export type OkPress = 'pressed' | 'pressed-before' | 'changed' | 'no-button';

/** What `page` is being asked right now (`readAsking`), to judge a condition against before acting on it. */
export const askingNow = async (page: Page): Promise<string> => (await page.evaluate(readAsking, { buttonOne: BUTTON_ONE, press: null })).now;

/**
 * The bar `pressOkWhileAsking` last pressed on a page: everything the page was asking (`askingNow`), when it
 * was pressed, and whether a read since has found the page asking anything else.
 */
const okPressed = new WeakMap<Page, { seen: string; at: number; left: boolean }>();

/**
 * How long a press may stand under the very bar it was made on, OK still live, before it is taken as lost:
 * well past a round trip, since a press the server takes greys the bar at once (`disableStaleButtons`).
 */
const OK_RETRY_MS = 1_000;

/** The `lastClicked` key of what `seen` says on the board. */
const okKey = (seen: string): string => `ok:${(JSON.parse(seen) as string[])[0]}`;

/**
 * Whether a bar in words already pressed is pressed again: it is another prompt in those words (its button, its
 * ask, its step or its turn differ), or the same one that greyed and came back, or the same one still standing
 * with OK live long after the press. A press the server refuses (`press-refused`: a card click greyed the bar and
 * Forge had not re-armed it) changes nothing on the board once Forge re-arms it — watcher.spec, run 46462054832:
 * Done Attacking pressed 1 ms after the attacker's click, refused, and never pressed again in 686 reads.
 * Words `clickOnce` pressed are never pressed twice, as before.
 */
function pressAgain(page: Page, seen: string): boolean {
  const last = okPressed.get(page);
  if (last === undefined || okKey(last.seen) !== okKey(seen)) return false;
  return last.seen !== seen || last.left || Date.now() - last.at >= OK_RETRY_MS;
}

/**
 * Press button one, only if the page is still asking exactly `seen` (`askingNow`, read before the caller
 * judged whether to press at all), and once per prompt (`pressAgain`). A pump that reads its condition and
 * then presses whatever bar is up passes a stop that opened during the read — the very stop it was waiting
 * for (w81-replay, run 42360824342: bob's Main 2 opened mid-read and was passed).
 */
export async function pressOkWhileAsking(page: Page, seen: string): Promise<OkPress> {
  const key = okKey(seen);
  const last = okPressed.get(page);
  if (last !== undefined && last.seen !== seen) last.left = true;
  if (lastClicked.get(page) === key && !pressAgain(page, seen)) return 'pressed-before';
  const { pressed, button } = await page.evaluate(readAsking, { buttonOne: BUTTON_ONE, press: seen });
  if (!pressed) return button ? 'changed' : 'no-button';
  lastClicked.set(page, key);
  okPressed.set(page, { seen, at: Date.now(), left: false });
  return 'pressed';
}

/**
 * Press the payment window's OWN Auto — `live-payment-ok` — and nothing else, for a cast loop that
 * ticks until the spell is on the stack. Never `clickOnce(page, says, 'ok')` there: that resolves
 * `BUTTON_ONE` at click time, and on a loaded CI runner the window closes between the loop's count check
 * and the click — the press then lands on the decision pop-up's OK (the spell is on the stack by now,
 * so OK is "pass priority"), the opponent auto-passes, and the spell resolves before the loop reads
 * the stack: "the bolt is on the stack: expected 1, received 0" (w51/w56, three CI runner reds on
 * 2026-10-08 — the server rows: payment forwarded, 227 ms later priority with an empty stack, then
 * silence). A window that closed under the press is simply gone: `false`, the next tick reads the stack.
 */
export async function pressPaymentAuto(page: Page): Promise<boolean> {
  const auto = page.locator('[data-testid="live-payment-ok"]:enabled');
  if ((await auto.count()) === 0) return false;
  try {
    await auto.click({ timeout: 1_000 });
  } catch {
    return false;
  }
  return true;
}

/* ── casting: the ONE gesture every spec's cast step goes through ───────
 *
 * Nothing reaches Forge until the gesture is RELEASED — crossing into the
 * viewer's own battlefield while still held does nothing on its own. On
 * release: a no-target card (by type line, anything but an Instant, Sorcery
 * or Aura) is played if the release point is over the viewer's own
 * battlefield, else it floats back with nothing sent; a targeted card is
 * cast at release if the point is anywhere outside the viewer's own hand
 * (the battlefield included — it is "outside the hand" too), parks there,
 * and a SEPARATE click on the legal target answers it; over the hand, any
 * card returns and nothing is sent. A click lifts the card (first press);
 * the second press, at its own point, is the release — so every
 * click-based caller below is really two presses, never one click followed
 * by a bare pointer move.
 *
 * `dragHandCard` is the other half: a single held gesture (down, through
 * zero or more waypoints, up) for a spec that drives the drag itself
 * (`e2e/drag.spec.ts`, `arrow.spec.ts`) rather than just wanting the card
 * played.
 */

/** The viewer's own battlefield, or one row of it (`[data-arrange-slot]`), as a box. */
async function ownBattlefieldBox(page: Page, row?: 'back' | 'front'): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return row === undefined
    ? page.locator('.seat[data-viewer] [data-zone="battlefield"]').boundingBox()
    : page.locator(`.seat[data-viewer] [data-zone="battlefield"] [data-arrange-slot="${row}"]`).boundingBox();
}

/** The centre point of a box, or `null` through. */
function centreOfBox(box: { x: number; y: number; width: number; height: number } | null): { x: number; y: number } | null {
  return box === null ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Press a hand card's own button — the Arena gesture's first press (the
 * lift) — and report whether it actually armed (`data-cast-lift ===
 * 'lifted'`). `false` for a card the gesture does not apply to (a
 * battlefield target, not one in the viewer's own hand): no gesture starts,
 * so there is nothing for a caller to release.
 */
async function liftHandCard(page: Page, cardId: number, timeout?: number): Promise<boolean> {
  await page
    .locator(`[data-board-card="${cardId}"] button`)
    .first()
    .click(timeout === undefined ? undefined : { timeout });
  const lifted = await page
    .locator(`[data-board-card="${cardId}"]`)
    .getAttribute('data-cast-lift')
    .catch(() => null);
  return lifted === 'lifted';
}

/**
 * Where a cast of `cardId` stands now (`data-cast-lift`: lifted, parked, carried), read in one task.
 * A parked cast lives on the hand card only while Forge still draws it in the hand: once Forge moves
 * it (a self-answered target, then the payment), the hand card is gone and its stand-in,
 * `[data-cast-ghost]` (`gestures/cast.ts`, which strips `data-board-card` off the clone), holds the
 * park — `presence.ts` reads it the same way. Reading only the hand card made a slow machine's
 * park, read after Forge's 150 ms turnaround, look like no cast at all (w49, full run 42175456600).
 */
export function castLiftOf(page: Page, cardId: number): Promise<string | null> {
  return page.evaluate((id) => {
    const el = document.querySelector(`[data-board-card="${id}"][data-cast-lift]`) ?? document.querySelector(`[data-cast-ghost="${id}"][data-cast-lift]`);
    return el?.getAttribute('data-cast-lift') ?? null;
  }, cardId);
}

/**
 * Lift a hand card that needs a target and release it over the viewer's battlefield, by raw mouse
 * events at the button's own point — never `locator.click()`, whose actionability check refuses here
 * (the battlefield's empty `.zone__tiers` sits, per that check, over the hand card's button at some
 * viewports). Retries the press (never the release) until the cast is parked: a second press after
 * that would hit the relocated card again, which derails the exchange (wave 46 §B). The `selectCard`
 * act reaches the server on the FIRST press every time (wave 49 §A,
 * `docs/planning/wave49-evidence/A/README.md`).
 */
export async function liftAndParkOutsideHand(page: Page, cardId: number): Promise<void> {
  for (let i = 0; i < 8 && (await castLiftOf(page, cardId)) !== 'parked'; i++) {
    if (i > 0) await page.waitForTimeout(250);
    const btnBox = await page.locator(`[data-board-card="${cardId}"] button`).first().boundingBox();
    if (btnBox === null) continue;
    await page.mouse.click(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2);
    if ((await castLiftOf(page, cardId)) !== 'lifted') continue;
    const bf = await page.locator('.seat[data-viewer] [data-zone="battlefield"]').boundingBox();
    if (bf !== null) await page.mouse.click(bf.x + bf.width / 2, bf.y + bf.height / 2);
  }
  expect(await castLiftOf(page, cardId), `card ${cardId} is parked — the cast actually went out`).toBe('parked');
}

/**
 * The ONE cast helper's click-based form: a press lifts `cardId` out of the
 * viewer's hand, then a SECOND press at `to` (or, by default, the viewer's
 * own battlefield — a point valid for both no-target and targeted cards at
 * once: a no-target card plays there, a targeted one casts there too, since
 * the battlefield is "outside the hand") is the release. A card the gesture
 * never armed (not in the viewer's own hand) is a no-op past the first
 * click, same as a plain click on a battlefield target always was.
 *
 * `row`, when the caller knows which one a placement belongs in, releases
 * over that row's own slot (`[data-arrange-slot]`) instead of the whole
 * battlefield's centre. `timeout` reaches the first press (a locator
 * action), for a caller (a long-running bot, not a single assertion) that
 * needs a shorter one than Playwright's default action timeout; the second
 * press is a bare `page.mouse.click`, which takes no timeout of its own.
 *
 * Under the `phone` project this is `tapCardView`, not the click/lift pair above: Settled 5 — "a tap
 * reads; it never plays" — so every caller of the ONE cast helper (the bot in `hands.ts` included) casts
 * or plays through the card view's own buttons on a phone, with no second call to make. `row`/`to` are
 * the desktop release point and have no phone equivalent (the view decides where a no-target card
 * lands); a phone spec that needs the drag gesture itself names `dragHandCard` directly.
 */
export async function clickHandCard(
  page: Page,
  cardId: number,
  opts: { row?: 'back' | 'front'; to?: { x: number; y: number }; timeout?: number } = {},
): Promise<boolean> {
  if (isPhone()) return tapCardView(page, cardId, ['cast', 'play']);
  if (!(await liftHandCard(page, cardId, opts.timeout))) return false;
  const point = opts.to ?? (opts.row === undefined ? centreOfBox(await ownBattlefieldBox(page)) : await slotCentre(page, opts.row));
  if (point === null) return false;
  await page.mouse.click(point.x, point.y);
  return true;
}

/**
 * The centre of the viewer's own `row` slot, checked: that slot is under the point, beneath anything drawn over
 * the board. A centre that misses is measured once more and the move is printed; `null` when the second misses too.
 */
async function slotCentre(page: Page, row: 'back' | 'front'): Promise<{ x: number; y: number } | null> {
  const miss = async (at: { x: number; y: number } | null): Promise<string | null> =>
    at === null ? 'nothing' : page.evaluate(({ x, y, row }) => (document.elementsFromPoint(x, y).some((e) => e.closest(`.seat[data-viewer] [data-arrange-slot="${row}"]`)) ? null : (document.elementFromPoint(x, y)?.outerHTML.slice(0, 80) ?? 'nothing')), { ...at, row });
  const show = (b: { x: number; y: number; width: number; height: number } | null) => (b === null ? 'none' : [b.x, b.y, b.width, b.height].map(Math.round).join(','));
  const first = await ownBattlefieldBox(page, row);
  const hit = await miss(centreOfBox(first));
  if (hit === null) return centreOfBox(first);
  const second = await ownBattlefieldBox(page, row);
  console.log(`[click-hand-card] slot ${row} moved: ${show(first)} → ${show(second)} (hit ${hit})`);
  return (await miss(centreOfBox(second))) === null ? centreOfBox(second) : null;
}

/**
 * The ONE cast helper's drag-based form: a single held pointer gesture —
 * down on `cardId` in the hand, through `via` (zero or more waypoints, each
 * reached with real intermediate steps so an observer can see the card
 * mid-flight), then up at `to`, which is the release. Nothing reaches Forge
 * before the release regardless of what `via` crosses — proving that is
 * exactly what `e2e/drag.spec.ts`'s "dragged past the hand and back" case
 * is for.
 *
 * Returns `false` without moving the pointer if the press never armed the
 * gesture (not a hand card); the caller is then holding a button down on
 * nothing, so it also releases immediately.
 *
 * Under the `phone` project the press-move-release is REAL touch (CDP `Input.dispatchTouchEvent`,
 * `touchDragHandCard` below) — `page.mouse.*` dispatches mouse events even inside a touch context,
 * which D's gesture install does not read as a drag (Settled 5's "dragging a hand card up… plays it"
 * only fires for a real touch drag). This is the one gesture a phone spec names directly when it wants
 * to prove the drag itself, rather than the tap-then-view path `clickHandCard` takes by default.
 */
export async function dragHandCard(page: Page, cardId: number, to: { x: number; y: number }, via: { x: number; y: number }[] = []): Promise<boolean> {
  const box = await page.locator(`[data-board-card="${cardId}"]`).boundingBox();
  if (box === null) throw new Error(`no box for hand card ${cardId}`);
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (isPhone()) {
    await raiseHand(page, cardId);
    const up = await page.locator(`[data-board-card="${cardId}"]`).boundingBox();
    if (up === null) throw new Error(`no box for hand card ${cardId}`);
    return touchDragHandCard(page, cardId, { x: up.x + up.width / 2, y: up.y + up.height / 2 }, [...via, to]);
  }
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const armed = await page
    .locator(`[data-board-card="${cardId}"]`)
    .getAttribute('data-cast-lift')
    .catch(() => null);
  if (armed !== 'lifted') {
    await page.mouse.up();
    return false;
  }
  for (const p of [...via, to]) await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.mouse.up();
  return true;
}

/**
 * `dragHandCard`'s touch twin: press at `from` (a real CDP `touchStart`), move up past the slop, check the
 * SAME `data-cast-lift === 'lifted'` arming `dragHandCard` checks after its mouse-down, then carry the
 * gesture through `points` with real `touchMove`s and release. Not `phone.ts`'s `touchDrag`: that
 * primitive has no checkpoint between press and release, and the arming check has to land there, mid
 * gesture, exactly where the mouse branch above puts it.
 */
async function touchDragHandCard(page: Page, cardId: number, from: { x: number; y: number }, points: readonly { x: number; y: number }[]): Promise<boolean> {
  const client = await page.context().newCDPSession(page);
  const point = (p: { x: number; y: number }) => ({ x: p.x, y: p.y, radiusX: 11, radiusY: 11, force: 1, id: 1 });
  try {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(from)] });
    // A touch lifts the card on its first move past the slop, never at the press (a tap reads it):
    // that first move goes straight up, as a finger playing a card does, before the check.
    await page.waitForTimeout(16);
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point({ x: from.x, y: from.y - 16 })] });
    const armed = await page
      .locator(`[data-board-card="${cardId}"]`)
      .getAttribute('data-cast-lift')
      .catch(() => null);
    if (armed !== 'lifted') {
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      return false;
    }
    for (const p of points) {
      await page.waitForTimeout(16);
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(p)] });
    }
    await page.waitForTimeout(16);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await client.detach().catch(() => undefined);
  }
  return true;
}

/**
 * Cancel a cast Forge is still asking about (a target selection or a mana
 * payment open) — right-click (Forge's own context menu is suppressed only
 * while a gesture or a cast is live) or Escape. Either sends Forge's own
 * Cancel and floats the card back to hand; with no question open,
 * `install.ts` refuses to send anything, so calling this once nothing is
 * asking is harmless.
 */
export async function cancelCast(page: Page, how: 'escape' | 'right-click' = 'escape'): Promise<void> {
  if (how === 'escape') {
    await page.keyboard.press('Escape');
    return;
  }
  const at = await page.evaluate(() => {
    const el = document.querySelector('[data-cast-lift]');
    const r = el?.getBoundingClientRect();
    return r === undefined ? null : { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (at !== null) await page.mouse.click(at.x, at.y, { button: 'right' });
  else await page.keyboard.press('Escape');
}

/**
 * Where `cardId` is drawn on this page, read with the stack's own count in one step: `'stack'` while
 * one of Forge's stack items is the card (`live/placed.ts`'s `data-placed-card`), else the zone and
 * side its own element sits in (`hand:you`, `battlefield:you`, `graveyard:you`…), else null — a cast
 * in flight (targets or payment open) has Forge holding the card in no zone the board draws.
 */
async function castState(page: Page, cardId: number): Promise<{ stack: number; at: string | null }> {
  return page.evaluate((id) => {
    const stack = Number(document.querySelector('[data-zone="stack"]')?.getAttribute('data-count') ?? '0');
    if (document.querySelector(`[data-placed-card="${id}"]`) !== null) return { stack, at: 'stack' };
    for (const el of Array.from(document.querySelectorAll(`[data-board-card="${id}"]`))) {
      const zone = el.closest('[data-zone]');
      if (zone !== null) return { stack, at: `${zone.getAttribute('data-zone') ?? ''}:${zone.getAttribute('data-owner') ?? ''}` };
    }
    return { stack, at: null };
  }, cardId);
}

/**
 * The ONE "the cast happened" signal every cast-wait below reads. Taken before the cast, `cast()` is
 * true once the stack count differs from then OR the card is drawn somewhere other than where it
 * started — on the stack, on a battlefield, in a graveyard or exile. The second half is the durable
 * one: with nobody holding priority (the caster's own spell is passed, the opponent has nothing or
 * yields) a spell can reach the stack and resolve between two reads of the count, and only where the
 * card ended up still says it was cast (tp-tooltips' Reflector Mage, run 39002505481: on the stack
 * for 300 ms between two polls). A cast that never reached Forge, or that was cancelled, leaves the
 * card back where it started — never a false "cast".
 */
export async function castWatch(page: Page, cardId: number): Promise<{ stack: number; cast: () => Promise<boolean> }> {
  const before = await castState(page, cardId);
  return {
    stack: before.stack,
    cast: async () => {
      const now = await castState(page, cardId);
      return now.stack !== before.stack || (now.at !== null && now.at !== before.at);
    },
  };
}

/**
 * Wait until Forge offers `cardId` from the viewer's hand (`data-selectable`) before the cast's
 * press. A hand card lifts whether or not the seat holds a live window, and a release with none is
 * dropped by the board, so a press made while the seat can see the stack but Forge has not yet
 * handed it priority never reaches Forge (w62-condescend, run 40829932240: alice saw Bears on the
 * stack 250 ms before her window, cast into that gap, and waited 10 s on nothing). A card not in
 * the hand is left to the caller's own at-once failure.
 */
async function awaitHandOffer(page: Page, cardId: number): Promise<void> {
  if ((await castState(page, cardId)).at !== 'hand:you') return;
  const offer = page.locator(`[data-zone="hand"][data-owner="you"] [data-board-card="${cardId}"][data-selectable]`);
  try {
    await expect.poll(() => offer.count(), { timeout: 30_000, intervals: [50] }).toBeGreaterThan(0);
  } catch {
    throw new Error(`card ${cardId} was never offered from the hand — stuck on "${await says(page)}"`);
  }
}

/**
 * `tt-cryptic.state`'s opening: bob casts Memnite and, holding priority (full control for those two
 * casts only), Dark Ritual over it, then passes — two spells on the stack, so a counterspell's
 * target is a real choice. Returns once `alice` sees both.
 */
export async function stackTwoSpells(alice: Page, bob: Page): Promise<void> {
  await pressInMenu(bob, 'live-full-control');
  await expect(bob.getByTestId('live-full-control'), 'full control is on for bob').toHaveAttribute('aria-pressed', 'true');
  for (const [name, count] of [['Memnite', 1], ['Dark Ritual', 2]] as const) {
    await expect.poll(() => handCardNamed(bob, name), { timeout: 15_000, message: `${name} is in bob’s hand` }).not.toBeUndefined();
    const id = (await handCardNamed(bob, name))!;
    await expect.poll(() => offered(bob), { timeout: 15_000, message: `bob is offered ${name}` }).toContain(id);
    await castCard(bob, id);
    await expect.poll(() => stackCount(alice), { timeout: 15_000, message: `bob’s ${name} reached the stack` }).toBe(count);
  }
  await pressInMenu(bob, 'live-full-control');
  await expect(bob.getByTestId('live-full-control'), 'full control is off for bob').toHaveAttribute('aria-pressed', 'false');
  await expect
    .poll(
      async () => {
        const text = await says(bob);
        if (/^Priority:/.test(text)) await clickOnce(bob, text, 'ok');
        return /^Priority:/.test(await says(alice));
      },
      { timeout: 15_000, message: 'bob passed: alice holds priority over his two spells' },
    )
    .toBe(true);
}

/**
 * Click a hand card to cast it, then drain whatever Forge asks next: a
 * `getAbilityToPlay` choice (a seat holding priority over a non-empty stack
 * gets this instead of the board staying the only surface), then "Pay Mana
 * Cost" if the cost isn't free, until `castWatch` says the cast happened —
 * never on the first sight of anything, so a still-open ask (the click's own
 * round trip not yet landed) is never mistaken for "nothing left to do".
 * Only the cast's own asks are answered (`answerPrompt`'s `stack`): what the
 * spell asks as it resolves is the caller's. `x` is a "choose X" slider's
 * value (`answerPrompt`'s own).
 *
 * A card that is not in the viewer's hand fails at once: the press on it was
 * not a cast (on a land in play it is a tap), and nothing will come of waiting.
 */
export async function castCard(page: Page, cardId: number, opts: { x?: number } = {}): Promise<void> {
  await awaitHandOffer(page, cardId);
  const watch = await castWatch(page, cardId);
  if (!(await clickHandCard(page, cardId))) {
    throw new Error(`castCard(${cardId}): not a card in this seat's hand (it is at ${(await castState(page, cardId)).at ?? 'nowhere drawn'}) — says "${await says(page)}"`);
  }
  await drainCast(page, cardId, watch, opts);
}

/**
 * `castCard` for a permanent's own activated ability: a click on the offered permanent
 * (`clickPermanent`), then the same drain until the ability is on the stack.
 *
 * Under the `phone` project this activates through the card view instead (`tapCardView`, verb
 * `activate`) — Settled 5: with nothing yet asking (no decision open), a tap on your own permanent
 * reads it first. `clickPermanent`'s OWN tap (via `pressOffered`) stays the direct-choose one, for the
 * targeting and mana-tap calls that follow an activation while a decision IS already open (Settled 6).
 */
export async function activateCard(page: Page, cardId: number, opts: { x?: number } = {}): Promise<void> {
  const watch = await castWatch(page, cardId);
  const clicked = isPhone() ? await tapCardView(page, cardId, ['activate']) : await clickPermanent(page, cardId);
  if (!clicked) throw new Error(`activateCard(${cardId}): never offered with a live window — says "${await says(page)}"`);
  await drainCast(page, cardId, watch, opts);
}

async function drainCast(page: Page, cardId: number, watch: { stack: number; cast: () => Promise<boolean> }, opts: { x?: number }): Promise<void> {
  try {
    await expect
      .poll(
        async () => {
          if (await watch.cast()) return true;
          await answerPrompt(page, { stack: watch.stack, x: opts.x });
          const text = await says(page);
          if (/Pay Mana Cost/i.test(text)) await clickOnce(page, text, 'ok');
          return watch.cast();
        },
        { timeout: 10_000, intervals: [50] },
      )
      .toBe(true);
  } catch {
    throw new Error(`card ${cardId} never reached the stack — stuck on "${await says(page)}"`);
  }
}

/**
 * `dragHandCard` with the retry a multi-screen, full-control chain needs
 * (a card is "placed by a drag", never a plain click): a held drag from the hand to `to`, then
 * a plain mana payment if Forge asks for one, until `castWatch` says the
 * cast happened. Not before Forge offers the
 * card: a drag released before the offer is a no-op, and the first act
 * after a scenario start can be dropped outright (`BridgeGui.java`'s
 * `refreshActionable`), so the drag is repeated,
 * bounded, while the card is still in the hand and the cast has not
 * happened. A cast with a real target choice is the caller's.
 */
export async function castByDrag(
  page: Page,
  stack: { serverLogFile: string },
  cardId: number,
  to: { x: number; y: number },
): Promise<void> {
  const watch = await castWatch(page, cardId);
  await expect.poll(() => offered(page), { timeout: 45_000, message: `card ${cardId} is offered` }).toContain(cardId);
  const inHand = () => page.locator(`[data-zone="hand"][data-owner="you"] [data-board-card="${cardId}"]`).count();
  for (let attempt = 0; attempt < 3; attempt++) {
    // A press that does not lift (the offer moved between the poll and the press) is not a failure
    // yet: the next attempt waits for the offer again.
    if (!(await dragHandCard(page, cardId, to))) {
      await expect.poll(() => offered(page), { timeout: 10_000 }).toContain(cardId).catch(() => undefined);
      continue;
    }
    const arrived = await expect
      .poll(
        async () => {
          const text = await says(page);
          if (/Pay Mana Cost/i.test(text)) await clickOnce(page, text, 'ok');
          return watch.cast();
        },
        { timeout: 8_000 },
      )
      .toBe(true)
      .then(
        () => true,
        () => false,
      );
    if (arrived) return;
    if ((await inHand()) === 0) break;
  }
  // Name what happened before failing: what the server saw played, and what this page draws.
  const placements = serverLog(stack).filter((r) => r.evt === 'placement').map((r) => `seat ${String(r.seat)} card ${String(r.card)}`);
  const hand = await page
    .locator('[data-zone="hand"][data-owner="you"] [data-board-card]')
    .evaluateAll((els) => els.map((e) => `${e.getAttribute('data-board-card')}:${e.querySelector('.card__name')?.textContent?.trim() ?? ''}`));
  expect(
    await watch.cast(),
    `card ${cardId} was cast — placements on the server: [${placements.join(', ')}]; this hand now: [${hand.join(', ')}]; says: "${await says(page)}"`,
  ).toBe(true);
}

/**
 * Press the target `target` names — a player's face or a board card — only while the board draws it
 * as offered, through a locator that itself requires the mark (`[data-selectable]`), so the press can
 * never land on the same element once it is no longer a target. A separate "is it selectable?" read
 * followed by a press on the plain element lets the press land up to a click's length later on a
 * target Forge has since closed, and a press on nothing an open selection names cancels a parked cast
 * (`gestures/install.ts`'s own stray-press rule; af69, run 39032975298: bob's face read as offered,
 * pressed once the creature step was open). `false`, nothing pressed, when it is not offered.
 *
 * Under the `phone` project this presses with a REAL touch tap, not a click — Settled 6: "While a
 * decision is open, a tap chooses", so every target this function presses (a cast's own target, a
 * decision's offered card or face) is chosen by the SAME single tap a desktop click stands in for; it
 * never opens the card view (that is only for a tap OUTSIDE a live selection — `tapCardView`, above).
 */
export async function pressOffered(target: Locator): Promise<boolean> {
  const press = target
    .and(target.page().locator('[data-selectable]'))
    .locator(':scope > button.face__hit, :scope > button.board-card__face')
    .first();
  if ((await press.count()) === 0) return false;
  // Pressed where a player would: a point of the face that takes the pointer, not whatever is drawn over
  // its centre (a pick's pop-up, a chip). Wholly covered, nothing is pressed, and the log says by what.
  // Read once the face has settled (a land tapping, a row re-laying out): up to 1.5 s for a point to take the pointer.
  const point = () =>
    press.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const points: { x: number; y: number }[] = [];
      for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) for (const fy of [0.5, 0.3, 0.7, 0.15, 0.85]) points.push({ x: b.left + b.width * fx, y: b.top + b.height * fy });
      const hit = points.find((p) => {
        const top = document.elementFromPoint(p.x, p.y);
        return top !== null && el.contains(top);
      });
      const at = hit === undefined ? undefined : { x: hit.x - b.left, y: hit.y - b.top };
      const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { at: at ?? null, cover: top === null ? 'nothing (off screen)' : `${top.tagName.toLowerCase()}.${Array.from(top.classList).join('.')}` };
    });
  // In view first, as a player scrolls to it (and as Playwright's own click does before its hit test).
  await press.scrollIntoViewIfNeeded({ timeout: 1_000 }).catch(() => undefined);
  const until = Date.now() + 1_500;
  let seen = await point().catch(() => null);
  while (seen !== null && seen.at === null && Date.now() <= until) {
    await target.page().waitForTimeout(50);
    seen = await point().catch(() => null);
  }
  // The offer withdrew under the press (the card re-drawn or gone): no failure, and nothing pressed.
  if (seen === null) return true;
  if (seen.at === null) {
    console.log(`[press] not pressed: ${String(target)} is covered by ${seen.cover}`);
    return false;
  }
  // Still through the marked locator, at that point: an offer withdrawn since is not pressed. A phone taps.
  const act = isPhone() ? press.tap({ position: seen.at, timeout: 1_000 }) : press.click({ position: seen.at, timeout: 1_000 });
  await act.catch((e: unknown) => {
    const lines = String(e instanceof Error ? e.message : e).split('\n');
    console.log(`[press] not pressed: ${[lines[0], ...lines.filter((l) => /intercepts|not stable|not visible|outside of the viewport/.test(l)).slice(-2)].join(' | ')}`);
  });
  return true;
}

/**
 * Lift `cardId` out of the hand, release it over the battlefield, then drain
 * whatever Forge asks next (`answerPrompt` while the stack is unchanged, the
 * first of `targets` the board offers — `pressOffered`, in the caller's order —
 * or `pressPaymentAuto` — never `clickOnce(…, 'ok')`, which can land on the
 * stack's own OK the instant the spell lands) until `castWatch` says the cast
 * happened. A target is pressed once and not again until its offer is
 * withdrawn. T6: the one cast-wait loop w51/w56-numbers/w33 wrote by hand;
 * w63-yield's own copy skipped the payment fallback and reddened twice for it
 * (bob's Bolt costs `{R}`, runs 37859797421, 37870730678).
 */
export async function castUntilOnStack(
  page: Page,
  stack: { serverLogFile: string },
  cardId: number,
  targets: readonly Locator[],
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await awaitHandOffer(page, cardId);
  const watch = await castWatch(page, cardId);
  expect(await clickHandCard(page, cardId), `card ${cardId} lifted out of the hand`).toBe(true);
  const deadline = Date.now() + (opts.timeoutMs ?? 30_000);
  // A press is in flight until the board withdraws that target's offer: pressing it again meanwhile
  // reaches Forge after the next window opened and is taken there (dp-dismember, run 40621163042: a
  // second press on the creature replaced the payment window with a new cast).
  const pressTarget = async (): Promise<boolean> => {
    for (const target of targets) {
      if (!(await pressOffered(target))) continue;
      const landed = await expect
        .poll(async () => (await watch.cast()) || (await target.and(page.locator('[data-selectable]')).count()) === 0, { timeout: 5_000 })
        .toBe(true)
        .then(
          () => true,
          () => false,
        );
      if (!landed) console.log(`[press] card ${cardId}: the target is still offered 5 s after its press`);
      return true;
    }
    return false;
  };
  while (!(await watch.cast()) && Date.now() < deadline) {
    await answerPrompt(page, { stack: watch.stack });
    if (!(await pressTarget())) await pressPaymentAuto(page);
    await page.waitForTimeout(40);
  }
  const board = await boardSays([page], stack);
  await expect.poll(watch.cast, { timeout: 10_000, message: `card ${cardId} was cast — ${board}` }).toBe(true);
}

/**
 * Pass priority only while something is on the stack — the seat's own empty-stack window (its main
 * phase) is never passed. The stack and the button are one locator, matched as the press is made: a
 * stack count read first and a button pressed after let Forge's resolution and its next empty-stack
 * priority land in between, and the press passed the main phase (w69-librarytop, run 39319947526:
 * Courser's landfall resolved, alice's Next Phase was pressed 130 ms later and Divination was never
 * castable again).
 */
export async function passOverStack(page: Page): Promise<void> {
  const ok = page.locator(`body:has([data-zone="stack"]:not([data-count="0"])) :is(${BUTTON_ONE})`);
  if ((await ok.count()) === 0) return;
  await ok.first().click({ timeout: 1_000 }).catch(() => undefined);
  await expect(ok).toHaveCount(0, { timeout: 2_000 }).catch(() => undefined);
}

/**
 * Cast `cardId` from the first page's hand (`castUntilOnStack`: its targets, then its payment, each by
 * state) and then pass every page over the stack (`passOverStack`) until `until()` — the drive from a
 * click to whatever the spell asks as it resolves. No OK is pressed while the cast is in flight: an OK
 * sent while a target or payment window is open cancels the cast (w69-name-card, run 40632366167: a
 * blanket OK went out in the same millisecond as the target press, and the spell was never cast).
 * Returns once `until()` holds; the caller asserts it. Throws on the deadline, with what each page says
 * and is asked and the server's last asks.
 */
export async function castAndPassUntil(
  pages: readonly Page[],
  stack: { serverLogFile: string },
  cardId: number,
  targets: readonly Locator[],
  until: () => Promise<boolean>,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await castUntilOnStack(pages[0]!, stack, cardId, targets);
  const ms = opts.timeoutMs ?? 90_000;
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    for (const page of pages) {
      const seen = await askingNow(page);
      if (await until()) return;
      if ((await askingNow(page)) === seen) await passOverStack(page);
    }
    await pages[0]!.waitForTimeout(60);
  }
  if (await until()) return;
  throw new Error(`castAndPassUntil: card ${cardId}: until() still false after ${ms} ms — ${await boardSays(pages, stack)}`);
}

/** What each page says and has open (`data-method#data-call-id`), then the server's last 8 asks: a stuck drive's own words. */
async function boardSays(pages: readonly Page[], stack: { serverLogFile: string }): Promise<string> {
  const open = (page: Page): Promise<string[]> =>
    page.getByTestId('live-prompt').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-method') ?? ''}#${e.getAttribute('data-call-id') ?? ''}`));
  const each = await Promise.all(pages.map(async (page, i) => `${pages.length > 1 ? `page ${i} ` : ''}says: "${await says(page)}"; open prompts: [${(await open(page)).join(', ')}]`));
  const asks = serverLog(stack)
    .filter((r) => r.evt === 'prompt-forwarded' || r.evt === 'ask-answered' || r.evt === 'ask-auto-answered' || r.evt === 'prompt-withheld')
    .slice(-8)
    .map((r) => `${String(r.evt)} s${String(r.seat)} ${String(r.method ?? r.kind ?? r.ask ?? '')}`);
  return `${each.join('; ')}; server's last asks: [${asks.join(' | ')}]`;
}

/**
 * Press whichever page's OK is enabled until `until()` is true — the "let the main loop run forward" pump
 * w46-attack/w32/w56-numbers each wrote by hand (T6). `press` replaces the default press of button one.
 *
 * `until()` is asked again before every answer and every press, not once a round: one page's press can
 * be the one that meets it, and the next page's press then lands past the point the caller stops at
 * (turn-edge, run 39752707376: alice's OK began Bob's turn, Bob's press 123 ms later ended it, and the
 * spec measured turn 2 on a table already in turn 3).
 *
 * And a page is acted on only if it still asks what it asked before `until()` was read (`askingNow`): a
 * stop that opens during the read has not been judged, and is left for the next read (w81-replay, run
 * 42360824342). The default press checks and presses in one task in the page (`pressOkWhileAsking`).
 */
export async function grindPriority(
  pages: readonly Page[],
  until: () => Promise<boolean>,
  opts: { timeoutMs?: number; intervalMs?: number; press?: (page: Page) => Promise<void> } = {},
): Promise<void> {
  const custom = opts.press;
  // Per page: what it was last asked, and what became of each press, for the timeout to say.
  const seat = pages.map(() => ({ asked: '', outcomes: new Map<string, number>() }));
  const tally = (i: number, outcome: string): void => void seat[i]!.outcomes.set(outcome, (seat[i]!.outcomes.get(outcome) ?? 0) + 1);
  const press = async (page: Page, seen: string): Promise<string> => {
    if (custom === undefined) return pressOkWhileAsking(page, seen);
    if ((await askingNow(page)) !== seen) return 'changed';
    await custom(page);
    return 'custom';
  };
  const deadline = Date.now() + (opts.timeoutMs ?? 30_000);
  while (Date.now() < deadline) {
    for (const [i, page] of pages.entries()) {
      const seen = await askingNow(page);
      if (await until()) return;
      if ((await askingNow(page)) === seen) await answerPrompt(page);
      else tally(i, 'prompt-changed');
    }
    for (const [i, page] of pages.entries()) {
      const seen = await askingNow(page);
      seat[i]!.asked = seen;
      if (await until()) return;
      tally(i, await press(page, seen));
    }
    await pages[0]!.waitForTimeout(opts.intervalMs ?? 40);
  }
  const said = seat.map((s, i) => `page ${i} asked ${s.asked}; ${[...s.outcomes].map(([k, n]) => `${k} ${n}`).join(', ')}`);
  throw new Error(`grindPriority timed out waiting for its own condition — ${said.join(' | ')}`);
}

/* ── rooms ────────────────────────────────────────────────────────────── */

/** How long the app has to navigate to a room after it is created or joined. */
const ROOM_ADDRESS_TIMEOUT = 30_000;

/** A room's id from either form of its address: `…/room/<id>` (its page) or `…#/room/<id>`. */
export function roomIdOfUrl(url: string): string {
  const m = /\/room\/([a-z0-9-]+)/.exec(url);
  if (m === null) throw new Error(`no room in ${url}`);
  return m[1]!;
}

/** The room id off the address a person could copy (the room's own path), once the app has navigated there. */
export async function roomIdFromAddress(page: Page): Promise<string> {
  await page.waitForFunction(() => window.location.hash === '' && /\/room\/[a-z0-9-]+$/.test(window.location.pathname), null, {
    timeout: ROOM_ADDRESS_TIMEOUT,
  });
  const path = await page.evaluate(() => window.location.pathname);
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * Fill the front page's create form and submit it, returning the new room's
 * id. A password makes a locked room. The form offers no client any more
 * (2026-10-10), so `mode: 'streamed'` goes through the API instead
 * (`./rooms.ts`). The caller is already on the front page — this opens the
 * dialog but does not navigate, and asserts nothing about the form beyond
 * what it needs to fill in.
 *
 * Takes `{ page }` rather than a named `Friend` type: `play.spec.ts` and
 * `room-mode.spec.ts` each have their own, differently-shaped `Friend`
 * (different harness families — see `H-diffs.md`), and the only thing this
 * ever touches is the page.
 */
export async function createRoom(
  f: { page: Page },
  name: string,
  opts: { password?: string; mode?: 'builtin' | 'streamed' } = {},
): Promise<string> {
  if (opts.mode === 'streamed') {
    if (opts.password !== undefined) throw new Error('a streamed room with a password is not a case any spec makes');
    await createStreamedRoomByApi(f.page, name);
    return roomIdFromAddress(f.page);
  }
  await submitCreateRoom(f.page, { name, password: opts.password });
  return roomIdFromAddress(f.page);
}

/** The hand card named `name`, Forge-offered or not — by its own `.card__name` text. */
export async function handCardNamed(page: Page, name: string): Promise<number | undefined> {
  const cards = await page
    .locator('[data-zone="hand"][data-owner="you"] [data-board-card]')
    .evaluateAll((els) => els.map((e) => ({ id: Number(e.getAttribute('data-board-card')), name: e.querySelector('.card__name')?.textContent?.trim() ?? '' })));
  return cards.find((c) => c.name === name)?.id;
}

/** The ids of the viewer's own hand on the desktop board, in DOM order — read without caring what any card is named. */
export function handIds(page: Page): Promise<number[]> {
  return page.locator('[data-zone="hand"][data-owner="you"] [data-board-card]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-board-card'))));
}

/* ── permanents: reading one, and the ONE click on one ─────────────────── */

export const boardCard = (page: Page, id: number): Locator => page.locator(`[data-board-card="${id}"]`);
export const isTapped = (page: Page, id: number): Promise<boolean> => boardCard(page, id).evaluate((e) => e.hasAttribute('data-tapped'));
export const isOffered = (page: Page, id: number): Promise<boolean> => boardCard(page, id).evaluate((e) => e.hasAttribute('data-selectable'));

/** The viewer's own battlefield cards named `name`, in DOM order. */
export function ownNamed(page: Page, name: string): Promise<number[]> {
  return page
    .locator('.seat[data-viewer] [data-zone="battlefield"] [data-board-card]')
    .evaluateAll(
      (els, want) => els.filter((e) => e.querySelector('.card__name')?.textContent?.trim() === want).map((e) => Number(e.getAttribute('data-board-card'))),
      name,
    );
}

/**
 * The permanent named `name` on `owner`'s battlefield as `page` draws it, by id, once it is there. Straight and
 * curly apostrophes read the same, so a name typed either way finds the card.
 */
export async function battlefieldNamed(page: Page, owner: 'you' | 'them', name: string): Promise<number> {
  const want = name.replace(/[’']/g, "'");
  let id: number | undefined;
  await expect
    .poll(
      async () => {
        const cards = await page
          .locator(`[data-zone="battlefield"][data-owner="${owner}"] [data-board-card]`)
          .evaluateAll((els) => els.map((e) => ({ id: Number(e.getAttribute('data-board-card')), name: e.querySelector('.card__name')?.textContent?.trim() ?? '' })));
        id = cards.find((c) => c.name.replace(/[’']/g, "'") === want)?.id;
        return id;
      },
      { timeout: 30_000, message: `${name} is on the ${owner} battlefield` },
    )
    .not.toBeUndefined();
  return id!;
}

/** The viewer's own mana pool: its total and the count of each colour it shows. */
export async function manaPool(page: Page): Promise<Record<'total' | 'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>> {
  // The desktop seat's pool, or the portrait chip's, which is drawn only while something floats.
  const pool = page.locator('.seat[data-viewer] [data-mana-pool], [data-testid="seat-chip-me"] [data-mana-pool]').filter({ visible: true }).first();
  if ((await pool.count()) === 0) return { total: 0, W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  return pool.evaluate((el) => {
    const count = (c: string) => Number(el.querySelector(`[data-mana="${c}"]`)?.getAttribute('data-mana-count') ?? '0');
    return { total: Number(el.getAttribute('data-mana-total') ?? '0'), W: count('W'), U: count('U'), B: count('B'), R: count('R'), G: count('G'), C: count('C') };
  });
}

/** The seat holds a live window of Forge's: one of its two buttons is pressable. */
export const holdsLiveWindow = async (page: Page): Promise<boolean> => (await page.locator(`${BUTTON_ONE}, ${BUTTON_TWO}`).count()) > 0;

/**
 * Click a permanent once, and only once the click can be taken: the card is offered AND the
 * seat holds a live window. The offer alone does not prove that. A scenario's start pushes
 * the offer before Forge opens the first priority window (`BridgeGui.java`'s
 * `refreshActionable`), so a card can read offered while no input of Forge's is up.
 * `false`, with nothing pressed, when that state does not come within `timeout`.
 */
export async function clickPermanent(page: Page, id: number, timeout = 45_000): Promise<boolean> {
  const ready = async (): Promise<boolean> => (await isOffered(page, id)) && (await holdsLiveWindow(page));
  const live = await expect.poll(ready, { timeout }).toBe(true).then(
    () => true,
    () => false,
  );
  return live && pressOffered(boardCard(page, id));
}

/** Forge's own selection is open on this seat's board (`LiveBoard`'s `data-selection-open`), not a held offer's outline. */
export const selectionOpen = async (page: Page): Promise<boolean> => (await page.locator('.live[data-selection-open]').count()) > 0;

/**
 * Press `id` as the answer to Forge's open selection (a target, a choice), once that selection is up
 * and offers it. Straight after an activation, the board still draws the priority window's offer
 * through Forge's silence (`offer-hold.ts`), and a card on it reads offered; pressed then, the press
 * is a play kept for Forge's next priority window, and the target selection that opens instead drops
 * it (`click-dropped`). A player sees the target prompt before choosing; so does this.
 */
export async function clickTarget(page: Page, id: number, timeout = 20_000): Promise<boolean> {
  const ready = async (): Promise<boolean> => (await selectionOpen(page)) && (await isOffered(page, id));
  const live = await expect.poll(ready, { timeout }).toBe(true).then(
    () => true,
    () => false,
  );
  return live && pressOffered(boardCard(page, id));
}

/** The server's `click` records for `card` (`match.ts`'s `endClick`): what came of each click on it, for a failure message. */
export function clickRecords(stack: { serverLogFile: string }, card: number): string {
  const rows = serverLog(stack).filter((r) => r.evt === 'click' && r.card === card);
  return rows.map((r) => `${String(r.outcome)}${r.by === undefined ? '' : ` by ${String(r.by)}`} in ${String(r.ms)} ms`).join('; ') || 'none';
}

/**
 * A Rematch of a finished Bo1 converts it to Bo3 and opens the sideboard step
 * (`games/magic/server/src/room/series.ts`): on the result screen Next opens it, and
 * Ready with the 75 unchanged is this seat's agreement to the next game. A
 * seat in the room gets the same step in place of its deck card, so it only
 * presses Ready.
 */
export async function readyFromSideboard(page: Page): Promise<void> {
  const next = page.getByTestId('game-result-next');
  const ready = page.getByTestId('sideboard-ready');
  await expect(next.or(ready).first()).toBeVisible({ timeout: 30_000 });
  if (await next.isVisible()) await next.click();
  await expect(ready).toBeEnabled({ timeout: 20_000 });
  await ready.click();
}

/** A real press: the mouse moves to the button's centre and clicks there (a driver presses by state, not text). */
export async function press(page: Page, testId: string): Promise<void> {
  const box = await page.getByTestId(testId).boundingBox();
  if (box === null) throw new Error(`${testId} is not on the screen`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/**
 * The operator: *"the next game does not open by itself; players click to enter
 * it."* Once the next game exists on THIS screen — every seat has readied the sideboard step (or a
 * solo Rematch against the AI has agreed) — it stays on "Enter game" until pressed. Call this once
 * PER SCREEN, after every `readyFromSideboard` call that was going to reach a new match has
 * returned (a 2-player series needs BOTH readied before either screen's "Enter game" appears).
 */
export async function pressEnterGame(page: Page): Promise<void> {
  const enter = page.getByTestId('game-result-enter');
  await expect(enter, 'the next game exists; "Enter game" is offered').toBeVisible({ timeout: 30_000 });
  await enter.click();
}

/** Which way in a table's one link is (`tableDoor.ts`), as its `data-door` says. */
export type DoorKind = 'enter' | 'return' | 'sideboard' | 'watch';

/**
 * A table's one way in, on its page (`table-match-link`), a plain room's lobby (`room-table-link`)
 * or a bracket's card (`pod-tables-play`, `pod-tables-watch`): read by state (`data-door`), never by
 * its words. My own bracket card for a table with no game yet has a way on that is no door: a plain
 * link to the table's page, which starts the game (`toMyTable`).
 */
export function door(page: Page, kind?: DoorKind): Locator {
  return page.locator(kind === undefined ? 'a[data-door]' : `a[data-door="${kind}"]`);
}

/** Presses the door once it says `kind`. A game is never walked into: Enter game is a press. */
export async function pressDoor(page: Page, kind: DoorKind, timeout = 30_000): Promise<void> {
  const link = door(page, kind);
  await expect(link, `the table's way in says ${kind}`).toBeVisible({ timeout });
  await link.click();
}

/** A room's own page: its address ends at the room's id, with no table, step or game after it. */
export const ROOM_PAGE = /\/room\/[^/#]+$/;

/** My own table's card on the room's bracket while it has a way on for me: lit (`data-call`). */
export function litCard(page: Page): Locator {
  return page.locator('[data-testid="pod-tables-row"][data-call]');
}

/** Where a press on my lit card led: my table's page, its sideboard step, or straight into its game. */
export type CardLed = 'table' | 'sideboard' | 'game';

/**
 * From the room's page to my own table, by the one press the room offers: nothing carries a paired
 * player anywhere (the operator, 2026-11-19: *"the main room page should be the default landing zone
 * … when your next match is ready it should light up"*). Expects this page to be the room's own,
 * with exactly one lit card (`data-call`), presses that card's way on (`pod-tables-play`) and returns
 * where it led, read off the address: the table's page when no game exists yet (the page starts it),
 * the game itself when one is up, the sideboard step between two games.
 */
export async function toMyTable(page: Page, timeout = 30_000): Promise<CardLed> {
  const lit = litCard(page);
  await expect(lit, 'my own table is lit on the room’s page, and no other is').toHaveCount(1, { timeout });
  await expect(page, 'paired, and still on the room’s page: nothing carried me to my table').toHaveURL(ROOM_PAGE);
  await lit.getByTestId('pod-tables-play').click();
  const at = (): CardLed | null => {
    const { hash } = new URL(page.url());
    return /^#\/match\//.test(hash) ? 'game' : /\/table\/[^/]+\/sideboard$/.test(hash) ? 'sideboard' : /\/table\/[^/]+$/.test(hash) ? 'table' : null;
  };
  await expect.poll(at, { timeout, message: 'my card’s press leads to my table, its sideboard step or its game' }).not.toBeNull();
  const led = at();
  if (led === null) throw new Error(`my card’s press led to ${new URL(page.url()).hash}`);
  return led;
}

/**
 * From the room's page into my table's game: my lit card, then Enter game on the table's page — or
 * the card itself was Enter game, when the game was already up. For a table whose game one player's
 * page starts (mine against an AI, or one the other player is already at); two people who are both
 * still on the room's page go in with `enterMyGames`.
 */
export async function enterMyGame(page: Page, matchUrl: RegExp, timeout = 30_000): Promise<void> {
  await enterMyGames([page], matchUrl, timeout);
}

/**
 * Every one of `pages` from the room's page into their own table's game. A table of two people
 * starts its game once BOTH are on its page (`useTableStart`: the second to arrive starts it), and
 * nothing carries either of them there, so the first to press their lit card waits at the face-off
 * for the other. Each page presses its card first; then the game its table starts carries both in.
 */
export async function enterMyGames(pages: readonly Page[], matchUrl: RegExp, timeout = 30_000): Promise<void> {
  const led: CardLed[] = [];
  for (const page of pages) led.push(await toMyTable(page, timeout));
  for (const [i, page] of pages.entries()) {
    if (led[i] === 'table') {
      await enterFromTablePage(page, matchUrl, timeout);
      continue;
    }
    expect(led[i], 'a table with a game I have not been at: my card is Enter game').toBe('game');
    await page.waitForURL(matchUrl, { timeout });
  }
}

/**
 * A paired player on their table's page into its game: a round's FIRST game carries its players in
 * by itself, once (`tableDoor.ts`'s `firstGameToFollow`); any later one (a game the table plays
 * again) waits on the page's one way on, Enter game, and the player's press.
 */
export async function enterFromTablePage(page: Page, matchUrl: RegExp, timeout = 30_000): Promise<void> {
  const arrived = (): boolean => matchUrl.test(page.url());
  // The carry can take the player on before the table's page has drawn, so either is where they start.
  await expect.poll(async () => arrived() || (await page.getByTestId('table-page').isVisible()), { timeout, message: 'on the table page, or already carried into its game' }).toBe(true);
  const enter = door(page, 'enter');
  await expect.poll(async () => arrived() || (await enter.isVisible()), { timeout, message: 'carried into the game, or its Enter game offered' }).toBe(true);
  await pressUntilCarried(page, enter, matchUrl, timeout, 'into the game: carried, or by Enter game');
}

/**
 * Presses `link` until the page's URL matches `matchUrl` (a pattern of the whole URL, or a test of it),
 * where the room may also carry the player by itself while a press is on its way. Every press is bounded and awaited, so none outlives this step: a
 * press left retrying keeps waiting for a link with the same selector and presses the next one drawn,
 * and the gate into a series' next game (`game-result-enter`) is `data-door="enter"` as well.
 */
export async function pressUntilCarried(page: Page, link: Locator, matchUrl: RegExp | ((url: URL) => boolean), timeout: number, message: string): Promise<void> {
  const arrived = (): boolean => (matchUrl instanceof RegExp ? matchUrl.test(page.url()) : matchUrl(new URL(page.url())));
  await expect.poll(async () => {
    if (arrived()) return true;
    // A press that lands moves the page on; one that finds the link covered or gone lets the next round look again.
    await link.click({ timeout: 1_000 }).then(() => page.waitForURL(matchUrl, { timeout: 2_000 })).catch(() => undefined);
    return arrived();
  }, { timeout, message }).toBe(true);
}

/**
 * A player on their table's page between two games of their series: the page offers Sideboard and
 * never holds the step itself, which is its own full screen at `…/table/<id>/sideboard`.
 */
export async function sideboardFromTablePage(page: Page, timeout = 30_000): Promise<void> {
  await expect(page.getByTestId('table-page'), 'between games the table page is still the table page').toBeVisible({ timeout });
  await expect(door(page, 'sideboard'), 'the table page offers Sideboard').toBeVisible({ timeout });
  await expect(door(page), 'the table page has one way in').toHaveCount(1);
  await expect(page.getByTestId('table-sideboard'), 'the table page never holds the sideboard step').toHaveCount(0);
  await door(page, 'sideboard').click();
  await page.waitForURL(/\/table\/[^/]+\/sideboard$/, { timeout });
  await expect(page.getByTestId('table-sideboard-page').getByTestId('table-sideboard'), 'the sideboard step, on its own screen').toBeVisible({ timeout });
}

/**
 * A board whose game its room replaced (a leader's Reset game, a game whose JVM died) goes on by
 * itself: to the table's next game when that is already up, or to the table's page, which starts it
 * and offers Enter game. Returns once the page's hash is that next game's (`fresh`).
 */
export async function intoReplacedGame(page: Page, fresh: (hash: string) => boolean, timeout: number): Promise<void> {
  const arrived = (): boolean => fresh(new URL(page.url()).hash);
  const enter = door(page, 'enter');
  await expect.poll(async () => arrived() || (await enter.isVisible()), { timeout, message: 'the next game’s board, or its table’s Enter game' }).toBe(true);
  await pressUntilCarried(page, enter, (url) => fresh(url.hash), timeout, 'into the next game: carried, or by Enter game');
}

/**
 * Into a series' next game from outside the board, by whichever gate this screen has: the sideboard
 * step's own "Enter game" (`game-result-enter`) or the table's door once it says Enter game. Returns
 * once the page's own URL matches `matchUrl` (which must anchor the match route, e.g. `/#\/match\//`)
 * and is not the address it was called on, so a result screen on game 1's board is not taken for
 * game 2. A page already in the next game has arrived: the gate is drawn only until its press lands,
 * and a wait that started before it drew can see it gone (hadoku-cardtable#304).
 */
export async function pressIntoGame2(page: Page, matchUrl: RegExp, timeout: number): Promise<void> {
  const from = page.url();
  const gate = page.getByTestId('game-result-enter').or(door(page, 'enter')).first();
  await pressUntilCarried(page, gate, (url) => url.href !== from && matchUrl.test(url.href), timeout, 'the next game exists, and the page is in it: by its Enter game, or already');
}

/** Draw a box from empty table around every card in `ids`, and let go. */
export async function boxAround(page: Page, ids: readonly (number | string)[]): Promise<void> {
  const { from, to, empty } = await page.evaluate((cards) => {
    const boxes = cards.map((id) => document.querySelector(`[data-board-card="${id}"]`)!.getBoundingClientRect());
    const left = Math.min(...boxes.map((b) => b.left)) - 10;
    const top = Math.min(...boxes.map((b) => b.top)) - 10;
    const right = Math.max(...boxes.map((b) => b.right)) + 10;
    const bottom = Math.max(...boxes.map((b) => b.bottom)) + 10;
    const at = document.elementFromPoint(left, top);
    return {
      from: { x: left, y: top },
      to: { x: right, y: bottom },
      empty: at !== null && at.closest('li.board-card') === null && at.closest('.board, [data-zone]') !== null,
    };
  }, ids);
  expect(empty, 'the box starts on empty table, not on a card').toBe(true);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await expect(page.locator('[data-gesture-canvas][data-marquee]'), 'the box is drawing').toHaveCount(1);
  await page.mouse.up();
}
