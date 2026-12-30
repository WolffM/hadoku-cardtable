/*
 * The stack's shared state: each stack item's placement, the hands on it, the spells held or released
 * before they reach the stack, the chain's halt and the other seats' clickable cards, with the functions
 * that read and write them. `placed.ts` draws from it; `gestures/install.ts` and `presence.ts` write to
 * it without a React tree. It draws nothing.
 */
import { PRESENCE_SEND_MS } from '@hadoku/shared';

import { GLIDE_MS, PLACEMENT_WAIT_MS } from '../motion.ts';
import type { BoardView } from '../board-view.ts';
import type { Point } from './gestures/types.ts';
import { handAt, handMoving, handsPoint, legMs, lerp, progress, type Hand } from '@hadoku/game-ui/shared-hands.ts';

export interface Placement {
  at: Point;
  readonly side: 'you' | 'them';
  /**
   * `Date.now()` when this was last registered, so an unmatched one expires `PLACEMENT_WAIT_MS` after
   * the last word, never after a first one: a card played again inherits nothing of an earlier release
   * that never reached the stack.
   */
  readonly registeredAt: number;
  /** `Date.now()` of the last move of a drag (either seat's), or when its glide there ends: until `DRAG_HOLD_MS` after it, it stands where it was put. */
  movedAt: number | null;
}

/** One record per stack item, by its stack id — module-level so `gestures/install.ts` and lane W's `presence.ts` can reach it without a React tree. */
export const placements = new Map<number, Placement>();
/**
 * Spells (by CARD id) whose stand-in is still gliding into its gap: the stack card stays hidden until
 * the stand-in comes to rest and hands over there — on their screen `presence.ts`'s back (drawn at the
 * default spot meanwhile, it would stand beside the back), on the caster's own
 * `gestures/install.ts`'s parked ghost (drawn at once, it took over 2–4 px short of the gap). Ended
 * by `placeSpell` or `releaseSpell`; never past `PLACEMENT_WAIT_MS`.
 */
const holds = new Map<number, number>();
/** Releases not yet on the stack, by CARD id — promoted into `placements` once their stack item appears. */
export const releases = new Map<number, Placement>();
/** Where a drag of this screen's is: picked up, moving, let go (`@hadoku/shared`'s `placed.ts`, `grip`). */
export type Grip = 'grab' | 'move' | 'drop';
const moveListeners = new Set<(id: number, at: Point, grip: Grip) => void>();
/**
 * Fired SYNCHRONOUSLY, inside `placed.ts`'s `render()`, the instant a NEW element is
 * created for a stack item — never on a later paint. `gestures/install.ts`'s
 * own ghost-to-placed-card handoff is the one reader: `render()` runs
 * from `Board`'s own `useEffect`, a DIFFERENT subscriber of the same match
 * than `install.ts`'s, with no ordering guarantee between the two — removing
 * the ghost on the match's own say (before `placed.ts` has drawn anything)
 * left a GAP frame; removing it on a timer guessed at how long React takes
 * and sometimes guessed short, leaving BOTH drawn for a frame. This listener
 * is the one point where "the replacement now exists" is a plain fact, not
 * a guess — the ghost comes off in the SAME synchronous call, atomically.
 */
export const drawnListeners = new Set<(id: number) => void>();
/**
 * `placed.ts`'s `installPlaced`'s own repaint hooks — every placement change asks every live instance to
 * redraw: now, or at its next frame (`atFrame`) for a hand's grip, so a drag paints once a frame however
 * many events it sends.
 */
export const repaintHooks = new Set<(atFrame: boolean) => void>();

/** The zones a stack item's card target can stand in, as a board view lists them. */
export type CardZone = 'battlefield' | 'graveyard' | 'exile';

/** Every card's zone in `view`, of the zones a target can stand in. */
export function zonesOf(view: BoardView): Map<number, CardZone> {
  const out = new Map<number, CardZone>();
  for (const p of view.players) {
    for (const zone of ['battlefield', 'graveyard', 'exile'] as const) for (const c of p[zone]) out.set(c.id, zone);
  }
  return out;
}

export function requestRepaint(atFrame = false): void {
  for (const hook of repaintHooks) hook(atFrame);
}

/** See `setChainHalted`. Null: no live match drives it (a board drawn alone), so every stack item is drawn. */
let chainHalted: boolean | null = null;

/**
 * Whether the chain is halted right now: this seat has a decision open (a live bar, an ask, a
 * payment) or the server says the other seat holds a window (`LiveBoard`'s `viewerOpen`/
 * `opponentOpen`). An ability on the stack is drawn only while this is true — one that resolves with
 * nobody stopping never reaches a screen as a chip, and its source shimmers instead. A withheld
 * window never reaches the wire, so it never halts anything here.
 */
