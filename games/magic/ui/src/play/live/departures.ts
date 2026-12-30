/*
 * A permanent leaving the battlefield is drawn leaving — never just gone from its row. A sweeper that
 * sends every creature to the graveyard at once is seen played, and then each card is seen destroyed;
 * that is the default for every card with no motion of its own.
 *
 * ## How a departure is drawn
 *
 * Forge moves the card in one frame: it is in a graveyard (or exile, or a hand) in the next view and
 * React has already dropped it from its row. So:
 *
 *  1. `Board.tsx` keeps the card's place — its row draws a gap where it was
 *     (`[data-leaving-gap="<id>"]`), so nothing beside it slides in yet (`departuresOf` says which
 *     cards left, the same diff on every screen);
 *  2. this module stands a copy of the card as it was last drawn (its element from the commit
 *     before) over that gap, in the board's overlay — never a transform on a card in a row
 *     (table-fit, `board-motion-needs-table-fit`);
 *  3. at its beat (`live/numbers.ts` says when: after the hit that killed it lands, else as the
 *     resolution's effects start) it plays its exit motion, then goes, and the gap closes
 *     (`DeparturesHost.onDone`).
 *
 * ## One exit motion today; more to come
 *
 * Different deaths will get different animations, so a new one plugs in without touching the rest. An exit
 * motion is a name in {@link EXIT_MOTIONS} — its length and how many copies of the card it cuts the card into, here — and keyframes in `departures.css`
 * under `[data-exit="<name>"][data-exit-go]`. {@link exitMotionFor} is the one place a departure's
 * motion is chosen; it sees the card and where it went, so a motion per destination, per card type or
 * per card is a line there, and a new animation is an entry in the table plus its keyframe. Nothing
 * else in this module or in `Board.tsx` knows any motion's name.
 *
 * ## A motion that travels
 *
 * A motion with `travels` in its entry is drawn going somewhere: its stand-in is given the way to its
 * destination as `--to-x`/`--to-y` (from its centre to the destination's) and `--to-scale` (the
 * destination's width over its own), and its keyframes end there. The destination's own element is
 * hidden (`[data-departure-landing]`) until the stand-in reaches it, so the card is drawn once. Two travel:
 *
 *  - back to a hand (`return`): the card lifts off its row and flies into its owner's hand — to its own
 *    card in a hand this screen sees, else onto that hand's newest back;
 *  - into a library (`tuck`: Condemn, Chaos Warp, Oblation): it lifts off its row and sinks into that
 *    library's count mark (`board-dom.ts`'s `zoneBoxOf`), the way every card into a library goes
 *    (`pile-flights.ts`'s `into-library`). The mark is never hidden: it is a count, not a card.
 *
 * Face up all the way, into either: it was on the battlefield for everyone to see, so flipping it over
 * on the way would hide nothing.
 *
 * Reduced motion: no stand-in; the gap closes at the card's beat.
 */

import type { ManaColor } from '@hadoku/shared';

import type { BoardCard, BoardView, DeathCause } from '../board-view.ts';
import { seedOf } from '@hadoku/ui-shell/effects';
import './bolt-colours.css';
import './departures.css';
import { centre, claimParticles, everyFrame, markTempo, particleShare, prefersReducedMotion, shared, Stage, timerSet } from '@hadoku/ui-shell/motion';
import { overlayOf, zoneBoxOf } from './board-dom.ts';
import { cardPlaces, type CardPlace } from './card-zones.ts';

/** An overlay stand-in over `at` (client box) relative to the overlay's `box`; `card`: a copy sizes by `--card-w`, which the overlay is outside of. */
export function placeOver(el: HTMLElement, at: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }, box: { readonly left: number; readonly top: number }, { sized = false, card = false } = {}): void {
  el.style.left = `${at.left - box.left}px`;
  el.style.top = `${at.top - box.top}px`;
  el.style.width = `${at.width}px`;
  if (sized) el.style.height = `${at.height}px`;
  if (card) el.style.setProperty('--card-w', `${at.width}px`);
}

/**
 * Why a permanent died. Forge's `GameEventCardDied` says it (`DeathCause`, folded here); before a Forge
 * that does, `numbers.ts` marks only `damage` — a hit it drew killed it — and nothing for the rest.
 */
export type DepartureCause = 'damage' | 'destroyed' | 'sacrificed' | 'zero-toughness' | 'state-rule';

/** Forge's cause, as a departure's. */
export function departureCause(cause: DeathCause): DepartureCause {
  switch (cause) {
    case 'LETHAL_DAMAGE':
    case 'DEATHTOUCH':
      return 'damage';
    case 'DESTROYED':
      return 'destroyed';
    case 'SACRIFICED':
      return 'sacrificed';
    case 'ZERO_TOUGHNESS':
      return 'zero-toughness';
    case 'STATE_RULE':
      return 'state-rule';
  }
}

/** Where a permanent went when it left the battlefield; `gone` for nowhere this seat is shown (a token ceasing to exist). */
export type ExitDestination = 'graveyard' | 'exile' | 'hand' | 'library' | 'gone';

