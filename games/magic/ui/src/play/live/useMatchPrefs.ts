import { useEffect } from 'react';
import { usePrefs } from '@wolffm/prefs-client/react';
import { motionState, prefersReducedMotion } from '@hadoku/ui-shell/motion';
import { usePublishLiveMatchSettings } from '../../settings/liveMatch.ts';
import type { BoardLayout } from '../arrangement.ts';
import { playsSeat, sendStopPreference, type LiveMatch } from './match.ts';
import { reportClient } from './match-reports.ts';
import { isPacedTransport } from './pace.ts';
import { getPlayPrefsClient, PLAY_PREFS_DEFAULTS } from './prefs.ts';
import { FAST_TEMPO, setGameTempo } from './tempo.ts';

/**
 * The seat's preferences (`./prefs.ts`), applied from the service itself: board layout, Game
 * speed, "Say my mistakes", "Always stack the same cards" and the End step stop. The settings panel only saves
 * (`../../settings/GameSettings.tsx`), and it may be drawn by a host this board never sees, the
 * fleet header's popout, so whatever changes them, this reads the change and applies it.
 * Before the first read, each is its default.
 */
export function useMatchPrefs(match: LiveMatch, acts: boolean, tells: boolean, seated: boolean): { boardLayout: BoardLayout; fastMode: boolean; mistakeBubbles: boolean; autoStack: boolean } {
  const { prefs } = usePrefs(getPlayPrefsClient());
  const boardLayout: BoardLayout = prefs?.boardLayout === 'type-separated' ? 'type-separated' : PLAY_PREFS_DEFAULTS.boardLayout;
  const gameSpeed = prefs?.gameSpeed ?? PLAY_PREFS_DEFAULTS.gameSpeed;
  /** Game speed `instant` is Fast Mode: the pacer lets go and the beats that would hold it are not drawn. */
  const fastMode = gameSpeed === 'instant';
  const mistakeBubbles = prefs?.mistakeBubbles ?? PLAY_PREFS_DEFAULTS.mistakeBubbles;
  const autoStack = prefs?.autoStack ?? PLAY_PREFS_DEFAULTS.autoStack;
  const prefsRead = prefs !== null;
  const endStepStop = prefs?.endStepStop ?? PLAY_PREFS_DEFAULTS.endStepStop;
  const endStepAlways = prefs?.endStepAlways ?? PLAY_PREFS_DEFAULTS.endStepAlways;
  /*
   * Game speed is client-only: nothing about pacing crosses to the server.  `fast` is a tempo every beat and
   * every gap shares (`./tempo.ts`); `instant`, the pacer let go. `match.transport` is
   * `./match.ts`'s own field (read, not written) — `isPacedTransport` narrows it without
   * `match.ts` knowing pacing exists at all.
   */
  useEffect(() => {
    setGameTempo(gameSpeed === 'fast' ? FAST_TEMPO : 1);
    if (isPacedTransport(match.transport)) match.transport.setFast(fastMode);
  }, [match, fastMode, gameSpeed]);
  // Whose acts go out as Forge sends them (`./pace.ts`, "The seat's own acts"): this seat's player, never a watcher's.
  useEffect(() => {
    if (isPacedTransport(match.transport)) match.transport.setSeatPlayer(() => (playsSeat(match) ? match.playerId : null));
  }, [match]);
  usePublishLiveMatchSettings(match, acts);
  // The seat's settings, in the match's log: once they have been read and the seat has joined, and on
  // every change — with the window they are laid out in, so a layout report is read from the log rather
  // than guessed. The server keeps a joined socket's reports only, so one sent before the join's
  // snapshot is lost: prefs that read before the join wait for it.
  useEffect(() => {
    if (!tells || !prefsRead || !seated) return;
    reportClient(match, 'info', { ui: __HADOKU_UI_VERSION__, fastMode, gameSpeed, boardLayout, reducedMotion: prefersReducedMotion(), screenShake: motionState().screenShake, ambientMotion: motionState().ambientMotion, window: `${window.innerWidth}x${window.innerHeight}` });
  }, [match, tells, prefsRead, seated, fastMode, gameSpeed, boardLayout]);
  /*
   * The End step stop is the one preference the server hears of, and it remembers nothing: sent on
   * every change, and on join and resync, since the server's default is off. `match.stats.snapshots` —
   * bumped by every successful `forge:join` /
   * `forge:resync` (`./match-connection.ts`'s `fetchSnapshot`), and not `match.stats` itself, a
   * mutated-in-place object with a stable identity — is the join/resync trigger. `force: true`
   * because the stored value may already equal the client's own initial one while the server still
   * needs telling (`sendStopPreference`'s own doc comment).
   */
  useEffect(() => {
    // `snapshots === 0` is "no join has completed yet" — sending before that
    // would fire on mount, before the socket has so much as connected, and
    // then fire AGAIN the moment the real join lands (`stats.snapshots`
    // 0 → 1), which is a real double-send and not merely a wasted one.
    if (!acts || !prefsRead || match.stats.snapshots === 0) return;
    sendStopPreference(match, endStepStop, true, endStepAlways);
  }, [match, prefsRead, endStepStop, endStepAlways, acts, match.stats.snapshots]);
  return { boardLayout, fastMode, mistakeBubbles, autoStack };
}
