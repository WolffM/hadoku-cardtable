/* One geometry for every overlay: a point, a box (where something is drawn) and a rect (its edges). */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** `r` as a box relative to `to`. */
export const rel = (r: DOMRect, to: DOMRect): Box => ({ left: r.left - to.left, top: r.top - to.top, width: r.width, height: r.height });

/** The middle of `r`. */
export const centre = (r: Box): Point => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

/** Whether `p` is on `r`, its edges included. */
export const inside = (r: Rect, p: Point): boolean => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