export function setChainHalted(halted: boolean | null, halts = haltsTold): void {
  if (chainHalted === halted && halts === haltsTold) return;
  chainHalted = halted;
  haltsTold = halts;
  requestRepaint();
}

/**
 * How many times the other seat has held the chain (`LiveMatch.othersHalted`), as last told and as
 * last drawn. A hold that opened and closed between two paints still halted the chain: the next
 * paint draws what is on the stack as if it were halted, so a pass however quick shows its chip.
 */
let haltsTold = 0;
let haltsDrawn = 0;

/** Whether this paint sees the chain flowing: nothing halts it now, and no hold has come and gone since the last paint, which this marks drawn. */
export function chainFlowing(): boolean {
  const flowing = chainHalted === false && haltsDrawn === haltsTold;
  haltsDrawn = haltsTold;
  return flowing;
}

/**
 * The other seats' clickable battlefield cards, by seat, as their boards last said (`forge:offered`,
 * relayed by `presence.ts`): the chips here keep clear of those too, so no chip covers a card another
 * seat may play.
 */
export const peerClickable = new Map<number, readonly number[]>();
export function setPeerClickable(seat: number, cards: readonly number[]): void {
  const told = peerClickable.get(seat);
  if (told !== undefined && told.length === cards.length && told.every((id, n) => id === cards[n])) return;
  peerClickable.set(seat, cards);
  requestRepaint();
}

/** This board's own clickable battlefield cards, each time they change: `presence.ts` says them to the other screens. */
export const ownClickableListeners = new Set<(cards: readonly number[]) => void>();
export function onOwnClickable(listener: (cards: readonly number[]) => void): () => void {
  ownClickableListeners.add(listener);
  return () => ownClickableListeners.delete(listener);
}

function register(records: Map<number, Placement>, id: number, at: Point, side: 'you' | 'them', movedAt: number | null = null): void {
  records.set(id, { at, side, registeredAt: Date.now(), movedAt });
}

/**
 * Register (or move) a released card's point, by its CARD id — see the module
 * header. A spell of theirs is registered once it is public, so it is drawn
 * as its face as soon as its art has decoded.
 */
export function placeSpell(cardId: number, at: Point, side: 'you' | 'them'): void {
  holds.delete(cardId);
  register(releases, cardId, at, side);
  requestRepaint();
}

/** Keep the spell `cardId` hidden until its stand-in hands it over — see `holds`. */
export function holdSpell(cardId: number): void {
  holds.set(cardId, Date.now() + PLACEMENT_WAIT_MS);
}

/** The hand-over is now, or not coming after all: draw it as any other. */
export function releaseSpell(cardId: number): void {
  if (holds.delete(cardId)) requestRepaint();
}

export function heldUntil(cardId: number | null): number | null {
  if (cardId === null) return null;
  const until = holds.get(cardId);
  if (until === undefined) return null;
  if (Date.now() < until) return until;
  holds.delete(cardId);
  return null;
}

/** Whether a released card's point is still waiting for its stack item (not yet promoted). */
export function isPlaced(cardId: number): boolean {
  return releases.has(cardId);
}

/**
 * Two hands on one stack item: it stands between them, and the last to let go places it — a tug of war,
 * not the newest hand taking it. Each is a `Hand` (`@hadoku/game-ui/shared-hands.ts`). Alone on an item,
 * this screen's own hand is at its latest: a drag follows the pointer. With two on it, this screen's own
 * eases over one relay interval (`PRESENCE_SEND_MS`); another seat's arrives a relay apart, eases over
 * half of one (`RELAY_CATCHUP_MS`) and extrapolates for the other half. A flat ease to two relays behind
 * disagreed by 25-50px between two different-size screens (`stack-drag-shared.spec.ts`); half an interval
 * each is the largest that does not turn back on itself under a jittered relay, and cuts the lag from
 * 53.3px to 13.3px for the 160px/360ms drag `placed.test.ts` measures. Never GLIDE_MS or PRESENCE_SEND_MS
 * itself. Each leg lasts at least these floors, else the hand's own last gap between points (`legMs`).
 */
/** This screen's own hand, when another shares the item: a pointer event at a time, so it eases over one relay interval, same as the other hand's. Alone on the item it is instant (`ms: 0`). */
const OWN_EASE_MS = PRESENCE_SEND_MS;
/** A relayed hand's catch-up leg on each new point — half a relay, not a whole one (above). */
const RELAY_CATCHUP_MS = Math.round(PRESENCE_SEND_MS / 2);
/** When the hands on an item change (one takes hold or lets go), it moves to its new point over this, never in a step. */
const HANDS_CHANGE_MS = GLIDE_MS;

/**
 * The hands on each stack item, by item id, in the order they took hold — `you` (this screen's
 * pointer) and `seat:N` (another seat's, as the server relays it).
 */