export interface Departure {
  readonly cardId: number;
  /** The battlefield it left: the player whose row keeps its place. */
  readonly playerId: number;
  readonly to: ExitDestination;
  /** Whose zone it went to (a graveyard is its owner's); the battlefield's player when it went nowhere shown. */
  readonly toPlayerId: number;
  /** The card as it was last drawn on that battlefield. */
  readonly card: BoardCard;
  /** Its index in that battlefield's list, so an unarranged row keeps it where it was. */
  readonly index: number;
  /** Why it died, when it went to a graveyard: Forge's word (`BoardView.deathCauses`), else `numbers.ts`'s reading of the hits. */
  readonly cause?: DepartureCause;
  /** The first colour of what moved it — the resolving spell or ability's card — for a motion drawn in it (`data-colour`); absent for none. */
  readonly hue?: ManaColor;
}

/**
 * Every exit motion, by name: how long it plays, and how many copies of the card it is drawn with
 * (each `.board-departure__piece`, numbered `data-piece="1"`…); `travels`, it goes to its destination (see "A motion that travels"); `specks`, how many
 * motes it sheds (`.board-departure__speck`, each placed by `--x`/`--y` across the card, sent off by
 * `--dx`/`--dy`, `--size` across, and starting at `--at`, a share of the motion). The CSS for each is
 * `.board-departure[data-exit="<name>"][data-exit-go]` in `departures.css`.
 */
export const EXIT_MOTIONS = {
  /** Died some other way — sacrificed, no toughness left: a shudder, then it crumples away. */
  crumple: { ms: 400, pieces: 1 },
  /**
   * Killed by damage: it cracks, then crumbles to dust. Cracks run out from a point near its middle
   * (`shards`), then the pieces they cut part, turn and fall, and dust drifts down.
   */
  shatter: { ms: 950, pieces: 7, shards: true, specks: 34 },
  /**
   * Destroyed: a slash crosses it and it falls apart in two halves that drift off and fade.
   */
  slice: { ms: 620, pieces: 2 },
  /** Back to a hand: it lifts off its row and flies, face up, to its own card there or the hand's newest back. */
  return: { ms: 760, pieces: 1, travels: true },
  /** Into a library: it lifts off its row and flies into the library's count mark, sinking into it as it arrives. */
  tuck: { ms: 700, pieces: 1, travels: true },
  /**
   * Exiled: it dissolves, coloured by what exiled it. An edge crosses it from one corner to the other, eating it away with a ragged border that
   * glows in the colour of what exiled it, and it sheds motes of that colour as the edge passes. Two
   * copies: the card, and the crumbs trailing behind the edge in a second, coarser grain, so the two
   * grains together read as crumbling rather than as a pattern.
   */
  dissolve: { ms: 1600, pieces: 2, specks: 46 },
} as const satisfies Record<string, { readonly ms: number; readonly pieces: number; readonly travels?: true; readonly specks?: number; readonly shards?: true }>;

const shattered = (motion: ExitMotion): boolean => 'shards' in EXIT_MOTIONS[motion];

/** The share of a shatter in which the cracks run and nothing has moved yet. */
const CRACK_SHARE = 0.3;

const pct = (v: number): string => `${v.toFixed(1)}%`;

