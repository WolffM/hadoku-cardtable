/*
 * Portrait's one bottom bar (Mockup 2): the open decision's own buttons in OK's place, with its question as
 * one line; the other seat's turn as one status line; and ⋯, which holds Chat, Menu and the zoom (pinch
 * still zooms). Every control in it is a control drawn nowhere else in portrait. `live.css` leaves it
 * `display: none` outside `:root[data-layout="portrait"]`, so it draws nothing on desktop and costs the
 * table no layout there.
 *
 * The bar owns its ⋯ sheet and the zoom it shows. The menu it opens (`.live__menu-items`) and the chat
 * sheet are the board's: the menu wraps controls the board draws, and the chat sheet's state is read off
 * `<html>` for as long as the board is up, a watcher's board included.
 */
import { useCallback, useEffect, useState } from 'react';

import { useDismiss } from '@hadoku/game-ui/popover.ts';
import { dispatchZoomReset, dispatchZoomStep, ZOOM_EVENT, ZOOM_MAX, ZOOM_MIN, type ZoomEventDetail } from '../portrait.ts';
import { BarAnswer, type BarAnswerProps } from './LiveSheets.tsx';

/** One step of the ⋯ sheet's − and +, as a zoom factor. */
const ZOOM_STEP = 0.2;

/** What keeps the ⋯ sheet open: a press on it, or on its own toggle (whose click toggles it). */
const keepsMore = (target: Node): boolean => !(target instanceof Element) || target.closest('[data-testid="action-more"], .action-bar__sheet') !== null;

export interface ActionBarProps {
  /** The open decision, drawn in the bar instead of its sheet; null when there is none. */
  answer: BarAnswerProps | null;
  /** The other seat's turn, said as one status line; null when it is not theirs to say. */
  waiting: string | null;
  menuOpen: boolean;
  onMenu: () => void;
  chatOpen: boolean;
  onChat: () => void;
}

export function ActionBar({ answer, waiting, menuOpen, onMenu, chatOpen, onChat }: ActionBarProps) {
  // The zoom pill (Settled 4, 7): the board's own zoom, off `portrait.ts`'s `ZOOM_EVENT` (1 = 100%); the pill asks for 1× and steps the same way.
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const onZoom = (event: Event): void => {
      const detail = (event as CustomEvent<Partial<ZoomEventDetail> | null>).detail;
      if (typeof detail?.zoom === 'number' && Number.isFinite(detail.zoom) && detail.zoom > 0) setZoom(detail.zoom);
    };
    window.addEventListener(ZOOM_EVENT, onZoom);
    return () => window.removeEventListener(ZOOM_EVENT, onZoom);
  }, []);
  /** The ⋯ sheet: Chat, Menu and the zoom, folded out of the bar. It closes as the log and the menu do: a press outside it, or Escape. */
  const [moreOpen, setMoreOpen] = useState(false);
  useDismiss(useCallback(() => setMoreOpen(false), []), keepsMore);
  return (
    <div className="action-bar" data-testid="action-bar">
      {answer !== null ? (
        <BarAnswer {...answer} />
      ) : waiting !== null ? (
        <p className="action-bar__status" data-testid="live-waiting-pop" role="status" aria-live="polite">
          <span className="action-bar__dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="action-bar__said">{waiting}</span>
        </p>
      ) : (
        <span className="action-bar__slot" />
      )}
      <button
        type="button"
        className="action-bar__more"
        data-testid="action-more"
        aria-expanded={moreOpen}
        aria-label="More"
        title="More"
        onClick={() => setMoreOpen((open) => !open)}
      >
        ⋯
      </button>
      <div className="action-bar__sheet" data-open={moreOpen ? '' : undefined} data-testid="action-more-sheet">
        <button
          type="button"
          className="action-bar__chat"
          data-testid="action-chat"
          aria-expanded={chatOpen}
          onClick={() => {
            setMoreOpen(false);
            onChat();
          }}
        >
          {/* The unread badge (Settled 7) has no signal to show yet: `@wolffm/watchparty-ui`'s
              `RoomChromeProps` exposes no unread-count callback, only `onLayoutChange` (width,
              collapsed). The slot is here so the element exists and the CSS is written; it reads
              zero until a cross-repo ask gives this a real count. */}
          <span className="action-bar__badge" data-testid="action-chat-badge" hidden />
          <svg className="action-bar__art" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          Chat
        </button>
        <button
          type="button"
          className="action-bar__menu-toggle"
          data-testid="action-menu"
          aria-expanded={menuOpen}
          onClick={() => {
            setMoreOpen(false);
            onMenu();
          }}
        >
          <svg className="action-bar__art" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M3 6h18M3 12h18M3 18h18" />
          </svg>
          Menu
        </button>
        <div className="action-bar__zoom-row">
          <button
            type="button"
            className="action-bar__zoom"
            data-testid="zoom-pill"
            disabled={zoom <= 1}
            title="Zoom — tap to reset to 100%"
            onClick={dispatchZoomReset}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className="action-bar__step" data-testid="zoom-out" aria-label="Zoom out" disabled={zoom <= ZOOM_MIN} onClick={() => dispatchZoomStep(-ZOOM_STEP)}>
            −
          </button>
          <button type="button" className="action-bar__step" data-testid="zoom-in" aria-label="Zoom in" disabled={zoom >= ZOOM_MAX} onClick={() => dispatchZoomStep(ZOOM_STEP)}>
            +
          </button>
        </div>
      </div>
    </div>
  );
}
