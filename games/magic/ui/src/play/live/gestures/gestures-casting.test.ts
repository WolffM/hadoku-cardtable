// @vitest-environment jsdom
/*
 * The pointer layer casting a card, against a real server replaying a real
 * game: nothing reaches Forge until the release, a card offered from the
 * graveyard or the library's top, the park that holds a played card where it
 * was let go until Forge has it, a hand card an open selection names, and
 * where a cast tells `Board` it landed. As in `gestures.test.ts`, every
 * assertion is about what went on the wire; the harness is
 * `gestures.testing.ts`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeRect, stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';
import { setMotionChoices } from '@hadoku/ui-shell/motion';
import { fireEvent, waitFor } from '@testing-library/react';
import { parseServerFrame, type ServerFrame } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, highlightFrame, promptFrame, selectablesFrame, weaklyFrame } from '../../../../../packages/forge-wire/src/frames.testing.ts';

// The namespace, purely so the placement tests can `vi.spyOn` the two placement functions `cast.ts`/`install.ts`
// call across the module boundary without reaching into `placement.ts`'s own
// `PENDING_PLACEMENTS` or its hit-testing — this file's job is "did the gestures
// call the seam right", never "did the placement's geometry answer right".
import * as Placement from '../../placement.ts';
import * as CastModule from './cast.ts';
import { onSpellMoved } from '../stack-registry.ts';
import { untilMatch } from '../replay-server.ts';
import { GLIDE_MS } from '../../motion.ts';
import { installGestures } from './index.ts';
import { PARK_UNANSWERED_MS } from './park.ts';
import { mountInspector } from '../../inspect/index.ts';
import { drawn } from '@hadoku/game-ui/dom.testing.ts';
import {
  boxAt,
  cardEl,
  faceEl,
  GAME_KEY,
  gestureBoard,
  gestures,
  holdBoardClock,
  mineOf,
  notify,
  overlayOf,
  retypeDelta,
  sent,
  setGestures,
  setInspectorDispose,
  theirsOf,
  useGestureBoard,
} from './gestures.testing.ts';

useGestureBoard();

/** The next frame. Each file keeps its own: the motion ratchet counts a direct `requestAnimationFrame(` outside a test file, and a wait is not motion. */
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
/** This file's own delta numbers for the frames it builds; the kit's builders count theirs. */
let seq = 27;

/** A spell on the stack, as a brand-new StackItem naming its card. */
function stackItem(stackId: number, sourceCardId: number, ability = false): ServerFrame {
  return parseServerFrame(
    deltaFrame(++seq, {}, { [String((2 << 28) | stackId)]: { _type: 2, _id: stackId, SourceCard: { t: 'int', v: sourceCardId }, Ability: { t: 'bool', v: ability } } }),
  );
}

/** The game's stack, top first, as Forge now holds it. */
const stackIs = (stackIds: number[]): ServerFrame => parseServerFrame(deltaFrame(++seq, { [GAME_KEY]: { _type: 3, _id: 1, Stack: { t: 'list', v: stackIds.map((id) => ({ t: 'int', v: id })) } } }));

