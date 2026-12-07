// @vitest-environment jsdom
/*
 * The board's quake (`quake.ts`): what a heavy blow does to the table — the shake, cracks in it and the
 * cards around it knocked away — by `entryWeight`, the one curve, whether a creature lands
 * (`entries.ts`) or strikes a player (`numbers.ts`'s charge).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';
import { setMotionChoices } from '@hadoku/ui-shell/motion';
import { motionContext } from '@hadoku/ui-shell/effects';

import { entryWeight, playLanding } from './entries.ts';
import { QUAKE_ATTR, quake, type Anchor } from './quake.ts';
import type { EntryWeight } from './entries.ts';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

/** Every animation started, on what, and a way to finish them all; nothing finishes until `finish`. */
function stubAnimate(): { on: Element[]; cancelled: Element[]; finish: () => void } {
  const on: Element[] = [];
  const cancelled: Element[] = [];
  const waiting: (() => void)[] = [];
  HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement) {
    on.push(this);
    let end: () => void = () => undefined;
    const finished = new Promise<void>((done) => (end = done));
    waiting.push(end);
    return { finished, cancel: () => (cancelled.push(this), end()) } as unknown as Animation;
  }) as unknown as typeof HTMLElement.prototype.animate;
  return { on, cancelled, finish: () => waiting.forEach((f) => f()) };
}

/** A board with an avatar over a battlefield of eight cards: two rows of four under it. */
function table(): { board: HTMLElement; overlay: HTMLElement; zone: HTMLElement; cards: HTMLElement[]; face: HTMLElement } {
  const holder = document.createElement('div');
  const board = document.createElement('div');
  board.className = 'board';
  stubBox(board, { left: 0, top: 0, width: 1200, height: 800 });
  const overlay = document.createElement('div');
  stubBox(overlay, { left: 0, top: 0, width: 1200, height: 800 });
  const face = document.createElement('div');
  stubBox(face, { left: 590, top: 20, width: 80, height: 80 });
  const zone = document.createElement('ul');
  zone.setAttribute('data-zone', 'battlefield');
  stubBox(zone, { left: 0, top: 110, width: 1200, height: 300 });
  const cards = Array.from({ length: 8 }, (_, i) => {
    const li = document.createElement('li');
    li.setAttribute('data-board-card', String(i));
    li.className = 'board-card';
    stubBox(li, { left: 420 + (i % 4) * 90, top: 120 + Math.floor(i / 4) * 120, width: 78, height: 108 });
    zone.append(li);
    return li;
  });
  board.append(overlay, face, zone);
  holder.append(board);
  document.body.append(holder);
  return { board, overlay, zone, cards, face };
}

/** The avatar as a quake's anchor: its centre, a creature card's size. */
const atFace = (face: HTMLElement): { x: number; y: number; w: number; h: number } => {
  const r = face.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: 78, h: 108 };
};

describe('quake', () => {
  it('a blow of 2 moves nothing: no shake, no cracks, nobody knocked', () => {
    const anims = stubAnimate();
    const { board, overlay, face } = table();
    quake(board, atFace(face), entryWeight(2), 'q2', null, motionContext(overlay));
    expect(anims.on).toEqual([]);
    expect(document.querySelector(`[${QUAKE_ATTR}]`)).toBeNull();
  });

  it('from 5 the table shakes, and nothing cracks yet', () => {
    const anims = stubAnimate();
    const { board, overlay, face } = table();
    quake(board, atFace(face), entryWeight(5), 'q5', null, motionContext(overlay));
    expect(anims.on).toEqual([board]);
    expect(document.querySelector('.board-entry__crackle')).toBeNull();
  });

  it('from 7 it cracks under the blow, marked as the quake it belongs to; from 8 the cards around it are knocked away, never one that is not drawn', () => {
    stubAnimate();
    const { board, overlay, zone, face, cards } = table();
    quake(board, atFace(face), entryWeight(7), 'q7', null, motionContext(overlay));
    expect(zone.querySelector('.board-entry__crackle')?.getAttribute(QUAKE_ATTR)).toBe('q7');
    expect(overlay.querySelector('.board-entry--shoved')).toBeNull();

    // A rammer's own card while its copy charges, and a dying card's kept gap: neither is drawn, so neither is copied.
    cards[1]!.setAttribute('data-ramming', '');
    cards[2]!.setAttribute('data-leaving-gap', '9');
    quake(board, atFace(face), entryWeight(8), 'q8', null, motionContext(overlay));
    const shoved = [...overlay.querySelectorAll<HTMLElement>(`.board-entry--shoved[${QUAKE_ATTR}="q8"]`)].map((el) => el.dataset.standIn);
    expect(shoved).toContain('3');
    expect(shoved).not.toContain('1');
    expect(shoved).not.toContain('2');
  });

  it('its cancel takes everything it drew off the table', async () => {
    const anims = stubAnimate();
    const { board, overlay, face } = table();
    const q = quake(board, atFace(face), entryWeight(12), 'q12', null, motionContext(overlay));
    expect(document.querySelectorAll(`[${QUAKE_ATTR}]`).length).toBeGreaterThan(0);
    q.cancel();
    await q.finished;
    expect(anims.cancelled).toContain(board);
    expect(document.querySelectorAll(`[${QUAKE_ATTR}]`)).toHaveLength(0);
  });

  it('a creature’s landing is the same quake', async () => {
    const anims = stubAnimate();
    const { board, overlay, cards } = table();
    const landing = playLanding(board, cards[5]!, entryWeight(9), 'land', motionContext(overlay)).finished;
    // The drop onto the table, then its weight.
    anims.finish();
    await vi.waitFor(() => expect(document.querySelector(`.board-entry__crackle[${QUAKE_ATTR}="land"]`)).not.toBeNull());
    anims.finish();
    await landing;
  });
});

/* With Card motion off the board never calls a quake; one that is called anyway draws what it always drew, and ends. */
describe('a quake with Card motion off', () => {
  afterEach(() => setMotionChoices({}));
  /** How these cases call the recipe: what it drew is over once this settles. */
  const shakeTable = (board: HTMLElement, overlay: HTMLElement, at: Anchor, weight: EntryWeight, key: string): Promise<unknown> => quake(board, at, weight, key, null, motionContext(overlay)).finished;

  it('cracks the table and knocks the cards around it, then takes every piece off and shows every card again', async () => {
    const anims = stubAnimate();
    setMotionChoices({ cardMotion: false });
    const { board, overlay, zone, face, cards } = table();
    const over = shakeTable(board, overlay, atFace(face), entryWeight(8), 'off');
    expect(zone.querySelector('.board-entry__crackle')?.getAttribute(QUAKE_ATTR)).toBe('off');
    expect(overlay.querySelectorAll(`.board-entry--shoved[${QUAKE_ATTR}="off"]`).length).toBeGreaterThan(0);
    anims.finish();
    await over;
    expect(document.querySelectorAll(`[${QUAKE_ATTR}]`)).toHaveLength(0);
    for (const c of cards) expect(c.style.visibility).toBe('');
  });
});
