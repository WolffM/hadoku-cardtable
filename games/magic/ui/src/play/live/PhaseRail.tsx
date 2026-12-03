/*
 * The phase, down the side: which phase, which step, whose turn, at a glance.
 * `PhaseRail` draws Forge's thirteen `PhaseType` steps as a column at the RIGHT
 * edge (the operator put it there; the left edge is the logbook's), grouped the
 * way a turn is, with the step the game is on named and the rest as marks.
 * Presentation only — every value comes off `match.view`, and nothing new goes on
 * the wire.
 *
 * The steps in turn order and their groups are `./phase-segments.ts`'s
 * `PHASE_ORDER`, which the portrait phase bar reads too; the constant names are
 * Forge's (`PhaseType.java:16-28`) and the words for them `PHASE_LABEL`'s, in
 * `../adapter.ts`, so this draws them and renames none. The groups are what makes
 * a column of thirteen readable at a glance: a gap between groups, and only the
 * step the game is on says its name.
 *
 * The current step is marked three ways, because colour may not be the only
 * signal: it is the only one that says its name, its mark is the long one, and
 * it carries `aria-current="step"`. The rail is out of flow, so it changes no
 * canvas box (the static-canvas rule), and only its rows that can take a stop
 * take the pointer.
 */
import { useEffect, useRef, useState } from 'react';

import { PHASE_LABEL, type BoardView } from '../board-view.ts';
import { phaseSegmentsOf, PHASE_ORDER } from './phase-segments.ts';
import { StopPhaseSchema, stopStep, type StopPhase } from './transport.ts';

/**
 * Whose turn it is, in the one word the rail has room for.
 *
 * `nobody` is the honest answer before the first turn and after the last: the
 * view carries no active player then, and the rail says so rather than picking
 * a seat.
 */
export function whoseTurn(view: BoardView): 'yours' | 'theirs' | 'nobody' {
  const active = view.players.find((p) => p.id === view.activePlayerId);
  if (active === undefined) return 'nobody';
  return active.isViewer ? 'yours' : 'theirs';
}

/** The one row the six combat steps share while the game is not in combat. */
const COMBAT_ROW = 'COMBAT';

interface RailRow {
  phase: string;
  group: string;
  /** Index, in `PHASE_ORDER`, of the LAST step this row stands for: the row is past once the game is beyond it. */
  last: number;
}

/**
 * The rows the rail draws. **Combat is six steps only while the game is in it**
 * (asked twice: *"collapse the combat phases"*). Outside combat the
 * six are ONE row, `Combat`, and the rail's box does not change: its height is
 * definite in `phase-rail.css` and the rows share it out, so eight rows and thirteen
 * are the same box with taller and shorter rows (`e2e/table-fit.spec.ts` reads
 * `.live__step-name` for clipping, and taller rows clip nothing).
 */
function railRows(inCombat: boolean): RailRow[] {
  const out: RailRow[] = [];
  PHASE_ORDER.forEach(({ phase, group }, i) => {
    if (group === 'combat' && !inCombat) {
      if (out.at(-1)?.phase !== COMBAT_ROW) out.push({ phase: COMBAT_ROW, group, last: i });
      else out.at(-1)!.last = i;
      return;
    }
    out.push({ phase, group, last: i });
  });
  return out;
}

/** A rail row's name. */
function rowLabel(phase: string): string {
  return PHASE_LABEL[phase] ?? (phase === COMBAT_ROW ? 'Combat' : phase);
}

/**
 * The name of the rail row after the current step's, the step passing priority on an empty stack moves to;
 * null off the rail. First-strike damage is never named: Forge runs that step only when a creature in the
 * combat has first strike, so the step after blockers is said as Combat damage.
 */
export function nextStepName(view: BoardView): string | null {
  const at = PHASE_ORDER.findIndex((p) => p.phase === view.phase);
  if (at < 0) return null;
  const rows = railRows(PHASE_ORDER[at]!.group === 'combat');
  const here = rows.findIndex((r) => r.last >= at);
  const next = rows.slice(here + 1).find((r) => r.phase !== 'COMBAT_FIRST_STRIKE_DAMAGE') ?? rows[0]!;
  return rowLabel(next.phase);
}

