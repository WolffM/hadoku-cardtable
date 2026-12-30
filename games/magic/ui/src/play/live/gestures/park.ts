/*
 * The park: a card sent at its release and pinned where it was let go, from `resolveLift` to its end.
 *
 * ## A played card waits where it was let go
 *
 * A land or a creature hovers over the board while a question about it is
 * asked, and is placed from the hover once it is answered, never snapped back
 * to the hand. Until Forge has the card on the
 * battlefield it is still in the hand as far as the state goes — through a
 * shockland's "pay 2 life?", through a payment — or in no zone at all while
 * its spell is on the stack. Letting the lift go at the release therefore
 * dropped it back into the hand for exactly that long. So a played card is
 * `parked` too (`played: true`), and it ends one of three ways:
 *
 *  - Forge has it on a battlefield → it lands in its row: at once in Fast
 *    Mode, travelling from the park point otherwise (`./cast.ts`'s
 *    `landCastGhost`);
 *  - it is back in the hand after having left it, or somewhere else the board
 *    draws (a countered creature's graveyard) → the lift simply comes off;
 *  - Forge never took the play (`PARK_UNANSWERED_MS` with the card still in
 *    the hand and nothing open) → it floats back, the same as a cancel.
 *
 * While it waits, its own spell is not drawn on the caster's stack
 * (`placement.ts`'s `carryCastOffStack`): the parked card IS that spell, for as
 * long as it is the only thing on the stack: the stack draws a lone
 * spell as the card and the row only at two or more. The row takes it back
 * the moment something joins it — see `syncStackStandIn`.
 */
import { battlefieldEntry, viewerOf } from '../../board-view.ts';
import { claimOwnLanding, carryCastOffStack, endPlacement, type PlayEnd } from '../../placement.ts';
import { GLIDE_MS } from '../../motion.ts';
import { afterGlide, centre, nextFrame, perFrame, prefersReducedMotion } from '@hadoku/ui-shell/motion';
import { drawnCentreOf, reportHandover, type HandoverFacts, type Report } from '../handover-report.ts';
import type { LiveAsk, LiveMatch } from '../match.ts';
import { payingMana } from '../payment.ts';
import { holdSpell, isPlaced, onSpellDrawn, placeSpell, releaseSpell, stackBoxOf } from '../stack-registry.ts';
import { cardBox } from '../board-dom.ts';
import { CAST_LANDING_ATTR, CAST_LIFT_ATTR, castLandingWeight, castZoneOf, clearCastLift, sameCastZone, expectedGapBox, floatCastLiftHome, landCastGhost, type CastZone } from './cast.ts';
import type { Point } from './types.ts';

/**
 * How long a parked card may sit with Forge showing no sign of the play — the
 * card still in the hand, no question, no payment — before it floats back. An
 * act is dropped when Forge was not at the input the click was meant for, and
 * a card pinned over the board for good is worse than one returned.
 */
export const PARK_UNANSWERED_MS = 4000;

/**
 * A card sent at release and pinned at the point it was released: a targeted
 * cast being aimed, or (`played`) a permanent on its way to the battlefield.
 * `home` is where it floats back to on a cancel: the same point `drag.from`
 * held, the card's own centre at the moment it was first lifted.
 */
export interface Parked {
  readonly source: number;
  at: Point;
  readonly home: Point;
  /** The card's stand-in at `at`, shown only while the board renders no element for the card itself. */
  readonly ghost: HTMLElement | null;
  /** The zone the card was lifted out of: a hand, or a graveyard or exile Forge cast it from — the viewer's, or another seat's. */
  readonly zone: CastZone;
  /** Forge's state has shown the card out of `zone` since the cast went out. */
  leftZone: boolean;
  /** A permanent played, rather than a cast being aimed. */
  readonly played: boolean;
  /** The stack has taken this card's spell back (`syncStackStandIn`). Never returns to false. */
  onStack: boolean;
  /** `live/placed.ts` has drawn the real stack item in the ghost's place — see `syncParkedGhost`'s own note. Never returns to false. */
  ghostHandedOff: boolean;
  /** Telemetry (`../handover-report.ts`): `Date.now()` of the release, of the stand-in's glide into its gap, of the stack card's draw. */
  readonly releasedAt: number;
  glideStartedAt: number | null;
  stackFrameAt: number | null;
  /**
   * The stand-in is still gliding into its gap: its stack card is held hidden (`holdSpell`) and the
   * hand-over waits for the glide to end (`endGlide`) — taken mid-glide, the stack card stood 2–4 px
   * from where the stand-in was drawn (the caster's hand-over telemetry).
   */
  gliding: boolean;
  /** The stack item drawn (hidden) while it glided, handed over when the glide ends. */
  drawnMidGlide: number | null;
}

