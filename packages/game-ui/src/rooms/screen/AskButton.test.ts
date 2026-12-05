// @vitest-environment jsdom
/*
 * The one ask-before-you-do-it control: the press asks (Cancel focused, a danger confirm), Cancel
 * folds it, the confirm acts; a done act folds the ask, a refusal stays asked with its sentence.
 * Without a confirm the press acts at once, and holds while it runs.
 *
 * `.test.ts` with `createElement`, not `.test.tsx`: the root vitest config collects `.test.ts` only.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AskButton, type AskButtonProps } from './AskButton.tsx';

afterEach(cleanup);

function draw(over: Partial<AskButtonProps> = {}) {
  const act = vi.fn<() => Promise<string | null>>(() => Promise.resolve(null));
  const onAsking = vi.fn();
  render(createElement(AskButton, { className: 'room-close', testId: 'room-close', label: 'Close', confirm: 'Close room', act, onAsking, ...over }));
  return { act, onAsking };
}

describe('AskButton', () => {
  it('asks once more, Cancel folds the ask and acts on nothing', () => {
    const { act, onAsking } = draw();
    fireEvent.click(screen.getByTestId('room-close'));
    expect(act).not.toHaveBeenCalled();
    expect(screen.queryByTestId('room-close')).toBeNull();
    expect(screen.getByTestId('room-close-ask').className).toBe('room-close__ask');
    expect(document.activeElement).toBe(screen.getByTestId('room-close-no'));
    expect(screen.getByTestId('room-close-no').textContent).toBe('Cancel');
    expect(screen.getByTestId('room-close-yes').textContent).toBe('Close room');
    expect(screen.getByTestId('room-close-yes').className).toBe('room-close room-close--danger ct-action ct-action--danger');
    expect(onAsking).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByTestId('room-close-no'));
    expect(screen.queryByTestId('room-close-ask')).toBeNull();
    expect(screen.getByTestId('room-close').textContent).toBe('Close');
    expect(onAsking).toHaveBeenLastCalledWith(false);
    expect(act).not.toHaveBeenCalled();
  });

  it('acts on the confirm, holds both while it runs, and folds once it is done', async () => {
    let answer: (message: string | null) => void = () => {};
    const act = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    const { onAsking } = draw({ act });
    fireEvent.click(screen.getByTestId('room-close'));
    fireEvent.click(screen.getByTestId('room-close-yes'));
    expect(act).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId<HTMLButtonElement>('room-close-yes').disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>('room-close-no').disabled).toBe(true);

    answer(null);
    await waitFor(() => expect(screen.getByTestId('room-close')).toBeTruthy());
    expect(onAsking).toHaveBeenLastCalledWith(false);
  });

  it('shows a refusal in its own words and stays asked; Cancel clears it', async () => {
    draw({ act: () => Promise.resolve('Could not close the room: only the room owner can close it.') });
    fireEvent.click(screen.getByTestId('room-close'));
    fireEvent.click(screen.getByTestId('room-close-yes'));
    await waitFor(() => expect(screen.getByTestId('room-close-error').textContent).toContain('only the room owner'));
    expect(screen.getByTestId<HTMLButtonElement>('room-close-yes').disabled).toBe(false);

    fireEvent.click(screen.getByTestId('room-close-no'));
    fireEvent.click(screen.getByTestId('room-close'));
    expect(screen.queryByTestId('room-close-error')).toBeNull();
  });

  it('acts at once without a confirm, and holds the button while it runs', async () => {
    let answer: () => void = () => {};
    const act = vi.fn(() => new Promise<string | null>((resolve) => (answer = () => resolve(null))));
    draw({ className: 'room-leave', testId: 'room-leave', label: 'Leave', confirm: undefined, act });
    fireEvent.click(screen.getByTestId('room-leave'));
    expect(act).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('room-leave-ask')).toBeNull();
    expect(screen.getByTestId<HTMLButtonElement>('room-leave').disabled).toBe(true);
    answer();
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('room-leave').disabled).toBe(false));
  });
});