/**
 * A real gap, not a guess — see `docs/planning/wave35-evidence/l4-flicker.md`
 * for the full derivation. The short version:
 *
 *  - Pressing `End Turn` arms Forge's own `skipPhaseDelay` (`PlayBridge.java`'s
 *    `setPhaseDelayOff`), and `games/magic/server/src/play/endturn.jvm.test.ts` proves
 *    against a REAL match that the phases from that click to the end step then
 *    arrive **under 50 ms apart** — a crawl, not a sequence a person watches one
 *    step at a time.
 *  - Every turn, crawled or not, passes through the six `combat` steps
 *    (`PHASE_ORDER` above) even with no attackers — so `inCombat` flips
 *    true-then-false on EVERY turn, and `.live__phases[data-combat]` (`phase-rail.css`)
 *    changes `--rail-rows` under a `transition: height 0.3s ease` built for a
 *    human-paced combat.
 *  - During the crawl, that flip happens several times inside the transition's
 *    own 300 ms window. A CSS transition retargeted mid-flight does not finish
 *    and restart cleanly — it animates toward whatever the LATEST target is —
 *    so a `0.3s` transition re-armed every `<50ms` for the length of the crawl
 *    (anywhere from a few hundred ms to over a second, `endturn.jvm.test.ts`'s
 *    own `upToEnd.length` of phases) renders as the rail visibly JUDDERING open
 *    and shut for that whole span — the flicker. Nothing here remounts (no
 *    `key` on this element or its ancestors depends on the phase or the turn);
 *    it is one real box, animating toward a target that will not hold still.
 *  - The control cluster (`.live__buttons`) was checked too: Forge sends
 *    `updateButtons` only at a real decision point, and the crawl's own proof
 *    (`endturn.jvm.test.ts`) is entirely `applyDelta`/`Phase` traffic with no
 *    button frames inside the crawled span, so the cluster has nothing to
 *    thrash on and is not implicated.
 *
 * The fix stays data-correct and test-stable: `data-combat`, `data-phase`,
 * `data-turn` and the row list are UNCHANGED, still computed straight off
 * `view` with no delay (every existing assertion about them is exact, not
 * eventual). What changes is `data-crawl` (`useCrawlGuard` below) — a
 * recently-retriggered-too-fast flag `phase-rail.css` reads to turn the TRANSITION
 * off for exactly the span that would otherwise judder, so a crawl SNAPS
 * through its sizes instead of animating through all of them, and a real,
 * human-paced entry into combat still gets its smooth grow.
 */
const CRAWL_GAP_MS = 80;
const CRAWL_COOLDOWN_MS = 250;

/**
 * True while `phase` has changed at least twice faster than a person reacts
 * (`CRAWL_GAP_MS` apart), and for a short cooldown after the last fast change —
 * long enough for the rail's own 300 ms transition to have nothing left to
 * finish animating when crawl mode lifts. A single ordinary phase change (the
 * common case, one step at a time) never sets it: the first change after any
 * gap only RECORDS the time, it takes a SECOND change inside the window to
 * call it a crawl.
 */
export function useCrawlGuard(phase: string | null): boolean {
  const [crawling, setCrawling] = useState(false);
  const lastChangeAt = useRef<number | null>(null);
  // The cooldown outlives the change that armed it: an ordinary change after a crawl must not
  // cancel it, or nothing ever lifts the guard and the rail stops animating for good.
  const cooldown = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(cooldown.current), []);
  useEffect(() => {
    const now = performance.now();
    const previous = lastChangeAt.current;
    lastChangeAt.current = now;
    if (previous !== null && now - previous < CRAWL_GAP_MS) {
      setCrawling(true);
      clearTimeout(cooldown.current);
      cooldown.current = setTimeout(() => setCrawling(false), CRAWL_COOLDOWN_MS);
    }
    // `phase` (not `view`): a prop that changes on every state frame, combat or
    // not, would arm the cooldown for frames that never touch `data-combat` at
    // all (a target or a says-only update), re-arming the timer for no reason
    // this guard cares about.
  }, [phase]);
  return crawling;
}

/**
 * The stop a click on a rail row puts the seat's stop on: the row's own — `COMBAT` for the collapsed
 * row, whose step the server picks by whose turn it fires on (`stopStep`). Null for Untap and Cleanup,
 * where Forge opens no window to stop in.
 */
function stopPhaseOf(row: string): StopPhase | null {
  const parsed = StopPhaseSchema.safeParse(row);
  return parsed.success ? parsed.data : null;
}

/**
 * Whether the rail row stands for the seat's pending stop: the collapsed row holds any combat stop; with
 * combat drawn as its six steps, a `COMBAT` stop is on the step it holds this turn.
 */
function rowHoldsStop(row: string, stop: StopPhase | null, myTurn: boolean): boolean {
  if (stop === null) return false;
  if (row === COMBAT_ROW) return stop === COMBAT_ROW || PHASE_ORDER.some((p) => p.phase === stop && p.group === 'combat');
  return row === stop || (stop === COMBAT_ROW && row === stopStep(stop, myTurn));
}

