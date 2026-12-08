// @vitest-environment jsdom
/*
 * A question's host reads its boxes before it writes its offset, and reads nothing at all when it stands
 * at its default spot: every box read is a layout (cut 3, 2026-11-01: 17–36 ms forced per resize).
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ComponentProps, type CSSProperties } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeRect } from '@hadoku/game-ui/fake-layout.testing.ts';

import { installDialogMover, OffersHandContext, pointerAt, QuestionHost, SPOT_KEY } from './movable.tsx';

/** `createElement` (unlike JSX) has no special-cased allowance for `data-*` on an intrinsic-shaped component's props. */
const hostProps = (testId: string): ComponentProps<typeof QuestionHost> => ({ 'data-testid': testId }) as unknown as ComponentProps<typeof QuestionHost>;

/** jsdom has no `ResizeObserver`: this one hands its callback to the test. */
let grown: (() => void) | null = null;
class Resizes {
  constructor(report: ResizeObserverCallback) {
    grown = () => report([], this as unknown as ResizeObserver);
  }
  observe(): void {}
  disconnect(): void {}
}

/**
 * `QuestionHost` now reads A's own `usePortraitLayout` (`../portrait.ts`), which reads
 * `window.matchMedia` — jsdom has never implemented it (that file's own test has the same note) — not
 * the `<html>` attribute directly. A static stand-in is enough here: nothing in this file needs the
 * query to CHANGE mid-test, only to already match (or not) when `QuestionHost` mounts.
 */
/** `translate: <x> <y>` as the page serializes it, as a browser does: `-180px 0px` reads `-180px`. */
function translate(x: number, y: number): string {
  const probe = document.createElement('i');
  probe.style.translate = `${x}px ${y}px`;
  return probe.style.translate;
}

function stubPortraitMatchMedia(matches: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches,
      media: '(max-width: 600px) and (orientation: portrait)',
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  document.body.innerHTML = '';
  delete document.documentElement.dataset.layout;
  grown = null;
});

/** Box reads, with what the host's own offset was at each: a sheet drawn at its default (600, 300) plus that offset. */
function stubBoxes(): { reads: string[] } {
  const reads: string[] = [];
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('live')) return fakeRect({ left: 0, top: 0, width: 1000, height: 800 });
    const host = this.closest<HTMLElement>('.live__prompt');
    const [x = '0', y = '0'] = (host?.style.translate ?? '').split(/\s+/);
    reads.push(host?.style.translate ?? '');
    return fakeRect({ left: 600 + (Number.parseFloat(x) || 0), top: 300 + (Number.parseFloat(y) || 0), width: 160, height: 100 });
  });
  return { reads };
}

function draw(spot: string) {
  return createElement('div', { className: 'live' }, createElement(QuestionHost, { spot, children: createElement('div', { className: 'sheet' }, 'a question') }));
}

