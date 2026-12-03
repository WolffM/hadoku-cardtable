/**
 * The draft body's fit to the window and the divider between its two rows: the pack's row and the
 * picks' row share the height below the body's top, and the player may move the line between them.
 * One module, because the fit and the divider share the page's share and each body's last height.
 */

import { useEffect, useRef, useState } from "react";
import { nextFrame } from "@hadoku/ui-shell/motion";
import { uiPx } from "@hadoku/ui-shell/settings";
import { remember, remembered } from "@hadoku/ui-shell/storage";

import { smallestFitHeight } from "./cardFit.ts";
import { PACK_ROW_MIN, packRowHeight, POOL_MIN_H } from "./PackView.tsx";

/** The nearest ancestor of `el` that scrolls vertically, if any. */
function scrollBoxOf(el: HTMLElement): HTMLElement | null {
  for (
    let a = el.parentElement;
    a !== null && a !== document.body;
    a = a.parentElement
  ) {
    if (/^(auto|scroll)$/.test(getComputedStyle(a).overflowY)) return a;
  }
  return null;
}

/**
 * How tall the pack's row must be for the open question over it (`.draft__ask`) to show its first
 * card whole, its words above it: 0 when none is open. A question with no cards needs all of itself.
 */
function askNeed(body: HTMLElement): number {
  const ask = body.querySelector<HTMLElement>(":scope > .draft__main > .draft__ask");
  if (ask === null) return 0;
  const style = getComputedStyle(ask);
  const card = ask.querySelector(".draft__ask-choices > .card");
  if (card === null) return ask.scrollHeight;
  return (
    card.getBoundingClientRect().bottom -
    ask.getBoundingClientRect().top +
    ask.scrollTop +
    (parseFloat(style.paddingBottom) || 0) +
    (parseFloat(style.borderBottomWidth) || 0)
  );
}

/**
 * The draft body's ref: exactly as tall as the window below it, so the two
 * rows fill the screen and the page itself never scrolls (`draft.css`,
 * layout), and the pack's row out of that height (`packRowHeight`), fan or
 * grid, leaving the picks' row at least what the pod's column beside them
 * needs at its smallest fit, but never less than a whole card above it (a
 * question's, when one is open): past that the column scrolls. The draft's
 * skeleton (`DraftSkeleton`) wears it too, so the draft lands on the same
 * lines. Where the player has dragged the
 * divider between the rows (`PackDivider`), the pack's row is their share of
 * the height instead, inside the same floors.
 */
export function fitToWindow(
  el: HTMLDivElement | null,
): (() => void) | undefined {
  if (el === null || typeof window === "undefined") return undefined;
  const aside = el.querySelector<HTMLElement>(":scope > .draft__aside");
  // The box the screen scrolls in when it is not the page: a room's, pinned to the window beside its chat (`chrome.css`).
  const box = scrollBoxOf(el);
  const fit = (): void => {
    // Everything from the body's top to the window's bottom, less whatever
    // that pushes off the page or out of its box (the shell's padding,
    // anything after the body): set, measure the overflow, take it back.
    // Always from the full height, so a window that grows gets the room back.
    const full = Math.floor(
      window.innerHeight -
        (el.getBoundingClientRect().top +
          window.scrollY +
          (box?.scrollTop ?? 0)),
    );
    el.style.setProperty("--draft-h", `${Math.max(300, full)}px`);
    const style = getComputedStyle(el);
    // A phone's column (`draft.css`) scrolls with the page on purpose: there the row is the window's, not what is left of it.
    const rows = style.display === "grid";
    const over = rows
      ? Math.max(
          document.documentElement.scrollHeight - window.innerHeight,
          box === null ? 0 : box.scrollHeight - box.clientHeight,
        )
      : 0;
    const height = over > 0 ? Math.max(300, full - over) : Math.max(300, full);
    if (over > 0) el.style.setProperty("--draft-h", `${height}px`);
    // A format's burn pile is a row of its own over the pack (`draft__body--burns`): the two rows share what it leaves.
    const burns = el.querySelector<HTMLElement>(":scope > .draft__main > .burnpile");
    const inner =
      height -
      (parseFloat(style.paddingTop) || 0) -
      (parseFloat(style.paddingBottom) || 0) -
      (parseFloat(style.rowGap) || 0) -
      (burns === null ? 0 : burns.getBoundingClientRect().height + (parseFloat(style.rowGap) || 0));
    const unit = uiPx(1, el);
    // Beside the picks, the pod's column must still be whole at its smallest fit: the room's bar is as tall as its room makes it.
    const keep = Math.max(
      POOL_MIN_H * unit,
      rows && aside !== null ? smallestFitHeight(aside) : 0,
    );
    const least = Math.max(PACK_ROW_MIN * unit, rows ? askNeed(el) : 0);
    const share = rows ? shareNow() : null;
    innerOf.set(el, inner);
    const packRow =
      share === null
        ? packRowHeight(inner, unit, keep, least)
        : Math.max(0, Math.min(share * inner, inner - keep), Math.min(least, inner - POOL_MIN_H * unit));
    el.style.setProperty("--pack-row", `${packRow.toFixed(1)}px`);
    el.style.setProperty("--picks-row", `${(inner - packRow).toFixed(1)}px`);
  };
  fit();
  window.addEventListener("resize", fit);
  window.addEventListener(PACK_SHARE_EVENT, fit);
  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
  observer?.observe(document.body);
  // In a pinned box the page never grows: a line drawn above the body (the room's error) is seen by the screen's own size.
  if (el.parentElement !== null) observer?.observe(el.parentElement);
  // The column's own parts (a watcher joins the room's bar): measured again on the next frame, not inside
  // this delivery, where a row that changed would resize the column already reported this frame.
  let stop: (() => void) | null = null;
  const parts =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          stop ??= nextFrame(() => {
            stop = null;
            fit();
          });
        });
  for (const part of aside?.children ?? []) parts?.observe(part);
  // A question opening over the pack, or answered, or a burn pile's row coming: its row is measured for it.
  const main = el.querySelector(":scope > .draft__main");
  const asks =
    main === null || typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(fit);
  if (main !== null) asks?.observe(main, { childList: true });
  return () => {
    window.removeEventListener("resize", fit);
    window.removeEventListener(PACK_SHARE_EVENT, fit);
    observer?.disconnect();
    parts?.disconnect();
    asks?.disconnect();
    stop?.();
  };
}

