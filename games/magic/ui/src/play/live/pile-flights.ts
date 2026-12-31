/*
 * Cards flying between a library and a pile: every move into or out of a library that no other layer draws.
 * The battlefield's own moves are `departures.ts`'s (off it, into a library too) and `view-diff.ts`'s
 * arrivals (onto it, out of a library too); a spell leaving the stack is `placed.ts`'s. This module is the
 * rest, so a card going into a library flies there wherever it came from, and one coming out flies from it:
 *
 * | kind (`flightKind`) | from → to | for |
 * | --- | --- | --- |
 * | `mill` | a library → a graveyard | a mill, a self-mill, a surveil (the operator, 2026-11-01: "we need a 'milling' animation") |
 * | `library-exile` | a library → an exile | an impulse draw, a cascade's misses, Bomat Courier |
 * | `into-library` | a hand, a graveyard or an exile → a library | Brainstorm's put-back, a mulligan's bottom cards, Elixir of Immortality, a shuffle-back |
 *
 * Not drawn here: a draw (a library into a hand, every turn) and a move between two piles or a hand and
 * a pile (a discard, a regrowth). Nothing flies for those yet; each would be a row above.
 *
 * ## What moved, and from where
 *
 * {@link pileFlightsOf} diffs two views by where each card is in each (`card-zones.ts`'s `cardPlaces`). Forge
 * keeps a card's id across a zone change, and every seat gets every library's ids (never their faces), so both
 * screens find the same flights from the same frames, the opponent's library as well as their own, live or in a
 * replay. Nothing here knows a card's name.
 *
 * A card a player looks at can leave every zone list for a frame before it goes anywhere: Forge takes it out
 * of the library and puts it down a packet later (`games/magic/server/src/play/visibility.ts`'s `heldLibrary`, which
 * keeps it listed for a seat that knows it, and only for one). On the other seat's screen a surveil's card was
 * then in no zone before the frame that put it in the graveyard (measured: Notion Rain, one of its two cards
 * missed there). {@link setAsideAfter} remembers such a card, one that left a library list for no zone while
 * its owner's hand did not grow, and {@link pileFlightsOf} counts it as the library's. A hand that grew may have
 * drawn it, and a drawn card later discarded is no mill, so a frame in which a player's hand grows sets none of
 * their cards aside and forgets the ones they had.
 *
 * Into a library, a card the viewer saw comes from where it was seen: a pile, or the viewer's own hand. A card
 * the viewer never saw came out of a hand it does not see, when one shrank (the other seat's Brainstorm): it
 * flies as that hand's back, one per card the hand shrank by. A hand that did not shrink sent none — a London
 * mulligan sends the whole hand back and draws a new one in one view, and that is no put-back.
 *
 * ## How it is drawn
 *
 * Out of a library, the pile draws the card at once (`Board.tsx` renders it as it is): this module hides it
 * there (`departures.ts`'s `[data-departure-landing]`) and flies a copy of it (`departures.ts`'s `copyOfCard`),
 * face up, from its library's count mark (`board-dom.ts`'s `zoneBoxOf`) into its place on the pile, where the
 * hidden card is shown as the copy lands.
 *
 * Into a library, the card is already gone from where it was: the copy is of the element that drew it there as
 * of the last commit ({@link PileFlightsHandle.snapshot}, which reads no box; a hidden hand's back), set off over
 * the middle of that zone and flown into the library's count mark, sinking into it as it arrives. Nothing is
 * hidden: the count shows the card as soon as Forge does.
 *
 * The copies go one by one, library order, `FLIGHT_STAGGER_MS` apart, from the beat `live/numbers.ts` gives (the
 * resolution's effects, after a reveal's beat). A big run is a riffle, not a queue of flights: {@link runTiming}
 * keeps the whole run inside `RUN_MAX_MS` (about the length of the mill sound) by shortening the flights and the
 * gap between them, and flies at most `RUN_MAX_FLYERS` copies, picked evenly through the run; the rest are shown
 * as the last copy lands. One run per library and way.
 *
 * ## The art first
 *
 * A card out of the other library was never on this screen before, so its art may still be loading: the run
 * starts once every flown card's art has decoded (`artReady`), the pile keeping them hidden meanwhile (the
 * operator, 2026-10-09: "i really dont want a no-art card to show ever"). A run whose art takes longer than
 * `ART_WAIT_MS` is shown in the pile without a flight. A card into a library is a copy of one already drawn.
 *
 * ## It holds nothing
 *
 * The cards are where they went already, so nothing waits for their flight but the spell that moved them, which
 * stays on the stack until the last lands. The other seat's next frame is not held for it (`pace.ts`): Forge sends
 * one mill in more than one frame (Glimpse the Unthinkable: nine cards, then the tenth with the resolution), and a
 * hold kept the second frame off the other screen until the first run had landed, a second and a half for one mill.
 * A run that starts while another is flying flies beside it.
 *
 * Reduced motion: no flight; a card out of a library fades in on its pile at its turn, one into a library just goes.
 */

