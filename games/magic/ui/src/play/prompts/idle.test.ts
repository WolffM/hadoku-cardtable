// @vitest-environment jsdom
/** A decision left alone dims the table around it (`idle.ts`): marked after `IDLE_MS` untouched, woken by any input. */

import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

import { ConfirmPrompt } from './ConfirmPrompt.tsx';
import { IDLE_MS } from './idle.ts';
import { PromptShell } from './PromptShell.tsx';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

describe('a decision left alone', () => {
  it('the decision box is marked idle after IDLE_MS untouched, and any input wakes it at once', () => {
    const { getByTestId } = render(createElement(ConfirmPrompt, { testId: 'live-decision', message: 'Proceed to combat?', button1: { label: 'Next Phase', enabled: true, onClick: () => {} } }));
    const sheet = getByTestId('live-decision');
    wait(IDLE_MS - 1);
    expect(sheet.hasAttribute('data-idle')).toBe(false);
    wait(1);
    expect(sheet.hasAttribute('data-idle')).toBe(true);
    fireEvent.pointerMove(window);
    expect(sheet.hasAttribute('data-idle')).toBe(false);
    // Woken, it waits the whole time again.
    wait(IDLE_MS - 1);
    expect(sheet.hasAttribute('data-idle')).toBe(false);
    fireEvent.keyDown(document, { key: 'a' });
    wait(IDLE_MS - 1);
    expect(sheet.hasAttribute('data-idle')).toBe(false);
    wait(1);
    expect(sheet.hasAttribute('data-idle')).toBe(true);
  });

  it('every prompt sheet is a decision box too', () => {
    const { container } = render(createElement(PromptShell, { method: 'getChoices', title: 'Choose a mode', onSubmit: () => {} }));
    wait(IDLE_MS);
    expect(container.querySelector('section.prompt')!.hasAttribute('data-idle')).toBe(true);
  });
});
