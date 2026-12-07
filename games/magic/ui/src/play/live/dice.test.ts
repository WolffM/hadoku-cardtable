// @vitest-environment jsdom
/*
 * A die roll on the table (`dice.ts`): what each roll throws, where each die goes, and the die each one
 * lands as — its shape, its face and whose it is.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubBox } from '@hadoku/game-ui/fake-layout.testing.ts';

import type { BoardPlayer, BoardView } from '../board-view.ts';
import { boardStage } from '../motion.ts';
import { setMotionChoices, Stage } from '@hadoku/ui-shell/motion';
import { diceOf, diePath, facesOf, installDice, nextFace, rollMs, shapeOf, TUMBLE_MS, tumbleFrames } from './dice.ts';
import { shownRoll, type ShownRoll } from './shown.ts';

/** The board's stage, attached to the page every test draws on: `Stage.of` finds it from anything there. */
const stage = boardStage();
stage.attach(document.documentElement);

const view = { players: [{ id: 0, isViewer: true } as BoardPlayer, { id: 1, isViewer: false } as BoardPlayer] } as BoardView;

function roll(over: Partial<Parameters<typeof shownRoll>[0]> = {}): ShownRoll {
  return shownRoll({ player: { kind: 'player', id: 0 }, sides: 20, results: [14], source: { kind: 'card', id: 7 }, ...over });
}

function board(): HTMLElement {
  const canvas = document.createElement('div');
  canvas.innerHTML = `
    <div data-zone="battlefield"><ul><li class="board-card" data-board-card="7" data-card-id="7"></li></ul></div>
    <div data-board-overlay=""></div>`;
  stubBox(canvas.querySelector<HTMLElement>('[data-board-overlay]')!, { left: 0, top: 0, width: 1000, height: 800 });
  stubBox(canvas.querySelector<HTMLElement>('[data-board-card="7"]')!, { left: 400, top: 500, width: 120, height: 168 });
  document.body.append(canvas);
  return canvas;
}

afterEach(() => {
  setMotionChoices({});
  document.body.replaceChildren();
});

describe('a roll as the board draws it', () => {
  it('numbers each roll once, and reads the wire roll into it', () => {
    const a = shownRoll({ player: { kind: 'player', id: 1 }, sides: null, results: [3, 17], ignored: [2], source: null }, 5);
    const b = roll();
    expect(b.id).toBeGreaterThan(a.id);
    expect(a).toMatchObject({ at: 5, player: 1, sides: null, results: [3, 17], ignored: [2], source: null });
    expect(b.ignored).toEqual([]);
  });

  it('throws one die per result, and the ignored ones after them', () => {
    expect(diceOf(shownRoll({ player: { kind: 'player', id: 0 }, sides: 20, results: [9, 15], ignored: [4], source: null }))).toEqual([
      { result: 9, ignored: false },
      { result: 15, ignored: false },
      { result: 4, ignored: true },
    ]);
  });

  it('draws pips for a d6 and the d20 hexagon for every other die', () => {
    expect(shapeOf(6)).toBe('d6');
    for (const sides of [4, 8, 10, 12, 20, null]) expect(shapeOf(sides)).toBe('d20');
  });

  it('flickers through the die’s own faces, a d20’s when the sides are unknown, and never past the result', () => {
    expect(facesOf(6, 4)).toBe(6);
    expect(facesOf(null, 7)).toBe(20);
    expect(facesOf(null, 37)).toBe(37);
    for (const faces of [6, 20]) {
      for (let n = 1; n <= faces; n++) {
        for (const r of [0, 0.5, 0.99]) {
          const next = nextFace(n, faces, r);
          expect(next).toBeGreaterThanOrEqual(1);
          expect(next).toBeLessThanOrEqual(faces);
          expect(next).not.toBe(n);
        }
      }
    }
  });
});