/** The viewer's hand as Forge now holds it — a card being cast leaves it the moment the cast goes out. */
const handDelta = (ids: number[]): ServerFrame =>
  parseServerFrame(deltaFrame(++seq, {
    [String((1 << 28) | 0)]: { _type: 1, _id: 0, Hand: { t: 'list', v: ids.map((id) => ({ t: 'int', v: id })) } },
  }));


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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!, hand[1]!])])) s.send(f);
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
   * ceiling (`zones.css`, the comment on a hand card's size), so it can be bigger than the
   * battlefield's; `drawCastLift`'s `'lifted'` pins the battlefield's own
   * value onto the card the instant it lifts, not later.
   */
  it('a lifted card is sized like the battlefield’s own card, not the hand’s', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    const noteSpy = vi.spyOn(Placement, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    // A permanent card may be released anywhere: let go where it cannot stand, it lands in the next
    // free board space rather than floating back with nothing sent.
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(Placement, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!, hand[2]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);

    s.send(parseServerFrame(selectablesFrame([], 0, 1))); // every player legal, same shape every other click-target case uses
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    fireEvent.pointerMove(faceEl(canvas, 1), { clientX: 500, clientY: 50 });
    const arrow = await waitFor(() => drawn(overlay.querySelector<SVGElement>('[data-testid="targeter"]')));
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
    const noteSpy = vi.spyOn(Placement, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
   * A card brought back over the hand and clicked goes back in the hand. The
   * path: a click-armed card (no button held)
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myHand = canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="you"]')!;
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    const face = cardEl(canvas, hand[0]!).querySelector<HTMLButtonElement>('button')!;

    // Lift with a click — arms, does not resolve — then carry it OUT before
    // bringing it back over the viewer's own hand, with no button held throughout.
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!]), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(parseServerFrame(selectablesFrame([theirsOf(m).battlefield[0]!.id], 1, 1)));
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
    const endTurnBar = buttonsFrame({ label2: 'End Turn' });
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!]), endTurnBar])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!]), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(parseServerFrame(selectablesFrame([theirsOf(m).battlefield[0]!.id], 1, 1)));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!]), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;
    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(parseServerFrame(selectablesFrame([theirsOf(m).battlefield[0]!.id], 1, 1)));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!]), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;
    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(parseServerFrame(selectablesFrame([theirsOf(m).battlefield[0]!.id], 1, 1)));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!]), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    s.send(parseServerFrame(selectablesFrame([theirsOf(m).battlefield[0]!.id], 1, 1)));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    // The zone itself, not a card inside it: nothing Forge's selection names.
    fireEvent.pointerDown(theirBattlefield, { button: 0, clientX: 999, clientY: 999 });
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([['selectCard', hand[2]!], ['selectButtonCancel']]);
  });

  it('a left click on nothing once the cast’s own selection has a pick in it cancels nothing: the pick stays, and a right-click still cancels', async () => {
    const { s, m, hand, theirBattlefield } = await parkedOnTarget();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    s.send(parseServerFrame(selectablesFrame(theirs, 0, 2)));
    s.send(parseServerFrame(highlightFrame([theirs[0]!], true)));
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
    s.send(parseServerFrame(selectablesFrame(theirsOf(m).battlefield.map((c) => c.id), 0, 3)));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!]), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);

    s.send(handDelta(hand.filter((id) => id !== hand[2])));
    s.send(parseServerFrame(promptFrame('Select any target')));
    await waitFor(() => expect(canvas.querySelector(`[data-board-card="${hand[2]}"]`)).toBeNull());
    s.send(parseServerFrame(selectablesFrame([theirsOf(m).battlefield[0]!.id], 1, 1)));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([cast]), buttonsFrame()])) s.send(f);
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

    const atRelease = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
    expect(atRelease.dataset.source, 'the arrow is out from the release, before the pointer moves again').toBe(String(cast));

    const target = cardEl(canvas, theirsOf(m).battlefield[0]!.id);
    fireEvent.pointerMove(target, { clientX: 520, clientY: 60 });
    const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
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
    const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
    expect(arrow.dataset.source).toBe(String(cast));
    expect(arrow.querySelector('path')!.getAttribute('d'), 'from the park point').toMatch(/^M 500 50 Q /);
  });

  it('a parked cast that Forge finishes without ever asking a question clears on its own', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const theirBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="them"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(theirBattlefield, { clientX: 500, clientY: 50 });
    fireEvent.pointerUp(theirBattlefield, { clientX: 500, clientY: 50 });
    await s.untilClientFrames(1);
    expect(cardEl(canvas, hand[2]!).getAttribute('data-cast-lift')).toBe('parked');

    // Forge never opened a selection for this cast: it left the hand, resolved, and is in the graveyard.
    s.send(parseServerFrame(deltaFrame(++seq, { [String((1 << 28) | 0)]: { _type: 1, _id: 0, Graveyard: { t: 'list', v: [{ t: 'int', v: hand[2]! }] } } })));
    s.send(handDelta(hand.filter((id) => id !== hand[2])));
    s.send(parseServerFrame(promptFrame('Priority')));
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]')).toBeNull());
    expect(canvas.querySelector('[data-cast-ghost]')).toBeNull();
  });

  it('an offered BATTLEFIELD card is never lifted — only a hand card is, lands tappable for mana included', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    // A battlefield permanent Forge offers (a land, for its mana ability, say)
    // must not be treated as a hand card to cast, whatever Forge offers it for.
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document.body, { clientX: 300, clientY: 300 });
    expect(cardEl(canvas, mine[0]!).getAttribute('data-cast-lift')).toBeNull();
    fireEvent.pointerUp(document.body, { clientX: 300, clientY: 300 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * A flashback card (Cabal Therapy) is picked up from the graveyard and played like a spell, not
 * aimed: its target arrow comes after the spell is played.
 */
describe('a card Forge offers from the graveyard is picked up like a hand card', () => {
  /** A card of the viewer's hand moved to their graveyard, and offered there at priority. */
  async function inGraveyard() {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    const hand = mineOf(m).hand!.map((c) => c.id);
    const card = hand[0]!;
    s.send(parseServerFrame(deltaFrame(++seq, { [String((1 << 28) | 0)]: { _type: 1, _id: 0, Graveyard: { t: 'list', v: [{ t: 'int', v: card }] } } })));
    s.send(handDelta(hand.slice(1)));
    for (const f of notify([promptFrame('Priority'), weaklyFrame([card])])) s.send(f);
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

    s.send(parseServerFrame(deltaFrame(++seq, { [String((1 << 28) | 0)]: { _type: 1, _id: 0, Graveyard: { t: 'list', v: [] } } })));
    s.send(handDelta([...hand, card]));
    s.send(parseServerFrame(promptFrame('Priority')));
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
    s.send(parseServerFrame(selectablesFrame([card], 1, 1)));
    await waitFor(() => expect(canvas.querySelector(`[data-board-card="${card}"][data-selectable]`)).not.toBeNull());
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, card).getAttribute('data-cast-lift')).toBeNull();
    fireEvent.pointerUp(cardEl(canvas, card), { clientX: 10, clientY: 10 });
  });
});

