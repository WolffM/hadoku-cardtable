/*
 * The gesture layer's test kit: one real board under `installGestures`, for
 * `gestures.test.ts`, `gestures-combat.test.ts` and `gestures-casting.test.ts`.
 * A file calls `useGestureBoard()` once, at its top level, and every case in it
 * then starts on a fresh frame clock and ends with the layer, the inspector,
 * the board, the match and the server taken down.
 *
 * ## The harness
 *
 * `installGestures` is framework-free, so the board under it is drawn by lane
 * A's own `Board` — the markup whose contract this layer reads — mounted into a
 * plain `div` that stands in for lane C's canvas. Nothing here imports
 * `LiveBoard`: the seam is the element and the handle, and that is all this
 * proves it needs.
 *
 * jsdom has no layout, so every `getBoundingClientRect` is zeroes. The arrow's
 * geometry is therefore all 0 and nothing here asserts a coordinate; the
 * box-draw needs boxes, so the cases that sweep one STUB the boxes of the cards
 * they mean and leave every other card at the origin, where no marquee drawn
 * away from it can reach. `e2e/arrow.spec.ts` is where real boxes are measured.
 *
 * The layer a case installs and the count of its changes are read live
 * (`gestures`, `changes`). A case that replaces the layer, mounts the inspector
 * or picks the attack-mark mode says so through a setter, so the shared
 * teardown takes down what is there.
 */

import { afterEach, beforeEach, expect, vi } from 'vitest';
import { stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';
import { resetFrames, setMotionChoices } from '@hadoku/ui-shell/motion';
import { createElement, useSyncExternalStore } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { parseServerFrame, type ServerFrame } from '@hadoku/forge-wire';
import { deltaFrame, phaseDelta } from '../../../../../packages/forge-wire/src/frames.testing.ts';

import { Board } from '../../Board.tsx';
import { boardInteraction, closeMatch, selectPlayer, subscribe, type LiveMatch } from '../match.ts';
import { clickCard } from '../presses.ts';
import { forgetPlacements } from '../stack-registry.ts';
import { connectReplay, deliver, fixtureFrames, startReplayServer, untilMatch, type ReplayServer } from '../replay-server.ts';
import { installGestures } from './index.ts';
import type { GestureHandle } from './types.ts';

let server: ReplayServer | null = null;
let match: LiveMatch | null = null;
export let gestures: GestureHandle | null = null;
/** The touch cases mount the inspector alongside the gesture layer, exactly as `Board.tsx` and `LiveBoard.tsx` do in production — disposed here like `gestures` is. */
let inspectorDispose: (() => void) | null = null;
export let changes = 0;
/** Which way `gestureBoard` keeps the attack marks (`./intent.ts`); a block that runs both sets it. */
let markScan: boolean | undefined;

/** A case that takes the layer down itself, or installs another, hands it to the teardown here. */
export function setGestures(handle: GestureHandle | null): void {
  gestures = handle;
}

/** A case that mounts the inspector hands its dispose to the teardown here. */
export function setInspectorDispose(dispose: (() => void) | null): void {
  inspectorDispose = dispose;
}

/** Which way the next `gestureBoard` keeps the attack marks; the teardown puts it back. */
export function setMarkScan(scan: boolean | undefined): void {
  markScan = scan;
}

/** Registers, for the file that calls it, the timeout and the two hooks every case runs between. */
export function useGestureBoard(): void {
  /*
   * Every case here is a real socket server, a real match and lane A's whole Board in jsdom, and
   * every frame it sends redraws that board: about a third of a second a case on a quiet host, and
   * five to ten times that when the host is loaded, which is when #10 saw 44 of them time out at the
   * 5 s default. Nothing waits on a wall clock (the board's own timers are held where a case needs
   * them, `holdBoardClock`), so the time is all work, and the file gets the budget CI gives every file.
   */
  vi.setConfig({ testTimeout: 30_000 });

  beforeEach(() => {
    resetFrames();
  });

  afterEach(async () => {
    setMotionChoices({});
    markScan = undefined;
    vi.useRealTimers();
    delete (globalThis as { jest?: unknown }).jest;
    gestures?.dispose();
    gestures = null;
    inspectorDispose?.();
    inspectorDispose = null;
    cleanup();
    if (match !== null) closeMatch(match);
    match = null;
    if (server !== null) await server.close();
    server = null;
    document.body.innerHTML = '';
    forgetPlacements();
    vi.restoreAllMocks();
  });
}

/**
 * The board's own clock, held still from here to the end of the test. A second
 * click waits `MARK_WAIT_MS` for Forge's mark on what the first made current
 * (`afterMarked`); here Forge is the test, marking over a real socket once the
 * first click has arrived, and on a loaded host that round trip has outlasted
 * the window. Held, the window closes only when a test moves the clock past it —
 * and so do a float home's `GLIDE_MS` and a park's `PARK_UNANSWERED_MS`.
 * Only `setTimeout` and `clearTimeout` are faked: the sockets took theirs when
 * they were made, so `framesFrom` and `untilClientFrames` still arrive.
 */
export function holdBoardClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // `untilMatch` settles through RTL's `asyncWrapper`, which drains on a `setTimeout(0)` and moves
  // a held clock for it only through Jest's API: lend it vitest's, which it calls for 0 ms.
  (globalThis as { jest?: unknown }).jest = { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) };
}

/**
 * Lane A's board, subscribed to the handle — everything `LiveBoard` puts around
 * it is lane C's and none of it is this layer's business.
 */
