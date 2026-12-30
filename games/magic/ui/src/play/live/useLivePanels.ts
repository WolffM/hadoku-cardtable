import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { usePopOutWindow } from '@hadoku/game-ui/pop-out-window.ts';
import { useDismiss } from '@hadoku/game-ui/popover.ts';
import { useHostDrawsSettings } from '@hadoku/game-ui/settings/Settings.tsx';
import { usePortraitLayout } from '../portrait.ts';
import { reportClient } from './match-reports.ts';
import type { LiveMatch } from './match-types.ts';
import { installDialogMover } from './movable.tsx';
import { fetchOwnDeck, type OwnDeck } from './own-deck.tsx';

/** What the menu's outside press leaves open: its toggle and its items. */
const keepsMenu = (target: Node): boolean => !(target instanceof Element) || target.closest('[data-testid="action-menu"], .live__menu-items') !== null;

/** The panels a seat opens over the board (Concede's confirmation, the log and its window, the portrait menu and chat sheet, its own deck); every floating dialog over the root moves (`./movable.tsx`). */
export function useLivePanels(match: LiveMatch, rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    return root === null ? undefined : installDialogMover(root);
  }, []);
  /*
   * Concede's confirmation is open. Local state, not a `LiveMatch` field: it
   * is this component's own question, nothing on the wire is waiting on it,
   * and a resync must not answer it.
   */
  const [conceding, setConceding] = useState(false);
  /*
   * The logbook is open. Local state and COLLAPSED by default, so its text is not
   * on screen at all times; the cluster's `Log` toggle opens it. It is a preference of the person
   * in the seat, like full control, so nothing on the wire touches it.
   */
  const [logOpen, setLogOpen] = useState(false);
  const logbookId = useId();
  /*
   * The portrait action bar's own menu (Game log, End turn, Full control,
   * Concede, behind one disclosure). Local state, a
   * preference about what is on screen like `logOpen` above, not a `LiveMatch`
   * field. `action-bar.css` only lays this out under `:root[data-layout="portrait"]`
   * (`display: contents` elsewhere), so toggling it on desktop costs nothing —
   * the same four controls just sit where they always have.
   */
  const [menuOpen, setMenuOpen] = useState(false);
  /*
   * The room's chat column, as a portrait sheet: closed by
   * default during a match, opened only from `action-chat`. `action-bar.css`
   * reads this off `document.documentElement`'s `data-chat-sheet` rather than
   * through a prop, because the chat column is rendered by
   * `@wolffm/watchparty-ui`'s `RoomChrome` — an ancestor of this component,
   * not a child it can hand a prop to, and that package exposes no imperative
   * open/close of its own (`RoomChromeProps` in the installed
   * `room-chrome.d.ts`: `collapsible` is the nearest thing, and it only ever
   * turns the "Hide chat" button off, not on). The attribute is the one seam
   * both files can read without one owning the other.
   */
  const [chatOpen, setChatOpen] = useState(false);
  useEffect(() => {
    document.documentElement.dataset.chatSheet = chatOpen ? 'open' : 'closed';
    return () => {
      delete document.documentElement.dataset.chatSheet;
    };
  }, [chatOpen]);
  /*
   * `action-bar.css` hides the fleet header
   * (`.app-header`) in portrait during a match, and that header is the
   * STANDALONE app's only route to Settings (`SettingsGear` itself draws
   * nothing there — `App.tsx` forces `HostDrawsSettingsProvider value`). The
   * watchparty EMBED (`EmbedApp.tsx`) never renders that header at all and
   * already shows its own gear (`SettingsGear`'s ambient context there
   * defaults to false, "no host"), so a second one in the menu would be a
   * genuine duplicate — same `settings-gear` testid, two identical buttons.
   *
   * `useHostDrawsSettings` (`../../settings/Settings.tsx`) is the actual FACT
   * this needs — the same context `SettingsGear` itself reads — rather than a
   * DOM sniff for whatever visible proxy the host's gear happens to be today:
   * true exactly where a host (the fleet header, standalone) is already
   * drawing the gear this file is about to hide. And only in portrait, the
   * one layout that hides the header: on desktop the header's gear is up,
   * and this one would be a second `settings-gear` drawn on the table itself.
   */
  const hostDrawsSettings = useHostDrawsSettings();
  const portrait = usePortraitLayout();
  const menuDrawsSettings = hostDrawsSettings && portrait;
  /*
   * The log and the menu close as every popover does (`useDismiss`): a press anywhere outside the panel
   * and its own toggle, or Escape. The press still goes on to whatever it landed on, and Escape is not
   * consumed, so a prompt or a cast that also wants it still gets it.
   */
  const keepsLog = useCallback(
    (target: Node): boolean => !(target instanceof Element) || target.closest(`#${CSS.escape(logbookId)}, [data-testid="live-log-toggle"]`) !== null,
    [logbookId],
  );
  useDismiss(useCallback(() => setLogOpen(false), []), keepsLog);
  useDismiss(useCallback(() => setMenuOpen(false), []), keepsMenu);
  /*
   * The logbook is scrollable and keeps the newest line in view. The game
   * log's `.game-log__scroll` (`./log/log.css`) is the scroll owner — a bounded flex child with
   * `overflow-y: auto`, since its content can outgrow the box — and this is
   * what puts the bottom of it in view whenever the panel opens or a new line
   * lands while it is already open, and the same for the log's own window.
   * A closed panel is `hidden` and not rendered, so there is nothing to
   * scroll for it.
   */
  const logListRef = useRef<HTMLDivElement>(null);
  /*
   * The log, popped out into a window of its own: the same panel, kept as current as the
   * board's, for as long as the window is open and this board is up. Leaving the match closes it.
   */
  const { win: logWindow, open: openLogWindow } = usePopOutWindow(`cardtable-log-${match.matchId}`, 'popup,width=440,height=760');
  const logWindowListRef = useRef<HTMLDivElement>(null);
  const popOutLog = (): void => void (openLogWindow() !== null && setLogOpen(false));
  useEffect(() => {
    for (const el of [logOpen ? logListRef.current : null, logWindowListRef.current]) if (el !== null) el.scrollTop = el.scrollHeight;
  }, [logOpen, logWindow, match.says.length]);
  const [ownDeck, setOwnDeck] = useState<{ deck: OwnDeck; from: Element } | null>(null);
  const closeOwnDeck = useMemo(() => () => setOwnDeck(null), []);
  // The same function while the list stays open or shut: the board takes it as a prop, and a new one each render
  // would draw the whole board again for every message.
  const deckOpen = ownDeck !== null;
  const toggleOwnDeck = useCallback(
    (from: Element): void => {
      if (deckOpen) {
        setOwnDeck(null);
        return;
      }
      fetchOwnDeck(match.matchId).then(
        (deck) => setOwnDeck(deck === null ? null : { deck, from }),
        (error: unknown) => reportClient(match, 'info', { what: 'own-deck', error: String(error) }),
      );
    },
    [deckOpen, match],
  );
  return { conceding, setConceding, logOpen, setLogOpen, logbookId, menuOpen, setMenuOpen, chatOpen, setChatOpen, portrait, menuDrawsSettings, logListRef, logWindow, logWindowListRef, popOutLog, ownDeck, closeOwnDeck, toggleOwnDeck };
}
