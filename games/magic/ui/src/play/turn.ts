/**
 * A card's quarter turn (tapped, or attacking without vigilance), on the compositor.
 *
 * `card-badges.css` draws the two places a card rests in — upright, and turned in its landscape box —
 * and nothing between them. The box snaps to its new shape the moment a card turns; what eases is the
 * card DRAWN in it: its art turns a quarter about the face's middle, scaled at each angle to the face's
 * width or the box's height, whichever binds, and everything laid on it (the protection layer, the
 * face's rings, the badges along its edges, a flyer's shadow under it) follows the art's drawn edges.
 *
 * Every one of those is a `transform`, started here as the card's state changes, so a turn costs the
 * main thread nothing per frame: no style is recomputed and nothing is laid out while it runs. It was
 * an animated custom property, which recomputed every part of every turning card's style and laid out
 * its badges again on every frame — the declare-attackers "All" lag, twelve cards turning at once.
 *
 * Mutations are read before the page is drawn again (a mutation's callback runs first), so the frame
 * that first draws a card's new box draws its art at the old angle, as before. A card mounted turned,
 * or upright, rests: only a card that changes turns.
 */

import { animate, animationsOf, prefersReducedMotion } from '@hadoku/ui-shell/motion';

/** The card scan's own width and height: every board card is drawn from it. */
const SCAN_W = 488;
const SCAN_H = 680;

/** How long a quarter turn takes, and its easing (`styles.css`'s `--ease-house`). */
export const TURN_MS = 220;
const EASING = 'cubic-bezier(0.3, 0.7, 0.3, 1)';
/** Every animation of a turn carries this `id`, so a page can find a card's turn (`li.getAnimations({ subtree: true })`). */
export const TURN_ID = 'card-turn';
/**
 * The angles a turn is sampled at. Its scale is not linear in its angle, and between two keyframes the browser
 * eases a `scale()` linearly, so the path is sampled, closest near upright, where the scale changes fastest: at
 * these 49, a 140px card's art strays at most 0.06px from the true path, a badge 0.01px (sixteen even steps: 0.66px).
 */
const GRID = Array.from({ length: 49 }, (_, i) => 90 * (i / 48) ** 1.5);

/** The angles from `from` to `to`, both ends and the grid's between, in the turn's order. */
export function anglesOf(from: number, to: number): number[] {
  const [lo, hi] = from < to ? [from, to] : [to, from];
  const between = GRID.filter((deg) => deg > lo && deg < hi);
  return from < to ? [from, ...between, to] : [from, ...between.reverse(), to];
}

/** Turned, as `card-badges.css` draws it: the same selector. */
export const TURNED = ':is([data-tapped]:not([data-untapped-pending]), [data-tapped-pending], [data-attacking]:not([data-vigilant]), [data-attacking-pending]:not([data-vigilant]))';
/** A land on a phone's back lane tilts instead, and snaps (`portrait.css`). */
const TILTS = ":root[data-layout='portrait'] [data-testid$='-lands'] > .board-card";
/** What a card's state is drawn from. */
const STATE_ATTRS = ['data-tapped', 'data-untapped-pending', 'data-tapped-pending', 'data-attacking', 'data-attacking-pending', 'data-vigilant'];

/** The drawn card's height over the face's width at `deg`: the scan turned `deg`, fitted to the face's width. */
export function drawnTall(deg: number): number {
  const t = (deg * Math.PI) / 180;
  return (SCAN_H * Math.cos(t) + SCAN_W * Math.sin(t)) / (SCAN_W * Math.cos(t) + SCAN_H * Math.sin(t));
}

/** The art's own scale at `deg`: the scan's width over its turned bounding width. */
export function drawnScale(deg: number): number {
  const t = (deg * Math.PI) / 180;
  return SCAN_W / (SCAN_W * Math.cos(t) + SCAN_H * Math.sin(t));
}

/** The box's height over the face's width, resting turned or upright. */
const boxTall = (turned: boolean): number => (turned ? SCAN_W / SCAN_H : SCAN_H / SCAN_W);

/**
 * How far the drawn card's top lies below the box's, in face widths, at `deg` in a box resting
 * `turned`: half the difference of their heights, both centred on the face. Zero at rest.
 */
export function drawnInset(deg: number, turned: boolean): number {
  return (boxTall(turned) - drawnTall(deg)) / 2;
}

/** The type pill's centre down the drawn card, as a share of its height: on the type bar upright, high and clear of the P/T turned. */
export const pillShare = (deg: number): number => 0.585 - 0.235 * Math.sin((deg * Math.PI) / 180);

/** One part's transform at an angle: `face` is the face's width in px. */
type Part = { readonly el: Element; readonly pseudo?: string; readonly at: (deg: number, face: number) => string };

const px = (n: number): string => `${Math.round(n * 1000) / 1000}px`;

