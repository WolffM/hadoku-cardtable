/*
 * Where a dragged card drops: the snap from a pointer to a slot and a place in it, on the geometry
 * the board's rows were drawn with. Pure, and in pixels: the caller reads the boxes off the DOM
 * (`placement.ts`'s `viewerGeometry`) and `arrangement.test.ts` drives it with boxes of its own.
 *
 * Where in a card's box a drop lands says which of three things the player meant: stack on top of it,
 * stack under it, or go in front of its pile. Stacking is the easy case, most of the card's box by
 * width; reordering is a thin strip at each edge. A drop on the row's own box is "at the end of this
 * row, on its own". A hand does not stack, so a drop there is only ever a reorder.
 *
 * ## Stacking: deliberate as well as free
 *
 * There are no snapping zones: a card goes wherever the player puts it, above or below another in any
 * order. So a row is a list of PILES rather than a list of cards, and the drop's place in a card's box
 * (`snapTo`) is how the player says which.
 *
 * Forge's own client has this as two preferences — `UI_STACK_CREATURES` and `UI_MAX_STACK_DEPTH`
 * (default `4`, `ForgePreferences.java:93,96`, consumed by `VField.java:33` and
 * `VCardDisplayArea.java:380`). We took the idea and not the implementation: stacking here is per pile
 * rather than per player, it is never automatic, and the depth is not refused — a pile of nine is
 * drawn, with the FAN capped at Forge's four so the offsets stay legible (`card.css`), and every card in
 * the pile narrowed by that same capped fan (`CardOnBoard`'s inline `--pile-fan`). Refusing a drop the
 * player made is worse than a tight fan.
 */
import type { ArrangeSlot, DropTarget } from './arrangement.ts';

/** A box in viewport pixels — what `getBoundingClientRect` gives, minus the methods. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * A slot the dragged card may land in, as the geometry the snap reads: the slot's
 * own box, and the box of the BASE card of each pile in it, in drawing order. An
 * empty slot has no piles and is still a slot — that is the point of it.
 */
export interface SlotGeometry {
  readonly slot: ArrangeSlot;
  readonly box: Box;
  /**
   * Every column of the slot in drawing order: a pile's base card, or a gap (`id: null`).
   * `size` is how many cards the pile holds (absent: one) — `snapTo` needs it to know whether
   * the card being dragged IS the whole pile under the pointer, or only part of one.
   */
  readonly piles: readonly { readonly id: number | null; readonly box: Box; readonly size?: number }[];
  /**
   * One column's pitch (a card's width plus the gap between cards), for
   * placing a card in a column past the row's end. Read off any card on the
   * same battlefield, so an empty row knows it too; null when none is drawn.
   */
  readonly step?: number | null;
}

/** What the pointer is snapped to: where the card will land, and the bar that says so. */
export interface Snap {
  readonly slot: ArrangeSlot;
  readonly target: DropTarget;
  /**
   * The indicator: `before` a card, `end` of a slot, or a `stack` on the top or
   * bottom of one. Attached to a card (`card`, the pile base it is drawn on) or,
   * for an empty slot, to the slot alone.
   */
  readonly kind: 'before' | 'end' | 'stack-top' | 'stack-bottom' | 'at';
  readonly card: number | null;
  readonly bar: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
}

/** How far a point is from a box: nought inside it, the straight line to the nearest edge outside. */
function distanceTo(box: Box, x: number, y: number): number {
  const dx = Math.max(box.left - x, 0, x - box.right);
  const dy = Math.max(box.top - y, 0, y - box.bottom);
  return Math.hypot(dx, dy);
}

const BAR = 3;
/** How far from every slot a pointer may be and still snap. Past it the drop is nowhere, and does nothing. */
export const SNAP_RADIUS = 80;

/**
 * Every column that fits the row's width is a place to put a card — the operator, 2026-10-09, after
 * four reports of a card that could be dragged left but not right: *"just let people put cards wherever
 * they want and always draw all the placement locations."* Beyond the row's last real column (a card or
 * a gap), one gap pile per pitch up to the row's right edge; `snapTo` then treats them like any other gap,
 * which deletes every special case there used to be for "past the end" and "its own column".
 */
