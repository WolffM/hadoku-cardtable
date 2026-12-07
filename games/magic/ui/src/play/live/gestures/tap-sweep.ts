/*
 * A box's tap sweep: the lands a box touched, clicked one at a time.
 *
 * ## A box taps lands
 *
 * A box drawn over lands taps them: the box is the one attackers use. What differs is the send: `InputAttack` takes
 * every attacker's click at once, but a land's tap is a whole action in
 * Forge's priority loop (it re-offers the board after each one, and a click on
 * a land before that offer is not a click on an offer — `selectCard` refuses
 * it). So the lands a box touched are QUEUED and sent one at a time: the next
 * goes out when the board shows the one before it tapped and Forge offers the
 * next (`pumpTaps`, on every notify). The sweep ends early, with nothing more
 * sent, if Forge opens a selection or asks anything that is not about the land
 * in flight, and in any case after `TAP_SWEEP_MS` without progress.
 *
 * The SEND stays one at a time — Forge's own loop above is
 * unchanged — but the DRAWN state no longer waits on it. Every boxed land
 * gets `./commit.ts`'s `data-tapped-pending` at the release, all of them at
 * once (`card.css`'s tapped selector draws it the same as a real
 * `data-tapped`); `pumpTaps` drops the mark off a land the moment its real
 * `Tapped` arrives, and `endTapSweep` drops it off whatever the sweep never
 * reached.
 *
 * ### and untaps them
 *
 * A box over tapped lands untaps them, so a box still works once every land
 * is tapped. A click on a land tapped for mana that still floats untaps
 * it — Forge offers that land, and undoes its one activation on the click
 * (`InputPassPriority.onCardSelected` → `PlayerControllerHuman.tryUndo`). The
 * box sends that same click: the sweep above runs either way, `tapTo` saying
 * which state each land is waiting for, and the mark is
 * `data-untapped-pending`. Which way a box goes is `./commit.ts`'s
 * `boxToggle`: any land still to tap in it → it taps those; only tapped ones
 * → it untaps them.
 */
import { landsOffered, selectCard, type LiveMatch } from '../match.ts';
import { declaringCombat } from '../combat.ts';
import { viewerOf } from '../../board-view.ts';
import { clearTapPending, markTapPending } from './commit.ts';

/** How long a box's tap sweep may sit with no land tapping before the rest of it is dropped. */
const TAP_SWEEP_MS = 5000;

/** What a sweep reads of the gesture layer: the board it marks and the match it clicks on. */
export interface TapSweepContext {
  readonly canvas: HTMLElement;
  readonly match: LiveMatch;
}

export interface TapSweep {
  /** A box let go over `ids`: every one is drawn turned at once, and the first goes out. Ends any sweep before it. */
  start(ids: number[], tap: boolean): void;
  /** Send the next queued land when Forge is ready for it. Called at the release and on every notify. */
  pump(): void;
  /** Drop the sweep and every pending mark it still holds. */
  end(): void;
}

export function createTapSweep({ canvas, match }: TapSweepContext): TapSweep {
  /** The lands a box touched that are still to be clicked, in order — see "A box taps lands". */
  let tapQueue: number[] = [];
  /** The land whose click is out and not yet shown on the board. */
  let tapSent: number | null = null;
  /**
   * The Forge input the last tap was sent on. A land shows tapped before Forge opens its next
   * input, and the board still offers the next land then (the held offer), so a click sent at that
   * moment names the input Forge has already moved past and is refused as stale. The next land
   * goes out once Forge shows a new input. Only when tapping: an untap is Forge undoing the land's
   * mana ability inside the same input (`tryUndo`), which opens none.
   */
  let tapInput: number | null = null;
  /** The state the sweep's clicks put each land in: tapped (true) or untapped. */
  let tapTo = true;
  let tapTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The sweep is over, however it ended: every land still in it — queued, or
   * the one just sent — had its optimistic pending mark cleared.
   * A land the sweep never reaches is cleared here too.
   */
  function endTapSweep(): void {
    for (const id of tapQueue) clearTapPending(canvas, id);
    if (tapSent !== null) clearTapPending(canvas, tapSent);
    tapQueue = [];
    tapSent = null;
    tapInput = null;
    if (tapTimer !== null) clearTimeout(tapTimer);
    tapTimer = null;
  }

  function pumpTaps(): void {
    if (tapSent === null && tapQueue.length === 0) return;
    // Forge opened a selection or combat: the sweep is over, and nothing in it answers a question.
    if (match.selectables !== null || declaringCombat(match)) {
      endTapSweep();
      return;
    }
    /*
     * An ask while a tap is out is that tap's own: Forge asks which ability of
     * the land to play (`getAbilityToPlay`) for EVERY land, and `../prompts/`
     * answers a one-ability ask itself. A land with two is the player's to
     * answer, and the sweep waits for it. An ask with no tap out is not ours.
     */
    if (match.asks.length > 0) {
      if (tapSent === null) endTapSweep();
      return;
    }
    const mine = viewerOf(match.view)?.battlefield ?? [];
    if (tapSent !== null) {
      const sent = mine.find((c) => c.id === tapSent);
      // Not turned on the board yet: Forge has not answered that click.
      if (sent !== undefined && sent.tapped !== tapTo) return;
      // Forge's own `data-tapped` now carries it: the optimistic mark has done its job.
      clearTapPending(canvas, tapSent);
      tapSent = null;
    }
    while (tapQueue.length > 0) {
      const next = tapQueue[0]!;
      const land = mine.find((c) => c.id === next);
      if (land === undefined || land.tapped === tapTo) {
        clearTapPending(canvas, next);
        tapQueue.shift();
        continue;
      }
      // Not offered yet (Forge re-offers the board after each click): the next notify tries again.
      if (!landsOffered(match).some((c) => c.id === next)) return;
      // Forge has not shown the input after the last tap's: a click now would name the old one.
      if (tapTo && tapInput !== null && match.inputId === tapInput) return;
      tapQueue.shift();
      tapSent = next;
      tapInput = match.inputId;
      if (tapTimer !== null) clearTimeout(tapTimer);
      tapTimer = setTimeout(endTapSweep, TAP_SWEEP_MS);
      if (!selectCard(match, next)) tapSent = null;
      return;
    }
    endTapSweep();
  }

  return {
    start(ids, tap) {
      endTapSweep();
      tapQueue = ids;
      tapTo = tap;
      // Every boxed land is drawn turned AT ONCE — Forge still gets them
      // one `selectCard` at a time, below, exactly as before.
      markTapPending(canvas, tapQueue, tapTo);
      tapTimer = setTimeout(endTapSweep, TAP_SWEEP_MS);
      pumpTaps();
    },
    pump: pumpTaps,
    end: endTapSweep,
  };
}