import { drawnCardIds, type BoardView } from '../board-view.ts';
import { artReady, cardImageUrl } from '../../draft/cardImage.ts';
import { markTempo, prefersReducedMotion, timerSet } from '@hadoku/ui-shell/motion';
import { overlayOf, zoneBoxOf, zoneCard } from './board-dom.ts';
import { cardPlaces } from './card-zones.ts';
import { copyOfCard, LANDING_ATTR, placeOver } from './departures.ts';
import './pile-flights.css';

/** A zone a card flies between a library and. */
export type Pile = 'graveyard' | 'exile' | 'hand';

/**
 * One card that moved between a library and a pile. `out`: out of `fromPlayerId`'s library (`index` from its
 * top) into `toPlayerId`'s `pile`. `in`: out of `fromPlayerId`'s `pile` into `toPlayerId`'s library (`index`
 * from its top, where it went).
 */
export interface PileFlight {
  readonly cardId: number;
  readonly way: 'out' | 'in';
  readonly pile: Pile;
  readonly fromPlayerId: number;
  readonly toPlayerId: number;
  readonly index: number;
  readonly scryfallId?: string;
}

export type FlightKind = 'mill' | 'library-exile' | 'into-library';

/** What a flight is called, in its report and on its copy (`data-flight`): the header's table. */
export function flightKind(f: Pick<PileFlight, 'way' | 'pile'>): FlightKind {
  if (f.way === 'in') return 'into-library';
  return f.pile === 'exile' ? 'library-exile' : 'mill';
}

/** The flights that are a mill: what the mill sound and its cue are for. */
export const millsIn = (flights: readonly PileFlight[]): PileFlight[] => flights.filter((f) => flightKind(f) === 'mill');

/** The player whose library a flight leaves or enters: one run per library and way. */
const libraryOf = (f: PileFlight): number => (f.way === 'out' ? f.fromPlayerId : f.toPlayerId);

/** A card out of a library and in no zone since: whose library, its place there, and how many views ago. */
export interface SetAside {
  readonly playerId: number;
  readonly index: number;
  readonly views: number;
}

/** How many views a card stays set aside before it is forgotten. */
export const SET_ASIDE_VIEWS = 30;

/** Every card id `view` lists anywhere: every card it draws ({@link drawnCardIds}), and every library's. */
function listed(view: BoardView): Set<number> {
  return new Set([...drawnCardIds(view), ...view.players.flatMap((p) => p.libraryIds ?? [])]);
}