export function withColumnsToWidth(slot: SlotGeometry): SlotGeometry {
  const step = slot.step ?? null;
  if (slot.slot === 'hand' || step === null || step <= 0) return slot;
  const piles = [...slot.piles];
  const last = piles[piles.length - 1]?.box ?? null;
  const width = last === null ? step - 6 : last.right - last.left;
  const top = last?.top ?? slot.box.top + 4;
  const bottom = last?.bottom ?? slot.box.bottom - 4;
  let left = last === null ? slot.box.left + 4 : last.left + step;
  // A column counts while it STARTS inside the row: a pointer one pitch past the last card is in a
  // column that may only partly fit, and it still lands there (`stacking.spec.ts`).
  while (left < slot.box.right - 4 && piles.length < 64) {
    piles.push({ id: null, box: { left, top, right: left + width, bottom } });
    left += step;
  }
  return { ...slot, piles };
}

/**
 * How many of the columns `withColumnsToWidth` adds fit the row WHOLE — the empty columns the placement
 * scaffold draws (a partly fitting one would reflow the grid mid-drag). `row` is the list's content box,
 * `width` a card's (`card-size.ts`), `gap` the list's own `column-gap`.
 */
export function virtualColumns(row: { readonly left: number; readonly right: number }, lastRight: number | null, count: number, width: number | null, gap: number): number {
  if (width === null || width <= 0) return 0;
  const step = width + gap;
  let left = lastRight === null ? row.left : lastRight + gap;
  let n = 0;
  while (left + width <= row.right + 1 && count + n < 64) {
    n += 1;
    left += step;
  }
  return n;
}

/**
 * The slot, and the place in it, that a pointer at `(x, y)` snaps to (the operator:
 * *"i should have complete freedom about what card slot i can drag cards to"*).
 *
 * **Nearest, not containing.** The slot is the one whose box the pointer is in or,
 * failing that, nearest to — so a card let go in the gap between two rows, or
 * beside a lane, still lands somewhere sensible instead of nowhere — but only
 * within `SNAP_RADIUS` of one: a card let go over the opponent's side is nowhere. Empty slots
 * count: with no piles in it a slot snaps to `end`, which is how a card is put in
 * an empty row.
 *
 * Within the slot it is the nearest pile. Over a pile's own box a battlefield card
 * reads WIDTH first: a thin strip at the left or right edge is "in front of
 * this pile" / "after it"; the rest — most of the card — stacks on it (upper half)
 * or under it (lower half). A hand does not stack (its slot is `hand`): it is only
 * ever before or after. "After" the last pile is the slot's `end`; after any other
 * it is in front of the next one.
 *
 * `dragging`: the card being moved. Its own column is not a place to put it — not a stack onto
 * itself, not "before" itself — and the column right after it is where it already is. Before
 * this (2026-10-08, the operator: "moving it directly to the right just doesn't work"), the
 * dimmed card under the pointer was a pile like any other: its middle stacked the card onto
 * itself (which `withMove` turned into "the end of the row"), its edges offered the gap it was
 * already in, and the one-column-right move was a thin strip at the neighbour's far edge.
 */