describe('QuestionHost', () => {
  it('a question where the stylesheet draws it (staged under its card) reads no box when its sheet grows', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    const { reads } = stubBoxes();
    const { container } = render(draw('staged'));
    reads.length = 0;
    grown?.();
    expect(reads).toEqual([]);
    expect(container.querySelector<HTMLElement>('.live__prompt')!.style.translate, 'staged: under its card, not centred').toBe('');
  });

  it('with no spot remembered a question opens centred across the board', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    stubBoxes();
    const { container } = render(draw('a'));
    // The sheet is drawn at 600..760 of a 0..1000 board: its centre, 680, moves to 500.
    expect(container.querySelector<HTMLElement>('.live__prompt')!.style.translate).toBe(translate(-180, 0));
  });

  it('a centred question stays centred as its sheet grows, reading its box before the one write', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    let width = 160;
    const reads: string[] = [];
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('live')) return fakeRect({ left: 0, top: 0, width: 1000, height: 800 });
      const host = this.closest<HTMLElement>('.live__prompt');
      const [x = '0'] = (host?.style.translate ?? '').split(/\s+/);
      reads.push(host?.style.translate ?? '');
      // Grown to the left, as a card grid's sheet does (its right edge holds).
      return fakeRect({ left: 760 - width + (Number.parseFloat(x) || 0), top: 300, width, height: 100 });
    });
    const { container } = render(draw('a'));
    const host = container.querySelector<HTMLElement>('.live__prompt')!;
    expect(host.style.translate).toBe(translate(-180, 0));
    width = 400;
    reads.length = 0;
    grown!();
    expect(reads, 'read with the offset it had, once').toEqual([translate(-180, 0)]);
    // Drawn at rest 360..760: centre 560 → 500.
    expect(host.style.translate).toBe(translate(-60, 0));
  });

  it('a question the player moved is no longer centred: it keeps the place they gave it', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    stubBoxes();
    const { container } = render(draw('a'));
    const board = container.querySelector<HTMLElement>('.live')!;
    const uninstall = installDialogMover(board);
    const host = container.querySelector<HTMLElement>('.live__prompt')!;
    const sheet = host.querySelector('.sheet')!;
    fireEvent.pointerDown(sheet, { button: 0, pointerId: 1, clientX: 450, clientY: 350 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 400, clientY: 350 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 400, clientY: 350 });
    expect(host.style.translate).toBe(translate(-230, 0));
    grown!();
    expect(host.style.translate, 'held where it was put').toBe(translate(-230, 0));
    uninstall();
  });

  /*
   * f3fcd32bf's red (w59-stack, w36 T8, w69-facedown, w67-piles): centred, a question stood over the stack's
   * cards and an open pile, so the player could neither press the spell it asked for nor read a card under it.
   */
  describe('a centred question stands clear of the stack and of an open window', () => {
    /** The sheet drawn at its default (600, 300) plus the host's offset, the board 1000 × 800, and `others` where they stand. */
    function stubWith(others: Record<string, DOMRect>): void {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.classList.contains('live')) return fakeRect({ left: 0, top: 0, width: 1000, height: 800 });
        for (const [selector, box] of Object.entries(others)) if (this.matches(selector)) return box;
        const host = this.closest<HTMLElement>('.live__prompt');
        const [x = '0', y = '0'] = (host?.style.translate ?? '').split(/\s+/);
        return fakeRect({ left: 600 + (Number.parseFloat(x) || 0), top: 300 + (Number.parseFloat(y) || 0), width: 160, height: 100 });
      });
    }

    const sheetOf = (container: Element): DOMRect => container.querySelector('.sheet')!.getBoundingClientRect();
    const overlaps = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

    it('opens beside a card on the stack rather than over it, and stays clear of it as its sheet grows', () => {
      vi.stubGlobal('ResizeObserver', Resizes);
      // Centred, the sheet would stand at 420..580 × 300..400: over the spell at 450..550 × 250..390.
      const spell = fakeRect({ left: 450, top: 250, width: 100, height: 140 });
      stubWith({ '[data-placed-spell]': spell });
      const { container } = render(
        createElement(
          'div',
          { className: 'live' },
          createElement('div', { className: 'placed', 'data-placed-spell': '11' }),
          createElement(QuestionHost, { spot: 'a', children: createElement('div', { className: 'sheet' }, 'Select target spell') }),
        ),
      );
      const host = container.querySelector<HTMLElement>('.live__prompt')!;
      expect(overlaps(sheetOf(container), spell), 'clear of the spell it asks about').toBe(false);
      // Nearest: under the spell (94 px down); beside it is 134 px, over it 154.
      expect(host.style.translate).toBe(translate(-180, 94));
      grown!();
      expect(host.style.translate, 'still clear once its sheet has grown').toBe(translate(-180, 94));
    });

    /*
     * prompt-bar's Scapeshift at 1280×640: the board shrank, the spell on the stack slid to its new place, and the
     * question was placed clear of the box read mid-slide; when the slide ended it stepped 30 px up, under the
     * player's hand as they picked lands in it.
     */
    it('keeps clear of where a sliding stack card comes to rest, and does not move again when it gets there', () => {
      vi.stubGlobal('ResizeObserver', Resizes);
      // Mid-slide the spell is drawn at 450..550 × 600..740, clear of the centred sheet (420..580 × 300..400); it rests at 450..550 × 350..490, over it.
      const others: Record<string, DOMRect> = { '[data-board-overlay]': fakeRect({ left: 0, top: 0, width: 1000, height: 800 }), '[data-placed-spell]': fakeRect({ left: 450, top: 600, width: 100, height: 140 }) };
      stubWith(others);
      // The spell's own size, which jsdom lays out as none.
      const spellSize = (px: number) =>
        function (this: HTMLElement): number {
          return this.matches('[data-placed-spell]') ? px : 0;
        };
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(spellSize(100));
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(spellSize(140));
      const { container } = render(
        createElement(
          'div',
          { className: 'live' },
          createElement(
            'div',
            { 'data-board-overlay': '' },
            createElement('div', { className: 'placed', 'data-placed-spell': '11', style: { '--placed-x': '500px', '--placed-y': '420px' } as CSSProperties }),
          ),
          createElement(QuestionHost, { spot: 'a', children: createElement('div', { className: 'sheet' }, 'Select up to 10 land(s) to sacrifice.') }),
        ),
      );
      const host = container.querySelector<HTMLElement>('.live__prompt')!;
      const rest = fakeRect({ left: 450, top: 350, width: 100, height: 140 });
      expect(overlaps(sheetOf(container), rest), 'clear of where the spell comes to rest').toBe(false);
      // Nearest: over the spell (54 px up); beside it is 134 px, under it 194.
      expect(host.style.translate).toBe(translate(-180, -54));
      others['[data-placed-spell]'] = rest;
      grown!();
      expect(host.style.translate, 'the slide is over and nothing it keeps clear of moved: it stays put').toBe(translate(-180, -54));
    });

    it('steps off a pile view opened while it stands centred', async () => {
      vi.stubGlobal('ResizeObserver', Resizes);
      const pile = fakeRect({ left: 300, top: 200, width: 400, height: 250 });
      stubWith({ '[data-testid="pile-view"]': pile });
      const { container } = render(draw('a'));
      const board = container.querySelector<HTMLElement>('.live')!;
      const uninstall = installDialogMover(board);
      const host = container.querySelector<HTMLElement>('.live__prompt')!;
      expect(host.style.translate, 'centred while nothing is open').toBe(translate(-180, 0));
      const view = document.createElement('section');
      view.dataset.testid = 'pile-view';
      board.append(view);
      await vi.waitFor(() => expect(overlaps(sheetOf(container), pile), 'clear of the pile it would have covered').toBe(false));
      // Nearest: under the view (154 px down); over it is 204, beside it 284.
      expect(host.style.translate).toBe(translate(-180, 154));
      uninstall();
    });
  });

  it('opens again at the remembered spot reading where it is drawn first — its offset still on — and lands in the same place', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    localStorage.setItem(SPOT_KEY, JSON.stringify({ x: 0.2, y: 0.5 }));
    const { reads } = stubBoxes();
    const { container, rerender } = render(draw('a'));
    const host = container.querySelector<HTMLElement>('.live__prompt')!;
    expect(host.style.translate).toBe(translate(-400, 100));
    reads.length = 0;
    rerender(draw('b'));
    expect(reads, 'every read with the offset it had').toEqual([translate(-400, 100)]);
    expect(host.style.translate, 'the same spot').toBe(translate(-400, 100));
  });
});

