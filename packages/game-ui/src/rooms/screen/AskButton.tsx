/*
 * A press that asks once more before it acts (Leave when it costs an event, Close, Magic's Reset):
 * Cancel, focused, and a danger confirm that runs `act`. `act` answers null once done (the ask folds)
 * or the sentence to show while the ask stays. No `confirm`: the press acts at once. Testids are
 * `<testId>` and `-ask|-no|-yes|-error`; the pair wears `<className>__ask`, the confirm
 * `<className>--danger`, and nothing wraps them, so they sit directly in the caller's row.
 */
import { useState } from 'react';

import '../../components/Button.css';

export interface AskButtonProps {
  className: string;
  testId: string;
  label: string;
  confirm?: string;
  act: () => Promise<string | null>;
  /** Told as the ask opens and folds, so a row of asks can put one question at a time. */
  onAsking?: (asking: boolean) => void;
}

export function AskButton({ className, testId, label, confirm, act, onAsking }: AskButtonProps) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = (next: boolean): void => {
    setAsking(next);
    setError(null);
    onAsking?.(next);
  };
  const run = (): void => {
    setBusy(true);
    setError(null);
    void act().then((message) => {
      setBusy(false);
      if (message === null) ask(false);
      else setError(message);
    });
  };
  const button = (id: string, words: string | undefined, onClick: () => void, danger = false, focus = false) => (
    <button
      type="button"
      className={danger ? `${className} ${className}--danger ct-action ct-action--danger` : `${className} ct-action`}
      data-testid={id}
      autoFocus={focus}
      disabled={busy}
      onClick={onClick}
    >
      <span className="ct-action__label">{words}</span>
    </button>
  );

  if (!asking) return button(testId, label, () => (confirm === undefined ? run() : ask(true)));
  return (
    <span className={`${className}__ask`} data-testid={`${testId}-ask`}>
      {button(`${testId}-no`, 'Cancel', () => ask(false), false, true)}
      {button(`${testId}-yes`, confirm, run, true)}
      {error !== null && (
        <span className="ct-error" role="alert" data-testid={`${testId}-error`}>
          {error}
        </span>
      )}
    </span>
  );
}
