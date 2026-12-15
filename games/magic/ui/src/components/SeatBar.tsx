/**
 * The pod: every seat around one table, who holds it, who has a pack to pick
 * from, which way the packs go, and the packs waiting in front of each seat.
 *
 * ## A circle, because the pass is a circle
 *
 * The operator, 2026-10-21: *"rather than showing a vertical table can we show a
 * visual circle instead? … display all the avatars and then show arrows between
 * them for who is passing to who."* So the seats sit around a ring in `SeatId`
 * order — the order the pack passes along, which is the content, not the
 * styling — and an arrow between each pair of neighbours points the way this
 * pack goes (`games/magic/packages/draft/src/engine.ts`: left is seat s to s + 1). A seated
 * player's table is turned so their own seat is at the bottom; everyone else's
 * keeps seat 0 there, whichever seat they watch, so pressing a seat moves only
 * its outline and never the table (the operator, 2026-10-21). The arrow into the
 * seat in view — yours, or the one you watch — is drawn lit: where its next pack
 * comes from. The pack and pick counters are the circle's centre.
 *
 * ## The pack a seat is looking at, in its hands
 *
 * A seat that owes a pick holds the pack it is picking from, fanned on its
 * portrait (the operator, 2026-10-28: *"visually display the cardpack that is
 * currently being viewed by a player on their portrait rather than just their
 * border flashing"*), held up in front of the lower part of its face. A seat
 * with nothing to pick holds nothing. A pack passed to an empty-handed seat
 * hops along the arrow into its hands; the next one it takes from its pile is
 * lifted off the pile into them (2026-10-29: *"animate them picking up a new
 * pack"*).
 *
 * ## The packs waiting in front of a seat
 *
 * Every seat picks at its own pace, so packs queue in front of a slow one
 * (`DraftSeatView.queueDepth`). They are drawn as a pile beside the seat, each
 * pack three card backs: the first four each in its own place, the rest on the
 * seat itself (`pack-queue.ts`). A pack that arrives hops along the arrow into
 * the seat; one the seat takes slides into it.
 *
 * ## What a seat may show
 *
 * A face, a name and its pile. Never *which* cards — the payload does not carry
 * them, and this component could not leak them if it tried. See
 * `draft/types.ts`. The face is the seat's watchparty character (`avatarId`: a
 * member's own, an AI seat's persona), or our own mark for a seat with none.
 *
 * ## A spectator's seats are whose draft to watch
 *
 * A person holding no seat watches one drafter's pack and picks (the
 * operator, 2026-10-20). Their circle marks the seat they watch, and pressing
 * another seat watches that one instead.
 *
 * ## HELD, which is the fourth thing a seat can be
 *
 * A seat whose player dropped is released with `{ hold: true }` and reserved
 * against everyone else for a TTL, so they come back to the same chair
 * (`games/magic/server/src/room/draftRooms.ts`). The seat row carries the hold
 * (`heldFor`) for as long as it lasts, and `draft/seatStatus.ts` reads it.
 */