/** The cards set aside after `next` (see the header): `carried`'s still in no zone, and any `next` took out of a library for none. Pure. */
export function setAsideAfter(prev: BoardView | null, next: BoardView, carried: ReadonlyMap<number, SetAside> = new Map()): Map<number, SetAside> {
  const now = listed(next);
  // A hand that grew may hold one of its owner's cards set aside (Impulse's pick): theirs are forgotten.
  const drew = new Set(next.players.filter((p) => p.handCount > (prev?.players.find((b) => b.id === p.id)?.handCount ?? p.handCount)).map((p) => p.id));
  const out = new Map<number, SetAside>();
  for (const [id, aside] of carried) if (!now.has(id) && !drew.has(aside.playerId) && aside.views + 1 < SET_ASIDE_VIEWS) out.set(id, { ...aside, views: aside.views + 1 });
  for (const before of prev?.players ?? []) {
    const after = next.players.find((p) => p.id === before.id);
    if (after === undefined) continue;
    const gone = (before.libraryIds ?? []).flatMap((id, index) => (now.has(id) ? [] : [{ id, index }]));
    if (gone.length === 0 || drew.has(before.id)) continue;
    for (const { id, index } of gone) out.set(id, { playerId: before.id, index, views: 0 });
  }
  return out;
}

/** Every card that moved between a library and a pile from `prev` to `next` (the header), each library in its order. Pure. */
export function pileFlightsOf(prev: BoardView | null, next: BoardView, setAside: ReadonlyMap<number, SetAside> = new Map()): PileFlight[] {
  if (prev === null) return [];
  const out: PileFlight[] = [];
  const art = (scryfallId: string | undefined): { scryfallId?: string } => (scryfallId === undefined ? {} : { scryfallId });

  // Out of a library: a card on a pile now that was in a library before, or set aside from one since.
  const inLibrary = new Map<number, { playerId: number; index: number }>();
  for (const [id, aside] of setAside) inLibrary.set(id, aside);
  for (const player of prev.players) (player.libraryIds ?? []).forEach((id, index) => inLibrary.set(id, { playerId: player.id, index }));
  for (const player of next.players) {
    for (const pile of ['graveyard', 'exile'] as const) {
      for (const card of player[pile]) {
        const was = inLibrary.get(card.id);
        if (was !== undefined) out.push({ cardId: card.id, way: 'out', pile, fromPlayerId: was.playerId, toPlayerId: player.id, index: was.index, ...art(card.card.scryfallId) });
      }
    }
  }

  // Into a library: a card in one now that was in a pile or a hand before.
  const before = cardPlaces(prev);
  const shrank = new Map<number, number>();
  for (const player of next.players) {
    const was = prev.players.find((p) => p.id === player.id);
    if (was !== undefined && player.handCount < was.handCount) shrank.set(player.id, was.handCount - player.handCount);
  }
  // A card from a hand the viewer does not see: one of that hand's backs, while it has shrunk by more than it sent.
  const fromHidden = (owner: number): number | null => {
    const candidates = [owner, ...next.players.map((p) => p.id)];
    const id = candidates.find((c) => (shrank.get(c) ?? 0) > 0 && prev.players.find((p) => p.id === c)?.hand === null);
    if (id === undefined) return null;
    shrank.set(id, shrank.get(id)! - 1);
    return id;
  };
  for (const player of next.players) {
    (player.libraryIds ?? []).forEach((id, index) => {
      const was = before.get(id);
      if (was?.zone === 'library' || was?.zone === 'battlefield' || was?.zone === 'stack' || was?.zone === 'command') return;
      const flight = { cardId: id, way: 'in', toPlayerId: player.id, index } as const;
      if (was === undefined) {
        // Back from being looked at (a scry kept on top): it never left its library for anywhere.
        if (setAside.has(id)) return;
        const hand = fromHidden(player.id);
        if (hand !== null) out.push({ ...flight, pile: 'hand', fromPlayerId: hand });
        return;
      }
      const from = was.playerId!;
      // Out of a hand only while it shrank: a mulligan's whole hand going back is no put-back.
      if (was.zone === 'hand' && (shrank.get(from) ?? 0) <= 0) return;
      if (was.zone === 'hand') shrank.set(from, shrank.get(from)! - 1);
      out.push({ ...flight, pile: was.zone, fromPlayerId: from });
    });
  }
  return out.sort((a, b) => (a.way === b.way ? 0 : a.way === 'out' ? -1 : 1) || libraryOf(a) - libraryOf(b) || a.index - b.index);
}

