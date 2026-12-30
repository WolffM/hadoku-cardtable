// @vitest-environment jsdom
/**
 * The board's keys on the decision boxes themselves: Space or Enter presses a decision's one answer, and
 * nothing else — never a choice between two, never a Cancel or a Concede, never while typing; each other
 * action presses its own button, to the keys the player chose.
 */

import { createElement } from 'react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

import { setDocumentScope } from '@hadoku/game-ui/dom.ts';
import { prefsStub } from '@hadoku/game-ui/settings/prefs-stub.testing.ts';

import { ConfirmPrompt, type ConfirmPromptButton } from '../prompts/ConfirmPrompt.tsx';
import { OptionButton, PromptShell } from '../prompts/PromptShell.tsx';

/** The play preferences the board reads its key map from: none saved, unless a test saves some. */
vi.mock('@wolffm/prefs-client/react', () => import('@hadoku/game-ui/settings/prefs-stub.testing.ts'));

afterEach(() => {
  cleanup();
  prefsStub.reset();
  document.body.innerHTML = '';
});

function button(label: string, enabled = true, extra: Omit<Partial<ConfirmPromptButton>, 'onClick'> = {}): ConfirmPromptButton & { onClick: Mock<() => void> } {
  return { label, enabled, ...extra, onClick: vi.fn() };
}

const press = (key: string, init: KeyboardEventInit = {}, target: Element | Document = document): void => {
  fireEvent.keyDown(target, { key, ...init });
};

describe('the confirm key', () => {
  it('Space and Enter press a decision’s one answer (Next Phase, Done Blocking)', () => {
    const next = button('Next Phase');
    render(createElement(ConfirmPrompt, { testId: 'live-decision', message: 'Proceed to combat?', button1: next }));
    press(' ');
    expect(next.onClick).toHaveBeenCalledTimes(1);
    press('Enter');
    expect(next.onClick).toHaveBeenCalledTimes(2);
  });

  it('a choice between two live answers is never made by a key (Keep or Mulligan)', () => {
    const keep = button('Keep');
    const mulligan = button('Mulligan');
    render(createElement(ConfirmPrompt, { testId: 'live-confirm', message: 'Keep this hand?', button1: keep, button2: mulligan }));
    press(' ');
    press('Enter');
    expect(keep.onClick).not.toHaveBeenCalled();
    expect(mulligan.onClick).not.toHaveBeenCalled();
  });

  it('presses the affirmative alone: a lone Cancel, and a Concede, take no key', () => {
    const cancel = button('Cancel');
    const { unmount } = render(createElement(ConfirmPrompt, { testId: 'live-decision', message: 'Choose a target', button1: button('OK', false), button2: cancel }));
    press(' ');
    expect(cancel.onClick).not.toHaveBeenCalled();
    unmount();
    const concede = button('Concede', true, { danger: true });
    render(createElement(ConfirmPrompt, { testId: 'concede', message: 'Concede?', button1: concede }));
    press('Enter');
    expect(concede.onClick).not.toHaveBeenCalled();
  });

  it('the one answer across every box on screen: a second box’s live answer stops it', () => {
    const next = button('Next Phase');
    const other = button('Yes');
    render(
      createElement('div', null, [
        createElement(ConfirmPrompt, { key: 'a', testId: 'a', message: 'Proceed?', button1: next }),
        createElement(ConfirmPrompt, { key: 'b', testId: 'b', message: 'Pay 2 life?', button1: other, button2: button('No') }),
      ]),
    );
    press(' ');
    expect(next.onClick).not.toHaveBeenCalled();
    expect(other.onClick).not.toHaveBeenCalled();
  });

  it('never while typing, with a modifier held, on a repeat, or on a focused button (the browser presses that one)', () => {
    const next = button('Next Phase');
    const { container } = render(
      createElement('div', null, [
        createElement('input', { key: 'chat', 'data-testid': 'chat' }),
        createElement('button', { key: 'menu', type: 'button', 'data-testid': 'menu' }, 'Menu'),
        createElement(ConfirmPrompt, { key: 'p', testId: 'p', message: 'Proceed?', button1: next }),
      ]),
    );
    press(' ', {}, container.querySelector('[data-testid="chat"]')!);
    press('Enter', {}, container.querySelector('[data-testid="chat"]')!);
    press(' ', {}, container.querySelector('[data-testid="menu"]')!);
    press(' ', { ctrlKey: true });
    press('Enter', { shiftKey: true });
    press(' ', { repeat: true });
    press('a');
    expect(next.onClick).not.toHaveBeenCalled();
    press(' ');
    expect(next.onClick).toHaveBeenCalledTimes(1);
  });

  it('a dialog’s lone option takes it; a pick sheet’s OK does not (its picks are the choice)', () => {
    const ok = vi.fn();
    const { unmount } = render(
      createElement(PromptShell, {
        method: 'showOptionDialog',
        title: 'Notice',
        actions: [createElement(OptionButton, { key: 'ok', testId: 'prompt-option', onClick: ok, children: 'OK' })],
      }),
    );
    press('Enter');
    expect(ok).toHaveBeenCalledTimes(1);
    unmount();
    const submit = vi.fn();
    render(createElement(PromptShell, { method: 'getChoices', title: 'Choose a mode', onSubmit: submit }));
    press('Enter');
    expect(submit).not.toHaveBeenCalled();
  });

  it('stops listening once no box is drawn', () => {
    const next = button('Next Phase');
    const { unmount } = render(createElement(ConfirmPrompt, { testId: 'p', message: 'Proceed?', button1: next }));
    unmount();
    const stray = document.createElement('div');
    stray.innerHTML = '<div class="answers"><button data-confirm-key="">Go</button></div>';
    document.body.append(stray);
    const go = vi.fn();
    stray.querySelector('button')!.addEventListener('click', go);
    press(' ');
    expect(go).not.toHaveBeenCalled();
    stray.remove();
  });
});

