// @vitest-environment jsdom
/*
 * A name is plain text for everyone; a face's overlay is drawn beside it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';

import { FaceDecor, PlayerName } from './look.tsx';

afterEach(cleanup);

describe('PlayerName', () => {
  it('is the same plain text for everyone, with the class it was given: name styling is the chat\'s alone', () => {
    const { container } = render(createElement(PlayerName, { name: '<b>Ari</b>', className: 'n' }));
    expect(container.innerHTML).toBe('<span class="n">&lt;b&gt;Ari&lt;/b&gt;</span>');
    expect(render(createElement(PlayerName, { name: 'Bo' })).container.innerHTML).toBe('Bo');
  });
});

describe('FaceDecor near a screen-reader-only list', () => {
  /*
   * The front page's room card draws its member list for screen readers only — `rooms.css`'s
   * `.rooms__sr`: `position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)` — a box
   * sitting right in the card's visible body, beside the room's own name (`room-card__name`). The
   * operator's screenshot (2026-11-16): one of the room's spectators wore a floating overlay (a halo), and
   * it showed up under the room owner's name on the card, not on the (invisible) spectator's own face.
   *
   * `decorHost` (`look.tsx`) escapes a clipping ancestor so a crown can clear a ROUND RING roughly the
   * face's own size — that clip is `overflow` plus a border-radius, never `clip`/`clip-path`. The bug
   * was that it escaped `.rooms__sr`'s clip too, which hides its content on purpose, the same way. The
   * fix reads the computed `clip`/`clip-path` rather than a measured size: jsdom never lays anything
   * out (`getBoundingClientRect()` is 0×0 for every box here, ring or sr-only alike), so a rule tied to
   * size cannot tell them apart in a unit test — or, for that matter, in a real browser, where both
   * boxes can be exactly the same size.
   */
  it('keeps a spectator’s halo inside the hidden member list, off the card itself (jsdom: every box is 0×0, so only the computed clip tells them apart)', () => {
    const { container } = render(
      createElement(
        'div',
        { 'data-testid': 'room-card-body' },
        createElement('span', { 'data-testid': 'owner-name' }, "Kawakimi’s Room"),
        createElement(
          'span',
          {
            'data-testid': 'members-sr',
            className: 'rooms__sr',
            style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0px, 0px, 0px, 0px)' },
          },
          createElement('img', { 'data-testid': 'member-face' }),
          createElement(FaceDecor, { avatarId: 'spectator', look: { cosmetics: { overlay: 'overlay.halo' } } }),
        ),
      ),
    );

    const membersSr = container.querySelector('[data-testid="members-sr"]');
    const decor = container.querySelector('[data-hc-art]');
    expect(decor, 'the spectator’s halo art is drawn').not.toBeNull();
    expect(membersSr?.contains(decor), 'the halo stays a descendant of the hidden member list, never escapes onto the visible card').toBe(true);
  });

  it('still escapes a plain seat ring the same size as the hidden box (`overflow` alone, no `clip`/`clip-path`)', () => {
    const { container } = render(
      createElement(
        'span',
        { className: 'outer' },
        createElement(
          'span',
          { className: 'ring', style: { width: '1px', height: '1px', overflow: 'hidden' } },
          createElement('img', {}),
          createElement(FaceDecor, { avatarId: 'seated', look: { cosmetics: { overlay: 'overlay.halo' } } }),
        ),
      ),
    );
    const decor = container.querySelector('[data-testid="face-decor"]');
    expect(decor?.parentElement?.className, 'a ring with no clip style still lets the overlay clear it').toBe('outer');
  });
});

describe('FaceDecor in a scrolling list', () => {
  /*
   * The event sign-up list (`Signups.tsx`): each face is a round clip inside a row of a list that
   * scrolls, inside a positioned modal. The overlay escapes the face's clip into the row, and was
   * placed against the modal, so scrolling the list moved every face and left its overlay behind
   * (operator, 2026-11-18: a sakura on thyeggman). The list itself must be what the overlay is
   * placed against.
   */
  it('makes the list that scrolls between the face and its positioned modal the overlay’s reference', () => {
    // jsdom lays nothing out: the row is wider than the face, as the modal draws it.
    const real = Element.prototype.getBoundingClientRect;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const w = this instanceof HTMLElement ? Number(this.dataset['w'] ?? 0) : 0;
      return w > 0 ? new DOMRect(0, 0, w, w) : real.call(this);
    });
    const { container } = render(
      createElement(
        'div',
        { style: { position: 'fixed' } },
        createElement(
          'ul',
          { 'data-testid': 'list', style: { overflowY: 'auto' } },
          createElement(
            'li',
            { 'data-w': '300' },
            createElement('span', { 'data-w': '32', style: { overflow: 'hidden' } }, createElement('img', { 'data-w': '32' }), createElement(FaceDecor, { avatarId: 'p', look: { cosmetics: { overlay: 'overlay.halo' } } })),
          ),
        ),
      ),
    );
    const list = container.querySelector<HTMLElement>('[data-testid="list"]');
    const decor = container.querySelector('[data-testid="face-decor"]');
    expect(list?.contains(decor), 'the overlay is inside the list').toBe(true);
    expect(list?.style.position, 'the list scrolls the overlay with the face').toBe('relative');
    rect.mockRestore();
  });

  it('leaves a clipping box that does not scroll, and a positioned one, as they are', () => {
    const { container } = render(
      createElement(
        'div',
        { 'data-testid': 'clip', style: { overflow: 'hidden' } },
        createElement('div', { 'data-testid': 'placed', style: { position: 'absolute', overflowY: 'auto' } }, createElement('img', {}), createElement(FaceDecor, { avatarId: 'p', look: { cosmetics: { overlay: 'overlay.halo' } } })),
      ),
    );
    expect(container.querySelector<HTMLElement>('[data-testid="placed"]')?.style.position).toBe('absolute');
    expect(container.querySelector<HTMLElement>('[data-testid="clip"]')?.style.position).toBe('');
  });
});

