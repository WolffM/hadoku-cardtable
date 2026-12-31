/*
 * Floating combat numbers: life changing at a seat's face. A creature gets no
 * number — its hit is the projectile's impact, which says enough, and the
 * damage that stays is its P/T badge's. Approved design (its creature
 * artboards are retired):
 * https://claude.ai/artifact/BZGfndqa4MeDCDrDwDdCvn — four artboards (damage
 * to a player, life gain with stacking, damage on a creature that survives or
 * dies, and the 700ms timeline). The rules below restate it so this module
 * needs no link to read.
 *
 * ## What spawns, and from what
 *
 * Every call to `notify(view)` diffs the new view against the one before it
 * (`view-diff.ts`'s `diffViews`, pure — no DOM, unit-tested on hand-built views): a player
 * whose `life` moved, and what a resolution did (below).
 * Nothing spawns from a click or a local guess — only from what the view
 * itself says changed, so the two seats' screens draw the same numbers from
 * the same facts, at mirrored positions, by construction.
 *
 * ## Where it lands
 *
 * A life number lands on `[data-player-face][data-player-id="<id>"]`
 * (`Board.tsx`'s own face markup; `data-viewer` on that element is also how
 * this module tells a seat's own face apart).
 *
 * ## The theme, not a colour of our own
 *
 * `--danger`/`--danger-ink` for a loss (life down, a hit),
 * `--success`/`--success-ink` for a life gain, `--bg` for every number's own
 * outline. No other colour exists here. A cleanup wipe (damage decreasing) is
 * not drawn at all.
 *
 * ## Life's counter
 *
 * `Board.tsx` renders `player.life` directly — this module does not own that
 * markup and does not change it structurally. What it does is reach into the
 * ALREADY-RENDERED `[data-testid="life"]` span: each instance of a change
 * (`lifeChunks`: one of Forge's damage events, or what the total moved beyond
 * them) lands on it whole — the new total at once, in the loss or gain colour
 * for `LIFE_COLOUR_MS`, with a punch — never counted down a point at a time
 * (`lifeChunks`). React has already rendered the final total
 * there; the span reads the old one until the first instance lands. A hit
 * that lands after a newer change to the same total was drawn writes
 * nothing: its number is history by then. Nothing is drawn beside it: a
 * struck-through old value above the counter would shift the UI as it came and went.
 *
 * ## Reduced motion and Fast Mode
 *
 * `prefers-reduced-motion`: no rise, no pop — `data-number-reduced` switches
 * `numbers.css` to a fade-only rule, read here too (not only in CSS) so the
 * cleanup timer waits the right amount either way, the same device
 * `gestures/cast.ts`'s `floatCastLiftHome` already uses; the counter fades
 * in its new total instead of punching. Fast Mode lands every instance of a
 * change in the same frame — the floating number itself still rises exactly
 * the same.
 *
 * ## A resolution's effects, in beats
 *
 * Forge applies a resolution in ONE frame: the spell or ability leaves the
 * stack, the life total moves, the token is on the battlefield — too sudden
 * to read, and an ability that reveals a card and then deals damage needs the
 * reveal seen before the damage. In a frame where a stack item resolved
 * (`ViewDiff.resolved`), what it changed is drawn in Forge's order instead:
 *
 *  1. a reveal first — when a reveal (`Revealed`) arrived while
 *     that item was on the stack, nothing below starts until its beat
 *     (`REVEAL_BEAT_MS`) is over, and its card — where it is drawn now: the
 *     reveal notice (`../prompts/RevealNotice.tsx`), else its own zone on the
 *     board, which marks it `data-reveal-beat` for the beat — is where the
 *     hits come from;
 *  2. each hit — a player's life or a creature's damage moving — travels from
 *     that card (else the resolving item's source on the battlefield, else
 *     where the item was drawn on the stack) to its target as a
 *     `[data-hit]` mark over `HIT_MS`, staggered `BEAT_STAGGER_MS`; a card it
 *     hits flashes (`data-hit-flash`) and only then does its number rise and a
 *     life counter land;
 *  3. each permanent that entered from nowhere the viewer could see
 *     (`ViewDiff.arrivals`: a token, or a card out of a library) travels from
 *     the card that made it (`BoardCard.createdBy`, the bridge's
 *     `tokenSources`; else the resolving item, as above) into its slot —
 *     the played card's own trip, `gestures/cast.ts`'s `landCastGhost` — its
 *     row element marked `data-arriving-from` while it does. A token made
 *     outside any resolution (a replacement during combat damage) arrives
 *     the same way, from its maker. A permanent no resolution and no maker
 *     explains (a board being set up) is not an arrival.
 *
 * Every mark is in the overlay or the stand-in layer, never a transform on a
 * card in a row (table-fit). Reduced motion: no travel — the target flashes,
 * an arrival fades in, the number appears in place.
 *
 * ## The other seat's attack is a beat
 *
 * A view in which creatures of a seat not the viewer's start attacking (`ViewDiff.attacks`) holds the
 * board for `ATTACK_BEAT_MS`: `live/pace.ts` draws nothing after it until the attack has been seen, so
 * their ram comes after the attack as a person's does, whoever declared it. The viewer's own
 * declarations are theirs to see as they click. Fast Mode: no beat.
 *
 * ## A combat loss counts up, blow by blow
 *
 * A player struck by several attackers gets ONE number that counts up as each one strikes (a 1 then a 4
 * reads -1, then -5), and the counter lands each blow whole with it. The amounts are Forge's
 * own per-source hits (`diff.faceHits`, `EffectJournal.java`'s `faceDamage`), each timed to its ram's blow
 * (`combat.hitAt`); what the life total moved beyond them is one more instance after the last blow
 * (`lifeChunks`). The number holds where it appeared (`data-number-running`), bumps on each new total
 * (`data-number-bump`), and rises once the last blow is in. Reduced motion and Fast Mode draw no ram:
 * the instances land in turn without one (Fast Mode: together).
 *
 * A resolution that dealt a player damage more than once (`diff.faceHits` again) sends a bolt per
 * instance, `BOLT_STAGGER_MS` apart, each with its own number. Forge reports damage per instance and
 * nothing else: a gain, or a loss that is not damage, reaches the board only as the total moving, so
 * two such in one frame are one instance here.
 *
 * ## A life gain in combat is a hit too
 *
 * The loss above holds a struck player's counter for the blow that caused it (`charged`, built from
 * `diff.faceHits`); a GAIN in the same combat view is the other side of the same fact and gets the same
 * treatment, not an immediate landing before anyone has swung. Its source is this view's hits and face hits
 * already in `combat.hitAt` whose own source the gaining player controls — looked up on `before`, where
 * a creature that traded away in the same blow still stands. A lifelink-tagged source wins over any other
 * of the player's own sources that struck, so a gain this seat cannot tie to the keyword (hidden from it,
 * or a source this module has not met) still times to the blow rather than to nothing. A heal mote
 * (`hit`'s 'success' look) travels from each source to the gaining face, started at the strike so it lands
 * just after; several at once land the counter once, at the last mote in.
 */

import { cheerRole, impactRole, type ManaColor } from '@hadoku/shared';

import { battlefieldEntry, onOwnBattlefield, type BoardView, type FaceHit, type StackEntry } from '../board-view.ts';
import { hasKeyword } from '../card-words.ts';
import {
  ATTACK_BEAT_MS,
  BEAT_STAGGER_MS,
  BOLT_STAGGER_MS,
  CUE,
  damagePower,
  GLIDE_MS,
  HIT_MS,
  REVEAL_BEAT_MS,
  type BoardSound,
} from '../motion.ts';
import { at, centre, hold, markTempo, moment, particleShare, prefersReducedMotion, restartMark, Stage, timerSet, together, writeDurations, type MotionContext, type Running, type Timed } from '@hadoku/ui-shell/motion';
import { battlefieldCard, faceBox, overlayOf, zoneBoxOf } from './board-dom.ts';
import { DEPARTURE_ATTR, departureCause, exitMotionFor, exitMs, LEAVING_GAP_ATTR, type Departure } from './departures.ts';
import { ALIGN_MS, bendOf, BLAST_MS, blast, boxIn, contactMs, fanOf, ram, RAM_STAGGER_MS, ramMs, strikeOffset, windUpOf, type Point } from './ram.ts';
import { crash, crashParticles, fly, impact, motionContext, shake } from '@hadoku/ui-shell/effects';
import './bolt-colours.css';
import { cardColours, colourRow } from './sound-events.ts';
import { CAST_LANDING_ATTR, landCastGhost, parkedGhost } from './gestures/cast.ts';
import { entryMotionFor, entryWeight, entryDurationMs, landingWeight, playEntry, playLanding } from './entries.ts';
import { installPileFlights, millsIn, pileFlightsOf, setAsideAfter, type PileFlight, type SetAside } from './pile-flights.ts';
import { clearImpact, glintCard, impactBadge, ptBadge, PT_GLINT_CLASS, PT_IMPACT_ATTR, PT_IMPACT_MS, type PT } from './pt-impact.ts';
import { quake } from './quake.ts';
import { recoil } from './recoil.ts';
import { boardTempoCount, countInstance, instanceKey, itemKey, nextTempo, noteResolvedTempo, noteTempoStack, tempoOf } from './tempo.ts';
import { diffViews, planRams, ramEnd, type Arrival, type RamPlan, type ViewDiff } from './view-diff.ts';
import './numbers.css';
import { timed } from './work-meter.ts';

/* ── timing and thresholds, as Settled fixed them ────────────────────── */