/** Where a ray from `c` (in %) at `angle` leaves the card's box, 0–100 on each axis. */
function edgeOf(c: { x: number; y: number }, angle: number): { x: number; y: number } {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const ts = [dx > 0 ? (100 - c.x) / dx : dx < 0 ? -c.x / dx : Infinity, dy > 0 ? (100 - c.y) / dy : dy < 0 ? -c.y / dy : Infinity];
  const t = Math.min(...ts);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/**
 * How a card killed by damage breaks: `count` cracks from a point near its middle out to its edges,
 * each with a kink, cutting it into `count` pieces. `clips` are the pieces as `clip-path` polygons
 * (in %), `cracks` the lines as SVG polyline points (in a 100×100 box), and `parts` how each piece
 * falls away: off its centre, down, turning, a beat after the others. Seeded by the card.
 */
export function shards(cardId: number, count: number): { clips: string[]; cracks: string[]; parts: { dx: number; dy: number; rot: number; lag: number }[] } {
  const r = (k: string): number => seedOf(`${cardId}:shard:${k}`);
  const c = { x: 38 + 24 * r('cx'), y: 34 + 28 * r('cy') };
  const step = (Math.PI * 2) / count;
  const angles = Array.from({ length: count }, (_, i) => r('a0') * Math.PI * 2 + i * step + (r(`j${i}`) - 0.5) * step * 0.5);
  const rays = angles.map((a, i) => {
    const p = edgeOf(c, a);
    const kink = (r(`k${i}`) - 0.5) * 9;
    const m = { x: (c.x + p.x) / 2 - Math.sin(a) * kink, y: (c.y + p.y) / 2 + Math.cos(a) * kink };
    return { a, p, m };
  });
  const corners = [
    { x: 100, y: 100 },
    { x: 0, y: 100 },
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ].map((p) => ({ p, a: Math.atan2(p.y - c.y, p.x - c.x) }));
  const norm = (a: number): number => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const clips = rays.map((ray, i) => {
    const next = rays[(i + 1) % count]!;
    const span = norm(next.a - ray.a);
    const between = corners.filter((k) => norm(k.a - ray.a) < span).sort((x, y) => norm(x.a - ray.a) - norm(y.a - ray.a));
    const pts = [c, ray.m, ray.p, ...between.map((k) => k.p), next.p, next.m];
    return `polygon(${pts.map((p) => `${pct(p.x)} ${pct(p.y)}`).join(', ')})`;
  });
  const cracks = rays.map((ray) => [c, ray.m, ray.p].map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
  const parts = rays.map((ray, i) => {
    const mid = norm(ray.a + norm(rays[(i + 1) % count]!.a - ray.a) / 2);
    const out = 6 + 12 * r(`o${i}`);
    return { dx: Math.cos(mid) * out, dy: Math.sin(mid) * out + 26 + 30 * r(`f${i}`), rot: (r(`r${i}`) - 0.5) * 50, lag: Math.round(70 * r(`l${i}`)) };
  });
  return { clips, cracks, parts };
}

const travels = (motion: ExitMotion): boolean => 'travels' in EXIT_MOTIONS[motion];
const specksOf = (motion: ExitMotion): number => {
  const entry = EXIT_MOTIONS[motion];
  return 'specks' in entry ? entry.specks : 0;
};

/**
 * Where a dissolving card's edge is, as a share of the motion, when it passes a point a share `along`
 * of the way across the card from the corner it starts at: it crosses in the first two thirds, so the
 * last motes it sheds have time to drift.
 */
export const DISSOLVE_SWEEP = 0.7;

/**
 * The motes a card sheds: each at a point across it (`x`, `y`, shares of its width and height), sent off
 * by `dx`/`dy` (px), `size` px across, starting at `at` (a share of the motion). A dissolve's rise up and
 * away as its edge passes them; a shatter's are dust, falling once the cracks have run. Seeded by the
 * card, so a card always comes apart the same way.
 */
export function specks(cardId: number, count: number, motion: ExitMotion = 'dissolve'): { x: number; y: number; dx: number; dy: number; size: number; at: number }[] {
  return Array.from({ length: count }, (_, n) => {
    const r = (k: string): number => seedOf(`${cardId}:${n}:${k}`);
    const x = r('x');
    const y = r('y');
    if (shattered(motion)) return { x, y, dx: (r('dx') - 0.5) * 50, dy: 18 + r('dy') * 46, size: 1.5 + r('size') * 3, at: CRACK_SHARE + r('at') * 0.35 };
    // The edge goes from the bottom left corner to the top right one.
    const along = (x + (1 - y)) / 2;
    return { x, y, dx: 18 + r('dx') * 60, dy: -(28 + r('dy') * 70), size: 2 + r('size') * 4, at: along * DISSOLVE_SWEEP };
  });
}

/** How far behind the card's first corner a dissolve's edge starts, and how far past its last it ends: shares of the card's diagonal. */
const DISSOLVE_LEAD = 0.12;

/** The room a dissolving card's glow has beyond its top and right edges, px. */
const DISSOLVE_PAD = 10;

/**
 * Where a dissolving card's edge is, and how its window moves, for a card `width`×`height` px: everything
 * that moves in a dissolve moves on the compositor. Each copy of the card sits in a window
 * (`.board-departure__piece`) whose mask is drawn once: clear behind a line across the card's diagonal,
 * whole ahead of it, with the grain of a crumbling border just behind it. The window slides along the
 * diagonal (`translate`, `sweepX`/`sweepY`) while the card inside slides back by as much, so the card holds
 * still and the edge crosses it, from its bottom left corner to its top right, without the page restyling or
 * re-rasterising anything on any frame. The window reaches `margin` px past the card's left and bottom edges
 * (and `pad` past its top and right, for the glow), enough that it still covers every part of the card
 * the edge has not reached; `edge` is where the line starts in the window's own box, `DISSOLVE_LEAD` of the
 * diagonal before the card's first corner, and `travel` how far it goes, to as far past the last.
 */
export function dissolveSweep(width: number, height: number): { angle: number; edge: number; diag: number; margin: number; pad: number; travel: number; sweepX: number; sweepY: number } {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const diag = Math.hypot(w, h);
  const share = (a: number, b: number): number => (a * a) / (a * a + b * b);
  // The last points the edge reaches on the card's left side (its top left corner) and bottom (its bottom
  // right) are the ones the window's near edges must still hold: from the start, the window moves
  // `(share + lead)` of the card's width left and of its height down before the edge gets there.
  const margin = Math.ceil(Math.max(w * (share(h, w) + DISSOLVE_LEAD), h * (share(w, h) + DISSOLVE_LEAD))) + 1;
  const travel = diag * (1 + 2 * DISSOLVE_LEAD);
  return {
    angle: (Math.atan2(w, h) * 180) / Math.PI,
    edge: (margin * (w + h)) / diag - DISSOLVE_LEAD * diag,
    diag,
    margin,
    pad: DISSOLVE_PAD,
    travel,
    sweepX: (travel * w) / diag,
    sweepY: (-travel * h) / diag,
  };
}

export type ExitMotion = keyof typeof EXIT_MOTIONS;

/**
 * Which exit motion a departure plays — the one place it is chosen. To a graveyard (or gone): killed by
 * damage, it cracks and crumbles; destroyed, it is sliced; any other death crumples. With no cause at
 * all (a Forge from before `GameEventCardDied`), a death no hit explains is taken for destroyed.
 */
export function exitMotionFor(departure: Departure): ExitMotion {
  if (departure.to === 'hand') return 'return';
  if (departure.to === 'library') return 'tuck';
  if (departure.to === 'exile') return 'dissolve';
  if (departure.cause === 'damage') return 'shatter';
  return departure.cause === undefined || departure.cause === 'destroyed' ? 'slice' : 'crumple';
}

/** How long a departure stays drawn once its beat starts. */
export function exitMs(departure: Departure): number {
  return EXIT_MOTIONS[exitMotionFor(departure)].ms;
}

/** Where a card that left a battlefield went, by where `next` has it (`card-zones.ts`): a command zone or the stack is nowhere a motion goes. */
function destinationOf(place: CardPlace | undefined): { to: ExitDestination | 'battlefield'; playerId: number | null } {
  if (place === undefined || place.zone === 'stack' || place.zone === 'command') return { to: 'gone', playerId: null };
  return { to: place.zone, playerId: place.playerId };
}

/**
 * The permanents on a battlefield in `prev` that are on none in `next`. A permanent that changed
 * control is still on a battlefield, and stays out of it. Pure, so both screens draw the same
 * departures from the same two views.
 *
 * A card found in no zone of `next` went to a hand this screen does not see into when a hidden hand
 * grew by more than it shows — one card per card it grew by, the hand of the battlefield it left
 * first — and otherwise nowhere shown (`gone`).
 *
 * Each one's `index` is its place in its battlefield as drawn: `prev`'s list with `stillLeaving` — the
 * departures of earlier views whose places are still kept — put back ({@link withLeaving}). Forge sends a
 * wipe as more than one view (measured, Blasphemous Act: the resolution and five deaths, then the other
 * six 30–80 ms later), and an index into `prev`'s own list put the later ones' gaps where the earlier
 * ones' cards stood, so their stand-ins were drawn over those: two creatures vanished at once, and one
 * reappeared underneath the ones that had just died.
 */
export function departuresOf(prev: BoardView | null, next: BoardView, stillLeaving: readonly Departure[] = []): Departure[] {
  if (prev === null) return [];
  const out: Departure[] = [];
  const grown = new Map<number, number>();
  for (const player of next.players) {
    const was = prev.players.find((p) => p.id === player.id);
    if (player.hand === null && was !== undefined && player.handCount > was.handCount) grown.set(player.id, player.handCount - was.handCount);
  }
  const intoHidden = (from: number): number | null => {
    const id = (grown.get(from) ?? 0) > 0 ? from : ([...grown].find(([, n]) => n > 0)?.[0] ?? null);
    if (id !== null) grown.set(id, grown.get(id)! - 1);
    return id;
  };
  // Read only once a card is missing from every battlefield: most views move nothing off one.
  const onBattlefield = new Set(next.players.flatMap((p) => p.battlefield.map((c) => c.id)));
  let places: Map<number, CardPlace> | null = null;
  for (const player of prev.players) {
    const drawn = withLeaving(player.battlefield, stillLeaving.filter((d) => d.playerId === player.id));
    for (const card of player.battlefield) {
      if (onBattlefield.has(card.id)) continue;
      places ??= cardPlaces(next);
      const { to, playerId } = destinationOf(places.get(card.id));
      if (to === 'battlefield') continue;
      const base = { cardId: card.id, playerId: player.id, card, index: drawn.findIndex((c) => c.id === card.id) };
      const hiddenHand = to === 'gone' ? intoHidden(player.id) : null;
      if (hiddenHand !== null) out.push({ ...base, to: 'hand', toPlayerId: hiddenHand });
      else out.push({ ...base, to, toPlayerId: playerId ?? player.id });
    }
  }
  return out;
}

/**
 * A battlefield's cards with the ones still drawn leaving put back where they were — each at its
 * `index`, and holding nothing: whatever was attached to it is a permanent of its own now. Put back
 * lowest index first, every index being a place in the one list they were all drawn in, so the list
 * comes back as it was drawn.
 */
export function withLeaving(cards: readonly BoardCard[], leaving: readonly Departure[]): readonly BoardCard[] {
  if (leaving.length === 0) return cards;
  const out = [...cards];
  for (const d of [...leaving].sort((a, b) => a.index - b.index)) {
    if (out.some((c) => c.id === d.cardId)) continue;
    out.splice(Math.min(d.index, out.length), 0, { ...d.card, attachedCardIds: [] });
  }
  return out;
}

/** The departures still leaving once `gone`'s place has closed: each after it on its battlefield one place nearer the front. */
export function closeUp<T extends Departure>(rest: readonly T[], gone: Departure): T[] {
  return rest.map((d) => (d.playerId === gone.playerId && d.index > gone.index ? { ...d, index: d.index - 1 } : d));
}

/* ── the DOM ─────────────────────────────────────────────────────────── */

/** The attribute on the gap `Board.tsx` keeps where a departing card was. */
export const LEAVING_GAP_ATTR = 'data-leaving-gap';

/** On the copy drawn leaving: the departed card's id, so a hit in flight can aim at it. */
export const DEPARTURE_ATTR = 'data-departure';

/** How long a departure may keep its place at most, should its beat never come: one this module has a beat for keeps it until then (`holds`). */
export const DEPARTURE_MAX_MS = 4000;

export interface DeparturesHost {
  /** The card's exit is over (or there was none to draw): its row may close up. */
  onDone(cardId: number): void;
  /**
   * Told once per commit that drew departures how the board held still — a sweeper's cards once drifted
   * down as it started resolving, which the demo board never showed: `copyDx`/`copyDy`, the most a copy sits off the card it stands in for; `rowShift`, the most
   * any card still on a battlefield moved in that commit, and `rowShiftLater` 250 ms on, with the card
   * that moved most.
   */
  report?(data: Record<string, string | number | boolean>): void;
}

export interface DeparturesHandle {
  /** Remember which element draws each battlefield card now — the next commit's departures are copied from it. Reads no box. */
  snapshot(): void;
  /**
   * The commit being rendered draws departures: read where each card `snapshot` kept is drawn, before
   * React writes that commit, for its layout report. The one box read a departure costs; a commit with
   * none reads nothing.
   */
  capture(): void;
  /**
   * The gaps where a commit's departures' cards were: start each one's exit `delayMs` from now, played at its `tempo`
   * (`./tempo.ts`; 1 when not given). One call per commit, so every box is read before anything is drawn.
   */
  leave(batch: readonly { departure: Departure; delayMs: number; tempo?: number }[]): void;
  /**
   * The hit that killed `cardId` has landed: its exit starts now, if it has not yet. Its `delayMs` is when
   * that hit was due; the hit's own drawing runs on its own timers, which a busy page runs late, and a death
   * drawn before its blow reads as dying before it was hit.
   */
  strike(cardId: number): void;
  /** Whether `cardId`'s exit is still to come or still playing: its place is kept until `onDone`, however late its hit lands. */
  holds(cardId: number): boolean;
  dispose(): void;
}

/** On a destination's own element while a stand-in travels to it: hidden, so the card is drawn once. */
export const LANDING_ATTR = 'data-departure-landing';

/**
 * Where a travelling stand-in lands. Into a library: its count mark. Back to a hand: its own card there
 * when this screen sees it, else that hand's newest back not yet flown to, else the hand itself.
 */
function landingOf(canvas: HTMLElement, departure: Departure, taken: ReadonlySet<Element>): HTMLElement | null {
  if (departure.to === 'library') return zoneBoxOf(canvas, departure.toPlayerId, 'library');
  const own = canvas.querySelector<HTMLElement>(`[data-zone="hand"] [data-board-card="${departure.cardId}"]`);
  if (own !== null) return own;
  const hand = zoneBoxOf(canvas, departure.toPlayerId, 'hand');
  if (hand === null) return null;
  // The newest back no other card is flying to: two cards into one hand land on two backs.
  const backs = [...hand.querySelectorAll<HTMLElement>('.card-back')].filter((b) => !b.hasAttribute(LANDING_ATTR) && !taken.has(b));
  return backs.at(-1) ?? hand;
}

/** Shards one beat's shatters draw in all: two shatters' worth. Each is a whole copy of its card. */
const SHARD_BUDGET = 14;
/** A shatter never breaks into fewer than this: below it the motion stops reading as one. */
const MIN_SHARDS = 3;

/** Ids, test ids and every hook another lane finds a card by: a stand-in is no card of the board's. */
const STRIPPED = ['id', 'data-board-card', 'data-card-id', 'data-testid', 'data-arrange-card', 'data-selectable', 'tabindex'];

/** A copy of a card as it is drawn, for a stand-in: nothing finds it as one of the board's cards. */
export function copyOfCard(from: HTMLElement): HTMLElement {
  const copy = from.cloneNode(true) as HTMLElement;
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>('*')]) for (const attr of STRIPPED) el.removeAttribute(attr);
  return copy;
}

