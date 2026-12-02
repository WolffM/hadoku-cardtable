// @vitest-environment jsdom
/*
 * The pointer layer, against a real server replaying a real game.
 *
 * **Every assertion here is about WHAT WENT ON THE WIRE** — the frames that
 * left through `selectCard` / `selectPlayer` and reached the replay server —
 * and never about what was drawn. The arrow, the marquee and the intent mark do
 * have cases of their own, and they are about existence, snapping and the ONE
 * thing they must not claim (Forge's tapped state), because a picture is not a
 * proof that the right thing happened.
 *
 * ## What is re-homed, and from where
 *
 * The first block is wave 20's `describe('dragging a card, and the targeter
 * arrow')` from `../LiveBoard.test.ts`, moved with the gesture code it covers.
 * The behaviours it pins are the ones the module header of `../LiveBoard.tsx`
 * documented: the slop, the snap, stack items staying click-only, a drop on
 * nothing legal sending nothing, and no click suppression. The blocks after it
 * are wave 24 §B's four items.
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
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFrames } from '@hadoku/ui-shell/motion';
import { createElement, useSyncExternalStore } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { parseServerFrame, type OfferedAbility, type ServerFrame } from '@hadoku/forge-wire';

import { Board } from '../../Board.tsx';
// The namespace, alongside the named `Board` import above, purely so R9's
// tests can `vi.spyOn` the two placement functions `cast.ts`/`install.ts`
// call across the lane boundary (`b.md`) without reaching into lane B's own
// `PENDING_PLACEMENTS` or its hit-testing — this file's job is "did G call
// the seam right", never "did B's geometry answer right".
import * as BoardModule from '../../Board.tsx';
import * as CastModule from './cast.ts';
import {
  answerAsk,
  attackAssignment,
  boardInteraction,
  clickCard,
  closeMatch,
  combatAimer,
  declaringBlockers,
  MARK_WAIT_MS,
  selectCard,
  selectPlayer,
  socketIoMatchTransport,
  startMatch,
  subscribe,
  type LiveMatch,
} from '../match.ts';
import { forgetPlacements, onSpellMoved } from '../placed.ts';
import { fixtureFrames, startReplayServer, untilMatch, type ReplayServer } from '../replay-server.ts';
import { needsTarget } from './cast.ts';
import { GLIDE_MS } from '../../motion.ts';
import { TAPPED_PENDING_ATTR, UNTAPPED_PENDING_ATTR } from './commit.ts';
import { TIP_INSET } from './arrow.ts';
import { installGestures } from './index.ts';
import { MATCH_EVENTS } from '../transport.ts';
import { PARK_UNANSWERED_MS } from './install.ts';
import { RAMMING_ATTR } from '../ram.ts';
import { heldManaPress, releaseHeldPress } from '../mana-press.ts';
import type { GestureHandle } from './types.ts';
import { LONG_PRESS_MS, mountInspector } from '../../inspect/index.ts';

/*
 * Every case here is a real socket server, a real match and lane A's whole Board in jsdom, and
 * every frame it sends redraws that board: about a third of a second a case on a quiet host, and
 * five to ten times that when the host is loaded, which is when #10 saw 44 of them time out at the
 * 5 s default. Nothing waits on a wall clock (the board's own timers are held where a case needs
 * them, `holdBoardClock`), so the time is all work, and the file gets the budget CI gives every file.
 */
vi.setConfig({ testTimeout: 30_000 });

let server: ReplayServer | null = null;
let match: LiveMatch | null = null;
let gestures: GestureHandle | null = null;
/** Wave 89 §D's touch cases mount the inspector alongside the gesture layer, exactly as `Board.tsx` and `LiveBoard.tsx` do in production — disposed here like `gestures` is. */
let inspectorDispose: (() => void) | null = null;

beforeEach(() => {
  resetFrames();
});

afterEach(async () => {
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
function holdBoardClock(): void {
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

let changes = 0;
/** Which way `gestureBoard` keeps the attack marks (`./intent.ts`); a block that runs both sets it. */
let markScan: boolean | undefined;

async function gestureBoard(playerId = 0) {
  changes = 0;
  const s = (server = await startReplayServer({ playerId }));
  const m = (match = startMatch({
    matchId: s.matchId,
    transport: socketIoMatchTransport({ url: s.url, path: '/socket.io/', transports: ['websocket'] }),
  }));
  const canvas = document.createElement('div');
  canvas.className = 'live';
  document.body.append(canvas);
  await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
  const frames = fixtureFrames();
  for (const f of frames) s.send(f);
  // Delivery first, on the counter that says so, then what the delivery draws. Mounted only now,
  // so the board renders the game once rather than once per frame: those 27 renders were three
  // quarters of this setup, which 44 of this file's cases timed out inside on a loaded host (#10).
  await untilMatch(m, () => expect(m.stats.applied).toBe(frames.length));
  render(createElement(Canvas, { match: m }), { container: canvas });
  await waitFor(() => expect(canvas.querySelector('[data-board-overlay]')).not.toBeNull());
  gestures = installGestures({
    canvas,
    match: m,
    reducedMotion: () => true,
    markScan,
    onChange: () => {
      changes += 1;
    },
  });
  return { s, m, canvas };
}

const notify = (raw: unknown[]): ServerFrame[] => raw.map((r) => parseServerFrame(r));

/** Send `frames` and wait until the client has applied every one — and so sent whatever they make it send. */
async function deliver(s: ReplayServer, m: LiveMatch, frames: readonly ServerFrame[]): Promise<void> {
  const target = m.stats.applied + frames.length;
  for (const f of frames) s.send(f);
  await untilMatch(m, () => expect(m.stats.applied).toBeGreaterThanOrEqual(target));
}

const prompt = (message: string) =>
  parseServerFrame({ kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message, card: null });
/** A prompt that names the ability it is about — what `InputPayMana` announces itself with. */
const promptFor = (message: string, cardId: number) =>
  parseServerFrame({
    kind: 'notify',
    method: 'showPromptMessage',
    player: { kind: 'player', id: 0 },
    message,
    card: { kind: 'card', id: cardId },
  });
/** `InputPayMana`'s bar: `lblAuto` in button 1. `enable1` is the auto-pay offer, not the input. */
const autoBar = (enable1: boolean) =>
  parseServerFrame({
    kind: 'notify',
    method: 'updateButtons',
    owner: { kind: 'player', id: 0 },
    label1: 'Auto',
    label2: 'Cancel',
    enable1,
    enable2: true,
    focus1: enable1,
  });
/** Any other input's bar — a priority window's. */
const okBar = () =>
  parseServerFrame({
    kind: 'notify',
    method: 'updateButtons',
    owner: { kind: 'player', id: 0 },
    label1: 'OK',
    label2: 'Cancel',
    enable1: true,
    enable2: true,
    focus1: true,
  });
/**
 * `InputAttack`'s own bar — button 2 reads `Alpha Strike` before anything is
 * declared, `Call Back` once something is (`match.ts`'s `CALL_BACK_LABEL`).
 * The one bar shape that makes a defender (card or player) a drop target.
 */
const attackBar = (declared = false) =>
  parseServerFrame({
    kind: 'notify',
    method: 'updateButtons',
    owner: { kind: 'player', id: 0 },
    label1: 'OK',
    label2: declared ? 'Call Back' : 'Alpha Strike',
    enable1: true,
    enable2: true,
    focus1: true,
  });
const actionable = (ids: number[]) =>
  parseServerFrame({ kind: 'notify', method: 'setWeaklySelectable', cards: ids.map((id) => ({ kind: 'card', id })) });
const selectables = (ids: number[], min: number, max: number) =>
  parseServerFrame({ kind: 'notify', method: 'setSelectables', cards: ids.map((id) => ({ kind: 'card', id })), min, max });
const highlight = (ids: number[], on: boolean) =>
  parseServerFrame({
    kind: 'notify',
    method: 'setHighlighted',
    entities: ids.map((id) => ({ kind: 'card', id })),
    on,
  });
const highlightPlayers = (ids: number[], on: boolean) =>
  parseServerFrame({
    kind: 'notify',
    method: 'setHighlighted',
    entities: ids.map((id) => ({ kind: 'player', id })),
    on,
  });

/** The Game object's wire key: `(_type << 28) | _id`, and `DELTA_TYPE.game` is 3. */
const GAME_KEY = String((3 << 28) | 1);

let seq = 27;

/** One synthetic state delta. The state channel carries the phase; no prose is read. */
function stateDelta(objectDeltas: Record<string, unknown>): ServerFrame {
  seq += 1;
  return parseServerFrame({
    kind: 'notify',
    method: 'applyDelta',
    payload: {
      packet: { seq, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas, events: [] },
    },
  });
}

const phaseDelta = (phase: string, playerTurn: number): ServerFrame =>
  stateDelta({
    [GAME_KEY]: {
      _type: 3,
      _id: 1,
      Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: phase },
      PlayerTurn: { t: 'int', v: playerTurn },
    },
  });

const attackingDelta = (ids: number[]): ServerFrame =>
  stateDelta(Object.fromEntries(ids.map((id) => [String(id), { _type: 0, _id: id, Attacking: { t: 'bool', v: true } }])));

/** A spell on the stack, as a brand-new StackItem naming its card. */
function stackItem(stackId: number, sourceCardId: number, ability = false): ServerFrame {
  seq += 1;
  return parseServerFrame({
    kind: 'notify',
    method: 'applyDelta',
    payload: {
      packet: {
        seq,
        checksum: 0,
        checksumProperties: [],
        newObjects: {
          [String((2 << 28) | stackId)]: { _type: 2, _id: stackId, SourceCard: { t: 'int', v: sourceCardId }, Ability: { t: 'bool', v: ability } },
        },
        objectDeltas: {},
        events: [],
      },
    },
  });
}

/** The game's stack, top first, as Forge now holds it. */
const stackIs = (stackIds: number[]): ServerFrame => stateDelta({ [GAME_KEY]: { _type: 3, _id: 1, Stack: { t: 'list', v: stackIds.map((id) => ({ t: 'int', v: id })) } } });

/** The viewer's hand as Forge now holds it — a card being cast leaves it the moment the cast goes out. */
const handDelta = (ids: number[]): ServerFrame =>
  stateDelta({
    [String((1 << 28) | 0)]: { _type: 1, _id: 0, Hand: { t: 'list', v: ids.map((id) => ({ t: 'int', v: id })) } },
  });

/**
 * What actually left this client, as `[method, id]` pairs — the whole point of these tests — read
 * once everything `m` has sent so far has reached the server (`framesFrom`). The client sends only
 * from an event a test fires or a frame it applies, both synchronous, so "nothing sent" read here
 * is the claim itself, not a hope that the socket hop was quicker than a sleep.
 */
const sent = async (s: ReplayServer, m: LiveMatch): Promise<unknown[]> =>
  (await s.framesFrom(m)).map((f) => {
    if (!f.ok || f.value.kind !== 'act') return f;
    const act = f.value;
    if (act.method === 'selectCard') return ['selectCard', act.card.id];
    if (act.method === 'selectPlayer') return ['selectPlayer', act.player.id];
    return [act.method];
  });

const cardEl = (c: HTMLElement, id: number) => c.querySelector<HTMLElement>(`[data-board-card="${id}"]`)!;
const faceEl = (c: HTMLElement, id: number) => c.querySelector<HTMLElement>(`[data-player-face][data-player-id="${id}"]`)!;
const overlayOf = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-board-overlay]')!;

/** Press on `from`, move over `over`, release there. Past the slop, so it is a drag. */
function drag(from: HTMLElement, over: HTMLElement): void {
  fireEvent.pointerDown(from, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(over, { clientX: 200, clientY: 140 });
  fireEvent.pointerUp(over, { clientX: 200, clientY: 140 });
}

/** jsdom has no layout: give this element the box the case needs. */
function boxAt(el: Element, left: number, top: number, w = 40, h = 56): void {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({ left, top, right: left + w, bottom: top + h, width: w, height: h, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const mineOf = (m: LiveMatch) => m.view!.players.find((p) => p.isViewer)!;
const theirsOf = (m: LiveMatch) => m.view!.players.find((p) => !p.isViewer)!;

describe('needsTarget — which cards need a target', () => {
  it('Instant, Sorcery, and an Aura subtype do', () => {
    expect(needsTarget('Instant')).toBe(true);
    expect(needsTarget('Sorcery')).toBe(true);
    expect(needsTarget('Enchantment — Aura')).toBe(true);
    expect(needsTarget('Tribal Sorcery — Goblin')).toBe(true);
  });
  it('everything else does not, including a null type line', () => {
    expect(needsTarget('Creature — Bear')).toBe(false);
    expect(needsTarget('Basic Land — Mountain')).toBe(false);
    expect(needsTarget('Artifact')).toBe(false);
    expect(needsTarget('Enchantment')).toBe(false);
    expect(needsTarget('Planeswalker — Jace')).toBe(false);
    expect(needsTarget(null)).toBe(false);
  });
});

/* ── wave 20, re-homed from ../LiveBoard.test.ts ──────────────────────── */

describe('dragging a card, and the targeter arrow', () => {
  it('a drag from a card Forge offered onto the opponent’s seat sends selectCard then selectPlayer', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [source, other] = [mine[0]!, mine[1]!];
    // A selection Forge wants TWO of, so the source is sent as well as the drop.
    for (const f of notify([prompt('Choose two'), selectables([source, other], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    drag(cardEl(canvas, source), faceEl(canvas, 1));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', source],
      ['selectPlayer', 1],
    ]);
  });

  it('a drag from one offered card onto another sends both, in order', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [source, target] = [mine[0]!, mine[1]!];
    for (const f of notify([prompt('Choose two'), selectables([source, target], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    drag(cardEl(canvas, source), cardEl(canvas, target));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', source],
      ['selectCard', target],
    ]);
  });

  it('Forge wants ONE thing: the drop is what the player pointed at, and it is the only frame sent', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [source, target] = [mine[0]!, mine[1]!];
    for (const f of notify([prompt('Choose a target'), selectables([source, target], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables!.max).toBe(1));

    drag(cardEl(canvas, source), cardEl(canvas, target));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', target]]);
  });

  it('a drag of a card Forge did not offer does nothing and says nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose a target'), selectables([mine[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    // The opponent's card is not offered — dragged to the stack (the one zone
    // no seat owns) or off the board entirely, it sends nothing.
    const stack = canvas.querySelector<HTMLElement>('[data-zone="stack"]')!;
    drag(cardEl(canvas, theirs[0]!), stack);
    drag(cardEl(canvas, theirs[0]!), document.body);
    expect(m.lastError).toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);

    // Proven against a barrier: the next legitimate act must be the FIRST
    // frame the server sees, so a refused drag cannot be hiding behind a wire.
    fireEvent.click(cardEl(canvas, mine[0]!).querySelector('button')!);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);
  });

  it('inside a selection, an offered card dropped where nothing is offered is used — a spell drags out of its own target ask', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose a target'), selectables([mine[0]!, mine[1]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    drag(cardEl(canvas, mine[0]!), cardEl(canvas, theirs[0]!));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);

    // And a drop outside every zone still does nothing and says nothing.
    drag(cardEl(canvas, mine[1]!), document.body);
    expect(await s.framesFrom(m)).toHaveLength(1);
  });

  /*
   * Wave 20's zone drop, and it is asserted from the HAND.
   *
   * *"Dragging a land onto the table is #6's whole point"* — and #6 is a card in
   * hand. No hand card is ever `Board.tsx`'s own arrangement, because dragging
   * one out of hand is how it is played — so every hand card is this layer's,
   * which the `data-arrange-card` assertion below pins from this side. The battlefield
   * side of the partition has its own case further down.
   */
  it('outside a selection, a hand card dropped on the table is the one frame a click sends — and it is not sent twice', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    expect(hand.length).toBeGreaterThan(0);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    expect(cardEl(canvas, hand[0]!).hasAttribute('data-arrange-card')).toBe(false);

    // R7: a hand card only casts by crossing into the VIEWER'S OWN
    // battlefield (`./cast.ts`'s `overOwnBattlefield`) — dropping it on the
    // opponent's would not be "playing it" either, so `[data-owner="you"]`
    // is load-bearing here, not incidental.
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    drag(cardEl(canvas, hand[0]!), zone);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
  });

  it('a press that does not move is still a click, and sends exactly once', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    const face = cardEl(canvas, mine[0]!).querySelector<HTMLButtonElement>('button')!;
    fireEvent.pointerDown(face, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(face, { clientX: 12, clientY: 11 });
    fireEvent.pointerUp(face, { clientX: 12, clientY: 11 });
    fireEvent.click(face, { detail: 1 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);
  });

  /**
   * §E.2. The operator, 2026-09-27: dragging on the table highlighted the words
   * the pointer crossed. A press this layer CLAIMS refuses the browser's default
   * from the press itself, because `./gestures.css`'s `user-select: none` is
   * written only once the press has passed the slop and the selection has begun
   * by then.
   *
   * It is deliberately NOT done on a press the arrangement owns: cancelling
   * `pointerdown` is also how the native HTML5 drag is cancelled, and that press
   * IS a native drag. The card carries a static `user-select: none` instead
   * (`../../board.css`), which is what covers it.
   */
  it('refuses the browser’s default on a press it claims, and never on the arrangement’s', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const hand = mineOf(m).hand!.map((c) => c.id);
    /*
     * A hand card, Forge-offered or not, is this layer's OWN press now — the
     * hand reorder — never the arrangement's: `CardOnBoard` never makes ANY
     * hand card arrangeable, so there is only this layer's own claim. Right-click lets the lift go
     * with nothing sent, so the dangling press does not reach the next
     * assertion.
     */
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const arrangeable = cardEl(canvas, hand.at(-1)!);
    expect(arrangeable.hasAttribute('data-arrange-card'), 'never the arrangement’s to begin with').toBe(false);
    expect(
      fireEvent.pointerDown(arrangeable, { button: 0, clientX: 10, clientY: 10 }),
      'the hand reorder claims the press',
    ).toBe(false);
    fireEvent.pointerUp(arrangeable, { clientX: 10, clientY: 10 });
    fireEvent.pointerDown(arrangeable, { button: 2, clientX: 10, clientY: 10 });
    expect(await s.framesFrom(m), 'the cancelled lift sent nothing').toHaveLength(0);

    // And Forge ASKING about a permanent: this layer claims that press, so the
    // browser's default — a text selection — is refused at the press itself.
    for (const f of notify([prompt('Choose a target'), selectables([mine[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(
      fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 }),
      'a claimed press selects no text',
    ).toBe(false);
    fireEvent.pointerUp(cardEl(canvas, mine[0]!), { clientX: 10, clientY: 10 });
    // A press that never moved is a click, not a drag, so neither sent anything.
    expect(await s.framesFrom(m), 'and neither press sent anything').toHaveLength(0);
  });

  it('the arrow is drawn into lane A’s overlay and snaps to the legal target under the pointer', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose a target'), selectables([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull();
    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    // Over nothing in particular: the arrow follows the pointer, unsnapped.
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 120, clientY: 90 });
    const arrow = await waitFor(() => overlay.querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.source).toBe(String(mine[0]));
    expect(arrow.dataset.mode).toBe('drag');
    expect(arrow.dataset.target).toBeUndefined();
    expect(arrow.dataset.snapped).toBeUndefined();
    expect(arrow.querySelector('path')).not.toBeNull();
    expect(arrow.querySelector('polygon')).not.toBeNull();

    // Over a card Forge DID offer: it snaps.
    fireEvent.pointerMove(cardEl(canvas, mine[1]!), { clientX: 200, clientY: 140 });
    await waitFor(() =>
      expect(overlay.querySelector<SVGElement>('[data-testid="targeter"]')!.dataset.target).toBe(`card:${mine[1]}`),
    );
    expect(overlay.querySelector<SVGElement>('[data-testid="targeter"]')!.dataset.snapped).toBe('true');

    fireEvent.pointerUp(cardEl(canvas, mine[1]!), { clientX: 200, clientY: 140 });
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull());
    expect(await sent(s, m)).toEqual([
      ['selectCard', mine[0]!],
      ['selectCard', mine[1]!],
    ]);
    // The seam told lane C its picture changed, rather than leaving it to poll.
    expect(changes).toBeGreaterThan(0);
  });

  it('Q11 — the head lands just inside the nearest of the card’s eight edge points to the tail, never its centre', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose a target'), selectables([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    boxAt(overlay, 0, 0, 800, 600);
    boxAt(cardEl(canvas, mine[0]!), 0, 0); // tail: centre (20, 28)

    const tipAfterMovingOver = async (left: number, top: number): Promise<{ x: number; y: number }> => {
      boxAt(cardEl(canvas, mine[1]!), left, top);
      fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(cardEl(canvas, mine[1]!), { clientX: left + 20, clientY: top + 28 });
      const shaft = await waitFor(() => {
        const found = overlay.querySelector('[data-testid="targeter"] path');
        expect(found?.getAttribute('d')).not.toBeNull();
        return found!;
      });
      // `M x1 y1 Q cx cy x2 y2`: the tip is the last pair.
      const [x2, y2] = shaft.getAttribute('d')!.trim().split(/\s+/).slice(-2).map(Number) as [number, number];
      const tip = { x: x2, y: y2 };
      fireEvent.pointerCancel(window);
      return tip;
    };

    // The card is 40 × 56; its tip lands `TIP_INSET` of the way from the edge point to its centre.
    const into = (x: number, y: number, left: number, top: number) => ({ x: x + (left + 20 - x) * TIP_INSET, y: y + (top + 28 - y) * TIP_INSET });
    // Target to the upper-left of nothing: far to the right and below — the
    // nearest point to a tail at (20, 28) is the top-left CORNER.
    expect(await tipAfterMovingOver(300, 100)).toEqual(into(300, 100, 300, 100));
    // Directly below the tail: the nearest point is the top MIDPOINT.
    expect(await tipAfterMovingOver(0, 300)).toEqual(into(20, 300, 0, 300));
    // Never the centre, in either case.
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('with no overlay root the arrow is not drawn, and the drag still sends', async () => {
    const { s, m, canvas } = await gestureBoard();
    // Lane A owns the overlay; a board drawn without one must still be
    // playable, so take it away and drive the same gesture.
    canvas.querySelector('[data-board-overlay]')?.remove();
    expect(canvas.querySelector('[data-board-overlay]')).toBeNull();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose two'), selectables([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(cardEl(canvas, mine[1]!), { clientX: 200, clientY: 140 });
    expect(document.querySelector('[data-testid="targeter"]')).toBeNull();
    fireEvent.pointerUp(cardEl(canvas, mine[1]!), { clientX: 200, clientY: 140 });
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', mine[0]!],
      ['selectCard', mine[1]!],
    ]);
  });

  it('a pointing gesture inside a selection needs no source: the drop alone is sent', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    // Forge offers only the opponent's creature — nothing of the viewer's to
    // drag from, which is the ordinary shape of a targeting input.
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    const stack = canvas.querySelector<HTMLElement>('[data-zone="stack"]') ?? canvas.querySelector<HTMLElement>('.board')!;
    fireEvent.pointerDown(stack, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
    fireEvent.pointerUp(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectPlayer', 1]]);
  });

  // The operator, 2026-10-04: "the arrow for 'graps of darkness' should not snap to player
  // avatars. player is not a valid target for that spell." The bridge now names the players a
  // selection accepts; a face it did not name takes no arrow and no release.
  describe('a selection that names its players', () => {
    const withPlayers = (cards: number[], players: number[]) =>
      parseServerFrame({
        kind: 'notify',
        method: 'setSelectables',
        cards: cards.map((id) => ({ kind: 'card', id })),
        min: 1,
        max: 1,
        players: players.map((id) => ({ kind: 'player', id })),
      });

    async function pointAtFace(players: number[]) {
      const { s, m, canvas } = await gestureBoard();
      const theirs = theirsOf(m).battlefield.map((c) => c.id);
      for (const f of notify([prompt('Choose a target')])) s.send(f);
      s.send(withPlayers([theirs[0]!], players));
      await untilMatch(m, () => expect(m.selectables).not.toBeNull());
      const stack = canvas.querySelector<HTMLElement>('[data-zone="stack"]') ?? canvas.querySelector<HTMLElement>('.board')!;
      fireEvent.pointerDown(stack, { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
      fireEvent.pointerUp(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
      return { s, m };
    }

    it('no player named (Doom Blade, Grasp of Darkness): a release on a face sends nothing', async () => {
      const { s, m } = await pointAtFace([]);
      expect(await sent(s, m)).toEqual([]);
    });

    it('the player named: a release on that face answers it', async () => {
      const { s, m } = await pointAtFace([1]);
      expect(await sent(s, m)).toEqual([['selectPlayer', 1]]);
    });
  });

  // The operator, 2026-10-04: "right-click shouldn't bring up the chrome context menu on the board."
  it('a right-click on the board never opens the browser menu, with or without a gesture', async () => {
    const { s, m, canvas } = await gestureBoard();
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    canvas.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a pointercancel drops the gesture: the arrow goes and nothing is sent', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose two'), selectables([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(cardEl(canvas, mine[1]!), { clientX: 200, clientY: 140 });
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).not.toBeNull());
    // `e2e/arrow.spec.ts` cancels exactly this way, on `window`.
    fireEvent.pointerCancel(window, {});
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull());
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('dispose takes the layer away: no arrow, no marks, and a drag sends nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose two'), selectables([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    gestures!.dispose();
    gestures = null;

    drag(cardEl(canvas, mine[0]!), cardEl(canvas, mine[1]!));
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(canvas.querySelector('[data-testid="targeter"]')).toBeNull();
    expect(canvas.querySelector('[data-attack-intent]')).toBeNull();
  });
});

/* ── the partition with lane A's arrange gesture ─────────────────────── */

/**
 * Lane A's §A.1 arrange gesture and this layer both start on a press. The
 * partition, checked here from both sides:
 *
 *  - a card `boardInteraction` OFFERED is this layer's, arrangeable or not;
 *  - anything carrying `data-arrange-card` is lane A's, and this layer starts
 *    no gesture on it and sends nothing on release;
 *  - empty table space is unchanged — both the box-draw and the source-less
 *    pointing gesture still start there.
 *
 * `data-arrange-card` is set by hand in these cases rather than waited for, so
 * the partition is pinned whatever `CardOnBoard`'s own rule draws. A press this
 * layer claims is cancelled, and `useArrangeDrag` skips a cancelled press.
 */
describe('the press is partitioned with lane A’s arrange gesture', () => {
  it('declaring blockers, the offered creature is THIS layer’s though it stays arrangeable — the press is claimed', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const blocker = mineOf(m).battlefield[0]!.id;
    s.send(phaseDelta('COMBAT_DECLARE_BLOCKERS', theirsOf(m).id));
    s.send(attackingDelta([theirs[0]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([prompt('Select a blocker'), actionable([blocker]), highlight([theirs[0]!], true)])) s.send(f);
    await untilMatch(m, () => expect(m.highlighted!.size).toBe(1));
    // Forge publishes NO selection in combat declaration, so lane A's rule
    // (`!selectionOpen`) leaves the blocker arrangeable. This layer must still win.
    cardEl(canvas, blocker).setAttribute('data-arrange-card', 'creatures');
    expect(boardInteraction(m).selectionOpen).toBe(false);

    expect(fireEvent.pointerDown(cardEl(canvas, blocker), { button: 0, clientX: 10, clientY: 10 }), 'claimed').toBe(false);
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 200, clientY: 140 });
    fireEvent.pointerUp(cardEl(canvas, theirs[0]!), { clientX: 200, clientY: 140 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', blocker]]);
  });

  it('outside combat declaration, arranging wins even on a card Forge offered — and a CLICK still plays it', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!, mine[1]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(2));
    // At priority Forge's ACTIONABLE set names most of the viewer's own
    // permanents — "you could", not "I am asking" — and lane A keeps those
    // arrangeable. Claiming the press is what turned `e2e/table-fit.spec.ts` red.
    expect(cardEl(canvas, mine[0]!).hasAttribute('data-arrange-card')).toBe(true);

    // Nothing claimed: the press is not cancelled, so the arrangement keeps it.
    expect(fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 })).toBe(true);
    fireEvent.pointerMove(cardEl(canvas, mine[1]!), { clientX: 200, clientY: 140 });
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')).toBeNull();
    fireEvent.pointerUp(cardEl(canvas, mine[1]!), { clientX: 200, clientY: 140 });
    expect(await s.framesFrom(m)).toHaveLength(0);

    // The affordance is not lost, only the drag: the card's own face still plays it.
    fireEvent.click(cardEl(canvas, mine[0]!).querySelector('button')!);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);
  });

  it('a NON-offered arrangeable card starts no gesture and sends nothing on release', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    // A selection is open and names only the OPPONENT's creature, so the
    // viewer's own battlefield is all un-offered — and all arrangeable.
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    for (const id of mine) cardEl(canvas, id).setAttribute('data-arrange-card', 'creatures');
    expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(false);

    // THE SAFETY CONTROL. Without the guard this press starts the source-less
    // pointing gesture, the release lands on Forge's one legal target, and one
    // press both rearranges the battlefield and sends `selectCard`.
    drag(cardEl(canvas, mine[0]!), cardEl(canvas, theirs[0]!));
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')).toBeNull();
    expect(canvas.hasAttribute('data-dragging')).toBe(false);

    // Proven against a barrier: the next legitimate act is the FIRST frame the
    // server sees, so a refused gesture cannot be hiding behind a slow wire.
    fireEvent.click(cardEl(canvas, theirs[0]!).querySelector('button')!);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', theirs[0]!]]);
  });

  /**
   * Wave 27 §A.6: **rearranging is not an act**, so a press that starts one must
   * be claimable with NO OFFER OPEN — which is most of a game.
   *
   * `install.ts` gets there twice over and both halves matter. `arrangeable`
   * returns before every branch, so the arrangement owns the press whatever else
   * is true; and with `match.selectables === null` the source-less pointing
   * gesture does not start at all, which is the line the brief names. Neither is
   * reached by WIDENING what counts as an offer — that is how a click on a card
   * Forge never named becomes an act — so this asserts the offer is still empty
   * while the press goes through.
   *
   * **The two guards are redundant of each other here, and deliberately so.**
   * Mutation-tested: removing either one alone leaves this green, because the
   * other still returns; removing both fails it. They stop being redundant the
   * moment an offer IS open, which is the case above.
   */
  it('with NOTHING offered, a press on the viewer’s own card is the arrangement’s and sends nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    // No selection, and not even an actionable set: Forge has named nothing.
    expect(m.selectables, 'no offer is open').toBeNull();
    const offered = boardInteraction(m);
    expect(offered.selectable.size + offered.selectablePlayers.size, 'and nothing on the board is Forge’s').toBe(0);
    expect(offered.selectionOpen, 'no selection is open either').toBe(false);
    // Which is exactly when lane A makes the viewer's own battlefield arrangeable.
    expect(cardEl(canvas, mine[0]!).hasAttribute('data-arrange-card'), 'the arrangement owns this press').toBe(true);

    /*
     * Asserted WHILE THE PRESS IS HELD, which is the only moment that can tell
     * the two apart: with nothing selectable `commitDrag` can never send, so a
     * gesture that wrongly started would leave nothing behind on release and a
     * check after the fact would pass either way (it did — this case was written
     * that way first and neither mutation of `install.ts` failed it).
     */
    const from = cardEl(canvas, mine[0]!);
    fireEvent.pointerDown(from, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 200, clientY: 140 });
    expect(canvas.hasAttribute('data-dragging'), 'this layer did not take the press').toBe(false);
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]'), 'and drew no arrow').toBeNull();
    fireEvent.pointerUp(cardEl(canvas, theirs[0]!), { clientX: 200, clientY: 140 });

    expect(await s.framesFrom(m), 'an arrangement puts nothing on the wire').toHaveLength(0);
    // The offer is still empty afterwards — the press was not bought by widening it.
    expect(m.selectables).toBeNull();
    expect(boardInteraction(m).selectable.size).toBe(0);
  });

  it('declaring attackers, a box-draw MAY start on an arrangeable permanent — the press is claimed', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [offered, from] = [mine[0]!, mine[1]!];
    for (const f of notify([prompt('Declare attackers'), actionable([offered])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(1));
    cardEl(canvas, from).setAttribute('data-arrange-card', 'creatures');
    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(cardEl(canvas, offered), 120, 120);
    boxAt(cardEl(canvas, from), 100, 100);

    expect(fireEvent.pointerDown(cardEl(canvas, from), { button: 0, clientX: 100, clientY: 100 }), 'claimed').toBe(false);
    fireEvent.pointerMove(cardEl(canvas, offered), { clientX: 400, clientY: 400 });
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]')).not.toBeNull();
    fireEvent.pointerUp(cardEl(canvas, offered), { clientX: 400, clientY: 400 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', offered]]);
  });

  /*
   * The mana payment, and it is the other half of the same axis as combat.
   *
   * `e2e/play.spec.ts:970-972` pays for a spell it just cast by dragging a land
   * ALREADY on the battlefield; `e2e/table-fit.spec.ts` drags an equally-offered
   * land between rows to ARRANGE it. Only "which input is Forge parked on" tells
   * them apart, and `payingMana` reads that off the prompt's own card plus the
   * payment input's button label — never off the prompt's prose.
   */
  it('during a payment, an offered battlefield land is THIS layer’s though it stays arrangeable — the press is claimed', async () => {
    const { s, m, canvas } = await gestureBoard();
    const land = mineOf(m).battlefield[0]!.id;
    // Forge's payment input: the bar first (it is emitted before the prompt), then
    // the prompt naming the ability paid for, then what can pay.
    for (const f of [autoBar(true), promptFor('Pay {1}{U}', land), actionable([land])]) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(land)).toBe(true));
    expect(cardEl(canvas, land).hasAttribute('data-arrange-card')).toBe(true);

    expect(fireEvent.pointerDown(cardEl(canvas, land), { button: 0, clientX: 10, clientY: 10 }), 'claimed').toBe(false);
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerMove(zone, { clientX: 200, clientY: 140 });
    fireEvent.pointerUp(zone, { clientX: 200, clientY: 140 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', land]]);
  });

  it('a payment whose cost cannot be auto-paid is still a payment — the Auto bar is disabled and the drag still pays', async () => {
    const { s, m, canvas } = await gestureBoard();
    const land = mineOf(m).battlefield[0]!.id;
    // `InputPayMana.java:391` — the input's FIRST bar, Auto present and disabled.
    // Tapping sources by hand is exactly what this window is for.
    for (const f of [autoBar(false), promptFor('Pay {7}', land), actionable([land])]) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(land)).toBe(true));

    drag(cardEl(canvas, land), canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', land]]);
  });

  /**
   * THE STALE-BAR CASE (lane E's hazard). Forge emits `updateButtons` BEFORE
   * `showPromptMessage`, so an `Auto` bar can outlive the payment that set it. A
   * press under a stale bar must arrange, not pay — `table-fit` drags an offered
   * land with hands paused mid-game, which is exactly when the last bar is stale.
   */
  it('a STALE Auto bar does not make this layer claim the press: the prompt, not the bar, says which input is live', async () => {
    const { s, m, canvas } = await gestureBoard();
    const land = mineOf(m).battlefield[0]!.id;
    for (const f of [autoBar(true), promptFor('Pay {1}{U}', land), actionable([land])]) s.send(f);
    await untilMatch(m, () => expect(m.promptCard).toBe(land));

    // The payment ends and priority comes back. Forge's next PROMPT names no
    // card; the Auto bar has not been replaced yet.
    s.send(prompt('Priority'));
    await untilMatch(m, () => expect(m.promptCard).toBeNull());
    expect(m.buttons!.label1).toBe('Auto'); // still stale, and still enabled
    expect(m.buttons!.enable1).toBe(true);
    expect(boardInteraction(m).selectable.has(land)).toBe(true);

    // Nothing claimed, so lane A's arrange gesture keeps the press.
    expect(fireEvent.pointerDown(cardEl(canvas, land), { button: 0, clientX: 10, clientY: 10 })).toBe(true);
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerMove(zone, { clientX: 200, clientY: 140 });
    fireEvent.pointerUp(zone, { clientX: 200, clientY: 140 });
    expect(await s.framesFrom(m)).toHaveLength(0);

    // A barrier: the click still works, so the refusal was the gesture's and not the wire's.
    fireEvent.click(cardEl(canvas, land).querySelector('button')!);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', land]]);
  });

  it('an ordinary priority window with its own bar is arranging’s, land and all', async () => {
    const { s, m, canvas } = await gestureBoard();
    const land = mineOf(m).battlefield[0]!.id;
    for (const f of [okBar(), prompt('Priority'), actionable([land])]) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(land)).toBe(true));

    expect(fireEvent.pointerDown(cardEl(canvas, land), { button: 0, clientX: 10, clientY: 10 })).toBe(true);
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerMove(zone, { clientX: 200, clientY: 140 });
    fireEvent.pointerUp(zone, { clientX: 200, clientY: 140 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('outside declare-attackers an arrangeable permanent starts no box-draw at all', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(1));
    cardEl(canvas, mine[1]!).setAttribute('data-arrange-card', 'creatures');
    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(cardEl(canvas, mine[0]!), 120, 120);
    boxAt(cardEl(canvas, mine[1]!), 100, 100);

    fireEvent.pointerDown(cardEl(canvas, mine[1]!), { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(cardEl(canvas, mine[0]!), { clientX: 400, clientY: 400 });
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]')).toBeNull();
    fireEvent.pointerUp(cardEl(canvas, mine[0]!), { clientX: 400, clientY: 400 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('empty table space is unchanged: the box-draw still starts there', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Declare attackers'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(1));
    // Every card arrangeable — the ZONE is not.
    for (const id of mine) cardEl(canvas, id).setAttribute('data-arrange-card', 'creatures');
    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(cardEl(canvas, mine[0]!), 120, 120);

    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(zone, { clientX: 300, clientY: 300 });
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]')).not.toBeNull();
    fireEvent.pointerUp(zone, { clientX: 300, clientY: 300 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);
  });

  it('empty table space is unchanged: the source-less pointing gesture still starts there', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    for (const id of mine) cardEl(canvas, id).setAttribute('data-arrange-card', 'creatures');

    const stack = canvas.querySelector<HTMLElement>('[data-zone="stack"]') ?? canvas.querySelector<HTMLElement>('.board')!;
    fireEvent.pointerDown(stack, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
    fireEvent.pointerUp(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectPlayer', 1]]);
  });
});

/* ── §B.1 — selecting an attacker marks it immediately ───────────────── */

/**
 * The phase comes off the STATE CHANNEL (`GameView.Phase` / `PlayerTurn`), which
 * is why these cases send a synthetic `applyDelta` rather than a sentence: the
 * wave's rule §0b forbids reading Forge's prose, and the phase has been a
 * structured fact on the wire since Tier C landed.
 */
async function declaringAttackersBoard() {
  const ctx = await gestureBoard();
  const me = mineOf(ctx.m);
  ctx.s.send(phaseDelta('COMBAT_DECLARE_ATTACKERS', me.id));
  await untilMatch(ctx.m, () => expect(ctx.m.view!.phase).toBe('COMBAT_DECLARE_ATTACKERS'));
  expect(ctx.m.view!.activePlayerId).toBe(me.id);
  return ctx;
}

describe.each([
  ['tracked', false],
  ['scanned', true],
])('§B.1 — an attacker is marked at SELECTION, and the mark is not Forge’s tapped state (%s)', (_how, scan) => {
  beforeEach(() => {
    markScan = scan;
  });

  it('a click marks the card the moment the frame leaves, and the wire carries exactly one selectCard', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([prompt('Declare attackers'), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));

    const li = cardEl(canvas, attacker);
    expect(li.hasAttribute('data-attack-intent')).toBe(false);
    fireEvent.click(li.querySelector('button')!);

    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));
    expect(await sent(s, m)).toEqual([['selectCard', attacker]]);
  });

  it('the mark never claims Forge’s tapped state: an untapped attacker stays untapped', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const card = mineOf(m).battlefield.find((c) => !c.tapped)!;
    for (const f of notify([prompt('Declare attackers'), actionable([card.id])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(card.id)).toBe(true));

    fireEvent.click(cardEl(canvas, card.id).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, card.id).dataset.attackIntent).toBe('sent'));

    // THE SAFETY CONTROL. Forge taps an attacker when the declaration lands;
    // until then this seat's intent is a different claim, and it must not be
    // dressed as the engine's truth.
    const li = cardEl(canvas, card.id);
    expect(li.hasAttribute('data-tapped')).toBe(false);
    expect(mineOf(m).battlefield.find((c) => c.id === card.id)!.tapped).toBe(false);
  });

  it('Forge agreed: its own Attacking takes the mark over', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([prompt('Declare attackers'), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    fireEvent.click(cardEl(canvas, attacker).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));

    s.send(attackingDelta([attacker]));
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('declared'));
  });

  it('Forge did NOT declare it: the disagreement is shown, not papered over', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([prompt('Declare attackers'), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    fireEvent.click(cardEl(canvas, attacker).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));

    // Forge speaks again and still offers the card. `pushAttackerCandidates`
    // drops the attackers it HAS declared, so an id re-offered is an id it did
    // not take — Forge wins, and the card says so.
    s.send(actionable([attacker]));
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('refused'));
    expect(cardEl(canvas, attacker).hasAttribute('data-tapped')).toBe(false);
  });

  it('outside declare-attackers nothing is marked at all', async () => {
    const { s, m, canvas } = await gestureBoard();
    const card = mineOf(m).battlefield[0]!.id;
    for (const f of notify([prompt('Priority'), actionable([card])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(card)).toBe(true));
    fireEvent.click(cardEl(canvas, card).querySelector('button')!);
    await s.untilClientFrames(1);
    expect(canvas.querySelector('[data-attack-intent]')).toBeNull();
  });

  it('a card React draws again as a new element gets its mark back', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([prompt('Declare attackers'), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    fireEvent.click(cardEl(canvas, attacker).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));

    // What a remount does to the `<li>`: the same card, a new element, none of this layer's attributes.
    const old = cardEl(canvas, attacker);
    const fresh = old.cloneNode(true) as HTMLElement;
    fresh.removeAttribute('data-attack-intent');
    old.replaceWith(fresh);
    await waitFor(() => expect(fresh.dataset.attackIntent).toBe('sent'));
  });

  it('dispose takes every mark away', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([prompt('Declare attackers'), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    fireEvent.click(cardEl(canvas, attacker).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));

    gestures!.dispose();
    gestures = null;
    expect(canvas.querySelector('[data-attack-intent]')).toBeNull();
  });
});

