/*
 * Passing the room's crown, behind a question. One stray click must not give the room away (only the
 * new leader can give it back), so a seat list's Lead press (`SeatList.onMakeLeader`) opens this
 * dialog and nothing is sent until its Make leader is pressed. Cancel is focused, so Enter on a dialog
 * nobody read keeps the room; Escape and the backdrop cancel.
 */
import { useState, type ReactNode } from 'react';

import { Modal } from '../../components/Modal.tsx';
import '../../components/Button.css';

export interface LeaderAsk {
  /** Open the dialog for `memberId`. Nothing is sent until its Make leader is pressed. */
  ask: (memberId: string) => void;
  /** The dialog while one is open, else null; the caller renders it anywhere in its tree. */
  sheet: ReactNode;
}

/** `nameOf` names the member in the dialog; `pass` is the one path to the server. */
export function useLeaderAsk(nameOf: (memberId: string) => string | undefined, pass: (memberId: string) => void): LeaderAsk {
  const [target, setTarget] = useState<string | null>(null);
  const close = (): void => setTarget(null);
  const sheet =
    target === null ? null : (
      <Modal
        testId="leader-ask"
        role="alertdialog"
        title="Pass leader"
        onClose={close}
        actions={
          <>
            <button type="button" className="button ct-action" data-testid="leader-ask-no" autoFocus onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="button ct-action ct-action--danger"
              data-testid="leader-ask-yes"
              onClick={() => {
                close();
                pass(target);
              }}
            >
              Make leader
            </button>
          </>
        }
      >
        <p data-testid="leader-ask-sheet">{`Make ${nameOf(target) ?? 'them'} the room leader?`}</p>
      </Modal>
    );
  return { ask: setTarget, sheet };
}