/**
 * How a park ended, for its `park` client event: it `landed` in its row; the lift came off because
 * Forge `settled` it (resolved, or back home after leaving), put it somewhere `elsewhere` than a
 * battlefield, or `offered` it as an answer to a new decision; it `floated-unanswered` home after
 * the clock ran out on silence; a `cancel`; a `next-play` taking over; the layer `disposed`.
 */
export type ParkEnd = Extract<PlayEnd, 'landed' | 'settled' | 'elsewhere' | 'offered' | 'floated-unanswered' | 'cancel' | 'next-play' | 'disposed'>;

/**
 * Where Forge's state holds the card now: still in the zone it was lifted out of, another zone the
 * board draws (the viewer's own hand among them: an ability played from the graveyard that returns
 * its card there), or nowhere it draws (mid-cast).
 */
function whereIs(match: LiveMatch, id: number, home: CastZone): 'home' | 'drawn' | 'limbo' {
  const zone = castZoneOf(match, id);
  if (sameCastZone(zone, home)) return 'home';
  if (zone !== null) return 'drawn';
  for (const p of match.view?.players ?? []) {
    for (const zone of [p.battlefield, p.graveyard, p.exile]) {
      if (zone.some((c) => c.id === id)) return 'drawn';
    }
  }
  return 'limbo';
}

/** The card's own spell, or an ability of it, is on the stack. */
export function onStackFrom(match: LiveMatch, id: number): boolean {
  return match.view?.stack.some((item) => item.sourceCardId === id) === true;
}

/**
 * Forge is asking about a parked cast ITSELF: a selection or a payment is open and the card's spell
 * has not reached the stack yet. Once it is on the stack the cast is done, and whatever Forge asks
 * after it (the spell's own resolution choosing lands to untap, a cast trigger's target) is a new
 * question that only its own controls answer or cancel.
 */
export function askingAboutCast(match: LiveMatch, parked: Parked): boolean {
  return (match.selectables !== null || payingMana(match)) && !onStackFrom(match, parked.source);
}

/**
 * A press on nothing cancels a parked cast only while the cast's own selection is open with nothing
 * picked in it yet. Once a target is chosen, or once the selection is a later question, a misplaced
 * press drops nothing: Forge's Cancel, a right-click and Escape still cancel.
 */
export function strayPressCancels(match: LiveMatch, parked: Parked | null): boolean {
  if (parked === null || match.selectables === null || !askingAboutCast(match, parked)) return false;
  return (match.highlighted?.size ?? 0) === 0 && (match.highlightedPlayers?.size ?? 0) === 0;
}

/** Forge has a decision open for this seat: a question, a selection, or a payment. */
export function decisionOpen(match: LiveMatch): boolean {
  return match.asks.length > 0 || match.selectables !== null || payingMana(match);
}

/** The open ask offers the card `id` itself as one of its answers. */
function askOffers(ask: LiveAsk, id: number): boolean {
  if (ask.method === 'getChoices') return ask.choices.some((c) => c.ref?.kind === 'card' && c.ref.id === id);
  if (ask.method === 'chooseSingleEntityForEffect' || ask.method === 'chooseEntitiesForEffect') return ask.optionList.some((r) => r.kind === 'card' && r.id === id);
  return false;
}

/** The open decision — a selection or a question — offers the card `id` as something to choose. */
function offersCard(match: LiveMatch, id: number): boolean {
  return match.selectables?.cards.has(id) === true || match.asks.some((ask) => askOffers(ask, id));
}

/** Forge's state has the card on a battlefield — the one zone that draws an element per card for it to land on. */
function onBattlefield(match: LiveMatch, id: number): boolean {
  return battlefieldEntry(match.view, id) !== undefined;
}