export function snapTo(slots: readonly SlotGeometry[], x: number, y: number, dragging: number | null = null, whole = false): Snap | null {
  let best: SlotGeometry | null = null;
  let bestDistance = Infinity;
  for (const slot of slots) {
    const d = distanceTo(slot.box, x, y);
    if (d < bestDistance) {
      best = slot;
      bestDistance = d;
    }
  }
  if (best === null || bestDistance > SNAP_RADIUS) return null;
  const { slot, box, piles } = best;
  const stacking = slot !== 'hand';
  /** The row's start, its bar at the row's left: a row with no column at all (its pitch unknown), or one that is the dragged card's alone. */
  const endOfRow = (): Snap => {
    const height = Math.min(box.bottom - box.top, 96);
    return { slot, target: { kind: 'end' }, kind: 'end', card: null, bar: { left: box.left + 4, top: (box.top + box.bottom - height) / 2, width: BAR, height } };
  };
  if (piles.length === 0) return endOfRow();
  // The dragged card's own column (a pile of just itself, or the pile it heads when `whole` carries all of it) is never the target.
  const own = (p: { readonly id: number | null; readonly size?: number }): boolean => dragging !== null && p.id === dragging && (whole || (p.size ?? 1) <= 1);
  let at = -1;
  let nearest = Infinity;
  piles.forEach((pile, i) => {
    if (own(pile)) return;
    const d = distanceTo(pile.box, x, y);
    if (d < nearest) {
      at = i;
      nearest = d;
    }
  });
  // Every column is the dragged card's own: the row is its alone, and it stays.
  if (at === -1) return endOfRow();
  const ownBox = dragging === null ? null : (piles.find((p) => own(p))?.box ?? null);
  if (stacking && ownBox !== null && distanceTo(ownBox, x, y) === 0) {
    // On its own box: it stays — a self target `withMove` leaves in place.
    return { slot, target: { kind: 'before', id: dragging! }, kind: 'before', card: dragging!, bar: { left: ownBox.left - BAR - 1, top: ownBox.top, width: BAR, height: ownBox.bottom - ownBox.top } };
  }
  const pile = piles[at]!;
  const { left, top, right, bottom } = pile.box;
  /*
   * Over a gap: the card goes into that column. Past the last column, by
   * a whole column's pitch or more: a new column there, with gaps opened up to
   * it — "a particular slot further to the right". Within one pitch past the
   * last card it is still the row's `end`, as it always was.
   */
  if (stacking && pile.id === null) {
    return { slot, target: { kind: 'at', column: at }, kind: 'at', card: null, bar: { left: left - BAR - 1, top, width: BAR, height: bottom - top } };
  }
  // The next column that is not the dragged card's own (its own is where it came from, not a place).
  const nextAt = piles.findIndex((p, i) => i > at && !own(p));
  // A hand has no gaps (`withHandMove` writes piles of one), so a null id can only be a battlefield gap, handled above.
  const pileId = pile.id ?? -1;
  const height = bottom - top;
  const width = right - left;
  const inside = nearest === 0;
  /*
   * Width is read first, not height: a thin strip at each edge (`EDGE`, a
   * fraction of the card's width) is before/after, and the whole rest of the
   * card — most of it — stacks, on top or underneath by which half of the
   * height the pointer is in. The previous rule read HEIGHT thirds instead —
   * top stacks on, bottom stacks under, and the whole MIDDLE third (any x)
   * reordered — so a drop anywhere near a card's vertical centre missed the
   * stack and reordered instead, which is most drops aimed at a card.
   */
  const EDGE = 0.12;
  if (stacking && inside && height > 0 && width > 0) {
    const fx = (x - left) / width;
    if (fx > EDGE && fx < 1 - EDGE) {
      const onTop = y - top < height / 2;
      return onTop
        ? {
            slot,
            target: { kind: 'stack', id: pileId, onTop: true },
            kind: 'stack-top',
            card: pileId,
            bar: { left, top: top - BAR / 2, width, height: BAR + 1 },
          }
        : {
            slot,
            target: { kind: 'stack', id: pileId, onTop: false },
            kind: 'stack-bottom',
            card: pileId,
            bar: { left, top: bottom - BAR / 2 - 1, width, height: BAR + 1 },
          };
    }
  }
  if (x < (left + right) / 2) {
    return {
      slot,
      target: { kind: 'before', id: pileId },
      kind: 'before',
      card: pileId,
      bar: { left: left - BAR - 1, top, width: BAR, height },
    };
  }
  const nextId = nextAt === -1 ? undefined : piles[nextAt]!.id;
  // After this pile, where the next column is a gap: into that gap.
  if (nextId === null) {
    return { slot, target: { kind: 'at', column: nextAt }, kind: 'at', card: null, bar: { left: right + 1, top, width: BAR, height } };
  }
  return {
    slot,
    target: nextId === undefined ? { kind: 'end' } : { kind: 'before', id: nextId },
    kind: nextId === undefined ? 'end' : 'before',
    card: nextId === undefined ? pileId : nextId,
    bar: { left: right + 1, top, width: BAR, height },
  };
}
