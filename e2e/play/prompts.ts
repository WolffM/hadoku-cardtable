/**
 * A person's hands on the prompt the board is showing, in a real browser.
 *
 * The Playwright twin of `games/magic/ui/src/play/live/prompt-driver.ts` (which drives
 * the same components under jsdom with `fireEvent`): real clicks on the
 * rendered prompt, and nothing else — never `answerAsk`, never the socket. What
 * reaches the server is whatever the COMPONENT built and checked.
 *
 * The choices are deliberately plain (the default, the first option, the
 * component's own Auto). The point is that the answer round-trips.
 */

import type { Locator, Page } from '@playwright/test';

import { ANSWER_KIND, ANSWER_TESTID, SELF_ANSWERING } from '../../games/magic/ui/src/play/prompts/answer-table.ts';

export { SELF_ANSWERING };

/** The open "which ability?" list's live rows: a greyed one (an ability the card cannot take now) is no choice. */
const abilityRows = (page: Page): Locator => page.locator('[data-testid="live-prompt"][data-method="getAbilityToPlay"] [data-testid="prompt-choice"]:not([disabled])');

/**
 * What a click on a permanent asks "which ability?" with, by Forge's words; [] when nothing is open. A
 * card with an ability that makes no mana is always asked in the list of abilities, its mana abilities
 * among them (the operator, 2026-11-30); only a source of mana alone is asked on the mana ring.
 */
export async function abilityChoices(page: Page): Promise<string[]> {
  const rows = abilityRows(page);
  if (!(await rows.first().isVisible({ timeout: 300 }).catch(() => false))) return [];
  return rows.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent ?? ''));
}

/** Pick the ability whose words match `want` (the first offered when none does) in the open list. */
export async function chooseAbility(page: Page, want: RegExp): Promise<void> {
  const labels = await abilityChoices(page);
  await abilityRows(page).nth(Math.max(0, labels.findIndex((l) => want.test(l)))).click();
}

/** Press `target` once if it is on the page now; never wait for it. */
export async function pressIfThere(target: Locator): Promise<void> {
  if ((await target.count()) > 0) await target.first().click({ timeout: 1_000 }).catch(() => undefined);
}

const SHEETS = '[data-testid="live-selection-host"], [data-testid="live-prompt"]';
const tileAt = (id: number): string => `[data-testid="prompt-cards"] > li[data-card-id="${id}"]`;

/** The open sheet's card tiles (or `sheet`'s, where a layout draws them elsewhere), and the text each shows. */
export async function sheetTiles(page: Page, sheet: Locator = page.locator(SHEETS).first()): Promise<{ id: number; text: string }[]> {
  return sheet
    .locator('[data-testid="prompt-cards"] > li[data-card-id]')
    .evaluateAll((els) => els.map((e) => ({ id: Number(e.getAttribute('data-card-id')), text: (e.textContent ?? '').replace(/\s+/g, ' ').trim() })));
}

/**
 * Tick `ids` on the open sheet and submit it, only while it is still that sheet: a pick that reaches its
 * maximum is answered by its last tick, and the sheet then open is the next question, whose Done is not ours.
 */
export async function pickTiles(page: Page, ids: readonly number[]): Promise<void> {
  for (const id of ids) await page.locator(SHEETS).first().locator(tileAt(id)).click({ timeout: 2_000 }).catch(() => undefined);
  await page.waitForTimeout(400);
  if (ids.length === 0) return;
  const ours = page.locator(SHEETS).filter({ has: page.locator(ids.map(tileAt).join(', ')) });
  await ours.locator('[data-testid="selection-done"]:enabled, [data-testid="prompt-submit"]:enabled').first().click({ timeout: 2_000 }).catch(() => undefined);
}