/**
 * Where the player put the divider between the pack and the picks: the pack row's share of the draft's
 * height, kept in this browser beside the pack's layout (a convenience of the screen in front of them,
 * not a preference to follow them to another). Absent, or storage refused: the row `packRowHeight`
 * gives, today's split.
 */
export const PACK_SHARE_KEY = "cardtable.draft.pack-share";
/** Sent when the share changes, so every draft body fits again at once. */
const PACK_SHARE_EVENT = "cardtable:pack-share";
/** This page's share: read from storage once, then whatever the divider set (undefined: not read yet). */
let sharedShare: number | null | undefined;
/** Each draft body's height for its two rows, as its fit last measured it: what a share is a share of. */
const innerOf = new WeakMap<Element, number>();

/** This page's share: what the divider set, else what this browser kept, read once. */
function shareNow(): number | null {
  if (sharedShare === undefined)
    sharedShare = remembered(PACK_SHARE_KEY, (raw) => {
      const n = Number(raw);
      return n > 0 && n < 1 ? n : null;
    });
  return sharedShare;
}

/** Sets this page's share (null: today's split again) and fits every draft body to it. */
function fitShare(share: number | null): void {
  sharedShare = share;
  window.dispatchEvent(new Event(PACK_SHARE_EVENT));
}

/** One arrow key's move of the divider: a share of the draft's height. */
const PACK_SHARE_STEP = 0.03;

/**
 * The line between the pack and the picks: dragged, or moved with the arrow keys once focused, it gives
 * the pack the height above it and the picks the rest (the pack's cards scale to their row, as they do
 * to the window). A double-click puts it back where the screen would have it.
 */
export function PackDivider() {
  const ref = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<number | null>(null);
  const drag = useRef<{ y: number; row: number; inner: number } | null>(null);
  /** The body's pack row and the height it is a share of, as last fitted. */
  const measured = (): { row: number; inner: number } | null => {
    const body = ref.current?.closest(".draft__body");
    const inner = body == null ? undefined : innerOf.get(body);
    if (body == null || inner === undefined || inner <= 0) return null;
    return { row: parseFloat((body as HTMLElement).style.getPropertyValue("--pack-row")) || 0, inner };
  };
  /** Moves it to `share`, then reads back where the floors let it go, so a move past one does not pile up. */
  const move = (share: number | null, keep: boolean): void => {
    fitShare(share);
    const at = measured();
    const stood = share === null || at === null ? share : at.row / at.inner;
    fitShare(stood);
    if (keep) remember(PACK_SHARE_KEY, stood === null ? null : String(stood));
    setNow(at === null ? null : at.row / at.inner);
  };
  useEffect(() => {
    const at = measured();
    setNow(at === null ? null : at.row / at.inner);
  }, []);
  return (
    <div
      ref={ref}
      className="draft__divider"
      data-testid="pack-divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Pack and picks"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now === null ? undefined : Math.round(now * 100)}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const at = measured();
        if (at === null) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        drag.current = { y: e.clientY, ...at };
      }}
      onPointerMove={(e) => {
        const from = drag.current;
        if (from === null) return;
        move((from.row + e.clientY - from.y) / from.inner, false);
      }}
      onPointerUp={() => {
        if (drag.current === null) return;
        drag.current = null;
        move(shareNow(), true);
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onDoubleClick={() => move(null, true)}
      onKeyDown={(e) => {
        const by = e.key === "ArrowUp" ? -PACK_SHARE_STEP : e.key === "ArrowDown" ? PACK_SHARE_STEP : 0;
        if (by === 0) return;
        e.preventDefault();
        const at = measured();
        if (at !== null) move(at.row / at.inner + by, true);
      }}
    />
  );
}
