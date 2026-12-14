// @vitest-environment jsdom
/*
 * `./input.ts`: the slops, the click latch, a touch's retargeting and the text-selection guard. jsdom
 * has no caret hit-testing, so `caretRangeFromPoint` is stubbed with what a browser answers; the real
 * selection is `e2e/seat-marks.spec.ts`'s.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { clickLatch, DRAG_SLOP_PX, guardTextSelection, pastSlop, pastSlopAcross, pastSlopUpward, retarget, WHEEL_GESTURE_GAP_MS, wheelLatch } from './input.ts';

describe('pastSlop — a press is a drag from exactly px away', () => {
  const press = { x: 100, y: 300 };

  it('exactly DRAG_SLOP_PX away is past; a hair short of it is not', () => {
    expect(pastSlop(press, { x: 100 + DRAG_SLOP_PX, y: 300 })).toBe(true);
    expect(pastSlop(press, { x: 100 + DRAG_SLOP_PX - 0.01, y: 300 })).toBe(false);
  });

  it('measures the distance, not either axis: 3 across and 4 up is exactly 5', () => {
    expect(pastSlop(press, { x: 103, y: 296 }, 5)).toBe(true);
    expect(pastSlop(press, { x: 103, y: 296.01 }, 5)).toBe(false);
  });

  it.each([4, 6, 8])('a slop of %i px: past at exactly that, not a hair short', (px) => {
    expect(pastSlop(press, { x: 100, y: 300 - px }, px)).toBe(true);
    expect(pastSlop(press, { x: 100, y: 300 - (px - 0.01) }, px)).toBe(false);
  });
});

describe('retarget — what a move or a release is over', () => {
  const press = document.createElement('div');
  const under = document.createElement('span');
  const scope = { elementFromPoint: (x: number, y: number) => (x === 40 && y === 50 ? under : null) } as unknown as Document;
  const event = (pointerType: string, clientX = 40, clientY = 50) => ({ pointerType, clientX, clientY, target: press }) as unknown as PointerEvent;

  it('a mouse or a pen: the event’s own target, which the browser already retargets', () => {
    expect(retarget(scope, event('mouse'))).toBe(press);
    expect(retarget(scope, event('pen'))).toBe(press);
  });

  it('a touch: the element hit at its point, not the one the touch first landed on', () => {
    expect(retarget(scope, event('touch'))).toBe(under);
  });

  it('a touch over nothing the hit test finds: the event’s own target', () => {
    expect(retarget(scope, event('touch', 0, 0))).toBe(press);
  });
});

describe('pastSlopUpward — when a sideways-pannable touch press becomes a drag', () => {
  const press = { x: 100, y: 300 };

  it('straight up, past the slop: a drag', () => {
    expect(pastSlopUpward(press, { x: 100, y: 300 - DRAG_SLOP_PX })).toBe(true);
  });

  it('up but still inside the slop: not yet', () => {
    expect(pastSlopUpward(press, { x: 100, y: 300 - (DRAG_SLOP_PX - 1) })).toBe(false);
  });

  it('more up than sideways: a drag', () => {
    expect(pastSlopUpward(press, { x: 120, y: 270 })).toBe(true);
  });

  it('more sideways than up: the browser’s pan', () => {
    expect(pastSlopUpward(press, { x: 140, y: 280 })).toBe(false);
  });

  it('exactly diagonal: the browser’s pan — up must win outright', () => {
    expect(pastSlopUpward(press, { x: 120, y: 280 })).toBe(false);
  });

  it('straight sideways, either way: the browser’s pan', () => {
    expect(pastSlopUpward(press, { x: 200, y: 300 })).toBe(false);
    expect(pastSlopUpward(press, { x: 0, y: 300 })).toBe(false);
  });

  it('downward: never', () => {
    expect(pastSlopUpward(press, { x: 100, y: 400 })).toBe(false);
  });
});

describe('pastSlopAcross — when a lane card’s touch press becomes a drag', () => {
  const press = { x: 100, y: 300 };

  it('up or down past the slop: a drag', () => {
    expect(pastSlopAcross(press, { x: 100, y: 300 - DRAG_SLOP_PX })).toBe(true);
    expect(pastSlopAcross(press, { x: 100, y: 300 + DRAG_SLOP_PX })).toBe(true);
  });

  it('a diagonal toward a target off to the side: a drag', () => {
    expect(pastSlopAcross(press, { x: 130, y: 270 })).toBe(true);
  });

  it('more sideways than up or down: the lane’s pan', () => {
    expect(pastSlopAcross(press, { x: 140, y: 280 })).toBe(false);
  });

  it('inside the slop: not yet', () => {
    expect(pastSlopAcross(press, { x: 100, y: 300 - (DRAG_SLOP_PX - 1) })).toBe(false);
  });
});

describe('clickLatch — the click a drag leaves behind, swallowed once', () => {
  const click = (detail: number) => {
    const seen = { prevented: false, stopped: false };
    const event = { detail, preventDefault: () => void (seen.prevented = true), stopPropagation: () => void (seen.stopped = true) };
    return { event, seen };
  };

  it('swallows the pointer click that follows an armed press, and only that one', () => {
    const latch = clickLatch();
    latch.arm('arrange-drag');
    const first = click(1);
    expect(latch.swallow(first.event)).toBe('arrange-drag');
    expect(first.seen).toEqual({ prevented: true, stopped: true });
    expect(latch.swallow(click(1).event)).toBeNull();
  });

  /**
   * A drag that ends over another element leaves no click, so the latch stays armed until the next
   * press. A click with no pointer behind it (Enter or Space on a button, `element.click()`) is
   * `detail` 0 and never a drag's own: swallowing it ate the bar's Next Phase after a land was dragged
   * (watcher.spec, run 42411143950: the press was made, Forge never heard it).
   */
  it('lets a click with no pointer press behind it through, and stays armed for the drag’s own', () => {
    const latch = clickLatch();
    latch.arm('arrange-drag');
    const key = click(0);
    expect(latch.swallow(key.event)).toBeNull();
    expect(key.seen).toEqual({ prevented: false, stopped: false });
    expect(latch.swallow(click(1).event)).toBe('arrange-drag');
  });
});