/**
 * Answer the prompt showing on `page`, if any. Returns its method and callId,
 * or null when nothing is showing, it answers itself, or its method is one the
 * caller asked to `leave` open. `leave` is decided from the same read the
 * answer is scoped to, so an ask that opens between a caller's own check and
 * this call can never be answered by mistake.
 *
 * `x` is the number a "choose X" slider is set to (default: its minimum). It
 * belongs here, not in a caller's own "is there a slider? else answerPrompt"
 * branch: the X ask can open between those two reads, and the generic default
 * then answers X = 0 (w62-condescend, run 38234802880: Condescend resolved
 * with "(X=0)", so bob was never asked to pay).
 *
 * `stack` is for a cast's own drain: answer only while the stack zone's
 * `data-count` is still this, read in the same step as the prompt. Frames
 * reach the board in Forge's order, so an ask the spell's resolution opens
 * (Ponder's `order`, a scry) is only ever on the page once the spell is
 * counted on the stack — and is left for the caller, never answered by the
 * loop that was only waiting for the cast to land (order-drag, run
 * 38381150766: castCard's tick answered Ponder's order 162 ms after it opened).
 */
/**
 * The mana ring (`games/magic/ui/src/play/live/ManaRing.tsx`), which draws a mana source's ability and colour
 * questions in place of the generic prompt: its first disc, pressed until it closes (a combination takes
 * one press per pip). Null when no ring is showing, or its method is one to `leave`.
 */
async function answerManaRing(
  page: Page,
  shown: { method: string; callId: string } | null | undefined,
  leave: readonly string[] | undefined,
): Promise<{ method: string; callId: string } | null> {
  if (shown === null || shown === undefined || leave?.includes(shown.method)) return null;
  const ring = page.getByTestId('mana-ring');
  for (let guard = 0; guard < 12 && (await ring.count()) > 0; guard++) {
    await ring.getByTestId('mana-ring-option').first().click().catch(() => undefined);
  }
  return shown;
}