/*
 * Sen Triplets: the opponent plays with their hand revealed, and the viewer may cast spells and play
 * lands from it. A card Forge offers there is picked up and carried as the viewer's own hand card is,
 * never aimed with an arrow.
 */
describe("a card Forge offers from the other seat's revealed hand is picked up like a hand card", () => {
  /** A card of the viewer's hand moved into the other seat's hand, shown to the viewer, and offered there at priority. */
  async function inTheirHand() {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    const hand = mineOf(m).hand!.map((c) => c.id);
    const card = hand[0]!;
    const them = theirsOf(m);
    s.send(handDelta(hand.slice(1)));
    s.send(
      parseServerFrame(
        deltaFrame(++seq, {
          [String((1 << 28) | them.id)]: { _type: 1, _id: them.id, Hand: { t: 'list', v: [card].map((id) => ({ t: 'int', v: id })) } },
          [String(card)]: { _type: 0, _id: card, PlayerMayLook: { t: 'list', v: [{ t: 'int', v: 0 }] } },
        }),
      ),
    );
    for (const f of notify([promptFrame('Priority'), weaklyFrame([card])])) s.send(f);
    await waitFor(() => expect(canvas.querySelector(`[data-zone="hand"][data-owner="them"] [data-board-card="${card}"]`)).not.toBeNull());
    await untilMatch(m, () => expect(m.weaklySelectable?.has(card)).toBe(true));
    const theirHand = canvas.querySelector<HTMLElement>('[data-zone="hand"][data-owner="them"]')!;
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    return { ...board, card, theirHand, myBattlefield };
  }

  it('the press lifts it, no arrow is drawn while it is carried, and the release over the table casts it', async () => {
    const { s, m, canvas, card, myBattlefield } = await inTheirHand();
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

  it('let go back over their hand, it goes home and nothing is sent', async () => {
    const { s, m, canvas, card, theirHand, myBattlefield } = await inTheirHand();
    fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    expect(theirHand.hasAttribute('data-cancel-hint'), 'no cancel cue over the table').toBe(false);
    fireEvent.pointerMove(theirHand, { clientX: 20, clientY: 20 });
    expect(theirHand.hasAttribute('data-cancel-hint'), 'the cancel cue is on the hand it came from').toBe(true);
    fireEvent.pointerUp(theirHand, { clientX: 20, clientY: 20 });
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]')).toBeNull(), { timeout: GLIDE_MS + 1000 });
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * Courser of Kruphix shows both players the top card of the library, and a land there can be
 * played from it.
 */
describe('the top card of the library, offered while the board draws it, is picked up like a hand card', () => {
  /** A card of the viewer's hand put on top of their library, its face known, and offered there at priority. */
  async function onLibrary() {
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    const hand = mineOf(m).hand!.map((c) => c.id);
    const card = hand[0]!;
    s.send(parseServerFrame(deltaFrame(++seq, { [String((1 << 28) | 0)]: { _type: 1, _id: 0, Library: { t: 'list', v: [{ t: 'int', v: card }] } } })));
    s.send(handDelta(hand.slice(1)));
    for (const f of notify([promptFrame('Priority'), weaklyFrame([card])])) s.send(f);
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
    s.send(parseServerFrame(deltaFrame(++seq, { [String((1 << 28) | 0)]: { _type: 1, _id: 0, Library: { t: 'list', v: [{ t: 'int', v: next }] } } })));
    s.send(handDelta(rest.slice(1)));
    await waitFor(() => expect(canvas.querySelector(`[data-zone="library"] [data-library-top][data-board-card="${next}"]`)).not.toBeNull());
    const fresh = cardEl(canvas, next);
    expect(fresh.getAttribute('style') ?? '', 'no inline position carried over').not.toMatch(/left|top|transform/);
    expect(fresh.hasAttribute('data-cast-lift')).toBe(false);
  });

  it('is never arranged, offered or not: it sits under the avatar, and a drag of it is only ever the play', async () => {
    const { s: server, canvas, card } = await onLibrary();
    expect(cardEl(canvas, card).hasAttribute('data-arrange-card')).toBe(false);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([])])) server.send(f);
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
 * A played card must not snap back to the hand at the release and stay there until Forge moves it
 * (a shockland's "pay 2 life?" question, a spell's time on the stack), and the stack must not flash a
 * creature nobody responded to (Dark Confidant).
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
    parseServerFrame(deltaFrame(++seq, { [PLAYER_KEY]: { _type: 1, _id: 0, ...Object.fromEntries(Object.entries(lists).map(([zone, ids]) => [zone, ints(ids)])) } }));
  const stackEl = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-zone="stack"]')!;

  /** Lift the first hand card and let it go over the viewer's own battlefield, at (400, 300). */
  /** `reduced`: Card motion off, the player's switch. `holdClock`: the board's clock is held from just before the release, so the park's own timers move only when the test moves them. */
  async function play(reduced = false, { holdClock = false } = {}) {
    if (reduced) setMotionChoices({ cardMotion: false });
    const board = await gestureBoard();
    const { s, m, canvas } = board;
    const hand = mineOf(m).hand!.map((c) => c.id);
    const battlefield = mineOf(m).battlefield.map((c) => c.id);
    const card = hand[0]!;
    for (const f of notify([promptFrame('Priority'), weaklyFrame([card]), buttonsFrame()])) s.send(f);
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
    // Fast Mode off, a card let go at a column past the end must fly there, not appear. Board moves a placed card into its column in a layout effect after the
    // gesture's notify, and a card that becomes its own pile is a new element: the old one was hidden
    // and flown to, the new one painted at once.
    const { s, m, canvas, card, arrive } = await play();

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
    stubBox(fresh, { left: 600, top: 500, width: 40, height: 56 });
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
    // With free placement the first land put down at the row's centre stays there, so the next
    // release lands on its pile — and the click after that press selected the pile's land too, a second select while
    // Forge was mid-getAbilityToPlay for the first. Lands stopped landing from the third one on.
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    const land = mineOf(m).battlefield[0]!.id;
    const card = hand[0]!;
    for (const f of notify([promptFrame('Priority'), weaklyFrame([card, land]), buttonsFrame()])) s.send(f);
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
    const { s, m, canvas, card, arrive } = await play(true);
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
    const { canvas, card, arrive } = await play();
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
    // The caster's handover telemetry: handed over mid-glide, the stack card was drawn 2–4 px
    // from where the stand-in stood.
    // The row's reserved gap, which this board draws no layout for.
    const spy = vi
      .spyOn(CastModule, 'expectedGapBox')
      .mockReturnValue(fakeRect({ left: 500, top: 280, width: 60, height: 84 }));
    // The glide ends when the test says so: on a loaded runner the steps below took longer than its 300 ms.
    const glides = holdGlides();
    try {
      const { s, m, canvas, card, rest, battlefield } = await play();
      const ghost = await waitFor(() => {
        const g = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
        expect(g.style.left, 'gliding into the gap').toBe('530px');
        return g;
      });
      s.send(zones({ Hand: rest, Battlefield: battlefield }));
      s.send(stackItem(9101, card));
      s.send(stackIs([9101]));
      await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
      const placed = await waitFor(() => drawn(canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')));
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

  describe('Card motion off reaches the layer', () => {
    afterEach(() => setMotionChoices({}));

    it('with the switch off and no seam passed, a played card is simply in its row: nothing travels', async () => {
      setMotionChoices({ cardMotion: false });
      const { s, m, canvas } = await gestureBoard();
      gestures!.dispose();
      setGestures(installGestures({ canvas, match: m }));
      const hand = mineOf(m).hand!.map((c) => c.id);
      const battlefield = mineOf(m).battlefield.map((c) => c.id);
      const card = hand[0]!;
      for (const f of notify([promptFrame('Priority'), weaklyFrame([card]), buttonsFrame()])) s.send(f);
      await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
      const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
      fireEvent.pointerDown(cardEl(canvas, card), { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
      fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
      await s.untilClientFrames(1);
      s.send(zones({ Hand: hand.filter((id) => id !== card), Battlefield: [...battlefield, card] }));
      await waitFor(() => expect(onMyBattlefield(canvas, card)).not.toBeNull());
      await waitFor(() => expect(canvas.querySelector('[data-cast-lift]')).toBeNull());
      expect(canvas.querySelector('[data-cast-ghost]')).toBeNull();
      expect(canvas.querySelector('.board-entry'), 'no entry stand-in travels').toBeNull();
      expect(onMyBattlefield(canvas, card)!.hasAttribute('data-cast-landing'), 'it is simply there').toBe(false);
    });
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
    const placed = await waitFor(() => drawn(canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')));
    expect(placed.style.getPropertyValue('--placed-x'), 'the card is still where it was let go').toBe('400px');
    expect(placed.hasAttribute('data-mine')).toBe(true);

    s.send(stackIs([]));
    arrive();
    await waitFor(() => expect(onMyBattlefield(canvas, card)).not.toBeNull());
    await waitFor(() => expect(canvas.querySelector('[data-placed-spell="9101"]')).toBeNull());
    expect(stackEl(canvas).getAttribute('data-count')).toBe('0');
  });

  it('a spell alone on the stack stays drawn at its park point however long the opponent takes, and through a question', async () => {
    const { s, m, canvas, card, rest, battlefield } = await play(false, { holdClock: true });
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101]));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    await waitFor(() => expect(canvas.querySelector('[data-placed-spell="9101"]')).not.toBeNull());
    expect(stackEl(canvas).getAttribute('data-carried'), 'the stack says a played card is also standing in for it').toBe('1');
    // The opponent holds priority past the park’s own clock, twice, then Forge asks this seat something about the resolving spell.
    vi.advanceTimersByTime(PARK_UNANSWERED_MS * 2);
    for (const f of notify([promptFrame('Choose a creature'), selectablesFrame([battlefield[0]!], 1, 1)])) s.send(f);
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
    const placed = await waitFor(() => drawn(canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')));
    boxAt(placed, 370, 270, 60, 60); // centre (400, 300) — jsdom has no layout otherwise.
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    // The played card, waiting at its park point, is the spell — `live/placed.ts`'s own element now, not the ghost.
    expect(canvas.querySelector(`[data-cast-ghost="${card}"]`)).toBeNull();
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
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
    const placed = await waitFor(() => drawn(canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')));
    boxAt(placed, 370, 270, 60, 60); // centre (400, 300)
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    for (const [x, y] of [
      [220, 180],
      [600, 50],
      [900, 700],
    ]) {
      fireEvent.pointerMove(canvas, { clientX: x, clientY: y });
      expect(placed.style.getPropertyValue('--placed-x'), 'the card never follows the pointer').toBe('400px');
      expect(placed.style.getPropertyValue('--placed-y')).toBe('300px');
      const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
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
    const placed = await waitFor(() => drawn(canvas.querySelector<HTMLElement>('[data-placed-spell="9101"]')));
    expect(placed.hasAttribute('data-mine'), 'the viewer’s own spell').toBe(true);
    const moved: Array<[number, { x: number; y: number }, string]> = [];
    const unsub = onSpellMoved((id, at, grip) => moved.push([id, at, grip]));
    const before = (await sent(s, m)).length; // the park itself already sent its own selectCard — the drag must send nothing MORE
    try {
      fireEvent.pointerDown(placed, { button: 0, clientX: 400, clientY: 300 });
      fireEvent.pointerMove(window, { clientX: 500, clientY: 350 }); // past DRAG_SLOP_PX
      await frame();
      expect(placed.style.getPropertyValue('--placed-x'), 'moved live, mid-drag').toBe('500px');
      expect(placed.style.getPropertyValue('--placed-y')).toBe('350px');
      fireEvent.pointerUp(window, { clientX: 520, clientY: 360 });
      await frame();
      expect(placed.style.getPropertyValue('--placed-x'), 'settles at the release point').toBe('520px');
      expect(placed.style.getPropertyValue('--placed-y')).toBe('360px');
      expect((await sent(s, m)).length, 'no cast, no target — nothing new reaches Forge').toBe(before);
      expect(moved.filter(([id]) => id === 9101).map(([, , grip]) => grip), 'lane W hears this hand take hold past the slop and let go, by the stack item’s own id').toEqual(['grab', 'drop']);
      // Theirs is picked up the same way: either player drags any stack item.
      const theirItem = await waitFor(() => {
        const el = canvas.querySelector<HTMLElement>('[data-placed-spell="48"]');
        expect(el, 'their spell is drawn').not.toBeNull();
        return el!;
      });
      expect(theirItem.hasAttribute('data-mine'), 'theirs').toBe(false);
      fireEvent.pointerDown(theirItem, { button: 0, clientX: 600, clientY: 200 });
      fireEvent.pointerMove(window, { clientX: 660, clientY: 260 });
      await frame();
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
    setInspectorDispose(mountInspector(canvas.querySelector<HTMLElement>('.board')!));
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    s.send(stackItem(9101, card));
    s.send(stackIs([9101, 48]));
    await untilMatch(m, () => expect(m.view!.stack.map((i) => i.id)).toEqual([9101, 48]));
    const theirItem = await waitFor(() => drawn(canvas.querySelector<HTMLElement>('[data-placed-spell="48"]')));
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
    const { s, m, canvas, card, rest, battlefield } = await play();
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
    const { s, m, canvas, card, rest } = await play(false, { holdClock: true });
    // Out of the hand and into no zone this screen is told of, with nothing of it on the stack.
    s.send(zones({ Hand: rest }));
    s.send(parseServerFrame(promptFrame('Priority')));
    await untilMatch(m, () => expect(mineOf(m).hand!.some((c) => c.id === card)).toBe(false));
    expect(canvas.querySelector(`[data-cast-ghost="${card}"]`), 'still up: a card mid-cast reads the same').not.toBeNull();
    vi.advanceTimersByTime(PARK_UNANSWERED_MS);
    expect(canvas.querySelector('[data-cast-lift]')).toBeNull();
    expect(canvas.querySelector('[data-cast-ghost]')).toBeNull();
  });

  it('a play Forge never answers floats back to the hand after PARK_UNANSWERED_MS', async () => {
    const { s, m, canvas, card } = await play(false, { holdClock: true });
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[1]!])])) s.send(f);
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
    vi.spyOn(Placement, 'notePlayedTo').mockImplementation((id) => Placement.expectPlacement(0, 'back', { kind: 'end' }, id));
    const { m, canvas, card } = await play(false, { holdClock: true });
    const me = mineOf(m).id;
    expect(me, 'the seat the stub reserved for').toBe(0);
    const reserved = () => canvas.querySelector('[data-zone="battlefield"][data-owner="you"] li.zone__gap[data-expected]');
    expect(Placement.pendingPlacementFor(me)?.cardId, 'the release reserved its column').toBe(card);
    expect(reserved(), 'and the row draws the gap').not.toBeNull();
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    vi.advanceTimersByTime(PARK_UNANSWERED_MS);
    expect(standIn.getAttribute('data-cast-lift')).toBe('returning');
    expect(Placement.pendingPlacementFor(me), 'the card is going home: nothing is arriving').toBeNull();
    await waitFor(() => expect(reserved(), 'the gap closes with it').toBeNull());
  });

  it('a play on the stack keeps the column it reserved through the next cast, and resolves into it', async () => {
    // A creature spell on the stack keeps its gap when the viewer casts another spell over it.
    vi.spyOn(Placement, 'notePlayedTo').mockImplementation((id) => Placement.expectPlacement(0, 'back', { kind: 'end' }, id));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([instant]), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(mineOf(m).hand!.find((c) => c.id === instant)!.card.typeLine).toContain('Instant'));
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    fireEvent.pointerDown(cardEl(canvas, instant), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas.querySelector('[data-zone="battlefield"][data-owner="you"]')!, { clientX: 500, clientY: 300 });
    fireEvent.pointerUp(canvas.querySelector('[data-zone="battlefield"][data-owner="you"]')!, { clientX: 500, clientY: 300 });
    await s.untilClientFrames(2);
    expect(Placement.pendingPlacementFor(me)?.cardId, 'the spell on the stack is still coming to its column').toBe(card);
    expect(reserved(), 'and the row still draws its gap').not.toBeNull();
    s.send(stackIs([]));
    arrive();
    await waitFor(() => expect(Placement.pendingPlacementFor(me), 'it arrived: the column is its').toBeNull());
  });

  /*
   * A land Forge never played can still be parked
   * when the cleanup discard opens, hidden in the hand with the
   * discard unable to click it. The discard offers the card itself: it goes home
   * to be chosen.
   */
  it('a play Forge never answers goes home when a decision offers the card itself', async () => {
    // Held: the park's own give-up never fires here, so going home can only be the discard's doing.
    const { s, m, canvas, card, rest } = await play(false, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    expect(standIn.getAttribute('data-cast-lift')).toBe('parked');
    expect(cardEl(canvas, card).getAttribute('data-cast-lift'), 'the hand element is carried (hidden) while it waits').toBe('carried');
    // The cleanup discard: a selection over the whole hand, the parked card among it. Not about the play.
    s.send(parseServerFrame(promptFrame('Cleanup Phase\nSelect 1 card(s) to discard to bring your hand down to the maximum of 7 cards.')));
    s.send(parseServerFrame(selectablesFrame([card, ...rest], 1, 1)));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(standIn.getAttribute('data-cast-lift')).toBe('returning');
    vi.advanceTimersByTime(GLIDE_MS);
    expect(canvas.querySelector('[data-cast-lift]'), 'the hand card is its own again').toBeNull();
    expect((await sent(s, m)), 'nothing was sent to undo it').toEqual([['selectCard', card]]);
  });

  it('a play Forge took and gave back, then offered in a selection, goes home at once', async () => {
    // The hidden land sat in the hand through the cleanup discard; the 4-second
    // give-up returned early on "it left the hand once" and never looked again — and the discard, which
    // offered the card itself, is Forge saying the play is over, so there is no clock to wait on at all.
    const { s, m, canvas, card, rest, battlefield } = await play();
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    // Forge moves it out of the hand (not yet on the battlefield)…
    s.send(zones({ Hand: rest, Battlefield: battlefield }));
    await untilMatch(m, () => expect(mineOf(m).hand!.some((c) => c.id === card)).toBe(false));
    // …the cleanup discard opens…
    s.send(parseServerFrame(promptFrame('Cleanup Phase\nSelect 1 card(s) to discard to bring your hand down to the maximum of 7 cards.')));
    s.send(parseServerFrame(selectablesFrame([card, ...rest], 1, 1)));
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    // …and the card is back in the hand, offered for the discard, with the selection still open.
    s.send(zones({ Hand: [card, ...rest], Battlefield: battlefield }));
    await untilMatch(m, () => expect(mineOf(m).hand!.some((c) => c.id === card)).toBe(true));
    await waitFor(() => expect(standIn.getAttribute('data-cast-lift')).toBe('returning'), { timeout: 1500 });
    await waitFor(() => expect(canvas.querySelector('[data-cast-lift]'), 'the hand card is its own again').toBeNull(), { timeout: GLIDE_MS + 1000 });
  });

  it('a play Forge IS asking about keeps waiting past PARK_UNANSWERED_MS', async () => {
    const { s, m, canvas, card } = await play(false, { holdClock: true });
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
    // Cryptic Command: the card must not go back to hand after the first mode is chosen.
    const { s, m, canvas, card } = await play(false, { holdClock: true });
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
   * Cavern of Souls floated home under its own creature-type question, a
   * `getChoices` over plain words that names no card ("As Cavern of Souls enters, choose a creature
   * type" — a replacement, asked while the land is still in the hand). "Cards should never time out
   * and return to hand while decisions like this are on the screen."
   */
  it('a play keeps waiting past PARK_UNANSWERED_MS while any question is open, even one that names no card', async () => {
    const { s, m, canvas, card } = await play(false, { holdClock: true });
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
    const { s, m, canvas, card, rest } = await play(false, { holdClock: true });
    const standIn = canvas.querySelector<HTMLElement>(`[data-cast-ghost="${card}"]`)!;
    s.send(parseServerFrame(promptFrame('Select a card to put on top of your library')));
    s.send(parseServerFrame(selectablesFrame(rest, 1, 1)));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;
    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    s.send(parseServerFrame(weaklyFrame([])));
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
    for (const f of notify([promptFrame('Reveal a Faerie?'), selectablesFrame([hand[0]!], 0, 1)])) s.send(f);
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
    for (const f of notify([promptFrame('Reveal a Faerie?'), selectablesFrame([hand[0]!], 0, 1)])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!]), dialogAsk])) s.send(f);
    await untilMatch(m, () => expect(m.asks).toHaveLength(1));

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift'), 'an open ask outranks the actionable set').toBeNull();
    fireEvent.pointerUp(cardEl(canvas, hand[0]!), { clientX: 10, clientY: 10 });
    expect(await s.framesFrom(m), 'nothing sent — this press claimed no gesture of ours').toHaveLength(0);
  });

  it('no selection, no ask, the card IS in the actionable set: lifts exactly as before', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());

    fireEvent.pointerDown(cardEl(canvas, hand[0]!), { button: 0, clientX: 10, clientY: 10 });
    expect(cardEl(canvas, hand[0]!).getAttribute('data-cast-lift')).toBe('lifted');
  });
});

/*
 * `selectCard` alone never told `Board` WHERE the player put a card, so a
 * newly-arrived permanent always appended to the end of its row.
 * `placement.ts` exports `notePlayedTo`/`previewPlayedTo` for exactly this; these
 * cases are about THIS lane's half of the contract — that the seam is called
 * at the right moments with the right arguments — never about `Board`'s own
 * hit-testing geometry, which is its own suite's job (`Board.test.ts`).
 */
describe('a cast tells Board where it landed, through the seam Board provides', () => {
  it('calls notePlayedTo exactly once, at the release, with the release’s own point', async () => {
    const { s, m, canvas } = await gestureBoard();
    const noteSpy = vi.spyOn(Placement, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    const previewSpy = vi.spyOn(Placement, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    // A lifted card must not stick the moment it crosses onto the battlefield.
    // previewPlayedTo measures every slot and pile; per move it forced a layout per move.
    const { s, m, canvas } = await gestureBoard();
    const previewSpy = vi.spyOn(Placement, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    const previewSpy = vi.spyOn(Placement, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[2]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, hand[2]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    await frame();
    expect(previewSpy).not.toHaveBeenCalledWith({ x: 400, y: 300 });
  });

  it('previewPlayedTo is cleared on Escape, same as the lift itself', async () => {
    const { s, m, canvas } = await gestureBoard();
    const previewSpy = vi.spyOn(Placement, 'previewPlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    const noteSpy = vi.spyOn(Placement, 'notePlayedTo');
    const previewSpy = vi.spyOn(Placement, 'previewPlayedTo');
    const mine = mineOf(m).battlefield.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    const myBattlefield = canvas.querySelector<HTMLElement>('[data-zone="battlefield"][data-owner="you"]')!;

    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(myBattlefield, { clientX: 400, clientY: 300 });
    fireEvent.pointerUp(myBattlefield, { clientX: 400, clientY: 300 });
    expect(noteSpy).not.toHaveBeenCalled();
    expect(previewSpy).not.toHaveBeenCalled();
  });
});