/**
 * The phase rail. Turn, step and whose turn all come off the view that was
 * already on screen (see the module header).
 *
 * A step before the current one carries `data-past`, so the column reads as a
 * turn in progress rather than a menu. A phase Forge sends that is not one of
 * the thirteen leaves nothing current: `PHASE_LABEL` has no word for it either,
 * and inventing one here would be this lane guessing at the engine.
 *
 * **Every step draws its name.** It used to be the current one
 * only, because a 32px rail had room for a mark and nothing else; the operator
 * widened it to 8.4% of the width so that the thirteen could be read, and a rail
 * that is wide enough for the names and draws none of them is the same rail it
 * was. The current step is still marked three ways — its mark is the long one,
 * its name is the accent, and it carries `aria-current="step"`.
 *
 * **The visible turn counter is the logbook's, not this rail's** (the
 * operator's "the log has it"): `live-turn` / `live-turn-n` are
 * drawn there now, by `LiveBoard` itself, not by this component. `data-turn`
 * and `data-whose` stay on THIS element regardless, because `e2e/w32.spec.ts`
 * and `e2e/w33.spec.ts` read them off the rail by `data-testid="live-phases"`
 * and a hidden logbook must not make either attribute unreadable.
 *
 * `data-crawl` turns the resize transition off while the phase
 * is changing faster than a person could watch it (see `useCrawlGuard` above).
 *
 * **A row is also where the seat puts its one-shot stop** (`setPhaseStop`): a
 * click holds the seat's priority the next time that phase comes round, on
 * either turn, and the server clears it once spent. The pending stop is
 * `data-stop` on its row; a second click clears it. A spectator's rail takes no
 * click.
 *
 * The same element also carries a second, portrait-only row
 * (`.live__segments`): the five segments (Begin, Main, Combat, Main
 * 2, End), computed by `./phase-segments.ts`'s pure `phaseSegmentsOf` from the
 * same `view.phase`. It is not a second `PhaseRail`: `phase-rail.css` shows exactly
 * one of `.live__steps` / `.live__segments` depending on
 * `:root[data-layout]`, so desktop keeps drawing the thirteen-row column it
 * always has and portrait draws the five-box bar, off the same `data-whose` /
 * `data-phase` / `data-turn` this element already carries.
 */
export function PhaseRail({ view, stop, onStop }: { view: BoardView; stop: StopPhase | null; onStop: ((phase: StopPhase | null) => void) | null }) {
  const at = PHASE_ORDER.findIndex((p) => p.phase === view.phase);
  const whose = whoseTurn(view);
  const inCombat = at >= 0 && PHASE_ORDER[at]!.group === 'combat';
  const rows = railRows(inCombat);
  const crawling = useCrawlGuard(view.phase);
  const segments = phaseSegmentsOf(view.phase ?? null, rowLabel);
  return (
    <div
      className="live__phases"
      data-testid="live-phases"
      data-whose={whose}
      data-phase={view.phase ?? ''}
      data-turn={view.turn}
      data-combat={inCombat ? '' : undefined}
      data-crawl={crawling ? '' : undefined}
    >
      <ol className="live__steps" aria-label="Phase">
        {rows.map(({ phase, group, last }, i) => {
          const current = phase === view.phase;
          const target = onStop === null ? null : stopPhaseOf(phase);
          const marked = rowHoldsStop(phase, stop, whose === 'yours');
          return (
            <li
              key={phase}
              className="live__step"
              data-phase={phase}
              data-group={group}
              data-current={current ? '' : undefined}
              data-past={at >= 0 && last < at ? '' : undefined}
              data-group-start={i === 0 || rows[i - 1]!.group !== group ? '' : undefined}
              aria-current={current ? 'step' : undefined}
              data-stop={marked ? '' : undefined}
              data-tip={marked ? 'Your stop: the game waits for you at this step' : undefined}
              data-stoppable={target === null ? undefined : ''}
              onClick={target === null ? undefined : () => onStop?.(marked ? null : target)}
            >
              <span className="live__step-name">{rowLabel(phase)}</span>
            </li>
          );
        })}
      </ol>
      {/*
       * Portrait only (`phase-rail.css` shows exactly one of this and `.live__steps`
       * for a given `data-layout`); desktop never lays this out, so it costs
       * the rail nothing there. `display: none` already keeps it (and
       * `.live__steps` in portrait) out of the accessibility tree, so neither
       * needs `aria-hidden` on top of that.
       */}
      <ol className="live__segments" aria-label="Phase">
        {segments.map((seg, i) => (
          <li
            key={seg.group}
            className="live__segment"
            data-group={seg.group}
            data-current={seg.current ? '' : undefined}
            data-done={i < segments.findIndex((s) => s.current) ? '' : undefined}
            aria-label={seg.current ? undefined : seg.label}
          >
            {/* Only the current phase is labelled (Mockup 2's phase line); the others are a line each. */}
            {seg.current && <span className="live__segment-name">{seg.stepLabel}</span>}
            {seg.current && seg.tickCount > 1 && (
              <span className="live__segment-ticks" data-testid="live-phase-ticks">
                {seg.steps.map((step, i) => (
                  <span key={step} className="live__segment-tick" data-done={i < seg.tickIndex ? '' : undefined} data-current={i === seg.tickIndex ? '' : undefined} />
                ))}
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