/** One card's flight. */
export const FLIGHT_MS = 560;
/** Between one card leaving and the next. */
export const FLIGHT_STAGGER_MS = 120;
/** A riffle's flights: shorter, so a big run still ends inside `RUN_MAX_MS`. */
export const RIFFLE_FLIGHT_MS = 380;
/** The longest a run takes, its last card landed: about the mill sound's length (`g.mill`, 0.8 s). */
export const RUN_MAX_MS = 1000;
/** The most copies one run flies; the cards between them are shown as the last lands. */
export const RUN_MAX_FLYERS = 12;
/** The longest a run waits for its art before its cards are shown on the pile without flying. */
export const ART_WAIT_MS = 1500;
/** Reduced motion: each card's fade on the pile. */
export const FADE_MS = 240;
/** A card's width when nothing on the board says how wide one is drawn. */
const CARD_W = 60;

export interface RunTiming {
  /** Each flight's length. */
  readonly flightMs: number;
  /** When each card of the run leaves (ms from the run's start), or null for one that does not fly. */
  readonly starts: readonly (number | null)[];
  /** When the last card is where it went. */
  readonly totalMs: number;
}

/** How a run of `count` cards flies (see the header's riffle). Pure. */
export function runTiming(count: number): RunTiming {
  if (count <= 0) return { flightMs: 0, starts: [], totalMs: 0 };
  const flyers = Math.min(count, RUN_MAX_FLYERS);
  const full = FLIGHT_MS + (flyers - 1) * FLIGHT_STAGGER_MS;
  const flightMs = full <= RUN_MAX_MS ? FLIGHT_MS : RIFFLE_FLIGHT_MS;
  const staggerMs = flyers === 1 ? 0 : Math.min(FLIGHT_STAGGER_MS, (RUN_MAX_MS - flightMs) / (flyers - 1));
  const starts: (number | null)[] = Array.from({ length: count }, () => null);
  for (let i = 0; i < flyers; i++) {
    const at = flyers === 1 ? 0 : Math.round((i * (count - 1)) / (flyers - 1));
    starts[at] = Math.round(i * staggerMs);
  }
  return { flightMs, starts, totalMs: Math.round((flyers - 1) * staggerMs + flightMs) };
}

/** On a flying copy: its card's id. Its kind is `data-flight` ({@link flightKind}). */
export const FLIGHT_ATTR = 'data-pile-flight';
/** On a pile card fading in (reduced motion). */
const FADE_ATTR = 'data-pile-fade';

export interface PileFlightsHandle {
  /** Remember which element draws each hand and pile card now, and a back of each hidden hand — what the next commit's flights into a library are copied from. Reads no box. */
  snapshot(view: BoardView): void;
  /**
   * Draw `flights` (one frame's), starting `delayMs` from now, at `tempo` (`./tempo.ts`: `delayMs` and the return are on
   * the run's own clock). Hides the cards out of a library on their piles at once. Returns when the last lands, from now.
   */
  fly(flights: readonly PileFlight[], delayMs: number, tempo?: number): number;
  dispose(): void;
}

type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

const centreX = (b: Box): number => b.left + b.width / 2;
const centreY = (b: Box): number => b.top + b.height / 2;