/**
 * A turned card is centred in its upright place by margins above and below (`card.css`), a share of
 * its container's width: read off the row card before the commit that takes it away (`capture`, then
 * `stepAt`), or off a copy where that cannot say. How far down they put it. A read: every card is read
 * before any is changed, so the page lays itself out once.
 */
function turnedStep(card: HTMLElement | undefined): number {
  return card === undefined ? 0 : Math.max(0, parseFloat(getComputedStyle(card).marginTop) || 0);
}

/** A row card's turned step, with its own width and its face's: the face is a pile's fan narrower. `face` is 0 without a face to read. */
interface Turn {
  readonly step: number;
  readonly width: number;
  readonly face: number;
}

function turnOf(card: HTMLElement): Turn {
  const step = turnedStep(card);
  if (step === 0) return { step, width: 0, face: 0 };
  const face = card.querySelector<HTMLElement>(':scope > .board-card__face');
  if (face === null) return { step, width: 0, face: 0 };
  return { step, width: Number.parseFloat(getComputedStyle(card).width), face: Number.parseFloat(getComputedStyle(face).width) };
}

/**
 * The step of a copy of `turn`'s card drawn `width` wide. The margins are a share of the face's width
 * (`card.css`), and a copy keeps the card's fan, so the share is the same: the row card's step, scaled
 * from its face to the copy's. Undefined where that cannot be worked out, and the copy is read instead.
 */
