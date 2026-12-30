/*
 * Casting a card out of one of the viewer's zones — the hand, or a graveyard
 * or exile Forge offers it from (flashback, unearth, escape, foretell…):
 * geometry, type-line rules, and every DOM write the gesture layer makes
 * while such a card is in motion.
 *
 * This module answers the geometry questions `install.ts` needs —
 *
 *  - which cast zone the card a press started on is sitting in right now
 *    (`castZoneOf`: the viewer's own, or another seat's Forge lets it play
 *    from) — the only cards this gesture applies to;
 *  - is a point over the viewer's own battlefield (`overOwnBattlefield`), or
 *    back over the zone the card came from (`overHome`);
 *
 * — plus the type-line rule that decides whether a card needs a target
 * (`needsTarget`), and every DOM write this gesture makes while the card is
 * in motion: the card following the pointer (`drawCastLift`), the card
 * parked at its release point while a cast is being aimed, the float-back
 * animation when it returns home (`floatCastLiftHome`), and the cues drawn
 * on its own zone and the viewer's battlefield while a card is lifted.
 */
import { clearPlacementColumns, showPlacementColumns } from '../../placement.ts';
import { battlefieldEntry, drawnCards, viewerOf } from '../../board-view.ts';
import type { BoardCard, BoardPlayer, BoardView } from '../../board-view.ts';
import type { ZoneOwner } from '../../zones.tsx';
import type { LiveMatch } from '../match.ts';
import { handCardWidth, sizeAsCard } from '../../card-size.ts';
import { GLIDE_MS } from '../../motion.ts';
import { afterGlide, centre, prefersReducedMotion, type MotionContext } from '@hadoku/ui-shell/motion';
import { motionContext } from '@hadoku/ui-shell/effects';
import { cardBox, overlayOf } from '../board-dom.ts';
import { copyOfCard } from '../departures.ts';
import { entryHeft, landingWeight, playEntry, type EntryWeight } from '../entries.ts';
import type { Point } from './types.ts';

/**
 * The zones a card is lifted out of to be cast. Forge offers a card outside
 * the hand from its `ZoneType.Flashback` scan — the graveyard, exile, library
 * and command zone (`Player.getCardsActivatableInExternalZones`, read by
 * `AvailableActions.collectActionable`) — and the board draws all four: the
 * library only as its top card, while the viewer may look at it (Courser of
 * Kruphix's lands, Future Sight's spells), and the command zone for a commander.
 */
export type CastZoneName = 'hand' | 'graveyard' | 'exile' | 'library' | 'command';

/**
 * A cast zone and whose it is. Usually the viewer's, but not always: Forge
 * also offers cards the viewer may play out of ANOTHER seat's zones — Sen
 * Triplets' revealed hand, the cards Gonti or Hostage Taker exiled (they stay
 * in their owner's exile) — and those are lifted and carried exactly as the
 * viewer's own are. Only the viewer's own hand is also a reorder.
 */
export interface CastZone {
  readonly zone: CastZoneName;
  readonly owner: ZoneOwner;
}

function zoneCards(player: BoardPlayer, zone: CastZoneName): readonly (BoardCard | null)[] {
  switch (zone) {
    case 'hand':
      return player.hand ?? player.handShown ?? [];
    case 'graveyard':
      return player.graveyard;
    case 'exile':
      return player.exile;
    case 'library':
      return player.libraryTop?.slice(0, 1) ?? [];
    case 'command':
      return player.command ?? [];
  }
}

const CAST_ZONES: readonly CastZoneName[] = ['hand', 'graveyard', 'exile', 'library', 'command'];

/** The zone the card is in right now, when it is one a cast lifts it out of: the viewer's own first, then any other seat's. */
export function castZoneOf(match: LiveMatch, id: number): CastZone | null {
  const view = match.view;
  // A watcher casts nothing.
  if (viewerOf(view) === undefined) return null;
  const seats = [...(view?.players ?? [])].sort((a, b) => Number(b.isViewer) - Number(a.isViewer));
  for (const player of seats) {
    for (const zone of CAST_ZONES) {
      if (zoneCards(player, zone).some((c) => c?.id === id)) return { zone, owner: player.isViewer ? 'you' : 'them' };
    }
  }
  return null;
}