export const RISE_MS = 700;
export const POP_MS = 90;
export const POP_THRESHOLD = 5;
export const STACK_OFFSET_PX = 12;
/**
 * How long past its hit's due time a death waits for that hit to land (`strike`) before it goes anyway. Every
 * hit lands (`hit` calls its `land` on every path), so this is for one this module stopped drawing; a page
 * running a second late is no reason to draw a death before its blow.
 */
export const STRIKE_SLACK_MS = 2000;

export const STACK_STAGGER_MS = 80;
export const LIFE_COLOUR_MS = 1500;
/** How long one instance's punch on the life counter lasts (`numbers.css`'s `life-punch`). */
export const LIFE_PUNCH_MS = 320;
/** How long what a hit reached flashes (`numbers.css`'s `effect-hit-flash`). */
const HIT_FLASH_MS = 360;
/**
 * How long a resolution may still claim a life change that arrives without one (the `lastResolution`
 * note in `installNumbers`). The split seen took 212 ms on a loaded host; a second covers that with
 * room, and the face-hit check, not this window, is what keeps an unrelated loss from borrowing it.
 */
export const RESOLUTION_CARRY_MS = 1000;
/** An arrival with nowhere to travel from fades in over this long. */
const ARRIVE_FADE_MS = 240;

/**
 * How far a SPELL's own blow shakes the table (px), 0 to the cap: nothing below 5, 0.6px at
 * 5 climbing straight to 16px at the cap. A creature's blow shakes by `entryWeight` (`quake.ts`).
 */
export function boltShakePx(amount: number): number {
  if (amount < 5) return 0;
  return 0.6 + ((Math.min(amount, 20) - 5) * 15.4) / 15;
}
/** The lengths `numbers.css` animates over, set on the canvas so the sheet never restates one. */
const DURATIONS = [
  ['--rise-ms', RISE_MS],
  ['--pop-ms', POP_MS],
  ['--life-punch-ms', LIFE_PUNCH_MS],
  ['--hit-flash-ms', HIT_FLASH_MS],
  ['--arrive-fade-ms', ARRIVE_FADE_MS],
  ['--reveal-beat-ms', REVEAL_BEAT_MS],
  ['--pt-impact-ms', PT_IMPACT_MS],
] as const;
/** On a permanent's row element while it arrives from what made it: that card's id, empty when unknown. */
const ARRIVING_ATTR = 'data-arriving-from';
/** `el` marked arriving from `source`; returns the mark's removal. */
const markArriving = (el: Element, source: number | null): (() => void) => (el.setAttribute(ARRIVING_ATTR, source === null ? '' : String(source)), () => el.removeAttribute(ARRIVING_ATTR));
/** A reveal the server answered for this seat (`match.ts`'s `revealed`): the cards it showed, and when it arrived. */
export interface Revealed {
  readonly cardIds: readonly number[];
  readonly at: number;
}

/** A revealed card on the board, while its reveal's beat runs (`markReveal`). */
const REVEAL_BEAT_ATTR = 'data-reveal-beat';
/** A reveal drawn in the same paint as the stack item it belongs to can be noted a few ms before the item is. */
const SAME_PAINT_MS = 150;

/* ── pure: stacking (simultaneous numbers at one anchor) ─────────────── */

export interface SpawnLayout {
  readonly offsetPx: number;
  readonly delayMs: number;
}

/** `index` is how many numbers are already active at this exact anchor when this one spawns. */
export function stackLayout(index: number): SpawnLayout {
  return { offsetPx: index * STACK_OFFSET_PX, delayMs: index * STACK_STAGGER_MS };
}

/* ── pure: a life change, instance by instance ───────────────────────── */

/** One instance of damage at a player, as it is timed: when it lands (ms from now, or just an order) and Forge's own amount (`FaceHit.amount`). */
export interface TimedHit {
  readonly at: number;
  readonly amount: number;
}

/** One instance of a life change: when it lands and what it moves the total by. */
export interface LifeChunk {
  readonly at: number;
  readonly delta: number;
}

/**
 * A player's life change as the instances that made it, each landing whole rather than counting the
 * life total down. Each instance is one of Forge's per-source damage events (`diff.faceHits`), in the
 * order they land; hits landing at the same moment are one instance, since they land together. The life
 * total is the fact, and Forge says nothing else per instance: whatever it moved that the hits do not
 * account for (a gain beside the damage — lifelink — or a loss that was not damage) is one more instance,
 * `gapMs` after the last hit. The chunks always add up to `delta`; no hits is one chunk with all of it.
 */
export function lifeChunks(delta: number, hits: readonly TimedHit[], gapMs: number): LifeChunk[] {
  const landed = hits.filter((h) => h.amount > 0).sort((a, b) => a.at - b.at);
  if (landed.length === 0) return delta === 0 ? [] : [{ at: 0, delta }];
  const chunks: { at: number; delta: number }[] = [];
  for (const h of landed) {
    const last = chunks[chunks.length - 1];
    if (last?.at === h.at) last.delta -= h.amount;
    else chunks.push({ at: h.at, delta: -h.amount });
  }
  const rest = delta - chunks.reduce((sum, c) => sum + c.delta, 0);
  if (rest !== 0) chunks.push({ at: chunks[chunks.length - 1]!.at + gapMs, delta: rest });
  return chunks;
}

/* ── pure: a change's colour and text ─────────────────────────────────── */

export type NumberColour = 'danger' | 'success';

/** Life: up is a gain, down is a loss — the sign IS the colour. */
export function lifeColour(delta: number): NumberColour {
  return delta < 0 ? 'danger' : 'success';
}

/** `+3` for a gain, `-3` for a loss. */
export function formatDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : `${delta}`;
}

/* ── the module: finding anchors and drawing into the overlay ────────── */

export interface NumbersHost {
  /** Defaults to `false` (paced). */
  readonly fastMode?: () => boolean;
  /** Told what each view's beats were (the seat's `effect` client event): one call per view that drew any. */
  readonly report?: (data: Record<string, string | number | boolean>) => void;
  /** Permanents left the battlefield: draw each leaving, from its `delayMs` on, at its `tempo` (`departures.ts`'s `leave`) — the view's whole batch in one call. */
  readonly leave?: (batch: readonly { departure: Departure; delayMs: number; tempo: number }[]) => void;
  /** A hit landed on this card: a death waiting on it starts now (`departures.ts`'s `strike`). */
  readonly strike?: (cardId: number) => void;
  /** A hit is on its way to this card: draw `damage`, its damage before the hit, until it lands (`./damage-hold.ts`). */
  readonly holdDamage?: (cardId: number, damage: number) => void;
  /** That hit has landed: draw the card's damage as Forge marks it. */
  readonly releaseDamage?: (cardId: number) => void;
  /** A change to this creature's power or toughness is on its way: draw `pt`, its numbers before, until it lands. */
  readonly holdPT?: (cardId: number, pt: PT) => void;
  /** That change has landed: draw the creature's numbers as Forge has them. */
  readonly releasePT?: (cardId: number) => void;
  /**
   * True when a seat's play draws this card's arrival itself (`gestures/cast.ts`'s `landCastGhost`: this
   * screen's own drag, the other seat's echo): the board draws no second one. Asked once, as the view that
   * brings the card is drawn. Without it every arrival is the board's.
   */
  readonly landingDrawn?: (cardId: number) => boolean;
}

export interface NumbersHandle {
  /** Call with every new `BoardView` the board renders — diffs it against the last one seen and spawns whatever changed. */
  /** `revealed` is the last reveal the seat was shown, if any: what gives a resolution its reveal's beat. */
  notify(view: BoardView, revealed?: Revealed): void;
  /**
   * Note where each stack item of `view` is drawn — `notify` does, and a host whose stack layer draws
   * after `notify` (`Board.tsx`: `numbers` decides the beats `placed` reads) calls this again once it has.
   * Last in the commit, it also notes which element draws each hand and pile card (`pile-flights.ts`'s
   * `snapshot`): what the next commit's cards into a library are copied from.
   */
  noteStack(view: BoardView): void;
  dispose(): void;
}

/** Anything with a box: a live element, or a snapshot of one taken before it left the DOM (`lastSeenBox`, below). */
type Boxed = Element | Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

function boxOf(target: Boxed): Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> {
  return 'getBoundingClientRect' in target ? target.getBoundingClientRect() : target;
}

/** The overlay-relative centre of a box, plus a pixel offset — what every spawn and every drift target is placed in terms of. */
function centreIn(target: Boxed, box: DOMRect, dx = 0, dy = 0): { x: number; y: number } {
  const c = centre(boxOf(target));
  return { x: c.x - box.left + dx, y: c.y - box.top + dy };
}