describe('where a die goes', () => {
  const card = { left: 400, top: 500, width: 120, height: 168 };
  const overlay = { width: 1000, height: 800 };

  it('drops from the card’s centre and settles beside it, toward the table’s middle and the roller’s own edge', () => {
    const left = { ...card, left: 100 };
    const right = { ...card, left: 780 };
    const mine = diePath(left, overlay, true, 0);
    expect(mine.sx + mine.size / 2).toBe(160);
    expect(mine.sy + mine.size / 2).toBe(584);
    expect(mine.ex).toBeGreaterThan(left.left + left.width);
    expect(mine.dir).toBe(1);
    expect(mine.ey).toBeGreaterThan(mine.sy);
    const theirs = diePath(right, overlay, false, 0);
    expect(theirs.ex + theirs.size).toBeLessThan(right.left);
    expect(theirs.dir).toBe(-1);
    expect(theirs.ey).toBeLessThan(theirs.sy);
  });

  it('puts each further die of a roll a step further out', () => {
    expect(diePath(card, overlay, true, 1).ex).toBeGreaterThan(diePath(card, overlay, true, 0).ex);
    const right = { ...card, left: 780 };
    expect(diePath(right, overlay, false, 1).ex).toBeLessThan(diePath(right, overlay, false, 0).ex);
  });

  it('settles on the card’s other side when its own side has no room, and never leaves the overlay', () => {
    const nearLeft = { ...card, left: 380, width: 120 };
    const p = diePath(nearLeft, { width: 600, height: 800 }, true, 0);
    expect(p.ex + p.size).toBeLessThanOrEqual(nearLeft.left);
    const tiny = diePath({ left: 0, top: 0, width: 40, height: 56 }, { width: 60, height: 60 }, false, 3);
    expect(tiny.ex).toBeGreaterThanOrEqual(0);
    expect(tiny.ex + tiny.size).toBeLessThanOrEqual(60);
  });

  it('turns two full turns the way it rolls, from .6 scale to full', () => {
    const frames = tumbleFrames(diePath({ ...card, left: 100 }, overlay, true, 0));
    expect(String(frames[0]!.transform)).toContain('scale(.6)');
    expect(String(frames.at(-1)!.transform)).toContain('rotate(720deg)');
    expect(String(tumbleFrames(diePath({ ...card, left: 780 }, overlay, false, 0)).at(-1)!.transform)).toContain('rotate(-720deg)');
  });
});

describe('the die on the board', () => {
  it('lands on the result, beside its card, the seat’s own — with reduced motion, at once', () => {
    setMotionChoices({ cardMotion: false });
    const canvas = board();
    const dice = installDice(canvas);
    const r = roll();
    dice.notify([r], view);
    const die = canvas.querySelector<HTMLElement>('[data-board-overlay] .board-die')!;
    expect(die).not.toBeNull();
    expect(die.dataset).toMatchObject({ die: String(r.id), dieSides: '20', dieResult: '14', dieFace: '14', dieRoller: 'you' });
    expect('dieLanded' in die.dataset).toBe(true);
    expect('dieDown' in die.dataset, 'down at once: nothing tumbles').toBe(true);
    expect(die.querySelector('.board-die__num')!.textContent).toBe('14');
    // Once: the same roll, seen again with the next view, draws nothing more.
    dice.notify([r], view);
    expect(canvas.querySelectorAll('.board-die')).toHaveLength(1);
    dice.dispose();
    expect(canvas.querySelectorAll('.board-die')).toHaveLength(0);
  });

  it('draws a d6’s result as pips, and the other seat’s die as theirs', () => {
    setMotionChoices({ cardMotion: false });
    const canvas = board();
    const dice = installDice(canvas);
    dice.notify([roll({ player: { kind: 'player', id: 1 }, sides: 6, results: [5] })], view);
    const die = canvas.querySelector<HTMLElement>('.board-die')!;
    expect(die.dataset.dieRoller).toBe('them');
    expect(die.querySelectorAll('.board-die__pip')).toHaveLength(5);
    dice.dispose();
  });

  it('throws every die of a roll, the ignored one dimmed', () => {
    setMotionChoices({ cardMotion: false });
    const canvas = board();
    const dice = installDice(canvas);
    dice.notify([roll({ results: [11, 18], ignored: [3] })], view);
    const faces = [...canvas.querySelectorAll<HTMLElement>('.board-die')].map((d) => [d.dataset.dieFace, 'dieIgnored' in d.dataset]);
    expect(faces).toEqual([
      ['11', false],
      ['18', false],
      ['3', true],
    ]);
    dice.dispose();
  });

  it('tells its host of each roll it throws, once, as it is thrown — with reduced motion too — and of a stale roll never', () => {
    setMotionChoices({ cardMotion: false });
    const canvas = board();
    const thrown: number[] = [];
    const dice = installDice(canvas, { onThrow: (r) => thrown.push(r.id) });
    const stale = shownRoll({ player: { kind: 'player', id: 0 }, sides: 20, results: [2], source: { kind: 'card', id: 7 } }, Date.now() - 60_000);
    const fresh = roll({ results: [11, 18] });
    dice.notify([stale, fresh], view);
    dice.notify([stale, fresh], view);
    expect(thrown).toEqual([fresh.id]);
    dice.dispose();
  });

  it('draws nothing for a roll that arrived long before the board did', () => {
    setMotionChoices({ cardMotion: false });
    const canvas = board();
    const dice = installDice(canvas);
    dice.notify([shownRoll({ player: { kind: 'player', id: 0 }, sides: 20, results: [2], source: { kind: 'card', id: 7 } }, Date.now() - 60_000)], view);
    expect(canvas.querySelectorAll('.board-die')).toHaveLength(0);
    dice.dispose();
  });
});

