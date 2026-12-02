/**
 * The whole draft surface: counters, seats, pack, pool.
 *
 * ## This is the interior of the canvas slot, and nothing else
 *
 * D6 puts the draft inside the room's central canvas slot. What that means here
 * is a hard boundary: this component renders a draft and takes a payload as a
 * prop. There is no socket, no room chrome, no participant list, no chat, and
 * no dependency on watchparty's UI package. When this is embedded in a later
 * wave, the thing that changes is where `view` comes from.
 *
 * The package names are spelled out nowhere in `apps/ui` on purpose: the ban on
 * importing them is checked with a grep, and a grep cannot tell a comment
 * promising not to import something from an import.
 *
 * ## Why the pack empties on a pick instead of advancing
 *
 * `table.ts` holds the pending pick; see its header. The short version is that
 * this client does not know the next pack, so it says so rather than inventing
 * one. The pool updates immediately, the counters do not — a pick is not
 * complete until the server says it is.
 *
 * ## A pick is a transform, not a pop — a FLIP, on the real tile
 *
 * The state update is instant — the card has to leave the pack the moment it
 * is clicked, so a second click never lands on a card already gone. What is
 * NOT instant is how the pool reads it: `handlePick` reads the clicked pack
 * slot's own `getBoundingClientRect()` BEFORE the state change removes it, and
 * hands that rect to `PoolView` as `recentlyAdded`. The pool draws the new
 * card where it belongs, in its colour bucket, and `PoolView`'s own tile then
 * positions ITSELF at the pack's old rect with no transition, forces layout,
 * and transitions back to `transform: none` — a First-Last-Invert-Play on the
 * one real element, never a second ghost element flown across the screen.
 *
 * No animation at all when the pack slot cannot be found (a picked card
 * restored from a snapshot rather than clicked — a refresh lands here) or the
 * viewer has asked for less motion: `recentlyAdded` is `null` in both cases,
 * and a `null` `from` is `PoolView`'s whole "skip it" signal.
 *
 * A card dragged out of the pack (`packDrag.ts`) is the same pick, flown from
 * where its copy was let go instead of from its slot. Let go over the
 * sideboard, it is filed there before it is first painted, so it flies
 * straight to the sideboard's pile and is never seen in the deck's.
 *
 * ## A format's burn step
 *
 * On a burn step (`viewer.step`) the same gestures burn: a double-click, two
 * taps, Enter or a drag, wherever it is let go. The pick goes out marked as a
 * burn (`PickOptions.burn`), the card goes to the burn pile (`BurnPile`, a row
 * of its own over the pack, on the first screen) instead of the picks, and flies
 * there rather than into them.
 */

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { usePrefs } from "@wolffm/prefs-client/react";

import type { ConnectionState } from "../draft/connection.ts";
import { viewerSeat, type DraftView } from "../draft/types.ts";
import type { DraftAskView, DraftUse } from "@hadoku/shared";
import { CardTile } from "./CardTile.tsx";
import {
  explainRejection,
  hiddenPackSize,
  isAwaitingConfirmation,
  isBurnStep,
  isDraftComplete,
  pick,
  pickBlockedBy,
  useBlockedBy,
  visibleBurned,
  visiblePack,
  visiblePool,
  type PickOptions,
  type TableState,
} from "../draft/table.ts";
import { BurnPile, type BurnArrival } from "./BurnPile.tsx";
import { ConnectionBanner } from "@hadoku/game-ui/components/ConnectionBanner.tsx";
import { DeckView } from "./DeckView.tsx";
import {
  CARD_RATIO,
  cssPx,
  fitGrid,
  smallestFitHeight,
  useBox,
  useFitScale,
} from "./cardFit.ts";
import { useNewPackSound } from "../draft/packSound.ts";
import {
  FAN_MIN_WIDTH,
  fanEdgeX,
  fanGeometry,
  fanLayer,
  fanX,
  MAX_CARD_H,
  packFitStyle,
  PACK_ROW_MIN,
  packRowHeight,
  PackView,
  phoneFanGeometry,
  PickRope,
  POOL_MIN_H,
  usePhoneLayout,
  type PackDrop,
  type PackLayout,
} from "./PackView.tsx";
import { Icon } from "@wolffm/themes";
import { Popover, usePopover } from "@hadoku/game-ui/components/Popover.tsx";
import type { Area } from "../deck/dragMove.tsx";
import { PoolView, POOL_ENTER_MS, type PoolEnterRect } from "./PoolView.tsx";
import { useDraftBuild, type DraftBuildStore } from "../deck/useDraftBuild.ts";
import { Ghost, SeatBar, SeatBarSkeleton } from "./SeatBar.tsx";
import { CardSortBar } from "./CardSortBar.tsx";
import type { ColorSymbolId } from "./ColorSymbol.tsx";
import { DEFAULT_LAYOUT } from "../deck/cardOrder.ts";
import { SpectatorNotice } from "./SpectatorNotice.tsx";
import { nextFrame, prefersReducedMotion } from "@hadoku/ui-shell/motion";
import { getPlayPrefsClient, PLAY_PREFS_DEFAULTS } from "../play/live/prefs.ts";
import { uiLength, uiPx } from "@hadoku/ui-shell/settings";
import "./draft.css";

