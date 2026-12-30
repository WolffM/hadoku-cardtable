/*
 * The board's keys: one key map for its decisions (`BOARD_KEYS`), each action pressing the one button on
 * screen that is its, and the player's own choice of keys from the settings' Gameplay tab
 * (`@hadoku/game-ui/settings/keybinds.ts`, saved in the play preferences as `keys`).
 *
 *   - **Confirm** (Space or Enter) presses the one answer an open decision offers: at the Major, 48% of every
 *     decision was a single press (Next Phase, Resolve, Done Blocking, a lone OK). A decision's affirmative
 *     answer says it may take the key (`data-confirm-key`, `ConfirmPrompt.tsx`'s first button and
 *     `PromptShell.tsx`'s option buttons). The key presses it only when it is the ONLY enabled answer in
 *     every decision on the screen (`ANSWERS`: a box's answer row, the phone's action bar): a second
 *     live answer (Keep and Mulligan, a Cancel beside an OK, a payment's buttons) means a choice, and a
 *     choice is never made by that key.
 *   - **OK**, **Cancel**, **Undo**, **End Turn** and **Toggle Auto-yield** each press their own button
 *     (`PRESSES`): Forge's OK or Cancel on the open decision or payment (a pick's Cancel too), the control
 *     box's Undo, and its End Turn slot, which reads End Turn on the seat's own turn and Auto Yield / Cancel
 *     Yield on the other's (`data-yield`): End Turn presses the one, Toggle Auto-yield the other. Only when
 *     exactly one such button is on screen and enabled. OK and Cancel have no key until the player gives them
 *     one: Space and Enter are Confirm's, and Escape already puts things away on the board. Undo is Backspace,
 *     End Turn Forge's own `Ctrl+E`, Toggle Auto-yield F9 (operator, 2026-12-30).
 *
 * Never while the key belongs to something else: typing (chat, a name search, a number) owns every key, a
 * focused button or link the keys the browser presses it with; nor a held key's repeats, a handler that
 * already took it, or an open mana ring (it reads its own keys). Embedded in a watchparty room the board is
 * in a shadow root, so the key's target is read through it and its buttons are looked for in it.
 *
 * One listener on the document while any decision box is drawn ({@link useConfirmKey}), however many are.
 */

import { useEffect } from 'react';
import { usePrefs } from '@wolffm/prefs-client/react';

import { documentScope, eventTarget } from '@hadoku/game-ui/dom.ts';
import { actionOf, chordOf, defaultKeys, keyMapOf, type KeyAction, type KeyMap } from '@hadoku/game-ui/settings/keybinds.ts';

import { getPlayPrefsClient } from './prefs.ts';

/** What a key can do on the board. */
export type BoardKey = 'confirm' | 'ok' | 'cancel' | 'undo' | 'yield' | 'autoYield';

/** The board's key map, in the settings' order, with each action's keys until the player chooses. */
export const BOARD_KEYS: readonly KeyAction<BoardKey>[] = [
  { id: 'confirm', label: 'Confirm', keys: ['Space', 'Enter'] },
  { id: 'ok', label: 'OK', keys: [] },
  { id: 'cancel', label: 'Cancel', keys: [] },
  { id: 'undo', label: 'Undo', keys: ['Backspace'] },
  { id: 'yield', label: 'End Turn', keys: ['Ctrl+E'] },
  { id: 'autoYield', label: 'Toggle Auto-yield', keys: ['F9'] },
];

/** The buttons each action but Confirm presses: their testids, the board's own names for them. */
const PRESSES: Readonly<Record<Exclude<BoardKey, 'confirm'>, string>> = {
  ok: '[data-testid="live-decision-ok"], [data-testid="live-payment-ok"]',
  cancel: '[data-testid="live-decision-cancel"], [data-testid="live-payment-cancel"], [data-testid="selection-cancel"], [data-testid="prompt-cancel"]',
  undo: '[data-testid="live-undo"]',
  yield: '[data-testid="live-button-end-turn"]:not([data-yield])',
  autoYield: '[data-testid="live-button-end-turn"][data-yield]',
};

/** Every decision's answers: a box's answer row, and on a phone the action bar's (`LiveSheets.tsx`'s `BarAnswer`). */
const ANSWERS = '.answers button, .action-bar__slot button';

/** The marker on an answer the confirm key may press. */
export const CONFIRM_KEY_ATTR = 'data-confirm-key';

/** Where typing owns every key. */
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

/** A control the browser presses itself with Space or Enter. */
const PRESSED_BY_KEY = 'button, a[href], summary, [role="button"], [role="menuitem"]';

/** Whether `target` takes `chord` itself: typing takes every key, a focused control the keys that press it. */
export function keyOwnedBy(target: EventTarget | null, chord: string): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  if (target.closest(TYPING) !== null) return true;
  return (chord === 'Space' || chord === 'Enter') && target.closest(PRESSED_BY_KEY) !== null;
}

/** The buttons in `root` matching `selector` that a press would reach: enabled, and not in a hidden or inert part. */
function live(root: ParentNode, selector: string): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>(selector)].filter((b) => !b.disabled && b.closest('[hidden], [inert]') === null);
}

/** The answer the confirm key presses in `root` now, or null: the one enabled answer on screen, and only when it takes the key. */
export function soleAnswer(root: ParentNode): HTMLButtonElement | null {
  if (root.querySelector('[data-testid="mana-ring"]') !== null) return null;
  const answers = live(root, ANSWERS);
  if (answers.length !== 1) return null;
  const [only] = answers;
  return only !== undefined && only.hasAttribute(CONFIRM_KEY_ATTR) ? only : null;
}

/** The button `action` presses in `root` now, or null: none, or more than one. */
export function pressedBy(action: BoardKey, root: ParentNode): HTMLButtonElement | null {
  if (action === 'confirm') return soleAnswer(root);
  if (root.querySelector('[data-testid="mana-ring"]') !== null) return null;
  const buttons = live(root, PRESSES[action]);
  return buttons.length === 1 ? (buttons[0] ?? null) : null;
}

/** The key map the board answers to: the player's, once their preferences are read. */
let keyMap: KeyMap<BoardKey> = defaultKeys(BOARD_KEYS);

/** The board action a key event takes, or null: no action's key, or one that is nobody else's to take. */
export function boardKeyOf(event: KeyboardEvent, map: KeyMap<BoardKey> = keyMap): BoardKey | null {
  if (event.repeat || event.defaultPrevented || event.isComposing) return null;
  const chord = chordOf(event);
  const action = chord === null ? null : actionOf(map, chord);
  return action === null || chord === null || keyOwnedBy(eventTarget(event), chord) ? null : action;
}

function onKeyDown(event: KeyboardEvent): void {
  const action = boardKeyOf(event);
  const button = action === null ? null : pressedBy(action, documentScope());
  if (button === null) return;
  event.preventDefault();
  button.click();
}

let holders = 0;

/** Keep the board's keys listening, to the player's key map, while the calling decision box is drawn. */
export function useConfirmKey(): void {
  const { prefs } = usePrefs(getPlayPrefsClient());
  const saved = prefs?.keys;
  useEffect(() => {
    keyMap = keyMapOf(BOARD_KEYS, saved);
  }, [saved]);
  useEffect(() => {
    holders += 1;
    if (holders === 1) document.addEventListener('keydown', onKeyDown);
    return () => {
      holders -= 1;
      if (holders === 0) document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
