/*
 * The board's keys. Space or Enter presses the one answer an open decision offers: at the Major, 48% of
 * every decision was a single press (Next Phase, Resolve, Done Blocking, a lone OK).
 *
 * A decision's affirmative answer says it may take the key (`data-confirm-key`, `ConfirmPrompt.tsx`'s first
 * button and `PromptShell.tsx`'s option buttons). The key presses it only when it is the ONLY enabled
 * answer in every decision box on the screen (`.answers`, the one row every box draws its answers in): a
 * second live answer (Keep and Mulligan, a Cancel beside an OK, a payment's buttons) means a choice, and
 * a choice is never made by a key. Never while the key belongs to something else: typing (chat, a name
 * search, a number), a focused button or link (the browser presses it itself), a held modifier, a held
 * key's repeats, a handler that already took it, or an open mana ring (it reads its own keys).
 *
 * One listener on the document while any decision box is drawn ({@link useConfirmKey}), however many are.
 */

import { useEffect } from 'react';

/** The keys that confirm. */
const CONFIRM_KEYS: ReadonlySet<string> = new Set([' ', 'Enter']);

/** The marker on an answer the key may press. */
export const CONFIRM_KEY_ATTR = 'data-confirm-key';

/** Where a key is the focused element's own: typing, or a control the browser presses with it. */
const KEY_OWNERS = 'input, textarea, select, button, a[href], summary, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="button"], [role="menuitem"]';

/** Whether `target` takes this key itself. */
export function keyOwnedBy(target: EventTarget | null): boolean {
  return typeof Element !== 'undefined' && target instanceof Element && target.closest(KEY_OWNERS) !== null;
}

/** The answer the confirm key presses in `root` now, or null: the one enabled answer on screen, and only when it takes the key. */
export function soleAnswer(root: ParentNode): HTMLButtonElement | null {
  if (root.querySelector('[data-testid="mana-ring"]') !== null) return null;
  const live = [...root.querySelectorAll<HTMLButtonElement>('.answers button')].filter((b) => !b.disabled && b.closest('[hidden], [inert]') === null);
  if (live.length !== 1) return null;
  const [only] = live;
  return only !== undefined && only.hasAttribute(CONFIRM_KEY_ATTR) ? only : null;
}

/** A key event the confirm key answers: Space or Enter, bare, once, and nobody else's. */
export function isConfirmKey(event: KeyboardEvent): boolean {
  if (!CONFIRM_KEYS.has(event.key) || event.repeat || event.defaultPrevented) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return false;
  return !keyOwnedBy(event.target);
}

function onKeyDown(event: KeyboardEvent): void {
  if (!isConfirmKey(event)) return;
  const answer = soleAnswer(document);
  if (answer === null) return;
  event.preventDefault();
  answer.click();
}

let holders = 0;

/** Keep the confirm key listening while the calling decision box is drawn. */
export function useConfirmKey(): void {
  useEffect(() => {
    holders += 1;
    if (holders === 1) document.addEventListener('keydown', onKeyDown);
    return () => {
      holders -= 1;
      if (holders === 0) document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
