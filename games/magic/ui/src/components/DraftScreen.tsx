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

import type { ConnectionState } from "@hadoku/game-ui/components/connection-state.ts";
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
import { useFitScale } from "./cardFit.ts";
import { fitToWindow, PackDivider } from "./draftFit.tsx";
import { useNewPackSound } from "../draft/packSound.ts";
import {
  fanEdgeX,
  fanLayer,
  fanX,
  PackView,
  PickRope,
  usePackFit,
  type PackDrop,
  type PackLayout,
} from "./PackView.tsx";
import { PackTools, usePackLayout } from "./PackTools.tsx";
import type { Area } from "../deck/dragMove.tsx";
import { PoolView, POOL_ENTER_MS, type PoolEnterRect } from "./PoolView.tsx";
import { useDraftBuild, type DraftBuildStore } from "../deck/useDraftBuild.ts";
import { Ghost, SeatBar, SeatBarSkeleton } from "./SeatBar.tsx";
import { CardSortBar } from "./CardSortBar.tsx";
import type { ColorSymbolId } from "./ColorSymbol.tsx";
import { DEFAULT_LAYOUT } from "../deck/cardOrder.ts";
import { SpectatorNotice } from "./SpectatorNotice.tsx";
import { prefersReducedMotion } from "@hadoku/ui-shell/motion";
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
  /**
   * Told that the local player took a card, after the optimistic update.
   *
   * The screen still applies the pick to its own state first, so the pool
   * updates the instant it is clicked whatever the source is doing. This is
   * what a live source uses to send the pick on. Absent for a fixture source,
   * where nothing can be sent.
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
  /**
   * What the connection is doing, for the banner above the table.
   *
   * Optional, and absent means "do not render one" rather than "assume
   * healthy" — the in-process and fixture sources have no connection to report
   * on and should not claim one. Compute it with `connectionState()` over
   * `connectionFacts(draft)`; see `@hadoku/game-ui/components/connection-state.ts`.
   */
  connection?: ConnectionState | null;
  /**
   * Where the finished deck's `.dck` goes. Absent means the browser downloads
   * it, which is what production wants; a test passes one to read the bytes.
   */
  onDownloadDeck?: (filename: string, text: string) => void;
  /** The room's own bar, drawn at the top of the side column (`PodScreen`). */
  side?: ReactNode;
  /** A spectator's choice of whose pack and picks to watch. Absent: the seats are not pressable. */
  onWatch?: (seatId: number) => void;
  /** Where the drafter's build is kept (`useDraftBuild`). Absent: the split lives in this screen only. */
  buildStore?: DraftBuildStore | null;
  /** The view arrived whole (a join, a rejoin, a watch), not as the draft's next step: the pod is drawn still (`SeatBar`). */
  arrivedWhole?: boolean;
}

export function DraftScreen({
  state,
  onChange,
  onPick,
  onAnswer,
  onUse,
  onLean,
  connection = null,
  onDownloadDeck,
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
                Draft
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
          {shownUses.length > 0 && (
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

/** How many backs the skeleton's pack is dealt: a pack's worth, as many as the fan draws. */
export const GHOST_PACK = 15;

/**
 * The pack as `PackView` lays it out, dealt face down: the same fit (`usePackFit`), the same slots, fan
 * or grid. Here, not beside the pack: its backs are `card-back.css`'s, which this screen's tree reaches.
 */
export function PackSkeleton({ layout }: { layout: PackLayout }) {
  const { measure, box, desktopFan, mode, style } = usePackFit(layout, GHOST_PACK);
  return (
    <div className={`pack pack--${mode}`} data-skeleton="pack" aria-hidden="true" ref={measure} style={style}>
      {box.width > 0 &&
        box.height > 0 &&
        Array.from({ length: GHOST_PACK }, (_, i) => {
          // The row the pack opens on, and the next card's edge past it, where the pack will draw them.
          const x = desktopFan === null ? null : (fanX(desktopFan, i, 0, GHOST_PACK) ?? fanEdgeX(desktopFan, i, 0, GHOST_PACK));
          if (desktopFan !== null && x === null) return null;
          return (
            <div
              key={i}
              className="pack__slot"
              data-focused={mode === "fan" && i === 0 ? "" : undefined}
              style={x === null ? undefined : ({ "--fan-x": `${x.toFixed(1)}px`, zIndex: fanLayer(i, 0, GHOST_PACK) } as CSSProperties)}
            >
              <span className="card-back draft-ghost__card" />
            </div>
          );
        })}
    </div>
  );
}