/** The same zone of the same seat. */
export function sameCastZone(a: CastZone | null, b: CastZone | null): boolean {
  return a !== null && b !== null && a.zone === b.zone && a.owner === b.owner;
}

/** The viewer's own hand: the one cast zone a release inside is a reorder rather than a cancel. */
export function isOwnHand(zone: CastZone | null): boolean {
  return zone !== null && zone.zone === 'hand' && zone.owner === 'you';
}

/** True only for a card in the VIEWER's own hand right now. */
export function isHandCard(match: LiveMatch, id: number): boolean {
  return isOwnHand(castZoneOf(match, id));
}

/** The current type line of a card in a cast zone of any seat, or null — it may have left already. */
export function castCardTypeLine(match: LiveMatch, id: number): string | null {
  for (const player of match.view?.players ?? []) {
    const card = drawnCards(player).find((c) => c.id === id);
    if (card !== undefined) return card.card.typeLine ?? null;
  }
  return null;
}

/**
 * Whether a card needs a target to be cast: read off its CURRENT type line —
 * `card.typeLine`, live off the wire's `Type` (the same field
 * `../match.ts`'s `isOwnBattlefieldLand` reads) — never the printed card, so
 * an effect that changes a card's types is honoured as Forge currently sees
 * it. Instant, Sorcery, or an Aura SUBTYPE (the line reads `"Enchantment —
 * Aura"`, never a bare `"Aura"` core type) needs a target; everything else —
 * creature, land, artifact, a non-Aura enchantment — does not, and is a
 * battlefield drop instead.
 */
export function needsTarget(typeLine: string | null): boolean {
  if (typeLine === null) return false;
  return typeLine.includes('Instant') || typeLine.includes('Sorcery') || typeLine.includes('Aura');
}

/** The pointer has crossed into the viewer's own battlefield. */
export function overOwnBattlefield(node: EventTarget | null): boolean {
  return node instanceof Element && node.closest('[data-zone="battlefield"][data-owner="you"]') !== null;
}

/** The zone's own element on the board. */
function zoneSelector(zone: CastZone): string {
  return `[data-zone="${zone.zone}"][data-owner="${zone.owner}"]`;
}

/** The pointer is back over the zone the card came from: a release there is a cancel (or, in the viewer's own hand, a reorder). */
export function overHome(node: EventTarget | null, zone: CastZone): boolean {
  return node instanceof Element && node.closest(zoneSelector(zone)) !== null;
}

/**
 * The two cues drawn while a card is lifted. Out of its zone, a card that
 * needs no target could land on the viewer's battlefield, so its rows show
 * their columns — `placement.ts`'s placement scaffold, the same one a rearrange
 * draws (a card that needs a target never lands in a row, so it gets none).
 * Over its own zone, the cancel cue (`data-cancel-hint`, drawn by
 * `./gestures.css`): releasing there always returns the card, whatever it is.
 */
export function updateDropCues(canvas: ParentNode, spell: boolean, zone: CastZone, overZone: boolean): void {
  if (spell || overZone) clearPlacementColumns(canvas);
  else showPlacementColumns(canvas);
  const home = canvas.querySelector(zoneSelector(zone));
  if (overZone) home?.setAttribute('data-cancel-hint', '');
  else home?.removeAttribute('data-cancel-hint');
}

/** Every drop cue off, whichever it was — a release, a cancel, or a dispose mid-flight. */
export function clearDropCues(canvas: ParentNode): void {
  clearPlacementColumns(canvas);
  for (const el of canvas.querySelectorAll('[data-cancel-hint]')) el.removeAttribute('data-cancel-hint');
}

/** The one attribute this module writes for the lift itself. Nothing else in this repo writes it. */
export const CAST_LIFT_ATTR = 'data-cast-lift';

/**
 * A pending `floatCastLiftHome` per card id, held by its wait's `stop`, so a new lift/park on the same
 * id cannot be clobbered by a stale one. A float superseded that way still ends what it drew: its `onDone` takes away the
 * stand-in it was floating (a cancelled cast's ghost), which nothing else would — the card's own
 * element is the new lift's, so only that part of the clean-up is skipped.
 */
const returnTimers = new Map<number, { readonly stop: () => void; readonly onDone: () => void }>();

function cancelReturnTimer(id: number): void {
  const pending = returnTimers.get(id);
  if (pending === undefined) return;
  pending.stop();
  returnTimers.delete(id);
  pending.onDone();
}