const hands = new Map<number, Map<string, Hand>>();
/** Items whose hands just changed: the point it was drawn at then, and when. */
const handsChanged = new Map<number, { from: Point; since: number }>();

/**
 * Where stack item `id` is drawn at `now`, and whether it is still on its way there (another frame is
 * due). `at`: its placement's own point, which is the hands' latest. `ease`: false under reduced
 * motion, where it steps to each point.
 */
export function drawnPoint(id: number, at: Point, now: number, ease: boolean): { at: Point; moving: boolean } {
  if (!ease) return { at, moving: false };
  const held = hands.get(id);
  const target = held === undefined ? at : (handsPoint(held, now, true) ?? at);
  let moving = held !== undefined && [...held.values()].some((h) => handMoving(h, now));
  const changed = handsChanged.get(id);
  if (changed === undefined) return { at: target, moving };
  const t = progress(now, changed.since, HANDS_CHANGE_MS);
  if (t >= 1) {
    handsChanged.delete(id);
    return { at: target, moving };
  }
  moving = true;
  // Ease out: quick to leave, settling into the new point.
  return { at: lerp(changed.from, target, 1 - (1 - t) ** 3), moving };
}

/** One drag of a stack item as this screen drew it, from its grab to its drop: what `drag` reports. */
interface DragTrace {
  readonly since: number;
  last: Point;
  lastAt: number;
  moves: number;
  px: number;
  maxGapMs: number;
}

const dragTraces = new Map<string, DragTrace>();
let dragReport: ((data: Record<string, string | number | boolean>) => void) | null = null;

/** Where each stack drag drawn here is told, once it lets go (`LiveBoard` sends it as a `drag` client event). Returns the unsubscribe. */
export function reportStackDrags(report: (data: Record<string, string | number | boolean>) => void): () => void {
  dragReport = report;
  return () => {
    if (dragReport === report) dragReport = null;
    dragTraces.clear();
  };
}

/** Traces `hand`'s drag of `id` for `reportStackDrags`; `drawn` is where the item stood on this screen as the hand let go. */
function traceDrag(id: number, hand: string, at: Point, grip: Grip, now: number, drawn: Point | null): void {
  if (dragReport === null) return;
  const key = `${id}:${hand}`;
  if (grip === 'grab') {
    dragTraces.set(key, { since: now, last: at, lastAt: now, moves: 0, px: 0, maxGapMs: 0 });
    return;
  }
  const trace = dragTraces.get(key);
  if (trace === undefined) return;
  trace.moves += 1;
  trace.px += Math.hypot(at.x - trace.last.x, at.y - trace.last.y);
  trace.maxGapMs = Math.max(trace.maxGapMs, now - trace.lastAt);
  trace.last = at;
  trace.lastAt = now;
  if (grip !== 'drop') return;
  dragTraces.delete(key);
  const data: Record<string, string | number | boolean> = {
    what: 'stack', hand: hand === 'you' ? 'own' : 'relayed', id, ms: now - trace.since, moves: trace.moves, px: Math.round(trace.px), maxGapMs: trace.maxGapMs,
  };
  if (drawn !== null) data.offPx = Math.round(Math.hypot(drawn.x - at.x, drawn.y - at.y));
  dragReport(data);
}

/**
 * A hand on stack item `id` takes hold, moves or lets go (`grip`). `you` is this screen's own pointer
 * (`gestures/install.ts`), and is told on to the other screens (`onSpellMoved`); any other hand is
 * another seat's, relayed by the server (`presence.ts`), with `order`, the hands the server says hold
 * it now, oldest first: the one record both screens settle on, so a hand it let go (its socket went)
 * goes here too. A move from a hand that holds nothing is a plain point, as every move was before
 * shared drags. `side` is whose the item is, for one this screen has no record of yet.
 */
