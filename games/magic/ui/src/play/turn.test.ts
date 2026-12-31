// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { anglesOf, drawnInset, drawnTall, installTurns, pillShare, TURN_ID } from './turn.ts';

type Started = { el: Element; pseudo: string | undefined; frames: Keyframe[]; options: KeyframeAnimationOptions; animation: Animation };

/** A board card as `CardOnBoard` draws it, enough of it for a turn: a 100px face, its art, a type pill and a flyer's shadow. */
function boardCard(attrs: Record<string, string> = {}): HTMLElement {
  const li = document.createElement('li');
  li.className = 'board-card';
  for (const [k, v] of Object.entries(attrs)) li.setAttribute(k, v);
  li.innerHTML = '<div class="board-card__face"><div class="card"></div></div><span class="board-card__type-pill">Artifact Creature</span>';
  Object.defineProperty(li.querySelector('.board-card__face'), 'offsetWidth', { value: 100 });
  return li;
}

/** The document timeline's time while a test runs (jsdom has no timeline). */
const NOW = 1234;

/** Stubs `animate` and the timeline (jsdom has neither): every start is recorded, and its progress is what `progress` says. */
function stubAnimate(progress: { at: number | null }): Started[] {
  const started: Started[] = [];
  Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: NOW } });
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      const animation = { id: options.id ?? '', cancel: vi.fn(), finished: new Promise(() => undefined), effect: { getComputedTiming: () => ({ progress: progress.at }) } } as unknown as Animation;
      started.push({ el: this, pseudo: options.pseudoElement ?? undefined, frames, options, animation });
      return animation;
    },
  });
  return started;
}

const flush = () => Promise.resolve();
const shift = (transform: string): number => Number(/translateY\((-?[\d.e]+)px\)/.exec(transform)?.[1] ?? 0);

afterEach(() => {
  delete (Element.prototype as Partial<Element>).animate;
  Reflect.deleteProperty(document, 'timeline');
  document.body.innerHTML = '';
});

describe('a card’s quarter turn', () => {
  it('samples every turn from one end to the other, closest near upright', () => {
    const tap = anglesOf(0, 90);
    expect([tap[0], tap.at(-1)]).toEqual([0, 90]);
    expect(tap.every((deg, i) => i === 0 || deg > tap[i - 1]!), 'in the turn’s order').toBe(true);
    expect(tap[1]! - tap[0]!, 'closer near upright').toBeLessThan(tap.at(-1)! - tap.at(-2)!);
    expect(anglesOf(90, 0)).toEqual([...tap].reverse());
    const back = anglesOf(40, 0);
    expect([back[0], back.at(-1)], 'a turn reversed midway starts where it was').toEqual([40, 0]);
    expect(back.every((deg) => deg <= 40)).toBe(true);
  });

  it('keeps the type pill and a flyer’s shadow on the drawn card at every angle', async () => {
    const started = stubAnimate({ at: null });
    const li = boardCard({ 'data-flying': 'true' });
    document.body.append(li);
    const uninstall = installTurns(document.body);
    li.setAttribute('data-tapped', 'true');
    await flush();
    const pill = started.find((s) => s.el.classList.contains('board-card__type-pill'))!;
    const shadow = started.find((s) => s.pseudo === '::after')!;
    expect(started.every((s) => s.animation.id === TURN_ID), 'every part is the turn’s').toBe(true);
    expect(
      started.every((s) => s.animation.startTime === NOW),
      'every part starts at the state change, together, never left to wait for the compositor',
    ).toBe(true);
    const angles = anglesOf(0, 90);
    angles.forEach((deg, i) => {
      // The box is turned (0.7176 face widths tall); the drawn card is centred in it at `drawnTall(deg)`.
      const top = drawnInset(deg, true);
      // The pill rests at 35% of the turned box: its centre, with the frame's shift, is at its share of the drawn card.
      const centre = 0.35 * (488 / 680) + shift(String(pill.frames[i]!.transform)) / 100;
      expect((centre - top) / drawnTall(deg), `at ${deg}°: the pill on its share of the drawn card`).toBeCloseTo(pillShare(deg), 4);
      // The shadow rests at the face's bottom: lifted to the drawn card's bottom edge.
      expect(-shift(String(shadow.frames[i]!.transform)) / 100, `at ${deg}°: the shadow under the drawn card`).toBeCloseTo(top, 4);
    });
    uninstall();
  });

  it('turns back from wherever a turn has reached, and the turn it cuts short stops', async () => {
    const progress = { at: null as number | null };
    const started = stubAnimate(progress);
    const li = boardCard();
    document.body.append(li);
    installTurns(document.body);
    li.setAttribute('data-tapped', 'true');
    await flush();
    const tap = started.find((s) => s.el.classList.contains('card'))!;
    progress.at = 0.5;
    li.removeAttribute('data-tapped');
    await flush();
    const back = started.filter((s) => s.el.classList.contains('card')).at(-1)!;
    expect(back, 'a second turn').not.toBe(tap);
    expect(tap.animation.cancel, 'the first stops').toHaveBeenCalled();
    expect(String(back.frames[0]!.transform), 'from 45°, where the first had reached').toMatch(/rotate\(45deg\)/);
    expect(back.options.duration, 'half a turn takes half the time').toBe(110);
  });

  it('a card mounted turned rests, and a land on a phone’s back lane snaps', async () => {
    const started = stubAnimate({ at: null });
    installTurns(document.body);
    document.body.append(boardCard({ 'data-tapped': 'true' }));
    await flush();
    expect(started, 'mounted turned').toEqual([]);
    document.documentElement.setAttribute('data-layout', 'portrait');
    const lane = document.createElement('ul');
    lane.setAttribute('data-testid', 'p1-lands');
    const land = boardCard();
    lane.append(land);
    document.body.append(lane);
    await flush();
    land.setAttribute('data-tapped', 'true');
    await flush();
    document.documentElement.removeAttribute('data-layout');
    expect(started, 'a phone’s land tilts with no turn').toEqual([]);
  });

  it('a page with no Web Animations, and so no timeline, draws each state at rest', async () => {
    const li = boardCard();
    document.body.append(li);
    const uninstall = installTurns(document.body);
    const observed = vi.spyOn(Element.prototype, 'matches');
    li.setAttribute('data-tapped', 'true');
    await flush();
    // The observer ran to its end, past where a turn would be timed: it asked whether the card tilts.
    expect(observed.mock.calls.some(([selector]) => String(selector).includes('portrait')), 'the turn was reached and returned').toBe(true);
    observed.mockRestore();
    uninstall();
  });
});