const rectOf = (r: DOMRect): PoolEnterRect => ({
  left: r.left,
  top: r.top,
  width: r.width,
  height: r.height,
});

export interface DraftScreenProps {
  state: TableState;
  onChange: (next: TableState) => void;
  /** The next authoritative payload, when the fixture stream has one. */
  nextPayload?: DraftView | null;
  /**
   * Told that the local player took a card, after the optimistic update.
   *
   * The screen still applies the pick to its own state first, so the pool
   * updates the instant it is clicked whatever the source is doing. This is
   * what a live source uses to send the pick on — in-process today, over a
   * socket later. Absent for a fixture source, where nothing can be sent.
   * `options` names the seat's own face-up cards used with the pick and the
   * second card of a two-card pick.
   */
  onPick?: (cardId: string, options?: PickOptions) => void;
  /** The seat answered a question a card asked it. */
  onAnswer?: (askId: number, choice: string) => void;
  /** The seat used one of its own face-up cards outside a pick. */
  onUse?: (withCard: string, target?: string) => void;
  /** The card this seat would take if its timed pick ran out (`PackView`'s `onLean`); absent where nothing listens. */
  onLean?: (cardId: string | null) => void;
  onAdvance?: () => void;
  /**
   * What the connection is doing, for the banner above the table.
   *
   * Optional, and absent means "do not render one" rather than "assume
   * healthy" — the in-process and fixture sources have no connection to report
   * on and should not claim one. Compute it with `connectionState()` over
   * `connectionFacts(draft)`; see `draft/connection.ts`.
   */
  connection?: ConnectionState | null;
  /**
   * Where the finished deck's `.dck` goes. Absent means the browser downloads
   * it, which is what production wants; a test passes one to read the bytes.
   */
  onDownloadDeck?: (filename: string, text: string) => void;
  /** The room's name, drawn when there is no `side` to name it. A screen with no room says Draft. */
  title?: string;
  /** The room's own bar, drawn at the top of the side column (`PodScreen`). */
  side?: ReactNode;
  /** A spectator's choice of whose pack and picks to watch. Absent: the seats are not pressable. */
  onWatch?: (seatId: number) => void;
  /** Where the drafter's build is kept (`useDraftBuild`). Absent: the split lives in this screen only. */
  buildStore?: DraftBuildStore | null;
  /** The view arrived whole (a join, a rejoin, a watch), not as the draft's next step: the pod is drawn still (`SeatBar`). */
  arrivedWhole?: boolean;
}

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
 * question's, when one is open): past that the column scrolls. The pod's skeleton (`PodScreen.tsx`) wears it
 * too, so the draft lands on the same lines. Where the player has dragged the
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
    const share = rows ? packShare() : null;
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

function packShare(): number | null {
  if (sharedShare !== undefined) return sharedShare;
  sharedShare = null;
  try {
    const n = Number(globalThis.localStorage?.getItem(PACK_SHARE_KEY) ?? "");
    if (n > 0 && n < 1) sharedShare = n;
  } catch (error) {
    // Storage refused (a private window, blocked site data): today's split, for this page.
    console.warn("[draft] pack share unreadable", error);
  }
  return sharedShare;
}