export function gripStackItem(id: number, hand: string, at: Point, grip: Grip, side: 'you' | 'them', order?: readonly string[]): void {
  const now = Date.now();
  const record = placements.get(id);
  const held = hands.get(id) ?? new Map<string, Hand>();
  const was = record === undefined ? null : drawnPoint(id, record.at, now, true).at;
  const before = [...held.keys()].join();
  const fresh = (p: Point): Hand => ({ from: p, to: p, since: now, ms: 0, vx: 0, vy: 0 });
  if (grip === 'grab' || grip === 'drop') held.delete(hand);
  if (grip === 'grab') held.set(hand, fresh(at));
  else if (grip === 'move' && held.has(hand)) {
    // A hand eases on from where it is drawn now (see `Hand`); this screen's own, alone on it, is where the pointer is.
    const prev = held.get(hand)!;
    const from = handAt(prev, now, true);
    if (hand !== 'you') {
      // The velocity between this relayed point and the last one, over the time since that one
      // arrived (`prev.since`): what `handAt` extrapolates with once this leg's catch-up ends, so a
      // watcher's copy keeps moving along the sender's actual path between relays rather than
      // waiting at the point just caught up to.
      const dt = now - prev.since;
      const vx = dt > 0 ? (at.x - prev.to.x) / dt : 0;
      const vy = dt > 0 ? (at.y - prev.to.y) / dt : 0;
      // Half its gap catching up and half extrapolating, so it keeps moving until the next point is due.
      held.set(hand, { from, to: at, since: now, ms: legMs(dt, 2 * RELAY_CATCHUP_MS) / 2, vx, vy });
    } else {
      const shared = held.size > 1;
      const ms = shared ? legMs(now - prev.since, OWN_EASE_MS) : 0;
      held.set(hand, ms === 0 ? fresh(at) : { from, to: at, since: now, ms, vx: 0, vy: 0 });
    }
  }
  if (order !== undefined) {
    const mine = held.get('you');
    const kept = new Map(order.filter((h) => held.has(h) || h === hand).map((h) => [h, held.get(h) ?? fresh(at)] as const));
    // This screen's own hand stays while it drags, though the server has not heard it take hold yet.
    if (mine !== undefined && !kept.has('you')) kept.set('you', mine);
    held.clear();
    for (const [h, p] of kept) held.set(h, p);
  }
  const after = [...held.keys()].join();
  if (held.size > 0) hands.set(id, held);
  else hands.delete(id);
  // A change of hands moves it from where it was drawn — but only a real HANDOFF (more than one
  // hand involved on either side of the change): the solo hand that has held it throughout, picking
  // it up or putting it down, is the pointer's, whether that pointer is this screen's own or a
  // relayed one. `hand !== 'you'` alone used to qualify every relayed hand's own solo drop for this
  // glide too, adding a full `HANDS_CHANGE_MS` on top of its catch-up lag right as it let go — the
  // claw's own measured "worst" gap sat 500-600ms after the drag ended, not during it (runs
  // 44147692676/44157117742), which is this glide's own window, not the in-flight catch-up/
  // extrapolation this module eases during the drag.
  if (was !== null && after !== before && (before.includes(',') || after.includes(','))) handsChanged.set(id, { from: was, since: now });
  // A point from no hand at all (a joiner's replay) is drawn where it says, at once.
  if (held.size === 0 && grip === 'move') handsChanged.delete(id);
  // The last hand to let go places it where it let go; a move from no hand is a point of its own.
  const point = held.size > 0 ? handsPoint(held, now, false)! : at;
  // A drag's point stands where it was put for a moment (`DRAG_HOLD_MS`), counted from when it gets
  // there: after a change of hands' glide, so the last let-go places it at the same spot on every
  // screen before it comes to rest. A joiner's replay is just a point.
  const movedAt = handsChanged.has(id) ? now + HANDS_CHANGE_MS : now;
  if (record === undefined) register(placements, id, point, side, held.size > 0 || grip === 'drop' ? movedAt : null);
  else {
    record.at = point;
    record.movedAt = movedAt;
  }
  if (hand === 'you') for (const listener of moveListeners) listener(id, at, grip);
  traceDrag(id, hand, at, grip, now, was);
  requestRepaint(true);
}

/**
 * Where the stack last drew a spell that resolved onto a battlefield, by its CARD id: its arrival
 * (`gestures/cast.ts`) starts from this box, so a card the stack moved lands from where it was seen.
 * Read once; gone after `PLACEMENT_WAIT_MS`.
 */
export const landedFrom = new Map<number, { box: DOMRect; at: number }>();

export function stackBoxOf(cardId: number): DOMRect | null {
  const seen = landedFrom.get(cardId);
  landedFrom.delete(cardId);
  return seen === undefined || Date.now() - seen.at > PLACEMENT_WAIT_MS ? null : seen.box;
}

/** Every move of this screen's own hand on a stack item (`gripStackItem`), with its grip. Returns the unsubscribe. */
export function onSpellMoved(listener: (id: number, at: Point, grip: Grip) => void): () => void {
  moveListeners.add(listener);
  return () => moveListeners.delete(listener);
}

/** Every time THIS module draws a stack item's element for the first time — see `drawnListeners`'s own note. Returns the unsubscribe. */
export function onSpellDrawn(listener: (id: number) => void): () => void {
  drawnListeners.add(listener);
  return () => drawnListeners.delete(listener);
}

/** Test-only: drop every placement and the halt fact, so one test's state never leaks into the next. */
export function forgetPlacements(): void {
  placements.clear();
  holds.clear();
  releases.clear();
  landedFrom.clear();
  chainHalted = null;
  haltsTold = 0;
  haltsDrawn = 0;
  peerClickable.clear();
  hands.clear();
  handsChanged.clear();
}