/**
 * Draw the card at `at`. `'lifted'`: still following the pointer, pre-release.
 * `'parked'`: a targeted cast already sent, pinned at its release point for the
 * rest of the aim. `'carried'`: a played card on its way to the battlefield —
 * out of the hand's row like the other two, but NOT drawn: its stand-in
 * (`parkedGhost`, taken at the release) is what the player sees until it
 * lands, so nothing Forge does to the card on the way shows through. A
 * shockland that enters tapped is tapped a frame or two before it changes
 * zone, and drew tapped in mid-air. No text is drawn on the card in any state.
 *
 * `'lifted'` also pins `--card-w` to the hand's own card width as the hand
 * draws it now (`card-size.ts`'s `handCardWidth`; `.board-card`'s own rule,
 * `card.css`, already draws off this property). A card being cast is a hand
 * card's size from the lift to the stack, and only its landing shrinks it into
 * its battlefield slot: a card being cast is as big as a hand card and shrinks
 * to card size once it resolves. Out of
 * the hand's grid it would otherwise draw at the row's uncapped `--card-w`,
 * wider than a crowded hand's narrowed column. Set once, at the lift (not on
 * every move: the measure is a layout), so nothing changes size later — a `'parked'` or `'carried'` card
 * (the same element, or `parkedGhost`'s clone of it) keeps the value this
 * set. Measured, not the zone's source formula; empty only where there is no
 * hand or battlefield to read (a fixture with no `Board` mounted around it),
 * and then the card's own size is left standing.
 */
export function drawCastLift(root: ParentNode, id: number, at: Point, mode: 'lifted' | 'parked' | 'carried'): void {
  const el = cardBox(root, id);
  if (!(el instanceof HTMLElement)) return;
  cancelReturnTimer(id);
  const lifting = mode === 'lifted' && el.getAttribute(CAST_LIFT_ATTR) !== 'lifted';
  el.setAttribute(CAST_LIFT_ATTR, mode);
  el.style.left = `${at.x}px`;
  el.style.top = `${at.y}px`;
  if (lifting) {
    const width = handCardWidth(root);
    if (width !== null) sizeAsCard(el, width);
  }
}

/** Let the one card named go — back into its own flow, wherever the gesture ended, with no animation. */
export function clearCastLift(root: ParentNode, id: number): void {
  cancelReturnTimer(id);
  const el = cardBox(root, id);
  if (!(el instanceof HTMLElement)) return;
  el.removeAttribute(CAST_LIFT_ATTR);
  el.style.removeProperty('left');
  el.style.removeProperty('top');
  el.style.removeProperty('--card-w');
}

/**
 * Float a card back to `home` — the card's own box centre at the moment it
 * was first lifted — with a short CSS transition, then let it go.
 * `./gestures.css`'s `[data-cast-lift='returning']` rule is what actually
 * animates the `left`/`top` change this function makes; this function waits
 * for that transition's own end (`afterGlide`), to call `clearCastLift`.
 *
 * `prefers-reduced-motion` is read here too, not only in CSS: skipping the
 * wait outright, rather than letting a now-instant transition still hold
 * the attribute, keeps the clean-up synchronous for a caller that needs it to be.
 *
 * `id` null: a stand-in for a card this screen cannot name — the other seat's
 * card going back into their hidden hand (`../presence.ts`) — so there is no
 * card of its own to let go, only `el`, which `onDone` takes away.
 */
export function floatCastLiftHome(
  root: ParentNode,
  id: number | null,
  home: Point,
  onDone: () => void,
  el: Element | null = id === null ? null : cardBox(root, id),
): void {
  if (!(el instanceof HTMLElement)) {
    onDone();
    return;
  }
  if (id !== null) cancelReturnTimer(id);
  el.setAttribute(CAST_LIFT_ATTR, 'returning');
  el.style.left = `${home.x}px`;
  el.style.top = `${home.y}px`;
  const done = (): void => {
    if (id === null) return onDone();
    returnTimers.delete(id);
    clearCastLift(root, id);
    onDone();
  };
  if (prefersReducedMotion()) return done();
  const stop = afterGlide(el, done, GLIDE_MS);
  if (id !== null) returnTimers.set(id, { stop, onDone });
}