/** A control box and a decision's Forge buttons as the board draws them, each counting its presses. */
function boardButtons(testIds: readonly string[], disabled: readonly string[] = []): Record<string, Mock<() => void>> {
  const pressed: Record<string, Mock<() => void>> = {};
  const box = document.createElement('div');
  for (const id of testIds) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.testid = id;
    b.disabled = disabled.includes(id);
    pressed[id] = vi.fn();
    b.addEventListener('click', pressed[id]);
    box.append(b);
  }
  document.body.append(box);
  return pressed;
}

describe('the board’s key map', () => {
  it('Undo answers to Backspace and End Turn to Ctrl+E; OK and Cancel to none until chosen', () => {
    render(createElement(ConfirmPrompt, { testId: 'p', message: 'Proceed?', button1: button('OK'), button2: button('Cancel') }));
    const pressed = boardButtons(['live-undo', 'live-button-end-turn', 'live-decision-ok', 'live-decision-cancel']);
    press('Backspace');
    expect(pressed['live-undo']).toHaveBeenCalledTimes(1);
    press('e', { ctrlKey: true });
    expect(pressed['live-button-end-turn']).toHaveBeenCalledTimes(1);
    press('F9');
    expect(pressed['live-button-end-turn'], 'F9 is Auto-yield’s, and this slot reads End Turn').toHaveBeenCalledTimes(1);
    press('Escape');
    press('z', { ctrlKey: true });
    press(' ');
    expect(pressed['live-decision-ok']).not.toHaveBeenCalled();
    expect(pressed['live-decision-cancel']).not.toHaveBeenCalled();
    expect(pressed['live-undo']).toHaveBeenCalledTimes(1);
  });

  it('on the other seat’s turn the slot is Auto Yield: F9 toggles it, and End Turn’s key leaves it alone', () => {
    render(createElement(ConfirmPrompt, { testId: 'p', message: 'Proceed?', button1: button('OK'), button2: button('Cancel') }));
    const pressed = boardButtons(['live-button-end-turn']);
    document.querySelector('[data-testid="live-button-end-turn"]')!.setAttribute('data-yield', 'off');
    press('e', { ctrlKey: true });
    expect(pressed['live-button-end-turn']).not.toHaveBeenCalled();
    press('F9');
    expect(pressed['live-button-end-turn']).toHaveBeenCalledTimes(1);
  });

  it('the player’s own keys: OK and Cancel take theirs, and a key taken from Confirm is no longer Confirm’s', () => {
    prefsStub.set({ keys: { confirm: ['Enter'], ok: ['Space'], cancel: ['Escape'], undo: [] } });
    const next = button('Next Phase');
    render(createElement(ConfirmPrompt, { testId: 'p', message: 'Proceed?', button1: next }));
    const pressed = boardButtons(['live-decision-ok', 'live-payment-cancel', 'live-undo']);
    press(' ');
    expect(pressed['live-decision-ok'], 'Space is OK now').toHaveBeenCalledTimes(1);
    expect(next.onClick, 'and no longer Confirm').not.toHaveBeenCalled();
    press('Enter');
    expect(next.onClick).toHaveBeenCalledTimes(1);
    press('Escape');
    expect(pressed['live-payment-cancel']).toHaveBeenCalledTimes(1);
    press('Backspace');
    expect(pressed['live-undo'], 'Undo cleared: no key').not.toHaveBeenCalled();
  });

  it('presses an action’s button only when it is the one enabled on screen', () => {
    prefsStub.set({ keys: { cancel: ['Escape'] } });
    render(createElement(ConfirmPrompt, { testId: 'p', message: 'Proceed?', button1: button('OK') }));
    const two = boardButtons(['live-decision-cancel', 'selection-cancel']);
    press('Escape');
    expect(two['live-decision-cancel']).not.toHaveBeenCalled();
    expect(two['selection-cancel']).not.toHaveBeenCalled();
    document.body.innerHTML = '';
    render(createElement(ConfirmPrompt, { testId: 'p', message: 'Proceed?', button1: button('OK') }));
    const greyed = boardButtons(['live-decision-cancel', 'selection-cancel'], ['selection-cancel']);
    press('Escape');
    expect(greyed['live-decision-cancel']).toHaveBeenCalledTimes(1);
  });

  it('typing owns every key; a focused button only the keys that press it', () => {
    render(
      createElement('div', null, [
        createElement('input', { key: 'chat', 'data-testid': 'chat' }),
        createElement('button', { key: 'menu', type: 'button', 'data-testid': 'menu' }, 'Menu'),
        createElement(ConfirmPrompt, { key: 'p', testId: 'p', message: 'Proceed?', button1: button('OK') }),
      ]),
    );
    const pressed = boardButtons(['live-undo']);
    press('Backspace', {}, document.querySelector('[data-testid="chat"]')!);
    expect(pressed['live-undo'], 'typing in chat').not.toHaveBeenCalled();
    press('Backspace', {}, document.querySelector('[data-testid="menu"]')!);
    expect(pressed['live-undo'], 'a focused button keeps Space and Enter only').toHaveBeenCalledTimes(1);
  });

  it('embedded in a room (a shadow root): the key reaches the board’s answer, and never fires from its chat', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const mount = document.createElement('div');
    shadow.append(mount);
    const unscope = setDocumentScope(shadow);
    try {
      const next = button('Next Phase');
      render(
        createElement('div', null, [
          createElement('input', { key: 'chat', 'data-testid': 'chat' }),
          createElement(ConfirmPrompt, { key: 'p', testId: 'p', message: 'Proceed?', button1: next }),
        ]),
        { container: mount },
      );
      const chat = shadow.querySelector<HTMLInputElement>('[data-testid="chat"]')!;
      act(() => {
        chat.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, composed: true, cancelable: true }));
      });
      expect(next.onClick, 'typing in the board’s own chat').not.toHaveBeenCalled();
      press(' ');
      expect(next.onClick).toHaveBeenCalledTimes(1);
    } finally {
      unscope();
    }
  });
});