describe('what the roll decides waits for the die', () => {
  /** The page's own Web Animations, on the fake clock: each starts `lag` ms after it is asked for, as a pending animation starts once the frame that drew it is done. */
  function animateOnTheClock(lag: number): { anims: Animation[]; restore: () => void } {
    const anims: Animation[] = [];
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value(this: HTMLElement, _frames: Keyframe[], options: KeyframeAnimationOptions) {
        const endTime = Number(options.duration);
        const startsAt = Date.now() + lag;
        const anim = {
          id: options.id ?? '',
          playbackRate: 1,
          effect: { getComputedTiming: () => ({ endTime }) },
          // Settled in the first frame past its end, as the page's own is.
          finished: new Promise<void>((over) => {
            const frame = (): void => void (Date.now() - startsAt >= endTime ? over() : requestAnimationFrame(frame));
            frame();
          }),
          get currentTime() {
            return Math.min(endTime, Math.max(0, Date.now() - startsAt));
          },
          get playState() {
            return Date.now() - startsAt >= endTime ? 'finished' : 'running';
          },
        } as unknown as Animation;
        anims.push(anim);
        return anim;
      },
    });
    return { anims, restore: () => delete (HTMLElement.prototype as { animate?: unknown }).animate };
  }

  it('the pacer lets go only once every die is down, however late the page started its tumble', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    // A slow frame under the roll's view: the tumble starts 200 ms after the die was thrown, so at the roll's own
    // 90% it is in its last tenth, in the air.
    const lag = 200;
    expect(lag, 'late enough that the clock comes in the tumble’s last tenth').toBeGreaterThan(Math.round(rollMs(1) * 0.9) - TUMBLE_MS);
    const { anims, restore } = animateOnTheClock(lag);
    const canvas = board();
    canvas.querySelector<HTMLElement>('[data-board-overlay]')!.getAnimations = () => anims;
    const dice = installDice(canvas);
    try {
      dice.notify([roll()], view);
      const die = canvas.querySelector<HTMLElement>('.board-die')!;
      let downWhenLetGo: boolean | null = null;
      stage.whenUnlocked(() => (downWhenLetGo = 'dieDown' in die.dataset));
      await vi.advanceTimersByTimeAsync(rollMs(1) + lag + 500);
      expect(downWhenLetGo, 'let go, with the die down').toBe(true);
    } finally {
      dice.dispose();
      restore();
      vi.useRealTimers();
    }
  });

  it('the die’s tumble, shadow, ring and pop are the board’s beats; its fade is not', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const { anims, restore } = animateOnTheClock(0);
    const dice = installDice(board());
    try {
      dice.notify([roll()], view);
      await vi.advanceTimersByTimeAsync(rollMs(1) + 2500);
      // Registered with the board's stage, not named: no id says it is a beat.
      expect(anims.map((a) => [a.id, stage.isBeat(a)])).toEqual([
        ['', true],
        ['', true],
        ['', true],
        ['', true],
        ['die-fade', false],
      ]);
      expect(anims.slice(0, 4).map((a) => new Stage().isBeat(a)), 'another board’s stage does not count them').toEqual([false, false, false, false]);
    } finally {
      dice.dispose();
      restore();
      vi.useRealTimers();
    }
  });

  it('the roll’s cancel settles its throws: what waits on the roll goes at once, the dice still in the air', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const { restore } = animateOnTheClock(0);
    const track = vi.spyOn(stage, 'track');
    const dice = installDice(board());
    try {
      dice.notify([roll({ results: [11, 18] })], view);
      const run = track.mock.calls.map(([r]) => r).find((r) => r.endsInMs === rollMs(2))!;
      let over = false;
      void run.finished.then(() => (over = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(over, 'in the air').toBe(false);
      run.cancel();
      await vi.advanceTimersByTimeAsync(0);
      expect(over, 'settled the moment it is cancelled').toBe(true);
    } finally {
      track.mockRestore();
      dice.dispose();
      restore();
      vi.useRealTimers();
    }
  });
});

describe('Card motion off reaches the layer', () => {
  afterEach(() => setMotionChoices({}));

  it('with the switch off and no seam passed, the die lands on its result at once: nothing tumbles', () => {
    setMotionChoices({ cardMotion: false });
    const canvas = board();
    const dice = installDice(canvas);
    dice.notify([roll()], view);
    const die = canvas.querySelector<HTMLElement>('[data-board-overlay] .board-die')!;
    expect(die.dataset.dieFace).toBe('14');
    expect('dieLanded' in die.dataset).toBe(true);
    expect('dieDown' in die.dataset, 'down at once').toBe(true);
    dice.dispose();
  });
});
