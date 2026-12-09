/*
 * A titled panel over a dimmed page (the room front's create dialog is one, `../front/RoomFront.tsx`):
 * Escape, its close button and a press on the backdrop close it. With no `onClose` it cannot be put
 * away, only answered: no close button, and Escape and the backdrop do nothing. Its `actions`, when it
 * has any, sit along its foot, the affirmative last (bottom right).
 *
 * It is drawn over the page (`./OverPage.tsx`), never inside the screen that opened it.
 */

import { useEffect, useId, type ReactNode } from 'react';
import { Icon } from '@wolffm/themes';

import { uiLength } from '@hadoku/ui-shell/settings';
import { OverPage } from './OverPage.tsx';
import './Modal.css';

export function Modal({
  title,
  testId,
  onClose,
  children,
  actions,
  wide = false,
  panelClassName = 'ct-surface ct-panel',
  role = 'dialog',
}: {
  title: string;
  testId: string;
  /** Absent: a question that must be answered through its `actions`. */
  onClose?: () => void;
  children?: ReactNode;
  actions?: ReactNode;
  /** A reading panel (long text) rather than a short question: wider than the default. */
  wide?: boolean;
  /** The panel's surface classes, after its own `ct-modal__panel`: a caller with its own paint (the room front's create dialog) passes its own. */
  panelClassName?: string;
  /** `alertdialog`: a question that interrupts (Pass leader), rather than a panel opened to read or fill. */
  role?: 'dialog' | 'alertdialog';
}) {
  const titleId = useId();
  useEffect(() => {
    if (onClose === undefined) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    globalThis.document?.addEventListener('keydown', onKey);
    return () => globalThis.document?.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <OverPage>
      <div
        className="ct-modal"
        data-testid={`${testId}-backdrop`}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) onClose?.();
        }}
      >
        <div className={`ct-modal__panel ${panelClassName}`} data-wide={wide || undefined} data-testid={testId} role={role} aria-modal="true" aria-labelledby={titleId}>
          <div className="ct-modal__head">
            <h3 id={titleId}>{title}</h3>
            {onClose !== undefined && (
              <button type="button" className="ct-modal__close" aria-label="Close" data-testid={`${testId}-close`} onClick={onClose}>
                <Icon name="close" size={uiLength('1rem')} />
              </button>
            )}
          </div>
          {children}
          {actions !== undefined && <div className="ct-modal__actions">{actions}</div>}
        </div>
      </div>
    </OverPage>
  );
}