export async function answerPrompt(
  page: Page,
  opts: { leave?: readonly string[]; x?: number; stack?: number } = {},
): Promise<{ method: string; callId: string } | null> {
  // One step for the prompt's attributes and the stack: a self-answering prompt can vanish between two separate
  // reads, and a resolution's ask can open between a stack read and a prompt read.
  const { stack, top, ring } = await page.evaluate(() => {
    const prompt = document.querySelector('[data-testid="live-prompt"]');
    const mana = document.querySelector('[data-testid="mana-ring"]');
    return {
      stack: Number(document.querySelector('[data-zone="stack"]')?.getAttribute('data-count') ?? '0'),
      top: prompt === null ? undefined : { method: prompt.getAttribute('data-method') ?? '', callId: prompt.getAttribute('data-call-id') ?? '' },
      ring: mana === null ? null : { method: mana.getAttribute('data-method') ?? 'showPromptMessage', callId: mana.getAttribute('data-call-id') ?? '' },
    };
  });
  if (top === undefined) return answerManaRing(page, ring, opts.leave);
  if (SELF_ANSWERING.has(top.method)) return null;
  if (opts.stack !== undefined && stack !== opts.stack) return null;
  if (opts.leave?.includes(top.method)) return null;
  const { method, callId } = top;
  const sheet = page.locator(`[data-testid="live-prompt"][data-call-id="${callId}"]`);
  const submit = sheet.getByTestId(ANSWER_TESTID.submit);
  const submittable = async () => (await submit.count()) > 0 && (await submit.isEnabled());
  const kind = ANSWER_KIND[method];
  if (kind === undefined) throw new Error(`no hands for a ${method} prompt`);

  switch (kind) {
    case 'bar-default':
      await sheet.locator('.confirm__button[data-default]').click();
      break;
    case 'default-option': {
      const preferred = sheet.locator(`[data-testid="${ANSWER_TESTID.option}"][data-default]`);
      await ((await preferred.count()) > 0 ? preferred.first() : sheet.getByTestId(ANSWER_TESTID.option).first()).click();
      break;
    }
    case 'input': {
      const input = sheet.locator(`input[data-testid="${ANSWER_TESTID.input}"]`);
      if ((await input.count()) > 0) await input.fill('1');
      await submit.click();
      break;
    }
    case 'choice-or-cancel': {
      // A planeswalker's withheld abilities are listed greyed: never one to press.
      const choice = sheet.locator(`[data-testid="${ANSWER_TESTID.choice}"]:not(:disabled), [data-testid="${ANSWER_TESTID.face}"]`);
      await ((await choice.count()) > 0 ? choice.first() : sheet.getByTestId(ANSWER_TESTID.cancel)).click();
      break;
    }
    case 'tick-until-submittable': {
      const slider = sheet.getByTestId('prompt-slider');
      if (opts.x !== undefined && (await slider.count()) > 0) {
        // React tracks a range input's value itself, so set it through the native setter and
        // tell it with the events a drag sends.
        await slider.evaluate((el: HTMLInputElement, x) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(x));
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }, opts.x);
        await submit.click();
        break;
      }
      const choices = sheet.locator(`input[data-testid="${ANSWER_TESTID.choice}"]`);
      const count = await choices.count();
      // The file's own header: "the default, the first option" — not
      // "decline, because declining is already a legal answer." An ask whose
      // bounds allow zero (`ask.min === 0`, e.g. an "Up to 1" single-target
      // choice) is submittable with nothing ticked from the start, so the old
      // loop below (which only ticks while NOT YET submittable) never ran at
      // all and silently answered "none" — observed against a real match
      // (wave 34 §E1, Full Control): Mana Leak's own lone legal target is
      // asked as optional on the wire, and answering "no target" is accepted
      // by Forge but leaves the spell with nothing to do, so the cast never
      // reaches the stack. Ticking the first offered, choosable option
      // (`UnofferedRow` renders no `prompt-choice` input, so this never picks
      // something not actually offered) before the submittable-loop makes
      // the driver's OWN stated default real for every ask shape that has at
      // least one real choice, optional or not.
      //
      // `{ force: true }`: a CARD choice's input sits under its own
      // `ChoiceTile` inside the same `<label>` (`PromptShell.tsx`'s
      // `promptCardTile`), which Playwright's actionability check sees as
      // intercepting pointer events on the raw input even though a real
      // click anywhere in the label toggles it natively — measured against
      // this exact ask (a single card target). `force` still clicks the
      // INPUT itself, not a different element; a plain-text choice (no
      // card tile) has nothing to intercept it and behaves identically
      // either way.
      if (count > 0 && !(await choices.first().isChecked())) await choices.first().click({ force: true });
      for (let i = 1; i < count && !(await submittable()); i++) {
        if (!(await choices.nth(i).isChecked())) await choices.nth(i).click({ force: true });
      }
      await submit.click();
      break;
    }
    case 'auto-then-submit':
      await sheet.getByTestId(ANSWER_TESTID.auto).click();
      await submit.click();
      break;
    case 'increment-until-submittable':
      if ((await sheet.getByTestId(ANSWER_TESTID.combo).count()) > 0) {
        await sheet.getByTestId(ANSWER_TESTID.combo).first().click();
        break;
      }
      for (let guard = 0; guard < 100 && !(await submittable()); guard++) {
        const more = sheet.locator('button[aria-label^="more to"]:enabled');
        if ((await more.count()) === 0) break;
        await more.first().click();
      }
      await submit.click();
      break;
    case 'order-until-submittable': {
      const places = sheet.locator(`[data-testid="${ANSWER_TESTID.orderSource}"] > li:not([data-locked])`);
      for (let guard = 0; guard < 100 && !(await submittable()) && (await places.count()) > 0; guard++) {
        await places.first().click();
      }
      await submit.click();
      break;
    }
    case 'submit-only':
      await submit.click();
      break;
    case 'self-answering':
      // Excluded above (`SELF_ANSWERING`); unreachable, kept so the switch is exhaustive.
      throw new Error(`no hands for a ${method} prompt`);
  }
  return { method, callId };
}

