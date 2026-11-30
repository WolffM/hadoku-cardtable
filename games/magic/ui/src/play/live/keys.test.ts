// @vitest-environment jsdom
/**
 * The confirm key on the decision boxes themselves: Space or Enter presses a decision's one answer, and
 * nothing else — never a choice between two, never a Cancel or a Concede, never while typing.
 */

import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

import { ConfirmPrompt, type ConfirmPromptButton } from '../prompts/ConfirmPrompt.tsx';
import { OptionButton, PromptShell } from '../prompts/PromptShell.tsx';

afterEach(cleanup);

function button(label: string, enabled = true, extra: Omit<Partial<ConfirmPromptButton>, 'onClick'> = {}): ConfirmPromptButton & { onClick: ReturnType<typeof vi.fn> } {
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