describe('FaceDecor follows its face', () => {
  /*
   * An overlay is placed by measuring its face. Each way a face moved without a box resizing left the
   * overlay where the face had been, and each was fixed alone: a hidden member list, a scrolling list,
   * and then petals over a face on the match screen again (2026-11-29). So the face itself is watched:
   * whatever moves it, the overlay is placed again. jsdom lays nothing out and has no
   * IntersectionObserver, so both stand in here: the face's box is set by hand, and every observer made is
   * told the face is no longer wholly where it was, the way a browser tells the one watching it.
   */
  const PETALS = { cosmetics: { overlay: 'overlay.petals' } };
  let faceAt = new DOMRect(10, 40, 40, 40);
  /** An IntersectionObserver that answers when told to. */
  class Observer {
    static made: Observer[] = [];
    disconnected = false;
    private target: Element | undefined;
    constructor(private readonly callback: IntersectionObserverCallback) {
      Observer.made.push(this);
    }
    observe(target: Element): void {
      this.target = target;
    }
    unobserve(): void {}
    disconnect(): void {
      this.disconnected = true;
    }
    answer(ratio: number): void {
      if (this.disconnected || this.target === undefined) return;
      this.callback([{ target: this.target, intersectionRatio: ratio, isIntersecting: ratio > 0 } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
  }
  const real = Element.prototype.getBoundingClientRect;

  function stage(): { decor: HTMLElement } {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this instanceof HTMLImageElement ? faceAt : real.call(this);
    });
    Object.defineProperty(document.documentElement, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 800, configurable: true });
    vi.stubGlobal('IntersectionObserver', Observer);
    const { container } = render(createElement('div', {}, createElement('img', {}), createElement(FaceDecor, { avatarId: 'p', look: PETALS })));
    return { decor: container.querySelector<HTMLElement>('[data-testid="face-decor"]')! };
  }
  /** Every live observer answers once as it settles, then once more: the face has left the box it was watched at. */
  const move = (to: DOMRect): void => {
    for (const o of [...Observer.made]) o.answer(1);
    faceAt = to;
    for (const o of [...Observer.made]) o.answer(0.5);
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Observer.made = [];
    faceAt = new DOMRect(10, 40, 40, 40);
  });

  it('is placed again when the face moves and no box around it resizes, every time it moves', () => {
    const { decor } = stage();
    expect([decor.style.left, decor.style.top]).toEqual(['10px', '40px']);
    move(new DOMRect(10, 60, 40, 40));
    expect([decor.style.left, decor.style.top], 'the overlay follows the face down its box').toEqual(['10px', '60px']);
    move(new DOMRect(30, 20, 40, 40));
    expect([decor.style.left, decor.style.top], 'and again: the face is watched from where it went').toEqual(['30px', '20px']);
  });

  it('stops watching the face once the overlay is gone', () => {
    stage();
    cleanup();
    expect(Observer.made.length, 'the face was watched').toBeGreaterThan(0);
    expect(Observer.made.every((o) => o.disconnected)).toBe(true);
  });
});

describe('A face that wears nothing', () => {
  /*
   * Every face is an `<Avatar>`, and the front page's room cards draw one per member. Each used to read
   * its person's colour (watchparty's character table, and a sample of their picture) before learning
   * there was no overlay to colour.
   */
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('asks nothing: no character table, no picture sampled', async () => {
    vi.resetModules();
    const { FaceDecor: Fresh } = await import('./look.tsx');
    const fetched = vi.fn(() => new Promise<Response>(() => undefined));
    let sampled = 0;
    vi.stubGlobal('fetch', fetched);
    vi.stubGlobal(
      'Image',
      class {
        constructor() {
          sampled += 1;
        }
      },
    );
    const members = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, look: { picture: `https://pictures.test/${i}.png` } }));
    render(createElement('div', {}, ...members.map((m) => createElement('span', { key: m.id }, createElement('img', {}), createElement(Fresh, { avatarId: m.id, look: m.look })))));
    await Promise.resolve();
    expect({ fetches: fetched.mock.calls.length, samples: sampled }).toEqual({ fetches: 0, samples: 0 });
  });
});
