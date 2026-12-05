/*
 * Which decision the seat is looking at: a mana payment, the coin toss's Play/Draw, a yes/no, a selection
 * pop-up, or the decision pop-up and its two buttons. A function of the match, whether this window acts,
 * the ask the board draws and the pressable bar, so it is read without drawing the board. What holds state
 * (the bottom pick's held sentence, the "Always" box), every effect and every sound stay in `LiveBoard`.
 */
import { YIELDING } from '@hadoku/forge-wire';

import type { BoardView } from '../board-view.ts';
import { barRoute, isConfirmPrompt, isPlayOrDrawPrompt, offersEndTurn, offersUndo, type BarRoute } from '../prompts/ConfirmPrompt.tsx';
import { classifySelection, type SelectionKind } from '../prompts/index.ts';
import { offersSecondButton } from './LiveSheets.tsx';
import { choosingMulligan, type LiveAsk, type LiveButtons, type LiveMatch } from './match.ts';
import { payingMana } from './payment.ts';
import { isWaitingForPregameDecision } from './waiting.ts';

export interface Decisions {
  /** Forge is parked on a mana payment, and the payment window owns the bar. */
  paying: boolean;
  /** The coin toss winner's Play/Draw question. */
  playOrDraw: boolean;
  /** A yes/no that is an answer (a shockland's "pay 2 life?", Keep/Mulligan, a scry's Top/Bottom); never the coin toss. */
  confirmPrompt: boolean;
  /** What an open selection needs beyond the board's own highlights (`classifySelection`). */
  selectionKind: SelectionKind;
  /** The selection pop-up is drawn: an off-board pick, or an on-board one with no prompt of its own, once its buttons have come. */
  selectionPopup: boolean;
  /** The pregame half of waiting for the other seat (the coin toss, either seat's opening mulligan). */
  pregameWait: boolean;
  /** Where Forge's bar goes once every pop-up above has the input it owns (`barRoute`). */
  route: BarRoute;
  /** The London mulligan's bottom pick: OK alone, enabled as Forge enables it. */
  mulliganPick: boolean;
  /** Forge yields the rest of the turn after End Turn and offers to cancel the yield. A press of End Turn is final, so that offer opens nothing. */
  yielding: boolean;
  /** The decision pop-up's OK. */
  decisionOk: boolean;
  /** The decision pop-up's second button: Forge's own, never `End Turn` (the control box's) or `Undo (N)` (a land's tap is taken back by clicking the land). */
  decisionCancel: boolean;
  /** The decision pop-up is up. */
  decision: boolean;
  /**
   * This seat has a decision of its own open: the ask, or any pop-up above. The other seat's "waiting on"
   * fact can outlive the frame that clears it (`e2e/w62-condescend.spec.ts`), and this seat's own decision
   * is never the stale one, so no wait for the other seat is drawn over it. The pregame wait is such a
   * wait, not a decision of this seat's.
   */
  ownDecisionOpen: boolean;
}

/**
 * Every id on a battlefield, either seat: the cards the board draws a clickable tile for. A hand or a
 * graveyard draws as a pile, so a selection naming one of those cards has no board element to answer it.
 */
export function battlefieldCardIds(view: BoardView | null): ReadonlySet<number> {
  const ids = new Set<number>();
  for (const p of view?.players ?? []) for (const c of p.battlefield) ids.add(c.id);
  return ids;
}

/**
 * The decisions the seat is looking at. `acts`: this window plays the seat (a watcher and a replay decide
 * nothing). `ask`: the ask the board draws, null when none is open or it answers itself. `bar`: the
 * pressable bar (`liveBar`).
 *
 * An open ask is in front of every bar decision, so none of them is drawn with it. A payment is not an
 * ask: it is a state of the match (`payingMana`). The coin toss and every yes/no are not asks either:
 * Forge asks them on the bar, and the decision area draws them. A selection pop-up waits for its own
 * buttons (`LiveMatch.selectionAwaitsBar`), so it is never drawn in two steps.
 */
export function decisionsOf(match: LiveMatch, acts: boolean, ask: LiveAsk | null, bar: LiveButtons | null): Decisions {
  const askOpen = ask !== null;
  const paying = acts && !askOpen && payingMana(match);
  const playOrDraw = acts && !askOpen && isPlayOrDrawPrompt(bar);
  const confirmPrompt = acts && !askOpen && !playOrDraw && isConfirmPrompt(bar);
  const selectionKind: SelectionKind = acts && !askOpen ? classifySelection(match.selectables, battlefieldCardIds(match.view)) : 'none';
  const selectionPopup = (selectionKind === 'off-board' || selectionKind === 'on-board') && match.selectionAwaitsBar === null;
  const pregameWait = isWaitingForPregameDecision(match);
  // Every pop-up above keeps the input it owns; whatever is left with an enabled button is the decision pop-up.
  const route = acts ? barRoute(bar, (match.view?.stack.length ?? 0) === 0, askOpen || paying || selectionPopup || pregameWait) : 'none';
  const mulliganPick = acts && bar !== null && choosingMulligan(match) && !isConfirmPrompt(bar);
  const yielding = YIELDING.test(match.prompt ?? '');
  const decisionOk = !yielding && ((route !== 'none' && bar !== null && bar.enable1) || mulliganPick);
  // The bottom pick draws no second button: Forge's own `Auto` would otherwise stand beside OK.
  const decisionCancel =
    !yielding && (route === 'decision' || route === 'resolve') && bar !== null && bar.enable2 && !offersEndTurn(bar) && !offersUndo(bar) && offersSecondButton(match) && !mulliganPick;
  const decision = decisionOk || decisionCancel;
  return {
    paying,
    playOrDraw,
    confirmPrompt,
    selectionKind,
    selectionPopup,
    pregameWait,
    route,
    mulliganPick,
    yielding,
    decisionOk,
    decisionCancel,
    decision,
    ownDecisionOpen: askOpen || paying || playOrDraw || confirmPrompt || selectionPopup || decision,
  };
}
