/*
 * One ⋯ that opens a modal of acts, each confirmed once before it is sent, and a refusal shown in the
 * same modal. The shape `tableResolve.tsx` has drawn for a table's own tools since wave 107 (the
 * operator, 2026-11-07: *"a popout modal, not awkwardly expand the bracket view inline"*), with the
 * table's score preview and clock tools left out: an act names itself and nothing explains it.
 *
 * `tableResolve.tsx` still draws its own copy of this; moving it onto this hook is the next step and
 * was not taken on a tournament morning, when its testids carry the leader's live table tools.
 */
import { Fragment, useState, type ReactNode } from 'react';

import { Modal } from '@hadoku/game-ui/components/Modal.tsx';
import '@hadoku/game-ui/components/Button.css';
import './confirmMenu.css';

/** One act behind the ⋯: how it is offered, what its confirm says, and what it does. */
export interface ConfirmAct {
  /** Its own half of every testid: `<testId>-<key>`, `-confirm`, `-keep`, `-yes`. */
  key: string;
  /** The menu's line. */
  offer: string;
  /** The confirm's own button. */
  confirm: string;
  /** Drawn in the danger token, for an act that takes something away. */
  danger?: boolean;
  /** Who or what this act is about. Consecutive acts sharing one are drawn under it once. */
  group?: string;
  /** Null once the server has it, else its sentence, which the modal shows. */
  run: () => Promise<string | null>;
}

export interface ConfirmMenu {
  /** The ⋯ itself, or null when nothing is offered. */
  more: ReactNode;
  /** The modal, or null while it is shut. */
  panel: ReactNode;
}

/** The ⋯ and its modal for `acts`. Nothing is drawn at all when `acts` is empty. */
export function useConfirmMenu({ testId, title, acts }: { testId: string; title: string; acts: readonly ConfirmAct[] }): ConfirmMenu {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = acts.find((a) => a.key === confirming) ?? null;
  const shown = open || act !== null || error !== null;
  const close = (): void => {
    setOpen(false);
    setConfirming(null);
    setError(null);
  };
  const more =
    acts.length === 0 ? null : (
      <button
        type="button"
        className="confirm-menu__more"
        data-testid={`${testId}-more`}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={shown}
        onClick={() => setOpen(true)}
      >
        ⋯
      </button>
    );
  const panel =
    acts.length === 0 || !shown ? null : (
      <Modal title={title} testId={`${testId}-tools`} onClose={close}>
        <div className="confirm-menu">
          {act === null && (
            <div className="confirm-menu__acts" role="menu">
              {acts.map((a, i) => (
                <Fragment key={a.key}>
                  {a.group !== undefined && a.group !== acts[i - 1]?.group && (
                    <h3 className="confirm-menu__group" data-testid={`${testId}-group`}>
                      {a.group}
                    </h3>
                  )}
                  <button
                    type="button"
                    className="confirm-menu__act ct-action"
                    role="menuitem"
                    data-testid={`${testId}-${a.key}`}
                    onClick={() => {
                      setOpen(false);
                      setError(null);
                      setConfirming(a.key);
                    }}
                  >
                    <span className="ct-action__label">{a.offer}</span>
                  </button>
                </Fragment>
              ))}
            </div>
          )}
          {act !== null && (
            <div className="confirm-menu__confirm" role="group" aria-label={act.offer} data-testid={`${testId}-${act.key}-confirm`}>
              <button type="button" className="confirm-menu__act ct-action" data-testid={`${testId}-${act.key}-keep`} onClick={() => setConfirming(null)}>
                <span className="ct-action__label">Cancel</span>
              </button>
              <button
                type="button"
                className={`confirm-menu__act ct-action${act.danger === true ? ' ct-action--danger' : ''}`}
                data-testid={`${testId}-${act.key}-yes`}
                onClick={() => {
                  void act.run().then((refused) => {
                    setConfirming(null);
                    setError(refused);
                  });
                }}
              >
                <span className="ct-action__label">{act.confirm}</span>
              </button>
            </div>
          )}
          {error !== null && (
            <p className="ct-error confirm-menu__error" role="alert">
              {error}
            </p>
          )}
        </div>
      </Modal>
    );
  return { more, panel };
}