type CaretDoc = Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };

const rects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');

function setup(): { canvas: HTMLElement; name: Text; field: HTMLElement; input: HTMLInputElement; undo: () => void } {
  document.body.innerHTML = '<div class="live"><div class="field"></div><h3 class="name">Alice</h3><input /></div>';
  const canvas = document.querySelector<HTMLElement>('.live')!;
  const name = document.querySelector('.name')!.firstChild as Text;
  // The name's glyphs occupy x 100–140; the browser's caret lands in that text node from anywhere nearby.
  (document as CaretDoc).caretRangeFromPoint = () => {
    const r = document.createRange();
    r.setStart(name, 0);
    return r;
  };
  Range.prototype.getClientRects = function (this: Range) {
    return [new DOMRect(100, 0, 40, 12)] as unknown as DOMRectList;
  };
  const undo = guardTextSelection(canvas);
  return { canvas, name, field: document.querySelector<HTMLElement>('.field')!, input: document.querySelector('input')!, undo };
}

const press = (target: Element, x: number, y = 6) => target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
const selectStart = (target: Node): boolean => target.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));

afterEach(() => {
  Reflect.deleteProperty(document, 'caretRangeFromPoint');
  if (rects === undefined) Reflect.deleteProperty(Range.prototype, 'getClientRects');
  else Object.defineProperty(Range.prototype, 'getClientRects', rects);
  document.body.innerHTML = '';
});

describe('a press on the board selects text only when it lands on text', () => {
  it('a press on empty board, nearest to the name, starts no selection', () => {
    const { field, name, undo } = setup();
    press(field, 300);
    expect(selectStart(name), 'refused').toBe(false);
    undo();
  });

  it('a press on the name’s own text does', () => {
    const { name, undo } = setup();
    press(name.parentElement!, 120);
    expect(selectStart(name)).toBe(true);
    undo();
  });

  it('a press in a text field does', () => {
    const { input, undo } = setup();
    press(input, 300);
    expect(selectStart(input)).toBe(true);
    undo();
  });

  it('with no press held (a keyboard selection), and after the release, nothing is refused', () => {
    const { field, name, undo } = setup();
    expect(selectStart(name)).toBe(true);
    press(field, 300);
    window.dispatchEvent(new MouseEvent('pointerup'));
    expect(selectStart(name)).toBe(true);
    undo();
  });

  it('teardown removes the rule', () => {
    const { field, name, undo } = setup();
    undo();
    press(field, 300);
    expect(selectStart(name)).toBe(true);
  });
});

describe('wheelLatch — a wheel gesture stays whose it began as', () => {
  it('asks only at a gesture\'s first event, and again after the wheel goes quiet', () => {
    const latch = wheelLatch<string>();
    const asked: string[] = [];
    const at = (timeStamp: number, now: string): string => latch({ timeStamp }, () => (asked.push(now), now));
    expect(at(1000, 'list')).toBe('list');
    // A card slides under the pointer mid-scroll: still the list's.
    expect(at(1016, 'card')).toBe('list');
    expect(at(1016 + WHEEL_GESTURE_GAP_MS, 'card')).toBe('list');
    // Quiet for longer than the gap: a new gesture, over the card now.
    expect(at(1017 + 2 * WHEEL_GESTURE_GAP_MS, 'card')).toBe('card');
    expect(asked).toEqual(['list', 'card']);
  });
});