/**
 * The reserved gap a stand-in glides into: the `data-expected` gap `Board`
 * draws in that side's battlefield while a placement waits. Measured on the
 * frame after the board drew it (the reservation wakes the board; React draws
 * it before the next paint), and null when there is none — a `stack` target, a
 * cast with a target, a release off the battlefield.
 */
export function expectedGapBox(root: ParentNode, owner: 'you' | 'them'): DOMRect | null {
  const gap = root.querySelector<HTMLElement>(`[data-zone="battlefield"][data-owner="${owner}"] li.zone__gap[data-expected]`);
  if (gap === null) return null;
  const box = gap.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? box : null;
}

/** Marks the stand-in `parkedGhost` draws; it carries no card id, so `cardBox` never finds it. */
const CAST_GHOST_ATTR = 'data-cast-ghost';

/**
 * A detached copy of a card's own element, taken while it is still on the
 * page, to stand in for it at the park point once React unmounts the real
 * one: during target selection Forge has the card in neither the hand, the
 * battlefield nor the stack, so the board renders no element for it.
 */
export function parkedGhost(root: ParentNode, id: number): HTMLElement | null {
  const el = cardBox(root, id);
  if (!(el instanceof HTMLElement)) return null;
  // Nothing that finds a card by id or by test id may find the copy, and it is on offer for nothing.
  const ghost = copyOfCard(el);
  // Outside the zone it was drawn in, the zone's own sizing no longer reaches it.
  const { width, height } = el.getBoundingClientRect();
  if (width > 0 && height > 0) {
    ghost.style.width = `${width}px`;
    ghost.style.height = `${height}px`;
  }
  ghost.setAttribute(CAST_GHOST_ATTR, String(id));
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  return ghost;
}

/**
 * How close a stand-in's centre is to its card's to count as already there (`landCastGhost`). The
 * other screen's back can be caught in the last few px of its glide into the gap when the card is
 * drawn there (a measured Grizzly Bears: 449,280 and 450,282 against 454,280).
 */
const IN_PLACE_PX = 8;

/**
 * What `landCastGhost` drew, for the landing's telemetry (`../handover-report.ts`): a `swap` in place
 * or a `flight`, from the stand-in's centre as drawn when it starts to the card's in its row, and
 * how much narrower it ends than it starts (the shrink into the slot) — the trip itself, measured
 * where it starts, never sampled from a later frame.
 */
export interface Landing {
  readonly how: 'swap' | 'flight';
  readonly from: Point;
  readonly to: Point;
  readonly shrink: number;
}

/** On a card's own element while its arrival is still drawn by something else. `./gestures.css` hides it; the row keeps its place. */
export const CAST_LANDING_ATTR = 'data-cast-landing';

/**
 * A permanent's landing weight from its own card data — `entries.ts`'s `entryHeft`: a creature's
 * power, every other permanent (artifact, enchantment, planeswalker, battle) by its mana value —
 * looked up live off `view`'s battlefield, either seat's, never a badge read off the DOM: a cast
 * noncreature permanent has no P/T badge to read. Null when `view` has no battlefield card at
 * `cardId` yet, `cardId` is null (nothing of this screen's own to weigh: the other seat's echo of a
 * card this screen cannot name), or the heft is 0 (a land, a 0-power creature: it glides into its
 * slot and nothing more).
 */
export function castLandingWeight(view: BoardView | null, cardId: number | null): EntryWeight | null {
  const card = cardId === null ? undefined : battlefieldEntry(view, cardId)?.card;
  return card === undefined ? null : landingWeight(entryHeft(card.card));
}

/**
 * A played or arriving card reaches `arrived`, its place: the one trip it makes there on either
 * screen — this seat's played card (`./install.ts`), the other seat's echo of one (`../presence.ts`),
 * a card travelling from its maker (`../numbers.ts`). `ghost` is what draws the card when the trip
 * starts (the stand-in at the park point, the stack's card's place, the back they held); it is drawn
 * at `from` for the one read it takes to start from it, and is gone once this returns.
 *
 * On a battlefield the trip is `entries.ts`'s `cast` entry: ONE stand-in, in the board's overlay,
 * from where the ghost was drawn up over the slot and down into it as heavy as `weight` — the same
 * stand-in a reanimated or blinked creature arrives as. It follows the row card's box every frame,
 * so a row that reflows meanwhile moves where it lands, and lives in the overlay, so the table shaking
 * under the landing moves it with the cards (a `position: fixed` stand-in inside `.board` was moved by
 * the board's own shake transform: Emrakul jerked 85 px off its slot and back, W79 2c). The row card
 * is hidden until it touches down. Weightless and already standing in place: a swap, no trip.
 *
 * Anywhere else — a back going home to the other seat's hand when their cast is cancelled — it floats
 * there, shrinking to its slot's size. `ctx`: the view's context, for a card travelling from its maker
 * (its tempo, `../tempo.ts`); the gestures hand none, so their own acts land at tempo 1.
 */
