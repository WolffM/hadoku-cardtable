/**
 * What Magic tells game-ui's frame watch (`@hadoku/game-ui/perf/frame-watch.ts`): what the board is
 * doing at a stretch's worst frame, which DOM changes are not the page drawing anything new, and where
 * our own hot paths spent their time (`./work-meter.ts`).
 */
import type { ClientEvent } from '@hadoku/shared';
import type { FrameWatchHost } from '@hadoku/game-ui/perf/frame-watch.ts';

import type { BoardView } from '../board-view.ts';
import { workSpent } from './work-meter.ts';

/** What the board is doing, for a stretch's `board` event: whose turn and where in it, and how much is on the table. */
export function boardFacts(view: BoardView | null): ClientEvent['data'] {
  if (view === null) return { turn: -1 };
  const viewer = view.players.find((p) => p.isViewer);
  const active = view.players.find((p) => p.id === view.activePlayerId);
  return {
    phase: view.phase ?? 'none',
    turn: view.turn,
    whose: active === undefined ? 'nobody' : active.isViewer ? 'yours' : 'theirs',
    mine: viewer?.battlefield.length ?? 0,
    theirs: view.players.reduce((sum, p) => (p.isViewer ? sum : sum + p.battlefield.length), 0),
    hand: viewer?.handCount ?? 0,
    stack: view.stack.length,
    // Triggers drawn as chips before they go on the stack: they cost a paint as much as an item on it.
    waiting: view.pendingTriggers?.length ?? 0,
  };
}

/** A running match clock rewrites its badge every second: never a reason to watch the page's frames. */
export const clockNode = (node: Node): boolean => (node instanceof Element ? node : node.parentElement)?.closest('.match-clock') != null;

/** The watch's seams on every Magic screen: the clock is quiet, and the work meter says where our time went. */
export const FRAME_SEAMS = { quiet: clockNode, work: workSpent } satisfies Pick<FrameWatchHost, 'quiet' | 'work'>;