/* ── §B.2 — box-draw multi-select ────────────────────────────────────── */

describe('§B.2 — a box-draw declares several attackers, and only ones Forge offered', () => {
  it('every offered creature the marquee touched is sent, each as its own selectCard', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [a, b, far] = [mine[0]!, mine[1]!, mine[2]!];
    for (const f of notify([prompt('Declare attackers'), actionable([a, b, far])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(3));

    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(cardEl(canvas, a), 120, 120);
    boxAt(cardEl(canvas, b), 180, 120);
    boxAt(cardEl(canvas, far), 600, 400);

    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(zone, { clientX: 300, clientY: 300 });
    // The marquee is drawn while it is being drawn.
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]')).not.toBeNull();
    fireEvent.pointerUp(zone, { clientX: 300, clientY: 300 });

    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', a],
      ['selectCard', b],
    ]);
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]')).toBeNull();
  });

  it('a card inside the box that Forge did NOT offer is never sent', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const offered = mine[0]!;
    const notOffered = mine[1]!;
    // Forge names ONE of the two creatures under the box, and the opponent's
    // creature is under it too.
    for (const f of notify([prompt('Declare attackers'), actionable([offered])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(1));

    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(cardEl(canvas, offered), 120, 120);
    boxAt(cardEl(canvas, notOffered), 180, 120);
    boxAt(cardEl(canvas, theirs[0]!), 220, 160);

    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(zone, { clientX: 400, clientY: 400 });
    fireEvent.pointerUp(zone, { clientX: 400, clientY: 400 });

    await s.untilClientFrames(1);
    // Exactly one frame, and it is the one Forge named: read once everything the
    // client sent has arrived, so a second frame cannot be merely late.
    expect(await sent(s, m)).toEqual([['selectCard', offered]]);
  });

  it('a box that never passes the slop is a click, and sends nothing of its own', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Declare attackers'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(1));
    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(cardEl(canvas, mine[0]!), 100, 100);

    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(zone, { clientX: 102, clientY: 101 });
    fireEvent.pointerUp(zone, { clientX: 102, clientY: 101 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * The operator, 2026-11-05: "can't scroll the board when in combat, it always draws a box. let's just
 * drop the draw a box trigger and make sure mobile users can always pan through the board". A finger
 * on empty board is the browser's pan, in every state; only a mouse draws a box.
 */
describe('a finger on empty board never draws a box: it stays the browser’s pan', () => {
  /** A cancelable `touchmove` as the browser raises it after the same input's `pointermove`: whether the layer cancelled it. */
  function touchMoveCancelled(at: Element): boolean {
    const event = new Event('touchmove', { bubbles: true, cancelable: true });
    at.dispatchEvent(event);
    return event.defaultPrevented;
  }

  async function attackersOffered() {
    const board = await declaringAttackersBoard();
    const mine = mineOf(board.m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Declare attackers'), actionable([mine[0]!, mine[1]!])])) board.s.send(f);
    await untilMatch(board.m, () => expect(boardInteraction(board.m).selectable.size).toBe(2));
    boxAt(overlayOf(board.canvas), 0, 0, 800, 600);
    boxAt(cardEl(board.canvas, mine[0]!), 120, 120);
    boxAt(cardEl(board.canvas, mine[1]!), 180, 120);
    return { ...board, zone: board.canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')! };
  }

  for (const pointerType of ['touch', 'pen'] as const) {
    it(`while declaring attackers, a ${pointerType} swipe over empty board is left alone: no box, the press and its touchmove uncancelled, nothing sent`, async () => {
      const { s, m, canvas, zone } = await attackersOffered();

      expect(fireEvent.pointerDown(zone, { button: 0, pointerType, clientX: 100, clientY: 100 }), 'the press is not claimed').toBe(true);
      fireEvent.pointerMove(zone, { pointerType, clientX: 300, clientY: 300 });
      expect(touchMoveCancelled(zone), 'the pan goes on').toBe(false);
      expect(overlayOf(canvas).querySelector('[data-testid="marquee"]'), 'no box drawn').toBeNull();
      expect(canvas.hasAttribute('data-marquee')).toBe(false);
      fireEvent.pointerUp(zone, { pointerType, clientX: 300, clientY: 300 });

      expect(await s.framesFrom(m), 'no attacker chosen').toHaveLength(0);
    });
  }

  it('a mouse draws the same box over the same board, and declares what it touched', async () => {
    const { s, m, canvas, zone } = await attackersOffered();
    const mine = mineOf(m).battlefield.map((c) => c.id);

    expect(fireEvent.pointerDown(zone, { button: 0, pointerType: 'mouse', clientX: 100, clientY: 100 }), 'the mouse press is claimed').toBe(false);
    fireEvent.pointerMove(zone, { pointerType: 'mouse', clientX: 300, clientY: 300 });
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]')).not.toBeNull();
    fireEvent.pointerUp(zone, { pointerType: 'mouse', clientX: 300, clientY: 300 });

    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', mine[0]!],
      ['selectCard', mine[1]!],
    ]);
  });

  it('inside a selection, a finger’s sideways swipe over a sideways-scrolling lane is the lane’s scroll, not the pointing drag', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose a target'), selectables([mine[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    const lane = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    lane.style.touchAction = 'pan-x';

    fireEvent.pointerDown(lane, { button: 0, pointerType: 'touch', clientX: 300, clientY: 100 });
    fireEvent.pointerMove(lane, { pointerType: 'touch', clientX: 120, clientY: 104 });
    expect(touchMoveCancelled(lane), 'the lane scrolls').toBe(false);
    expect(canvas.hasAttribute('data-dragging'), 'no arrow drag').toBe(false);
    fireEvent.pointerCancel(lane, { pointerType: 'touch' });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * Ledger Z3 (the operator, 2026-10-06, choosing cards to put on the bottom):
 * "it's also strange that i can drag an arrow from them."
 */
describe('the London mulligan’s bottom pick: a hand card is a click, never an arrow', () => {
  it('a press on an offered hand card is not claimed, and moving the pointer draws nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    // What Forge sends for the bottom pick: its prompt and bar (the input is live), and its own flag; no selection, no actionable set.
    for (const f of notify([prompt('Return 1 card(s) to the bottom of your library'), okBar()])) s.send(f);
    s.send(stateDelta({ [GAME_KEY]: { _type: 3, _id: 1, Mulligan: { t: 'bool', v: true } } }));
    const hand = mineOf(m).hand!.map((c) => c.id);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(hand[0]!), 'Forge’s flag offers the hand').toBe(true));
    const card = cardEl(canvas, hand[0]!);
    const press = fireEvent.pointerDown(card, { button: 0, clientX: 10, clientY: 10 });
    expect(press, 'the press is left to the click').toBe(true);
    expect(card.hasAttribute('data-cast-lift'), 'nothing is lifted').toBe(false);
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]'), 'no arrow').toBeNull();
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    expect(await s.framesFrom(m), 'and the drag sent nothing').toHaveLength(0);
  });
});

/*
 * The operator, 2026-10-06: "can we make it so i can draw boxes to tap things?
 * drawing boxes to attack seems to work, so why not lands?"
 */
describe('a box drawn over the viewer’s own lands taps them, one at a time', () => {
  /** A card's `Tapped`, as Forge reports it. */
  const tappedDelta = (id: number, v = true): ServerFrame => stateDelta({ [String(id)]: { _type: 0, _id: id, Tapped: { t: 'bool', v } } });
  /** What Forge sends the moment it takes a click at priority, before any state: the offer is withdrawn. */
  const offerWithdrawn = (): ServerFrame => parseServerFrame({ kind: 'notify', method: 'clearWeaklySelectable' });

  /**
   * This seat's lands offered at a priority window. `tapped` picks which of them start tapped for
   * mana that still floats — Forge offers those too, a click on one untapping it
   * (`AvailableActions.cardHasActionable` → `PlayerControllerHuman.tryUndo`).
   */
  async function landsOffered(tapped: (index: number) => boolean = () => false) {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    // The recorded game left most of this seat's permanents tapped: untap them, as an untap step would.
    const untap = mineOf(m).battlefield.filter((c) => c.tapped).map((c) => c.id);
    if (untap.length > 0) {
      s.send(stateDelta(Object.fromEntries(untap.map((id) => [String(id), { _type: 0, _id: id, Tapped: { t: 'bool', v: false } }]))));
      await untilMatch(m, () => expect(mineOf(m).battlefield.some((c) => c.tapped)).toBe(false));
    }
    const lands = mineOf(m).battlefield.filter((c) => c.card.typeLine.includes('Land')).map((c) => c.id);
    const tap = lands.filter((_, i) => tapped(i));
    if (tap.length > 0) {
      s.send(stateDelta(Object.fromEntries(tap.map((id) => [String(id), { _type: 0, _id: id, Tapped: { t: 'bool', v: true } }]))));
      await untilMatch(m, () => expect(mineOf(m).battlefield.filter((c) => c.tapped)).toHaveLength(tap.length));
    }
    const mine = mineOf(m).battlefield;
    const other = mine.find((c) => !c.card.typeLine.includes('Land'))?.id;
    expect(lands.length, 'the fixture gives this seat two lands').toBeGreaterThanOrEqual(2);
    const offered = other === undefined ? lands : [...lands, other];
    for (const f of notify([prompt('Priority'), actionable(offered), okBar()])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(offered.length));
    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    lands.forEach((id, i) => boxAt(cardEl(canvas, id), 120 + i * 60, 120));
    if (other !== undefined) boxAt(cardEl(canvas, other), 150, 200);
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    /** Draw a box from (100,100) to (x,y) on empty table. */
    const sweep = (x: number, y: number): void => {
      fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(zone, { clientX: x, clientY: y });
      expect(overlayOf(canvas).querySelector('[data-testid="marquee"]'), 'the box is drawn').not.toBeNull();
      fireEvent.pointerUp(zone, { clientX: x, clientY: y });
    };
    return { ...board, lands, other, offered, sweep };
  }

  /** Mutation: put `landsOffered` back in the hand press's guard (`install.ts`) → the press starts the box instead, and this fails. */
  it('a click on a hand card Forge is not offering still picks it up while the lands are tappable — no box, nothing sent', async () => {
    const { s, m, canvas } = await landsOffered();
    const card = mineOf(m).hand![0]!.id;
    expect(boardInteraction(m).selectable.has(card), 'the hand card is not offered').toBe(false);
    const face = cardEl(canvas, card).querySelector<HTMLButtonElement>('button')!;
    fireEvent.pointerDown(face, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(face, { clientX: 10, clientY: 10 });
    expect(cardEl(canvas, card).getAttribute('data-cast-lift'), 'picked up by the click').toBe('lifted');
    fireEvent.pointerMove(canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"]')!, { clientX: 40, clientY: 20 });
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]'), 'no tap box').toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a finger swiping over the lands draws no tap box and taps nothing: the swipe is the browser’s pan', async () => {
    const { s, m, canvas } = await landsOffered();
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    expect(fireEvent.pointerDown(zone, { button: 0, pointerType: 'touch', clientX: 100, clientY: 100 }), 'the press is not claimed').toBe(true);
    fireEvent.pointerMove(zone, { pointerType: 'touch', clientX: 400, clientY: 300 });
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]'), 'no tap box').toBeNull();
    fireEvent.pointerUp(zone, { pointerType: 'touch', clientX: 400, clientY: 300 });
    expect(canvas.querySelector('[data-tapped-pending]'), 'nothing drawn tapped').toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('the first land goes out at the release, and each next one only after the board shows the one before it tapped', async () => {
    const { s, m, lands, offered, sweep } = await landsOffered();
    sweep(700, 300);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[0]]]);
    expect(await s.framesFrom(m), 'the second waits for Forge').toHaveLength(1);

    // Forge takes the click, taps the land, and only then offers the board again.
    await deliver(s, m, [offerWithdrawn(), tappedDelta(lands[0]!)]);
    expect(await s.framesFrom(m), 'tapped, but not offered again yet: still waiting').toHaveLength(1);
    for (const f of notify([prompt('Priority'), actionable(offered.filter((id) => id !== lands[0])), okBar()])) s.send(f);
    await s.untilClientFrames(2);
    expect((await sent(s, m))[1]).toEqual(['selectCard', lands[1]]);
  });

  /*
   * stacking.spec.ts:389, run 42578269881: the land showed tapped, the board still offered the next
   * one (the held offer) in the old input's window, and its click went out naming that input, a
   * millisecond after Forge had opened the next. The server refused it as stale and nothing sent it
   * again. Mutation: drop the `tapInput` guard in `pumpTaps` and the second land goes out on input 6.
   */
  it('the next land waits for Forge’s next input, not just the board’s tapped land: a click on the old one is refused', async () => {
    const { s, m, lands, offered, sweep } = await landsOffered();
    const rest = offered.filter((id) => id !== lands[0]);
    for (const f of notify([prompt('Priority'), actionable(offered), okBar()])) s.send(f, 6);
    await untilMatch(m, () => expect(m.inputId).toBe(6));
    sweep(700, 300);
    await s.untilClientFrames(1);

    // The land is tapped and the old window is drawn again: its input is still 6.
    await deliver(s, m, [offerWithdrawn(), tappedDelta(lands[0]!)]);
    for (const f of notify([prompt('Priority'), actionable(rest), okBar()])) s.send(f, 6);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(rest.length));
    expect(await s.framesFrom(m), 'nothing goes out on the input the first land answered').toHaveLength(1);

    for (const f of notify([prompt('Priority'), actionable(rest), okBar()])) s.send(f, 7);
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', lands[0]],
      ['selectCard', lands[1]],
    ]);
    const inputs = s.received.filter((r) => r.event === MATCH_EVENTS.clientToServer).map((r) => (r.payload as { input?: number }).input);
    expect(inputs, 'each land on the input it was offered in').toEqual([6, 7]);
  });

  /*
   * The operator, 2026-10-08: "when drawing a box to tap
   * lands, can we have them all tap simultaneously rather than one at a
   * time?" The SEND stays one at a time (the test above) — this is the DRAWN
   * state, which no longer waits on it.
   */
  it('the release draws every boxed land tapped at once, before Forge has confirmed any of them', async () => {
    const { s, m, canvas, lands, sweep } = await landsOffered();
    sweep(700, 300);
    // Only the first land has gone out on the wire…
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[0]]]);
    // …but every land the box touched is already drawn tapped.
    for (const id of lands) {
      expect(cardEl(canvas, id!).hasAttribute(TAPPED_PENDING_ATTR), `land ${id} is drawn tapped-pending at the release`).toBe(true);
    }
  });

  it('only lands: an offered creature inside the box is not activated, and a land outside it is not tapped', async () => {
    const { s, m, lands, other, sweep } = await landsOffered();
    // A box that covers the first land and the creature below it, and stops short of the second land.
    sweep(170, 300);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[0]]]);
    expect(other, 'the fixture has an offered non-land in the box').toBeDefined();
    expect(await s.framesFrom(m)).toHaveLength(1);
  });

  it('the ability question Forge asks about the land in flight does not end the sweep', async () => {
    const { s, m, lands, offered, sweep } = await landsOffered();
    sweep(700, 300);
    await s.untilClientFrames(1);
    // What real Forge sends for every land click (wire recorded 2026-10-06): which ability? One is on offer.
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 's0-1',
        method: 'getAbilityToPlay',
        hostCard: { kind: 'card', id: lands[0] },
        abilities: [{ kind: 'spellAbility', id: 249, label: '{T}: Add {W}.' }],
        triggerEvent: null,
      }),
    );
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));
    // Answered (the prompt layer does it for a one-ability ask; here, by hand), then the tap lands and the board is offered again.
    expect(answerAsk(m, 's0-1', 'getAbilityToPlay', { kind: 'spellAbility', id: 249, label: '{T}: Add {W}.' })).toBe(true);
    s.send(offerWithdrawn());
    s.send(tappedDelta(lands[0]!));
    for (const f of notify([prompt('Priority'), actionable(offered.filter((id) => id !== lands[0])), okBar()])) s.send(f);
    // The first land, the ability answered by hand, the second land.
    await s.untilClientFrames(3);
    expect((await sent(s, m)).filter((f) => Array.isArray(f) && f[0] === 'selectCard')).toEqual([
      ['selectCard', lands[0]],
      ['selectCard', lands[1]],
    ]);
  });

  it('a question from Forge ends the sweep: nothing more is sent', async () => {
    const { s, m, canvas, lands, sweep } = await landsOffered();
    sweep(700, 300);
    await s.untilClientFrames(1);
    s.send(offerWithdrawn());
    s.send(tappedDelta(lands[0]!));
    for (const f of notify([prompt('Choose a target'), selectables([lands[1]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    await deliver(s, m, notify([prompt('Priority'), actionable([lands[1]!]), okBar()]));
    expect((await sent(s, m)), 'the land a selection named was not tapped by a sweep that had ended').toEqual([['selectCard', lands[0]]]);
    // The land the sweep never reached is no longer drawn pending once the sweep ends.
    expect(cardEl(canvas, lands[1]!).hasAttribute(TAPPED_PENDING_ATTR)).toBe(false);
  });

  /*
   * The operator, 2026-10-21: "i should also be able to draw a box to untap multiple lands. after
   * all my lands are tapped i dont seem to be able to draw a box anymore". A box applies the click
   * a land takes, and a click on a tapped land whose mana floats untaps it.
   */
  it('with every land tapped and its mana unspent, a press on the table still starts a box', async () => {
    const { canvas, sweep } = await landsOffered(() => true);
    sweep(700, 300);
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]'), 'the box is let go').toBeNull();
  });

  it('a box over tapped lands Forge offers untaps each, the next only after the board shows the one before it untapped', async () => {
    const { s, m, lands, offered, sweep } = await landsOffered(() => true);
    sweep(700, 300);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[0]]]);
    expect(await s.framesFrom(m), 'the second waits for Forge').toHaveLength(1);
    await deliver(s, m, [offerWithdrawn(), tappedDelta(lands[0]!, false)]);
    expect(await s.framesFrom(m), 'untapped, but not offered again yet: still waiting').toHaveLength(1);
    for (const f of notify([prompt('Priority'), actionable(offered), okBar()])) s.send(f);
    await s.untilClientFrames(2);
    expect((await sent(s, m))[1]).toEqual(['selectCard', lands[1]]);
  });

  /*
   * An untap is Forge undoing the land's mana ability inside the input it is in (`tryUndo`): the window
   * comes back on the same input (a claw, run 42932985913: input 12 before and after). Mutation: let
   * `pumpTaps`'s input guard apply to untaps and the second land never goes out.
   */
  it('an untap sweep goes on in the same input: Forge opens no new one for an undo', async () => {
    const { s, m, lands, offered, sweep } = await landsOffered(() => true);
    for (const f of notify([prompt('Priority'), actionable(offered), okBar()])) s.send(f, 12);
    await untilMatch(m, () => expect(m.inputId).toBe(12));
    sweep(700, 300);
    await s.untilClientFrames(1);
    await deliver(s, m, [offerWithdrawn(), tappedDelta(lands[0]!, false)]);
    for (const f of notify([prompt('Priority'), actionable(offered), okBar()])) s.send(f, 12);
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', lands[0]],
      ['selectCard', lands[1]],
    ]);
  });

  it('the release draws every boxed tapped land upright at once, before Forge has confirmed any of them', async () => {
    const { s, m, canvas, lands, sweep } = await landsOffered(() => true);
    sweep(700, 300);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[0]]]);
    for (const id of lands) {
      expect(cardEl(canvas, id).hasAttribute(UNTAPPED_PENDING_ATTR), `land ${id} is drawn untapped-pending at the release`).toBe(true);
      expect(cardEl(canvas, id).hasAttribute(TAPPED_PENDING_ATTR)).toBe(false);
    }
  });

  /*
   * A box over both kinds taps: it touches a land still to tap, so it taps those and leaves the tapped
   * ones alone. Only a box over nothing but tapped lands untaps — the attacker box's rule.
   */
  it('a box over tapped and untapped lands taps the untapped ones and leaves the tapped ones alone', async () => {
    const { s, m, canvas, lands, sweep } = await landsOffered((i) => i === 0);
    sweep(700, 300);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[1]]]);
    expect(cardEl(canvas, lands[0]!).hasAttribute(UNTAPPED_PENDING_ATTR), 'the tapped land is not drawn untapping').toBe(false);
    expect(cardEl(canvas, lands[1]!).hasAttribute(TAPPED_PENDING_ATTR)).toBe(true);
  });

  it('a tapped land Forge does not offer (its mana spent) is not untapped by a box', async () => {
    const { s, m, lands, offered, sweep } = await landsOffered(() => true);
    for (const f of notify([prompt('Priority'), actionable(offered.filter((id) => id !== lands[0])), okBar()])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(lands[0]!)).toBe(false));
    sweep(700, 300);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[1]]]);
  });

  it('with no land of this seat’s to tap, a press on the table starts no box', async () => {
    const { s, m, canvas } = await gestureBoard();
    const creature = mineOf(m).battlefield.find((c) => !c.card.typeLine.includes('Land'))!.id;
    for (const f of notify([prompt('Priority'), actionable([creature]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(1));
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(zone, { clientX: 300, clientY: 300 });
    expect(overlayOf(canvas).querySelector('[data-testid="marquee"]')).toBeNull();
    fireEvent.pointerUp(zone, { clientX: 300, clientY: 300 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * Wave 32 Q14 — pulling attackers back.
 *
 * Forge toggles: `InputAttack.onCardSelected` undeclares a creature that is
 * already attacking (`InputAttack.java:208-218`). It does NOT keep a declared
 * attacker in `setWeaklySelectable` (`pushAttackerCandidates` drops it,
 * `PlayerControllerHuman.java:1613-1614`), so what puts one in the offer is
 * `boardInteraction` (`../match.ts`, lane S) — these cases stand for that offer
 * with a `setWeaklySelectable` that names the declared attacker, and prove what
 * THIS layer does with it.
 */
describe('Q14 — a click or a box pulls declared attackers back', () => {
  async function declared() {
    const ctx = await declaringAttackersBoard();
    const mine = mineOf(ctx.m).battlefield.map((c) => c.id);
    const [a, b, free] = [mine[0]!, mine[1]!, mine[2]!];
    ctx.s.send(attackingDelta([a, b]));
    for (const f of notify([prompt('Declare attackers'), actionable([a, b, free])])) ctx.s.send(f);
    await untilMatch(ctx.m, () => expect(boardInteraction(ctx.m).selectable.size).toBe(3));
    await untilMatch(ctx.m, () => expect(mineOf(ctx.m).battlefield.find((c) => c.id === a)!.attacking).toBe(true));
    boxAt(overlayOf(ctx.canvas), 0, 0, 800, 600);
    boxAt(cardEl(ctx.canvas, a), 120, 120);
    boxAt(cardEl(ctx.canvas, b), 180, 120);
    boxAt(cardEl(ctx.canvas, free), 240, 120);
    return { ...ctx, a, b, free };
  }

  const sweep = (canvas: HTMLElement, right: number) => {
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(zone, { clientX: right, clientY: 300 });
    fireEvent.pointerUp(zone, { clientX: right, clientY: 300 });
  };

  it('a click on a declared attacker sends the one selectCard that undeclares it', async () => {
    const { s, m, canvas, a } = await declared();
    fireEvent.click(cardEl(canvas, a).querySelector('button')!);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', a]]);
  });

  it('a box over only declared attackers pulls every one of them back', async () => {
    const { s, m, a, b, canvas } = await declared();
    sweep(canvas, 230); // touches a and b, not the free creature
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', a],
      ['selectCard', b],
    ]);
  });

  it('a box over declared AND undeclared creatures declares the undeclared and leaves the declared alone', async () => {
    const { s, m, free, canvas } = await declared();
    sweep(canvas, 400); // touches a, b and the free creature
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', free]]);
  });
});

/* ── §B.3 — blocking by drag ─────────────────────────────────────────── */

describe('§B.3 — a blocker is assigned by dragging it onto an attacker', () => {
  /**
   * Declare blockers, as `InputBlock` publishes it: the opponent is the active
   * player, two of its creatures are attacking, Forge has highlighted the one it
   * auto-selected, and this seat's own creature is the blocker candidate.
   */
  async function blockingBoard() {
    const ctx = await gestureBoard();
    const { s, m } = ctx;
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const blocker = mineOf(m).battlefield[0]!.id;
    s.send(phaseDelta('COMBAT_DECLARE_BLOCKERS', theirsOf(m).id));
    s.send(attackingDelta([theirs[0]!, theirs[1]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([prompt('Select a blocker'), actionable([blocker]), highlight([theirs[0]!], true)])) s.send(f);
    await untilMatch(m, () => expect(m.highlighted!.size).toBe(1));
    return { ...ctx, blocker, attackers: [theirs[0]!, theirs[1]!] as const };
  }

  it('the two frames go out ATTACKER first, which is the order InputBlock needs', async () => {
    const { s, m, canvas, blocker, attackers } = await blockingBoard();
    holdBoardClock();
    // The SECOND attacker: it is not the one Forge highlighted, so it reaches
    // the offered set only through `blockTargets`.
    drag(cardEl(canvas, blocker), cardEl(canvas, attackers[1]));
    // The attacker's click goes out alone: the blocker's waits until Forge has made that attacker the
    // current one, because Forge may apply two quick clicks in either order (`afterMarked`).
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', attackers[1]]]);
    // `InputBlock.setCurrentAttacker`: the old one unmarked, the new one marked.
    s.send(highlight([attackers[0]!], false));
    s.send(highlight([attackers[1]!], true));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', attackers[1]],
      ['selectCard', blocker],
    ]);
  });

  it('the attacker Forge had already selected needs no click of its own: one frame, the blocker', async () => {
    const { s, m, canvas, blocker, attackers } = await blockingBoard();
    // Forge highlighted this one, which is how `setCurrentAttacker` says it is
    // already the current attacker — clicking it again would be a no-op, and
    // `../combat-drag.jvm.test.ts` measured exactly one frame here against a
    // real engine.
    expect(m.highlighted!.has(attackers[0])).toBe(true);
    drag(cardEl(canvas, blocker), cardEl(canvas, attackers[0]));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', blocker]]);
  });

  it('a click on the creature blocks nothing: blocking is by drag only', async () => {
    const { s, m, canvas, blocker } = await blockingBoard();
    fireEvent.click(cardEl(canvas, blocker).querySelector('button')!);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('dropped back on its own spot, an unassigned creature sends nothing', async () => {
    const { s, m, canvas, blocker } = await blockingBoard();
    drag(cardEl(canvas, blocker), cardEl(canvas, blocker));
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a drop on nothing legal sends nothing — the blocker dragged off the table', async () => {
    const { s, m, canvas, blocker } = await blockingBoard();
    drag(cardEl(canvas, blocker), document.body);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('no attacker is offered while nothing is highlighted — that is not InputBlock', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const blocker = mineOf(m).battlefield[0]!.id;
    s.send(phaseDelta('COMBAT_DECLARE_BLOCKERS', theirsOf(m).id));
    s.send(attackingDelta([theirs[0]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([prompt('Priority'), actionable([blocker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(blocker)).toBe(true));
    expect(boardInteraction(m).selectable.has(theirs[0]!)).toBe(false);

    // The drop lands on an inert card inside a zone, which is the plain
    // "the card is being used" frame — one, not two, and not the attacker's.
    drag(cardEl(canvas, blocker), cardEl(canvas, theirs[0]!));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', blocker]]);
  });
});

/* ── the undo offer and the lasting block arrow ───────────────────────── */

describe('a block already assigned stays clickable, and draws its own arrow', () => {
  /**
   * Same board as `blockingBoard` above, carried one step further: the block
   * has gone out (Forge no longer offers this card as a CANDIDATE — it is no
   * longer unassigned — but the wire's planned map still names it).
   */
  async function alreadyBlocking() {
    const ctx = await gestureBoard();
    const { s, m } = ctx;
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const blocker = mineOf(m).battlefield[0]!.id;
    /** Forge's `CombatView`: the blocker planned on the first attacker (`pblk`), or on none. */
    const combat = (pblk: number[], blk: number[] = [], second: number[] = []): ServerFrame =>
      stateDelta({
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: {
            t: 'combat',
            atk: [[theirs[0]!], [theirs[1]!]],
            def: [
              [1, mineOf(m).id],
              [1, mineOf(m).id],
            ],
            blk: [blk, []],
            pblk: [pblk, second],
          },
        },
      });
    s.send(phaseDelta('COMBAT_DECLARE_BLOCKERS', theirsOf(m).id));
    s.send(attackingDelta([theirs[0]!, theirs[1]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    // `pushBlockerCandidates` has dropped it (it is assigned, not a candidate
    // any more); only the wire's planned map still names it. The attacker it
    // blocks is `InputBlock`'s current one.
    for (const f of notify([prompt('Select a blocker'), actionable([]), highlight([theirs[0]!], true)])) s.send(f);
    s.send(combat([blocker]));
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(blocker)).toBe(true));
    return { ...ctx, blocker, attacker: theirs[0]!, other: theirs[1]!, combat };
  }

  it('is offered off the planned map alone, and dropping it back on its own spot is Forge’s own undo', async () => {
    const { s, m, canvas, blocker } = await alreadyBlocking();
    drag(cardEl(canvas, blocker), cardEl(canvas, blocker));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', blocker]]);
  });

  it('on touch, a tap on it is its click: Forge’s own undo, as a second mouse click is', async () => {
    const { s, m, canvas, blocker } = await alreadyBlocking();
    const face = cardEl(canvas, blocker).querySelector<HTMLButtonElement>('button')!;
    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.pointerUp(face, { pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.click(face, { detail: 1, clientX: 10, clientY: 10 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', blocker]]);
  });

  it('dragged onto a different attacker it MOVES: the undo, then the new attacker, then the blocker', async () => {
    const { s, m, canvas, blocker, attacker, other, combat } = await alreadyBlocking();
    holdBoardClock();
    drag(cardEl(canvas, blocker), cardEl(canvas, other));
    // The undo first, on the attacker it blocks (already current): one frame.
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', blocker]]);
    // Forge undoes it and offers it again as a candidate.
    s.send(combat([]));
    for (const f of notify([actionable([blocker])])) s.send(f);
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', blocker],
      ['selectCard', other],
    ]);
    // `setCurrentAttacker`: the other attacker is current now, and the blocker's click follows.
    s.send(highlight([attacker], false));
    s.send(highlight([other], true));
    await s.untilClientFrames(3);
    expect(await sent(s, m)).toEqual([
      ['selectCard', blocker],
      ['selectCard', other],
      ['selectCard', blocker],
    ]);
  });

  it('a creature Forge still offers as a candidate (it can block one more) keeps its first block', async () => {
    const { s, m, canvas, blocker, other } = await alreadyBlocking();
    await deliver(s, m, notify([actionable([blocker])]));
    drag(cardEl(canvas, blocker), cardEl(canvas, other));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', other]]);
  });

  it('dropped on the attacker it already blocks, nothing is sent', async () => {
    const { s, m, canvas, blocker, attacker } = await alreadyBlocking();
    drag(cardEl(canvas, blocker), cardEl(canvas, attacker));
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('draws a lasting arrow from the blocker to its attacker while declaring, off the PLANNED map', async () => {
    const { canvas, blocker, attacker } = await alreadyBlocking();
    await waitFor(() =>
      expect(
        overlayOf(canvas).querySelector(`[data-testid="stack-target-arrow"][data-key="block:${blocker}:${attacker}"]`),
      ).not.toBeNull(),
    );
  });

  it('the arrow disappears the moment Forge’s own next frame drops the assignment — no click of ours in between', async () => {
    const { s, canvas, blocker, attacker, combat } = await alreadyBlocking();
    await waitFor(() =>
      expect(overlayOf(canvas).querySelector(`[data-testid="stack-target-arrow"][data-key="block:${blocker}:${attacker}"]`)).not.toBeNull(),
    );
    s.send(combat([]));
    await waitFor(() =>
      expect(overlayOf(canvas).querySelector(`[data-testid="stack-target-arrow"][data-key="block:${blocker}:${attacker}"]`)).toBeNull(),
    );
  });

  it('the arrow stays once Forge moves past InputBlock', async () => {
    const { s, m, canvas, blocker, attacker } = await alreadyBlocking();
    // `GameView.updateCombat` starts sending `blk` too once declare-blockers
    // has resolved (`Combat.java:677-679`) — the step ending, as Forge sends it.
    s.send(phaseDelta('COMBAT_FIRST_STRIKE_DAMAGE', theirsOf(m).id));
    s.send(
      stateDelta({
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: { t: 'combat', atk: [[attacker]], def: [[1, mineOf(m).id]], blk: [[blocker]], pblk: [[blocker]] },
        },
      }),
    );
    await untilMatch(m, () => expect(declaringBlockers(m)).toBe(false));
    await waitFor(() =>
      expect(
        overlayOf(canvas).querySelector(`[data-testid="stack-target-arrow"][data-key="block:${blocker}:${attacker}"]`),
      ).not.toBeNull(),
    );
  });
});

/* ── the attacker watches the blocks being made ───────────────────────── */

describe('on the attacking screen, the defender’s blocks draw as they are assigned', () => {
  it('a block Forge has not confirmed yet draws its arrow, and drops it when undone', async () => {
    const { s, m, canvas } = await gestureBoard();
    const attacker = mineOf(m).battlefield[0]!.id;
    const blocker = theirsOf(m).battlefield[0]!.id;
    const combat = (pblk: number[]): ServerFrame =>
      stateDelta({
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: { t: 'combat', atk: [[attacker]], def: [[1, theirsOf(m).id]], blk: [[]], pblk: [pblk] },
        },
      });
    s.send(phaseDelta('COMBAT_DECLARE_BLOCKERS', mineOf(m).id));
    s.send(attackingDelta([attacker]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    expect(declaringBlockers(m)).toBe(false);
    const arrow = () => overlayOf(canvas).querySelector(`[data-testid="stack-target-arrow"][data-key="block:${blocker}:${attacker}"]`);

    s.send(combat([blocker]));
    await waitFor(() => expect(arrow()).not.toBeNull());
    s.send(combat([]));
    await waitFor(() => expect(arrow()).toBeNull());
  });
});

/* ── an attack's arrows leave with its ram ────────────────────────────── */

describe('an attacker’s arrows go the moment its ram sets off', () => {
  it('each attacker’s own arrow and the block arrow on it go as it rams, and stay gone until combat ends', async () => {
    const { s, m, canvas } = await gestureBoard();
    const [first, second] = theirsOf(m).battlefield.map((c) => c.id) as [number, number];
    const blocker = mineOf(m).battlefield[0]!.id;
    const combat = (on: boolean): ServerFrame =>
      stateDelta({
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: on
            ? { t: 'combat', atk: [[first], [second]], def: [[1, mineOf(m).id], [1, mineOf(m).id]], blk: [[blocker], []], pblk: [[blocker], []] }
            : null,
        },
      });
    const arrow = (key: string) => overlayOf(canvas).querySelector(`[data-testid="stack-target-arrow"][data-key="${key}"]`);
    s.send(phaseDelta('COMBAT_DAMAGE', theirsOf(m).id));
    s.send(attackingDelta([first, second]));
    s.send(combat(true));
    await waitFor(() => expect([arrow(`combat:${first}`), arrow(`combat:${second}`), arrow(`block:${blocker}:${first}`)]).not.toContain(null));

    // `ram.ts` hides the creature's own element the moment its copy sets off.
    cardEl(canvas, first).setAttribute(RAMMING_ATTR, '');
    await waitFor(() => expect(arrow(`combat:${first}`)).toBeNull());
    expect(arrow(`block:${blocker}:${first}`), 'the block on it goes with it').toBeNull();
    expect(arrow(`combat:${second}`), 'the one still waiting to ram keeps its arrow').not.toBeNull();

    // Home again, and the board repainted: still gone, for as long as this combat stands.
    cardEl(canvas, first).removeAttribute(RAMMING_ATTR);
    s.send(phaseDelta('COMBAT_END', theirsOf(m).id));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_END'));
    await frame();
    expect(arrow(`combat:${first}`)).toBeNull();
    expect(arrow(`combat:${second}`)).not.toBeNull();

    // A later combat draws the same creature’s arrow again.
    s.send(combat(false));
    await waitFor(() => expect(arrow(`combat:${second}`)).toBeNull());
    s.send(combat(true));
    await waitFor(() => expect(arrow(`combat:${first}`)).not.toBeNull());
  });
});

/* ── X1/W14 — attacking a planeswalker or a face by drag ─────────────── */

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
const retypeDelta = (id: number, core: string[], sub: string[] = []): ServerFrame =>
  stateDelta({
    [cardStateKeyOf(id)]: { _type: 4, _id: id * 16, Type: { t: 'cardtype', sup: [], core, sub, all: false, exc: [] } },
  });

describe('X1/W14 — a drop on a planeswalker or a face attacks it; the defender’s frame goes first', () => {
  /** Declaring attackers, with the opponent's first battlefield card retyped a planeswalker. */
  async function attackingBoard() {
    const ctx = await declaringAttackersBoard();
    const { s, m } = ctx;
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    const pw = theirsOf(m).battlefield[0]!.id;
    s.send(retypeDelta(pw, ['Planeswalker'], ['Jace']));
    await untilMatch(m, () => expect(theirsOf(m).battlefield.find((c) => c.id === pw)!.card.typeLine).toContain('Planeswalker'));
    // The live window itself, bar included — a defender (card or player) is
    // only ever offered while Forge's own bar for this exact window is live,
    // never merely because the phase changed and the actionable set named
    // this seat's own creatures.
    for (const f of notify([prompt('Declare attackers'), attackBar(), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    return { ...ctx, attacker, pw };
  }

  it('a drop on the opponent’s planeswalker sends selectCard(pw), then selectCard(attacker)', async () => {
    const { s, m, canvas, attacker, pw } = await attackingBoard();
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(pw)).toBe(true));
    holdBoardClock();
    drag(cardEl(canvas, attacker), cardEl(canvas, pw));
    // Only the defender's click until Forge marks the planeswalker current (`InputAttack.setCurrentDefender`).
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', pw]]);
    s.send(highlight([pw], true));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', pw],
      ['selectCard', attacker],
    ]);
  });

  it('if Forge never marks the planeswalker, the attacker’s click is never sent', async () => {
    const { s, m, canvas, attacker, pw } = await attackingBoard();
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(pw)).toBe(true));
    holdBoardClock();
    drag(cardEl(canvas, attacker), cardEl(canvas, pw));
    await s.untilClientFrames(1);
    // Past the wait: sending the attacker now would declare it against whatever was current before.
    vi.advanceTimersByTime(MARK_WAIT_MS);
    expect(await sent(s, m)).toEqual([['selectCard', pw]]);
  });

  it('a drop on the opponent’s face sends selectPlayer, then selectCard once Forge marks them', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    const opponent = theirsOf(m).id;
    holdBoardClock();
    drag(cardEl(canvas, attacker), faceEl(canvas, opponent));
    await s.untilClientFrames(1);
    s.send(highlightPlayers([opponent], true));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectPlayer', opponent],
      ['selectCard', attacker],
    ]);
  });

  it('a drop on the face Forge already has as the defender sends only the attacker', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    const opponent = theirsOf(m).id;
    s.send(highlightPlayers([opponent], true));
    await untilMatch(m, () => expect(m.highlightedPlayers?.has(opponent)).toBe(true));
    drag(cardEl(canvas, attacker), faceEl(canvas, opponent));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', attacker]]);
  });

  it('a drop on the defender it already attacks sends nothing — Forge would toggle it off', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    const opponent = theirsOf(m).id;
    // Already declared: Forge's own CombatView says this band's defender is the opponent.
    s.send(
      stateDelta({
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: { t: 'combat', atk: [[attacker]], def: [[1, opponent]], blk: [[]], pblk: [[]] },
        },
      }),
    );
    await untilMatch(m, () => expect(attackAssignment(m, attacker, { kind: 'player', id: opponent })).toBe('already'));
    drag(cardEl(canvas, attacker), faceEl(canvas, opponent));
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * The operator, 2026-10-19: "when i draw a box to select a number of
 * creatures, i still want to select where the arrow goes rather than having
 * them auto-select a target … if i have 10 creatures and i draw a box, they
 * might all get auto-targeted to a planeswalker on board." A box that declares
 * while Forge offers more than one defender holds its group; the next press
 * says which defender, and only then does anything leave.
 */
describe('a box with a choice of defender is aimed before anything is sent', () => {
  /** Declaring attackers in Forge's live window; with `planeswalker`, the opponent's first card retyped one. */
  async function boxBoard({ planeswalker }: { planeswalker: boolean }) {
    const ctx = await declaringAttackersBoard();
    const { s, m, canvas } = ctx;
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [a, b, far] = [mine[0]!, mine[1]!, mine[2]!];
    const pw = theirsOf(m).battlefield[0]!.id;
    if (planeswalker) {
      s.send(retypeDelta(pw, ['Planeswalker'], ['Jace']));
      await untilMatch(m, () => expect(theirsOf(m).battlefield.find((c) => c.id === pw)!.card.typeLine).toContain('Planeswalker'));
    }
    for (const f of notify([prompt('Declare attackers'), attackBar(), actionable([a, b, far])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(far)).toBe(true));
    if (planeswalker) await untilMatch(m, () => expect(boardInteraction(m).selectable.has(pw)).toBe(true));
    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(cardEl(canvas, a), 120, 120);
    boxAt(cardEl(canvas, b), 180, 120);
    boxAt(cardEl(canvas, far), 600, 400);
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    /** A box over `a` and `b`, released on empty table. */
    const sweep = (): void => {
      fireEvent.pointerDown(zone, { button: 0, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(zone, { clientX: 300, clientY: 300 });
      fireEvent.pointerUp(zone, { clientX: 300, clientY: 300 });
    };
    /** A press and its click, the way a mouse makes them. */
    const press = (el: HTMLElement, button = 0): void => {
      fireEvent.pointerDown(el, { button, clientX: 400, clientY: 40 });
      fireEvent.pointerUp(el, { button, clientX: 400, clientY: 40 });
      if (button === 0) fireEvent.click(el, { detail: 1 });
    };
    const pending = (): number[] =>
      [...canvas.querySelectorAll('[data-attack-pending]')].map((el) => Number(el.getAttribute('data-board-card') ?? el.getAttribute('data-card-id')));
    return { ...ctx, a, b, far, pw, opponent: theirsOf(m).id, zone, sweep, press, pending };
  }

  it('the box sends nothing: the group is marked and an arrow leaves it, following the pointer', async () => {
    const { s, m, canvas, a, b, zone, sweep, pending } = await boxBoard({ planeswalker: true });
    sweep();
    expect(pending().sort()).toEqual([a, b].sort());
    fireEvent.pointerMove(zone, { clientX: 500, clientY: 50 });
    const arrow = overlayOf(canvas).querySelector('[data-testid="targeter"]');
    expect(arrow, 'the aiming arrow is drawn').not.toBeNull();
    expect(arrow!.getAttribute('data-mode')).toBe('drag');
    expect(await s.framesFrom(m), 'nothing has left').toHaveLength(0);
  });

  it('a press on the opponent’s face: selectPlayer, then every boxed attacker once Forge marks them', async () => {
    const { s, m, canvas, a, b, opponent, sweep, press, pending } = await boxBoard({ planeswalker: true });
    holdBoardClock();
    sweep();
    fireEvent.pointerMove(faceEl(canvas, opponent), { clientX: 400, clientY: 40 });
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')!.getAttribute('data-target'), 'the tip snaps to the face').toBe(`player:${opponent}`);
    press(faceEl(canvas, opponent));
    await s.untilClientFrames(1);
    expect(await sent(s, m), 'the defender alone, and the face’s own click swallowed').toEqual([['selectPlayer', opponent]]);
    expect(pending(), 'the group is let go at the press').toEqual([]);
    s.send(highlightPlayers([opponent], true));
    await s.untilClientFrames(3);
    expect(await sent(s, m)).toEqual([
      ['selectPlayer', opponent],
      ['selectCard', a],
      ['selectCard', b],
    ]);
  });

  it('a press on the planeswalker: selectCard(pw), then every boxed attacker once Forge marks it', async () => {
    const { s, m, canvas, a, b, pw, sweep, press } = await boxBoard({ planeswalker: true });
    holdBoardClock();
    sweep();
    press(cardEl(canvas, pw));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', pw]]);
    s.send(highlight([pw], true));
    await s.untilClientFrames(3);
    expect(await sent(s, m)).toEqual([
      ['selectCard', pw],
      ['selectCard', a],
      ['selectCard', b],
    ]);
  });

  it('the defender Forge already has current: only the attackers go', async () => {
    const { s, m, canvas, a, b, opponent, sweep, press } = await boxBoard({ planeswalker: true });
    s.send(highlightPlayers([opponent], true));
    await untilMatch(m, () => expect(m.highlightedPlayers?.has(opponent)).toBe(true));
    sweep();
    press(faceEl(canvas, opponent));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', a],
      ['selectCard', b],
    ]);
  });

  it('Escape, a press on empty table, or a right-click drops the group and sends nothing', async () => {
    const { s, m, canvas, zone, sweep, press, pending } = await boxBoard({ planeswalker: true });
    sweep();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(pending()).toEqual([]);
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')).toBeNull();
    sweep();
    press(zone);
    expect(pending()).toEqual([]);
    sweep();
    press(zone, 2);
    expect(pending()).toEqual([]);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a press on another of this seat’s creatures drops the group, and is not a click on it either', async () => {
    const { s, m, canvas, far, sweep, press, pending } = await boxBoard({ planeswalker: true });
    sweep();
    press(cardEl(canvas, far));
    expect(pending()).toEqual([]);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('the group never outlives the declare window: Forge moving on drops it', async () => {
    const { s, m, canvas, sweep, pending } = await boxBoard({ planeswalker: true });
    sweep();
    expect(pending()).toHaveLength(2);
    await deliver(s, m, [phaseDelta('COMBAT_DECLARE_BLOCKERS', mineOf(m).id)]);
    expect(pending()).toEqual([]);
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')).toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('the opponent the only defender: the box declares at once, as before', async () => {
    const { s, m, a, b, sweep, pending } = await boxBoard({ planeswalker: false });
    sweep();
    expect(pending()).toEqual([]);
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', a],
      ['selectCard', b],
    ]);
  });

  it('a box over only declared attackers still pulls them back at once, planeswalker or not', async () => {
    const { s, m, a, b, sweep, pending } = await boxBoard({ planeswalker: true });
    await deliver(s, m, [attackingDelta([a, b])]);
    sweep();
    expect(pending()).toEqual([]);
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', a],
      ['selectCard', b],
    ]);
  });
});

/*
 * The operator, 2026-10-15: "when dragging a card to draw an arrow, if
 * hovering over the card itself it weirdly draws an arrow to the top of the
 * card. let's not allow arrows to snap to things that are not valid targets."
 * The tip snaps only to what the release would send as a target; over the
 * arrow's own source there is no arrow at all.
 */
describe('the arrow snaps only to a target the release would send', () => {
  /** The tip of the one targeter, off its shaft's `M x1 y1 Q cx cy x2 y2`. */
  const tipOf = (overlay: HTMLElement): { x: number; y: number } => {
    const d = overlay.querySelector('[data-testid="targeter"] path')!.getAttribute('d')!;
    const [x, y] = d.trim().split(/\s+/).slice(-2).map(Number) as [number, number];
    return { x, y };
  };

  async function attackers() {
    const ctx = await declaringAttackersBoard();
    const { s, m, canvas } = ctx;
    const [attacker, other] = mineOf(m).battlefield.filter((c) => !c.tapped).map((c) => c.id) as [number, number];
    for (const f of notify([prompt('Declare attackers'), attackBar(), actionable([attacker, other])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(other)).toBe(true));
    const overlay = overlayOf(canvas);
    boxAt(overlay, 0, 0, 800, 600);
    boxAt(cardEl(canvas, attacker), 100, 300, 80, 112);
    boxAt(cardEl(canvas, other), 300, 300, 80, 112);
    return { ...ctx, overlay, attacker, other };
  }

  it('an attacker dragged and still over itself draws no arrow — never one into its own top edge', async () => {
    const { s, m, canvas, overlay, attacker } = await attackers();
    fireEvent.pointerDown(cardEl(canvas, attacker), { button: 0, clientX: 140, clientY: 400 });
    fireEvent.pointerMove(cardEl(canvas, attacker), { clientX: 150, clientY: 330 });
    await frame();
    const arrow = overlay.querySelector<SVGElement>('[data-testid="targeter"]');
    expect(arrow === null ? null : { target: arrow.dataset.target, snapped: arrow.dataset.snapped, tip: tipOf(overlay) }).toBeNull();
    fireEvent.pointerCancel(window);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('another of this seat’s attackers is no target: the tip follows the pointer, and the drop declares the dragged one only', async () => {
    const { s, m, canvas, overlay, attacker, other } = await attackers();
    fireEvent.pointerDown(cardEl(canvas, attacker), { button: 0, clientX: 140, clientY: 400 });
    fireEvent.pointerMove(cardEl(canvas, other), { clientX: 330, clientY: 350 });
    const arrow = await waitFor(() => overlay.querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.target).toBeUndefined();
    expect(arrow.dataset.snapped).toBeUndefined();
    expect(tipOf(overlay)).toEqual({ x: 330, y: 350 });
    fireEvent.pointerUp(cardEl(canvas, other), { clientX: 330, clientY: 350 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', attacker]]);
  });

  it('inside a selection that offers the source too, the source is never its own target; the other offered card is', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const [source, target] = mineOf(m).battlefield.map((c) => c.id) as [number, number];
    for (const f of notify([prompt('Choose two'), selectables([source, target], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    boxAt(overlay, 0, 0, 800, 600);
    boxAt(cardEl(canvas, source), 100, 300, 80, 112);
    boxAt(cardEl(canvas, target), 300, 300, 80, 112);

    fireEvent.pointerDown(cardEl(canvas, source), { button: 0, clientX: 140, clientY: 400 });
    fireEvent.pointerMove(cardEl(canvas, source), { clientX: 150, clientY: 330 });
    await frame();
    expect(overlay.querySelector('[data-testid="targeter"]'), 'over its own source').toBeNull();

    fireEvent.pointerMove(cardEl(canvas, target), { clientX: 330, clientY: 350 });
    await waitFor(() => expect(overlay.querySelector<SVGElement>('[data-testid="targeter"]')?.dataset.target).toBe(`card:${target}`));

    // Back over the source and let go: the source is used, exactly as before.
    fireEvent.pointerMove(cardEl(canvas, source), { clientX: 150, clientY: 330 });
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull());
    fireEvent.pointerUp(cardEl(canvas, source), { clientX: 150, clientY: 330 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', source]]);
  });

  it('click targeting: the pointer over the card the arrow leaves from draws no arrow', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const spell = mineOf(m).battlefield[0]!.id;
    const theirs = theirsOf(m).battlefield[0]!.id;
    for (const f of notify([prompt('Priority'), actionable([spell])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(spell)).toBe(true));
    fireEvent.click(cardEl(canvas, spell).querySelector('button')!);
    await untilMatch(m, () => expect(m.lastSelectedCard).toBe(spell));
    // A selection that may take the source itself.
    for (const f of notify([prompt('Choose a target'), selectables([spell, theirs], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    boxAt(overlay, 0, 0, 800, 600);
    boxAt(cardEl(canvas, spell), 100, 300, 80, 112);
    boxAt(cardEl(canvas, theirs), 300, 40, 80, 112);

    fireEvent.pointerMove(cardEl(canvas, theirs), { clientX: 330, clientY: 90 });
    await waitFor(() => expect(overlay.querySelector<SVGElement>('[data-testid="targeter"]')?.dataset.target).toBe(`card:${theirs}`));
    fireEvent.pointerMove(cardEl(canvas, spell), { clientX: 150, clientY: 330 });
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull());
    expect(await sent(s, m)).toEqual([['selectCard', spell]]);
  });
});

/* ── §B.4 — the arrow draws for click targeting too ──────────────────── */

describe('§B.4 — the arrow follows the pointer for CLICK targeting', () => {
  it('after a click opens a selection, a bare pointer move draws the arrow and sends nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const spell = mine[0]!;
    // The player clicks the card to cast it…
    for (const f of notify([prompt('Priority'), actionable([spell])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(spell)).toBe(true));
    fireEvent.click(cardEl(canvas, spell).querySelector('button')!);
    await untilMatch(m, () => expect(m.lastSelectedCard).toBe(spell));
    // …and Forge answers with the target selection. No drag: just the pointer.
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    const overlay = overlayOf(canvas);
    expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull();
    fireEvent.pointerMove(canvas.querySelector('[data-zone="stack"]') ?? canvas, { clientX: 150, clientY: 120 });
    const arrow = await waitFor(() => overlay.querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.mode).toBe('click');
    expect(arrow.dataset.source).toBe(String(spell));
    expect(arrow.dataset.snapped).toBeUndefined();

    // Over the one card Forge offered: the same snap the drag gets.
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    await waitFor(() =>
      expect(overlay.querySelector<SVGElement>('[data-testid="targeter"]')!.dataset.target).toBe(`card:${theirs[0]}`),
    );
    expect(overlay.querySelector<SVGElement>('[data-testid="targeter"]')!.dataset.snapped).toBe('true');

    // Pointing is not acting: exactly the one frame the click sent.
    expect(await sent(s, m)).toEqual([['selectCard', spell]]);
  });

  /**
   * Item 17.1 — the operator: *"by default it points at player portraits
   * which doesnt make sense at all."* `boardInteraction` makes BOTH players
   * selectable for the whole of an open selection (its own header: "the
   * players a selection input will take", read off `view.players`, not off
   * what is under the pointer) — so a portrait being a LEGAL target is not by
   * itself what draws the arrow at one. This is the actual bug, reproduced:
   * `[data-testid="player"]` is the WHOLE seat (`PlayerArea`'s outer
   * `<section>`, `Board.tsx`) — hand, battlefield, everything — not the
   * portrait, and `targetUnder` used to match on it directly. Hovering their
   * seat's own furniture (their name, in this case — not their face) used to
   * snap the arrow to them; `targets.ts`'s `targetUnder` narrows the hit-test
   * to `data-player-face` alone, and this pins it.
   */
  it('a player is a legal target for the whole selection, but the arrow only snaps to their FACE — never their whole seat by default', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(true));
    fireEvent.click(cardEl(canvas, mine[0]!).querySelector('button')!);
    // No cards named at all — Forge is asking for a PLAYER.
    for (const f of notify([prompt('Choose a target'), selectables([], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(boardInteraction(m).selectablePlayers.size, 'both seats are legal targets throughout the selection').toBeGreaterThan(0);

    // Their SEAT's own furniture — the name beside their face — never their
    // face itself: `[data-testid="player"]` wraps this too, which is exactly
    // the over-wide match this test pins closed.
    const them = theirsOf(m).id;
    const theirSeat = canvas.querySelector<HTMLElement>(`[data-testid="player"][data-player-id="${them}"]`)!;
    const theirName = theirSeat.querySelector<HTMLElement>('.seat__name')!;
    fireEvent.pointerMove(theirName, { clientX: 150, clientY: 120 });
    const loose = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(loose.dataset.target, 'their name is inside their seat, but it is not their FACE').toBeUndefined();
    expect(loose.dataset.snapped).toBeUndefined();

    // The face element itself still snaps it — a real point, not a default.
    fireEvent.pointerMove(faceEl(canvas, them), { clientX: 220, clientY: 180 });
    await waitFor(() =>
      expect(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!.dataset.target).toBe(`player:${them}`),
    );
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);
  });

  it('the click arrow goes when the selection does, and the pointer leaving the canvas takes it too', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(true));
    fireEvent.click(cardEl(canvas, mine[0]!).querySelector('button')!);
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const overlay = overlayOf(canvas);
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).not.toBeNull());

    // Off the canvas: no tip to draw to.
    fireEvent.pointerMove(document.body, { clientX: 5, clientY: 5 });
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull());

    // Back on, then Forge closes the selection: the tail is dropped with the
    // input that took the click, so nothing is drawn from a stale origin.
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).not.toBeNull());
    s.send(parseServerFrame({ kind: 'notify', method: 'clearSelectables' }));
    await untilMatch(m, () => expect(m.selectables).toBeNull());
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 222, clientY: 182 });
    await waitFor(() => expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull());
    expect(m.lastSelectedCard).toBeNull();
  });

  it('no click of ours: the tail is the stack’s own source — what a triggered ability targets FROM', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    // A selection with no preceding click of ours: the ability put itself on
    // the stack, so its source card is the only sensible tail.
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(m.lastSelectedCard).toBeNull();
    const origin = stackOrigin(m, canvas);
    expect(origin).not.toBeNull();

    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.mode).toBe('click');
    expect(arrow.dataset.source).toBe(String(origin));
    expect(await sent(s, m)).toEqual([]);
  });

  /**
   * W17 — the ledger's own diagnosis (`playtest-ledger.md`): "the arrow's
   * origin falls back to (0,0)-ish when its source has no element." World
   * Breaker's own "when you cast this spell" trigger needs its target while
   * World Breaker is still ON THE STACK — no battlefield element, no hand
   * element, nothing `cardBox` can find (`StackItem` in `../../Board.tsx`
   * carries `data-stack-id`, never `data-card-id`/`data-board-card`). The
   * tail must fall back to the STACK ITEM's own element, never a point.
   */
  it('W17 — the source card has no board element yet (still on the stack): the tail is the stack item, never a fallback point', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const SOURCE_ID = 9001;
    const STACK_ID = 9101;
    // A stack-resident source with no board element of its own — the card is
    // mid-cast, in no zone the board draws. A brand-new StackItem object
    // goes through `newObjects`, never `objectDeltas`: the client has not
    // seen this id before, and a delta to an unknown object is skipped
    // outright (`fold.ts` rule 4).
    seq += 1;
    s.send(
      parseServerFrame({
        kind: 'notify',
        method: 'applyDelta',
        payload: {
          packet: {
            seq,
            checksum: 0,
            checksumProperties: [],
            newObjects: {
              [String((2 << 28) | STACK_ID)]: { _type: 2, _id: STACK_ID, SourceCard: { t: 'int', v: SOURCE_ID } },
            },
            objectDeltas: {},
            events: [],
          },
        },
      }),
    );
    s.send(stateDelta({ [GAME_KEY]: { _type: 3, _id: 1, Stack: { t: 'list', v: [{ t: 'int', v: STACK_ID }] } } }));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    expect(m.view!.stack[0]!.sourceCardId, 'the synthetic stack item carries its source id').toBe(SOURCE_ID);
    expect(canvas.querySelector(`[data-board-card="${SOURCE_ID}"]`), 'the source has no board element').toBeNull();
    const stackEl = await waitFor(() => canvas.querySelector<HTMLElement>(`[data-stack-id="${STACK_ID}"]`)!);
    boxAt(stackEl, 500, 10, 120, 40); // centre (560, 30) — jsdom has no layout otherwise.

    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(m.lastSelectedCard).toBeNull();

    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.mode).toBe('click');
    expect(arrow.dataset.source).toBe(String(SOURCE_ID));
    // The tail sits at the stack item's own box centre — never (0,0), never
    // the overlay's own corner.
    expect(arrow.querySelector('path')!.getAttribute('d')).toMatch(/^M 560 30 Q /);
    expect(await sent(s, m)).toEqual([]);
  });

  it('an opponent’s spell asks this seat to choose: the tail is that spell’s stack item, not the card this seat clicked last', async () => {
    const { s, m, canvas } = await gestureBoard();
    const clicked = mineOf(m).hand![0]!.id;
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    // A click of this seat's own, turns ago: on record, and nothing to do with what comes next.
    for (const f of notify([prompt('Priority'), actionable([clicked])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    selectCard(m, clicked);
    expect(m.lastSelectedCard).toBe(clicked);
    boxAt(cardEl(canvas, clicked), 100, 400);

    const SPELL = 9001;
    const STACK_ID = 9101;
    seq += 1;
    s.send(
      parseServerFrame({
        kind: 'notify',
        method: 'applyDelta',
        payload: {
          packet: {
            seq,
            checksum: 0,
            checksumProperties: [],
            newObjects: { [String((2 << 28) | STACK_ID)]: { _type: 2, _id: STACK_ID, SourceCard: { t: 'int', v: SPELL } } },
            objectDeltas: {},
            events: [],
          },
        },
      }),
    );
    s.send(stateDelta({ [GAME_KEY]: { _type: 3, _id: 1, Stack: { t: 'list', v: [{ t: 'int', v: STACK_ID }] } } }));
    const item = await waitFor(() => {
      const el = canvas.querySelector<HTMLElement>(`[data-stack-id="${STACK_ID}"]`);
      expect(el).not.toBeNull();
      return el!;
    });
    boxAt(item, 500, 10, 120, 40); // centre (560, 30)
    // The spell's own question, as Forge announces it: the prompt names the spell.
    for (const f of notify([promptFor('Sacrifice a land', SPELL), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.source).toBe(String(SPELL));
    expect(arrow.querySelector('path')!.getAttribute('d'), 'from the spell on the stack, not from the card clicked turns ago').toMatch(/^M 560 30 Q /);
  });

  it('the cleanup discard — a choice with no source — draws no arrow, not even from the card clicked last', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    const clicked = hand[0]!;
    // Her own click, earlier: a land drop or a cast. On record until Forge asks about something else.
    for (const f of notify([prompt('Priority'), actionable([clicked])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    selectCard(m, clicked);
    expect(m.lastSelectedCard).toBe(clicked);
    for (const id of hand) boxAt(cardEl(canvas, id), 100 + 50 * hand.indexOf(id), 400);
    // Forge's cleanup discard: `InputSelectCardsFromList` with no spell ability, so its prompt names no card.
    for (const f of notify([prompt('Cleanup Phase\nSelect 1 card(s) to discard to bring your hand down to the maximum of 7 cards.'), selectables(hand, 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(m.promptCard).toBeNull();
    // Both tails `clickOrigin` could reach are on record — the last click and the fixture's stack
    // source — and neither is drawn: a pick among her own hand is not aiming.
    expect(m.lastSelectedCard).toBe(clicked);
    expect(stackOrigin(m, canvas)).not.toBeNull();

    fireEvent.pointerMove(cardEl(canvas, hand[1]!), { clientX: 170, clientY: 420 });
    await frame();
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]'), 'nothing is being aimed: no arrow').toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(1); // the one click, nothing from the hover
  });

  /**
   * The operator, 2026-10-19, on Bone Shards ("As an additional cost to cast this spell, sacrifice a
   * creature or discard a card. Destroy target creature or planeswalker."): Forge then asked the target first
   * and the sacrifice after it (a sacrifice is now chosen first; a tap or exile cost is still picked after the
   * targets, rule 601.2c before 601.2h). The sacrifice drew the same aiming arrow from the
   * spell as the target had and showed nothing of the target, so the target looked unchosen — *"it seems
   * like no target was selected for the cast?"*. The prompt says which is which (`selection.targets`) and
   * what the spell is aimed at while its cost is picked (`selection.aimed`).
   */
  it('a cost picked after the target draws no aiming arrow, and shows the target already chosen', async () => {
    const { s, m, canvas } = await gestureBoard();
    const spell = mineOf(m).hand![0]!.id;
    const mine = mineOf(m).battlefield[0]!.id;
    const theirs = theirsOf(m).battlefield[0]!.id;
    boxAt(cardEl(canvas, spell), 100, 400);
    boxAt(cardEl(canvas, mine), 200, 300);
    boxAt(cardEl(canvas, theirs), 300, 50);
    const promptOf = (message: string, selection: unknown) =>
      parseServerFrame({ kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message, card: { kind: 'card', id: spell }, selection });

    // The target: a target choice, which aims.
    for (const f of notify([selectables([mine, theirs], 1, 1), promptOf('Select target creature or planeswalker', { targets: true })])) s.send(f);
    await untilMatch(m, () => expect(m.promptSelection?.targets).toBe(true));
    fireEvent.pointerMove(cardEl(canvas, theirs), { clientX: 310, clientY: 70 });
    const aiming = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(aiming.dataset.mode).toBe('click');
    expect(aiming.dataset.source).toBe(String(spell));

    // The sacrifice, after the target was chosen: a pick, aimed at nothing — and the spell's target shows.
    s.send(parseServerFrame({ kind: 'notify', method: 'clearSelectables' }));
    for (const f of notify([selectables([mine], 1, 1), promptOf('Select creature to sacrifice (1 left)', { targets: false, aimed: [{ kind: 'card', id: theirs }] })])) s.send(f);
    await untilMatch(m, () => expect(m.promptSelection?.targets).toBe(false));
    fireEvent.pointerMove(cardEl(canvas, mine), { clientX: 210, clientY: 320 });
    await frame();
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]'), 'the sacrifice is not aimed: no aiming arrow').toBeNull();
    const aimed = [...overlayOf(canvas).querySelectorAll('[data-testid="stack-target-arrow"][data-role="aim"]')].map((e) => e.getAttribute('data-key'));
    expect(aimed, 'the target already chosen shows, from the spell').toEqual([`aim:card:${theirs}`]);
    expect(overlayOf(canvas).querySelector('[data-role="aim"] path')!.getAttribute('d'), 'from the spell').toMatch(/^M 120 428 Q /);
    expect(await sent(s, m)).toEqual([]);

    // The cast goes on: the pick closes, priority comes back, and the aimed arrow goes with it.
    s.send(parseServerFrame({ kind: 'notify', method: 'clearSelectables' }));
    s.send(prompt('Priority'));
    await untilMatch(m, () => expect(m.promptSelection).toBeNull());
    fireEvent.pointerMove(canvas, { clientX: 5, clientY: 5 });
    await frame();
    expect(overlayOf(canvas).querySelector('[data-role="aim"]'), 'nothing aimed is left behind').toBeNull();
  });

  /**
   * The operator, 2026-10-21, on Conflagrate: *"when a card like conflagerate looks for multiple targets
   * lets make sure the arrows stay on target as they are placed. at the moment, i clicked on the first
   * target, then the arrow just snapped back to my mouse for the following target."* Forge marks each
   * target as it is chosen and unmarks one taken back (`InputSelectTargets` `addTarget`/`removeTarget`),
   * all inside the one open target choice.
   */
  it('a target choice keeps an arrow on every target already chosen while the next one is aimed', async () => {
    const { s, m, canvas } = await gestureBoard();
    const spell = mineOf(m).hand![0]!.id;
    const [first, second] = theirsOf(m).battlefield.map((c) => c.id);
    boxAt(cardEl(canvas, spell), 100, 400);
    boxAt(cardEl(canvas, first!), 300, 50);
    boxAt(cardEl(canvas, second!), 400, 50);
    boxAt(faceEl(canvas, 1), 500, 10);
    const aimed = () => [...overlayOf(canvas).querySelectorAll('[data-testid="stack-target-arrow"][data-role="aim"]')].map((e) => e.getAttribute('data-key')).sort();
    const target = (message: string) =>
      parseServerFrame({ kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message, card: { kind: 'card', id: spell }, selection: { targets: true } });

    for (const f of notify([selectables([first!, second!], 0, 3), target('Select targets to distribute damage among')])) s.send(f);
    await untilMatch(m, () => expect(m.promptSelection?.targets).toBe(true));
    fireEvent.pointerMove(cardEl(canvas, first!), { clientX: 310, clientY: 70 });
    await waitFor(() => expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')).not.toBeNull());
    expect(aimed(), 'nothing chosen yet').toEqual([]);

    // The first target is chosen: its arrow stays, and the next is aimed from the same spell.
    s.send(highlight([first!], true));
    s.send(target('Select targets to distribute damage among (1 chosen)'));
    await untilMatch(m, () => expect(m.highlighted?.has(first!)).toBe(true));
    fireEvent.pointerMove(cardEl(canvas, second!), { clientX: 410, clientY: 70 });
    await waitFor(() => expect(aimed()).toEqual([`aim:card:${first}`]));
    expect(overlayOf(canvas).querySelector('[data-role="aim"] path')!.getAttribute('d'), 'from the spell').toMatch(/^M 120 428 Q /);
    const following = overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!;
    expect(following.dataset.target, 'a fresh arrow follows the pointer').toBe(`card:${second}`);

    // A player too.
    s.send(highlightPlayers([1], true));
    await untilMatch(m, () => expect(m.highlightedPlayers?.has(1)).toBe(true));
    fireEvent.pointerMove(canvas, { clientX: 5, clientY: 5 });
    await waitFor(() => expect(aimed()).toEqual([`aim:card:${first}`, 'aim:player:1']));

    // A target taken back loses its arrow.
    s.send(highlight([first!], false));
    await untilMatch(m, () => expect(m.highlighted?.has(first!)).toBe(false));
    fireEvent.pointerMove(canvas, { clientX: 6, clientY: 6 });
    await waitFor(() => expect(aimed()).toEqual(['aim:player:1']));

    // Done: Forge unmarks the lot and the choice closes — every arrow goes with it.
    s.send(highlightPlayers([1], false));
    s.send(parseServerFrame({ kind: 'notify', method: 'clearSelectables' }));
    s.send(prompt('Priority'));
    await untilMatch(m, () => expect(m.promptSelection).toBeNull());
    fireEvent.pointerMove(canvas, { clientX: 7, clientY: 7 });
    await frame();
    expect(aimed(), 'nothing aimed is left behind').toEqual([]);
    expect(await sent(s, m)).toEqual([]);
  });

  it('with nothing to draw from, the pointer draws no arrow', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(m.lastSelectedCard).toBeNull();
    // Every stack source's own card AND its stack item taken out of the DOM
    // (W17's fallback reaches the stack item itself, so both have to be gone
    // for there to be truly nothing to draw from): the tail has nowhere to
    // start, and a tail from nowhere is not guidance.
    for (const item of m.view!.stack) {
      if (item.sourceCardId !== null) canvas.querySelector(`[data-board-card="${item.sourceCardId}"]`)?.remove();
      canvas.querySelector(`[data-stack-id="${item.id}"]`)?.remove();
    }
    expect(stackOrigin(m, canvas)).toBeNull();

    fireEvent.pointerMove(theirsOf(m).battlefield[1] === undefined ? canvas : cardEl(canvas, theirs[1]!), {
      clientX: 220,
      clientY: 180,
    });
    await frame();
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')).toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/**
 * The first stack entry whose source card is actually drawn on the board — the
 * same walk `install.ts`'s `clickOrigin` does, written out so the case asserts
 * against a value it computed rather than a guess.
 */
function stackOrigin(m: LiveMatch, canvas: HTMLElement): number | null {
  for (const item of m.view!.stack) {
    if (item.sourceCardId === null) continue;
    if (canvas.querySelector(`[data-board-card="${item.sourceCardId}"]`) !== null) return item.sourceCardId;
  }
  return null;
}

/* ── wave 32 Q7 — a spell on the stack is a target ───────────────────── */

describe('Q7 — a "select target spell" question takes an arrow to the stack item', () => {
  /** Mana Leak's question: a mandatory getChoices over StackItemViews, min = max = 1. */
  const spellAsk = (callId: string, ids: number[]) =>
    parseServerFrame({
      kind: 'ask',
      callId,
      method: 'getChoices',
      message: 'Select target spell',
      min: 1,
      max: 1,
      choices: ids.map((id) => ({ key: `si-${id}`, label: `Spell ${id}`, ref: { kind: 'stackItem', id } })),
      selected: [],
    });

  /**
   * §S: the stack is a non-visual anchor now — `live/placed.ts` draws a real
   * item's `[data-stack-id]` into the overlay root, which is where these
   * synthetic ones go too, matching real geometry.
   */
  function stackItems(canvas: HTMLElement, ids: number[]): Record<number, HTMLElement> {
    const root = overlayOf(canvas);
    const out: Record<number, HTMLElement> = {};
    for (const id of ids) {
      const el = document.createElement('div');
      el.setAttribute('data-stack-id', String(id));
      root.append(el);
      out[id] = el;
    }
    return out;
  }

  const replies = async (s: ReplayServer, m: LiveMatch) =>
    (await s.framesFrom(m)).map((f) => (f.ok && f.value.kind === 'reply' ? [f.value.method, f.value.result] : f));

  it('a drag from the table onto the stack item answers the question with that item, and the arrow snaps to it', async () => {
    const { s, m, canvas } = await gestureBoard();
    const [wanted, other] = [701, 702];
    const items = stackItems(canvas, [wanted, other]);
    s.send(spellAsk('c-leak', [wanted, other]));
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));

    boxAt(overlayOf(canvas), 0, 0, 800, 600);
    boxAt(items[wanted]!, 300, 100, 200, 60);
    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 40, clientY: 400 });
    fireEvent.pointerMove(items[wanted]!, { clientX: 320, clientY: 120 });
    const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.target).toBe(`stack:${wanted}`);
    expect(arrow.dataset.snapped).toBe('true');
    fireEvent.pointerUp(items[wanted]!, { clientX: 320, clientY: 120 });

    await s.untilClientFrames(1);
    expect(await replies(s, m)).toEqual([['getChoices', [`si-${wanted}`]]]);
  });

  it('a plain click on the stack item answers it too', async () => {
    const { s, m, canvas } = await gestureBoard();
    const items = stackItems(canvas, [701, 702]);
    s.send(spellAsk('c-leak', [701, 702]));
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));

    fireEvent.pointerDown(items[702]!, { button: 0, clientX: 300, clientY: 100 });
    fireEvent.pointerUp(items[702]!, { clientX: 300, clientY: 100 });
    await s.untilClientFrames(1);
    expect(await replies(s, m)).toEqual([['getChoices', ['si-702']]]);
  });

  it('a release on a stack item the question did NOT name sends nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const items = stackItems(canvas, [701, 999]);
    s.send(spellAsk('c-leak', [701, 702]));
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));

    const zone = canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!;
    fireEvent.pointerDown(zone, { button: 0, clientX: 40, clientY: 400 });
    fireEvent.pointerMove(items[999]!, { clientX: 320, clientY: 120 });
    fireEvent.pointerUp(items[999]!, { clientX: 320, clientY: 120 });
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(m.asks).toHaveLength(1);
  });

  it('with no question open, a press on a stack item starts and sends nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const items = stackItems(canvas, [701]);
    fireEvent.pointerDown(items[701]!, { button: 0, clientX: 300, clientY: 100 });
    fireEvent.pointerUp(items[701]!, { clientX: 300, clientY: 100 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * Casting a hand card. Nothing reaches Forge until the release: a press on a
 * card Forge offered in the VIEWER's own hand lifts it (following the
 * pointer, drawing the cues below), and the release decides, from the
 * card's CURRENT type line, what happens next — see `./cast.ts`'s
 * `needsTarget`.
 */
describe('casting a hand card: nothing reaches Forge until the release', () => {
  it('lifting a card sends nothing while it is lifted, held or click-armed', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!, hand[1]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('lifted');
    expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull();

    fireEvent.pointerMove(document.body, { clientX: 60, clientY: 60 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'still lifted — no settle any more').toBe('lifted');
    expect(cardEl(canvas, hand[0]!).style.left).toBe('400px');
    expect(await s.framesFrom(m), 'nothing sent while merely lifted').toHaveLength(0);

    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    await s.untilClientFrames(1); // the first card's own release

    fireEvent.pointerDown(cardEl(canvas, hand[1]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(cardEl(canvas, hand[1]!), { clientX: 10, clientY: 10 }); // click-arms
    expect(cardEl(canvas, hand[1]!).getAttribute('data-cast-lift'), 'click-armed — still nothing sent').toBe('lifted');
    expect(await s.framesFrom(m)).toHaveLength(1); // unchanged — the second card is only click-armed
  });

  /*
   * AD2: *"when card is dragged out of hand it should show a card that
   * matches the size of what's currently on board. sometimes cards in hand
   * can display bigger."* A hand row's own `--card-w` has no `--card-max`
   * ceiling (`board.css`'s T6 comment), so it can be bigger than the
   * battlefield's; `drawCastLift`'s `'lifted'` pins the battlefield's own
   * value onto the card the instant it lifts, not later.
   */
  it('a lifted card is sized like the battlefield’s own card, not the hand’s', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    // The battlefield's own card size, and the hand's own (bigger) one the lifted card starts with.
    myBattlefield.style.setProperty('--card-w', '64px');
    cardEl(canvas, hand[0]!).style.setProperty('--card-w', '112px');

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('lifted');
    expect(
      cardEl(canvas, hand[0]!).style.getPropertyValue('--card-w'),
      'the battlefield’s size, from the lift — not the hand’s',
    ).toBe('64px');
    expect(await s.framesFrom(m), 'nothing sent yet — the lift alone').toHaveLength(0);
  });

  it('stays the battlefield’s size once the press leaves the hand — it does not shrink back on the way out', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    const myHand = canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"]')!;
    myBattlefield.style.setProperty('--card-w', '64px');
    cardEl(canvas, hand[0]!).style.setProperty('--card-w', '112px');

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).style.getPropertyValue('--card-w'), 'board-sized from the press').toBe('64px');

    // Still over the hand: the reorder preview, board-sized throughout (not re-measured per move).
    fireEvent.pointerMove(myHand, { clientX: 20, clientY: 20 });
    expect(cardEl(canvas, hand[0]!).style.getPropertyValue('--card-w'), 'still board-sized inside the hand').toBe('64px');

    // Crosses out to the battlefield: the mode change to the cast gesture — and the size must not
    // revert to the card's own (bigger) hand value on the way.
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(
      cardEl(canvas, hand[0]!).style.getPropertyValue('--card-w'),
      'still the battlefield’s size once it has left the hand — never the hand’s again',
    ).toBe('64px');
  });

  it('a no-target card released over the viewer’s own battlefield is played, once, at the release point', async () => {
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(BoardModule, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    const board = canvas.querySelector<HTMLElement>('.board')!;
    expect(board.hasAttribute('data-placing'), 'her rows show their columns while it is carried').toBe(true);
    expect(myBattlefield.hasAttribute('data-drop'), 'and nothing outlines the battlefield as a whole').toBe(false);
    expect(cardEl(canvas, hand[0]!).hasAttribute('data-cast-verdict'), 'no text on a lifted card').toBe(false);

    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
    expect(noteSpy).toHaveBeenCalledTimes(1);
    expect(noteSpy).toHaveBeenCalledWith(hand[0], { x: 400, y: 300 }, mineOf(m).hand![0]!.card.typeLine);
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'out of the hand’s row, and not drawn: its stand-in is').toBe('carried');
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${hand[0]}"]`)!;
    expect(standIn.getAttribute('data-cast-lift'), 'it waits where it was let go, not back in the hand').toBe('parked');
    expect(standIn.style.left).toBe('400px');
    expect(standIn.style.top).toBe('300px');
    expect(board.hasAttribute('data-placing'), 'the columns clear with the release').toBe(false);
  });

  it('a no-target card released off the viewer’s own battlefield is played, for its row’s next free space', async () => {
    // The operator, 2026-10-28: "allow players to release permanent cards anywhere, but if they release it in
    // an invalid location, just have the card land in the next avaliable board space." Before w80d this
    // floated the card back and sent nothing.
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(BoardModule, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const board = canvas.querySelector<HTMLElement>('.board')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(board.hasAttribute('data-placing'), 'still in the hand: no columns').toBe(false);
    fireEvent.pointerMove(document.body, { clientX: 900, clientY: 900 });
    expect(board.hasAttribute('data-placing'), 'out of the hand, the same columns wherever it is carried').toBe(true);
    expect(cardEl(canvas, hand[0]!).hasAttribute('data-cast-verdict'), 'no text on a lifted card').toBe(false);

    fireEvent.pointerUp(document.body, { clientX: 900, clientY: 900 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
    expect(noteSpy, 'no point over her battlefield: the row’s next free space').toHaveBeenCalledWith(hand[0], null, mineOf(m).hand![0]!.card.typeLine);
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'never floating back').toBe('carried');
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${hand[0]}"]`)!;
    expect(standIn.style.left, 'it waits where it was let go').toBe('900px');
    expect(board.hasAttribute('data-placing'), 'and the columns are gone').toBe(false);
  });

  it('any card released over the hand reorders it, and nothing is sent, whatever the card is', async () => {
    // Replaces the old "floats back" contract: a release back inside the
    // hand is now a REORDER commit, never a cancel — see `install.ts`'s
    // `resolveLift`. The cancel cue (`data-cancel-hint`) was the old cast
    // gesture's own cue for "let go here and nothing happens"; this layer no
    // longer draws it while still inside the hand, because something DOES
    // happen now (the reorder preview, `data-arrange-target`, is
    // `hand.test.ts`'s own to prove). Forge still hears nothing either way.
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!, hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myHand = canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"]')!;

    for (const id of [hand[0]!, hand[2]!]) {
      fireEvent.pointerDown(cardEl(canvas, id), { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(myHand, { clientX: 30, clientY: 20 });
      expect(myHand.hasAttribute('data-cancel-hint'), `card ${id} draws no cast cue over its own hand`).toBe(false);
      expect(cardEl(canvas, id).hasAttribute('data-cast-verdict'), 'no text on a lifted card').toBe(false);
      fireEvent.pointerUp(myHand, { clientX: 30, clientY: 20 });
    }
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a card that needs a target is cast at the release, wherever it was released outside the hand, and parks there', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(canvas.querySelector('.board')!.hasAttribute('data-placing'), 'a targeted card never lands in a row — no columns').toBe(false);
    expect(cardEl(canvas, hand[2]!).hasAttribute('data-cast-verdict'), 'no text on a lifted card').toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);

    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[2]!]]);
    expect(cardEl(canvas, hand[2]!).getAttribute('data-cast-lift')).toBe('parked');
    expect(cardEl(canvas, hand[2]!).hasAttribute('data-cast-verdict'), 'no verdict once parked').toBe(false);
    expect(cardEl(canvas, hand[2]!).style.left).toBe('500px');
  });

  it('once Forge opens the target ask, the click-targeting arrow draws from the parked card, and a click answers it', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);

    s.send(selectables([], 0, 1)); // every player legal, same shape every other click-target case uses
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    fireEvent.pointerMove(faceEl(canvas, 1), { clientX: 500, clientY: 50 });
    const arrow = await waitFor(() => overlay.querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.source).toBe(String(hand[2]));
    expect(arrow.dataset.target).toBe('player:1');

    // A real click is always a press and a release on the same element first —
    // the press alone sends nothing (zero movement), and the native click that
    // follows is what Board's own markup answers with.
    const faceButton = faceEl(canvas, 1).querySelector<HTMLButtonElement>('button')!;
    fireEvent.pointerDown(faceButton, { button: 0, clientX: 500, clientY: 50 });
    fireEvent.pointerUp(faceButton, { clientX: 500, clientY: 50 });
    fireEvent.click(faceButton, { detail: 1 });
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', hand[2]!],
      ['selectPlayer', 1],
    ]);
  });

  it('a click lifts the card with no button held; the next press is the release, at its own point', async () => {
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(BoardModule, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    const face = cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!;

    fireEvent.pointerDown(face, { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('lifted');
    fireEvent.pointerUp(face, { clientX: 10, clientY: 10 }); // the click — arms, does not resolve
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'still lifted after the click').toBe('lifted');
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(fireEvent.click(face, { detail: 1 }), 'the native click is swallowed, not answered').toBe(false);

    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 }); // no button held: still tracked
    expect(cardEl(canvas, hand[0]!).hasAttribute('data-cast-verdict'), 'no text on a lifted card').toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);

    // The NEXT press is the release — plays here, not wherever the click let go.
    fireEvent.pointerDown(myBattlefield, { button: 0, clientX: 600, clientY: 480 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
    expect(noteSpy).toHaveBeenCalledWith(hand[0], { x: 600, y: 480 }, mineOf(m).hand![0]!.card.typeLine);
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('carried');
    expect(canvas.querySelector<HTMLElement>(`[data-cast-ghost="${hand[0]}"]`)!.style.left).toBe('600px');
  });

  /**
   * W5 — the operator: *"if i bring something back to my hand and left click
   * it, that should also put it back in the hand."* The ledger's own note
   * flagged exactly this path to read: a click-armed card (no button held)
   * brought back over the viewer's own hand, then the NEXT press — the "left
   * click" that resolves the gesture — lands there too. `resolveLift`'s
   * `overOwnHand` check is the same one the HELD-drag case already uses
   * (`'any card released over the hand floats back'`, above); this pins the
   * CLICK-ARMED path, which had no test of its own.
   */
  it('W5 — a click-armed card brought back over the hand and left-clicked there reorders, nothing sent', async () => {
    // See the previous test's own note — a release back inside the hand is
    // a reorder commit now, so this card ends up back in the hand (its own
    // reorder is a no-op: nothing else is between it and where it started)
    // rather than floating "back home" by the old cancel path. Still
    // nothing Forge ever hears.
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myHand = canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"]')!;
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    const face = cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!;

    // Lift with a click — arms, does not resolve — then carry it OUT (as the
    // operator's own words have it, "bring something back") before bringing
    // it back over the viewer's own hand, with no button held throughout.
    fireEvent.pointerDown(face, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(face, { clientX: 10, clientY: 10 });
    expect(await s.framesFrom(m)).toHaveLength(0);
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    fireEvent.pointerMove(myHand, { clientX: 20, clientY: 20 });
    expect(myHand.hasAttribute('data-cancel-hint'), 'no cast cue over the hand any more').toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);

    // The next press is the "left click" that ends the gesture, over the hand.
    holdBoardClock();
    fireEvent.pointerDown(myHand, { button: 0, clientX: 20, clientY: 20 });
    vi.advanceTimersByTime(GLIDE_MS);
    expect(await s.framesFrom(m), 'nothing reached Forge').toHaveLength(0);
    // The reorder lets the card go in the next animation frame (`commitHandReorder`): wait for that
    // frame, not for the round trip above to happen to outlast it.
    await frame();
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'settled, not mid-cast').toBeNull();
    expect(myHand.hasAttribute('data-cancel-hint'), 'the cue clears with the release').toBe(false);
  });

  it('Escape before any cast cancels silently — nothing was ever sent', async () => {
    const { s, m, canvas } = await gestureBoard();
    const overlay = overlayOf(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document.body, { clientX: 300, clientY: 300 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('lifted');

    holdBoardClock();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('returning');
    expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull();

    fireEvent.pointerUp(document.body, { clientX: 300, clientY: 300 });
    expect(await s.framesFrom(m)).toHaveLength(0);
    vi.advanceTimersByTime(GLIDE_MS);
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBeNull();
  });

  it('Escape while a cast is parked and Forge is asking sends Forge’s own Cancel, not silence', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(selectables([theirsOf(m).battlefield[0]!.id], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    // Held: the float home lasts `GLIDE_MS`, and the round trips below can outlast it on a loaded host.
    holdBoardClock();
    fireEvent.keyDown(window, { key: 'Escape' });
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([['selectCard', hand[2]!], ['selectButtonCancel']]);
    expect(cardEl(canvas, hand[2]!).getAttribute('data-cast-lift')).toBe('returning');
  });

  /*
   * A no-target card has nothing left to cancel once it is lifted but not yet
   * cast, whatever the control bar's button 2 currently means — a priority
   * window's own button 2 is commonly End Turn, and a naive cancel that
   * pressed it regardless would end the turn instead of merely letting go of
   * the card.
   */
  it('right-click before any cast sends nothing, whatever button 2 currently means on the control bar', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    const endTurnBar = parseServerFrame({
      kind: 'notify',
      method: 'updateButtons',
      owner: { kind: 'player', id: 0 },
      label1: 'OK',
      label2: 'End Turn',
      enable1: true,
      enable2: true,
      focus1: true,
    });
    for (const f of notify([prompt('Priority'), actionable([hand[0]!]), endTurnBar])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myHand = canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myHand, { clientX: 20, clientY: 20 });
    holdBoardClock();
    fireEvent.pointerDown(myHand, { button: 2, clientX: 20, clientY: 20 });
    expect((await sent(s, m)), 'nothing sent — not even the bar’s own End Turn').toEqual([]);
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'floats back, same as any other cancel').toBe('returning');
  });

  it('right-click mid-target, while a cast is parked, sends exactly one selectButtonCancel', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(selectables([theirsOf(m).battlefield[0]!.id], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    fireEvent.pointerDown(theirBattlefield, { button: 2, clientX: 500, clientY: 50 });
    fireEvent.pointerDown(theirBattlefield, { button: 2, clientX: 500, clientY: 50 }); // a second right-click: nothing left to cancel
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([['selectCard', hand[2]!], ['selectButtonCancel']]);
  });

  /** A cast parked on Forge's target ask, the same as the right-click case above: the board's empty zone to press on. */
  async function parkedOnTarget() {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;
    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(selectables([theirsOf(m).battlefield[0]!.id], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    return { s, m, hand, theirBattlefield };
  }

  it('a finger that pans the board while a cast is parked cancels nothing: the browser’s pointercancel is its pan', async () => {
    const { s, m, hand, theirBattlefield } = await parkedOnTarget();
    fireEvent.pointerDown(theirBattlefield, { button: 0, pointerType: 'touch', pointerId: 7, clientX: 380, clientY: 300 });
    fireEvent.pointerCancel(theirBattlefield, { pointerType: 'touch', pointerId: 7, clientX: 380, clientY: 420 });
    await new Promise((r) => setTimeout(r, 50));
    expect(await sent(s, m), 'only the cast, never a cancel').toEqual([['selectCard', hand[2]!]]);
  });

  it('a finger that taps on nothing while a cast is parked still cancels it, at its lift', async () => {
    const { s, m, hand, theirBattlefield } = await parkedOnTarget();
    fireEvent.pointerDown(theirBattlefield, { button: 0, pointerType: 'touch', pointerId: 8, clientX: 380, clientY: 300 });
    expect(await sent(s, m), 'nothing at the press').toEqual([['selectCard', hand[2]!]]);
    fireEvent.pointerUp(theirBattlefield, { button: 0, pointerType: 'touch', pointerId: 8, clientX: 381, clientY: 301 });
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([['selectCard', hand[2]!], ['selectButtonCancel']]);
  });

  it('the right-click that cancels a parked cast is the gesture’s: its contextmenu goes no further, the next one does', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;
    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(selectables([theirsOf(m).battlefield[0]!.id], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    const reached = vi.fn();
    document.addEventListener('contextmenu', reached);
    try {
      const rightClick = (): MouseEvent => {
        fireEvent.pointerDown(theirBattlefield, { button: 2, clientX: 500, clientY: 50 });
        const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        theirBattlefield.dispatchEvent(ev);
        return ev;
      };
      expect(rightClick().defaultPrevented, 'the cancelling right-click: no browser menu').toBe(true);
      expect(reached, 'nor the board’s own').not.toHaveBeenCalled();
      expect(rightClick().defaultPrevented, 'a right-click with nothing to cancel: still no browser menu').toBe(true);
      expect(reached, 'and it reaches the board’s own menu').toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('contextmenu', reached);
    }
  });

  it('a left click on nothing Forge’s selection names, while a cast is parked, cancels the same way', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(selectables([theirsOf(m).battlefield[0]!.id], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    // The zone itself, not a card inside it: nothing Forge's selection names.
    fireEvent.pointerDown(theirBattlefield, { button: 0, clientX: 999, clientY: 999 });
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([['selectCard', hand[2]!], ['selectButtonCancel']]);
  });

  it('a left click on nothing once the cast’s own selection has a pick in it cancels nothing: the pick stays, and a right-click still cancels', async () => {
    const { s, m, hand, theirBattlefield } = await parkedOnTarget();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    s.send(selectables(theirs, 0, 2));
    s.send(highlight([theirs[0]!], true));
    await untilMatch(m, () => expect(m.highlighted?.size).toBe(1));
    fireEvent.pointerDown(theirBattlefield, { button: 0, clientX: 999, clientY: 999 });
    await new Promise((r) => setTimeout(r, 50));
    expect(await sent(s, m), 'the press on nothing sent nothing').toEqual([['selectCard', hand[2]!]]);
    fireEvent.pointerDown(theirBattlefield, { button: 2, clientX: 500, clientY: 50 });
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([['selectCard', hand[2]!], ['selectButtonCancel']]);
  });

  it('a parked spell already on the stack: its resolution’s choice is never cancelled by a press on nothing, a right-click or Escape', async () => {
    const { s, m, hand, theirBattlefield } = await parkedOnTarget();
    const cast = hand[2]!;
    // Cast: Forge has it on the stack, and resolving it asks which lands to untap (Frantic Search).
    s.send(handDelta(hand.filter((id) => id !== cast)));
    s.send(stackItem(9201, cast));
    s.send(stackIs([9201]));
    s.send(selectables(theirsOf(m).battlefield.map((c) => c.id), 0, 3));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    fireEvent.pointerDown(theirBattlefield, { button: 0, clientX: 999, clientY: 999 });
    fireEvent.pointerDown(theirBattlefield, { button: 0, pointerType: 'touch', pointerId: 9, clientX: 380, clientY: 300 });
    fireEvent.pointerUp(theirBattlefield, { button: 0, pointerType: 'touch', pointerId: 9, clientX: 380, clientY: 300 });
    fireEvent.pointerDown(theirBattlefield, { button: 2, clientX: 500, clientY: 50 });
    fireEvent.keyDown(window, { key: 'Escape' });
    await new Promise((r) => setTimeout(r, 50));
    expect(await sent(s, m), 'only the cast, never a cancel').toEqual([['selectCard', cast]]);
  });

  /*
   * What real Forge does after the cast goes out: the card leaves the hand at
   * once and is in no zone the board draws, the priority input closes, and
   * only then does the target selection open. The board unmounts the card's
   * element for the whole of the aim.
   */
  async function parkLikeForge() {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);

    s.send(handDelta(hand.filter((id) => id !== hand[2])));
    s.send(prompt('Select any target'));
    await waitFor(() => expect(canvas.querySelector(`[data-board-card="${hand[2]}"]`)).toBeNull());
    s.send(selectables([theirsOf(m).battlefield[0]!.id], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    return { ...board, cast: hand[2]!, theirBattlefield };
  }

  it('a parked cast whose card the board no longer draws still answers a right-click with Forge’s Cancel', async () => {
    const { s, m, canvas, theirBattlefield } = await parkLikeForge();
    holdBoardClock();
    fireEvent.pointerDown(theirBattlefield, { button: 2, clientX: 500, clientY: 50 });
    await s.untilClientFrames(2);
    expect((await sent(s, m)).at(-1)).toEqual(['selectButtonCancel']);
    expect(canvas.querySelector('[data-cast-ghost]')?.getAttribute('data-cast-lift'), 'the stand-in floats home').toBe('returning');
  });

  it('a cancelled cast lifted again while its stand-in is still floating home leaves no stand-in behind', async () => {
    const { s, m, canvas, cast, theirBattlefield } = await parkLikeForge();
    // Held, so the float is still going after every round trip below, however long they take.
    holdBoardClock();
    fireEvent.keyDown(window, { key: 'Escape' });
    await s.untilClientFrames(2);
    expect(canvas.querySelector(`[data-cast-ghost="${cast}"]`)?.getAttribute('data-cast-lift'), 'the stand-in floats home').toBe('returning');
    // Forge rolls the cast back: the card is in the hand again, offered again — and lifted again before the float is over.
    s.send(handDelta(mineOf(m).hand!.map((c) => c.id).concat(cast)));
    for (const f of notify([prompt('Priority'), actionable([cast]), okBar()])) s.send(f);
    // On the match, not `waitFor`: under a held clock each of its polls moves the clock, and would end the float.
    await untilMatch(m, () => {
      expect(mineOf(m).hand!.some((c) => c.id === cast)).toBe(true);
      expect(m.weaklySelectable?.has(cast)).toBe(true);
    });
    expect(canvas.querySelector(`[data-board-card="${cast}"]`)).not.toBeNull();
    fireEvent.pointerDown(cardEl(canvas, cast), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    expect(cardEl(canvas, cast).getAttribute('data-cast-lift'), 'the card is lifted again').toBe('lifted');
    expect(canvas.querySelector(`[data-cast-ghost="${cast}"]`), 'the old stand-in went with the float it belonged to').toBeNull();
  });

  it('a parked cast whose card the board no longer draws still answers Escape with Forge’s Cancel', async () => {
    const { s, m } = await parkLikeForge();
    fireEvent.keyDown(window, { key: 'Escape' });
    await s.untilClientFrames(2);
    expect((await sent(s, m)).at(-1)).toEqual(['selectButtonCancel']);
  });

  it('a pointercancel while a cast is parked and Forge is asking sends Forge’s Cancel', async () => {
    const { s, m } = await parkLikeForge();
    fireEvent.pointerCancel(window);
    await s.untilClientFrames(2);
    expect((await sent(s, m)).at(-1)).toEqual(['selectButtonCancel']);
  });

  it('a parked cast whose card the board no longer draws stays visible at the park point, and the arrow leaves from it', async () => {
    const { canvas, m, cast } = await parkLikeForge();
    const ghost = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${cast}"]`);
    expect(ghost, 'a stand-in is drawn where the card was let go').not.toBeNull();
    expect(ghost!.getAttribute('data-cast-lift')).toBe('parked');
    expect(ghost!.style.left).toBe('500px');
    expect(ghost!.hasAttribute('data-board-card'), 'the stand-in is never mistaken for the card').toBe(false);

    const atRelease = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(atRelease.dataset.source, 'the arrow is out from the release, before the pointer moves again').toBe(String(cast));

    const target = cardEl(canvas, theirsOf(m).battlefield[0]!.id);
    fireEvent.pointerMove(target, { clientX: 520, clientY: 60 });
    const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.source).toBe(String(cast));
    expect(arrow.dataset.target).toBe(`card:${theirsOf(m).battlefield[0]!.id}`);
  });

  // The target's sheet draws the spell it is for as a face carrying the card's bare id (`promptThumb`).
  // That face is not the card: the tail stays where the card was let go.
  it('a parked cast’s arrow leaves from the park point, never from a prompt face that names the same card', async () => {
    const { canvas, m, cast } = await parkLikeForge();
    const face = document.createElement('span');
    face.setAttribute('data-thumb', 'card');
    face.setAttribute('data-card-id', String(cast));
    canvas.appendChild(face);
    boxAt(face, 700, 400);

    const target = cardEl(canvas, theirsOf(m).battlefield[0]!.id);
    fireEvent.pointerMove(target, { clientX: 520, clientY: 60 });
    const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.source).toBe(String(cast));
    expect(arrow.querySelector('path')!.getAttribute('d'), 'from the park point').toMatch(/^M 500 50 Q /);
  });

  it('a parked cast that Forge finishes without ever asking a question clears on its own', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    expect(cardEl(canvas, hand[2]!).getAttribute('data-cast-lift')).toBe('parked');

    // Forge never opened a selection for this cast: it left the hand, resolved, and is in the graveyard.
    s.send(stateDelta({ [String((1 << 28) | 0)]: { _type: 1, _id: 0, Graveyard: { t: 'list', v: [{ t: 'int', v: hand[2]! }] } } }));
    s.send(handDelta(hand.filter((id) => id !== hand[2])));
    s.send(prompt('Priority'));
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]')).toBeNull());
    expect(canvas.querySelector('[data-cast-ghost]')).toBeNull();
  });

  it('an offered BATTLEFIELD card is never lifted — only a hand card is, lands tappable for mana included', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    // A battlefield permanent Forge offers (a land, for its mana ability, say)
    // must not be treated as a hand card to cast, whatever Forge offers it for.
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document.body, { clientX: 300, clientY: 300 });
    expect(cardEl(canvas, mine[0]!).getAttribute('data-cast-lift')).toBeNull();
    fireEvent.pointerUp(document.body, { clientX: 300, clientY: 300 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * The operator, 2026-10-11, on Cabal Therapy: "it should be possible to pick up cards from the
 * graveyard if they have flashback. so i should be able to drag them and play them like a spell,
 * not have a target arrow drawn. the target arrow should come after the spell is played."
 */
describe('a card Forge offers from the graveyard is picked up like a hand card', () => {
  /** A card of the viewer's hand moved to their graveyard, and offered there at priority. */
  async function inGraveyard() {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    const hand = mineOf(m).hand!.map((c) => c.id);
    const card = hand[0]!;
    s.send(stateDelta({ [String((1 << 28) | 0)]: { _type: 1, _id: 0, Graveyard: { t: 'list', v: [{ t: 'int', v: card }] } } }));
    s.send(handDelta(hand.slice(1)));
    for (const f of notify([prompt('Priority'), actionable([card])])) s.send(f);
    await waitFor(() => expect(canvas.querySelector(`[data-zone="graveyard"][data-owner="you"] [data-board-card="${card}"]`)).not.toBeNull());
    await untilMatch(m, () => expect(m.weaklySelectable?.has(card)).toBe(true));
    const pile = canvas.querySelector<HTMLElement>('[data-zone="graveyard"][data-owner="you"]')!;
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    return { ...board, card, pile, myBattlefield };
  }

  it('the press lifts it, no arrow is drawn while it is carried, and the release over the table casts it', async () => {
    const { s, m, canvas, card, myBattlefield } = await inGraveyard();
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, card).getAttribute('data-cast-lift')).toBe('lifted');
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(cardEl(canvas, card).style.left, 'it follows the pointer').toBe('400px');
    expect(overlayOf(canvas).querySelector('[data-testid="targeter"]'), 'no arrow while it is carried').toBeNull();
    expect(await s.framesFrom(m), 'nothing sent while it is carried').toHaveLength(0);
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', card]]);
  });

  it('played from the graveyard and put into the hand instead (an ability that returns it), the lift comes off', async () => {
    const { s, m, canvas, card, myBattlefield } = await inGraveyard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    await s.untilClientFrames(1);
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift="parked"]')).not.toBeNull());

    s.send(stateDelta({ [String((1 << 28) | 0)]: { _type: 1, _id: 0, Graveyard: { t: 'list', v: [] } } }));
    s.send(handDelta([...hand, card]));
    s.send(prompt('Priority'));
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]')).toBeNull());
    expect(canvas.querySelector('[data-cast-ghost]')).toBeNull();
  });

  it('let go back over its graveyard, it goes home and nothing is sent', async () => {
    const { s, m, canvas, card, pile, myBattlefield } = await inGraveyard();
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(pile.hasAttribute('data-cancel-hint'), 'no cancel cue over the table').toBe(false);
    fireEvent.pointerMove(pile, { clientX: 20, clientY: 20 });
    expect(pile.hasAttribute('data-cancel-hint'), 'the cancel cue is on its own pile').toBe(true);
    fireEvent.pointerUp(pile, { clientX: 20, clientY: 20 });
    expect(pile.hasAttribute('data-cancel-hint')).toBe(false);
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]')).toBeNull(), { timeout: GLIDE_MS + 1000 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a selection that names the graveyard card is answered as before, never lifted', async () => {
    const { s, canvas, card } = await inGraveyard();
    s.send(selectables([card], 1, 1));
    await waitFor(() => expect(canvas.querySelector(`[data-board-card="${card}"][data-selectable]`)).not.toBeNull());
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, card).getAttribute('data-cast-lift')).toBeNull();
    fireEvent.pointerUp(cardEl(canvas, card), { clientX: 10, clientY: 10 });
  });
});

/*
 * The operator, 2026-10-11: "Courser of Kruphix should have something where both people can see the
 * top card of the library at all times. and i should be able to click it if its a land."
 */
describe('the top card of the library, offered while the board draws it, is picked up like a hand card', () => {
  /** A card of the viewer's hand put on top of their library, its face known, and offered there at priority. */
  async function onLibrary() {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    const hand = mineOf(m).hand!.map((c) => c.id);
    const card = hand[0]!;
    s.send(stateDelta({ [String((1 << 28) | 0)]: { _type: 1, _id: 0, Library: { t: 'list', v: [{ t: 'int', v: card }] } } }));
    s.send(handDelta(hand.slice(1)));
    for (const f of notify([prompt('Priority'), actionable([card])])) s.send(f);
    await waitFor(() => expect(canvas.querySelector(`[data-zone="library"][data-owner="you"] [data-library-top][data-board-card="${card}"]`)).not.toBeNull());
    await untilMatch(m, () => expect(m.weaklySelectable?.has(card)).toBe(true));
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    return { ...board, card, myBattlefield };
  }

  it('a click lifts it and a click on the table plays it', async () => {
    const { s, m, canvas, card, myBattlefield } = await onLibrary();
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, card).getAttribute('data-cast-lift')).toBe('lifted');
    expect(await s.framesFrom(m), 'nothing sent while it is carried').toHaveLength(0);
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    fireEvent.pointerDown(myBattlefield, { button: 0, clientX: 400, clientY: 300 });
    fireEvent.pointerUp(myBattlefield, { button: 0, clientX: 400, clientY: 300 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', card]]);
  });

  it('the next top card is drawn fresh under the avatar: nothing of the last one\'s lift stays on it', async () => {
    const { s, m, canvas, card } = await onLibrary();
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, card).getAttribute('data-cast-lift')).toBe('lifted');
    const rest = mineOf(m).hand!.map((c) => c.id);
    const next = rest[0]!;
    s.send(stateDelta({ [String((1 << 28) | 0)]: { _type: 1, _id: 0, Library: { t: 'list', v: [{ t: 'int', v: next }] } } }));
    s.send(handDelta(rest.slice(1)));
    await waitFor(() => expect(canvas.querySelector(`[data-zone="library"] [data-library-top][data-board-card="${next}"]`)).not.toBeNull());
    const fresh = cardEl(canvas, next);
    expect(fresh.getAttribute('style') ?? '', 'no inline position carried over').not.toMatch(/left|top|transform/);
    expect(fresh.hasAttribute('data-cast-lift')).toBe(false);
  });

  it('is never arranged, offered or not: it sits under the avatar, and a drag of it is only ever the play', async () => {
    const { s: server, canvas, card } = await onLibrary();
    expect(cardEl(canvas, card).hasAttribute('data-arrange-card')).toBe(false);
    for (const f of notify([prompt('Priority'), actionable([])])) server.send(f);
    await waitFor(() => expect(cardEl(canvas, card).hasAttribute('data-can-act')).toBe(false));
    expect(cardEl(canvas, card).hasAttribute('data-arrange-card')).toBe(false);
  });
});

/*
 * Forge can open a SELECTION that itself NAMES a hand card —
 * `InputSelectEntitiesFromList`'s "reveal a Faerie?", a discard-from-hand
 * choice, any `InputSelectEntitiesFromList`/`InputSelectTargets` over the
 * hand. `isHandCard` alone is not enough to claim that press for a lift: a
 * card Forge is asking the seat to CHOOSE is not one it is offering to CAST,
 * even sharing an id, and a selection or an open ask always outranks the
 * lift — the ordinary click/drag this layer already had before answers it
 * instead.
 */
/**
 * The operator, 2026-10-06, on a shockland and on Dark Confidant: the card
 * snapped back to the hand at the release and stayed there until Forge moved
 * it — through the "pay 2 life?" question, through the spell's time on the
 * stack — and the stack flashed a creature nobody responded to.
 */
/**
 * Holds every `GLIDE_MS` timer until `release`, so a test can look at the board mid-glide however
 * slowly the run goes. Any other timer runs as usual; a held one that is cleared never runs.
 */
function holdGlides(): { release(): void; restore(): void } {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const held = new Map<unknown, () => void>();
  const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms !== GLIDE_MS) return realSet(run, ms, ...args);
    const handle = realSet(() => undefined, 2 ** 30);
    held.set(handle, () => run(...args));
    return handle;
  }) as typeof setTimeout);
  const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((handle?: Parameters<typeof clearTimeout>[0]) => {
    held.delete(handle);
    realClear(handle);
  }) as typeof clearTimeout);
  const restore = (): void => {
    set.mockRestore();
    clear.mockRestore();
    for (const handle of held.keys()) realClear(handle as Parameters<typeof clearTimeout>[0]);
    held.clear();
  };
  return {
    release(): void {
      const due = [...held.values()];
      restore();
      for (const run of due) run();
    },
    restore,
  };
}

describe('a played card waits where it was let go until Forge has it on the battlefield', () => {
  const PLAYER_KEY = String((1 << 28) | 0);
  const ints = (ids: number[]) => ({ t: 'list', v: ids.map((id) => ({ t: 'int', v: id })) });
  /** The viewer's own zones as Forge now holds them. */
  const zones = (lists: Record<string, number[]>): ServerFrame =>
    stateDelta({ [PLAYER_KEY]: { _type: 1, _id: 0, ...Object.fromEntries(Object.entries(lists).map(([zone, ids]) => [zone, ints(ids)])) } });
  const stackEl = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-zone="stack"]')!;

  /** Lift the first hand card and let it go over the viewer's own battlefield, at (400, 300). */
  /** `holdClock`: the board's clock is held from just before the release, so the park's own timers move only when the test moves them. */
  async function play(reducedMotion?: () => boolean, { holdClock = false } = {}) {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    if (reducedMotion !== undefined) {
      gestures!.dispose();
      gestures = installGestures({ canvas, match: m, reducedMotion });
    }
    const hand = mineOf(m).hand!.map((c) => c.id);
    const battlefield = mineOf(m).battlefield.map((c) => c.id);
    const card = hand[0]!;
    for (const f of notify([prompt('Priority'), actionable([card]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    if (holdClock) holdBoardClock();
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    await s.untilClientFrames(1);
    const rest = hand.filter((id) => id !== card);
    /** Forge moves it: out of the hand, onto the battlefield. */
    const arrive = () => s.send(zones({ Hand: rest, Battlefield: [...battlefield, card] }));
    return { ...board, card, rest, battlefield, myBattlefield, arrive };
  }
  const onMyBattlefield = (c: HTMLElement, id: number) =>
    c.querySelector<HTMLElement>(`[data-zone="battlefield"][data-owner="you"] [data-board-card="${id}"]`);

  it('the landing waits a frame and lands on the element the card KEEPS, even when Board re-keyed it after the frame arrived', async () => {
    // The operator, 2026-10-08 (Fast Mode off, a card let go at a column past the end): "it immediately
    // appears on the board". Board moves a placed card into its column in a layout effect after the
    // gesture's notify, and a card that becomes its own pile is a new element: the old one was hidden
    // and flown to, the new one painted at once.
    const { s, m, canvas, card, arrive } = await play(() => false);

    /*
     * `install.ts`'s own comment above `cancelLanding = nextFrame(...)` is the guarantee
     * this test proves: "the next animation frame is after [Board's] commit" — true in a real browser,
     * where a layout effect always commits before the next paint. A TEST has no such ordering: a REAL
     * `requestAnimationFrame` (jsdom's own, timer-based) can fire during the `await waitFor` below, before
     * this test ever reaches `old.replaceWith(fresh)` — observed on CI, twice, under load. Holding every
     * rAF the window schedules between the arrival and the re-key, then flushing them BY HAND once the
     * re-key has actually happened, reproduces the real browser's ordering deterministically instead of
     * racing it. Every frame the board shares one (`@hadoku/ui-shell/motion`'s), so the one already owed
     * is let run first: the landing would join it, and it is not held.
     */
    await frame();
    let nextFrameId = 1;
    const heldFrames: { id: number; cb: FrameRequestCallback }[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      heldFrames.push({ id, cb });
      return id;
    });
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
      const at = heldFrames.findIndex((f) => f.id === id);
      if (at !== -1) heldFrames.splice(at, 1);
    });

    arrive();
    await waitFor(() => expect(onMyBattlefield(canvas, card)).not.toBeNull());
    const old = onMyBattlefield(canvas, card)!;
    expect(old.hasAttribute('data-cast-landing'), 'the first element is hidden from this very frame: never the card and its stand-in both').toBe(true);
    // Board's commit: the card is now a different element, somewhere else.
    const fresh = old.cloneNode(true) as HTMLElement;
    fresh.getBoundingClientRect = () => ({ left: 600, top: 500, right: 640, bottom: 556, width: 40, height: 56, x: 600, y: 500, toJSON: () => ({}) }) as DOMRect;
    old.replaceWith(fresh);

    rafSpy.mockRestore();
    cafSpy.mockRestore();
    // The frame(s) held since `arrive()` — `install.ts`'s own `landingFrame` among them — run now,
    // in the order they were requested, against the ALREADY re-keyed DOM.
    for (const { cb } of heldFrames.splice(0)) cb(performance.now());

    expect(fresh.hasAttribute('data-cast-landing'), 'the element the card keeps is the one hidden for the landing').toBe(true);
    expect(old.hasAttribute('data-cast-landing'), 'and the one React dropped is let go').toBe(false);
    expect(canvas.querySelector(`[data-cast-ghost="${card}"]`), 'the ghost hands over to the entry at once').toBeNull();
    const entry = canvas.querySelector<HTMLElement>('[data-board-overlay] .board-entry[data-entry="cast"]')!;
    // jsdom lays out no copy, so the face-alignment offset is not read: the box it follows is its width.
    expect([entry.dataset.standIn, entry.style.width], 'and the entry stands on ITS box').toEqual([String(card), '40px']);
    void s; void m;
  });

  it('a click-armed lift resolved by a press ON a battlefield card plays the hand card only: the click that follows is the release’s, not the card’s', async () => {
    // table-fit 2026-10-07: with free placement (Z8) the first land put down at the row's centre stays there, so the next
    // release lands on its pile — and the click after that press selected the pile's land too, a second select while
    // Forge was mid-getAbilityToPlay for the first. Lands stopped landing from the third one on.
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    const land = mineOf(m).battlefield[0]!.id;
    const card = hand[0]!;
    for (const f of notify([prompt('Priority'), actionable([card, land]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    // The hand card is clicked, not dragged: lifted, following the pointer, resolved by the next press.
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.click(cardEl(canvas, card).querySelector('button') ?? cardEl(canvas, card), { detail: 1 });
    expect(cardEl(canvas, card).getAttribute('data-cast-lift')).toBe('lifted');
    // The press that resolves it is on the pile's land, and a click follows it as a click follows any press.
    const pile = onMyBattlefield(canvas, land)!;
    fireEvent.pointerDown(pile, { button: 0, clientX: 400, clientY: 300 });
    fireEvent.pointerUp(pile, { button: 0, clientX: 400, clientY: 300 });
    fireEvent.click(pile.querySelector('button') ?? pile, { detail: 1 });
    await s.untilClientFrames(1);
    expect((await sent(s, m)), 'the hand card went out, the land under the release did not').toEqual([['selectCard', card]]);
  });

  it('a land Forge asks a question about stays parked for the whole question, and lands when it is answered', async () => {
    const { s, m, canvas, card, arrive } = await play();
    // The shockland's "pay 2 life?": an ask, with the card still in the hand.
    s.send(parseServerFrame({ kind: 'ask', callId: 's0-1', method: 'showConfirmDialog', message: 'Pay 2 life?', title: 'Steam Vents', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true }));
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    expect(standIn.getAttribute('data-cast-lift'), 'over the board, not back in the hand, while the question is up').toBe('parked');
    expect(standIn.style.left).toBe('400px');
    expect(cardEl(canvas, card).getAttribute('data-cast-lift'), 'the hand’s own element is out of its row and not drawn').toBe('carried');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(standIn.isConnected, 'there is nothing to cancel: it stays').toBe(true);
    expect(cardEl(canvas, card).getAttribute('data-cast-lift')).toBe('carried');
    expect((await sent(s, m)), 'and nothing more went out').toEqual([['selectCard', card]]);

    arrive();
    await waitFor(() => expect(onMyBattlefield(canvas, card)).not.toBeNull());
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]')).toBeNull());
    expect(canvas.querySelector('[data-cast-ghost]')).toBeNull();
    expect(onMyBattlefield(canvas, card)!.hasAttribute('data-cast-landing'), 'reduced motion: it is simply there').toBe(false);
  });

  it('with motion on, one entry stand-in travels from the park point and the row’s own card shows when it gets there', async () => {
    const { canvas, card, arrive } = await play(() => false);
    arrive();
    const arrived = await waitFor(() => {
      const el = onMyBattlefield(canvas, card);
      expect(el?.hasAttribute('data-cast-landing')).toBe(true);
      return el!;
    });
    // The flight starts one frame after the arrival, past Board's placement commit.
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(canvas.querySelector('[data-cast-ghost]'), 'the ghost hands over at once').toBeNull();
    expect(canvas.querySelectorAll('.board-entry[data-entry="cast"]'), 'one entry stand-in is what moves').toHaveLength(1);
    expect(arrived.hasAttribute('data-cast-lift'), 'the card in the row is never lifted out of it').toBe(false);
    await waitFor(() => expect(canvas.querySelector('.board-entry')).toBeNull(), { timeout: GLIDE_MS + 1000 });
    expect(arrived.hasAttribute('data-cast-landing')).toBe(false);
  });

  it('with motion on, a creature put on the stack while its stand-in glides into the gap is handed over where the stand-in comes to rest', async () => {
    // Lane U's caster telemetry (w67-shaman): handed over mid-glide, the stack card was drawn 2–4 px
    // from where the stand-in stood.
    // The row's reserved gap, which this board draws no layout for.
    const spy = vi
      .spyOn(CastModule, 'expectedGapBox')
      .mockReturnValue({ left: 500, top: 280, width: 60, height: 84, right: 560, bottom: 364, x: 500, y: 280, toJSON: () => ({}) } as DOMRect);
    // The glide ends when the test says so: on a loaded runner the steps below took longer than its 300 ms.
    const glides = holdGlides();
    try {
      const { s, m, canvas, card, rest, battlefield } = await play(() => false);
      const ghost = await waitFor(() => {
        const g = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
        expect(g.style.left, 'gliding into the gap').toBe('530px');
        return g;
      });
      s.send(zones({ Hand: rest, Battlefield: battlefield }));
      s.send(stackItem(9101, card));
      s.send(stackIs([9101]));
      await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
      const placed = await waitFor(() => canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')!);
      expect(placed.style.getPropertyValue('--placed-x'), 'drawn where the stand-in comes to rest').toBe('530px');
      expect(placed.hasAttribute('data-placed-pending'), 'but hidden while the stand-in is still on its way').toBe(true);
      expect(ghost.isConnected, 'the stand-in is what is drawn meanwhile').toBe(true);
      glides.release();
      await waitFor(() => expect(ghost.isConnected).toBe(false), { timeout: GLIDE_MS + 1000 });
      expect(placed.hasAttribute('data-placed-pending'), 'shown the moment the stand-in goes').toBe(false);
    } finally {
      glides.restore();
      spy.mockRestore();
    }
  });

  it('§S: once the spell is really on the stack, live/placed.ts draws it at the park point and the ghost hands off to it', async () => {
    const { s, m, canvas, card, rest, battlefield, arrive } = await play();
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    expect(stackEl(canvas).getAttribute('data-count'), 'Forge has one thing on the stack').toBe('1');
    expect(stackEl(canvas).getAttribute('data-carried'), 'the bookkeeping is unchanged, even though placed.ts now draws it too').toBe('1');
    // The handoff: the ghost retires the moment a matching stack item exists
    // (`gestures/install.ts`'s `syncParkedGhost`) — never both at once, pixel
    // for pixel — and `live/placed.ts` draws the SAME point from here.
    await waitFor(() => expect(canvas.querySelector(`[data-cast-ghost="${card}"]`)).toBeNull());
    const placed = await waitFor(() => canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')!);
    expect(placed.style.getPropertyValue('--placed-x'), 'the card is still where it was let go').toBe('400px');
    expect(placed.hasAttribute('data-mine')).toBe(true);

    s.send(stackIs([]));
    arrive();
    await waitFor(() => expect(onMyBattlefield(canvas, card)).not.toBeNull());
    await waitFor(() => expect(canvas.querySelector('[data-placed-spell="9101"]')).toBeNull());
    expect(stackEl(canvas).getAttribute('data-count')).toBe('0');
  });

  it('a spell alone on the stack stays drawn at its park point however long the opponent takes, and through a question', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play(undefined, { holdClock: true });
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    await waitFor(() => expect(canvas.querySelector('[data-placed-spell="9101"]')).not.toBeNull());
    expect(stackEl(canvas).getAttribute('data-carried'), 'the stack says a played card is also standing in for it').toBe('1');
    // The opponent holds priority past the park’s own clock, twice, then Forge asks this seat something about the resolving spell.
    vi.advanceTimersByTime(PARK_UNANSWERED_MS * 2);
    for (const f of notify([prompt('Choose a creature'), selectables([battlefield[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    const placed = canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')!;
    expect(placed, 'still drawn, still at the park point').not.toBeNull();
    expect(placed.style.getPropertyValue('--placed-x')).toBe('400px');
    expect(stackEl(canvas).getAttribute('data-carried')).toBe('1');
    expect(canvas.querySelector(`[data-cast-ghost="${card}"]`), 'the ghost stays retired').toBeNull();
  });

  it('a second thing on the stack: both are drawn, each at its own point', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play();
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    await waitFor(() => expect(canvas.querySelector('[data-placed-spell="9101"]')).not.toBeNull());
    // Its own cast trigger, above it.
    s.send(stackItem(9102, card, true));
    s.send(stackIs([9102, 9101]));
    // Its own two: a chip resolved earlier may still be on screen for its dwell (`CHIP_DWELL_MS`).
    await waitFor(() => expect(canvas.querySelectorAll('[data-placed-spell="9101"], [data-placed-spell="9102"]')).toHaveLength(2));
  });

  it('W17 — its cast trigger asks for a target: the spell is still the card where it was let go, and the arrow leaves from there', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    const placed = await waitFor(() => canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')!);
    boxAt(placed, 370, 270, 60, 60); // centre (400, 300) — jsdom has no layout otherwise.
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    // The played card, waiting at its park point, is the spell — `live/placed.ts`'s own element now, not the ghost.
    expect(canvas.querySelector(`[data-cast-ghost="${card}"]`)).toBeNull();
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
    expect(arrow.dataset.source).toBe(String(card));
    expect(arrow.querySelector('path')!.getAttribute('d'), 'from where the card was let go').toMatch(/^M 400 300 Q /);

    // Its trigger joins it on the stack: both are drawn now.
    s.send(stackItem(9102, card, true));
    s.send(stackIs([9102, 9101]));
    // Its own two: a chip resolved earlier may still be on screen for its dwell (`CHIP_DWELL_MS`).
    await waitFor(() => expect(canvas.querySelectorAll('[data-placed-spell="9101"], [data-placed-spell="9102"]')).toHaveLength(2));
  });

  it('AD3: once parked, the card stays at the park point however much the pointer moves — only the aim arrow follows it', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    const placed = await waitFor(() => canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')!);
    boxAt(placed, 370, 270, 60, 60); // centre (400, 300)
    for (const f of notify([prompt('Choose a target'), selectables([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    for (const [x, y] of [
      [220, 180],
      [600, 50],
      [900, 700],
    ]) {
      fireEvent.pointerMove(canvas, { clientX: x, clientY: y });
      expect(placed.style.getPropertyValue('--placed-x'), 'the card never follows the pointer').toBe('400px');
      expect(placed.style.getPropertyValue('--placed-y')).toBe('300px');
      const arrow = await waitFor(() => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!);
      expect(arrow.querySelector('path')!.getAttribute('d'), 'the arrow tip is the one thing that follows').toMatch(new RegExp(`${x} ${y}$`));
    }
  });

  it('item 5: a press on a stack item moves it, the viewer’s own or the opponent’s, and tells lane W where this hand took hold and let go', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play();
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    // The fixture's own spell of Bob's (48) stays on the stack under it.
    s.send(stackIs([9101, 48]));
    await untilMatch(m, () => expect(m.view!.stack.map((i) => i.id)).toEqual([9101, 48]));
    const placed = await waitFor(() => canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')!);
    expect(placed.hasAttribute('data-mine'), 'the viewer’s own spell').toBe(true);
    const moved: Array<[number, { x: number; y: number }, string]> = [];
    const unsub = onSpellMoved((id, at, grip) => moved.push([id, at, grip]));
    const before = (await sent(s, m)).length; // the park itself already sent its own selectCard — the drag must send nothing MORE
    try {
      fireEvent.pointerDown(placed, { button: 0, clientX: 400, clientY: 300 });
      fireEvent.pointerMove(window, { clientX: 500, clientY: 350 }); // past DRAG_SLOP_PX
      expect(placed.style.getPropertyValue('--placed-x'), 'moved live, mid-drag').toBe('500px');
      expect(placed.style.getPropertyValue('--placed-y')).toBe('350px');
      fireEvent.pointerUp(window, { clientX: 520, clientY: 360 });
      expect(placed.style.getPropertyValue('--placed-x'), 'settles at the release point').toBe('520px');
      expect(placed.style.getPropertyValue('--placed-y')).toBe('360px');
      expect((await sent(s, m)).length, 'no cast, no target — nothing new reaches Forge').toBe(before);
      expect(moved.filter(([id]) => id === 9101).map(([, , grip]) => grip), 'lane W hears this hand take hold past the slop and let go, by the stack item’s own id').toEqual(['grab', 'drop']);
      // Theirs is picked up the same way (the operator, 2026-11-02: "lets also make it so the opponent can drag and move things on the stack around").
      const theirItem = await waitFor(() => {
        const el = canvas.querySelector<HTMLElement>('[data-placed-spell="48"]');
        expect(el, 'their spell is drawn').not.toBeNull();
        return el!;
      });
      expect(theirItem.hasAttribute('data-mine'), 'theirs').toBe(false);
      fireEvent.pointerDown(theirItem, { button: 0, clientX: 600, clientY: 200 });
      fireEvent.pointerMove(window, { clientX: 660, clientY: 260 });
      expect(theirItem.style.getPropertyValue('--placed-x'), 'theirs moves live too').toBe('660px');
      fireEvent.pointerUp(window, { clientX: 670, clientY: 270 });
      expect(moved.filter(([id]) => id === 48).map(([, , grip]) => grip)).toEqual(['grab', 'drop']);
      expect(theirItem.hasAttribute('data-mine'), 'still theirs: dragging it makes it nobody else’s').toBe(false);
      // Held while it resolves: the hand lets go of it where it last put it, and the drag is over.
      fireEvent.pointerDown(placed, { button: 0, clientX: 520, clientY: 360 });
      fireEvent.pointerMove(window, { clientX: 560, clientY: 380 });
      s.send(stackIs([48]));
      await waitFor(() => expect(canvas.querySelector('[data-placed-spell="9101"]:not([data-placed-leaving])')).toBeNull());
      fireEvent.pointerMove(window, { clientX: 600, clientY: 400 });
      expect(moved.filter(([id]) => id === 9101).map(([, at, grip]) => [grip, at.x])).toEqual([
        ['grab', 500],
        ['drop', 520],
        ['grab', 560],
        ['drop', 560],
      ]);
      fireEvent.pointerUp(window, { clientX: 610, clientY: 400 });
      expect(moved, 'nothing more once it has gone').toHaveLength(6);
    } finally {
      unsub();
    }
  });

  it('on touch, a tap on a stack item that never moves reads its card in the card view; a mouse click on it opens nothing', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play();
    inspectorDispose = mountInspector(canvas.querySelector<HTMLElement>('.board')!);
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101, 48]));
    await untilMatch(m, () => expect(m.view!.stack.map((i) => i.id)).toEqual([9101, 48]));
    const theirItem = await waitFor(() => canvas.querySelector<HTMLElement>('[data-placed-spell="48"]')!);
    const before = (await sent(s, m)).length;
    const view = () => canvas.querySelector<HTMLElement>('[data-testid="card-view"]');

    fireEvent.pointerDown(theirItem, { button: 0, clientX: 600, clientY: 200 });
    fireEvent.pointerUp(window, { clientX: 600, clientY: 200 });
    fireEvent.click(theirItem, { detail: 1, clientX: 600, clientY: 200 });
    expect(view(), 'a mouse click opens no card view: the hover already reads it').toBeNull();

    fireEvent.pointerDown(theirItem, { button: 0, pointerType: 'touch', clientX: 600, clientY: 200 });
    fireEvent.pointerUp(window, { pointerType: 'touch', clientX: 600, clientY: 200 });
    fireEvent.click(theirItem, { detail: 1, clientX: 600, clientY: 200 });
    expect(view(), 'the tap opened the card view').not.toBeNull();
    expect((await sent(s, m)).length, 'nothing reaches Forge').toBe(before);
  });

  it('a creature that is countered just lets go: no landing, nothing left over the board', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play(() => false);
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    s.send(stackIs([]));
    s.send(zones({ Graveyard: [card] }));
    await waitFor(() => expect(canvas.querySelector('[data-cast-ghost]')).toBeNull());
    expect(canvas.querySelector('[data-cast-lift]')).toBeNull();
    expect(canvas.querySelector('[data-cast-landing]')).toBeNull();
  });

  it('a played card Forge puts where the board draws no zone (shuffled into the library) comes off at the park clock, never held until the next play', async () => {
    const { s, m, canvas, card, rest } = await play(undefined, { holdClock: true });
    // Out of the hand and into no zone this screen is told of, with nothing of it on the stack.
    s.send(zones({ Hand: rest }));
    s.send(prompt('Priority'));
    await untilMatch(m, () => expect(mineOf(m).hand!.some((c) => c.id === card)).toBe(false));
    expect(canvas.querySelector(`[data-cast-ghost="${card}"]`), 'still up: a card mid-cast reads the same').not.toBeNull();
    vi.advanceTimersByTime(PARK_UNANSWERED_MS);
    expect(canvas.querySelector('[data-cast-lift]')).toBeNull();
    expect(canvas.querySelector('[data-cast-ghost]')).toBeNull();
  });

  it('a play Forge never answers floats back to the hand after PARK_UNANSWERED_MS', async () => {
    const { s, m, canvas, card } = await play(undefined, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    expect(standIn.getAttribute('data-cast-lift')).toBe('parked');
    vi.advanceTimersByTime(PARK_UNANSWERED_MS - 1);
    expect(standIn.getAttribute('data-cast-lift'), 'not a moment early').toBe('parked');
    vi.advanceTimersByTime(1);
    expect(standIn.getAttribute('data-cast-lift')).toBe('returning');
    vi.advanceTimersByTime(GLIDE_MS);
    expect(canvas.querySelector('[data-cast-lift]')).toBeNull();
    expect(canvas.querySelector('[data-cast-ghost]'), 'and the stand-in goes with it').toBeNull();
    expect((await sent(s, m)), 'nothing was sent to undo it').toEqual([['selectCard', card]]);
  });

  it('a picked-up hand card Forge takes out of the hand leaves no slot behind: the hand draws its gap only beside its card', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    const graveyard = mineOf(m).graveyard.map((c) => c.id);
    const gaps = () => canvas.querySelectorAll('[data-zone="hand"][data-owner="you"] [data-hand-gap]');
    for (const f of notify([prompt('Priority'), actionable([hand[1]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    fireEvent.pointerDown(cardEl(canvas, hand[1]!), { button: 0, clientX: 10, clientY: 10 });
    expect(gaps(), 'the slot it left is held open').toHaveLength(1);
    expect(gaps()[0]!.nextElementSibling, 'right where the card was').toBe(cardEl(canvas, hand[1]!));
    // Forge discards it while it is up (an opponent's effect): its element goes, and so must its slot.
    s.send(zones({ Hand: hand.filter((id) => id !== hand[1]), Graveyard: [...graveyard, hand[1]!] }));
    await untilMatch(m, () => expect(mineOf(m).hand!.some((c) => c.id === hand[1])).toBe(false));
    await waitFor(() => expect(canvas.querySelector(`[data-zone="hand"][data-owner="you"] [data-card-id="${hand[1]}"]`)).toBeNull());
    expect(gaps(), 'no slot is held for a card the hand no longer has').toHaveLength(0);
  });

  it('a play that floats home gives up the column it reserved: the row closes the gap at once', async () => {
    // jsdom has no geometry for `placementAt`: the release reserves the row's end through the same store.
    vi.spyOn(BoardModule, 'notePlayedTo').mockImplementation((id) => BoardModule.expectPlacement(0, 'back', { kind: 'end' }, id));
    const { m, canvas, card } = await play(undefined, { holdClock: true });
    const me = mineOf(m).id;
    expect(me, 'the seat the stub reserved for').toBe(0);
    const reserved = () => canvas.querySelector('[data-zone="battlefield"][data-owner="you"] li.zone__gap[data-expected]');
    expect(BoardModule.pendingPlacementFor(me)?.cardId, 'the release reserved its column').toBe(card);
    expect(reserved(), 'and the row draws the gap').not.toBeNull();
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    vi.advanceTimersByTime(PARK_UNANSWERED_MS);
    expect(standIn.getAttribute('data-cast-lift')).toBe('returning');
    expect(BoardModule.pendingPlacementFor(me), 'the card is going home: nothing is arriving').toBeNull();
    await waitFor(() => expect(reserved(), 'the gap closes with it').toBeNull());
  });

  it('a play on the stack keeps the column it reserved through the next cast, and resolves into it', async () => {
    // CI run 39563790118 (w59-stack): Keiga on the stack lost its gap the moment the viewer cast Remand.
    vi.spyOn(BoardModule, 'notePlayedTo').mockImplementation((id) => BoardModule.expectPlacement(0, 'back', { kind: 'end' }, id));
    const { s, m, canvas, card, rest, battlefield, arrive } = await play();
    const me = mineOf(m).id;
    const reserved = () => canvas.querySelector('[data-zone="battlefield"][data-owner="you"] li.zone__gap[data-expected]');
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    // The next cast: an instant, aimed — it reserves no column of its own.
    const instant = rest[0]!;
    s.send(retypeDelta(instant, ['Instant']));
    for (const f of notify([prompt('Priority'), actionable([instant]), okBar()])) s.send(f);
    await untilMatch(m, () => expect(mineOf(m).hand!.find((c) => c.id === instant)!.card.typeLine).toContain('Instant'));
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    fireEvent.pointerDown(cardEl(canvas, instant), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas.querySelector('[data-zone="battlefield"][data-owner="you"]')!, { clientX: 500, clientY: 300 });
    fireEvent.pointerUp(canvas.querySelector('[data-zone="battlefield"][data-owner="you"]')!, { clientX: 500, clientY: 300 });
    await s.untilClientFrames(2);
    expect(BoardModule.pendingPlacementFor(me)?.cardId, 'the spell on the stack is still coming to its column').toBe(card);
    expect(reserved(), 'and the row still draws its gap').not.toBeNull();
    s.send(stackIs([]));
    arrive();
    await waitFor(() => expect(BoardModule.pendingPlacementFor(me), 'it arrived: the column is its').toBeNull());
  });

  /*
   * CI run 37539089085 (2026-10-06): a land Forge never played was still parked
   * when the cleanup discard opened, and stayed hidden in the hand with the
   * discard unable to click it. The discard offers the card itself: it goes home
   * to be chosen.
   */
  it('a play Forge never answers goes home when a decision offers the card itself', async () => {
    // Held: the park's own give-up never fires here, so going home can only be the discard's doing.
    const { s, m, canvas, card, rest } = await play(undefined, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    expect(standIn.getAttribute('data-cast-lift')).toBe('parked');
    expect(cardEl(canvas, card).getAttribute('data-cast-lift'), 'the hand element is carried (hidden) while it waits').toBe('carried');
    // The cleanup discard: a selection over the whole hand, the parked card among it. Not about the play.
    s.send(prompt('Cleanup Phase\nSelect 1 card(s) to discard to bring your hand down to the maximum of 7 cards.'));
    s.send(selectables([card, ...rest], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(standIn.getAttribute('data-cast-lift')).toBe('returning');
    vi.advanceTimersByTime(GLIDE_MS);
    expect(canvas.querySelector('[data-cast-lift]'), 'the hand card is its own again').toBeNull();
    expect((await sent(s, m)), 'nothing was sent to undo it').toEqual([['selectCard', card]]);
  });

  it('a play Forge took and gave back, then offered in a selection, goes home at once', async () => {
    // table-fit 2026-10-07: the hidden land sat in the hand through the cleanup discard; the 4-second
    // give-up returned early on "it left the hand once" and never looked again — and the discard, which
    // offered the card itself, is Forge saying the play is over, so there is no clock to wait on at all.
    const { s, m, canvas, card, rest, battlefield } = await play();
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    // Forge moves it out of the hand (not yet on the battlefield)…
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    await untilMatch(m, () => expect(mineOf(m).hand!.some((c) => c.id === card)).toBe(false));
    // …the cleanup discard opens…
    s.send(prompt('Cleanup Phase\nSelect 1 card(s) to discard to bring your hand down to the maximum of 7 cards.'));
    s.send(selectables([card, ...rest], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    // …and the card is back in the hand, offered for the discard, with the selection still open.
    s.send(zones({ Hand: [card, ...rest], Battlefield: battlefield }));
    await untilMatch(m, () => expect(mineOf(m).hand!.some((c) => c.id === card)).toBe(true));
    await waitFor(() => expect(standIn.getAttribute('data-cast-lift')).toBe('returning'), { timeout: 1500 });
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]'), 'the hand card is its own again').toBeNull(), { timeout: GLIDE_MS + 1000 });
  });

  it('a play Forge IS asking about keeps waiting past PARK_UNANSWERED_MS', async () => {
    const { s, m, canvas, card } = await play(undefined, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    // Forge's question names the card: its own getAbilityToPlay, as every land click gets.
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 's0-9',
        method: 'getAbilityToPlay',
        hostCard: { kind: 'card', id: card },
        abilities: [{ kind: 'spellAbility', id: 7, label: 'Play land' }],
        triggerEvent: null,
      }),
    );
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));
    vi.advanceTimersByTime(PARK_UNANSWERED_MS + 500);
    expect(standIn.getAttribute('data-cast-lift'), 'still parked').toBe('parked');
  });

  it('a modal spell keeps waiting past PARK_UNANSWERED_MS while its modes are chosen, the card still in the hand', async () => {
    // The operator on Cryptic Command, 2026-10-11: "it seems to go back to hand after doing the first selection".
    const { s, m, canvas, card } = await play(undefined, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 's0-65',
        method: 'getChoices',
        message: 'Alice activated Cryptic Command - Choose a mode',
        min: 2,
        max: 2,
        choices: [
          { key: 'c0', label: 'Counter target spell.', ref: { kind: 'spellAbility', id: 741 } },
          { key: 'c1', label: 'Draw a card.', ref: { kind: 'spellAbility', id: 744 } },
          { key: 'c2', label: 'Tap all creatures your opponents control.', ref: { kind: 'spellAbility', id: 743 } },
        ],
        selected: [],
        modes: { min: 2, max: 2, card: { kind: 'card', id: card } },
      }),
    );
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));
    vi.advanceTimersByTime(PARK_UNANSWERED_MS + 500);
    expect(standIn.getAttribute('data-cast-lift'), 'still parked').toBe('parked');
  });

  /*
   * The operator, 2026-10-15: Cavern of Souls floated home under its own creature-type question, a
   * `getChoices` over plain words that names no card ("As Cavern of Souls enters, choose a creature
   * type" — a replacement, asked while the land is still in the hand). "Cards should never time out
   * and return to hand while decisions like this are on the screen."
   */
  it('a play keeps waiting past PARK_UNANSWERED_MS while any question is open, even one that names no card', async () => {
    const { s, m, canvas, card } = await play(undefined, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 's0-36',
        method: 'getChoices',
        message: 'Choose a creature type',
        min: 1,
        max: 1,
        choices: [
          { key: 'c0', label: 'Goblin', ref: null },
          { key: 'c1', label: 'Human', ref: null },
        ],
        selected: [],
      }),
    );
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));
    vi.advanceTimersByTime(PARK_UNANSWERED_MS * 2 + 500);
    expect(standIn.getAttribute('data-cast-lift'), 'still parked').toBe('parked');
    expect(cardEl(canvas, card).getAttribute('data-cast-lift'), 'and not drawn in the hand').toBe('carried');
  });

  it('a play keeps waiting past PARK_UNANSWERED_MS while a selection that does not offer it is open', async () => {
    const { s, m, canvas, card, rest } = await play(undefined, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    s.send(prompt('Select a card to put on top of your library'));
    s.send(selectables(rest, 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    vi.advanceTimersByTime(PARK_UNANSWERED_MS + 500);
    expect(standIn.getAttribute('data-cast-lift'), 'still parked').toBe('parked');
  });

  it('a play goes home at once when an open question offers the card itself as an answer', async () => {
    const { s, m, canvas, card } = await play();
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    s.send(
      parseServerFrame({
        kind: 'ask',
        callId: 's0-40',
        method: 'getChoices',
        message: 'Choose a card to discard',
        min: 1,
        max: 1,
        choices: [{ key: 'c0', label: 'Forest', ref: { kind: 'card', id: card } }],
        selected: [],
      }),
    );
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));
    await waitFor(() => expect(standIn.getAttribute('data-cast-lift')).toBe('returning'), { timeout: 1500 });
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]'), 'the hand card is its own again').toBeNull(), { timeout: GLIDE_MS + 1000 });
  });

  it('a card Forge stopped offering between the lift and the release is not sent, and floats back', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    s.send(actionable([]));
    await untilMatch(m, () => expect(m.weaklySelectable?.size ?? 0).toBe(0));
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('returning');
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

describe('a hand card named by an open selection or ask is an ordinary click, never lifted', () => {
  it('a selection naming a hand card: no lift, and a plain click sends selectCard at once', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    // The selection names the hand card directly, not Forge's priority-time actionable set.
    for (const f of notify([prompt('Reveal a Faerie?'), selectables([hand[0]!], 0, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    const face = cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!;
    fireEvent.pointerDown(face, { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'no lift while a selection is open').toBeNull();
    fireEvent.pointerUp(face, { clientX: 10, clientY: 10 });
    // Not suppressed this time — this press was never claimed as a lift.
    expect(fireEvent.click(face, { detail: 1 }), 'the native click reaches Board, unclaimed').toBe(true);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBeNull();
  });

  it('a selection naming a hand card: a drag still works the pre-wave way — commitDrag on release, no lift/arrow', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Reveal a Faerie?'), selectables([hand[0]!], 0, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'never lifted — this was never a cast').toBeNull();
    expect(await s.framesFrom(m), 'the ordinary drag sends nothing until release').toHaveLength(0);
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
  });

  it('an open ASK naming nothing offered: a hand card otherwise actionable still does not lift', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    // The actionable set alone would make this card castable — but an open
    // ask empties `boardInteraction`'s whole offer first, so the card is not
    // even "under" the press.
    const dialogAsk = parseServerFrame({
      kind: 'ask',
      callId: 'c-ask',
      method: 'showOptionDialog',
      message: 'Choose one',
      title: 'Choose',
      icon: null,
      options: ['A', 'B'],
      defaultOption: 0,
    });
    for (const f of notify([prompt('Priority'), actionable([hand[0]!]), dialogAsk])) s.send(f);
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'an open ask outranks the actionable set').toBeNull();
    fireEvent.pointerUp(cardEl(canvas, hand[0]!), { clientX: 10, clientY: 10 });
    expect(await s.framesFrom(m), 'nothing sent — this press claimed no gesture of ours').toHaveLength(0);
  });

  it('no selection, no ask, the card IS in the actionable set: lifts exactly as before', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('lifted');
  });
});

/*
 * `selectCard` alone never told `Board` WHERE the player put a card, so a
 * newly-arrived permanent always appended to the end of its row.
 * `Board.tsx` exports `notePlayedTo`/`previewPlayedTo` for exactly this; these
 * cases are about THIS lane's half of the contract — that the seam is called
 * at the right moments with the right arguments — never about `Board`'s own
 * hit-testing geometry, which is its own suite's job (`Board.test.ts`).
 */
describe('a cast tells Board where it landed, through the seam Board provides', () => {
  it('calls notePlayedTo exactly once, at the release, with the release’s own point', async () => {
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(BoardModule, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(noteSpy, 'still lifted — nothing sent yet').not.toHaveBeenCalled();
    fireEvent.pointerMove(myBattlefield, { clientX: 650, clientY: 500 });
    fireEvent.pointerUp(myBattlefield, { clientX: 700, clientY: 520 });
    expect(noteSpy).toHaveBeenCalledTimes(1);
    expect(noteSpy).toHaveBeenCalledWith(hand[0], { x: 700, y: 520 }, mineOf(m).hand![0]!.card.typeLine);
  });

  it('previewPlayedTo tracks the pointer for a no-target card over the viewer’s own battlefield, and goes null off it', async () => {
    const { s, m, canvas } = await gestureBoard();
    const previewSpy = vi.spyOn(BoardModule, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    const myHand = canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myHand, { clientX: 60, clientY: 714 });
    expect(previewSpy).toHaveBeenLastCalledWith(null);
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    await frame();
    expect(previewSpy).toHaveBeenLastCalledWith({ x: 400, y: 300 });
    fireEvent.pointerMove(myBattlefield, { clientX: 450, clientY: 320 });
    await frame();
    expect(previewSpy).toHaveBeenLastCalledWith({ x: 450, y: 320 });
    fireEvent.pointerUp(myBattlefield, { clientX: 450, clientY: 320 });
    expect(previewSpy).toHaveBeenLastCalledWith(null);
  });

  it('the preview runs once per frame, with the last point — not once per pointer move', async () => {
    // The operator, 2026-10-07: the lifted card "gets stuck" the moment it crosses onto the battlefield.
    // previewPlayedTo measures every slot and pile; per move it forced a layout per move.
    const { s, m, canvas } = await gestureBoard();
    const previewSpy = vi.spyOn(BoardModule, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    previewSpy.mockClear();
    for (let i = 0; i < 20; i++) fireEvent.pointerMove(myBattlefield, { clientX: 300 + i * 5, clientY: 300 });
    expect(previewSpy, 'nothing measured inside the moves themselves').not.toHaveBeenCalled();
    await frame();
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(previewSpy).toHaveBeenLastCalledWith({ x: 395, y: 300 });
    fireEvent.pointerUp(myBattlefield, { clientX: 395, clientY: 300 });
    expect(previewSpy, 'the lift ending clears it at once').toHaveBeenLastCalledWith(null);
  });

  it('previewPlayedTo is never called for a card that needs a target — it never lands in a row', async () => {
    const { s, m, canvas } = await gestureBoard();
    const previewSpy = vi.spyOn(BoardModule, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    await frame();
    expect(previewSpy).not.toHaveBeenCalledWith({ x: 400, y: 300 });
  });

  it('previewPlayedTo is cleared on Escape, same as the lift itself', async () => {
    const { s, m, canvas } = await gestureBoard();
    const previewSpy = vi.spyOn(BoardModule, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    await frame();
    expect(previewSpy).toHaveBeenLastCalledWith({ x: 400, y: 300 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(previewSpy).toHaveBeenLastCalledWith(null);
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
  });

  it('neither function is ever called for a BATTLEFIELD card (a land tapped for mana, say)', async () => {
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(BoardModule, 'notePlayedTo');
    const previewSpy = vi.spyOn(BoardModule, 'previewPlayedTo');
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    expect(noteSpy).not.toHaveBeenCalled();
    expect(previewSpy).not.toHaveBeenCalled();
  });
});

/*
 * Wave 89 §D, Settled 5/6: a touch tap reads a card instead of acting on it; a mouse click is every
 * case above, byte-identical. The inspector is mounted alongside the gesture layer here, exactly as
 * `Board.tsx` and `LiveBoard.tsx` wire them together in production — `card-view`/`card-view-action`
 * are its own markup, and `install.ts` only ever reaches them through `openCardView`.
 */
describe('wave 89 §D — a touch tap reads a hand card and acts on a permanent; a mouse click is unchanged', () => {
  /**
   * Press and release at the same point with no movement — a tap, never a drag — plus the native
   * `click` a real touch tap's `pointerup` always fires right after, on the same element: jsdom
   * never synthesizes that click on its own (every other test in this file that cares fires it
   * explicitly too, see "the native click is swallowed, not answered"), and this module's own
   * swallow (`clicks.arm`) is written for THAT click, not a later, unrelated one.
   */
  function tap(el: HTMLElement, x = 10, y = 10): void {
    fireEvent.pointerDown(el, { button: 0, pointerType: 'touch', clientX: x, clientY: y });
    fireEvent.pointerUp(el, { pointerType: 'touch', clientX: x, clientY: y });
    fireEvent.click(el, { detail: 1, clientX: x, clientY: y });
  }

  function mountedBoard(canvas: HTMLElement): HTMLElement {
    const board = canvas.querySelector<HTMLElement>('.board')!;
    inspectorDispose = mountInspector(board);
    return board;
  }

  it('a tap on a hand card floats it home, opens the card view with a Cast action, and sends nothing — then the action casts it', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const face = cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!;

    tap(face);

    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'the review’s own bug: this must never stay lifted/armed').not.toBe('lifted');
    expect(await s.framesFrom(m), 'the tap itself reads; it never casts').toHaveLength(0);
    const view = board.querySelector('[data-testid="card-view"]');
    expect(view, 'the one expanded card view opened').not.toBeNull();
    const action = view!.querySelector<HTMLButtonElement>('[data-testid="card-view-action"]')!;
    expect(action.dataset.verb, 'a hand card’s offer is a cast').toBe('cast');

    fireEvent.click(action);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
  });

  it('a card view opened before Forge offers the card gains its Cast when the offer arrives', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);

    tap(cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!);
    const view = board.querySelector('[data-testid="card-view"]');
    expect(view, 'the view opens on a read-tap with nothing offered').not.toBeNull();
    expect(view!.querySelector('[data-testid="card-view-action"]'), 'nothing to do yet').toBeNull();

    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    await expect
      .poll(() => board.querySelector<HTMLElement>('[data-testid="card-view-action"]')?.dataset.verb, { message: 'the same open view now offers the cast' })
      .toBe('cast');
    expect(board.querySelector('[data-testid="card-view"]'), 'it is the view the tap opened, not a new one').toBe(view);
    expect(await s.framesFrom(m), 'nothing was sent').toHaveLength(0);
  });

  /*
   * A permanent is the exception to the read-tap (the operator, 2026-11-02, on a tapped Swamp opening
   * full screen: "i would expect tapping it to be just seeing it tap not it becoming full screen"): on
   * the battlefield a tap does what a mouse click does, and a long press reads.
   */
  it('a tap on a permanent Forge offers nothing for does nothing visible: no card view, nothing sent', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    tap(cardEl(canvas, theirs[0]!).querySelector<HTMLButtonElement>('button')!);

    expect(await s.framesFrom(m), 'nothing reached Forge').toHaveLength(0);
    expect(board.querySelector('[data-testid="card-view"]'), 'no card view for a tap on a permanent').toBeNull();
  });

  it('a tap on a permanent Forge offers at priority does what a click does: it sends selectCard and opens no card view', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!, theirs[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    // The viewer's own permanent (arrangeable, so `Board`'s own press) and one this layer claims
    // because it is offered and not arrangeable (the other seat's): both are clicks.
    tap(cardEl(canvas, mine[0]!).querySelector<HTMLButtonElement>('button')!);
    await s.untilClientFrames(1);
    tap(cardEl(canvas, theirs[0]!).querySelector<HTMLButtonElement>('button')!);
    await s.untilClientFrames(2);

    expect(await sent(s, m), 'each tap is the click').toEqual([
      ['selectCard', mine[0]!],
      ['selectCard', theirs[0]!],
    ]);
    expect(board.querySelector('[data-testid="card-view"]'), 'no card view for a tap on a permanent').toBeNull();
  });

  it('a long press on a permanent at priority reads it: the card view opens with its Activate action and nothing is sent until that is pressed', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const face = cardEl(canvas, mine[0]!).querySelector<HTMLButtonElement>('button')!;

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
    await new Promise((resolve) => setTimeout(resolve, LONG_PRESS_MS + 60));
    fireEvent.pointerUp(face, { pointerType: 'touch', clientX: 10, clientY: 10 });
    const click = fireEvent.click(face, { detail: 1 });

    expect(click, 'the long press’s own click is swallowed — it must not also activate').toBe(false);
    expect(await s.framesFrom(m), 'read, not activated').toHaveLength(0);
    const view = board.querySelector('[data-testid="card-view"]');
    expect(view, 'the long press opened the view').not.toBeNull();
    const action = view!.querySelector<HTMLButtonElement>('[data-testid="card-view-action"]')!;
    expect(action.dataset.verb).toBe('activate');

    fireEvent.click(action);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);
  });

  it('dragging a hand card past the hand’s edge still plays it, on touch exactly as on mouse', async () => {
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(BoardModule, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    const face = cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!;

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { pointerType: 'touch', clientX: 400, clientY: 300 });
    fireEvent.pointerUp(myBattlefield, { pointerType: 'touch', clientX: 400, clientY: 300 });
    await s.untilClientFrames(1);

    expect(await sent(s, m)).toEqual([['selectCard', hand[0]!]]);
    expect(noteSpy).toHaveBeenCalledWith(hand[0], { x: 400, y: 300 }, mineOf(m).hand![0]!.card.typeLine);
  });

  it('while a selection is open, a touch tap still chooses — Settled 6, same as a mouse click', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    s.send(selectables([theirs[0]!], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    const face = cardEl(canvas, theirs[0]!).querySelector<HTMLButtonElement>('button')!;

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.pointerUp(face, { pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.click(face, { detail: 1 });
    await s.untilClientFrames(1);

    expect(await sent(s, m)).toEqual([['selectCard', theirs[0]!]]);
  });

  it('while a selection is open, a long-press opens the card view with a Target action instead of choosing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    s.send(selectables([theirs[0]!], 1, 1));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    const cardLi = cardEl(canvas, theirs[0]!);
    const face = cardLi.querySelector<HTMLButtonElement>('button')!;

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
    await new Promise((resolve) => setTimeout(resolve, LONG_PRESS_MS + 60));
    fireEvent.pointerUp(face, { pointerType: 'touch', clientX: 10, clientY: 10 });
    const click = fireEvent.click(face, { detail: 1 });

    expect(click, 'the long-press’s own click is swallowed — it must not also choose').toBe(false);
    expect(await s.framesFrom(m), 'read, not chosen').toHaveLength(0);
    const view = board.querySelector('[data-testid="card-view"]');
    expect(view, 'the long-press opened the view').not.toBeNull();
    const action = view!.querySelector<HTMLButtonElement>('[data-testid="card-view-action"]')!;
    expect(action.dataset.verb).toBe('target');

    fireEvent.click(action);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', theirs[0]!]]);
  });

  it('mouse is unchanged: a click still arms the two-step lift, never opens the card view', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const face = cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!;

    fireEvent.pointerDown(face, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(face, { clientX: 10, clientY: 10 });

    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'still lifted — the mouse two-step, untouched').toBe('lifted');
    expect(board.querySelector('[data-testid="card-view"]'), 'a mouse click never opens the card view').toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * Portrait's hand carousel (`./hand.css`: `touch-action: pan-x` on the viewer's hand cards): a
 * sideways swipe is the browser's scroll, a clear upward drag is still this layer's play. The card's
 * own inline `touch-action` stands in for the stylesheet, which jsdom does not load.
 */
/*
 * The operator, on Abzan Devotee: "should not pop up the mana ability when i'm trying to drag it.
 * only on mouse up should it appear and only if it wasn't dragged"; ruling the same day, "not just
 * on release, but also only if on release and no drag happened. and yes, everything... otherwise
 * theres no way to drag cards": a mana source's ring opens only on a release that crossed no drag,
 * retiring the old press-drag-release outright. A press claims nothing, so an arrangeable
 * permanent's own reorder-drag (`Board.tsx`'s `useArrangeDrag`) is free to start on it exactly as
 * it would on a card with no ring at all.
 */
describe('a mana source’s ring opens only on a release that crossed no drag (AF626)', () => {
  async function ringBoard() {
    const board = await gestureBoard();
    const land = mineOf(board.m).battlefield[0]!.id;
    for (const f of notify([prompt('Priority'), actionable([land])])) board.s.send(f);
    await untilMatch(board.m, () => expect(boardInteraction(board.m).selectable.has(land)).toBe(true));
    const ask = parseServerFrame({
      kind: 'ask',
      callId: 'c-1',
      method: 'getAbilityToPlay',
      hostCard: { kind: 'card', id: land },
      abilities: [
        { kind: 'spellAbility', id: 11, label: '{T}: Add {W}.', mana: { makes: 'W', amount: 1 } },
        { kind: 'spellAbility', id: 12, label: '{T}: Add {U}.', mana: { makes: 'U', amount: 1 } },
      ],
      triggerEvent: null,
    }) as { abilities: readonly OfferedAbility[] };
    board.m.manaRings = new Map([[land, ask.abilities]]);
    const li = cardEl(board.canvas, land);
    return { ...board, land, li };
  }

  it('a press opens no ring and claims nothing: the browser’s own default stands, free for an arrangeable permanent’s own drag', async () => {
    const { m, li } = await ringBoard();
    const press = fireEvent.pointerDown(li, { button: 0, clientX: 300, clientY: 400 });
    expect(press, 'not claimed — left to whatever else a press on this card starts').toBe(true);
    expect(heldManaPress(m), 'nothing opens on the press').toBeNull();
    fireEvent.pointerUp(li, { clientX: 300, clientY: 400 });
  });

  it('a press that crosses the drag slop before letting go opens no ring and sends nothing', async () => {
    const { s, m, li } = await ringBoard();
    fireEvent.pointerDown(li, { button: 0, clientX: 300, clientY: 400 });
    fireEvent.pointerMove(li, { clientX: 300 + 40, clientY: 400 });
    fireEvent.pointerUp(li, { clientX: 300 + 40, clientY: 400 });
    expect(heldManaPress(m), 'a drag opens no ring').toBeNull();
    expect(await s.framesFrom(m), 'a drag sends nothing of this gesture’s own').toHaveLength(0);
  });

  it('a release with no drag sends the click and holds the ring, at the release point', async () => {
    const { s, m, li } = await ringBoard();
    fireEvent.pointerDown(li, { button: 0, clientX: 300, clientY: 400 });
    fireEvent.pointerUp(li, { clientX: 300, clientY: 400 });
    expect(heldManaPress(m), 'the ring opens, held, on the release').not.toBeNull();
    expect(heldManaPress(m)?.at).toEqual({ x: 300, y: 400, finger: false });
    expect(await s.framesFrom(m), 'the click went out').toHaveLength(1);
    releaseHeldPress(m);
  });

  it('a touch press claims nothing either: the lane’s own pan and a touch arrange-drag are both left alone', async () => {
    const { m, li } = await ringBoard();
    const press = fireEvent.pointerDown(li, { button: 0, pointerType: 'touch', clientX: 300, clientY: 400 });
    expect(press, 'not claimed on touch either').toBe(true);
    const move = new Event('touchmove', { bubbles: true, cancelable: true });
    li.dispatchEvent(move);
    expect(move.defaultPrevented, 'the candidate alone never cancels the browser’s own touchmove').toBe(false);
    fireEvent.pointerCancel(li, { pointerType: 'touch' });
    expect(heldManaPress(m), 'the cancelled candidate opened nothing').toBeNull();
  });
});

describe('portrait hand carousel — a sideways swipe scrolls, an upward drag plays', () => {
  async function carouselBoard() {
    const board = await gestureBoard();
    const hand = mineOf(board.m).hand!.map((c) => c.id);
    for (const f of notify([prompt('Priority'), actionable([hand[0]!])])) board.s.send(f);
    await untilMatch(board.m, () => expect(board.m.weaklySelectable).not.toBeNull());
    const li = cardEl(board.canvas, hand[0]!);
    li.style.touchAction = 'pan-x';
    return { ...board, id: hand[0]!, li, face: li.querySelector<HTMLButtonElement>('button')! };
  }

  it('a sideways move leaves the press alone, and the pan’s pointercancel drops the lift quietly, sending nothing', async () => {
    const { s, m, canvas, id, li, face } = await carouselBoard();

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 100, clientY: 300 });
    fireEvent.pointerMove(face, { pointerType: 'touch', clientX: 160, clientY: 290 });
    expect(canvas.hasAttribute('data-dragging'), 'a sideways move never starts this layer’s drag').toBe(false);
    fireEvent.pointerCancel(face, { pointerType: 'touch' });

    expect(li.hasAttribute('data-cast-lift'), 'gone at once — no float home').toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(cardEl(canvas, id)).toBe(li);
  });

  it('a clear upward drag onto the battlefield still plays the card', async () => {
    const { s, m, canvas, id, face } = await carouselBoard();
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 100, clientY: 300 });
    fireEvent.pointerMove(myBattlefield, { pointerType: 'touch', clientX: 110, clientY: 120 });
    fireEvent.pointerUp(myBattlefield, { pointerType: 'touch', clientX: 110, clientY: 120 });
    await s.untilClientFrames(1);

    expect(await sent(s, m)).toEqual([['selectCard', id]]);
  });

  /** A cancelable `touchmove` as the browser raises it after the same input's `pointermove`: whether the layer cancelled it. */
  function touchMoveCancelled(at: Element): boolean {
    const event = new Event('touchmove', { bubbles: true, cancelable: true });
    at.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it('a drag this layer has taken cancels the browser’s touchmove, so no pan or fling outlives it; a sideways swipe and a press under the slop do not', async () => {
    const { canvas, face } = await carouselBoard();
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 100, clientY: 300 });
    fireEvent.pointerMove(face, { pointerType: 'touch', clientX: 102, clientY: 298 });
    expect(touchMoveCancelled(face), 'under the slop: still the browser’s').toBe(false);
    fireEvent.pointerMove(face, { pointerType: 'touch', clientX: 160, clientY: 290 });
    expect(touchMoveCancelled(face), 'sideways: the lane’s scroll').toBe(false);
    fireEvent.pointerCancel(face, { pointerType: 'touch' });

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', clientX: 100, clientY: 300 });
    fireEvent.pointerMove(myBattlefield, { pointerType: 'touch', clientX: 110, clientY: 120 });
    expect(touchMoveCancelled(myBattlefield), 'upward past the slop: this layer’s drag').toBe(true);
    fireEvent.pointerUp(myBattlefield, { pointerType: 'touch', clientX: 110, clientY: 120 });
    expect(touchMoveCancelled(myBattlefield), 'after the lift: nothing held').toBe(false);
  });

  it('a mouse pointer moving on its own mid-tap is not the touch’s move: the tap still reads, nothing cast', async () => {
    const { s, m, canvas, face } = await carouselBoard();
    const board = canvas.querySelector<HTMLElement>('.board')!;
    inspectorDispose = mountInspector(board);
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(face, { button: 0, pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 300 });
    // Chromium's own fake move for the parked mouse, far up the table — never this touch's.
    fireEvent.pointerMove(myBattlefield, { pointerType: 'mouse', pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(face, { pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 300 });
    fireEvent.click(face, { detail: 1 });

    expect(await s.framesFrom(m), 'a tap reads; it never casts').toHaveLength(0);
    expect(board.querySelector('[data-testid="card-view"]'), 'the tap opened the card view').not.toBeNull();
  });

  it('a mouse drag sideways is unchanged: it moves the lift as it always has', async () => {
    const { canvas, face } = await carouselBoard();
    fireEvent.pointerDown(face, { button: 0, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(face, { buttons: 1, clientX: 160, clientY: 300 });
    expect(canvas.hasAttribute('data-dragging')).toBe(true);
  });
});

/*
 * The operator, 2026-10-17: "can we make attacker/blocker asigning be click to 'enter drag state'
 * and click to 'assign attacker/blocker'". A mouse's click on this seat's own attacker or blocker
 * takes it up and sends nothing; the arrow follows the pointer; the next press is where a drag
 * would have let go.
 */
describe('a click takes an attacker or a blocker up, and the next click is where it lets go', () => {
  /** A press and release with no travel, then the click the browser follows them with — on the card's own face. */
  function click(el: HTMLElement, init: { pointerType?: string } = {}): void {
    const face = el.querySelector<HTMLElement>('button') ?? el;
    fireEvent.pointerDown(face, { button: 0, clientX: 20, clientY: 20, ...init });
    fireEvent.pointerUp(face, { button: 0, clientX: 20, clientY: 20, ...init });
    fireEvent.click(face, { detail: 1, clientX: 20, clientY: 20 });
  }

  /** Declaring attackers in Forge's live window, the opponent's first card a planeswalker. */
  async function attackingBoard() {
    const ctx = await declaringAttackersBoard();
    const { s, m } = ctx;
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    const pw = theirsOf(m).battlefield[0]!.id;
    s.send(retypeDelta(pw, ['Planeswalker'], ['Jace']));
    await untilMatch(m, () => expect(theirsOf(m).battlefield.find((c) => c.id === pw)!.card.typeLine).toContain('Planeswalker'));
    for (const f of notify([prompt('Declare attackers'), attackBar(), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(pw)).toBe(true));
    return { ...ctx, attacker, pw, opponent: theirsOf(m).id };
  }

  /** Declaring blockers: two attackers, Forge's current one highlighted, this seat's creature the candidate. */
  async function blockingBoard() {
    const ctx = await gestureBoard();
    const { s, m } = ctx;
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const blocker = mineOf(m).battlefield[0]!.id;
    s.send(phaseDelta('COMBAT_DECLARE_BLOCKERS', theirsOf(m).id));
    s.send(attackingDelta([theirs[0]!, theirs[1]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([prompt('Select a blocker'), actionable([blocker]), highlight([theirs[0]!], true)])) s.send(f);
    await untilMatch(m, () => expect(m.highlighted!.size).toBe(1));
    return { ...ctx, blocker, attackers: [theirs[0]!, theirs[1]!] as const };
  }

  const arrowOf = (canvas: HTMLElement) => overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]');

  it('the first click sends nothing, and the arrow leaves the attacker and follows the pointer', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    click(cardEl(canvas, attacker));
    expect(canvas.hasAttribute('data-aiming')).toBe(true);
    fireEvent.pointerMove(document.body, { clientX: 300, clientY: 200 });
    const arrow = arrowOf(canvas);
    expect(arrow, 'the arrow is drawn').not.toBeNull();
    expect(arrow!.getAttribute('data-mode')).toBe('drag');
    expect(arrow!.getAttribute('data-source')).toBe(String(attacker));
    expect(canvas.querySelector('[data-attack-pending]'), 'the arrow alone marks it: no dashed outline').toBeNull();
    expect(await s.framesFrom(m), 'nothing has left').toHaveLength(0);
  });

  it('the second click on the planeswalker attacks it: selectCard(pw), then the attacker once Forge marks it', async () => {
    const { s, m, canvas, attacker, pw } = await attackingBoard();
    holdBoardClock();
    click(cardEl(canvas, attacker));
    fireEvent.pointerMove(cardEl(canvas, pw), { clientX: 200, clientY: 140 });
    expect(arrowOf(canvas)!.getAttribute('data-target'), 'the tip snaps to the planeswalker').toBe(`card:${pw}`);
    click(cardEl(canvas, pw));
    await s.untilClientFrames(1);
    expect(await sent(s, m), 'the defender alone, and its own click swallowed').toEqual([['selectCard', pw]]);
    s.send(highlight([pw], true));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', pw],
      ['selectCard', attacker],
    ]);
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
  });

  it('the second click on the opponent attacks them: selectPlayer, then the attacker once Forge marks them', async () => {
    const { s, m, canvas, attacker, opponent } = await attackingBoard();
    holdBoardClock();
    click(cardEl(canvas, attacker));
    click(faceEl(canvas, opponent));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectPlayer', opponent]]);
    s.send(highlightPlayers([opponent], true));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectPlayer', opponent],
      ['selectCard', attacker],
    ]);
  });

  it('the second click on the attacker itself is what one click used to be: one selectCard', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    click(cardEl(canvas, attacker));
    click(cardEl(canvas, attacker));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', attacker]]);
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
  });

  it('a second click elsewhere lets go with nothing sent, and starts nothing of its own', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    click(cardEl(canvas, attacker));
    click(canvas.querySelector<HTMLElement>('[data-zone="battlefield"]')!);
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    expect(arrowOf(canvas)).toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('Escape lets go with nothing sent', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    click(cardEl(canvas, attacker));
    fireEvent.pointerMove(document.body, { clientX: 300, clientY: 200 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    expect(arrowOf(canvas)).toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a right-click lets go with nothing sent, and opens no menu', async () => {
    const { s, m, canvas, attacker, pw } = await attackingBoard();
    click(cardEl(canvas, attacker));
    fireEvent.pointerDown(cardEl(canvas, pw), { button: 2, clientX: 200, clientY: 140 });
    const menu = vi.fn();
    document.addEventListener('contextmenu', menu);
    fireEvent.contextMenu(cardEl(canvas, pw));
    document.removeEventListener('contextmenu', menu);
    expect(menu, 'the right-click was the aim’s').not.toHaveBeenCalled();
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('it drops itself when Forge leaves the attack input', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    click(cardEl(canvas, attacker));
    expect(canvas.hasAttribute('data-aiming')).toBe(true);
    await deliver(s, m, [phaseDelta('COMBAT_DECLARE_BLOCKERS', mineOf(m).id)]);
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    expect(arrowOf(canvas)).toBeNull();
    expect(await s.framesFrom(m)).toHaveLength(0);
  });

  it('a finger’s tap is still the card’s click: it declares at once', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    click(cardEl(canvas, attacker), { pointerType: 'touch' });
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', attacker]]);
  });

  it('a blocker: click it, click an attacker, and it blocks that one — the attacker first, then the blocker', async () => {
    const { s, m, canvas, blocker, attackers } = await blockingBoard();
    holdBoardClock();
    click(cardEl(canvas, blocker));
    expect(await s.framesFrom(m)).toHaveLength(0);
    fireEvent.pointerMove(cardEl(canvas, attackers[1]), { clientX: 200, clientY: 140 });
    expect(arrowOf(canvas)!.getAttribute('data-target')).toBe(`card:${attackers[1]}`);
    expect(canvas.querySelector('[data-attack-pending]'), 'a blocker is not marked as an attack').toBeNull();
    click(cardEl(canvas, attackers[1]));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', attackers[1]]]);
    s.send(highlight([attackers[0]!], false));
    s.send(highlight([attackers[1]!], true));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', attackers[1]],
      ['selectCard', blocker],
    ]);
  });

  it('a blocker clicked twice is one click: unassigned, it blocks nothing', async () => {
    const { s, m, canvas, blocker } = await blockingBoard();
    click(cardEl(canvas, blocker));
    click(cardEl(canvas, blocker));
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
  /** Declaring attackers against the opponent alone: no planeswalker, no battle. */
  async function loneDefenderBoard() {
    const ctx = await declaringAttackersBoard();
    const { s, m } = ctx;
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([prompt('Declare attackers'), attackBar(), actionable([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    return { ...ctx, attacker };
  }

  /** Declaring blockers against one attacker, Forge's current one. */
  async function oneAttackerBoard() {
    const ctx = await gestureBoard();
    const { s, m } = ctx;
    const attacker = theirsOf(m).battlefield[0]!.id;
    const blocker = mineOf(m).battlefield[0]!.id;
    s.send(phaseDelta('COMBAT_DECLARE_BLOCKERS', theirsOf(m).id));
    s.send(attackingDelta([attacker]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([prompt('Select a blocker'), actionable([blocker]), highlight([attacker], true)])) s.send(f);
    await untilMatch(m, () => expect(m.highlighted!.size).toBe(1));
    return { ...ctx, blocker };
  }

  it('combatAimer: an attacker aims only when there is a choice of defender — the opponent alone is none, a planeswalker out is one', async () => {
    const lone = await loneDefenderBoard();
    expect(combatAimer(lone.m, lone.attacker), 'the opponent alone').toBe(false);
    lone.s.send(retypeDelta(theirsOf(lone.m).battlefield[0]!.id, ['Planeswalker'], ['Jace']));
    await untilMatch(lone.m, () => expect(combatAimer(lone.m, lone.attacker), 'a planeswalker out').toBe(true));
  });

  it('combatAimer: a blocker facing one attacker does not aim', async () => {
    const { m, blocker } = await oneAttackerBoard();
    expect(combatAimer(m, blocker)).toBe(false);
  });

  it('combatAimer: a blocker facing two attackers aims', async () => {
    const { m, blocker } = await blockingBoard();
    expect(combatAimer(m, blocker)).toBe(true);
  });

  it('against the opponent alone one click declares the attacker: its own selectCard, nothing aimed', async () => {
    const { s, m, canvas, attacker } = await loneDefenderBoard();
    click(cardEl(canvas, attacker));
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    expect(arrowOf(canvas)).toBeNull();
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', attacker]]);
  });

  it('against one attacker one click blocks it: the blocker’s own selectCard, nothing aimed', async () => {
    const { s, m, canvas, blocker } = await oneAttackerBoard();
    click(cardEl(canvas, blocker));
    expect(canvas.hasAttribute('data-aiming')).toBe(false);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', blocker]]);
  });
});