/** The park, over what it reads of the gesture layer: `live` while it is installed, `paint` to draw it again. */
export function createPark({ canvas, match, report, live, paint }: { canvas: HTMLElement; match: LiveMatch; report: Report | undefined; live(): boolean; paint(): void }) {
  /** A targeted cast already sent, pinned, waiting on Forge — see the module header. Null: no cast in flight. */
  let parked: Parked | null = null;
  /** Running from a park until Forge shows any sign of it — `PARK_UNANSWERED_MS`. */
  let unansweredTimer: ReturnType<typeof setTimeout> | null = null;
  /** The parked stand-in's glide into its gap, ending when it comes to rest (`afterGlide`) — see `Parked.gliding`; cancels it. */
  let stopGlide: (() => void) | null = null;
  /** A landing waiting for Board's placement commit — see `settleParkedIfResolved`. */
  let cancelLanding = (): void => undefined;
  /** A card sent at its release, pinned at `at` until Forge's reply ends it — see the module header. */
  function park({ source, at, home, ghost, zone, played }: Pick<Parked, 'source' | 'at' | 'home' | 'ghost' | 'zone' | 'played'>): void {
    parked = { source, at, home, ghost, zone, leftZone: false, played, onStack: false, ghostHandedOff: false, releasedAt: Date.now(), glideStartedAt: null, stackFrameAt: null, gliding: false, drawnMidGlide: null };
    syncParkedGhost();
    // A played card's stand-in glides from the release point into the gap the row reserved for
    // it (`resolveLift`'s `notePlayedTo`) and waits THERE — the same motion the other screen draws for its
    // back — so the arrival is a swap in place, not a second move, and looks the same from both
    // sides. Measured a frame later: the board draws the gap first.
    if (played && ghost !== null) {
      const me = parked;
      const landing = perFrame(() => {
        const gap = parked === me ? expectedGapBox(canvas, 'you') : null;
        if (gap === null) return null;
        return () => {
          if (parked !== me) return;
          me.at = centre(gap);
          // A creature held on the stack first is drawn where its stand-in now waits, not back at
          // the release point. Only while the
          // registration is still the card's own: once promoted it is the stack item's.
          if (isPlaced(source)) placeSpell(source, me.at, 'you');
          ghost.style.left = `${me.at.x}px`;
          ghost.style.top = `${me.at.y}px`;
          me.glideStartedAt = Date.now();
          // Its stack card, if Forge puts it there meanwhile, waits for the glide to end (`endGlide`).
          if (!prefersReducedMotion() && !me.ghostHandedOff) {
            me.gliding = true;
            holdSpell(source);
            stopGlide = afterGlide(ghost, () => endGlide(me), GLIDE_MS);
          }
        };
      });
      landing.soon();
      cancelLanding = landing.cancel;
    }
    unansweredTimer = setTimeout(onParkUnanswered, PARK_UNANSWERED_MS);
  }

  function casterFacts(p: Parked, how: string, from: Point | null, to: Point | Element | null): HandoverFacts {
    return { screen: 'caster', card: p.source, how, from, to, glideStartedAt: p.glideStartedAt, releasedAt: p.releasedAt, stackFrameAt: p.stackFrameAt, motion: !prefersReducedMotion() };
  }

  /**
   * The parked stand-in has come to rest in its gap: its stack card is shown, and when Forge has
   * already put it there, the stand-in hands over to it in the same task — where the stand-in stands.
   */
  function endGlide(p: Parked): void {
    stopGlide = null;
    if (!p.gliding) return;
    p.gliding = false;
    releaseSpell(p.source);
    if (p.drawnMidGlide !== null && parked === p) handOverToStack(p, p.drawnMidGlide);
  }

  /**
   * `parked` is over, however it ended (`how`, reported as a `park` client event with how long it
   * waited and the question open at its end, if any): its clock stops and the stack draws
   * everything again.
   */
  function endPark(how: ParkEnd, cause: Record<string, string> = {}): Parked | null {
    const p = parked;
    parked = null;
    // Landed, its landing is drawn here and the board leaves its arrival alone; ended any other way, nothing here lands it.
    if (p !== null && how !== 'landed') claimOwnLanding(null);
    const me = viewerOf(match.view)?.id;
    if (p !== null && me !== undefined) endPlacement(me, p.source, how);
    if (p !== null) report?.('park', { how, card: p.source, ms: Date.now() - p.releasedAt, played: p.played, ask: match.asks[0]?.method ?? '-', selection: match.selectables !== null, paying: payingMana(match), ...cause });
    stopGlide?.();
    stopGlide = null;
    if (p !== null && p.gliding) {
      p.gliding = false;
      releaseSpell(p.source);
    }
    if (unansweredTimer !== null) clearTimeout(unansweredTimer);
    unansweredTimer = null;
    carryCastOffStack(null);
    return p;
  }

  /**
   * `PARK_UNANSWERED_MS` after a park: if Forge has shown no sign of it, the
   * card goes back. The same clock is what guarantees every park ENDS: one
   * whose card Forge put where no zone of this board draws it, with nothing of
   * it left on the stack, comes off at the next tick, so no card is ever held
   * over the board for good. `settleParkedIfResolved` cannot end that one
   * itself, because a card mid-cast reads the same for a moment.
   *
   * Any decision open for this seat — a question, a selection, a payment — is
   * a sign: a card never times out home while a decision about it is on the
   * screen, such as Cavern of Souls' creature-type question (an "As … enters"
   * replacement, asked while the land is still in the hand). So the clock only
   * runs out on silence. A decision that offers the card ITSELF as an answer
   * (a cleanup discard, CI run 37539089085) ends the park the moment it opens,
   * in `settleParkedIfResolved` — the card goes back to be chosen, not when
   * the clock gives up.
   */
  function onParkUnanswered(): void {
    unansweredTimer = null;
    if (!live() || parked === null) return;
    // A decision open, or the card not in its own zone right now (in flight,
    // or on the table with its element not yet drawn): look again once that
    // has had its time. A card that left and came BACK (Forge took the play
    // and gave it up) is home, and is let go like any other it never took —
    // the clock keeps running until the park ends one way or another.
    const where = whereIs(match, parked.source, parked.zone);
    // What keeps a park up, and nothing else does: a decision open, a zone the board draws (the
    // landing or the settle is on its way), or the card's own spell or ability still on the stack.
    if (decisionOpen(match) || where === 'drawn' || (where === 'limbo' && onStackFrom(match, parked.source))) {
      unansweredTimer = setTimeout(onParkUnanswered, PARK_UNANSWERED_MS);
      return;
    }
    // Home: Forge never took the play, and the card floats back. Nowhere the board draws, with
    // nothing of it on the stack: Forge has finished with it somewhere this screen cannot show
    // (shuffled into a library, another player's hand), and the lift comes off where it stands.
    const p = endPark(where === 'home' ? 'floated-unanswered' : 'elsewhere')!;
    releaseParked(p, where === 'home');
    paint();
  }

  /**
   * Whether the caster's stack still leaves a played card's own spell to the
   * parked card. It does while that spell is the only thing on the stack —
   * however long the opponent takes, and whatever Forge asks meanwhile: a
   * lone spell is drawn as the card, and this card is it. It stops, for good,
   * the moment a second item joins it (a cast trigger, a response): now there
   * is a stack to draw, and the spell belongs in its row.
   */
  function syncStackStandIn(): void {
    if (parked === null || !parked.played || parked.onStack) return;
    const stack = match.view?.stack ?? [];
    const source = parked.source;
    if (!stack.some((item) => !item.isAbility && item.sourceCardId === source)) return;
    if (stack.length > 1) showOnStack();
  }

  function showOnStack(): void {
    if (parked !== null) parked.onStack = true;
    carryCastOffStack(null);
  }

  /** Put the stand-in back on the page at `at`: under the board, so its card styles still dress it, but outside every zone, so nothing counting a zone's cards counts it. */
  function attachParked(ghost: HTMLElement, at: Point): void {
    ghost.setAttribute(CAST_LIFT_ATTR, 'parked');
    ghost.style.left = `${at.x}px`;
    ghost.style.top = `${at.y}px`;
    (canvas.querySelector('.board') ?? canvas).appendChild(ghost);
  }

  /**
   * A cast being aimed has its stand-in on the page exactly while the board
   * has no element of its own for the card: Forge holds a card being cast in
   * none of the zones the board draws until its targets are chosen, so React
   * unmounts it, and without the stand-in the player would see the card
   * vanish the moment they let go of it. A PLAYED card has it for the whole
   * of the wait (`drawCastLift`'s `'carried'`) — UNLESS its spell is already
   * on the stack: `live/placed.ts` takes over from there, drawing the
   * item at this exact point (`gestures/install.ts`'s own `resolveLift`
   * registered it, via `placeSpell`), so keeping the ghost too would draw
   * the same card twice, pixel for pixel. This is the ONE handoff rule that
   * changed for the stack redesign — everything else about the ghost
   * (the pre-stack gap, the float-back, the battlefield landing) is
   * untouched, `gestures/cast.ts`'s own.
   *
   * The handoff itself is the `onSpellDrawn` subscription below, not this function: a
   * stack item's `sourceCardId` is already true on `match` the INSTANT
   * Forge's frame arrives, synchronously, from THIS subscriber's own `match`
   * callback — before `Board`'s own `useEffect` (a different subscriber of
   * the same match) has re-rendered and called `live/placed.ts`'s `notify`
   * to actually draw it. Removing the ghost here, on the match's say alone,
   * left a GAP frame with nothing drawn at all (measured:
   * `e2e/played-card.spec.ts`'s own recording). `live/placed.ts`'s
   * `onSpellDrawn` fires synchronously from INSIDE that draw instead, so
   * removing the ghost there is an atomic swap — never a guess at how long
   * React takes, which a timer tried and sometimes guessed short, drawing
   * both at once for a frame (measured the same way).
   */
  function syncParkedGhost(): void {
    if (parked === null || parked.ghost === null || parked.ghostHandedOff) return;
    const { ghost } = parked;
    if (!parked.played && cardBox(canvas, parked.source) !== null) {
      ghost.remove();
      return;
    }
    if (!ghost.isConnected) attachParked(ghost, parked.at);
  }

  /** Let a parked card go — its own element, or its stand-in when the board has none. */
  function releaseParked(p: Parked, floatHome: boolean): void {
    const ghost = p.ghost !== null && p.ghost.isConnected ? p.ghost : null;
    if (floatHome) {
      floatCastLiftHome(canvas, p.source, p.home, () => ghost?.remove(), ghost ?? cardBox(canvas, p.source));
    } else {
      ghost?.remove();
      clearCastLift(canvas, p.source);
    }
  }

  /**
   * A parked cast that Forge has finished with — no selection, no payment, no
   * open ask, and the card itself is off the stack too (it resolved, or the
   * selection closed without a question this layer answers) — needs no
   * cancel and no further input; it is simply over, so the lift comes off.
   *
   * Only once Forge's state has the card somewhere settled again: a zone the
   * board draws, or back in the hand after having left it. Between the cast
   * going out and Forge opening its target selection, nothing is open for a
   * moment — the card is still in the hand on the first frames after the
   * send, then in no zone at all — and settling in that gap would drop the
   * parked cast just before Forge asks about it, leaving a right-click or
   * Escape with nothing to cancel and the arrow with no origin.
   */
  function settleParkedIfResolved(): void {
    if (parked === null) return;
    const where = whereIs(match, parked.source, parked.zone);
    if (where !== 'home') parked.leftZone = true;
    if (parked.played && where === 'drawn') {
      // It is a permanent now (or, countered, a card in a graveyard), and the
      // play is over whatever Forge asks next — an enters trigger's target is
      // a new question about a card already on the table.
      if (!onBattlefield(match, parked.source)) {
        releaseParked(endPark('elsewhere')!, false);
        return;
      }
      // The row's own element is what it lands on, so this waits for React to
      // have drawn it; the hand's element, still lifted, is not it.
      const arrived = cardBox(canvas, parked.source);
      if (!(arrived instanceof HTMLElement) || arrived.closest('[data-zone="battlefield"]') === null) return;
      const p = endPark('landed')!;
      if (p.ghost === null || prefersReducedMotion()) {
        reportHandover(report, 'landing', canvas, casterFacts(p, p.ghost === null ? 'no-ghost' : 'motion-off', drawnCentreOf(p.ghost), drawnCentreOf(arrived)));
        releaseParked(p, false);
        return;
      }
      // Not this element, and not now: `Board` moves a placed card into the
      // column it was let go at in a layout effect AFTER this frame, and a card
      // that becomes its own pile is a NEW element — the landing drawn here hid
      // the old one and flew to its box while the new one painted at once. The next
      // animation frame is after that commit: the element found then is the one
      // the card keeps, and its box is where it will stay.
      // Hidden from this very frame, or the row's card and its stand-in are both drawn until its arrival starts.
      arrived.setAttribute(CAST_LANDING_ATTR, '');
      const ghost = p.ghost;
      // From where the stack last drew it (`stackBoxOf`), when it resolved off the stack; else where it was let go.
      const drawn = stackBoxOf(p.source);
      const from = drawn === null ? p.at : centre(drawn);
      // If the stack handoff already retired this ghost (`ghostHandedOff`),
      // it is detached right now — re-attach it, WHERE THE STACK LAST DREW IT, on
      // this same synchronous frame, so hiding the real card below never opens
      // a gap with nothing drawn. The arrival itself still waits the one frame
      // `landCastGhost` always has (the comment above this block explains why).
      if (!ghost.isConnected) attachParked(ghost, from);
      cancelLanding = nextFrame(() => {
        const settled = cardBox(canvas, p.source);
        if (settled !== arrived) arrived.removeAttribute(CAST_LANDING_ATTR);
        if (settled instanceof HTMLElement && settled.closest('[data-zone="battlefield"]') !== null) {
          const landing = landCastGhost(canvas, p.source, ghost, from, settled, castLandingWeight(match.view, p.source));
          reportHandover(report, 'landing', canvas, { ...casterFacts(p, landing.how, landing.from, landing.to), shrink: landing.shrink });
        } else {
          reportHandover(report, 'landing', canvas, casterFacts(p, 'gone-before-frame', drawnCentreOf(ghost), null));
          releaseParked(p, false);
        }
      });
      return;
    }
    // Forge offers the parked card ITSELF as an answer — a cleanup discard, a
    // discard cost, a choice among cards — while it is still in its own zone:
    // the play is over and the card has a new question about it, so it goes
    // home now: a discard's first offered card can be the land the seat has
    // just put down, hidden at its park point.
    if (where === 'home' && offersCard(match, parked.source)) {
      releaseParked(endPark('offered')!, true);
      return;
    }
    if (decisionOpen(match)) return;
    if (onStackFrom(match, parked.source)) return;
    if (where === 'limbo' || (where === 'home' && !parked.leftZone)) return;
    const p = endPark('settled')!;
    releaseParked(p, false);
  }

  /**
   * The ghost's own handoff — see `syncParkedGhost`'s header for why
   * this is a separate subscription rather than a check inside it: `id` is
   * only ever reported once `live/placed.ts` has ALREADY drawn that item,
   * synchronously, in the same call — so removing the ghost here can never
   * race ahead of or behind the draw it is standing in for.
   */
  const unsubscribePlacedDrawn = onSpellDrawn((id) => {
    if (parked === null || parked.ghost === null) return;
    const item = (match.view?.stack ?? []).find((i) => i.id === id);
    // Never an ABILITY entry sharing this id — see `./install.ts`'s `clickOrigin` (W17).
    if (item === undefined || item.isAbility || item.sourceCardId !== parked.source) return;
    parked.stackFrameAt = Date.now();
    if (parked.gliding) parked.drawnMidGlide = id;
    else handOverToStack(parked, id);
  });
  /** The stand-in gives way to the stack card `id`, drawn where it stands. */
  function handOverToStack(p: Parked, id: number): void {
    if (p.ghost === null || p.ghostHandedOff) return;
    p.ghostHandedOff = true;
    const from = drawnCentreOf(p.ghost);
    p.ghost.remove();
    reportHandover(report, 'handover', canvas, casterFacts(p, 'stack', from, canvas.querySelector(`[data-placed-spell="${id}"]`)));
  }

  return {
    parked: () => parked,
    park,
    end: endPark,
    release: releaseParked,
    settleIfResolved: settleParkedIfResolved,
    syncStackStandIn,
    syncGhost: syncParkedGhost,
    dispose(): void {
      unsubscribePlacedDrawn();
      cancelLanding();
      endPark('disposed');
    },
  };
}
