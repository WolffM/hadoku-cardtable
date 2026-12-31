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
 * The first block, `describe('dragging a card, and the targeter arrow')`, pins
 * the drag and the arrow: the slop, the snap, stack items staying click-only, a
 * drop on nothing legal sending nothing, and no click suppression. The blocks
 * after it are the press's other readings and the target arrow: the partition
 * with the arrange gesture, a finger's pan, the mulligan's pick, the box that
 * taps lands, the arrow's snap, click targeting, a touch tap, the mana ring
 * and the hand carousel. Attack and block are `gestures-combat.test.ts`'s, a
 * cast and its park `gestures-casting.test.ts`'s, and the harness the three
 * share is `gestures.testing.ts`.
 */

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { parseServerFrame, type OfferedAbility, type ServerFrame } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, highlightFrame, phaseDelta, promptFrame, selectablesFrame, weaklyFrame } from '../../../../../packages/forge-wire/src/frames.testing.ts';

import * as Placement from '../../placement.ts';
import { answerAsk, boardInteraction, selectCard, type LiveMatch } from '../match.ts';
import { deliver, untilMatch, type ReplayServer } from '../replay-server.ts';
import { needsTarget } from './cast.ts';
import { TAPPED_PENDING_ATTR, UNTAPPED_PENDING_ATTR } from './pending.ts';
import { TIP_INSET } from '@hadoku/ui-shell/effects';
import { MATCH_EVENTS } from '../transport.ts';
import { heldManaPress, releaseHeldPress } from '../mana-press.ts';
import { LONG_PRESS_MS, mountInspector } from '../../inspect/index.ts';
import { drawn } from '@hadoku/game-ui/dom.testing.ts';
import {
  attackingDelta,
  boxAt,
  cardEl,
  changes,
  declaringAttackersBoard,
  drag,
  faceEl,
  GAME_KEY,
  gestureBoard,
  gestures,
  mineOf,
  notify,
  overlayOf,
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

/* ── dragging a card, and the targeter arrow ─────────────────────────── */

describe('dragging a card, and the targeter arrow', () => {
  it('a drag from a card Forge offered onto the opponent’s seat sends selectCard then selectPlayer', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [source, other] = [mine[0]!, mine[1]!];
    // A selection Forge wants TWO of, so the source is sent as well as the drop.
    for (const f of notify([promptFrame('Choose two'), selectablesFrame([source, other], 1, 2)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose two'), selectablesFrame([source, target], 1, 2)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([source, target], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables!.max).toBe(1));

    drag(cardEl(canvas, source), cardEl(canvas, target));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', target]]);
  });

  it('a drag of a card Forge did not offer does nothing and says nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([mine[0]!], 1, 1)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([mine[0]!, mine[1]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    drag(cardEl(canvas, mine[0]!), cardEl(canvas, theirs[0]!));
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', mine[0]!]]);

    // And a drop outside every zone still does nothing and says nothing.
    drag(cardEl(canvas, mine[1]!), document.body);
    expect(await s.framesFrom(m)).toHaveLength(1);
  });

  /*
   * The zone drop, and it is asserted from the HAND.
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    expect(cardEl(canvas, hand[0]!).hasAttribute('data-arrange-card')).toBe(false);

    // A hand card only casts by crossing into the VIEWER'S OWN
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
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
   * Dragging on the table must not highlight the words the pointer crosses.
   * A press this layer CLAIMS refuses the browser's default
   * from the press itself, because `./gestures.css`'s `user-select: none` is
   * written only once the press has passed the slop and the selection has begun
   * by then.
   *
   * It is deliberately NOT done on a press the arrangement owns: cancelling
   * `pointerdown` is also how the native HTML5 drag is cancelled, and that press
   * IS a native drag. The card carries a static `user-select: none` instead
   * (`../../zones.css`), which is what covers it.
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([mine[0]!], 1, 1)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull();
    fireEvent.pointerDown(cardEl(canvas, mine[0]!), { button: 0, clientX: 10, clientY: 10 });
    // Over nothing in particular: the arrow follows the pointer, unsnapped.
    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 120, clientY: 90 });
    const arrow = await waitFor(() => drawn(overlay.querySelector<SVGElement>('[data-testid="targeter"]')));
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose two'), selectablesFrame([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    const stack = canvas.querySelector<HTMLElement>('[data-zone="stack"]') ?? canvas.querySelector<HTMLElement>('.board')!;
    fireEvent.pointerDown(stack, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
    fireEvent.pointerUp(faceEl(canvas, 1), { clientX: 200, clientY: 140 });
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectPlayer', 1]]);
  });

  // A spell that cannot target a player must not snap its arrow to a player's face. The bridge names
  // the players a selection accepts; a face it did not name takes no arrow and no release.
  describe('a selection that names its players', () => {
    const withPlayers = (cards: number[], players: number[]) =>
      parseServerFrame({ ...selectablesFrame(cards, 1, 1), players: players.map((id) => ({ kind: 'player', id })) });

    async function pointAtFace(players: number[]) {
      const { s, m, canvas } = await gestureBoard();
      const theirs = theirsOf(m).battlefield.map((c) => c.id);
      for (const f of notify([promptFrame('Choose a target')])) s.send(f);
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
    for (const f of notify([promptFrame('Choose two'), selectablesFrame([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose two'), selectablesFrame([mine[0]!, mine[1]!], 1, 2)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    gestures!.dispose();
    setGestures(null);

    drag(cardEl(canvas, mine[0]!), cardEl(canvas, mine[1]!));
    expect(await s.framesFrom(m)).toHaveLength(0);
    expect(canvas.querySelector('[data-testid="targeter"]')).toBeNull();
    expect(canvas.querySelector('[data-attack-intent]')).toBeNull();
  });
});

/* ── the partition with lane A's arrange gesture ─────────────────────── */

/**
 * The arrange gesture (`useArrangeDrag.ts`'s `useArrangeDrag`) and this layer both start on a press. The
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
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', theirsOf(m).id)));
    s.send(attackingDelta([theirs[0]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([promptFrame('Select a blocker'), weaklyFrame([blocker]), highlightFrame([theirs[0]!], true)])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!, mine[1]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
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
   * **Rearranging is not an act**, so a press that starts one must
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([offered])])) s.send(f);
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
   * `e2e/play.spec.ts`'s "two friends play one Forge match", in its drag section,
   * pays for a spell it just cast by dragging a land ALREADY on the battlefield; `e2e/table-fit.spec.ts` drags an equally-offered
   * land between rows to ARRANGE it. Only "which input is Forge parked on" tells
   * them apart, and `payingMana` reads that off the prompt's own card plus the
   * payment input's button label — never off the prompt's prose.
   */
  it('during a payment, an offered battlefield land is THIS layer’s though it stays arrangeable — the press is claimed', async () => {
    const { s, m, canvas } = await gestureBoard();
    const land = mineOf(m).battlefield[0]!.id;
    // Forge's payment input: the bar first (it is emitted before the prompt), then
    // the prompt naming the ability paid for, then what can pay.
    for (const f of notify([buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay {1}{U}', { card: land }), weaklyFrame([land])])) s.send(f);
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
    for (const f of notify([buttonsFrame({ label1: 'Auto', enable1: false, focus1: false }), promptFrame('Pay {7}', { card: land }), weaklyFrame([land])])) s.send(f);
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
    for (const f of notify([buttonsFrame({ label1: 'Auto', enable1: true, focus1: true }), promptFrame('Pay {1}{U}', { card: land }), weaklyFrame([land])])) s.send(f);
    await untilMatch(m, () => expect(m.promptCard).toBe(land));

    // The payment ends and priority comes back. Forge's next PROMPT names no
    // card; the Auto bar has not been replaced yet.
    s.send(parseServerFrame(promptFrame('Priority')));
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
    for (const f of notify([buttonsFrame(), promptFrame('Priority'), weaklyFrame([land])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([mine[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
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

/*
 * A phone must always be able to scroll the board, in combat too, where a box used to take the drag.
 * A finger on empty board is the browser's pan, in every state; only a mouse draws a box.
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([mine[0]!, mine[1]!])])) board.s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([mine[0]!], 1, 1)])) s.send(f);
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
 * Choosing cards to put on the bottom is a click on each: no arrow drags from
 * them.
 */
describe('the London mulligan’s bottom pick: a hand card is a click, never an arrow', () => {
  it('a press on an offered hand card is not claimed, and moving the pointer draws nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    // What Forge sends for the bottom pick: its prompt and bar (the input is live), and its own flag; no selection, no actionable set.
    for (const f of notify([promptFrame('Return 1 card(s) to the bottom of your library'), buttonsFrame()])) s.send(f);
    s.send(parseServerFrame(deltaFrame(++seq, { [GAME_KEY]: { _type: 3, _id: 1, Mulligan: { t: 'bool', v: true } } })));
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
 * A box taps lands as it declares attackers: one gesture for many of the same
 * click.
 */
describe('a box drawn over the viewer’s own lands taps them, one at a time', () => {
  /** A card's `Tapped`, as Forge reports it. */
  const tappedDelta = (id: number, v = true): ServerFrame => parseServerFrame(deltaFrame(++seq, { [String(id)]: { _type: 0, _id: id, Tapped: { t: 'bool', v } } }));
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
      s.send(parseServerFrame(deltaFrame(++seq, Object.fromEntries(untap.map((id) => [String(id), { _type: 0, _id: id, Tapped: { t: 'bool', v: false } }])))));
      await untilMatch(m, () => expect(mineOf(m).battlefield.some((c) => c.tapped)).toBe(false));
    }
    const lands = mineOf(m).battlefield.filter((c) => c.card.typeLine.includes('Land')).map((c) => c.id);
    const tap = lands.filter((_, i) => tapped(i));
    if (tap.length > 0) {
      s.send(parseServerFrame(deltaFrame(++seq, Object.fromEntries(tap.map((id) => [String(id), { _type: 0, _id: id, Tapped: { t: 'bool', v: true } }])))));
      await untilMatch(m, () => expect(mineOf(m).battlefield.filter((c) => c.tapped)).toHaveLength(tap.length));
    }
    const mine = mineOf(m).battlefield;
    const other = mine.find((c) => !c.card.typeLine.includes('Land'))?.id;
    expect(lands.length, 'the fixture gives this seat two lands').toBeGreaterThanOrEqual(2);
    const offered = other === undefined ? lands : [...lands, other];
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered), buttonsFrame()])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered.filter((id) => id !== lands[0])), buttonsFrame()])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered), buttonsFrame()])) s.send(f, 6);
    await untilMatch(m, () => expect(m.inputId).toBe(6));
    sweep(700, 300);
    await s.untilClientFrames(1);

    // The land is tapped and the old window is drawn again: its input is still 6.
    await deliver(s, m, [offerWithdrawn(), tappedDelta(lands[0]!)]);
    for (const f of notify([promptFrame('Priority'), weaklyFrame(rest), buttonsFrame()])) s.send(f, 6);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.size).toBe(rest.length));
    expect(await s.framesFrom(m), 'nothing goes out on the input the first land answered').toHaveLength(1);

    for (const f of notify([promptFrame('Priority'), weaklyFrame(rest), buttonsFrame()])) s.send(f, 7);
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', lands[0]],
      ['selectCard', lands[1]],
    ]);
    const inputs = s.received.filter((r) => r.event === MATCH_EVENTS.clientToServer).map((r) => (r.payload as { input?: number }).input);
    expect(inputs, 'each land on the input it was offered in').toEqual([6, 7]);
  });

  /*
   * Boxed lands are drawn tapping all at once, not one at a time. The SEND
   * stays one at a time (the test above) — this is the DRAWN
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
    // What real Forge sends for every land click, as recorded off the wire: which ability? One is on offer.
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered.filter((id) => id !== lands[0])), buttonsFrame()])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([lands[1]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    await deliver(s, m, notify([promptFrame('Priority'), weaklyFrame([lands[1]!]), buttonsFrame()]));
    expect((await sent(s, m)), 'the land a selection named was not tapped by a sweep that had ended').toEqual([['selectCard', lands[0]]]);
    // The land the sweep never reached is no longer drawn pending once the sweep ends.
    expect(cardEl(canvas, lands[1]!).hasAttribute(TAPPED_PENDING_ATTR)).toBe(false);
  });

  /*
   * A box untaps lands too, and still starts with every land tapped. A box applies the click a land
   * takes, and a click on a tapped land whose mana floats untaps it.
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered), buttonsFrame()])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered), buttonsFrame()])) s.send(f, 12);
    await untilMatch(m, () => expect(m.inputId).toBe(12));
    sweep(700, 300);
    await s.untilClientFrames(1);
    await deliver(s, m, [offerWithdrawn(), tappedDelta(lands[0]!, false)]);
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered), buttonsFrame()])) s.send(f, 12);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame(offered.filter((id) => id !== lands[0])), buttonsFrame()])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(lands[0]!)).toBe(false));
    sweep(700, 300);
    await s.untilClientFrames(1);
    expect(await sent(s, m)).toEqual([['selectCard', lands[1]]]);
  });

  it('with no land of this seat’s to tap, a press on the table starts no box', async () => {
    const { s, m, canvas } = await gestureBoard();
    const creature = mineOf(m).battlefield.find((c) => !c.card.typeLine.includes('Land'))!.id;
    for (const f of notify([promptFrame('Priority'), weaklyFrame([creature]), buttonsFrame()])) s.send(f);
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
 * An arrow dragged from a card must not snap to that card itself, or to anything
 * else that is not a valid target. The tip snaps only to what the release would send as a target; over the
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
    for (const f of notify([promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([attacker, other])])) s.send(f);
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
    const arrow = await waitFor(() => drawn(overlay.querySelector<SVGElement>('[data-testid="targeter"]')));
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
    for (const f of notify([promptFrame('Choose two'), selectablesFrame([source, target], 1, 2)])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([spell])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(spell)).toBe(true));
    fireEvent.click(cardEl(canvas, spell).querySelector('button')!);
    await untilMatch(m, () => expect(m.lastSelectedCard).toBe(spell));
    // A selection that may take the source itself.
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([spell, theirs], 1, 1)])) s.send(f);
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

/* ── the arrow draws for click targeting too ─────────────────────────── */

describe('§B.4 — the arrow follows the pointer for CLICK targeting', () => {
  it('after a click opens a selection, a bare pointer move draws the arrow and sends nothing', async () => {
    const { s, m, canvas } = await gestureBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const spell = mine[0]!;
    // The player clicks the card to cast it…
    for (const f of notify([promptFrame('Priority'), weaklyFrame([spell])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(spell)).toBe(true));
    fireEvent.click(cardEl(canvas, spell).querySelector('button')!);
    await untilMatch(m, () => expect(m.lastSelectedCard).toBe(spell));
    // …and Forge answers with the target selection. No drag: just the pointer.
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    const overlay = overlayOf(canvas);
    expect(overlay.querySelector('[data-testid="targeter"]')).toBeNull();
    fireEvent.pointerMove(canvas.querySelector('[data-zone="stack"]') ?? canvas, { clientX: 150, clientY: 120 });
    const arrow = await waitFor(() => drawn(overlay.querySelector<SVGElement>('[data-testid="targeter"]')));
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
   * The arrow must not point at a player's portrait by default. `boardInteraction` makes BOTH players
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(true));
    fireEvent.click(cardEl(canvas, mine[0]!).querySelector('button')!);
    // No cards named at all — Forge is asking for a PLAYER.
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(boardInteraction(m).selectablePlayers.size, 'both seats are legal targets throughout the selection').toBeGreaterThan(0);

    // Their SEAT's own furniture — the name beside their face — never their
    // face itself: `[data-testid="player"]` wraps this too, which is exactly
    // the over-wide match this test pins closed.
    const them = theirsOf(m).id;
    const theirSeat = canvas.querySelector<HTMLElement>(`[data-testid="player"][data-player-id="${them}"]`)!;
    const theirName = theirSeat.querySelector<HTMLElement>('.seat__name')!;
    fireEvent.pointerMove(theirName, { clientX: 150, clientY: 120 });
    const loose = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(mine[0]!)).toBe(true));
    fireEvent.click(cardEl(canvas, mine[0]!).querySelector('button')!);
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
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
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(m.lastSelectedCard).toBeNull();
    const origin = stackOrigin(m, canvas);
    expect(origin).not.toBeNull();

    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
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
    s.send(parseServerFrame(deltaFrame(++seq, {}, { [String((2 << 28) | STACK_ID)]: { _type: 2, _id: STACK_ID, SourceCard: { t: 'int', v: SOURCE_ID } } })));
    s.send(parseServerFrame(deltaFrame(++seq, { [GAME_KEY]: { _type: 3, _id: 1, Stack: { t: 'list', v: [{ t: 'int', v: STACK_ID }] } } })));
    await untilMatch(m, () => expect(m.view!.stack).toHaveLength(1));
    expect(m.view!.stack[0]!.sourceCardId, 'the synthetic stack item carries its source id').toBe(SOURCE_ID);
    expect(canvas.querySelector(`[data-board-card="${SOURCE_ID}"]`), 'the source has no board element').toBeNull();
    const stackEl = await waitFor(() => drawn(canvas.querySelector<HTMLElement>(`[data-stack-id="${STACK_ID}"]`)));
    boxAt(stackEl, 500, 10, 120, 40); // centre (560, 30) — jsdom has no layout otherwise.

    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());
    expect(m.lastSelectedCard).toBeNull();

    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([clicked])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    selectCard(m, clicked);
    expect(m.lastSelectedCard).toBe(clicked);
    boxAt(cardEl(canvas, clicked), 100, 400);

    const SPELL = 9001;
    const STACK_ID = 9101;
    s.send(parseServerFrame(deltaFrame(++seq, {}, { [String((2 << 28) | STACK_ID)]: { _type: 2, _id: STACK_ID, SourceCard: { t: 'int', v: SPELL } } })));
    s.send(parseServerFrame(deltaFrame(++seq, { [GAME_KEY]: { _type: 3, _id: 1, Stack: { t: 'list', v: [{ t: 'int', v: STACK_ID }] } } })));
    const item = await waitFor(() => {
      const el = canvas.querySelector<HTMLElement>(`[data-stack-id="${STACK_ID}"]`);
      expect(el).not.toBeNull();
      return el!;
    });
    boxAt(item, 500, 10, 120, 40); // centre (560, 30)
    // The spell's own question, as Forge announces it: the prompt names the spell.
    for (const f of notify([promptFrame('Sacrifice a land', { card: SPELL }), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
    await untilMatch(m, () => expect(m.selectables).not.toBeNull());

    fireEvent.pointerMove(cardEl(canvas, theirs[0]!), { clientX: 220, clientY: 180 });
    const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
    expect(arrow.dataset.source).toBe(String(SPELL));
    expect(arrow.querySelector('path')!.getAttribute('d'), 'from the spell on the stack, not from the card clicked turns ago').toMatch(/^M 560 30 Q /);
  });

  it('the cleanup discard — a choice with no source — draws no arrow, not even from the card clicked last', async () => {
    const { s, m, canvas } = await gestureBoard();
    const hand = mineOf(m).hand!.map((c) => c.id);
    const clicked = hand[0]!;
    // Her own click, earlier: a land drop or a cast. On record until Forge asks about something else.
    for (const f of notify([promptFrame('Priority'), weaklyFrame([clicked])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    selectCard(m, clicked);
    expect(m.lastSelectedCard).toBe(clicked);
    for (const id of hand) boxAt(cardEl(canvas, id), 100 + 50 * hand.indexOf(id), 400);
    // Forge's cleanup discard: `InputSelectCardsFromList` with no spell ability, so its prompt names no card.
    for (const f of notify([promptFrame('Cleanup Phase\nSelect 1 card(s) to discard to bring your hand down to the maximum of 7 cards.'), selectablesFrame(hand, 1, 1)])) s.send(f);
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
   * On Bone Shards ("As an additional cost to cast this spell, sacrifice a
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
      parseServerFrame({ ...promptFrame(message, { card: spell }), selection });

    // The target: a target choice, which aims.
    for (const f of notify([selectablesFrame([mine, theirs], 1, 1), promptOf('Select target creature or planeswalker', { targets: true })])) s.send(f);
    await untilMatch(m, () => expect(m.promptSelection?.targets).toBe(true));
    fireEvent.pointerMove(cardEl(canvas, theirs), { clientX: 310, clientY: 70 });
    const aiming = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
    expect(aiming.dataset.mode).toBe('click');
    expect(aiming.dataset.source).toBe(String(spell));

    // The sacrifice, after the target was chosen: a pick, aimed at nothing — and the spell's target shows.
    s.send(parseServerFrame({ kind: 'notify', method: 'clearSelectables' }));
    for (const f of notify([selectablesFrame([mine], 1, 1), promptOf('Select creature to sacrifice (1 left)', { targets: false, aimed: [{ kind: 'card', id: theirs }] })])) s.send(f);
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
    s.send(parseServerFrame(promptFrame('Priority')));
    await untilMatch(m, () => expect(m.promptSelection).toBeNull());
    fireEvent.pointerMove(canvas, { clientX: 5, clientY: 5 });
    await frame();
    expect(overlayOf(canvas).querySelector('[data-role="aim"]'), 'nothing aimed is left behind').toBeNull();
  });

  /**
   * On Conflagrate, a spell with several targets: each arrow stays on its target as it is placed, and
   * only the next one follows the pointer. Forge marks each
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
      parseServerFrame({ ...promptFrame(message, { card: spell }), selection: { targets: true } });

    for (const f of notify([selectablesFrame([first!, second!], 0, 3), target('Select targets to distribute damage among')])) s.send(f);
    await untilMatch(m, () => expect(m.promptSelection?.targets).toBe(true));
    fireEvent.pointerMove(cardEl(canvas, first!), { clientX: 310, clientY: 70 });
    await waitFor(() => expect(overlayOf(canvas).querySelector('[data-testid="targeter"]')).not.toBeNull());
    expect(aimed(), 'nothing chosen yet').toEqual([]);

    // The first target is chosen: its arrow stays, and the next is aimed from the same spell.
    s.send(parseServerFrame(highlightFrame([first!], true)));
    s.send(target('Select targets to distribute damage among (1 chosen)'));
    await untilMatch(m, () => expect(m.highlighted?.has(first!)).toBe(true));
    fireEvent.pointerMove(cardEl(canvas, second!), { clientX: 410, clientY: 70 });
    await waitFor(() => expect(aimed()).toEqual([`aim:card:${first}`]));
    expect(overlayOf(canvas).querySelector('[data-role="aim"] path')!.getAttribute('d'), 'from the spell').toMatch(/^M 120 428 Q /);
    const following = overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')!;
    expect(following.dataset.target, 'a fresh arrow follows the pointer').toBe(`card:${second}`);

    // A player too.
    s.send(parseServerFrame(highlightFrame([1], true, 'player')));
    await untilMatch(m, () => expect(m.highlightedPlayers?.has(1)).toBe(true));
    fireEvent.pointerMove(canvas, { clientX: 5, clientY: 5 });
    await waitFor(() => expect(aimed()).toEqual([`aim:card:${first}`, 'aim:player:1']));

    // A target taken back loses its arrow.
    s.send(parseServerFrame(highlightFrame([first!], false)));
    await untilMatch(m, () => expect(m.highlighted?.has(first!)).toBe(false));
    fireEvent.pointerMove(canvas, { clientX: 6, clientY: 6 });
    await waitFor(() => expect(aimed()).toEqual(['aim:player:1']));

    // Done: Forge unmarks the lot and the choice closes — every arrow goes with it.
    s.send(parseServerFrame(highlightFrame([1], false, 'player')));
    s.send(parseServerFrame({ kind: 'notify', method: 'clearSelectables' }));
    s.send(parseServerFrame(promptFrame('Priority')));
    await untilMatch(m, () => expect(m.promptSelection).toBeNull());
    fireEvent.pointerMove(canvas, { clientX: 7, clientY: 7 });
    await frame();
    expect(aimed(), 'nothing aimed is left behind').toEqual([]);
    expect(await sent(s, m)).toEqual([]);
  });

  it('with nothing to draw from, the pointer draws no arrow', async () => {
    const { s, m, canvas } = await gestureBoard();
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([promptFrame('Choose a target'), selectablesFrame([theirs[0]!], 1, 1)])) s.send(f);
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

/* ── a spell on the stack is a target ────────────────────────────────── */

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
   * The stack is a non-visual anchor — `live/placed.ts` draws a real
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
    const arrow = await waitFor(() => drawn(overlayOf(canvas).querySelector<SVGElement>('[data-testid="targeter"]')));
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
 * A touch tap reads a card instead of acting on it; a mouse click is every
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
    setInspectorDispose(mountInspector(board));
    return board;
  }

  it('a tap on a hand card floats it home, opens the card view with a Cast action, and sends nothing — then the action casts it', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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

    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
    await untilMatch(m, () => expect(m.weaklySelectable).not.toBeNull());
    await expect
      .poll(() => board.querySelector<HTMLElement>('[data-testid="card-view-action"]')?.dataset.verb, { message: 'the same open view now offers the cast' })
      .toBe('cast');
    expect(board.querySelector('[data-testid="card-view"]'), 'it is the view the tap opened, not a new one').toBe(view);
    expect(await s.framesFrom(m), 'nothing was sent').toHaveLength(0);
  });

  /*
   * A permanent is the exception to the read-tap (a tap on a land is to see it tap, not to open it
   * full screen): on
   * the battlefield a tap does what a mouse click does, and a long press reads.
   */
  it('a tap on a permanent Forge offers nothing for does nothing visible: no card view, nothing sent', async () => {
    const { s, m, canvas } = await gestureBoard();
    const board = mountedBoard(canvas);
    const hand = mineOf(m).hand!.map((c) => c.id);
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!, theirs[0]!])])) s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([mine[0]!])])) s.send(f);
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
    const noteSpy = vi.spyOn(Placement, 'notePlayedTo');
    const hand = mineOf(m).hand!.map((c) => c.id);
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
    s.send(parseServerFrame(selectablesFrame([theirs[0]!], 1, 1)));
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
    s.send(parseServerFrame(selectablesFrame([theirs[0]!], 1, 1)));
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) s.send(f);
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
 * On Abzan Devotee: a mana ability must not pop up while the card is dragged, or there is no way
 * to drag cards. A mana source's ring opens only on a release that crossed no drag,
 * retiring the old press-drag-release outright. A press claims nothing, so an arrangeable
 * permanent's own reorder-drag (`useArrangeDrag.ts`'s `useArrangeDrag`) is free to start on it exactly as
 * it would on a card with no ring at all.
 */
describe('a mana source’s ring opens only on a release that crossed no drag (AF626)', () => {
  async function ringBoard() {
    const board = await gestureBoard();
    const land = mineOf(board.m).battlefield[0]!.id;
    for (const f of notify([promptFrame('Priority'), weaklyFrame([land])])) board.s.send(f);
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
    for (const f of notify([promptFrame('Priority'), weaklyFrame([hand[0]!])])) board.s.send(f);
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
    setInspectorDispose(mountInspector(board));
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

