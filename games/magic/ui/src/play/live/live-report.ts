/*
 * What the live table tells the match's log, and the presses that sound: client telemetry, the sounds it
 * raised and why, a bar nothing on screen could answer, and End Turn's run to the end of the turn. The
 * server writes every one of them into the match's log beside its own events.
 */
import { useEffect, useRef } from 'react';

import { CLIENT_EVENT, type ClientEvent } from '@hadoku/shared';
import { YIELDING } from '@hadoku/forge-wire';
import { playRole, playSoundEvents } from '@hadoku/game-ui/sound/index.ts';
import { firstSounding } from '@hadoku/game-ui/sound/once.ts';
import { isMuted, type DelayedSoundEvent } from '@hadoku/ui-shell/sound';
import { viewerOf, type BoardView } from '../board-view.ts';
import { BAR_STUCK_MS, barStuck, type BarSurfaces } from './bar-hold.ts';
import { FLIP_MS } from './CoinToss.tsx';
import { pressButton, type LiveMatch, type MatchTransport } from './match.ts';
import { isPacedTransport } from './pace.ts';
import type { ShownFlip, ShownRoll } from './shown.ts';
import { thrownSoundEvents } from './sound-events.ts';

/**
 * Client telemetry (`@hadoku/shared`'s `telemetry.ts`): the server writes it into the match's log beside its
 * own events. Settings on join and on each change; a played card's landing from the gesture layer. Who sends
 * what is `LiveBoard`'s `tells`.
 */
export function reportClient(transport: Pick<MatchTransport, 'emit'>, matchId: string, kind: ClientEvent['kind'], data: ClientEvent['data']): void {
  transport.emit(CLIENT_EVENT, { matchId, kind, data } satisfies ClientEvent);
}

/** How often the interface sound counts reach the match's log. */
export const UI_TALLY_EVERY_MS = 30_000;

/** Whether a coin toss sounds now: there is one, the game is still in its pregame, and the coin is still in the air (one that has landed is drawn landed, and silent). */
export function tossSounds(tossAt: number | null, turn: number, now: number): boolean {
  return tossAt !== null && turn <= 0 && now - tossAt < FLIP_MS;
}

/** A list for a telemetry field: the schema's scalars stop at 80 characters, so a long one ends in how many it dropped. */
export function listField(items: readonly string[]): string {
  const all = items.join(',');
  if (all.length <= 80) return all;
  let out = '';
  let n = 0;
  for (const item of items) {
    const more = ` +${String(items.length - n)}`;
    if ((out === '' ? item : `${out},${item}`).length + more.length > 80) return `${out}${more}`;
    out = out === '' ? item : `${out},${item}`;
    n += 1;
  }
  return out;
}

/** A die thrown or a coin flipped in the game, as it starts. */
export function soundThrow(match: LiveMatch, thrown: ShownRoll | ShownFlip): void {
  if (!firstSounding(`${match.matchId}:${'results' in thrown ? 'roll' : 'flip'}:${String(thrown.id)}`)) return;
  const events = thrownSoundEvents(thrown, viewerOf(match.view)?.id ?? null);
  playSoundEvents(events);
  reportSound(match, 'throw', events);
}

/**
 * What the table raised to play, and why, into the match's log: `view` for a
 * board change (the roles, their colour cells, the view's turn and seq),
 * `decision` for a decision window's chime, `priority` for priority handed back
 * (`./priority-cue.ts`), `press` for a bar button, `toss`
 * for the coin toss, `throw` for a die or a coin thrown in the game, `start`
 * for the room's hand-off into a new match. Raised,
 * not heard: the mixer may still drop one (unassigned, collapsed, muted), and
 * `muted` says the last.
 */
export function reportSound(match: LiveMatch, why: 'view' | 'phase' | 'decision' | 'priority' | 'press' | 'toss' | 'throw' | 'start', events: readonly DelayedSoundEvent[], extra: ClientEvent['data'] = {}): void {
  if (events.length === 0) return;
  reportClient(match.transport, match.matchId, 'sound', {
    why,
    roles: listField(events.map((e) => (e.seat === 'opp' ? `${e.role}@opp` : e.role))),
    cells: listField(events.flatMap((e) => (e.colourCell == null ? [] : [e.colourCell]))),
    count: events.length,
    seq: match.view?.seq ?? -1,
    turn: match.view?.turn ?? -1,
    muted: isMuted(),
    ...extra,
  });
}

