/*
 * A calm "waiting for the other player": what this seat is waiting on, as the
 * server reports it, and the sentence that says so. Plain functions of a
 * `LiveMatch`, read by the board's waiting pop, its portrait bar and the
 * opponent's priority ring.
 */
import { currentAsk, liveBar, otherSeat, playsSeat, type LiveMatch } from './match.ts';

/**
 * The OTHER seat's own open ask or payment, as the
 * server reported it (`games/magic/server/src/play/match.ts`'s `waitingOnFor`,
 * carried onto `LiveMatch.waitingOn` by `match.ts`'s `adoptSeats`) — a FACT,
 * never inferred from this seat's own signals going quiet: those clear a beat
 * before the other seat's fact catches up, and that gap was a flash the
 * operator saw between the mulligan ending and the first real prompt landing.
 *
 * `null` before a seat is known, before `forge:seats` has ever landed, or
 * while the other seat has neither.
 */
export function theirWaitingOn(match: LiveMatch): { method: string; hostCard: string | null } | null {
  const other = otherSeat(match);
  if (other === null || match.waitingOn === null) return null;
  const fact = match.waitingOn.get(other) ?? null;
  if (fact === null || fact.method !== 'priority') return fact;
  // `priority` is the server's word for a seat that merely holds priority (an ordinary "Priority: …"
  // window with a live bar). Over an EMPTY stack that is nothing to wait for — the operator,
  // 2026-10-08: *"'Waiting for Hadoku…' this shouldn't be showing at all times … i wanted this to
  // show when player is resolving an effect not simply when waiting on them."* Over a stack it is
  // exactly that: they are deciding whether to respond to it — the operator, 2026-10-09: *"if i'm
  // waiting on my opponent to respond to 'Resolve Cranial Plating?' then there should at least be
  // some kind of waiting indicator for me"*. The top of the stack (`view.stack[0]`) is what they hold.
  const top = match.view?.stack[0];
  return top === undefined ? null : { method: 'priority', hostCard: top.sourceName ?? null };
}

/**
 * The verb for the waiting sentence ("Waiting for {name} to {verb}…" —
 * Settled). Keyed by the ask's own wire method, plus the server's synthetic
 * `'pay'` (`match.ts`'s own note on why payment and an ask never hold at once)
 * and `'target'` (any target question, whichever shape Forge asks it in). Every other blocking method —
 * an attack assignment, a mana-X slider, a sideboard, an option list — reads
 * as plain "decide": precise enough to be true, not so precise it needs a
 * fifteenth entry.
 */
const WAITING_VERB: Readonly<Record<string, string>> = {
  chooseSingleEntityForEffect: 'choose',
  getChoices: 'choose cards',
  chooseEntitiesForEffect: 'choose cards',
  confirm: 'decide',
  pay: 'pay',
  target: 'choose a target',
};

/**
 * "Waiting for Hadoku to choose for Thirst for Knowledge…" — Settled's own example; a priority hold
 * over the stack reads "Waiting for Hadoku to respond to Cranial Plating…" (`theirWaitingOn`).
 */
export function waitingSentence(name: string, fact: { method: string; hostCard: string | null }): string {
  if (fact.method === 'priority') return fact.hostCard === null ? `Waiting for ${name} to respond…` : `Waiting for ${name} to respond to ${fact.hostCard}…`;
  const verb = WAITING_VERB[fact.method] ?? 'decide';
  return fact.hostCard === null ? `Waiting for ${name} to ${verb}…` : `Waiting for ${name} to ${verb} for ${fact.hostCard}…`;
}

/**
 * The operator: a clear, calm indicator whenever the opponent holds priority
 * or is answering a question, gone the instant it is the viewer's move.
 *
 * Driven by {@link theirWaitingOn}, the server's fact, sent only once Forge
 * actually parks a thread on an ask or a payment: there is nothing to say
 * "Waiting for…" about until there is something the other seat is actually doing.
 *
 * `false` with no board (`view === null`) and once the game has ended: both
 * already have their own line (the status line, `./status.ts`; `GameResultScreen`),
 * and "waiting" would be a second, disagreeing thing to say on the same page.
 * `false` for a spectator too — a watcher is not making a move for either
 * seat to wait on.
 */
