// @vitest-environment jsdom
/*
 * The pointer layer in combat, against a real server replaying a real game:
 * the attack mark, the box-draw, pulling attackers back, the blocking drag and
 * a block's own arrow, an attack on a planeswalker or a face, a box with a
 * choice of defender, and the click that takes an attacker or a blocker up.
 * As in `gestures.test.ts`, every assertion is about what went on the wire;
 * the harness is `gestures.testing.ts`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { parseServerFrame, type ServerFrame } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, highlightFrame, phaseDelta, promptFrame, weaklyFrame } from '../../../../../packages/forge-wire/src/frames.testing.ts';

import { boardInteraction } from '../match.ts';
import { combatAimer, MARK_WAIT_MS } from '../presses.ts';
import { attackAssignment, declaringBlockers } from '../combat.ts';
import { deliver, untilMatch } from '../replay-server.ts';
import { RAMMING_ATTR } from '../ram.ts';
import {
  attackingDelta,
  boxAt,
  cardEl,
  declaringAttackersBoard,
  drag,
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
  setMarkScan,
  theirsOf,
  useGestureBoard,
} from './gestures.testing.ts';

useGestureBoard();

/** The next frame. Each file keeps its own: the motion ratchet counts a direct `requestAnimationFrame(` outside a test file, and a wait is not motion. */
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
/** This file's own delta numbers for the frames it builds; the kit's builders count theirs. */
let seq = 27;

/* ── selecting an attacker marks it immediately ──────────────────────── */

describe.each([
  ['tracked', false],
  ['scanned', true],
])('§B.1 — an attacker is marked at SELECTION, and the mark is not Forge’s tapped state (%s)', (_how, scan) => {
  beforeEach(() => {
    setMarkScan(scan);
  });

  it('a click marks the card the moment the frame leaves, and the wire carries exactly one selectCard', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([attacker])])) s.send(f);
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([card.id])])) s.send(f);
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    fireEvent.click(cardEl(canvas, attacker).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));

    s.send(attackingDelta([attacker]));
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('declared'));
  });

  it('Forge did NOT declare it: the disagreement is shown, not papered over', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    fireEvent.click(cardEl(canvas, attacker).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));

    // Forge speaks again and still offers the card. `pushAttackerCandidates`
    // drops the attackers it HAS declared, so an id re-offered is an id it did
    // not take — Forge wins, and the card says so.
    s.send(parseServerFrame(weaklyFrame([attacker])));
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('refused'));
    expect(cardEl(canvas, attacker).hasAttribute('data-tapped')).toBe(false);
  });

  it('outside declare-attackers nothing is marked at all', async () => {
    const { s, m, canvas } = await gestureBoard();
    const card = mineOf(m).battlefield[0]!.id;
    for (const f of notify([promptFrame('Priority'), weaklyFrame([card])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(card)).toBe(true));
    fireEvent.click(cardEl(canvas, card).querySelector('button')!);
    await s.untilClientFrames(1);
    expect(canvas.querySelector('[data-attack-intent]')).toBeNull();
  });

  it('a card React draws again as a new element gets its mark back', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const attacker = mineOf(m).battlefield.find((c) => !c.tapped)!.id;
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([attacker])])) s.send(f);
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    fireEvent.click(cardEl(canvas, attacker).querySelector('button')!);
    await waitFor(() => expect(cardEl(canvas, attacker).dataset.attackIntent).toBe('sent'));

    gestures!.dispose();
    setGestures(null);
    expect(canvas.querySelector('[data-attack-intent]')).toBeNull();
  });
});

/* ── box-draw multi-select ───────────────────────────────────────────── */

describe('§B.2 — a box-draw declares several attackers, and only ones Forge offered', () => {
  it('every offered creature the marquee touched is sent, each as its own selectCard', async () => {
    const { s, m, canvas } = await declaringAttackersBoard();
    const mine = mineOf(m).battlefield.map((c) => c.id);
    const [a, b, far] = [mine[0]!, mine[1]!, mine[2]!];
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([a, b, far])])) s.send(f);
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([offered])])) s.send(f);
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
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([mine[0]!])])) s.send(f);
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
 * Pulling attackers back.
 *
 * Forge toggles: `InputAttack.onCardSelected` undeclares a creature that is
 * already attacking (`InputAttack.java:208-218`). It does NOT keep a declared
 * attacker in `setWeaklySelectable` (`pushAttackerCandidates` drops it,
 * `PlayerControllerHuman.java:1613-1614`), so what puts one in the offer is
 * `boardInteraction` (`../match.ts`) — these cases stand for that offer
 * with a `setWeaklySelectable` that names the declared attacker, and prove what
 * THIS layer does with it.
 */