/*
 * Wave 89 §C: the decision dock (Settled 6). `hasOverflow`'s own `ResizeObserver` is the same fake every
 * test above already hands `QuestionHost`'s desktop effect; in portrait only the dock's observer is built
 * (the desktop positioning effect no-ops), so `grown!()` here always re-runs the dock's own measurement.
 *
 * The manager, after the first version of this file: "keep every existing test ID" — so the host
 * (`.live__prompt`) keeps whatever testid its caller gave it, in portrait exactly as on desktop; the
 * Test-ID contract's own `decision-dock`/`data-mode` live on a NEW wrapper around it, `.dock`.
 */
describe('QuestionHost in portrait', () => {
  function drawPortrait(testId = 'live-decision-host', extra: Record<string, unknown> = {}) {
    stubPortraitMatchMedia(true);
    return createElement(
      'div',
      { className: 'live' },
      createElement(
        QuestionHost,
        { ...hostProps(testId), ...extra },
        createElement('section', { className: 'confirm' }, createElement('p', { className: 'confirm__message' }, 'Declare attackers')),
      ),
    );
  }

  const wrapper = () => document.querySelector('.dock')!;

  /** The sheet holds more than it shows, and scrolls it: `live.css`'s own `overflow-y: auto` on it, which jsdom does not load. */
  function overflowSheet(): void {
    const sheet = document.querySelector<HTMLElement>('.confirm')!;
    sheet.style.overflowY = 'auto';
    Object.defineProperty(sheet, 'scrollHeight', { value: 900, configurable: true });
    Object.defineProperty(sheet, 'clientHeight', { value: 300, configurable: true });
  }

  it('docks inside a NEW wrapper carrying the Test-ID contract — the host keeps its own testid, unchanged', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    const host = document.querySelector('.live__prompt')!;
    expect(host.getAttribute('data-testid'), "the caller's own id, untouched").toBe('live-decision-host');
    expect(host.getAttribute('data-mode'), 'data-mode lives on the wrapper, not the host').toBeNull();
    expect(wrapper().getAttribute('data-testid')).toBe('decision-dock');
    expect(wrapper().getAttribute('data-mode')).toBe('dock');
    expect(wrapper().contains(host), 'the host is nested inside the wrapper').toBe(true);
  });

  it('has no expand control while the sheet fits the docked height', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    expect(document.querySelector('[data-testid="decision-expand"]')).toBeNull();
  });

  /*
   * The operator's reshoot would show it on the Bolt's target question: a card tile in the sheet clips
   * its own caption (`overflow: hidden`), and that is not something more room would reveal.
   */
  it('has no expand control for a sheet that fits, however much a tile inside it clips on purpose', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    const tile = document.createElement('article');
    tile.className = 'card';
    tile.style.overflow = 'hidden';
    Object.defineProperty(tile, 'scrollHeight', { value: 70, configurable: true });
    Object.defineProperty(tile, 'clientHeight', { value: 65, configurable: true });
    act(() => {
      document.querySelector('.confirm')!.append(tile);
      grown!();
    });
    expect(document.querySelector('[data-testid="decision-expand"]')).toBeNull();
    expect(wrapper().getAttribute('data-mode')).toBe('dock');
  });

  it('opens straight to full, with no expand control, when the sheet already overflows the moment it mounts (Scapeshift\'s library search)', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    render(drawPortrait());
    expect(wrapper().getAttribute('data-mode'), 'opened full outright, never flashed docked').toBe('full');
    expect(document.querySelector('[data-testid="decision-expand"]'), 'nothing left to expand into').toBeNull();
  });

  it('shows the expand control once the sheet overflows the docked height, and it opens the full sheet — then removes it, nothing is left to expand into', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    overflowSheet();
    act(() => grown!());
    const expand = document.querySelector<HTMLButtonElement>('[data-testid="decision-expand"]');
    expect(expand).not.toBeNull();
    fireEvent.click(expand!);
    expect(wrapper().getAttribute('data-mode')).toBe('full');
    expect(document.querySelector('[data-testid="decision-expand"]')).toBeNull();
  });

  it('minimizes to a pill carrying the sheet\'s own words, and the pill restores the dock', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    fireEvent.click(document.querySelector('[data-testid="decision-minimize"]')!);
    expect(wrapper().getAttribute('data-mode')).toBe('min');
    const pill = document.querySelector<HTMLButtonElement>('[data-testid="decision-pill"]');
    expect(pill?.textContent).toContain('Declare attackers');
    fireEvent.click(pill!);
    expect(wrapper().getAttribute('data-mode')).toBe('dock');
  });

  it('a swipe up on the handle opens the full sheet only once the sheet overflows', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    const handle = document.querySelector<HTMLElement>('[data-testid="decision-dock-handle"]')!;
    fireEvent.pointerDown(handle, { clientY: 500, pointerId: 1 });
    fireEvent.pointerUp(window, { clientY: 460, pointerId: 1 });
    expect(wrapper().getAttribute('data-mode'), 'nothing overflows yet').toBe('dock');

    overflowSheet();
    act(() => grown!());
    fireEvent.pointerDown(handle, { clientY: 500, pointerId: 2 });
    fireEvent.pointerUp(window, { clientY: 460, pointerId: 2 });
    expect(wrapper().getAttribute('data-mode')).toBe('full');
  });

  it('a swipe down steps the dock down one size at a time: full → dock → min', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    overflowSheet();
    act(() => grown!());
    fireEvent.click(document.querySelector('[data-testid="decision-expand"]')!);
    expect(wrapper().getAttribute('data-mode')).toBe('full');

    const handle = document.querySelector<HTMLElement>('[data-testid="decision-dock-handle"]')!;
    fireEvent.pointerDown(handle, { clientY: 500, pointerId: 3 });
    fireEvent.pointerUp(window, { clientY: 540, pointerId: 3 });
    expect(wrapper().getAttribute('data-mode'), 'full → dock, not straight to min').toBe('dock');

    fireEvent.pointerDown(handle, { clientY: 500, pointerId: 4 });
    fireEvent.pointerUp(window, { clientY: 540, pointerId: 4 });
    expect(wrapper().getAttribute('data-mode')).toBe('min');
  });

  it('a desktop host (no portrait attribute) keeps its own testid, no wrapper, and no dock chrome at all', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(
      createElement(
        'div',
        { className: 'live' },
        createElement(QuestionHost, hostProps('live-decision-host'), createElement('section', { className: 'confirm' }, 'Declare attackers')),
      ),
    );
    const host = document.querySelector('.live__prompt')!;
    expect(host.getAttribute('data-testid')).toBe('live-decision-host');
    expect(document.querySelector('.dock'), 'no wrapper on desktop').toBeNull();
    expect(document.querySelector('[data-testid="decision-dock-handle"]')).toBeNull();
  });

  it('a question that offers hand cards stands on the hand (`data-clear="hand"`); any other docks over it', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    const { unmount } = render(createElement(OffersHandContext.Provider, { value: true }, drawPortrait()));
    expect(wrapper().getAttribute('data-clear'), 'a London mulligan’s bottom pick').toBe('hand');
    unmount();
    render(drawPortrait());
    expect(wrapper().hasAttribute('data-clear'), 'declare attackers offers nothing in the hand').toBe(false);
  });

  it('a real decision with no `data-pass` still docks normally (declare blockers, no expand, same as before)', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    render(drawPortrait());
    expect(wrapper().getAttribute('data-testid')).toBe('decision-dock');
    expect(document.querySelector('[data-testid="decision-expand"]')).toBeNull();
  });
});

describe('pointerAt: a dialog opens at the press', () => {
  it('reads the last press or move over the board, a finger as a finger, and forgets it when the mover goes', () => {
    const board = document.createElement('div');
    board.className = 'live';
    const button = document.createElement('button');
    board.append(button);
    document.body.append(board);
    const uninstall = installDialogMover(board);
    try {
      expect(pointerAt(button)).toBeNull();
      button.dispatchEvent(new PointerEvent('pointermove', { clientX: 40, clientY: 50, pointerType: 'mouse', bubbles: true }));
      expect(pointerAt(button)).toEqual({ x: 40, y: 50, finger: false });
      button.dispatchEvent(new PointerEvent('pointerdown', { clientX: 120, clientY: 300, pointerType: 'touch', bubbles: true }));
      expect(pointerAt(button)).toEqual({ x: 120, y: 300, finger: true });
      expect(pointerAt(document.body), 'off the board there is no board pointer').toBeNull();
    } finally {
      uninstall();
    }
    expect(pointerAt(button)).toBeNull();
    board.remove();
  });
});