export function isWaitingForOpponent(match: LiveMatch): boolean {
  if (!playsSeat(match)) return false;
  const view = match.view;
  if (view === null || match.over) return false;
  return theirWaitingOn(match) !== null || theyLeft(match);
}

/**
 * The other seat's player closed the tab or dropped, and is past the server's
 * grace — the rejoin audit, 2026-10-19: the one still at the table read
 * "is choosing to play or draw…" for a player who was gone.
 */
export function theyLeft(match: LiveMatch): boolean {
  const other = otherSeat(match);
  return other !== null && match.awaySeats.has(other);
}

/**
 * Whether the other seat holds ANY open window the server reports — a decision OR a plain
 * priority hold. The opponent's priority FLAG reads this, never `isWaitingForOpponent`: the
 * pop-out drops `priority` (it is for decisions), and the flag reading that same filtered fact
 * went dark for every held window after `0670a98` (found by AE16's spec: four windows forwarded
 * to bob, alice's flag for him never lit).
 */
export function opponentHoldsAWindow(match: LiveMatch): boolean {
  const other = otherSeat(match);
  if (!playsSeat(match) || other === null || match.waitingOn === null) return false;
  const view = match.view;
  if (view === null || view.gameOver) return false;
  return match.waitingOn.has(other);
}

/**
 * The windows open on this screen right now, by identity: the viewer's oldest ask, the viewer's live bar and the
 * other seat's reported window. Each is a fresh object when it opens, which is what lets `./phase-sound.ts` tell a
 * window that opened in this phase from one left over from the phase before.
 */
export function openWindows(match: LiveMatch): object[] {
  const open: object[] = [];
  const ask = currentAsk(match);
  if (ask !== null) open.push(ask);
  const bar = liveBar(match);
  if (bar !== null && bar.enable1) open.push(bar);
  const other = otherSeat(match);
  const theirs = other === null ? undefined : match.waitingOn?.get(other);
  if (theirs !== undefined) open.push(theirs);
  return open;
}

/*
 * Playtest 7, the operator: *"if opponent is choosing to
 * play/draw something needs to be showing on the other persons screen as
 * well. i think the coinflip prompt should be shown to both players at
 * once. and for the one who lost they get the waiting prompt. same for
 * mulligan, if opponent is chosing to mulligan we need some waiting
 * prompt."* `isWaitingForOpponent`'s small line already fires for this —
 * but it fires identically for EVERY "not my move" moment, mid-game
 * priority included, and the operator is asking for the PREGAME half of
 * that — the coin toss and the opening mulligan — to show in the decision
 * area the way the winner's own Play/Draw and Keep/Mulligan pop-ups do, not
 * as the small corner line.
 *
 * `view.turn` is Forge's own counter, and it is read here rather than any
 * prompt text because Forge sends the LOSING seat no wire signal at all for
 * this moment to read instead: `GameAction.determineFirstTurnPlayer`'s own
 * comment — *"show 'Waiting for opponent...' while first player chooses
 * whether to go first or keep their hand"* — calls `awaitNextInput()` on
 * every OTHER seat's controller, but `AbstractGuiGame.awaitNextInput()` is
 * `final` and purely a LOCAL desktop-client timer (it delays a PROMPT LABEL
 * repaint so Swing buttons don't flicker); there is no `ProtocolMethod` for
 * it, `RemoteClientGuiGame` cannot override a `final` method, and it never
 * reaches our bridge's socket at all. So there is no "the opponent is
 * choosing their opening hand" flag to read off the wire — `turn` is the
 * only structural fact that is true for exactly this window: `PhaseHandler`
 * only increments it inside `advanceToNextPhase`'s `turnEnded` branch, which
 * cannot run until `PhaseHandler.startFirstTurn` — called ONLY after both
 * seats' mulligans resolve (`GameAction.startGame`'s own ordering: the coin
 * toss (`determineFirstTurnPlayer`), then `new MulliganService(first).perform()`,
 * THEN `game.setAge(GameStage.Play)` and `startFirstTurn`). Turn is still its
 * initial `0` throughout the coin toss and both mulligans — already the
 * rail's own convention for "pregame" (`whoseTurnNow`'s `match.view.turn > 0
 * ? … : 'Start'`), not a new one invented here.
 */
export function isWaitingForPregameDecision(match: LiveMatch): boolean {
  return isWaitingForOpponent(match) && (match.view?.turn ?? 1) <= 0;
}
