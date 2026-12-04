/*
 * Boxes for a DOM a test builds. jsdom lays nothing out and gives every element a zero rect, so a
 * suite whose code measures (`getBoundingClientRect`) hands each element the box the case needs.
 *
 *   stubLayout(canvas, { '[data-board-overlay]': { left: 0, top: 0, width: 1000, height: 800 } });
 */

/** Where an element is drawn, in viewport pixels. */
export type Box = { left: number; top: number; width: number; height: number };

/** A whole `DOMRect` for `box`: its far edges, its corner and its JSON. */
export function fakeRect(box: Box): DOMRect {
  const { left, top, width, height } = box;
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => box } as DOMRect;
}

/** `el` measures as `box`. */
export function stubBox(el: Element, box: Box): void {
  el.getBoundingClientRect = () => fakeRect(box);
}

/** Each selector's element under `root` measures as its box; a selector that does not find exactly one element throws. */
export function stubLayout(root: ParentNode, boxes: Readonly<Record<string, Box>>): void {
  for (const [selector, box] of Object.entries(boxes)) {
    const found = root.querySelectorAll(selector);
    if (found.length !== 1) throw new Error(`stubLayout: ${selector} finds ${found.length} elements, not one`);
    stubBox(found[0]!, box);
  }
}