export function landCastGhost(root: ParentNode, id: number | null, ghost: HTMLElement, from: Point, arrived: HTMLElement, weight: EntryWeight | null = null, ctx?: MotionContext): Landing {
  const box = arrived.getBoundingClientRect();
  const to = centre(box);
  const turned = arrived.hasAttribute('data-tapped');
  const size = { width: turned ? box.height : box.width, height: turned ? box.width : box.height };
  ghost.setAttribute(CAST_LIFT_ATTR, 'parked');
  ghost.style.left = `${from.x}px`;
  ghost.style.top = `${from.y}px`;
  if (!ghost.isConnected) (root.querySelector('.board') ?? (root as Element)).appendChild(ghost);
  const start = ghost.getBoundingClientRect();
  const drawn = start.width > 0 && start.height > 0;
  const landing = {
    from: drawn ? centre(start) : from,
    to,
    shrink: drawn ? start.width - size.width : 0,
  };
  const sameSize = !drawn || (Math.abs(start.width - size.width) < IN_PLACE_PX && Math.abs(start.height - size.height) < IN_PLACE_PX);
  const how = Math.hypot(to.x - landing.from.x, to.y - landing.from.y) < IN_PLACE_PX && sameSize ? 'swap' : 'flight';
  const overlay = overlayOf(root);
  if (overlay !== null && arrived.closest('[data-zone="battlefield"]') !== null) {
    if (id !== null) clearCastLift(root, id);
    if (how === 'swap' && weight === null) {
      ghost.remove();
      arrived.removeAttribute(CAST_LANDING_ATTR);
      return { how, ...landing };
    }
    // The stand-in hides the row card itself from here; the landing mark goes back on once it has copied the card.
    arrived.removeAttribute(CAST_LANDING_ATTR);
    const board = (root.querySelector('.board') ?? root) as HTMLElement;
    const key = `cast:${id ?? arrived.getAttribute('data-board-card') ?? `${to.x}:${to.y}`}`;
    void playEntry({ board, card: arrived, from: ghost, motion: 'cast', weight, key, onLanded: (card) => card.removeAttribute(CAST_LANDING_ATTR) }, ctx ?? motionContext(overlay));
    arrived.setAttribute(CAST_LANDING_ATTR, '');
    ghost.remove();
    return { how, ...landing };
  }
  arrived.setAttribute(CAST_LANDING_ATTR, '');
  if (drawn) {
    ghost.style.width = `${start.width}px`;
    ghost.style.height = `${start.height}px`;
  }
  void ghost.getBoundingClientRect();
  floatCastLiftHome(
    root,
    id,
    to,
    () => {
      ghost.remove();
      arrived.removeAttribute(CAST_LANDING_ATTR);
    },
    ghost,
  );
  if (box.width > 0 && box.height > 0) {
    ghost.style.width = `${size.width}px`;
    ghost.style.height = `${size.height}px`;
  }
  return { how, ...landing };
}

/** Every lift away, whoever it belonged to — on dispose, so a board left behind carries none, and every pending float-back timer with it. */
export function clearAllCastLifts(root: ParentNode): void {
  for (const { stop } of returnTimers.values()) stop();
  returnTimers.clear();
  for (const el of root.querySelectorAll<HTMLElement>(`[${CAST_LIFT_ATTR}]`)) {
    el.removeAttribute(CAST_LIFT_ATTR);
    el.style.removeProperty('left');
    el.style.removeProperty('top');
  }
  for (const ghost of root.querySelectorAll(`[${CAST_GHOST_ATTR}]`)) ghost.remove();
  for (const el of root.querySelectorAll(`[${CAST_LANDING_ATTR}]`)) el.removeAttribute(CAST_LANDING_ATTR);
}