export function installNumbers(canvas: HTMLElement, host: NumbersHost = {}): NumbersHandle {
  let live = true;
  writeDurations(canvas, DURATIONS);
  let prevView: BoardView | null = null;
  /** How many numbers are currently active at each anchor key — `stackLayout`'s own input, decremented on cleanup. */
  const activeAt = new Map<string, number>();
  const timers = timerSet();
  /** When each stack item was first drawn here — a reveal shown after it was put there is its reveal. */
  const firstSeen = new Map<number, number>();
  /**
   * Each stack item's card as of the last commit (`placed.ts`'s cards): a resolved one is gone from there by the next.
   * Its box is read only when its effects need a source: `notify` runs before `placed.ts` draws the new view, so the
   * card is still where it was, and a commit that resolves nothing forces no layout.
   */
  const stackCards = new Map<number, Element>();
  /** The marks a beat put on a row card or a face, cleared on dispose. */
  const marked = new Set<Element>();
  /** `el` wears a beat's mark: its `effect-*` animation (`numbers.css`) is a beat of the board's stage. */
  const mark = (el: Element): void => {
    marked.add(el);
    Stage.of(el)?.trackCss(el, 'effect-');
  };
  /** How many instances of each thing this turn has drawn (`./tempo.ts`): each view's tempo. */
  const tempoCount = boardTempoCount();

  const fast = (): boolean => host.fastMode?.() ?? false;
  /**
   * When the last hit drawn at each card is due to land (epoch ms), across views, until it has. Forge sends a wipe as more than one
   * view (measured, Blasphemous Act: the resolution with every hit and five deaths, then the other six deaths
   * 30–80 ms later, with no hits): a card that leaves in a later view than the hit that killed it still goes
   * as that hit lands, never before it: a creature never dies before the fireball that kills it arrives.
   */
  const hitsDue = new Map<number, { at: number; tempo: number }>();
  /** When each creature attacking now was first drawn attacking: how long its attack was seen before it rammed. */
  const attackingSince = new Map<number, number>();
  /** Each shake of the table, likewise. */
  const shakes = new Set<() => void>();
  /** Cards flying between a library and a pile: milled, exiled off the top, put into one (`pile-flights.ts`). */
  const pileFlights = installPileFlights(canvas, prefersReducedMotion, (data) => host.report?.(data));
  /** Cards out of a library and in no zone yet (`pile-flights.ts`'s `setAsideAfter`). */
  let setAside: ReadonlyMap<number, SetAside> = new Map();

  const overlay = (): HTMLElement | null => overlayOf(canvas);

  /** Each view still drawing, and each entry one set off: cancelled on dispose, since a board taken down draws nothing more. */
  const views = new Set<Running>();

  /**
   * A view's drawing on `stage`: over once its last part is and every beat it started on the board has finished —
   * a ram home, a crumble, a number risen — timed by the animations themselves; at once when cancelled.
   */
  function drawing(parts: readonly Running[], stage: Stage | undefined): Running {
    const timeline = together(parts);
    let cancelled = (): void => undefined;
    const view: Running = {
      finished: Promise.race([timeline.finished.then(() => stage?.settled(canvas)), new Promise<void>((over) => (cancelled = over))]).then(() => void views.delete(view)),
      cancel: () => (timeline.cancel(), cancelled()),
      endsInMs: timeline.endsInMs,
    };
    views.add(view);
    return view;
  }

  const schedule = timers.after;

  function bumpActive(key: string, by: 1 | -1): number {
    const next = (activeAt.get(key) ?? 0) + by;
    if (next <= 0) activeAt.delete(key);
    else activeAt.set(key, next);
    return next - by; // the count BEFORE this change — the index a spawn wants
  }

  /** A number's text, colour and size for `delta` (15px for a point to 38px at the cap; the pop stays an accent). */
  function dress(el: HTMLElement, delta: number, isReduced: boolean): void {
    el.dataset.numberColour = lifeColour(delta);
    if (Math.abs(delta) >= POP_THRESHOLD && !isReduced) el.dataset.numberPop = '';
    else delete el.dataset.numberPop;
    el.textContent = formatDelta(delta);
    const grown = damagePower(Math.abs(delta));
    el.style.fontSize = `${(15 + 23 * grown).toFixed(1)}px`;
    el.style.setProperty('-webkit-text-stroke-width', `${(2 + 2 * grown).toFixed(1)}px`);
  }

  /**
   * A number at `at` reading `delta`. `holdMs`: it holds where it is that long (`data-number-running`)
   * before it rises, for a total still counting up — the returned function sets what it reads now, and
   * bumps it so the change reads. Its rise (and pop) is decided by what it reads when it lets go.
   */
  function spawn(options: { anchorKey: string; at: Boxed; delta: number; holdMs?: number; tempo: number }): (delta: number) => void {
    const root = overlay();
    if (root === null || options.delta === 0) return () => undefined;
    const box = root.getBoundingClientRect();
    const index = bumpActive(options.anchorKey, 1);
    const { tempo } = options;
    // Every length below is on the instance's clock, as a wall's length.
    const layout = stackLayout(index);
    const delayMs = layout.delayMs / tempo;
    const isReduced = prefersReducedMotion();
    const holdMs = isReduced ? 0 : (options.holdMs ?? 0) / tempo;

    const el = document.createElement('div');
    el.className = 'board-number';
    el.setAttribute('aria-hidden', 'true');
    markTempo(el, tempo);
    if (isReduced) el.dataset.numberReduced = '';
    if (holdMs > 0) el.dataset.numberRunning = '';
    dress(el, options.delta, isReduced);

    const centre = centreIn(options.at, box, layout.offsetPx);
    el.style.left = `${centre.x}px`;
    el.style.top = `${centre.y}px`;

    const place = (): void => {
      if (!live) return;
      root.append(el);
      Stage.of(root)?.trackCss(root, 'board-number-');
    };
    if (delayMs > 0) schedule(place, delayMs);
    else place();

    /** It rises from `afterMs` on, and is gone when its rise is over. */
    const letGo = (afterMs: number): void => {
      const riseMs = (el.dataset.numberPop === undefined ? RISE_MS : POP_MS + RISE_MS) / tempo;
      schedule(() => {
        el.remove();
        bumpActive(options.anchorKey, -1);
      }, afterMs + riseMs);
    };
    if (holdMs > 0)
      schedule(() => {
        delete el.dataset.numberRunning;
        letGo(0);
      }, delayMs + holdMs);
    else letGo(delayMs);
    return (delta: number) => {
      dress(el, delta, isReduced);
      // Replayed on every change, and never taken off: off while the count runs, the sheet would replay its appear.
      restartMark(el, 'data-number-bump', { ms: 0, after: () => undefined });
    };
  }

  /**
   * Each life change gets the next number in the order the views brought them; `lifeLanded` is, per
   * player, the newest one whose hit has landed. A hit in flight can land after a newer change was drawn
   * (a bolt still travelling when combat damage arrives, which lands at once): its total is history by
   * then, and writing it would leave the counter on it, since React, drawing the same newer total again,
   * never writes the span back.
   */
  let lifeOrder = 0;
  const lifeLanded = new Map<number, number>();

  /**
   * One instance lands on the seat bar's own life span: it reads the new total at once, in the loss or gain
   * ink, with a punch (`data-life-landed`; a fade under reduced motion) — unless a newer change has landed first.
   */
  function landLife(playerId: number, to: number, delta: number, order: number, tempo: number): void {
    const face = faceBox(canvas, playerId);
    const lifeSpan = face?.querySelector<HTMLElement>('[data-testid="life"]') ?? null;
    if (lifeSpan === null || (lifeLanded.get(playerId) ?? 0) > order) return;
    lifeLanded.set(playerId, order);
    lifeSpan.textContent = String(to);
    lifeSpan.dataset.numberLifeColour = lifeColour(delta);
    markTempo(lifeSpan, tempo);
    // Each instance punches; the ink goes when the newest one's mark does.
    restartMark(lifeSpan, 'data-life-landed', {
      value: prefersReducedMotion() ? 'fade' : 'punch',
      ms: LIFE_COLOUR_MS / tempo,
      after: (end, ms) =>
        schedule(() => {
          end();
          if (!lifeSpan.hasAttribute('data-life-landed')) delete lifeSpan.dataset.numberLifeColour;
        }, ms),
    });
  }

  /**
   * The flash a hit leaves on the card it reached, once. Never on a player's avatar: its ring drew as a box,
   * clipped to bars by the seat, around the avatar — the impact, the number and
   * the life total landing are the hit there.
   */
  function flash(target: Element | null, colour: NumberColour, tempo: number): void {
    if (target === null || target.hasAttribute('data-player-face')) return;
    // A card leaving is drawn as its copy (`departures.ts`): the copy's piece flashes, not the empty gap
    // — the piece, so the flash never replaces the copy's own exit animation.
    const leavingId = target.getAttribute(LEAVING_GAP_ATTR);
    const el = (leavingId === null ? null : canvas.querySelector(`[${DEPARTURE_ATTR}="${leavingId}"] .board-departure__piece`)) ?? target;
    markTempo(el, tempo);
    restartMark(el, 'data-hit-flash', { value: colour, ms: HIT_FLASH_MS / tempo, after: schedule });
    mark(el);
  }

  /** Where a resolving item's effects come from: its source on the battlefield, else where it was drawn on the stack. */
  function sourceOf(item: StackEntry | undefined): Boxed | null {
    if (item === undefined) return null;
    const onField = item.sourceCardId === null ? null : battlefieldCard(canvas, item.sourceCardId);
    return onField ?? stackBox(item.id);
  }

  /** Where the stack drew an item as of the last commit, as a box: null once it is no longer drawn. */
  function stackBox(itemId: number): Boxed | null {
    const drawn = stackCards.get(itemId);
    return drawn?.isConnected === true ? drawn.getBoundingClientRect() : null;
  }

  /** Where a revealed card is drawn now: in the reveal notice when it has one, else in its own zone on the board. */
  function revealedCard(cardId: number): Element | null {
    return canvas.ownerDocument.querySelector(`[data-testid="live-reveal"] [data-card-id="${cardId}"]`) ?? canvas.querySelector(`[data-board-card="${cardId}"]`);
  }

  /**
   * The reveal most recently linked to a resolving item FROM EACH SOURCE CARD, so a reflexive trigger
   * from the same source can still take it (below). Set whenever {@link revealOf} links one directly,
   * consumed the first time a later item from that source cannot link its own.
   */
  const revealedBySource = new Map<number, Revealed>();

  /**
   * The last resolution and where its hit flies from, kept for a view or two after it left the stack.
   * Forge can send a resolution's life change a delta after the one that takes the item off the stack
   * (a loaded host split Sorin's +1 into three deltas over 212 ms), and a hit needs both. A life change
   * with no resolution of its own takes this one only when it carries a face hit from the same source
   * card: Forge fires that hit with the life loss (`Player.java`'s `addDamageAfterPrevention`), so a
   * payment or a drain from anything else never borrows it.
   */
  let lastResolution: { item: StackEntry; origin: Boxed | null; hue: ManaColor | null; at: number } | null = null;

  /** {@link lastResolution}, when this player's face hits name its source and it is recent enough. */
  function carriedResolution(faceHits: readonly FaceHit[]): { item: StackEntry; origin: Boxed; hue: ManaColor | null } | null {
    const last = lastResolution;
    if (last === null || Date.now() - last.at > RESOLUTION_CARRY_MS) return null;
    const source = last.item.sourceCardId;
    if (source === null || !faceHits.some((h) => h.sourceId === source)) return null;
    // Where it flew from may have been redrawn since: where the source is now, else nothing travels.
    const origin = last.origin instanceof Element && !last.origin.isConnected ? sourceOf(last.item) : last.origin;
    return origin === null ? null : { item: last.item, origin, hue: last.hue };
  }

  function revealLink(revealed: Revealed, waitMs: number): { at: Boxed | null; waitMs: number } {
    const first = revealed.cardIds[0];
    return { at: first === undefined ? null : revealedCard(first), waitMs };
  }

  /**
   * The reveal this resolution made: directly, when it arrived while the item was on the stack (where
   * its card is, and how long its beat still runs) — else, failing that, the reveal already linked to
   * ANOTHER item sharing this one's source card, consumed once. A reflexive trigger (Calibrated Blast:
   * telemetry) is new in the frame it resolves — `firstSeen` holds nothing for it, so
   * it never links its own reveal by timing — but it shares its source with the spell whose resolution
   * caused the reveal; its own beat is long over by then, so it waits no further (`waitMs: 0`). `waitMs` is on
   * the resolution's clock (`tempo`).
   */
  function revealOf(item: StackEntry | undefined, revealed: Revealed | undefined, tempo: number): { at: Boxed | null; waitMs: number } | null {
    if (item === undefined) return null;
    if (revealed !== undefined) {
      const put = firstSeen.get(item.id);
      if (put !== undefined && revealed.at >= put - SAME_PAINT_MS) {
        if (item.sourceCardId !== null) revealedBySource.set(item.sourceCardId, revealed);
        // What is left of its beat, on the resolution's clock.
        return revealLink(revealed, Math.max(0, REVEAL_BEAT_MS - (Date.now() - revealed.at) * tempo));
      }
    }
    if (item.sourceCardId === null) return null;
    const fromSource = revealedBySource.get(item.sourceCardId);
    if (fromSource === undefined) return null;
    revealedBySource.delete(item.sourceCardId);
    return revealLink(fromSource, 0);
  }

  /**
   * A reveal's cards on the board wear {@link REVEAL_BEAT_ATTR} while its beat runs (`numbers.css`): the card
   * is seen before what it causes. Again on every view inside the beat, since a card that moves (Sorin's
   * revealed top card, into its owner's hand) is a new element where it lands. At the tempo of the resolution it
   * belongs to.
   */
  function markReveal(revealed: Revealed | undefined, tempo: number): void {
    if (revealed === undefined) return;
    const left = revealed.at + REVEAL_BEAT_MS / tempo - Date.now();
    if (left <= 0) return;
    for (const id of revealed.cardIds) {
      const el = canvas.querySelector(`[data-board-card="${id}"]`);
      if (el !== null) markBeat(el, tempo, left);
    }
  }

  /** `el` wears {@link REVEAL_BEAT_ATTR} for `ms`, at `tempo`; a card already wearing it keeps its own. */
  function markBeat(el: Element, tempo: number, ms: number): void {
    if (el.hasAttribute(REVEAL_BEAT_ATTR)) return;
    markTempo(el, tempo);
    el.setAttribute(REVEAL_BEAT_ATTR, '');
    mark(el);
    schedule(() => el.removeAttribute(REVEAL_BEAT_ATTR), ms);
  }

  /**
   * One hit's clip: a mark from `from` to `to` set off at `delayMs`, then `land` — at once under reduced motion, where
   * only the flash is drawn. The view waits on it `heldMs` from `delayMs`. Every length is on the instance's clock (`ctx.tempo`).
   * `retarget` finds where it lands again when `to` is no longer drawn by its beat: a card that left its row in a
   * view after this one is its kept gap, and its stand-in, by then.
   */
  function hit(
    from: Boxed,
    to: Element,
    key: string,
    colour: NumberColour,
    delayMs: number,
    land: () => void,
    hue: ManaColor | null,
    amount: number,
    ctx: MotionContext,
    heldMs: number,
    retarget?: () => Element | null,
  ): Timed {
    const { tempo } = ctx;
    const power = damagePower(amount);
    const ms = HIT_MS;
    const root = overlay();
    if (root === null || ctx.reduced) return at(delayMs, moment(() => (flash(to, colour, tempo), land()), heldMs));
    return at(delayMs, moment(() => {
      const target = to.isConnected ? to : (retarget?.() ?? null);
      if (target === null) return land();
      const box = root.getBoundingClientRect();
      // A card leaving is drawn as its copy over the kept gap (`departures.ts`): aim at the card, not the gap.
      const leavingId = target.getAttribute(LEAVING_GAP_ATTR);
      const end = centreIn((leavingId === null ? null : root.querySelector(`[${DEPARTURE_ATTR}="${leavingId}"]`)) ?? target, box);
      const look = colour === 'danger' ? 'bolt' : 'heal';
      const ball = fly(centreIn(from, box), end, key, look, ms, hue ?? 'C', power, ctx);
      schedule(() => {
        ball.cancel();
        impact(end, look, key, hue ?? 'C', power, ctx);
        // A spell's own blow shakes the table too (`boltShakePx`).
        if (look === 'bolt') shakes.add(shake(canvas, boltShakePx(amount), key, ctx).cancel);
        flash(target.isConnected ? target : (retarget?.() ?? target), colour, tempo);
        land();
      }, ms / tempo);
    }, heldMs));
  }

  /**
   * A blow with no projectile (combat damage): a crash where it lands — dust and rocks, not fire — and
   * the table shaking, as heavy as the damage: the crash by `damagePower` (`crash.ts`), the table as a
   * landing of that power moves it (`entries.ts`'s `entryWeight`, the one curve). At `at` when given
   * (where two cards meet), else on `to`. A charge's blow (`charger`, the size of the card that struck)
   * is a landing's quake (`quake.ts`) less its cracks: from 8 the cards around it are knocked away, as a
   * big creature's landing knocks them, but the table cracks only under a landing (a crack out of the
   * struck player's portrait looks wrong); two creatures' blow only shakes it, the
   * rammers being out on the table.
   */
  function bang(to: Element, key: string, amount: number, ctx: MotionContext, at: Point | null = null, share = 1, charger: { w: number; h: number } | null = null): void {
    const root = overlay();
    if (root === null || ctx.reduced) return;
    const point = at ?? centreIn(to, root.getBoundingClientRect());
    crash(point, damagePower(amount), key, share, ctx);
    const weight = entryWeight(amount);
    if (charger === null) {
      shakes.add(shake(canvas, weight.shakePx, key, ctx).cancel);
      return;
    }
    const box = root.getBoundingClientRect();
    shakes.add(quake(canvas, { x: box.left + point.x, y: box.top + point.y, ...charger }, { ...weight, cracks: null }, key, null, ctx).cancel);
  }

  /**
   * Where an entry's stand-in starts: the graveyard pile it left; a card's size at the middle of the hand
   * or library it left (`board-dom.ts`'s `zoneBoxOf`: the hand is a whole row of cards and the library a
   * count, and the stand-in starts the size of what it starts from); where the stack drew it. Null for
   * exile and tokens, which appear over their slot.
   */
  function entryFrom(origin: Arrival['origin'], from: Boxed | null, fromPlayerId: number | null, card: Element): Pick<Element, 'getBoundingClientRect'> | null {
    if (origin === 'graveyard') return fromPlayerId === null ? null : zoneBoxOf(canvas, fromPlayerId, origin);
    let box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> | null = null;
    if (origin === 'stack' && from !== null) box = boxOf(from);
    const zone = (origin === 'hand' || origin === 'library') && fromPlayerId !== null ? zoneBoxOf(canvas, fromPlayerId, origin) : null;
    if (zone !== null) {
      const mid = centre(boxOf(zone));
      const c = card.getBoundingClientRect();
      box = { left: mid.x - c.width / 2, top: mid.y - c.height / 2, width: c.width, height: c.height };
    }
    if (box === null) return null;
    const at = box;
    return { getBoundingClientRect: () => DOMRect.fromRect(at) };
  }

  /**
   * A permanent from nowhere visible (a card out of a library) travels from `from` into its slot and
   * lands as heavy as its `heft`, as a played card lands; in place when there is nowhere to come
   * from. Every other origin plays its own motion as one stand-in (`entries.ts`): raised out of a
   * graveyard, blinked back from exile, released as a token, and off the stack (`from`, where the
   * stack drew it) or out of a hand (its owner's hand) as a cast card lands — Fast Mode: the landing
   * alone, no climb to the hang point. Returns its clip, set off at `delayMs`.
   */
  function arrive(
    cardId: number,
    source: number | null,
    from: Boxed | null,
    delayMs: number,
    origin: Arrival['origin'],
    heft: number,
    fromPlayerId: number | null,
    ctx: MotionContext,
  ): Timed {
    const { tempo } = ctx;
    const el = battlefieldCard(canvas, cardId);
    if (el === null) return hold(0);
    const root = overlay();
    if (origin !== 'other' && root !== null && !ctx.reduced) {
      const weight = entryWeight(heft);
      const unmark = markArriving(el, source);
      markTempo(el, tempo);
      mark(el);
      return at(delayMs, moment(() => {
        // React may have drawn the row again meanwhile: the card as it is drawn now.
        const now = el.isConnected ? el : battlefieldCard(canvas, cardId);
        if (now === null) return unmark();
        const arrived = markArriving(now, source);
        markTempo(now, tempo);
        mark(now);
        const key = `entry:${cardId}`;
        const run = fast()
          ? playLanding(canvas, now, weight, key, ctx)
          : playEntry({ board: canvas, card: now, from: entryFrom(origin, from, fromPlayerId, now), motion: entryMotionFor(origin), weight, key }, ctx);
        views.add(run);
        void run.finished.then(() => (views.delete(run), arrived()));
      }));
    }
    const unmark = markArriving(el, source);
    markTempo(el, tempo);
    mark(el);
    const settle = (): void => {
      unmark();
      el.removeAttribute(CAST_LANDING_ATTR);
    };
    if (from === null || ctx.reduced) {
      // Fades in where it is (`numbers.css`), from the moment its beat comes.
      el.setAttribute(CAST_LANDING_ATTR, '');
      return at(delayMs, moment(() => (el.removeAttribute(CAST_LANDING_ATTR), schedule(settle, ARRIVE_FADE_MS / tempo))));
    }
    el.setAttribute(CAST_LANDING_ATTR, '');
    return at(delayMs, moment(() => {
      // React may have drawn the row again meanwhile: the card as it is drawn now.
      const now = el.isConnected ? el : battlefieldCard(canvas, cardId);
      if (now === null) return settle();
      const arrived = markArriving(now, source);
      markTempo(now, tempo);
      mark(now);
      now.removeAttribute(CAST_LANDING_ATTR);
      const ghost = parkedGhost(canvas, cardId);
      if (ghost === null) return settle();
      ghost.removeAttribute(ARRIVING_ATTR);
      landCastGhost(canvas, null, ghost, centre(boxOf(from)), now, landingWeight(heft), ctx);
      schedule(arrived, GLIDE_MS / tempo);
    }));
  }

  /** Where a card's hit lands: its row card, else the gap its row keeps while it leaves. */
  function hitTarget(cardId: number): HTMLElement | null {
    return battlefieldCard(canvas, cardId) ?? canvas.querySelector<HTMLElement>(`[${LEAVING_GAP_ATTR}="${cardId}"]`);
  }

  /**
   * Draws a view's beats. Every length here is on the instance's own clock (`./tempo.ts`), which runs `tempo` times
   * the wall's: a beat's timer, a note of when something lands, and what each effect is handed are wall time.
   */
  function apply(view: BoardView, diff: ViewDiff, before: BoardView | null, revealed: Revealed | undefined, flights: readonly PileFlight[], tempo: number): void {
    const c = applyContext(view, diff, before, revealed, flights, tempo);
    const { item, reveal, origin, effects, startMs, stage, ctx, parts, play, count, sounds, combat } = c;
    applyLife(c);
    applyPT(c);
    applyArrivals(c);
    applyDeaths(c);
    applyRams(c);
    for (const later of c.afterBlows) later();
    if (millsIn(flights).length > 0) stage?.cue(CUE.mill, view.seq, Date.now() + startMs / tempo);
    /** When something on this instance's clock happens, on the wall's. */
    const wall = (ms: number): number => Date.now() + ms / tempo;
    if (c.firstCardImpact !== null) stage?.cue(CUE.card, view.seq, wall(c.firstCardImpact));
    stage?.cue<readonly BoardSound[]>(CUE.sounds, view.seq, sounds.map((s) => ({ role: s.role, at: wall(s.ms), intensity: s.intensity, mine: s.mine, colourCell: s.colourCell ?? null })));
    if (c.firstExit !== null) stage?.cue(CUE.exit, view.seq, wall(c.firstExit));
    if (item !== undefined && effects) stage?.cue(CUE.effects, item.id, Math.max(Date.now() + together(parts).endsInMs, wall(Math.max(startMs, c.flightsEnd))));
    if (item !== undefined) noteResolvedTempo(item.id, tempo);
    // The other seat's attack is seen before anything after it is drawn (`live/pace.ts` waits on this beat).
    if (diff.attacks.length > 0 && !fast()) {
      // Nothing draws the attack's beat: the view holds the board for it.
      play(hold(ATTACK_BEAT_MS));
      host.report?.({ what: 'attack', attackers: diff.attacks.length, beatMs: Math.round(ATTACK_BEAT_MS / tempo) });
    }
    // What waits on these beats goes at their 90% (`../motion.ts`'s `UNLOCK_AT`); the result screen waits for them all.
    const drawn = drawing(parts, stage);
    if (drawn.endsInMs > 0) stage?.track(drawn, { root: canvas });
    if (c.firstLifeLand !== null) stage?.cue(CUE.life, view.seq, wall(c.firstLifeLand));
    if (diff.pt.length > 0) host.report?.({ what: 'pt', resolved: item?.id ?? -1, changes: diff.pt.length, staggered: c.ptStaggered, motion: !ctx.reduced });
    if (count.beat > 0 || count.bolt > 0 || reveal !== null || diff.departures.length > 0 || (combat?.rams.length ?? 0) > 0) {
      host.report?.({
        what: 'beats',
        resolved: item?.id ?? -1,
        source: item?.sourceCardId ?? -1,
        // How fast this instance was drawn (`./tempo.ts`); `from` says whether a reveal went first.
        tempo,
        revealWaitMs: Math.round(startMs),
        from: reveal !== null ? 'reveal' : origin === null ? 'none' : 'source',
        hits: count.bolt,
        forgeHits: diff.hits.length,
        rams: combat?.rams.length ?? 0,
        ramsDrawn: c.ramsDrawn,
        attackLeadMs: Math.round(c.attackLeadMs),
        arrivals: diff.arrivals.length,
        fromMaker: c.fromMaker,
        departures: diff.departures.length,
        totalMs: Math.round(drawn.endsInMs),
        motion: !ctx.reduced,
      });
    }
  }

  /** What a view's steps share (`applyLife` … `applyRams`), built as `apply` starts: every length is on the view's own clock. */
  function applyContext(view: BoardView, diff: ViewDiff, before: BoardView | null, revealed: Revealed | undefined, flights: readonly PileFlight[], tempo: number) {
    const item = diff.resolved[0];
    const reveal = revealOf(item, revealed, tempo);
    // The card the hits leave glows for a beat from the moment the resolution is drawn, so they always leave it
    // glowing: drawn with little or none of its reveal's beat left (a slow client, or a reflexive trigger's borrowed
    // reveal), the reveal is still seen before the damage.
    if (reveal !== null && reveal.at instanceof Element && canvas.contains(reveal.at)) markBeat(reveal.at, tempo, REVEAL_BEAT_MS / tempo);
    const origin = reveal?.at ?? sourceOf(item);
    const effects =
      diff.life.length + diff.hits.length + diff.departures.length + diff.arrivals.length + flights.length + diff.pt.length + diff.damage.filter((c) => c.to > c.from).length > 0;
    // What it does starts at once (a reveal's beat aside); the spell waits on the stack meanwhile and goes last (`placed.ts`).
    const startMs = reveal?.waitMs ?? 0;
    /**
     * A hit is drawn in its spell's colour: the resolving card's first colour, colourless for none — a
     * land's as its sounds take it, from what it makes, so a land that makes red deals red damage
     * (`sound-events.ts`'s `cardColours`).
     */
    const sourceOnBoard = item?.sourceCardId == null ? undefined : battlefieldEntry(before, item.sourceCardId)?.card;
    const spellHue = item?.sourceCard == null ? null : ((cardColours(item.sourceCard, sourceOnBoard?.choices)[0] as ManaColor | undefined) ?? null);
    if (item !== undefined) lastResolution = { item, origin, hue: spellHue, at: Date.now() };
    /** The beats and bolts drawn: bolts go one after another, far enough apart that each one's slam (and the death it causes) reads on its own, never every card going at once. */
    const count = { beat: 0, bolt: 0 };
    const nextDelay = (): number => startMs + count.beat++ * BEAT_STAGGER_MS;
    const nextBolt = (): number => startMs + count.bolt++ * BOLT_STAGGER_MS;
    /** The view's timeline, each part set off as it is reached, on this instance's clock: its length is theirs. */
    const stage = Stage.of(canvas);
    const ctx = motionContext(overlay() ?? canvas, { tempo });
    const parts: Running[] = [];
    const play = (clip: Timed): void => void parts.push(clip(ctx));
    const leaving = new Map(diff.departures.map((d) => [d.cardId, d]));
    /** When the hit on each card that is leaving lands: it dies when it is struck. */
    const fatalLand = new Map<number, number>();
    /** The sounds only this drawing knows the moment of (a charge, a blow, a crack), in ms from now. */
    const sounds: { role: string; ms: number; intensity: number; mine: boolean; colourCell?: string | null }[] = [];
    /**
     * Each ball is heard as it slams in, once per target, an impact as each fireball hits: on the caster's side, a spell's with its
     * colour's spell cell on top, as `sound-events.ts` layers the resolve.
     */
    const caster = before?.players.find((p) => p.name === item?.controllerName) ?? before?.players.find((p) => p.id === before.activePlayerId);
    const spellCell = item === undefined || item.isAbility || item.sourceCard === null ? null : `${colourRow(cardColours(item.sourceCard, sourceOnBoard?.choices))}|spell`;
    const boltSound = (landsAt: number, amount: number): void => {
      sounds.push({ role: 'g.spell-hit', ms: landsAt, intensity: damagePower(amount), mine: caster?.isViewer === true, colourCell: spellCell });
    };
    /** Whether `cardId` stood on the viewer's side of the table: whose sound it is. */
    const viewers = (cardId: number): boolean =>
      onOwnBattlefield(view, cardId) || diff.departures.some((d) => d.cardId === cardId && view.players.find((p) => p.id === d.playerId)?.isViewer === true);

    /*
     * Combat: each creature rams what it hit (`ram.ts`, `planRams`), and what it hit is hit — the
     * impact, a death, a player's life — as it strikes. Outside a resolution only: what resolved draws
     * its bolts instead. Fast Mode and reduced motion draw no ram, and every hit lands at once.
     */
    // A card struck is a creature if it was one before the blow or still is after (one that died of it is gone after).
    const creatures = new Set([before, view].flatMap((v) => v?.players.flatMap((pl) => pl.battlefield.filter((c) => c.card.typeLine.includes('Creature')).map((c) => c.id)) ?? []));
    const combat =
      origin === null && !fast() && !ctx.reduced && overlay() !== null
        ? planRams(diff.hits, diff.faceHits, (id) => leaving.has(id) || battlefieldCard(canvas, id) !== null, (id) => creatures.has(id))
        : null;
    return {
      view, diff, before, flights, tempo, item, reveal, origin, effects, startMs, spellHue, stage, ctx, parts, play, count, nextDelay, nextBolt, leaving, fatalLand, sounds, boltSound, viewers, combat,
      /** What the view drew, for its report: the P/T changes staggered, the arrivals from a maker, when the pile flights land, the rams drawn, and the least time a rammer's attack had been on screen when its ram set off (-1 for none). */
      ptStaggered: 0, fromMaker: 0, flightsEnd: 0, ramsDrawn: 0, attackLeadMs: -1,
      /** A combat blow's life landings, scheduled after the rams' blows so a timer due at the same moment fires second. */
      afterBlows: [] as (() => void)[],
      /** When the first hit on a player lands (its life total's sound waits for it), the first hit on a card, and the first permanent starts leaving (the damage and death sounds wait for them). */
      firstLifeLand: null as number | null, firstCardImpact: null as number | null, firstExit: null as number | null,
    };
  }
  type ApplyContext = ReturnType<typeof applyContext>;

  /** A view's hits as they land: each player's life, then Forge's own hits on cards. */
  function applyLife(c: ApplyContext): void {
    const { diff, before, view, tempo, item, origin, spellHue, ctx, play, nextBolt, leaving, fatalLand, combat, boltSound, afterBlows } = c;
    /** The players a ram strikes, this view. */
    const charged = new Set(diff.faceHits.filter((h) => combat?.hitAt.has(h.seq) === true).map((h) => h.playerId));

    /** A card as it stood on a battlefield in this fight, and whose: in `before`, else in the view just drawn. */
    const fought = (cardId: number) => battlefieldEntry(before, cardId) ?? battlefieldEntry(view, cardId);
    /**
     * `playerId`'s own sources that struck in this combat (see the header's "A life gain in combat"):
     * lifelink-tagged ones win when any are, else every source of theirs that landed a blow this view.
     */
    const gainSourcesAt = (playerId: number): { cardId: number; at: number; amount: number }[] => {
      if (combat === null) return [];
      const struck = [
        ...diff.hits.map((h) => ({ seq: h.seq, cardId: h.sourceId, amount: h.amount })),
        ...diff.faceHits.map((h) => ({ seq: h.seq, cardId: h.sourceId, amount: h.amount })),
      ];
      const bySource = new Map<number, { cardId: number; at: number; amount: number }>();
      for (const h of struck) {
        if (h.cardId === null || fought(h.cardId)?.player.id !== playerId) continue;
        const at = combat.hitAt.get(h.seq);
        if (at === undefined) continue;
        const prior = bySource.get(h.cardId);
        if (prior === undefined || h.amount > prior.amount) bySource.set(h.cardId, { cardId: h.cardId, at, amount: h.amount });
      }
      const all = [...bySource.values()];
      const lifelinkers = all.filter((s) => hasKeyword(fought(s.cardId)?.card.keywords, 'lifelink'));
      return lifelinkers.length > 0 ? lifelinkers : all;
    };

    for (const change of diff.life) {
      const face = faceBox(canvas, change.playerId);
      if (face === null) continue;
      const delta = change.to - change.from;
      /** This player's damage instances this view, by Forge's own seq (`diff.faceHits`). */
      const faceHitsHere = diff.faceHits.filter((h) => h.playerId === change.playerId);
      // Until its first instance lands, the counter still reads what it read before the resolution (or the ram).
      const span = face.querySelector<HTMLElement>('[data-testid="life"]');
      if (span !== null) span.textContent = String(change.from);
      /**
       * Each instance lands whole, in order (`lifeChunks`): the counter moves by it at once, each its own
       * order so a hit still in flight from an older change never writes over a newer total.
       */
      const landChunk = (before: number, chunk: LifeChunk): (() => void) => {
        const order = ++lifeOrder;
        return () => landLife(change.playerId, change.from + before + chunk.delta, chunk.delta, order, tempo);
      };
      if (charged.has(change.playerId) && combat !== null) {
        /*
         * One number counts the loss up blow by blow, from Forge's own per-source hits as each attacker
         * strikes, and the counter lands each blow whole with it.
         */
        const blows = faceHitsHere.flatMap((h) => {
          const at = combat.hitAt.get(h.seq);
          return at === undefined ? [] : [{ at, amount: h.amount }];
        });
        const chunks = lifeChunks(delta, blows, RAM_STAGGER_MS);
        const firstAt = chunks[0]!.at;
        if (c.firstLifeLand === null || firstAt < c.firstLifeLand) c.firstLifeLand = firstAt;
        let update: (delta: number) => void = () => undefined;
        let running = 0;
        chunks.forEach((chunk, i) => {
          const before = running;
          running += chunk.delta;
          const total = running;
          const landed = landChunk(before, chunk);
          // Timed once the blows are (`afterBlows`): at the same moment, the blow draws first and its number after.
          afterBlows.push(() => play(at(chunk.at, moment(() => {
            landed();
            if (i === 0) update = spawn({ anchorKey: `face:${change.playerId}`, at: face, delta: total, holdMs: chunks[chunks.length - 1]!.at - firstAt, tempo });
            else update(total);
          }))));
        });
        continue;
      }
      const gainSources = delta > 0 ? gainSourcesAt(change.playerId) : [];
      if (gainSources.length > 0) {
        const landAt = Math.max(...gainSources.map((s) => s.at));
        if (c.firstLifeLand === null || landAt < c.firstLifeLand) c.firstLifeLand = landAt;
        let left = gainSources.length;
        const landed = landChunk(0, { at: 0, delta });
        for (const source of gainSources) {
          const from = hitTarget(source.cardId) ?? face;
          // The view waits for the last blow that gains, not for its mote to fly in.
          play(hit(
            from,
            face,
            `lifelink:${source.cardId}:${change.playerId}`,
            'success',
            source.at,
            () => {
              // Forge reports a combat's lifelink as one gain: it lands once, at the last mote in.
              if (--left > 0) return;
              landed();
              spawn({ anchorKey: `face:${change.playerId}`, at: face, delta, tempo });
            },
            null,
            source.amount,
            ctx,
            landAt - source.at,
          ));
        }
        continue;
      }
      // In the order Forge dealt them: an ordinal is all the timing a resolution's instances need.
      const chunks = lifeChunks(
        delta,
        faceHitsHere.map((h, i) => ({ at: i, amount: h.amount })),
        1,
      );
      let running = 0;
      chunks.forEach((chunk, i) => {
        const before = running;
        running += chunk.delta;
        const landed = landChunk(before, chunk);
        const land = (): void => {
          landed();
          spawn({ anchorKey: `face:${change.playerId}`, at: face, delta: chunk.delta, tempo });
        };
        const carried = item === undefined ? carriedResolution(faceHitsHere) : null;
        const hitItem = item ?? carried?.item;
        const hitOrigin = item === undefined ? (carried?.origin ?? null) : origin;
        if (hitOrigin === null || hitItem === undefined) {
          // Nothing travels (a payment, Fast Mode, reduced motion): each instance in turn, Fast Mode all at once.
          play(at(fast() ? 0 : i * BOLT_STAGGER_MS, moment(land)));
          return;
        }
        const delay = nextBolt();
        if (c.firstLifeLand === null) c.firstLifeLand = delay + HIT_MS;
        // Seeded by the resolution too (the stack item's own id), so every cast flies its own
        // arc — the same key on both screens; a later instance of the same resolution adds its index.
        const key = i === 0 ? `player:${change.playerId}:${hitItem.id}` : `player:${change.playerId}:${hitItem.id}:${i}`;
        play(hit(hitOrigin, face, key, lifeColour(chunk.delta), delay, land, item === undefined ? (carried?.hue ?? null) : spellHue, Math.abs(chunk.delta), ctx, HIT_MS));
        if (chunk.delta < 0) boltSound(delay + HIT_MS, -chunk.delta);
      });
    }
    /*
     * Forge's own hits (`EffectJournal.java`'s `damage`): a creature that took lethal damage is already in
     * its graveyard in this view, so this is the only word that it was hit. From what resolved, else
     * from the source on a battlefield (an attacker, a blocker), else where it lands.
     */
    for (const h of diff.hits) {
      const target = hitTarget(h.cardId);
      if (target === null) continue;
      const departure = leaving.get(h.cardId);
      // Its badge keeps the damage it had until the hit lands: Forge marks a wipe's damage before any of it is drawn.
      const wasDamage = before?.players.flatMap((pl) => pl.battlefield).find((c) => c.id === h.cardId)?.damage;
      if (wasDamage !== undefined) host.holdDamage?.(h.cardId, wasDamage);
      // No number: the slam is the hit — what is left of its toughness is the badge's.
      const land = (): void => {
        if (wasDamage !== undefined) host.releaseDamage?.(h.cardId);
        flash(hitTarget(h.cardId) ?? target, 'danger', tempo);
        hitsDue.delete(h.cardId);
        host.strike?.(h.cardId);
      };
      const key = `card:${h.cardId}:${h.seq}`;
      // A projectile only from what resolved: combat damage is a crash, as its rammer strikes.
      const delay = origin === null ? (combat?.hitAt.get(h.seq) ?? 0) : nextBolt();
      const landsAt = origin === null ? delay : delay + HIT_MS;
      if (departure !== undefined) fatalLand.set(h.cardId, Math.max(fatalLand.get(h.cardId) ?? 0, landsAt));
      hitsDue.set(h.cardId, { at: Math.max(hitsDue.get(h.cardId)?.at ?? 0, Date.now() + landsAt / tempo), tempo });
      if (c.firstCardImpact === null || landsAt < c.firstCardImpact) c.firstCardImpact = landsAt;
      if (origin === null) {
        play(at(delay, moment(() => {
          // A rammed hit's crash is its ram's (below): one per blow, where the two cards meet.
          if (!combat?.hitAt.has(h.seq)) bang(target, key, h.amount, ctx);
          land();
        })));
      } else {
        play(hit(origin, target, key, 'danger', delay, land, spellHue, h.amount, ctx, HIT_MS, () => hitTarget(h.cardId)));
        boltSound(landsAt, h.amount);
      }
    }
  }

  /** What power and toughness moved, each held to its glint. */
  function applyPT(c: ApplyContext): void {
    const { diff, item, startMs, ctx, play, nextDelay } = c;
    /*
     * Power and toughness (`./pt-impact.ts`): the creature's card glints along its edge, up from the bottom for a
     * gain and down from the top for a loss, and its badge rolls to the new numbers at that moment, holding the old
     * ones until then. What a resolution changed glints one card after another, a beat apart (battle cry down the
     * line of attackers); a change nothing resolved (a lord's static, the cleanup) glints on every card at once.
     */
    for (const change of diff.pt) {
      if (ptBadge(canvas, change.cardId) === null) continue;
      host.holdPT?.(change.cardId, change.from);
      const land = (): void => {
        host.releasePT?.(change.cardId);
        const root = overlay();
        const card = battlefieldCard(canvas, change.cardId);
        if (root !== null && card !== null) glintCard(card.querySelector('.board-card__face') ?? card, change, ctx);
        const badge = ptBadge(canvas, change.cardId);
        if (badge !== null) impactBadge(badge, change, schedule, ctx);
      };
      const delay = item === undefined ? startMs : nextDelay();
      if (item !== undefined) c.ptStaggered += 1;
      play(at(delay, moment(land, PT_IMPACT_MS)));
    }
  }

  /** What arrived on a battlefield, each from where it came. */
  function applyArrivals(c: ApplyContext): void {
    const { diff, item, ctx, play, nextDelay } = c;
    for (const arrival of diff.arrivals) {
      const maker = arrival.source === null ? null : battlefieldCard(canvas, arrival.source);
      if (maker !== null) c.fromMaker += 1;
      const delay = nextDelay();
      const weight = entryWeight(arrival.heft);
      // An arrival's budget whichever way it is drawn: Fast Mode's landing, reduced motion's fade and a played card's trip end sooner.
      play(hold(delay + entryDurationMs(entryMotionFor(arrival.origin === 'other' ? 'stack' : arrival.origin), weight)));
      // Off the stack: from where the stack drew its spell, read now — `placed.ts` takes that card away in this same commit.
      // Out of a hand, a graveyard or a library: from that zone (`entryFrom`), never its maker (Solemn Simulacrum's land comes out of the deck).
      const from = arrival.stackItemId !== undefined ? stackBox(arrival.stackItemId) : (maker ?? sourceOf(item));
      play(arrive(arrival.cardId, arrival.source, from, delay, arrival.origin, arrival.heft, arrival.fromPlayerId ?? null, ctx));
    }
  }

  /** What flew between a library and a pile, and what left the battlefield, each at its beat. */
  function applyDeaths(c: ApplyContext): void {
    const { diff, view, flights, tempo, startMs, spellHue, play, fatalLand, sounds, viewers } = c;
    /*
     * Cards fly between a library and a pile as the effects start (milled, exiled off the top, put back). The spell
     * waits for them on the stack, but nothing else does: they are where they went already, and Forge sends one mill in more than one
     * frame (measured, Glimpse the Unthinkable: nine cards, then the tenth with the resolution), whose second frame
     * a hold would keep from the other seat's screen until the first run had landed.
     */
    c.flightsEnd = flights.length === 0 ? 0 : pileFlights.fly(flights, startMs, tempo);
    /*
     * What left the battlefield goes at its beat: what a hit killed the moment that hit lands, everything
     * else (destroyed, sacrificed, exiled) as the effects start.
     */
    const exits: { departure: Departure; delayMs: number; tempo: number }[] = [];
    for (const dep of diff.departures) {
      // Why it died: Forge's word, else a hit drawn here killed it, else unknown (`departures.ts`'s `exitMotionFor`).
      const said = view.deathCauses?.get(dep.cardId);
      // A hit an earlier view drew at it, still to land (`hitsDue`): due by now, perhaps, on a page running late.
      const due = hitsDue.get(dep.cardId);
      const dueMs = due === undefined ? undefined : Math.max(0, due.at - Date.now()) * tempo;
      const cause = said !== undefined ? departureCause(said) : fatalLand.has(dep.cardId) || dueMs !== undefined ? 'damage' : undefined;
      const departure: Departure = { ...dep, ...(cause === undefined ? {} : { cause }), ...(spellHue === null ? {} : { hue: spellHue }) };
      const hitAt = fatalLand.get(departure.cardId) ?? dueMs;
      // It leaves at the tempo of what killed it: a wipe's later deaths are its instance's, not a view of their own.
      const exitTempo = fatalLand.has(departure.cardId) ? tempo : (due?.tempo ?? tempo);
      const delay = fast() ? 0 : (hitAt ?? startMs);
      if (c.firstExit === null || delay < c.firstExit) c.firstExit = delay;
      // The departure `host.leave` draws, at the tempo of what killed it.
      play(hold(delay + (exitMs(departure) * tempo) / exitTempo));
      // Killed by a hit drawn here: it goes as that hit lands (`strike`); its due time, a little late, only should it never.
      exits.push({ departure, delayMs: delay / tempo + (hitAt === undefined || fast() ? 0 : STRIKE_SLACK_MS), tempo: exitTempo });
      if (exitMotionFor(departure) === 'shatter') {
        const killedBy = Math.max(0, ...diff.hits.filter((h) => h.cardId === departure.cardId).map((h) => h.amount));
        sounds.push({ role: 'g.crumble', ms: delay, intensity: damagePower(killedBy), mine: viewers(departure.cardId) });
      }
    }
    if (exits.length > 0) host.leave?.(exits);
  }

  /** Combat's rams: every box measured first, then each ram drawn. */
  function applyRams(c: ApplyContext): void {
    const { tempo, ctx, parts, play, leaving, sounds, viewers, combat } = c;
    // After the departures: a creature that died in the fight rams as its departure's stand-in.
    const root = overlay();
    const rammers = new Set((combat?.rams ?? []).map((r) => r.sourceId));
    // The chargers form up together, at the first one's start, in a fan around the player or the card each attacks,
    // and each bends its charge out from the pack (`bendOf`).
    const chargers = (combat?.rams ?? []).filter((r) => r.kind === 'charge');
    const chargeStart = chargers.length === 0 ? 0 : Math.min(...chargers.map((r) => r.delayMs));
    const fanned = new Map<number, Point>();
    const bent = new Map<number, -1 | 1>();
    const struckEl = (target: RamPlan['target']): HTMLElement | null =>
      'playerId' in target ? faceBox(canvas, target.playerId) : (root?.querySelector<HTMLElement>(`[${DEPARTURE_ATTR}="${target.cardId}"]`) ?? hitTarget(target.cardId));
    const packOf = (target: RamPlan['target']): string => ('playerId' in target ? `fan:${target.playerId}` : `fan:card:${target.cardId}`);
    if (root !== null) {
      const packs = new Map<string, RamPlan[]>();
      for (const r of chargers) packs.set(packOf(r.target), [...(packs.get(packOf(r.target)) ?? []), r]);
      for (const [key, members] of packs) {
        const at = struckEl(members[0]!.target);
        const boxes = members.map((r) => root.querySelector<HTMLElement>(`[${DEPARTURE_ATTR}="${r.sourceId}"]`) ?? battlefieldCard(canvas, r.sourceId));
        if (at === null || boxes.some((b) => b === null)) continue;
        const froms = boxes.map((b) => boxIn(b!, root));
        const to = boxIn(at, root);
        const spots = fanOf(froms, to, key, boxIn(root, root));
        const sides = bendOf(froms.map((b, i) => ({ x: b.x + spots[i]!.x, y: b.y + spots[i]!.y })), to);
        members.forEach((r, i) => {
          fanned.set(r.sourceId, spots[i]!);
          bent.set(r.sourceId, sides[i]!);
        });
      }
    }
    /** A ram's or a blast's part of the view, held to its plan's length: a crumple's own part ends at the blow, and a blast with no stand-in draws nothing. */
    const keep = (run: Running, untilMs: number): void => void (parts.push(run), play(hold(untilMs)));
    // Every ram's boxes first, then the rams: each one draws a copy, and a box read after a copy is
    // drawn lays the page out again — once per creature, the attack's longest frames.
    const measured = (combat?.rams ?? []).flatMap((plan) => {
      const source = root?.querySelector<HTMLElement>(`[${DEPARTURE_ATTR}="${plan.sourceId}"]`) ?? battlefieldCard(canvas, plan.sourceId);
      const target = struckEl(plan.target);
      if (root === null || source === null || target === null) return [];
      return [{ plan, source, target, from: boxIn(source, root), to: boxIn(target, root) }];
    });
    // One crash per blow: a pair that meets is one blow, drawn by whichever of the two rams first.
    const planned = combat?.rams ?? [];
    const partnerFirstOf = (plan: RamPlan): boolean =>
      plan.kind === 'meet' && planned.indexOf(plan) > planned.findIndex((r) => 'cardId' in plan.target && r.sourceId === plan.target.cardId);
    // The combat's crashes share one budget of rocks and dust (`@hadoku/ui-shell/motion`'s `particles.ts`).
    const crashShare = particleShare(measured.filter((m) => !partnerFirstOf(m.plan)).reduce((n, m) => n + crashParticles(damagePower(m.plan.amount)), 0));
    for (const { plan, source, target, from, to } of measured) {
      const struck = 'cardId' in plan.target ? plan.target.cardId : null;
      if (root === null) continue;
      c.ramsDrawn += 1;
      const lead = Date.now() + plan.delayMs / tempo - (attackingSince.get(plan.sourceId) ?? Date.now());
      c.attackLeadMs = c.attackLeadMs === -1 ? lead : Math.min(c.attackLeadMs, lead);
      const end = ramEnd(plan.kind, leaving.has(plan.sourceId), struck !== null && leaving.has(struck));
      // The blow: one crash per ram (a pair that meets is one blow), where the cards meet, or on the avatar.
      const partnerFirst = partnerFirstOf(plan);
      if (!partnerFirst) {
        const strike = strikeOffset(from, to, plan.kind);
        const hitPoint = plan.kind === 'charge' ? to : { x: (from.x + strike.x + to.x) / 2, y: (from.y + strike.y + to.y) / 2 };
        const point = plan.kind === 'meet' ? { x: from.x + strike.x, y: from.y + strike.y } : hitPoint;
        // The struck player's avatar recoils from the blow, away from where the charge set off (`recoil.ts`),
        // in the blow's own callback: from two timers the browser can paint the crash a frame before the recoil.
        const spot = fanned.get(plan.sourceId) ?? { x: 0, y: 0 };
        const launch = plan.kind === 'charge' && 'playerId' in plan.target ? { x: from.x + spot.x, y: from.y + spot.y } : null;
        play(
          at(
            plan.delayMs + contactMs(plan.kind),
            moment(() => {
              bang(target, `crash:${plan.sourceId}`, plan.amount, ctx, point, crashShare, plan.kind === 'charge' ? { w: from.w, h: from.h } : null);
              if (launch !== null) shakes.add(recoil(target, launch, to, plan.amount, `crash:${plan.sourceId}`, ctx).cancel);
            }),
          ),
        );
        const contact = plan.delayMs + contactMs(plan.kind);
        const mine = viewers(plan.sourceId);
        // On a player the blow is as big as its damage, and a crowd cheers from 5 (`impactRole`, `cheerRole`).
        // A charge into a planeswalker or a battle is its own blow.
        const blow = plan.kind !== 'charge' ? 'g.crash' : 'playerId' in plan.target ? impactRole(plan.amount) : 'g.walker-hit';
        sounds.push({ role: blow, ms: contact, intensity: plan.power, mine });
        const cheer = plan.kind === 'charge' ? cheerRole(plan.amount) : null;
        if (cheer !== null) sounds.push({ role: cheer, ms: contact, intensity: plan.power, mine });
      }
      // A charge winds up and punches by its damage on the landing's curve; it sounds as it launches, out of its wind-up.
      const weight = entryWeight(plan.amount).power;
      if (plan.kind === 'charge') sounds.push({ role: 'g.charge', ms: plan.delayMs + ALIGN_MS + windUpOf(weight).ms, intensity: plan.power, mine: viewers(plan.sourceId) });
      // Blasted as hard as what struck it hit: its partner's power when they met.
      const struckBy = (combat?.rams ?? []).find((r) => 'cardId' in r.target && r.target.cardId === plan.sourceId)?.power ?? plan.power;
      keep(
        ram(source, from, to, plan.kind, end, `ram:${plan.sourceId}`, plan.delayMs, plan.power, struckBy, { start: plan.kind === 'charge' ? chargeStart : plan.delayMs, at: fanned.get(plan.sourceId) ?? null, weight, side: bent.get(plan.sourceId) }, ctx),
        plan.delayMs + ramMs(plan.kind, end, weight),
      );
      // A creature killed by a blow it did not ram back into is blasted away from the one that struck it.
      if (struck !== null && !rammers.has(struck) && leaving.has(struck)) {
        const contact = plan.delayMs + contactMs(plan.kind);
        keep(blast(target, from, to, `blast:${struck}`, contact, plan.power, ctx), contact + BLAST_MS);
      }
    }
  }

  /** What the next view's diff reads of this one's stack: when each item was first drawn, and where. */
  function noteStack(view: BoardView): void {
    const now = Date.now();
    const ids = new Set(view.stack.map((item) => item.id));
    for (const id of ids) if (!firstSeen.has(id)) firstSeen.set(id, now);
    for (const id of [...firstSeen.keys()]) if (!ids.has(id)) firstSeen.delete(id);
    stackCards.clear();
    for (const el of canvas.querySelectorAll('[data-placed-spell]:not([data-placed-leaving])')) {
      const id = Number(el.getAttribute('data-placed-spell'));
      if (Number.isFinite(id)) stackCards.set(id, el);
    }
  }

  return {
    notify(view: BoardView, revealed?: Revealed) {
      if (!live) return;
      const before = prevView;
      const all = diffViews(before, view, setAside);
      // A card a seat played lands by its play's own trip (`gestures/cast.ts`'s `landCastGhost`), never twice.
      const diff = host.landingDrawn === undefined ? all : { ...all, arrivals: all.arrivals.filter((a) => !host.landingDrawn!(a.cardId)) };
      prevView = view;
      const flights = pileFlightsOf(before, view, setAside);
      setAside = setAsideAfter(before, view, setAside);
      // What a reveal belongs to resolves next: the top of the stack drawn before this view, at the tempo it will resolve at.
      const top = before?.stack[0];
      const revealTempo = top === undefined ? 1 : nextTempo(tempoCount, `resolve:${itemKey(top)}`, view.turn);
      // The instance this view draws, and which of its kind this turn it is (`./tempo.ts`).
      const key = before === null ? null : instanceKey(diff, flights, view);
      const tempo = tempoOf(key === null ? 0 : countInstance(tempoCount, key, view.turn));
      timed('effects', () => apply(view, diff, before, revealed, flights, tempo));
      markReveal(revealed, revealTempo);
      noteStack(view);
      noteTempoStack(view);
      const attacking = new Set(view.players.flatMap((p) => p.battlefield.filter((c) => c.attacking).map((c) => c.id)));
      for (const id of attackingSince.keys()) if (!attacking.has(id)) attackingSince.delete(id);
      for (const id of attacking) if (!attackingSince.has(id)) attackingSince.set(id, Date.now());
    },
    noteStack(view: BoardView) {
      if (!live) return;
      noteStack(view);
      pileFlights.snapshot(view);
    },
    dispose() {
      live = false;
      timers.clear();
      pileFlights.dispose();
      for (const view of [...views]) view.cancel();
      for (const cancel of shakes) cancel();
      shakes.clear();
      overlay()
        ?.querySelectorAll('.board-number')
        .forEach((el) => el.remove());
      // The colour sits on the seat bar's own life span, outside the overlay —
      // the one piece of this module that reaches into markup it does not own.
      canvas.querySelectorAll<HTMLElement>('[data-testid="life"][data-number-life-colour], [data-testid="life"][data-life-landed]').forEach((el) => {
        delete el.dataset.numberLifeColour;
        delete el.dataset.lifeLanded;
      });
      overlay()
        ?.querySelectorAll('.effect-hit, .effect-trail, .effect-impact')
        .forEach((el) => el.remove());
      for (const el of marked) {
        el.removeAttribute('data-hit-flash');
        el.removeAttribute(ARRIVING_ATTR);
        el.removeAttribute(REVEAL_BEAT_ATTR);
      }
      canvas.querySelectorAll(`[${PT_IMPACT_ATTR}]`).forEach(clearImpact);
      overlay()
        ?.querySelectorAll(`.${PT_GLINT_CLASS}`)
        .forEach((el) => el.remove());
      marked.clear();
    },
  };
}