import { forwardRef, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';

import { CardBack } from './CardBack.tsx';
import { seatStatus } from '../draft/seatStatus.ts';
import type { DraftView } from '../draft/types.ts';
import { isWaiting } from '../draft/types.ts';
import { animate, prefersReducedMotion, type Running } from '@hadoku/ui-shell/motion';
import { Avatar, MemberFaces } from '@hadoku/game-ui/components/Avatar.tsx';
import { PlayerName } from '@hadoku/game-ui/room/look.tsx';
import { DraftCounters } from './DraftCounters.tsx';
import { StepGlyph } from './BurnPile.tsx';
import {
  CLEAR,
  FLIGHT_MAX_MS,
  FLIGHT_MIN_MS,
  IN_VIEW,
  LEAVE_MS,
  MS_PER_PX,
  PACK,
  REACT_MS,
  SHOVE_MS,
  STAGGER_MS,
  fixed,
  packSlot,
  pileSearch,
  rad,
  ring,
  type PackSlot,
  type Pile,
  type Room,
} from './pack-queue.ts';
import './spectate.css';

/** Where a pack is drawn: its centre in box units and its turn. */
interface Pose {
  x: number;
  y: number;
  angle: number;
  pose: PackSlot['pose'];
  depth: number;
  /** Where along the ring an arrival's hop ends before it settles into this pose. */
  s: number;
}

interface Leaving {
  key: string;
  from: Pose;
  to: { x: number; y: number };
}

/**
 * The held pack, in face pixels (the face is 40 across): 16 wide, so 22.3 tall,
 * centred under the face's middle and sunk so the face's bottom edge cuts it,
 * showing its top 12 — the lower 30% of the portrait, up to the character's
 * mouth (the operator, 2026-10-29). `HAND_CUT` is the share of it below that
 * edge (`.packq__hand`'s clip).
 */
const HAND = { x: 0, y: 19.15, angle: 0 };
const HAND_CUT = 'inset(-60% -60% 46.2% -60%)';
const HAND_WHOLE = 'inset(-60% -60% 0% -60%)';
/** The held pack's size against a waiting pack's (`.packq__hand`'s width). */
const HAND_SCALE = 1.6;
/** How long a seat takes to pick up the next pack from its pile. */
const PICK_UP_MS = 520;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const round = (_: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v);

/**
 * The seats' name lines, a face's half width with its ring, the counters and
 * the panel's padding box, in the ring's box units — what the piles must clear,
 * and where they may reach.
 */
function useMeasures(ref: RefObject<HTMLDivElement | null>, key: string) {
  const [measures, setMeasures] = useState<{ names: Box[]; centre: Box; faceHalf: number; bounds: Box; unitPx: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const panel = el?.closest<HTMLElement>('.seats');
    if (el === null || el === undefined || panel === null || panel === undefined) return;
    const measure = () => {
      const b = el.getBoundingClientRect();
      const face = el.querySelector('.seatbar__face')?.getBoundingClientRect();
      const centre = el.querySelector('.podcircle__centre')?.getBoundingClientRect();
      if (b.width === 0 || face === undefined || centre === undefined) return;
      const u = b.width / 100;
      const toBox = (r: { left: number; top: number; right: number; bottom: number }): Box => ({
        left: (r.left - b.left) / u,
        top: (r.top - b.top) / u,
        right: (r.right - b.left) / u,
        bottom: (r.bottom - b.top) / u,
      });
      // The panel inside its border: its padding is room a pile may use.
      const p = panel.getBoundingClientRect();
      const inner = { left: p.left + panel.clientLeft, top: p.top + panel.clientTop, right: p.left + panel.clientLeft + panel.clientWidth, bottom: p.top + panel.clientTop + panel.clientHeight };
      const next = {
        names: [...el.querySelectorAll('.seatbar__label')].map((l) => toBox(l.getBoundingClientRect())),
        centre: toBox(centre),
        // The face's ring is 2px outside it (`spectate.css`), at the face's own 40px scale.
        faceHalf: ((face.width / 2) * (44 / 40)) / u,
        bounds: toBox(inner),
        // One percent of the ring's width in CSS pixels: what a flight's length is timed by (`hop`).
        unitPx: u,
      };
      setMeasures((was) => (was !== null && JSON.stringify(was, round) === JSON.stringify(next, round) ? was : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const part of el.querySelectorAll('.seatbar__label, .podcircle__centre')) observer.observe(part);
    return () => observer.disconnect();
  }, [ref, key]);
  return measures;
}

/** How long one slice of the piles' search runs before the screen has the thread back. */
const SLICE_MS = 8;

/**
 * The piles for `room`, searched a slice per task after the pod is drawn
 * (`pileSearch`): a table's first search is far longer than a frame, and run in
 * the render it froze the pod's first frame. Until a table's piles are found its
 * packs are not drawn; a table searched again (another seat watched, the pass
 * turned) keeps its last piles meanwhile.
 */
function usePiles(room: Room | null): Pile[] | null {
  const [found, setFound] = useState<Pile[] | null>(null);
  useEffect(() => {
    if (room === null) return;
    const search = pileSearch(room);
    let timer: ReturnType<typeof setTimeout>;
    const slice = () => {
      const until = performance.now() + SLICE_MS;
      do {
        const step = search.next();
        if (step.done) {
          setFound(step.value);
          return;
        }
      } while (performance.now() < until);
      timer = setTimeout(slice, 0);
    };
    timer = setTimeout(slice, 0);
    return () => clearTimeout(timer);
  }, [room]);
  return room !== null && found?.length === room.faces.length ? found : null;
}

export function SeatBar({ view, onWatch, arrivedWhole = false }: { view: DraftView; onWatch?: (seatId: number) => void; arrivedWhole?: boolean }) {
  const faces = useContext(MemberFaces);
  const viewerSeatId = view.viewer.kind === 'seat' ? view.viewer.seatId : null;
  const watchedId = view.viewer.kind === 'watcher' ? view.viewer.seatId : null;
  const watchable = watchedId !== null && onWatch !== undefined;
  const seats = view.seats;
  const n = seats.length;
  const bottom = Math.max(0, seats.findIndex((s) => s.id === (viewerSeatId ?? 0)));
  const inView = seats.findIndex((s) => s.id === (viewerSeatId ?? watchedId));
  const left = view.passDirection === 'left';
  /** Which way along the ring the giver is from a seat: left passes come from lower s. */
  const giverSide = left ? -1 : 1;
  /** The most that can wait: everyone else's pack. */
  const cap = Math.max(0, n - 1);
  const queueKey = seats.map((s) => Math.min(cap, s.queueDepth)).join(',');
  const queue = useMemo(() => queueKey.split(',').map(Number), [queueKey]);
  const depthOf = (at: number): number => queue[at] ?? 0;

  const boxRef = useRef<HTMLDivElement>(null);
  const measures = useMeasures(boxRef, String(n));
  const track = ring();
  const pct = (p: { x: number; y: number }) => ({ left: `${fixed(p.x)}%`, top: `${fixed(p.y)}%` });
  /** Clockwise from the bottom, in seat order, evenly by distance. */
  const seatS = (at: number): number => (((at - bottom + n) % n) * track.length) / n;
  const giverOf = (at: number): number => (at + giverSide + n) % n;
  const head = (at: number): number => seatS(at) + giverSide * CLEAR;
  /** Along the arrow into seat `at`: `a` pack widths back from its head. */
  const onArrow = (at: number, a: number): number => head(at) + giverSide * a * PACK;

  const arcs = seats.map((_, at) => {
    const next = (at + 1) % n;
    const s0 = seatS(at) + CLEAR;
    let s1 = seatS(next) - CLEAR;
    if (s1 < s0) s1 += track.length;
    const points = left ? track.points(s0, s1) : track.points(s1, s0);
    const intoView = left ? next === inView : at === inView;
    return { d: track.path(points), points, intoView };
  });

  /** Which side of seat `at`'s face its arrow arrives on; straight above or below it, its inward side. */
  const sideOf = (at: number): 1 | -1 => {
    const face = track.at(seatS(at));
    const dx = track.at(onArrow(at, 0)).x - face.x;
    return Math.abs(dx) > 1 ? (Math.sign(dx) as 1 | -1) : face.x < 50 ? 1 : -1;
  };

  // The piles need the names' and the counters' own boxes: measured, then the room is searched once per table.
  const room = useMemo((): Room | null => {
    if (measures === null || n < 2) return null;
    return {
      faces: seats.map((_, at) => track.at(seatS(at))),
      sides: seats.map((_, at) => sideOf(at)),
      heads: seats.map((_, at) => track.at(onArrow(at, 0))),
      faceHalf: measures.faceHalf,
      names: measures.names,
      centre: measures.centre,
      arrows: arcs.map((arc) => ({ points: arc.points, width: arc.intoView ? 1.2 : 0.9 })),
      // Arc `at` runs from seat `at` to the next: into the next passing left, into `at` passing right.
      inbound: seats.map((_, at) => (left ? (at - 1 + n) % n : at)),
      hub: track.centre,
      bounds: measures.bounds,
    };
    // The room is the table's: seats, direction, the lit arrow and the measured boxes.
  }, [measures, n, bottom, left, inView]);
  const piles = usePiles(room);

  /**
   * Where pack `i` of `depth` at seat `at` is drawn, as one centre and one turn in
   * the box, so moving from any pose to any other is one animation of left,
   * top and rotate.
   */
  const poseOf = (piles: readonly Pile[], at: number, i: number, depth: number): Pose => {
    const face = track.at(seatS(at));
    const sx = sideOf(at);
    const slot = packSlot(i, depth, piles[at]!);
    return { x: face.x + slot.x * sx * PACK, y: face.y + slot.y * PACK, angle: slot.r * sx, pose: slot.pose, depth, s: onArrow(at, 0) };
  };
  const tailOf = (at: number): number => seatS(giverOf(at)) - giverSide * CLEAR;

  const waitingKey = seats.map((s) => (isWaiting(view, s.id) ? 1 : 0)).join(',');
  const holding = useMemo(() => waitingKey.split(',').map((w) => w === '1'), [waitingKey]);
  /** Where seat `at`'s held pack is drawn: on its face, in the face's own pixels. */
  const handOf = (at: number): Pose => {
    const face = track.at(seatS(at));
    const px = (measures?.faceHalf ?? 0) / 22;
    return { x: face.x + HAND.x * px, y: face.y + HAND.y * px, angle: HAND.angle, pose: 'tidy', depth: 0, s: onArrow(at, 0) };
  };

  // One motion rule: the pod moves only when the draft steps on screen. A pick
  // seen live changes the depths, and only that starts motion — all of it here,
  // in the depth change's own effect. A pack that arrives hops from the giver's
  // end along its arrow and ends exactly in its pose; a pack whose pose changed
  // with the depth moves there, after the new packs have landed when the pile
  // grew, at once when it shrank, one after another so the shove reads as a
  // reaction; a pack that leaves slides into its seat and fades. Anything else
  // that moves a pose — the first draw, a view that arrived whole (a reload, a
  // rejoin, a watch), the table measured again, another seat watched — is drawn
  // in place: no pack has a transition of its own.
  const previous = useRef<{ queue: readonly number[]; holding: readonly boolean[] } | null>(null);
  const angles = useRef<Map<string, number>>(new Map());
  const lastPoses = useRef<Map<string, Pose>>(new Map());
  const elements = useRef<Map<string, HTMLElement>>(new Map());
  /** One percent of the ring in CSS pixels, from the resize-observed measures; until they arrive, the ring's usual size. */
  const unitPx = measures?.unitPx ?? 2.64;
  const [leaving, setLeaving] = useState<Leaving[]>([]);
  const moving = useRef(new Set<Running>());
  useEffect(() => () => moving.current.forEach((r) => r.cancel()), []);

  /** A turn as close as possible to `near`, so no pack ever spins the long way round. */
  const closest = (angle: number, near: number | undefined): number =>
    near === undefined ? angle : angle + 360 * Math.round((near - angle) / 360);

  /** The hop: points along the arrow from the giver's end, then the pose itself. */
  const hop = (at: number, pose: Pose) => {
    const from = tailOf(at);
    let to = pose.s;
    // Unwrapped so the hop runs the short way, along the arrow.
    if (Math.abs(to - from) > track.length / 2) to += Math.sign(from - to) * track.length;
    const steps = 8;
    const points = Array.from({ length: steps + 1 }, (_, k) => {
      const p = track.at(from + ((to - from) * k) / steps);
      // A little hop off the arrow, inward, highest half way.
      const lift = Math.sin((Math.PI * k) / steps) * 1.4 * PACK;
      return { x: p.x - lift * Math.sin(rad(p.heading)), y: p.y + lift * Math.cos(rad(p.heading)), angle: p.heading + 180 };
    });
    points.push({ x: pose.x, y: pose.y, angle: pose.angle });
    for (let k = points.length - 2; k >= 0; k--) points[k]!.angle = closest(points[k]!.angle, points[k + 1]!.angle);
    const lengths = points.map((p, k) => (k === 0 ? 0 : Math.hypot(p.x - points[k - 1]!.x, p.y - points[k - 1]!.y)));
    const total = lengths.reduce((a, b) => a + b, 0) || 1;
    let run = 0;
    const frames = points.map((p, k) => {
      run += lengths[k]!;
      return { offset: run / total, opacity: k === 0 ? 0 : 1, ...pct(p), rotate: `${fixed(p.angle)}deg` };
    });
    const duration = Math.min(FLIGHT_MAX_MS, Math.max(FLIGHT_MIN_MS, total * unitPx * MS_PER_PX));
    return { frames, duration };
  };

  /** The pile's front pack lifted into the hands: from its pile pose at a pile pack's size, up off the pile, and down into the hands, fanned. */
  const pickUp = (from: Pose, to: Pose): Keyframe[] => {
    const mid = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - 1.2 * PACK };
    const angle = closest(from.angle, to.angle);
    return [
      { offset: 0, ...pct(from), rotate: `${fixed(angle)}deg`, scale: `${fixed(1 / HAND_SCALE)}`, clipPath: HAND_WHOLE },
      { offset: 0.55, ...pct(mid), rotate: `${fixed((angle + to.angle) / 2)}deg`, scale: '1', clipPath: HAND_WHOLE },
      { offset: 1, ...pct(to), rotate: `${fixed(to.angle)}deg`, scale: '1', clipPath: HAND_CUT },
    ];
  };

  // No pack is drawn before its table's piles are found: it would only slide in from the wrong place.
  const poses = new Map<string, Pose>();
  seats.forEach((seat, at) => {
    for (let i = 0; piles !== null && i < depthOf(at); i++) {
      const key = `${seat.id}:${i}`;
      const pose = poseOf(piles, at, i, depthOf(at));
      pose.angle = closest(pose.angle, angles.current.get(key));
      poses.set(key, pose);
    }
  });

  /** The motion of one step of the draft, from the depths and hands `was` to these. */
  const step = ({ queue: was, holding: held }: { queue: readonly number[]; holding: readonly boolean[] }): Leaving[] => {
    const gone: Leaving[] = [];
    /** Whether seat `at` passed a pack this step: it holds, or has waiting, fewer than it did. */
    const passed = (at: number): boolean => (holding[at] ? 1 : 0) + depthOf(at) < (held[at] ? 1 : 0) + (was[at] ?? 0);
    const move = (key: string, frames: Keyframe[], options: KeyframeAnimationOptions) => {
      const el = elements.current.get(key);
      if (el === undefined) return;
      const r = animate(el, frames, { easing: 'cubic-bezier(.45,.05,.35,1)', fill: 'backwards', ...options });
      moving.current.add(r);
      void r.finished.then(() => moving.current.delete(r));
    };
    seats.forEach((seat, at) => {
      const depth = depthOf(at);
      const before = was[at] ?? 0;
      let landed = 0;
      // A pile not yet found draws no pack, so nothing of it moves.
      for (let i = before; i < depth && piles !== null; i++) {
        const key = `${seat.id}:${i}`;
        const delay = (i - before) * STAGGER_MS;
        const { frames, duration } = hop(at, poses.get(key)!);
        move(key, frames, { duration, delay });
        landed = Math.max(landed, delay + duration);
      }
      // Picked up: the pile's front pack is lifted off it into the seat's hands and fanned there — the
      // hand itself flies from where that pack stood — and the packs behind it each move up a place.
      // Any other pack leaving goes into the seat.
      const front = lastPoses.current.get(`${seat.id}:0`);
      const pickedUp = holding[at] && held[at] === true && depth < before && front !== undefined;
      for (let i = 0; i < Math.min(before, depth); i++) {
        const key = `${seat.id}:${i}`;
        const from = lastPoses.current.get(pickedUp ? `${seat.id}:${i + 1}` : key);
        const to = poses.get(key);
        if (from === undefined || to === undefined || (from.x === to.x && from.y === to.y && from.angle === to.angle)) continue;
        move(
          key,
          [
            { ...pct(from), rotate: `${fixed(from.angle)}deg` },
            { ...pct(to), rotate: `${fixed(to.angle)}deg` },
          ],
          { duration: SHOVE_MS, delay: (depth > before ? landed : 0) + i * REACT_MS },
        );
      }
      if (pickedUp) move(`${seat.id}:hand`, pickUp(front, handOf(at)), { duration: PICK_UP_MS });
      const seatAt = track.at(seatS(at));
      for (let i = pickedUp ? depth + 1 : depth; i < before; i++) {
        const from = lastPoses.current.get(`${seat.id}:${i}`);
        if (from) gone.push({ key: `${seat.id}:${i}:${performance.now()}`, from, to: seatAt });
      }
      // Empty-handed, and passed a pack: it hops along the arrow into the seat's hands. A pack opened at the table's start of a round is drawn in place.
      if (holding[at] && held[at] === false && depth === 0 && passed(giverOf(at))) {
        const { frames, duration } = hop(at, handOf(at));
        // Whole in flight; the face's edge cuts it as it lands.
        move(`${seat.id}:hand`, frames.map((f, k) => ({ ...f, clipPath: k === frames.length - 1 ? HAND_CUT : HAND_WHOLE })), { duration });
      }
    });
    return gone;
  };

  useLayoutEffect(() => {
    const was = previous.current;
    previous.current = { queue, holding };
    const gone = was !== null && !arrivedWhole && !prefersReducedMotion() ? step(was) : [];
    if (gone.length > 0) setLeaving((all) => [...all, ...gone]);
    // Keyed on the queue and the hands: `step` and `poses` are this render's.
  }, [queue, holding]);
  // Every drawn pose, whatever drew it, is where the next step moves from.
  useLayoutEffect(() => {
    for (const [key, pose] of poses) angles.current.set(key, pose.angle);
    lastPoses.current = poses;
  });

  return (
    <section className="seats" data-testid="seat-bar" aria-label="Seats">
      <div className="podcircle" ref={boxRef}>
        <svg
          className="podcircle__ring"
          viewBox="0 0 100 100"
          role="img"
          aria-label={`passing ${view.passDirection}`}
          data-testid="pass-direction"
          data-direction={view.passDirection}
        >
          <defs>
            <marker id="podcircle-head" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path className="podcircle__head" d="M1 1 L8 5 L1 9" />
            </marker>
            <marker id="podcircle-head-in" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path className="podcircle__head podcircle__head--in" d="M1 1 L8 5 L1 9" />
            </marker>
          </defs>
          {n > 1 && arcs.map((arc, at) => <path key={at} className={arc.intoView ? 'podcircle__arc podcircle__arc--in' : 'podcircle__arc'} d={arc.d} />)}
        </svg>

        {n > 1 && measures !== null && (
          <div className="packq" aria-hidden="true">
            {[...poses].map(([key, pose]) => {
              const [seatId, i] = key.split(':');
              return (
                <Pack
                  key={key}
                  testId={`seat-${seatId}-pack-${i}`}
                  pose={pose}
                  place={pct(pose)}
                  ref={(el) => {
                    if (el) elements.current.set(key, el);
                    else elements.current.delete(key);
                  }}
                />
              );
            })}
            {seats.map((seat, at) =>
              holding[at] ? (
                <Hand
                  key={`${seat.id}:hand`}
                  testId={`seat-${seat.id}-holding`}
                  place={pct(handOf(at))}
                  ref={(el) => {
                    if (el) elements.current.set(`${seat.id}:hand`, el);
                    else elements.current.delete(`${seat.id}:hand`);
                  }}
                />
              ) : null,
            )}
            {leaving.map((l) => (
              <Leaver key={l.key} from={l.from} place={pct} to={l.to} onDone={() => setLeaving((all) => all.filter((x) => x.key !== l.key))} />
            ))}
          </div>
        )}

        {/* After the piles, so a pack that reaches the middle passes under the counters. */}
        <div className="podcircle__centre">
          <DraftCounters view={view} />
        </div>

        <ol className="podcircle__seats">
          {seats.map((seat, at) => {
            const waiting = isWaiting(view, seat.id);
            const isYou = seat.id === viewerSeatId;
            const watched = seat.id === watchedId;
            const status = seatStatus(seat);
            const held = status === 'held';
            const depth = depthOf(at);
            const look = seat.occupant?.kind === 'human' ? faces[seat.occupant.participantId]?.look : undefined;
            return (
              <li
                key={seat.id}
                className={[
                  'seatbar__seat',
                  waiting ? 'seatbar__seat--waiting' : 'seatbar__seat--done',
                  isYou ? 'seatbar__seat--you' : '',
                  watched ? 'seatbar__seat--watched' : '',
                  held ? 'seatbar__seat--held' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={pct(track.at(seatS(at)))}
                data-testid={`seat-${seat.id}`}
                data-waiting={waiting ? 'true' : 'false'}
                data-occupant={status}
                data-queue={depth}
                data-watched={watched ? '' : undefined}
                data-swamped={depth > IN_VIEW ? '' : undefined}
                data-pile={piles?.[at]?.along}
              >
                {watchable && !watched && (
                  <button
                    type="button"
                    className="seatbar__watch"
                    data-testid={`seat-${seat.id}-watch`}
                    aria-label={`Watch ${seat.displayName}`}
                    onClick={() => onWatch(seat.id)}
                  />
                )}
                <span className="seatbar__face">
                  <Avatar id={seat.avatarId} look={look} fallback="mark" />
                </span>
                <span className="seatbar__label">
                  {/* Your own seat is named like every other; the lit ring at the bottom marks it as yours. */}
                  <span className="seatbar__name" title={seat.displayName}>
                    {status === 'empty' ? <em>empty</em> : <PlayerName name={seat.displayName} />}
                  </span>
                  {held && (
                    <span className="seatbar__held" data-testid={`seat-${seat.id}-held`}>
                      held
                    </span>
                  )}
                  {(seat.burnedCount ?? 0) > 0 && <BurnPips seatId={seat.id} count={seat.burnedCount ?? 0} />}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

/** The most burns drawn one flame each; past it, one flame and the count. */
const BURN_PIPS = 5;

/** How many cards a seat has burned (a format's burn step), public to everyone: flame pips beside its name. */
function BurnPips({ seatId, count }: { seatId: number; count: number }) {
  const many = count > BURN_PIPS;
  return (
    <span className="seatbar__burned" data-testid={`seat-${seatId}-burned`} data-count={count} aria-label={`${count} burned`}>
      {Array.from({ length: many ? 1 : count }, (_, i) => (
        <span key={i} className="seatbar__burn-pip" aria-hidden="true">
          <StepGlyph kind="burn" />
        </span>
      ))}
      {many && <span className="seatbar__burn-count">{count}</span>}
    </span>
  );
}

/** The three backs a pack is drawn as, nudged apart like a squared-up mini-deck. */
const STACK = [-1, 0, 1];

/** A pack's three backs: one element for every pack and hand, so a step's re-render never redraws them. */
const BACKS = STACK.map((k) => <CardBack key={k} className="packq__card" style={{ '--k': k } as CSSProperties} />);

/** One waiting pack: placed by its centre and turn; its pose's shake lives on the stack inside. */
const Pack = forwardRef<HTMLSpanElement, { pose: Pose; place: { left: string; top: string }; testId: string }>(function Pack(
  { pose, place, testId },
  ref,
) {
  return (
    <span
      ref={ref}
      className="packq__pack"
      data-testid={testId}
      style={{ left: place.left, top: place.top, rotate: `${fixed(pose.angle)}deg` }}
    >
      <span className="packq__stack" data-pose={pose.pose} style={{ '--shake': Math.max(0, pose.depth - 1) } as CSSProperties}>
        {BACKS}
      </span>
    </span>
  );
});

/** The pack a seat is picking from: three backs fanned in its hands, held up in front of its portrait. */
const Hand = forwardRef<HTMLSpanElement, { place: { left: string; top: string }; testId: string }>(function Hand({ place, testId }, ref) {
  return (
    <span ref={ref} className="packq__hand" data-testid={testId} style={{ left: place.left, top: place.top, rotate: `${HAND.angle}deg`, clipPath: HAND_CUT }}>
      {BACKS}
    </span>
  );
});

/** A pack that left its pile and was not picked up: from its last pose into its seat, fading. */
function Leaver({
  from,
  to,
  place,
  onDone,
}: {
  from: Pose;
  to: { x: number; y: number };
  place: (p: { x: number; y: number }) => { left: string; top: string };
  onDone: () => void;
}) {
  const el = useRef<HTMLSpanElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const start = place(from);
  useLayoutEffect(() => {
    const node = el.current;
    if (node === null) return done.current();
    const end = place(to);
    let live = true;
    const anim = animate(
      node,
      [
        { ...start, rotate: `${fixed(from.angle)}deg`, opacity: 1, scale: '1' },
        { ...end, rotate: `${fixed(from.angle)}deg`, opacity: 0, scale: '0.6' },
      ],
      { duration: LEAVE_MS, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'forwards' },
    );
    void anim.finished.then(() => live && done.current());
    return () => {
      live = false;
      anim.cancel();
    };
    // Runs once: a leaving pack's path is fixed when it leaves.
  }, []);
  return (
    <span ref={el} className="packq__pack packq__leaving" style={{ left: start.left, top: start.top, rotate: `${fixed(from.angle)}deg` } as CSSProperties}>
      <span className="packq__stack">
        {BACKS}
      </span>
    </span>
  );
}

/** A loading ghost the width of `em` characters, one line tall. */
export function Ghost({ em }: { em: number }) {
  return (
    <span className="draft-ghost draft-ghost--text" style={{ width: `${em}em` }}>
      {' '}
    </span>
  );
}

/**
 * The pod before the draft's table arrives (`DraftSkeleton`): the same ring,
 * faces, names and counters in the same boxes, with nobody in them yet.
 */
export function SeatBarSkeleton({ seats: n }: { seats: number }) {
  const track = ring();
  const seatS = (at: number): number => (at * track.length) / n;
  const arcs = Array.from({ length: n }, (_, at) => {
    const s0 = seatS(at) + CLEAR;
    let s1 = seatS(at + 1) - CLEAR;
    if (s1 < s0) s1 += track.length;
    return track.path(track.points(s0, s1));
  });
  const counter = (label: string) => (
    <div className="counter">
      <span className="counter__label">{label}</span>
      <span className="counter__value">
        <Ghost em={0.6} />
      </span>
      <span className="counter__of">
        <Ghost em={2.6} />
      </span>
    </div>
  );
  return (
    <section className="seats" data-skeleton="seats" aria-hidden="true">
      <div className="podcircle">
        <svg className="podcircle__ring" viewBox="0 0 100 100">
          {n > 1 && arcs.map((d, at) => <path key={at} className="podcircle__arc podcircle__arc--ghost" d={d} />)}
        </svg>
        <div className="podcircle__centre" data-skeleton="centre">
          <div className="counters">
            {counter('Pack')}
            {counter('Pick')}
          </div>
        </div>
        <ol className="podcircle__seats">
          {Array.from({ length: n }, (_, at) => {
            const p = track.at(seatS(at));
            return (
              <li key={at} className="seatbar__seat" style={{ left: `${fixed(p.x)}%`, top: `${fixed(p.y)}%` }}>
                <span className="seatbar__face draft-ghost" data-skeleton={`face-${at}`} />
                <span className="seatbar__label" data-skeleton={`name-${at}`}>
                  <span className="seatbar__name">
                    <Ghost em={3.4} />
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
