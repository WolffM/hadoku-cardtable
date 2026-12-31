import { useLayoutEffect, useRef, type RefObject } from 'react';
import { nextFrame } from '@hadoku/ui-shell/motion';
import { relayout, type LiveMatch } from './match.ts';

/** What occupies the decision column: a pop-up's sheet, or a card staged for its target. */
export const QUESTION_SELECTOR = '.live__prompt > *, .staging__list';

/** The lengths the board's sheets read off its root, measured on it: its own size, and the top of whatever is in the decision column (`LiveBoard`'s `questionTopOf`). */
export function useLiveLayout(rootRef: RefObject<HTMLElement | null>, match: LiveMatch, questionTopOf: (root: HTMLElement) => number | null): void {
  /*
   * `--live-h`: `.live`'s own real resolved height, in pixels, kept current on
   * this element so `phase-rail.css`'s `--rail-row-h` can read it; and
   * `--live-w`, its width, which the decision column's `--live-col-x` /
   * `--live-col-w` are fractions of wherever they are read.
   *
   * Why this exists rather than a CSS length: `.live` is `height: 100dvh` on
   * the bare/dev-harness route, but on the MATCH route (`.shell--match` is an
   * ancestor) `phase-rail.css` overrides that to `height: auto` and sizes it by
   * flex instead — under the real header (`AppHeader`, ~80px with its own
   * margin) and, in production, possibly inside watchparty's room frame too.
   * `.live` is shorter than the viewport in both of those real shapes, so a
   * viewport unit (`dvh`) here overshoots: a rail sized from the viewport grows
   * tall enough to overlap the control cluster. Measuring `.live` itself,
   * whatever shape put it there, is the only way to get this right in every
   * shape without hard-coding any of them.
   *
   * Why a length and not a `%`: a `%` stored in a custom property is not
   * resolved where it is declared, it is resolved against whichever box later
   * reads it (`.live__step`, not `.live`). `--live-h` holds a LENGTH (`px`), which has
   * no containing block to re-resolve against, so it reaches every descendant
   * meaning the same thing, the same way `dvh` did — just scoped to `.live`
   * instead of the viewport.
   *
   * `ResizeObserver` guarded rather than assumed: jsdom (this file's own unit
   * tests) has no implementation of it, and a throw here would fail every
   * test in the file rather than only the ones about this box.
   */
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') return undefined;
    // Synchronous and before paint (`useLayoutEffect`, not `useEffect`): a
    // passive effect runs after the browser has already painted, and a test
    // (or a player) that reads the rail's box on the very first frame would
    // catch the `100dvh` fallback instead of this value — on the match route
    // that is a taller number, not a merely-stale one, so the first frame's
    // row heights would disagree with every later one. Measured live: this
    // is what turned the one-time 23px overlap into a RACE (e2e's "same row
    // height" check read `.live` before and after this effect had run, 2 of
    // 3 times) once `--live-h` existed at all.
    const sync = () => {
      const box = el.getBoundingClientRect();
      el.style.setProperty('--live-h', `${box.height}px`);
      el.style.setProperty('--live-w', `${box.width}px`);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /*
   * `--question-top`, the decision area's top edge, so the stack sits right
   * above whatever is asking. A pop-up is centred in its column and
   * its height is its content's, so CSS alone cannot know where its top is;
   * this measures it (`questionTopOf`) and `board.css`'s
   * `.board__mid[data-question]` hangs the band from it. On a resize of the
   * root or of anything in the column, never on a render: one observer, made
   * once, and each render only hands it the sheets it has not seen (a new
   * sheet is reported once it is observed; a prompt that grows from its own
   * state re-renders nothing here, and its resize reports it).
   *
   * Written on the band itself (`.board__mid`, its one reader), never on `.live`: a custom property
   * set on the root is inherited by every element of the table, so each new edge restyled all of it
   * (two thousand elements, up to 50 ms on a machine without a GPU) to move one band.
   */
  const relayoutFrame = useRef<() => void>(() => undefined);
  const questionTop = useRef<string | null>(null);
  const questions = useRef<{ observer: ResizeObserver; sheets: Set<Element> } | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root === null || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const top = questionTopOf(root);
      // No pop-up to measure: the last measured edge stands, so the band neither flashes at the column's
      // top before the pop-up that asks opens nor moves when one closes. Before any is measured,
      // `board.css` falls back to where one sits.
      if (top === null) return;
      const value = `${top}px`;
      questionTop.current = value;
      if (!hangBand(root, value)) return;
      // The band moved with no frame from Forge: arcs drawn from its thumbnails repaint (`relayout`), on the
      // next frame: the same wake settles a played card's landing, which must measure its slot after `Board`
      // moves a dropped card into it (measured: inside the commit, the landing flew 190px wide).
      relayoutFrame.current();
      relayoutFrame.current = nextFrame(() => relayout(match));
    });
    observer.observe(root);
    questions.current = { observer, sheets: new Set() };
    return () => {
      relayoutFrame.current();
      observer.disconnect();
      questions.current = null;
    };
  }, [match]);
  useLayoutEffect(() => {
    const q = questions.current;
    const root = rootRef.current;
    if (q === null || root === null) return;
    // A band drawn anew (the board mounted again) hangs from the last edge measured, as the old one did.
    if (questionTop.current !== null) hangBand(root, questionTop.current);
    for (const el of q.sheets) {
      if (el.isConnected) continue;
      q.observer.unobserve(el);
      q.sheets.delete(el);
    }
    for (const el of root.querySelectorAll(QUESTION_SELECTOR)) {
      if (q.sheets.has(el)) continue;
      q.sheets.add(el);
      q.observer.observe(el);
    }
  });
}

/** Hang the stack's band from `value` (`--question-top`, `board.css`); false when it already hangs there, or there is no band. */
function hangBand(root: HTMLElement, value: string): boolean {
  const band = root.querySelector<HTMLElement>('.board__mid');
  if (band === null || band.style.getPropertyValue('--question-top') === value) return false;
  band.style.setProperty('--question-top', value);
  return true;
}
