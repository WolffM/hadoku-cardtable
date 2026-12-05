/*
 * Client telemetry for a played card's two hand-overs, on BOTH screens: the
 * stand-in giving way to the stack card (`handover`), and to the card in its
 * row (`landing`). What the operator sees as jitter is a fact of the painted
 * frame — how far the stand-in actually was from where its replacement is
 * drawn, how far into its glide, and whether two copies of the card were up
 * at once — so those are measured off the DOM at the moment it happens, never
 * reconstructed from the release point.
 *
 * Sent through the seat's existing client-event path (`@hadoku/shared`'s
 * `telemetry.ts`, `match-reports.ts`'s `reportClient`): flat scalars, a bounded field
 * set, one event per hand-over.
 */
import { perFrame } from '@hadoku/ui-shell/motion';
import { GLIDE_MS } from '../motion.ts';
import type { Point } from './gestures/types.ts';

export type ReportKind = 'landing' | 'handover' | 'stand-in' | 'park' | 'info';
export type Report = (kind: ReportKind, data: Record<string, string | number | boolean>) => void;

export interface HandoverFacts {
  /** `caster`: the screen that played the card; `receiver`: the other seat's. */
  readonly screen: 'caster' | 'receiver';
  readonly card: number | null;
  /** `stack` (to the placed stack card), `flight`, `swap` (in place), or why nothing travelled. */
  readonly how: string;
  /** The stand-in's centre as drawn right now; null when there is none. */
  readonly from: Point | null;
  /** The replacement's centre as drawn — or the replacement itself, measured on the frame the report is taken (a stack card drawn this instant has no box yet). */
  readonly to: Point | Element | null;
  /** `Date.now()` when the stand-in began its glide into the gap; null when it never glided. */
  readonly glideStartedAt: number | null;
  /**
   * `Date.now()` when that glide's own transition finished (`afterGlide`); null while it still runs.
   * Absent where nothing watches the glide's end, and then `glideDone` falls back to its length.
   */
  readonly glideEndedAt?: number | null;
  /** `Date.now()` of the release — on the receiver, when the release reached this screen. */
  readonly releasedAt: number | null;
  /** `Date.now()` when Forge's frame put the spell on the stack, as this screen saw it. */
  readonly stackFrameAt: number | null;
  readonly motion: boolean;
  /** A landing's shrink into its slot, in px of width (`gestures/cast.ts`'s `Landing`); absent for anything that did not travel there. */
  readonly shrink?: number;
}

/** The centre of `el` as drawn this frame, or null when it has no box. */
export function drawnCentreOf(el: Element | null | undefined): Point | null {
  if (el === null || el === undefined || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
}

function shown(el: Element): boolean {
  if (!el.isConnected || el.hasAttribute('data-placed-pending')) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.opacity !== '0' && style.display !== 'none';
}

/**
 * The card a receiver's stand-in or travelling copy (`presence.ts`) is, set the moment that card
 * is public to this screen: a placement names it, a spell's id names it at its hand-over. A back
 * without it is a card nobody here may know yet — never the card a hand-over is reporting on.
 */
export const PRESENCE_CARD_ATTR = 'data-presence-card';

/**
 * Which copies of `card` are drawn and visible right now, one name each: its own element in a
 * zone (`zone:<zone>`), its placed stack card (`placed`), the caster's stand-in (`ghost`), and
 * the receiver's back or travelling copy of THIS card (`back`, `handoff`, by
 * {@link PRESENCE_CARD_ATTR}). Both seats may have a play in flight at once, and one seat two in
 * quick succession: another card's back or flight is not this card drawn twice.
 */
export function drawnCopies(root: ParentNode, card: number): string[] {
  const at = (el: Element): string => {
    const c = drawnCentreOf(el);
    return c === null ? '' : `@${Math.round(c.x)},${Math.round(c.y)}`;
  };
  const named = (selector: string, name: (el: Element) => string): string[] => [...root.querySelectorAll(selector)].filter(shown).map(name);
  return [
    ...named(`[data-zone] [data-board-card="${card}"]`, (el) => `zone:${el.closest('[data-zone]')?.getAttribute('data-zone') ?? ''}`),
    ...named(`[data-placed-card="${card}"]`, (el) => (el.hasAttribute('data-placed-leaving') ? LEAVING : 'placed')),
    ...named(`[data-cast-ghost="${card}"]`, () => 'ghost'),
    ...named(`.presence__back[data-waiting][${PRESENCE_CARD_ATTR}="${card}"]`, (el) => `back${at(el)}`),
    ...named(`.presence__handoff[${PRESENCE_CARD_ATTR}="${card}"]`, (el) => `handoff${at(el)}`),
  ];
}

/**
 * A resolved spell's stack card fading out (`placed.ts`'s `data-placed-leaving`) while the card is
 * already in its new zone: the designed 250 ms exit, not a copy left behind. A spell that resolves
 * before its stand-in finishes gliding (a Fireball for X=0, nobody holding priority) is handed over
 * to a stack card already leaving, so it is listed in `copies` and never makes the hand-over
 * `doubled`.
 */
const LEAVING = 'placed:leaving';

/** How many copies of `card` are drawn and visible right now (`drawnCopies`). */
export function visibleCopies(root: ParentNode, card: number): number {
  return drawnCopies(root, card).length;
}

/** The event's fields: flat, rounded, and only the ones known (a null is left out). */
export function handoverData(f: HandoverFacts & { readonly to: Point | null }, copies: readonly string[], now = Date.now()): Record<string, string | number | boolean> {
  const doubled = copies.filter((c) => c !== LEAVING).length > 1;
  const data: Record<string, string | number | boolean> = { screen: f.screen, how: f.how, motion: f.motion, doubled };
  if (copies.length > 1) data.copies = copies.join(',').slice(0, 80);
  if (f.card !== null) data.card = f.card;
  if (f.from !== null) {
    data.fromX = Math.round(f.from.x);
    data.fromY = Math.round(f.from.y);
  }
  if (f.to !== null) {
    data.toX = Math.round(f.to.x);
    data.toY = Math.round(f.to.y);
  }
  if (f.from !== null && f.to !== null) data.dist = Math.round(Math.hypot(f.to.x - f.from.x, f.to.y - f.from.y));
  if (f.shrink !== undefined) data.shrink = Math.round(f.shrink);
  if (f.glideStartedAt !== null) {
    data.glideMs = now - f.glideStartedAt;
    // The transition's own end, when it is known: its clock starts at the frame's time, a few ms
    // before the `Date.now()` that set it, so a finished glide can read 299 ms (run 42510686359).
    data.glideDone = f.glideEndedAt === undefined ? now - f.glideStartedAt >= GLIDE_MS : f.glideEndedAt !== null;
  }
  if (f.releasedAt !== null) data.msSinceRelease = now - f.releasedAt;
  if (f.stackFrameAt !== null) data.msSinceStackFrame = now - f.stackFrameAt;
  return data;
}

/**
 * Report one hand-over. The facts are taken now, at the hand-over itself; whether two copies
 * were up at once is read on the next animation frame — the DOM that frame paints — so a copy
 * the swap leaves behind for a frame is counted.
 */
export function reportHandover(report: Report | undefined, kind: ReportKind, root: ParentNode, facts: HandoverFacts): void {
  if (report === undefined) return;
  const now = Date.now();
  perFrame(() => {
    const copies = facts.card === null ? [] : drawnCopies(root, facts.card);
    const to = facts.to instanceof Element ? drawnCentreOf(facts.to) : facts.to;
    return () => report(kind, handoverData({ ...facts, to }, copies, now));
  }).soon();
}