/** Everything of `li` that moves with its turn, ending `turned`. Each `at` returns the full `transform`, its resting parts with it. */
function partsOf(li: Element, turned: boolean): Part[] {
  const parts: Part[] = [];
  const face = li.querySelector(':scope > .board-card__face');
  const art = face?.querySelector(':scope > .card');
  // The art: laid out portrait at the landscape box's height when turned, centred, then drawn back to it (`card-badges.css`).
  if (art) parts.push({ el: art, at: (deg) => (turned ? `translate(-50%, -50%) rotate(${deg}deg) scale(${drawnScale(deg) * (SCAN_H / SCAN_W)})` : `rotate(${deg}deg) scale(${drawnScale(deg)})`) });
  // What is drawn on the art, laid in the art's box: its turn, without the centring.
  const onArt = (deg: number) => `rotate(${deg}deg) scale(${drawnScale(deg) * (turned ? SCAN_H / SCAN_W : 1)})`;
  const protection = face?.querySelector(':scope > .board-card__protection');
  if (protection) parts.push({ el: protection, at: onArt });
  if (face) {
    parts.push({ el: face, pseudo: '::before', at: onArt });
    // The face's `::after` is the shimmer, which lies on the art, or a flyer's shadow, which lies under its bottom edge.
    if (li.hasAttribute('data-shimmer')) parts.push({ el: face, pseudo: '::after', at: onArt });
    else if (li.hasAttribute('data-flying')) parts.push({ el: face, pseudo: '::after', at: (deg, w) => `translateY(${px(-drawnInset(deg, turned) * w)})` });
  }
  // The badges, each held on the drawn card's edge it is anchored to.
  for (const badge of li.querySelectorAll(':scope > :is(.board-card__marks, .board-card__picked)')) parts.push({ el: badge, at: (deg, w) => `translateY(${px(drawnInset(deg, turned) * w)})` });
  for (const badge of li.querySelectorAll(':scope > :is(.board-card__counters, .board-card__tags, .board-card__pt)')) parts.push({ el: badge, at: (deg, w) => `translateY(${px(-drawnInset(deg, turned) * w)})` });
  for (const badge of li.querySelectorAll(':scope > .board-card__relations')) parts.push({ el: badge, at: (deg, w) => `translateX(-50%) translateY(${px(-drawnInset(deg, turned) * w)})` });
  // The pill rests at its share of the box; on the way, at its share of the drawn card.
  for (const pill of li.querySelectorAll(':scope > .board-card__type-pill')) {
    const rest = pillShare(turned ? 90 : 0) * boxTall(turned);
    parts.push({ el: pill, at: (deg, w) => `translateY(${px((drawnInset(deg, turned) + pillShare(deg) * drawnTall(deg) - rest) * w)}) translateY(-50%)` });
  }
  return parts;
}

type Turning = { readonly from: number; readonly to: number; readonly animations: Animation[] };

/** The angle a turn has reached: its eased progress between its two ends. */
function angleOf(turning: Turning): number {
  const progress = turning.animations[0]?.effect?.getComputedTiming().progress;
  return progress == null ? turning.to : turning.from + (turning.to - turning.from) * progress;
}

/** Ease every card in `root` through its quarter turn as its state changes. Returns the uninstall. */
export function installTurns(root: HTMLElement): () => void {
  const state = new WeakMap<Element, boolean>();
  const turning = new WeakMap<Element, Turning>();
  const note = (li: Element) => state.set(li, li.matches(TURNED));
  for (const li of root.querySelectorAll('.board-card')) note(li);

  const turn = (li: Element, turned: boolean) => {
    const was = turning.get(li);
    const from = was === undefined ? (turned ? 0 : 90) : angleOf(was);
    for (const a of was?.animations ?? []) a.cancel();
    turning.delete(li);
    const to = turned ? 90 : 0;
    if (prefersReducedMotion() || li.matches(TILTS) || from === to) return;
    const face = li.querySelector<HTMLElement>(':scope > .board-card__face')?.offsetWidth ?? 0;
    const duration = (TURN_MS * Math.abs(to - from)) / 90;
    const animations = partsOf(li, turned).flatMap((part) => {
      const frames: Keyframe[] = anglesOf(from, to).map((deg) => ({ offset: (deg - from) / (to - from), transform: part.at(deg, face) }));
      return animationsOf(animate(part.el, frames, { id: TURN_ID, duration, easing: EASING, ...(part.pseudo === undefined ? {} : { pseudoElement: part.pseudo }) }));
    });
    // Timed from the state change, as a transition is: left to start on its own, an animation
    // waits for the compositor and holds its first frame through a busy frame or several.
    // (None without Web Animations, and then no timeline either.)
    if (animations.length > 0) {
      const start = document.timeline.currentTime;
      for (const animation of animations) animation.startTime = start;
    }
    const entry = { from, to, animations };
    turning.set(li, entry);
    void animations[0]?.finished.then(
      () => turning.get(li) === entry && turning.delete(li),
      () => undefined,
    );
  };

  const observer = new MutationObserver((records) => {
    const changed = new Set<Element>();
    for (const r of records) {
      if (r.type === 'attributes') {
        if (r.target instanceof Element && r.target.classList.contains('board-card')) changed.add(r.target);
        continue;
      }
      for (const node of r.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.classList.contains('board-card')) note(node);
        for (const li of node.querySelectorAll('.board-card')) note(li);
      }
    }
    for (const li of changed) {
      const turned = li.matches(TURNED);
      const before = state.get(li);
      state.set(li, turned);
      if (before !== undefined && before !== turned) turn(li, turned);
    }
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: STATE_ATTRS });
  return () => observer.disconnect();
}