/** Sets the share (null: today's split again) and fits every draft body to it; `keep` also stores it. */
function choosePackShare(share: number | null, keep: boolean): void {
  sharedShare = share;
  window.dispatchEvent(new Event(PACK_SHARE_EVENT));
  if (!keep) return;
  try {
    if (share === null) globalThis.localStorage?.removeItem(PACK_SHARE_KEY);
    else globalThis.localStorage?.setItem(PACK_SHARE_KEY, String(share));
  } catch (error) {
    // Not kept past this page: the divider still stands where it was put.
    console.warn("[draft] pack share not stored", error);
  }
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
    choosePackShare(share, false);
    const at = measured();
    const stood = share === null || at === null ? share : at.row / at.inner;
    choosePackShare(stood, keep);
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
        move(packShare(), true);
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

/** The pack's layout: the player's own, wherever they draft next (`play/live/prefs.ts`). */
export function usePackLayout(): [PackLayout, (layout: PackLayout) => void] {
  const { prefs, save } = usePrefs(getPlayPrefsClient());
  return [
    prefs?.packLayout ?? PLAY_PREFS_DEFAULTS.packLayout,
    (packLayout) => void save({ packLayout }),
  ];
}

export function PackLayoutControl({
  layout,
  onLayout,
}: {
  layout: PackLayout;
  onLayout: (layout: PackLayout) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label="Pack layout">
      {(["fan", "grid"] as const).map((option) => (
        <button
          key={option}
          type="button"
          className={layout === option ? "segmented__on" : ""}
          aria-pressed={layout === option}
          onClick={() => onLayout(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

/**
 * The draft's controls, listed in a panel the (i) button opens. The operator, 2026-11-19: *"show an
 * (i) button that makes a popout modal explaining the controls of the draft: the arrow keys,
 * hovering to expand, mouse-wheel to see transforms, and enter to select."* This is their asked-for
 * exception to "no explanatory UI text": keep it, and keep it to the list of controls — each one the
 * pack answers to, the two drags (`packDrag.ts`) among them, and nothing else.
 */
const PACK_CONTROLS: readonly (readonly [control: string, does: string])[] = [
  ["Arrow keys", "Move along the pack"],
  ["Hover", "Enlarge a card"],
  ["Mouse wheel", "Turn an enlarged card to its other faces"],
  ["Double-click a card", "Take it"],
  ["Enter", "Take the card"],
  ["Drag a card onto your pool", "Take it"],
  ["Drag a card onto the sideboard", "Take it into your sideboard"],
  ["Drag the fan sideways", "Scroll it"],
];

function PackHelp() {
  const { trigger, toggle, close } = usePopover();
  return (
    <>
      <button
        type="button"
        className="pack__help"
        aria-label="Draft controls"
        aria-expanded={trigger !== null}
        data-testid="pack-help"
        onClick={(event) => toggle(event.currentTarget)}
      >
        <Icon name="info" size={uiLength("0.95rem")} />
      </button>
      {trigger !== null && (
        <Popover
          trigger={trigger}
          onClose={close}
          title="Draft controls"
          testId="pack-controls"
        >
          <dl className="pack__controls">
            {PACK_CONTROLS.map(([control, does]) => (
              <div key={control} className="pack__control">
                <dt>{control}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </Popover>
      )}
    </>
  );
}

/**
 * The pack's own controls: the controls list and fan or grid. Not in the pack's box, which is all
 * cards (the operator, 2026-11-19: *"can we put the fan|grid and info buttons next to the close button
 * so we dont lose any space in the drafting area?"*): whoever draws the room's bar puts them in it,
 * beside Close (`PodScreen`), and a draft with no room draws them under its own title.
 */
export function PackTools({ skeleton = false }: { skeleton?: boolean }) {
  const [layout, setLayout] = usePackLayout();
  return (
    <div
      className="pack__tools"
      data-testid="pack-tools"
      data-skeleton={skeleton ? "controls" : undefined}
    >
      <PackHelp />
      <PackLayoutControl layout={layout} onLayout={setLayout} />
    </div>
  );
}

export function DraftScreen({
  state,
  onChange,
  nextPayload = null,
  onPick,
  onAnswer,
  onUse,
  onLean,
  onAdvance,
  connection = null,
  onDownloadDeck,
  title = "Draft",
  side,
  onWatch,
  buildStore = null,
  arrivedWhole = false,
}: DraftScreenProps) {
  const [layout] = usePackLayout();
  const fitAside = useFitScale();

  const [message, setMessage] = useState<string | null>(null);
  const { view } = state;
  useNewPackSound(view);
  const spectating = view.viewer.kind === "spectator";
  const watching = view.viewer.kind === "watcher";
  const blocked = pickBlockedBy(state);
  const awaiting = isAwaitingConfirmation(state);
  const complete = isDraftComplete(state);
  // A pick made while the socket is down would be emitted into nothing and
  // then look, to the player, like it was taken. The connection says whether
  // the table is stalled; when it is, the cards do not respond.
  const stalled = connection?.stalled ?? false;
  // Picked, and the pack not yet passed: the cards left in it are not this
  // seat's to take, so the pack gives way to the wait rather than sitting dimmed.
  const waiting = blocked?.reason === "not-your-turn";
  // The rope burns over the pick in front of the seat: gone once it is made, and for nobody's seat.
  const rope =
    view.viewer.kind === "spectator" ||
    waiting ||
    (!watching && blocked !== null)
      ? undefined
      : view.viewer.timer;

  // The viewer's own picks are their build; a watched drafter's, sideboard and all, are only looked at.
  const pool = useMemo(() => visiblePool(state), [state]);
  const burned = useMemo(() => visibleBurned(state), [state]);
  const burning = isBurnStep(view);
  // A round of a format with steps: the burn pile is drawn from its first burn step on, empty or not.
  const burnPile = burned.length > 0 || burning;
  const build = useDraftBuild(
    view.draftId,
    pool,
    buildStore,
    !awaiting,
    view.viewer.kind === "watcher" ? view.viewer.seatId : null,
  );

  // Referentially stable, because `CardTile` is memoised and this is the prop
  // it compares. A fresh closure per render would make every tile re-render on
  // every pick and quietly undo the memo — the failure would be invisible in
  // tests and visible only as lag late in a draft.
  // The callback must not close over `state`, which changes on every pick —
  // that was the first attempt and it did nothing, because the new closure
  // identity defeated the memo just as surely as no memo at all. A ref gives
  // the handler the current state without making the handler itself change.
  const stateRef = useRef(state);
  stateRef.current = state;

  // Where the just-picked card's pack slot was, read off the real DOM — the
  // FLIP's "first". Cleared by its own effect rather than inline in
  // `handlePick`, so a pick that lands while the previous one is still
  // animating restarts the timer against the NEW card, not the old one.
  const [recentlyAdded, setRecentlyAdded] = useState<{
    cardId: string;
    from: PoolEnterRect;
  } | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (recentlyAdded === null) return;
    const timer = setTimeout(() => setRecentlyAdded(null), POOL_ENTER_MS);
    return () => clearTimeout(timer);
  }, [recentlyAdded]);
  /** The card just burned and where its pack slot was: it flies to the burn pile (`BurnPile`). */
  const [recentlyBurned, setRecentlyBurned] = useState<BurnArrival | null>(null);

  // The seat's own face-up cards it can use (the view's `uses`). One used with
  // a pick is pressed first; if it takes a second card, the next card pressed
  // is held as the first of the two and the one after it sends both.
  const own = watching ? null : viewerSeat(view);
  const uses: DraftUse[] = own?.uses ?? [];
  const asks: DraftAskView[] = own?.asks ?? [];
  const [armed, setArmed] = useState<readonly string[]>([]);
  const [first, setFirst] = useState<string | null>(null);
  const [aiming, setAiming] = useState<string | null>(null);
  const [aimGroup, setAimGroup] = useState<string | null>(null);
  const live = armed.filter((id) =>
    uses.some((u) => u.with === id && u.when === "pick"),
  );
  const twoCards = live.some(
    (id) => uses.find((u) => u.with === id)?.extra === true,
  );
  // A use with a pick needs the pack in front of the seat, and goes only with a keep; a use at any time does not.
  const shownUses = uses.filter(
    (u) => u.when === "now" || (!waiting && !awaiting && !burning),
  );
  const armedRef = useRef<{
    use: string[];
    two: boolean;
    first: string | null;
  }>({ use: [], two: false, first: null });
  armedRef.current = { use: live, two: twoCards, first };
  // A new act starts with nothing pressed and nothing held: a keep moves the pick number, a burn the pile.
  const pickKey = `${view.packNumber}:${view.pickNumber}:${burned.length}`;
  useEffect(() => {
    setArmed([]);
    setFirst(null);
    setAiming(null);
    setAimGroup(null);
  }, [pickKey]);
  // What the pressed use may be pointed at. Targets that name a group are chosen in two steps: the
  // groups first, then the chosen group's targets beside its own button.
  const targets =
    uses.find((u) => u.when === "now" && u.with === aiming)?.targets ?? [];
  const groups = [
    ...new Set(
      targets.flatMap((t) => (t.group === undefined ? [] : [t.group])),
    ),
  ];
  const group =
    aimGroup !== null && groups.includes(aimGroup) ? aimGroup : null;

  /** A card dragged out of the pack, in the air: the area it would land in is lit (`PoolView`). */
  const [lift, setLift] = useState<{ over: Area | null } | null>(null);
  /** The pick let go over the sideboard: filed there once the pool holds it, before it is painted in the deck. */
  const [toSideboard, setToSideboard] = useState<string | null>(null);
  const moveBuild = build.move;
  useLayoutEffect(() => {
    if (toSideboard === null || !pool.some((c) => c.cardId === toSideboard))
      return;
    moveBuild(toSideboard, "pool");
    setToSideboard(null);
  }, [toSideboard, pool, moveBuild]);

  const handlePick = useCallback(
    (cardId: string, drop?: PackDrop): void => {
      const held = armedRef.current;
      // The card being drafted is the first pressed; a pressed use that needs it to be something refuses any other.
      const unmet = useBlockedBy(
        stateRef.current,
        held.two && held.first !== null ? held.first : cardId,
        held.use,
      );
      if (unmet !== null) {
        setMessage(explainRejection(unmet));
        return;
      }
      if (held.two && (held.first === null || held.first === cardId)) {
        setFirst(held.first === null ? cardId : null);
        return;
      }
      const taken = held.two && held.first !== null ? held.first : cardId;
      // The step decides what a press means, wherever a dragged card was let go.
      const burn = isBurnStep(stateRef.current.view);
      const options: PickOptions = burn
        ? { burn: true }
        : {
            ...(held.use.length === 0 ? {} : { use: held.use }),
            ...(held.two ? { extra: cardId } : {}),
          };
      const result = pick(stateRef.current, taken, options);
      if (!result.ok) {
        setMessage(explainRejection(result.rejection));
        return;
      }
      setMessage(null);
      // Read the clicked tile's rect NOW, synchronously, before `onChange`
      // below schedules the re-render that removes it from the pack — this is
      // the one moment the DOM still shows where it was. A snapshot restore
      // never reaches this call with a real rect: `null`, "no animation". The
      // pool's slide answers reduced motion itself; a burn's flight does not.
      const tile = burn && prefersReducedMotion()
        ? null
        : mainRef.current?.querySelector<HTMLElement>(
            `.pack [data-testid="card"][data-card-id="${CSS.escape(cardId)}"]`,
          );
      // A dragged card flies from where it was let go, not from the slot it left.
      const arrival = tile
        ? { cardId, from: drop?.from ?? rectOf(tile.getBoundingClientRect()) }
        : null;
      if (burn) setRecentlyBurned(arrival);
      else setRecentlyAdded(arrival);
      setToSideboard(drop?.to === "pool" && !burn ? cardId : null);
      onChange(result.state);
      onPick?.(taken, options);
    },
    [onChange, onPick],
  );

  // A pack the seat may not look at is drawn as its count, never as an empty pack.
  const hidden = hiddenPackSize(view);
  const emptyNote = spectating
    ? "Spectating."
    : watching
      ? "Waiting for the next pack."
      : connection?.stalled
        ? connection.detail
        : awaiting || waiting
          ? "Waiting for the next pack."
          : hidden > 0
            ? `${hidden} ${hidden === 1 ? "card" : "cards"}`
            : "This pack is empty.";

  return (
    <div
      className="draft"
      data-testid="draft-screen"
      data-draft-id={view.draftId}
      data-viewer={view.viewer.kind}
      data-complete={complete ? "true" : "false"}
    >
      {connection && <ConnectionBanner state={connection} />}
      {spectating && <SpectatorNotice seatCount={view.seats.length} />}

      {message && (
        <p className="draft__status" data-testid="draft-refused" role="alert">
          <span className="ct-error">{message}</span>
        </p>
      )}

      <div
        className={
          complete
            ? "draft__body draft__body--complete"
            : burnPile
              ? "draft__body draft__body--burns"
              : "draft__body"
        }
        ref={fitToWindow}
      >
        <main className="draft__main" ref={mainRef}>
          {complete ? (
            <DeckView
              draftId={view.draftId}
              pool={pool}
              {...(onDownloadDeck ? { onDownload: onDownloadDeck } : {})}
            />
          ) : (
            <>
              {rope !== undefined && (
                <PickRope
                  timer={rope}
                  pickKey={pickKey}
                />
              )}
              {asks.map((a) => (
                <section
                  key={a.id}
                  className="draft__ask"
                  data-testid="draft-ask"
                  data-ask={a.id}
                  data-source={a.source}
                  role="group"
                  aria-label={a.source}
                >
                  <h2 className="draft__ask-title">
                    {a.source}: {a.title}
                  </h2>
                  <div className="draft__ask-choices">
                    {a.options?.map((o) => (
                      <button
                        key={o.key}
                        type="button"
                        className="button"
                        data-testid="draft-ask-option"
                        data-key={o.key}
                        disabled={stalled}
                        onClick={() => onAnswer?.(a.id, o.key)}
                      >
                        {o.label}
                      </button>
                    ))}
                    {a.cards?.map((c) => (
                      <CardTile
                        key={c.cardId}
                        card={c}
                        disabled={stalled}
                        onPick={(cardId) => onAnswer?.(a.id, cardId)}
                      />
                    ))}
                  </div>
                </section>
              ))}
              {hidden > 0 && asks.length === 0 && !awaiting && (
                <button
                  type="button"
                  className="button"
                  data-testid="draft-blind-pick"
                  data-cards={hidden}
                  disabled={stalled}
                  onClick={() => onPick?.("blind", burning ? { burn: true } : undefined)}
                >
                  Draft a card at random
                </button>
              )}
              {burnPile && <BurnPile cards={burned} recentlyAdded={recentlyBurned} />}
              <PackView
                cards={waiting ? [] : visiblePack(state)}
                layout={layout}
                onPick={watching ? undefined : handlePick}
                onLift={setLift}
                // Only a timed pick of the seat's own has anything to lean toward.
                onLean={watching || rope === undefined ? undefined : onLean}
                disabled={!watching && (blocked !== null || stalled)}
                emptyNote={emptyNote}
                chosen={first}
                burn={burning}
              />
              {!spectating && <PackDivider />}
              {!spectating && (
                <PoolView
                  cards={pool}
                  recentlyAdded={recentlyAdded}
                  sideboard={build.sideboard}
                  layout={build.layout}
                  {...(watching
                    ? {}
                    : {
                        onMove: build.move,
                        onLayout: build.arrange,
                        dropping: lift,
                      })}
                  owner={
                    view.viewer.kind === "watcher"
                      ? (view.seats[view.viewer.seatId]?.displayName ?? null)
                      : null
                  }
                />
              )}
            </>
          )}
        </main>
        {/* One column: the room's bar and the pod as a circle with the pack and pick at its
            centre (the operator, 2026-10-19: "we could reclaim a lot of vertical space in that
            way"; 2026-10-21: the pod as a circle). Under the pack, beside the picks, in either
            layout (`draft.css`). */}
        <aside className="draft__aside fit-scale" ref={fitAside}>
          {side}
          {/* The room's bar names the room already. */}
          {side === undefined && (
            <header className="draft__bar">
              <h1 className="draft__title" data-testid="draft-title">
                {title}
              </h1>
              <div className="draft__controls">
                <PackTools />
              </div>
            </header>
          )}
          <SeatBar view={view} onWatch={onWatch} arrivedWhole={arrivedWhole} />
          <FaceUpCards view={view} />
          <DraftLog view={view} />
          {own?.seen !== undefined && (
            <ul className="draft__faceup" data-testid="draft-seen">
              {own.seen.slice(-SEEN_LINES).map((e) => (
                <li key={e.n} data-source={e.source}>
                  {e.source}:{" "}
                  {e.cards.map((c, i) => (
                    <Fragment key={c.cardId}>
                      <span
                        className="draft__seen-card"
                        data-testid="draft-seen-card"
                      >
                        {c.name}
                      </span>
                      {i < e.cards.length - 1 ? ", " : ""}
                    </Fragment>
                  ))}
                  {e.detail === undefined ? "" : ` ${e.detail}`}
                </li>
              ))}
            </ul>
          )}
          {(shownUses.length > 0 || onAdvance) && (
            <header className="draft__bar">
              <div className="draft__controls">
                {shownUses.map((u) => (
                  <button
                    key={`${u.with}:${u.when}`}
                    type="button"
                    className="button"
                    data-testid="draft-use"
                    data-card={u.name}
                    data-when={u.when}
                    aria-pressed={
                      u.when === "pick"
                        ? live.includes(u.with)
                        : aiming === u.with
                    }
                    disabled={
                      stalled || (u.when === "pick" && blocked !== null)
                    }
                    onClick={() => {
                      if (u.when === "pick") {
                        setArmed((on) =>
                          on.includes(u.with)
                            ? on.filter((id) => id !== u.with)
                            : [...on, u.with],
                        );
                        setFirst(null);
                      } else if (u.targets === undefined) onUse?.(u.with);
                      else {
                        setAiming((at) => (at === u.with ? null : u.with));
                        setAimGroup(null);
                      }
                    }}
                  >
                    {u.name}
                  </button>
                ))}
                {groups
                  .filter((g) => group === null || g === group)
                  .map((g) => (
                    <button
                      key={g}
                      type="button"
                      className="button"
                      data-testid="draft-use-group"
                      data-group={g}
                      aria-pressed={g === group}
                      onClick={() => setAimGroup(g === group ? null : g)}
                    >
                      {g}
                    </button>
                  ))}
                {targets
                  .filter((t) => t.group === undefined || t.group === group)
                  .map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      className="button"
                      data-testid="draft-use-target"
                      data-key={t.key}
                      onClick={() => {
                        if (aiming !== null) onUse?.(aiming, t.key);
                        setAiming(null);
                        setAimGroup(null);
                      }}
                    >
                      {t.label}
                    </button>
                  ))}
                {onAdvance && (
                  <button
                    type="button"
                    className="button"
                    data-testid="advance"
                    disabled={nextPayload === null}
                    onClick={onAdvance}
                  >
                    {nextPayload
                      ? `Next payload (seq ${nextPayload.seq})`
                      : "No further payload"}
                  </button>
                )}
              </div>
            </header>
          )}
        </aside>
      </div>
    </div>
  );
}

/** The cards drafted face up, by seat: public to the whole table (`DraftSeatView.faceUp`). Nothing when no seat has one. */
function FaceUpCards({ view }: { view: DraftView }) {
  const seats = view.seats.filter((s) => (s.faceUp?.length ?? 0) > 0);
  if (seats.length === 0) return null;
  return (
    <ul className="draft__faceup" data-testid="face-up">
      {seats.map((s) => (
        <li key={s.id} data-testid={`face-up-${s.id}`}>
          {s.displayName}: {s.faceUp?.map((c) => c.name).join(", ")}
        </li>
      ))}
    </ul>
  );
}

/** How many of the public log's latest lines, and of what the seat alone was shown, are drawn. */
const LOG_LINES = 6;
const SEEN_LINES = 4;

/** What cards have done to the draft in public (`DraftView.log`): who, what, and the cards it made public. Nothing when nothing has. */
function DraftLog({ view }: { view: DraftView }) {
  if (view.log === undefined) return null;
  return (
    <ol className="draft__faceup" data-testid="draft-log">
      {view.log.slice(-LOG_LINES).map((e) => (
        <li key={e.n} data-seat={e.seatId} data-verb={e.verb}>
          {view.seats[e.seatId]?.displayName ?? `Seat ${e.seatId}`} {e.verb}
          {e.cards === undefined
            ? ""
            : ` ${e.cards.map((c) => c.name).join(", ")}`}
          {e.detail === undefined ? "" : ` ${e.detail}`}
        </li>
      ))}
    </ol>
  );
}

/* ── until the draft's table arrives ──────────────────────────────────── */

/** How many backs the skeleton's pack is dealt: a pack's worth, as many as the fan draws. */
export const GHOST_PACK = 15;

/** The skeleton's sort bar filters nothing. */
const NO_COLORS: ReadonlySet<ColorSymbolId> = new Set();

/**
 * The draft's own layout with nothing in it yet (`PodScreen`, until the
 * table arrives): the pack as backs in the places its cards will take, the
 * picks' header, the pod's ring with its faces and counters, and the pack's
 * controls, each in the box the draft draws it in, so the draft lands on
 * the same lines and the page changes once (the operator, 2026-10-20: *"can we
 * add a loading skeleton while this is still loading so i dont see the page
 * change so many times?"*; 2026-10-28: *"improve the loading skeleton so it
 * looks a bit better"*). `seats` is the pod's size, when the room knows it.
 */
export function DraftSkeleton({
  side,
  seats = 8,
}: {
  side?: ReactNode;
  seats?: number;
}) {
  const [layout] = usePackLayout();
  const fitAside = useFitScale();
  return (
    <div
      className="draft draft--skeleton"
      data-testid="pod-waiting"
      aria-busy="true"
    >
      <div className="draft__body" ref={fitToWindow}>
        <main className="draft__main">
          <PackSkeleton layout={layout} />
          <section className="pool" data-skeleton="pool" aria-hidden="true">
            {/* The picks' header as `PoolView` draws it, so it wraps where the real one does: the
                title's line, the five colours with their counts, and the one sort bar (inert, an empty
                pool's), whose type counts keep the same room the real header keeps for them (`draft.css`). */}
            <header className="pool__head" data-skeleton="pool-head" inert>
              {/* The real title's own line: a heading with its count, whose 16px line sets the header's height. */}
              <h2 className="pool__title">
                <Ghost em={7} />
                <span>{"\u00a0"}</span>
              </h2>
              <span className="pool__colors">
                {Array.from({ length: 5 }, (_, i) => (
                  <span key={i} className="pool__color">
                    <span className="draft-ghost draft-ghost--pip" />
                    <span className="pool__color-n">
                      <Ghost em={0.6} />
                    </span>
                  </span>
                ))}
              </span>
              <CardSortBar
                sort={DEFAULT_LAYOUT.sort}
                onSort={() => {}}
                colors={NO_COLORS}
                onColors={() => {}}
                counted={[]}
              />
            </header>
          </section>
        </main>
        <aside className="draft__aside fit-scale" ref={fitAside}>
          {side}
          {side === undefined && (
            <header className="draft__bar">
              <div className="draft__controls">
                <PackTools skeleton />
              </div>
            </header>
          )}
          <SeatBarSkeleton seats={seats} />
        </aside>
      </div>
    </div>
  );
}

/**
 * The pack as `PackView` lays it out, dealt face down: the same slots, fan or grid, at the same sizes
 * — the phone grid included (`usePhoneLayout`), which is plain CSS and needs no box measured at all.
 * The phone FAN is measured, the same as the desktop fan, just through `phoneFanGeometry` instead of
 * `fanGeometry` (`PackView.tsx`'s header has the real card's own version of this split).
 */
export function PackSkeleton({ layout }: { layout: PackLayout }) {
  const [measure, box, root] = useBox<HTMLDivElement>();
  const measured = box.width > 0 && box.height > 0;
  const maxH = uiPx(MAX_CARD_H, root);
  const phone = usePhoneLayout();
  const desktopFan =
    !phone && layout === "fan" && measured && box.width >= FAN_MIN_WIDTH
      ? fanGeometry(box.width, box.height, maxH)
      : null;
  const desktopGrid =
    !phone && desktopFan === null && measured
      ? fitGrid(
          GHOST_PACK,
          box,
          cssPx(root, "column-gap", 10),
          maxH * CARD_RATIO,
        )
      : null;
  const phoneFan =
    phone && layout === "fan" && measured
      ? phoneFanGeometry(box.width, box.height, maxH)
      : null;
  const mode: PackLayout = phone
    ? layout
    : !measured
      ? layout === "fan"
        ? "fan"
        : "grid"
      : desktopFan !== null
        ? "fan"
        : "grid";
  const style = packFitStyle(desktopFan ?? phoneFan, desktopGrid);
  return (
    <div
      className={`pack pack--${mode}`}
      data-skeleton="pack"
      aria-hidden="true"
      ref={measure}
      style={style}
    >
      {measured &&
        Array.from({ length: GHOST_PACK }, (_, i) => {
          // The row the pack opens on, and the next card's edge past it, where the pack will draw them.
          const x =
            desktopFan === null
              ? null
              : (fanX(desktopFan, i, 0, GHOST_PACK) ??
                fanEdgeX(desktopFan, i, 0, GHOST_PACK));
          if (desktopFan !== null && x === null) return null;
          return (
            <div
              key={i}
              className="pack__slot"
              data-focused={mode === "fan" && i === 0 ? "" : undefined}
              style={
                x === null
                  ? undefined
                  : ({
                      "--fan-x": `${x.toFixed(1)}px`,
                      zIndex: fanLayer(i, 0, GHOST_PACK),
                    } as CSSProperties)
              }
            >
              <span className="card-back draft-ghost__card" />
            </div>
          );
        })}
    </div>
  );
}