export function installPileFlights(
  canvas: HTMLElement,
  reduced: () => boolean = prefersReducedMotion,
  report?: (data: Record<string, string | number | boolean>) => void,
): PileFlightsHandle {
  const timers = timerSet();
  const flyers = new Set<HTMLElement>();
  /** Every card out of a library hidden on its pile and not yet shown. */
  const hidden = new Map<number, PileFlight>();
  /** Each hand and pile card's element as of the last commit, by id; and a back of each hand the viewer does not see, by player. */
  let drawn = new Map<number, HTMLElement>();
  let backs = new Map<number, HTMLElement>();
  let live = true;

  const schedule = timers.after;

  /** Where a card out of a library lands: its card on its pile. */
  const landing = (f: PileFlight): HTMLElement | null => zoneCard(canvas, f.toPlayerId, f.pile, f.cardId);

  /** Show a hidden card on its pile, as it is drawn now (React may have drawn the pile again meanwhile). */
  function show(f: PileFlight, tempo: number, fade = false): void {
    if (!hidden.delete(f.cardId)) return;
    const el = landing(f);
    if (el === null) return;
    el.removeAttribute(LANDING_ATTR);
    if (!fade) return;
    markTempo(el, tempo);
    el.setAttribute(FADE_ATTR, '');
    schedule(() => el.removeAttribute(FADE_ATTR), FADE_MS / tempo);
  }

  /** What a card into a library flies as: the element that drew it where it was, else (a hidden hand) one of that hand's backs. */
  function source(f: PileFlight): HTMLElement | null {
    const el = drawn.get(f.cardId);
    if (el !== undefined) return el;
    return f.pile === 'hand' ? (zoneBoxOf(canvas, f.fromPlayerId, 'hand')?.querySelector<HTMLElement>('.card-back') ?? backs.get(f.fromPlayerId) ?? null) : null;
  }

  /** A card's box at the middle of `zone`, as wide as a card is drawn there (or anywhere on the board). */
  function middleOf(zone: HTMLElement): Box {
    const z = zone.getBoundingClientRect();
    const width = zone.querySelector('[data-board-card], .card-back')?.getBoundingClientRect().width || canvas.querySelector('[data-board-card]')?.getBoundingClientRect().width || CARD_W;
    const height = width * 1.4;
    return { left: centreX(z) - width / 2, top: centreY(z) - height / 2, width, height };
  }

  function copyOf(el: HTMLElement, f: PileFlight, flightMs: number, tempo: number, at: Box, box: Box): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'board-departure board-pile-flight';
    wrap.setAttribute(FLIGHT_ATTR, String(f.cardId));
    wrap.dataset.flight = flightKind(f);
    wrap.setAttribute('aria-hidden', 'true');
    placeOver(wrap, at, box, { card: true });
    wrap.style.setProperty('--flight-ms', `${flightMs}ms`);
    markTempo(wrap, tempo);
    // Each its own small turn on the way, seeded by the card, so a riffle does not fly as one block.
    wrap.style.setProperty('--flight-turn', `${((f.cardId * 37) % 17) - 8}deg`);
    const piece = document.createElement('div');
    piece.className = 'board-departure__piece';
    const copy = copyOfCard(el);
    copy.removeAttribute(LANDING_ATTR);
    piece.append(copy);
    wrap.append(piece);
    return wrap;
  }

  /** Fly one library's run, one way: every box read, then every copy built. */
  function run(flights: readonly PileFlight[], artWaitMs: number, tempo: number): void {
    const first = flights[0]!;
    const way = first.way;
    const timing = runTiming(flights.length);
    const root = overlayOf(canvas);
    const still = reduced() || root === null;
    // How each run was drawn, for the match log: what flew, and what could not be found to fly.
    const telemetry = (flying: number, unplaced: number): void =>
      report?.({ what: flightKind(first), library: libraryOf(first), cards: flights.length, flying, unplaced, artWaitMs, totalMs: timing.totalMs, reduced: still });
    if (still) {
      telemetry(0, 0);
      if (way === 'out') flights.forEach((f, i) => schedule(() => show(f, tempo, true), Math.round((i * (timing.totalMs - FADE_MS)) / Math.max(1, flights.length - 1)) / tempo));
      return;
    }
    const box = root.getBoundingClientRect();
    const library = zoneBoxOf(canvas, libraryOf(first), 'library')?.getBoundingClientRect() ?? null;
    // Every box first: out of a library, each pile card where it lands; into one, the middle of where each left.
    const plans = flights.flatMap((f, i) => {
      const start = timing.starts[i];
      if (start == null || library === null) return [];
      if (way === 'out') {
        const el = landing(f);
        return el === null ? [] : [{ f, start, el, at: el.getBoundingClientRect() as Box }];
      }
      const el = source(f);
      const zone = zoneBoxOf(canvas, f.fromPlayerId, f.pile);
      return el === null || zone === null ? [] : [{ f, start, el, at: middleOf(zone) }];
    });
    telemetry(plans.length, flights.filter((_, i) => timing.starts[i] != null).length - plans.length);
    for (const { f, start, el, at } of plans) {
      const wrap = copyOf(el, f, timing.flightMs, tempo, at, box);
      // The way between the copy and the library's count mark: out of it from there, into it to there.
      const dx = centreX(library!) - centreX(at);
      const dy = centreY(library!) - centreY(at);
      const scale = String(at.width > 0 ? Math.min(1, Math.max(0.2, library!.width / at.width)) : 1);
      wrap.style.setProperty(way === 'out' ? '--from-x' : '--to-x', `${dx}px`);
      wrap.style.setProperty(way === 'out' ? '--from-y' : '--to-y', `${dy}px`);
      wrap.style.setProperty(way === 'out' ? '--from-scale' : '--to-scale', scale);
      const launch = (): void => {
        root.append(wrap);
        flyers.add(wrap);
        schedule(() => {
          if (way === 'out') show(f, tempo);
          wrap.remove();
          flyers.delete(wrap);
        }, timing.flightMs / tempo);
      };
      if (start === 0) launch();
      else schedule(launch, start / tempo);
    }
    if (way === 'in') return;
    // The cards that do not fly, and any whose pile card or library was not found, show as the run ends.
    const flown = new Set(plans.map((p) => p.f.cardId));
    schedule(() => {
      for (const f of flights) if (!flown.has(f.cardId)) show(f, tempo);
    }, timing.totalMs / tempo);
  }

  return {
    snapshot(view) {
      drawn = new Map();
      for (const el of canvas.querySelectorAll<HTMLElement>(':is([data-zone="hand"], [data-zone="graveyard"], [data-zone="exile"]) [data-board-card]')) {
        const id = Number(el.getAttribute('data-board-card'));
        if (Number.isFinite(id) && !drawn.has(id)) drawn.set(id, el);
      }
      backs = new Map();
      for (const p of view.players) {
        if (p.hand !== null) continue;
        const back = zoneBoxOf(canvas, p.id, 'hand')?.querySelector<HTMLElement>('.card-back');
        if (back != null) backs.set(p.id, back);
      }
    },
    fly(flights, delayMs, tempo = 1) {
      if (!live || flights.length === 0) return 0;
      for (const f of flights) {
        if (f.way !== 'out') continue;
        const el = landing(f);
        if (el === null) continue;
        el.setAttribute(LANDING_ATTR, '');
        hidden.set(f.cardId, f);
      }
      const runs = new Map<string, PileFlight[]>();
      for (const f of flights) runs.set(`${f.way}:${libraryOf(f)}`, [...(runs.get(`${f.way}:${libraryOf(f)}`) ?? []), f]);
      let longest = 0;
      for (const batch of runs.values()) {
        longest = Math.max(longest, runTiming(batch.length).totalMs);
        const start = (): void => {
          // Every flown card's art decoded first; a run whose art never comes is shown without flying.
          let waiting = 1;
          let started = false;
          const asked = Date.now();
          const go = (): void => {
            if (--waiting > 0 || started || !live) return;
            started = true;
            run(batch, Date.now() - asked, tempo);
          };
          for (const f of batch) if (f.way === 'out' && !artReady(cardImageUrl(f.scryfallId), go)) waiting += 1;
          schedule(() => {
            if (started) return;
            started = true;
            const first = batch[0]!;
            report?.({ what: flightKind(first), library: libraryOf(first), cards: batch.length, flying: 0, unplaced: 0, artWaitMs: ART_WAIT_MS, totalMs: 0, reduced: false });
            for (const f of batch) show(f, tempo);
          }, ART_WAIT_MS);
          go();
        };
        // No beat to wait for: started in this commit, so no frame shows the card neither on its pile nor flying.
        if (delayMs <= 0) start();
        else schedule(start, delayMs / tempo);
      }
      return delayMs + longest;
    },
    dispose() {
      live = false;
      timers.clear();
      for (const el of flyers) el.remove();
      flyers.clear();
      for (const f of hidden.values()) landing(f)?.removeAttribute(LANDING_ATTR);
      hidden.clear();
      drawn = new Map();
      backs = new Map();
    },
  };
}