/**
 * `bar-stuck` (`./bar-hold.ts`): reported once the screen has offered nothing to press under a
 * live server bar for `BAR_STUCK_MS`, and again when that ends, each with what held it.
 * `surfaces` is what this render draws, `null` for a window that answers nothing.
 *
 * The clock judges the bar the server has sent by the time it runs out, against what is drawn: a
 * frame can reach the match ahead of the redraw it causes, and a page drawing a few frames a second
 * ran the clock out on a press whose dead bar was already in (three CI matches at the mulligan,
 * 2026-11-24). A bar that is no longer live there starts the clock again.
 */
export function useBarStuckReport(match: LiveMatch, surfaces: BarSurfaces | null, detail: () => ClientEvent['data']): void {
  const stuckNow = (): boolean => surfaces !== null && barStuck(match.buttons, YIELDING.test(match.prompt ?? ''), surfaces);
  const stuck = stuckNow();
  const stuckNowRef = useRef(stuckNow);
  stuckNowRef.current = stuckNow;
  const detailRef = useRef(detail);
  detailRef.current = detail;
  useEffect(() => {
    if (!stuck) return undefined;
    let from = Date.now();
    let reported = false;
    const check = (): void => {
      if (stuckNowRef.current()) {
        reported = true;
        reportClient(match.transport, match.matchId, 'bar-stuck', { phase: 'held', ms: Date.now() - from, ...detailRef.current() });
        return;
      }
      from = Date.now();
      timer = setTimeout(check, BAR_STUCK_MS);
    };
    let timer = setTimeout(check, BAR_STUCK_MS);
    return () => {
      clearTimeout(timer);
      if (reported) reportClient(match.transport, match.matchId, 'bar-stuck', { phase: 'cleared', ms: Date.now() - from, ...detailRef.current() });
    };
  }, [stuck, match]);
}

/**
 * The turn an End Turn press was made on, per match, until the turn changes. While it is set the rest of the
 * turn goes by without a stop per phase: the pacer lets phase-only frames straight through
 * (`setEndingTurn`) and no `g.phase` sounds. Telemetry before this: five phase sounds 250 ms apart, and the
 * opponent's turn 2.2 s after the press, every time.
 */
const endingTurnFrom = new WeakMap<LiveMatch, { turn: number; at: number; phase: string | null; phases: number }>();

export function endTurn(match: LiveMatch): void {
  if (!pressWithSound(match, 'cancel')) return;
  endingTurnFrom.set(match, { turn: match.view?.turn ?? 0, at: Date.now(), phase: match.view?.phase ?? null, phases: 0 });
  if (isPacedTransport(match.transport)) match.transport.setEndingTurn(true);
}

/**
 * Whether `view` is still the turn End Turn was pressed on; clears the mark (and the pacer's) once it is not,
 * and logs how long the rest of the turn took and how many phases it passed — the phases make no sound now,
 * so the sound telemetry no longer shows them.
 */
export function stillEndingTurn(match: LiveMatch, view: BoardView): boolean {
  const ending = endingTurnFrom.get(match);
  if (ending === undefined) return false;
  if (view.turn === ending.turn && !view.gameOver) {
    if (view.phase !== ending.phase) {
      ending.phase = view.phase;
      ending.phases += 1;
    }
    return true;
  }
  endingTurnFrom.delete(match);
  if (isPacedTransport(match.transport)) match.transport.setEndingTurn(false);
  reportClient(match.transport, match.matchId, 'info', { what: 'end-turn', ms: Date.now() - ending.at, phases: ending.phases, turn: view.turn });
  return false;
}

/** A control-bar press, with its sound. `pressButton` refuses a disabled button; then nothing plays. */
export function pressWithSound(match: LiveMatch, which: 'ok' | 'cancel'): boolean {
  const pressed = pressButton(match, which);
  if (pressed) {
    playRole('ui.pass');
    reportSound(match, 'press', [{ role: 'ui.pass' }], { button: which });
  }
  return pressed;
}