function stepAt(turn: Turn, width: number): number | undefined {
  if (turn.step === 0) return 0;
  const fan = turn.width - turn.face;
  return turn.face > 0 && width > fan ? (turn.step * (width - fan)) / turn.face : undefined;
}

/**
 * A stand-in placed at `top` over a turned card's upright place (a departure's kept gap) is made the
 * turned card's own box: its copies' margins dropped, itself moved down by `step`, so whatever it
 * draws is the card's shape, not an upright card's.
 */
function fitTurned(wrap: HTMLElement, copies: readonly HTMLElement[], top: number, step: number): void {
  if (step === 0) return;
  for (const copy of copies) copy.style.marginBlock = '0';
  wrap.style.top = `${top + step}px`;
}

export function installDepartures(canvas: HTMLElement, host: DeparturesHost): DeparturesHandle {
  /** Each battlefield card's element as of the last commit, by id. */
  let drawn = new Map<number, HTMLElement>();
  /** Each battlefield card's box before the commit that draws departures, by id (`capture`). */
  let boxes = new Map<number, DOMRect>();
  /** Each battlefield card's turn (`turnOf`) as of the same read, by id. */
  let turns = new Map<number, Turn>();
  /** This commit's departures, for its layout report: how many, and the most a stand-in was drawn off its card's own box. */
  let pending: { count: number; copyDx: number; copyDy: number } | null = null;
  const timers = timerSet();
  const standIns = new Set<HTMLElement>();
  /** The cards whose exit is scheduled and not yet over. */
  const held = new Set<number>();

  /** Each card's exit still to start: run at its beat, or sooner by `strike`, once. */
  const beats = new Map<number, () => void>();

  function beatOf(cardId: number, go: () => void, delayMs: number): void {
    beats.set(cardId, go);
    schedule(() => {
      if (beats.get(cardId) !== go) return;
      beats.delete(cardId);
      go();
    }, delayMs);
  }

  function done(cardId: number): void {
    held.delete(cardId);
    host.onDone(cardId);
  }

  const schedule = timers.after;

  const overlay = (): HTMLElement | null => overlayOf(canvas);

  /** The stand-in, built and placed, with no box read: `box` is the overlay's, read with every other box of the batch. */
  /** `count`: its pieces and specks, as the batch's share of the beat's particles (`@hadoku/ui-shell/motion`'s `particles.ts`) left them. */
  function standIn(departure: Departure, from: HTMLElement, at: DOMRect, root: HTMLElement, box: DOMRect, motion: ExitMotion, count: { pieces: number; specks: number }, tempo: number): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'board-departure';
    wrap.setAttribute('data-exit', motion);
    wrap.setAttribute('aria-hidden', 'true');
    placeOver(wrap, at, box, { card: true });
    const pieces = count.pieces;
    wrap.style.setProperty('--exit-ms', `${EXIT_MOTIONS[motion].ms}ms`);
    markTempo(wrap, tempo);
    if (departure.hue !== undefined) wrap.setAttribute('data-colour', departure.hue);
    const broken = shattered(motion) ? shards(departure.cardId, pieces) : null;
    if (motion === 'dissolve') {
      const g = dissolveSweep(at.width, at.height);
      wrap.style.setProperty('--dz-angle', `${g.angle.toFixed(2)}deg`);
      wrap.style.setProperty('--dz-edge', `${g.edge.toFixed(1)}px`);
      wrap.style.setProperty('--dz-diag', `${g.diag.toFixed(1)}px`);
      wrap.style.setProperty('--dz-margin', `${g.margin}px`);
      wrap.style.setProperty('--dz-pad', `${g.pad}px`);
      wrap.style.setProperty('--dz-sweep-x', `${g.sweepX.toFixed(1)}px`);
      wrap.style.setProperty('--dz-sweep-y', `${g.sweepY.toFixed(1)}px`);
    }
    for (let n = 1; n <= pieces; n++) {
      const copy = copyOfCard(from);
      const piece = document.createElement('div');
      piece.className = 'board-departure__piece';
      piece.setAttribute('data-piece', String(n));
      const part = broken?.parts[n - 1];
      if (broken !== null && part !== undefined) {
        piece.style.clipPath = broken.clips[n - 1]!;
        piece.style.setProperty('--dx', `${part.dx.toFixed(1)}px`);
        piece.style.setProperty('--dy', `${part.dy.toFixed(1)}px`);
        piece.style.setProperty('--rot', `${part.rot.toFixed(0)}deg`);
        piece.style.setProperty('--lag', `${part.lag}ms`);
      }
      if (motion === 'dissolve' && n === 1) {
        // Under the card, its glow; over it, its tint and the burning edge (`departures.css`).
        const glow = document.createElement('span');
        glow.className = 'board-departure__glow';
        const tint = document.createElement('span');
        tint.className = 'board-departure__tint';
        tint.append(document.createElement('i'));
        piece.append(glow, copy, tint);
      } else piece.append(copy);
      wrap.append(piece);
    }
    if (broken !== null) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'board-departure__cracks');
      svg.setAttribute('viewBox', '0 0 100 100');
      svg.setAttribute('preserveAspectRatio', 'none');
      for (const points of broken.cracks) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        line.setAttribute('points', points);
        line.setAttribute('pathLength', '1');
        svg.append(line);
      }
      wrap.append(svg);
    }
    for (const speck of specks(departure.cardId, count.specks, motion)) {
      const el = document.createElement('i');
      el.className = 'board-departure__speck';
      el.style.setProperty('--x', `${(speck.x * 100).toFixed(1)}%`);
      el.style.setProperty('--y', `${(speck.y * 100).toFixed(1)}%`);
      el.style.setProperty('--dx', `${speck.dx.toFixed(1)}px`);
      el.style.setProperty('--dy', `${speck.dy.toFixed(1)}px`);
      el.style.setProperty('--size', `${speck.size.toFixed(1)}px`);
      el.style.setProperty('--at', speck.at.toFixed(3));
      wrap.append(el);
    }
    root.append(wrap);
    return wrap;
  }

  /** The way from the stand-in to where it lands (`to`, the landing's box), written on it for its keyframes. */
  function aim(wrap: HTMLElement, at: DOMRect, to: DOMRect): void {
    wrap.style.setProperty('--to-x', `${centre(to).x - centre(at).x}px`);
    wrap.style.setProperty('--to-y', `${centre(to).y - centre(at).y}px`);
    wrap.style.setProperty('--to-scale', String(at.width > 0 && to.width > 0 ? Math.min(1.2, to.width / at.width) : 1));
  }

  return {
    snapshot() {
      const before = boxes;
      drawn = new Map();
      boxes = new Map();
      for (const el of canvas.querySelectorAll<HTMLElement>('[data-zone="battlefield"] [data-board-card]')) {
        const id = Number(el.getAttribute('data-board-card'));
        if (Number.isFinite(id) && !drawn.has(id)) drawn.set(id, el);
      }
      if (pending === null) return;
      const batch = pending;
      pending = null;
      const shift = (): { most: number; card: number } => {
        let most = 0;
        let card = -1;
        for (const [id, el] of drawn) {
          const was = before.get(id);
          if (was === undefined || !el.isConnected) continue;
          const now = el.getBoundingClientRect();
          const moved = Math.max(Math.abs(now.top - was.top), Math.abs(now.left - was.left));
          if (moved > most) {
            most = moved;
            card = id;
          }
        }
        return { most: Math.round(most), card };
      };
      // Read with the next frame's other reads, before it is painted: right after the commit it would lay the
      // page out again, after every write the board's own effects made since the departure's.
      everyFrame(() => {
        const atOnce = shift();
        schedule(() => {
          const later = shift();
          host.report?.({
            what: 'departure-layout',
            departures: batch.count,
            copyDx: Math.round(batch.copyDx),
            copyDy: Math.round(batch.copyDy),
            rowShift: atOnce.most,
            rowShiftCard: atOnce.card,
            rowShiftLater: later.most,
            rowShiftLaterCard: later.card,
          });
        }, 250);
        return null;
      });
    },
    capture() {
      boxes = new Map();
      turns = new Map();
      for (const [id, el] of drawn) if (el.isConnected) boxes.set(id, el.getBoundingClientRect());
      // In the layout the boxes were just read from: no second one.
      for (const [id, el] of drawn) if (el.isConnected) turns.set(id, turnOf(el));
    },
    leave(batch) {
      const root = overlay();
      const still = prefersReducedMotion() || root === null;
      // Every box first, then every write: one layout for the whole batch, never one per card.
      const box = still ? null : root.getBoundingClientRect();
      const taken = new Set<Element>();
      const plans: {
        departure: Departure;
        delayMs: number;
        tempo: number;
        from: HTMLElement;
        at: DOMRect;
        was: DOMRect | undefined;
        step: number | undefined;
        motion: ExitMotion;
        landing: HTMLElement | null;
        to: DOMRect | null;
      }[] = [];
      for (const { departure, delayMs, tempo = 1 } of batch) {
        const gap = canvas.querySelector<HTMLElement>(`[${LEAVING_GAP_ATTR}="${departure.cardId}"]`);
        const from = drawn.get(departure.cardId);
        held.add(departure.cardId);
        if (still || gap === null || from === undefined) {
          beatOf(departure.cardId, () => done(departure.cardId), delayMs);
          continue;
        }
        const motion = exitMotionFor(departure);
        const place = gap.getBoundingClientRect();
        const was = boxes.get(departure.cardId);
        const turn = turns.get(departure.cardId);
        pending ??= { count: 0, copyDx: 0, copyDy: 0 };
        pending.count += 1;
        /*
         * Where the card was drawn in the frame before, at its place's size: its row may have been gliding
         * as a card beside it closed up (measured: 62–186 px off its gap, a wipe's later deaths, whose
         * stand-ins were drawn over the earlier ones', and two creatures vanished at once).
         * `at` is the card's upright place, as the gap is: a turned card's own box starts its step below that
         * (the step is a margin on the card, `card.css`), and `fitTurned` moves the stand-in down by it. Taking
         * the turned box itself counted the step twice, and every tapped creature that died dropped a step
         * (42 px, measured on an attacking creature burned in combat).
         */
        const at = was === undefined ? place : new DOMRect(was.left, was.top - (turn?.step ?? 0), place.width, place.height);
        const landing = travels(motion) ? landingOf(canvas, departure, taken) : null;
        if (landing !== null) taken.add(landing);
        // Its copy's turned step, from the row card's: reading it off the copy, after every stand-in is
        // built, is the same number for the price of laying out the whole batch of copies a second time.
        const step = turn === undefined ? undefined : stepAt(turn, place.width);
        plans.push({ departure, delayMs, tempo, from, at, was, step, motion, landing, to: landing?.getBoundingClientRect() ?? null });
      }
      if (root === null || box === null || plans.length === 0) return;
      // The batch's specks share one budget, and so do its shatters' shards — each shard a whole copy of
      // its card — so a board wipe is as busy as a death or two, not as all of them (`@hadoku/ui-shell/motion`'s `particles.ts`).
      const speckShare = particleShare(plans.reduce((n, p) => n + specksOf(p.motion), 0));
      const shatters = plans.filter((p) => shattered(p.motion)).length;
      const shardShare = particleShare(shatters * EXIT_MOTIONS.shatter.pieces, SHARD_BUDGET);
      const built = plans.map((p) => {
        const full = EXIT_MOTIONS[p.motion].pieces;
        const start = Date.now() + p.delayMs;
        const specks = claimParticles(root, shared(specksOf(p.motion), speckShare, 6), 6, start, start + EXIT_MOTIONS[p.motion].ms / p.tempo);
        const count = { pieces: shattered(p.motion) ? shared(full, shardShare, MIN_SHARDS) : full, specks };
        const wrap = standIn(p.departure, p.from, p.at, root, box, p.motion, count, p.tempo);
        wrap.setAttribute(DEPARTURE_ATTR, String(p.departure.cardId));
        standIns.add(wrap);
        if (p.to !== null) aim(wrap, p.at, p.to);
        return { ...p, wrap, copies: [...wrap.querySelectorAll<HTMLElement>(':scope > .board-departure__piece > .board-card')] };
      });
      // Only a copy `stepAt` could not answer for is read; the first such read lays out the batch, the rest are free.
      const fits = built.map((b) => b.step ?? turnedStep(b.copies[0]));
      built.forEach((b, i) => {
        fitTurned(b.wrap, b.copies, b.at.top - box.top, fits[i]!);
        if (b.was !== undefined && pending !== null) {
          pending.copyDx = Math.max(pending.copyDx, Math.abs(b.at.left - b.was.left));
          pending.copyDy = Math.max(pending.copyDy, Math.abs(b.at.top + fits[i]! - b.was.top));
        }
        const { wrap, at, landing, departure, delayMs, motion, tempo } = b;
        // Only a card or a back is hidden while it is flown to — never a whole hand, nor a library's count.
        const hides = landing !== null && departure.to === 'hand' && landing.getAttribute('data-zone') === null && landing.getAttribute('data-count') === null;
        if (hides) landing.setAttribute(LANDING_ATTR, '');
        beatOf(
          departure.cardId,
          () => {
            // Aimed again at its beat: the hand may have laid itself out anew since the card left.
            if (landing?.isConnected === true) aim(wrap, at, landing.getBoundingClientRect());
            wrap.setAttribute('data-exit-go', '');
            Stage.of(wrap)?.trackCss(wrap, 'board-exit-');
            schedule(() => {
              if (hides) landing.removeAttribute(LANDING_ATTR);
              wrap.remove();
              standIns.delete(wrap);
              done(departure.cardId);
            }, EXIT_MOTIONS[motion].ms / tempo);
          },
          delayMs,
        );
      });
    },
    strike(cardId) {
      const go = beats.get(cardId);
      beats.delete(cardId);
      go?.();
    },
    holds(cardId) {
      return held.has(cardId);
    },
    dispose() {
      held.clear();
      beats.clear();
      timers.clear();
      for (const el of standIns) el.remove();
      standIns.clear();
      for (const el of canvas.querySelectorAll(`[${LANDING_ATTR}]`)) el.removeAttribute(LANDING_ATTR);
    },
  };
}