function Canvas({ match: m }: { match: LiveMatch }) {
  useSyncExternalStore(
    (listener) => subscribe(m, listener),
    () => m.revision,
  );
  if (m.view === null) return null;
  const offered = boardInteraction(m);
  return createElement(Board, {
    view: m.view,
    interaction: {
      ...offered,
      onSelectCard: (cardId: number) => clickCard(m, cardId),
      onSelectPlayer: (playerId: number) => selectPlayer(m, playerId),
    },
  });
}

export async function gestureBoard(playerId = 0) {
  changes = 0;
  const s = (server = await startReplayServer({ playerId }));
  const m = (match = connectReplay(s));
  const canvas = document.createElement('div');
  canvas.className = 'live';
  document.body.append(canvas);
  await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
  // Delivery first, then what the delivery draws. Mounted only now, so the board renders the game
  // once rather than once per frame: those 27 renders were three quarters of this setup, which 44 of
  // this file's cases timed out inside on a loaded host.
  await deliver(s, m, fixtureFrames());
  render(createElement(Canvas, { match: m }), { container: canvas });
  await waitFor(() => expect(canvas.querySelector('[data-board-overlay]')).not.toBeNull());
  gestures = installGestures({
    canvas,
    match: m,
    markScan,
    onChange: () => {
      changes += 1;
    },
  });
  return { s, m, canvas };
}

export const notify = (raw: unknown[]): ServerFrame[] => raw.map((r) => parseServerFrame(r));

/** The Game object's wire key: `(_type << 28) | _id`, and `DELTA_TYPE.game` is 3. */
export const GAME_KEY = String((3 << 28) | 1);

let seq = 27;

export const attackingDelta = (ids: number[]): ServerFrame =>
  parseServerFrame(deltaFrame(++seq, Object.fromEntries(ids.map((id) => [String(id), { _type: 0, _id: id, Attacking: { t: 'bool', v: true } }]))));

/**
 * What actually left this client, as `[method, id]` pairs — the whole point of these tests — read
 * once everything `m` has sent so far has reached the server (`framesFrom`). The client sends only
 * from an event a test fires or a frame it applies, both synchronous, so "nothing sent" read here
 * is the claim itself, not a hope that the socket hop was quicker than a sleep.
 */
export const sent = async (s: ReplayServer, m: LiveMatch): Promise<unknown[]> =>
  (await s.framesFrom(m)).map((f) => {
    if (!f.ok || f.value.kind !== 'act') return f;
    const act = f.value;
    if (act.method === 'selectCard') return ['selectCard', act.card.id];
    if (act.method === 'selectPlayer') return ['selectPlayer', act.player.id];
    return [act.method];
  });

export const cardEl = (c: HTMLElement, id: number) => c.querySelector<HTMLElement>(`[data-board-card="${id}"]`)!;
export const faceEl = (c: HTMLElement, id: number) => c.querySelector<HTMLElement>(`[data-player-face][data-player-id="${id}"]`)!;
export const overlayOf = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-board-overlay]')!;

/** Press on `from`, move over `over`, release there. Past the slop, so it is a drag. */
export function drag(from: HTMLElement, over: HTMLElement): void {
  fireEvent.pointerDown(from, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(over, { clientX: 200, clientY: 140 });
  fireEvent.pointerUp(over, { clientX: 200, clientY: 140 });
}

/** jsdom has no layout: give this element the box the case needs. */
export function boxAt(el: Element, left: number, top: number, width = 40, height = 56): void {
  stubBox(el, { left, top, width, height });
}

export const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
export const mineOf = (m: LiveMatch) => m.view!.players.find((p) => p.isViewer)!;
export const theirsOf = (m: LiveMatch) => m.view!.players.find((p) => !p.isViewer)!;

/**
 * The phase comes off the STATE CHANNEL (`GameView.Phase` / `PlayerTurn`), which
 * is why these cases send a synthetic `applyDelta` rather than a sentence: the
 * board never reads Forge's prose, and the phase is a structured fact on the
 * wire.
 */
export async function declaringAttackersBoard() {
  const ctx = await gestureBoard();
  const me = mineOf(ctx.m);
  ctx.s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_ATTACKERS', me.id)));
  await untilMatch(ctx.m, () => expect(ctx.m.view!.phase).toBe('COMBAT_DECLARE_ATTACKERS'));
  expect(ctx.m.view!.activePlayerId).toBe(me.id);
  return ctx;
}

/**
 * `Type` crosses as a `cardtype` tag (`wire.ts`): sup/core/sub joined by
 * `adapter.ts`'s `typeLineOf`. Retyping one of the opponent's existing
 * battlefield cards is how this file gives itself a planeswalker to attack —
 * the fixture's real capture has none, and `attackDefenders` (`match.ts`) goes
 * off the CURRENT type line, exactly as a Magus-of-the-Moon-style effect
 * would. `cardStateKeyOf` is the CardState delta key (`cardId*16 + 0`, the
 * same ordinal-0 assumption `adapter.test.ts`'s `renameCard` makes for this
 * fixture).
 */
const cardStateKeyOf = (id: number) => String((4 << 28) | (id * 16));
export const retypeDelta = (id: number, core: string[], sub: string[] = []): ServerFrame =>
  parseServerFrame(deltaFrame(++seq, {
    [cardStateKeyOf(id)]: { _type: 4, _id: id * 16, Type: { t: 'cardtype', sup: [], core, sub, all: false, exc: [] } },
  }));