describe('Q14 — a click or a box pulls declared attackers back', () => {
  async function declared() {
    const ctx = await declaringAttackersBoard();
    const mine = mineOf(ctx.m).battlefield.map((c) => c.id);
    const [a, b, free] = [mine[0]!, mine[1]!, mine[2]!];
    ctx.s.send(attackingDelta([a, b]));
    for (const f of notify([promptFrame('Declare attackers'), weaklyFrame([a, b, free])])) ctx.s.send(f);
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

/* ── blocking by drag ────────────────────────────────────────────────── */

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
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', theirsOf(m).id)));
    s.send(attackingDelta([theirs[0]!, theirs[1]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([promptFrame('Select a blocker'), weaklyFrame([blocker]), highlightFrame([theirs[0]!], true)])) s.send(f);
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
    s.send(parseServerFrame(highlightFrame([attackers[0]!], false)));
    s.send(parseServerFrame(highlightFrame([attackers[1]!], true)));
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
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', theirsOf(m).id)));
    s.send(attackingDelta([theirs[0]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([promptFrame('Priority'), weaklyFrame([blocker])])) s.send(f);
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
      parseServerFrame(deltaFrame(++seq, {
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
      }));
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', theirsOf(m).id)));
    s.send(attackingDelta([theirs[0]!, theirs[1]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    // `pushBlockerCandidates` has dropped it (it is assigned, not a candidate
    // any more); only the wire's planned map still names it. The attacker it
    // blocks is `InputBlock`'s current one.
    for (const f of notify([promptFrame('Select a blocker'), weaklyFrame([]), highlightFrame([theirs[0]!], true)])) s.send(f);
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
    for (const f of notify([weaklyFrame([blocker])])) s.send(f);
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectCard', blocker],
      ['selectCard', other],
    ]);
    // `setCurrentAttacker`: the other attacker is current now, and the blocker's click follows.
    s.send(parseServerFrame(highlightFrame([attacker], false)));
    s.send(parseServerFrame(highlightFrame([other], true)));
    await s.untilClientFrames(3);
    expect(await sent(s, m)).toEqual([
      ['selectCard', blocker],
      ['selectCard', other],
      ['selectCard', blocker],
    ]);
  });

  it('a creature Forge still offers as a candidate (it can block one more) keeps its first block', async () => {
    const { s, m, canvas, blocker, other } = await alreadyBlocking();
    await deliver(s, m, notify([weaklyFrame([blocker])]));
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
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_FIRST_STRIKE_DAMAGE', theirsOf(m).id)));
    s.send(
      parseServerFrame(deltaFrame(++seq, {
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: { t: 'combat', atk: [[attacker]], def: [[1, mineOf(m).id]], blk: [[blocker]], pblk: [[blocker]] },
        },
      })),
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
      parseServerFrame(deltaFrame(++seq, {
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: { t: 'combat', atk: [[attacker]], def: [[1, theirsOf(m).id]], blk: [[]], pblk: [pblk] },
        },
      }));
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', mineOf(m).id)));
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
      parseServerFrame(deltaFrame(++seq, {
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: on
            ? { t: 'combat', atk: [[first], [second]], def: [[1, mineOf(m).id], [1, mineOf(m).id]], blk: [[blocker], []], pblk: [[blocker], []] }
            : null,
        },
      }));
    const arrow = (key: string) => overlayOf(canvas).querySelector(`[data-testid="stack-target-arrow"][data-key="${key}"]`);
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DAMAGE', theirsOf(m).id)));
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
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_END', theirsOf(m).id)));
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
    for (const f of notify([promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([attacker])])) s.send(f);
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
    s.send(parseServerFrame(highlightFrame([pw], true)));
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
    s.send(parseServerFrame(highlightFrame([opponent], true, 'player')));
    await s.untilClientFrames(2);
    expect(await sent(s, m)).toEqual([
      ['selectPlayer', opponent],
      ['selectCard', attacker],
    ]);
  });

  it('a drop on the face Forge already has as the defender sends only the attacker', async () => {
    const { s, m, canvas, attacker } = await attackingBoard();
    const opponent = theirsOf(m).id;
    s.send(parseServerFrame(highlightFrame([opponent], true, 'player')));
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
      parseServerFrame(deltaFrame(++seq, {
        [GAME_KEY]: {
          _type: 3,
          _id: 1,
          CombatView: { t: 'combat', atk: [[attacker]], def: [[1, opponent]], blk: [[]], pblk: [[]] },
        },
      })),
    );
    await untilMatch(m, () => expect(attackAssignment(m, attacker, { kind: 'player', id: opponent })).toBe('already'));
    drag(cardEl(canvas, attacker), faceEl(canvas, opponent));
    expect(await s.framesFrom(m)).toHaveLength(0);
  });
});

/*
 * A box of creatures still asks where they attack: ten creatures boxed must not
 * all go at a planeswalker the player never chose. A box that declares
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
    for (const f of notify([promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([a, b, far])])) s.send(f);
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
    s.send(parseServerFrame(highlightFrame([opponent], true, 'player')));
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
    s.send(parseServerFrame(highlightFrame([pw], true)));
    await s.untilClientFrames(3);
    expect(await sent(s, m)).toEqual([
      ['selectCard', pw],
      ['selectCard', a],
      ['selectCard', b],
    ]);
  });

  it('the defender Forge already has current: only the attackers go', async () => {
    const { s, m, canvas, a, b, opponent, sweep, press } = await boxBoard({ planeswalker: true });
    s.send(parseServerFrame(highlightFrame([opponent], true, 'player')));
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
    await deliver(s, m, notify([phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', mineOf(m).id)]));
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
 * Assigning an attacker or a blocker is a click to take it up and a click to let go. A mouse's click on this seat's own attacker or blocker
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
    for (const f of notify([promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(pw)).toBe(true));
    return { ...ctx, attacker, pw, opponent: theirsOf(m).id };
  }

  /** Declaring blockers: two attackers, Forge's current one highlighted, this seat's creature the candidate. */
  async function blockingBoard() {
    const ctx = await gestureBoard();
    const { s, m } = ctx;
    const theirs = theirsOf(m).battlefield.map((c) => c.id);
    const blocker = mineOf(m).battlefield[0]!.id;
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', theirsOf(m).id)));
    s.send(attackingDelta([theirs[0]!, theirs[1]!]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([promptFrame('Select a blocker'), weaklyFrame([blocker]), highlightFrame([theirs[0]!], true)])) s.send(f);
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
    s.send(parseServerFrame(highlightFrame([pw], true)));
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
    s.send(parseServerFrame(highlightFrame([opponent], true, 'player')));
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
    await deliver(s, m, notify([phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', mineOf(m).id)]));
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
    s.send(parseServerFrame(highlightFrame([attackers[0]!], false)));
    s.send(parseServerFrame(highlightFrame([attackers[1]!], true)));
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
    for (const f of notify([promptFrame('Declare attackers'), buttonsFrame({ label2: 'Alpha Strike' }), weaklyFrame([attacker])])) s.send(f);
    await untilMatch(m, () => expect(boardInteraction(m).selectable.has(attacker)).toBe(true));
    return { ...ctx, attacker };
  }

  /** Declaring blockers against one attacker, Forge's current one. */
  async function oneAttackerBoard() {
    const ctx = await gestureBoard();
    const { s, m } = ctx;
    const attacker = theirsOf(m).battlefield[0]!.id;
    const blocker = mineOf(m).battlefield[0]!.id;
    s.send(parseServerFrame(phaseDelta(++seq, 'COMBAT_DECLARE_BLOCKERS', theirsOf(m).id)));
    s.send(attackingDelta([attacker]));
    await untilMatch(m, () => expect(m.view!.phase).toBe('COMBAT_DECLARE_BLOCKERS'));
    for (const f of notify([promptFrame('Select a blocker'), weaklyFrame([blocker]), highlightFrame([attacker], true)])) s.send(f);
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
