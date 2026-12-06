// @vitest-environment jsdom
/*
 * The board's own size, kept on its root as lengths the rail and the decision column read (`--live-h`,
 * `--live-w`): set before the first paint and again whenever the root resizes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, useRef } from 'react';
import { act, cleanup, render } from '@testing-library/react';

import { closeMatch, startMatch, type LiveMatch } from './match.ts';
import { stubMatchTransport } from './transport.testing.ts';
import { useLiveLayout } from './useLiveLayout.ts';

/** jsdom has no `ResizeObserver`: this one remembers what it watches, and a test reports a resize by hand. */
class Resizes {
  static all: Resizes[] = [];
  readonly observed = new Set<Element>();
  constructor(readonly report: () => void) {
    Resizes.all.push(this);
  }
  observe(el: Element): void {
    this.observed.add(el);
  }
  unobserve(el: Element): void {
    this.observed.delete(el);
  }
  disconnect(): void {
    this.observed.clear();
  }
}

let match: LiveMatch | null = null;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Resizes.all = [];
  if (match !== null) closeMatch(match);
  match = null;
});

function Root({ m }: { m: LiveMatch }) {
  const ref = useRef<HTMLDivElement>(null);
  useLiveLayout(ref, m, () => null);
  return createElement('div', { ref, 'data-testid': 'root' });
}

describe('useLiveLayout', () => {
  it('keeps the root’s own height and width on it, from the first paint and on every resize', () => {
    vi.stubGlobal('ResizeObserver', Resizes);
    let size = { width: 1280, height: 720 };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ x: 0, y: 0, top: 0, left: 0, right: size.width, bottom: size.height, width: size.width, height: size.height, toJSON: () => ({}) }) as DOMRect,
    );
    const m = (match = startMatch({ matchId: 'm', transport: stubMatchTransport() }));
    const { getByTestId } = render(createElement(Root, { m }));
    const root = getByTestId('root');
    expect(root.style.getPropertyValue('--live-h')).toBe('720px');
    expect(root.style.getPropertyValue('--live-w')).toBe('1280px');
    size = { width: 1000, height: 600 };
    act(() => {
      for (const o of Resizes.all) if (o.observed.has(root)) o.report();
    });
    expect(root.style.getPropertyValue('--live-h')).toBe('600px');
    expect(root.style.getPropertyValue('--live-w')).toBe('1000px');
  });
});
