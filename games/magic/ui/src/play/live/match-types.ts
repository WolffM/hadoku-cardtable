/* The live match's shapes: its handle (`LiveMatch`), the transport seam it talks through and the asks it holds. Types
 * only, so a module beside `./match.ts` names them without importing the driver, which re-exports each by name. */

import type { CardRef, CombatRefusal, EndedBy, GameEntityRef, GameLogLine, Loss, OfferedAbility, ServerFrame } from '@hadoku/forge-wire';
import type { Look, ManaColor, MatchReportKind, Placement, RememberedTrigger, RestartState } from '@hadoku/shared';
import type { SeqVerdict } from '@wolffm/rooms-protocol';
import type { BoardView, DamageHit, DeathCause, FaceHit, PlayerClock, PoolColor } from '../board-view.ts';
import type { FoldResult } from '../fold.ts';
import type { PromptParts } from '../prompts/lookup.ts';
import type { BarHold } from './bar-hold.ts';
import type { MistakeKey } from './mistakes.ts';
import type { Revealed } from './numbers.ts';
import type { OfferHold } from './offer-hold.ts';
import type { ShownFlip, ShownRoll } from './shown.ts';
import type { TimedHold } from './timed-hold.ts';
import type { ClientEnvelope, MatchRole, StopPhase, TransportIssue, WireCursor } from './transport.ts';

/** Any blocking ask, as parsed. */
export type LiveAsk = Extract<ServerFrame, { kind: 'ask' }>;
export type RevealAsk = Extract<LiveAsk, { method: 'getChoices' }>;

/** The ask `../prompts/ConfirmPrompt.tsx` draws for `LiveBoard.tsx`. */
export type ConfirmAsk = Extract<LiveAsk, { method: 'showConfirmDialog' }>;

/**
 * Four methods — the draft's three, plus a request with an ack, because
 * `forge:join` and `forge:resync` are answered by acknowledgement rather than
 * by a frame on the stream.
 */
export interface MatchTransport {
  on(event: string, handler: (payload: unknown) => void): void;
  emit(event: string, payload: unknown): void;
  /** Emit and wait for the ack. `err` is set when none came in time. */
  request(event: string, payload: unknown, onAck: (err: Error | null, response: unknown) => void): void;
  disconnect(): void;
}

/**
 * One line of the log: its words, and — for a line of Forge's own game log —
 * its entry type and the cards it names that this seat may see, by id.
 */
export interface Say {
  text: string;
  log: GameLogLine | null;
}

/** Counters, so the sequencing rules can be asserted rather than believed. */
export interface MatchStats {
  /** Frames applied from the stream (not counting snapshots). */
  applied: number;
  /** Dropped as already seen. These must NEVER produce a resync. */
  duplicatesDropped: number;
  gaps: number;
  epochChanges: number;
  /** `forge:resync` requests actually put on the wire. */
  resyncsRequested: number;
  /** Snapshots adopted — the join's and every resync's. */
  snapshots: number;
  /** Envelopes or frames that did not parse. Counted, never applied. */
  invalid: number;
  /** `forge:join` requests sent, including re-joins after a reconnect. */
  joins: number;
  /** Frames held while a snapshot was in flight, then replayed. */
  buffered: number;
  /** Answers sent. */
  replies: number;
  /** `ClientAbort`s sent. */
  aborts: number;
  /** Asks re-sent after this client had already answered them, dropped ({@link LiveMatch.settled}). */
  reasksDropped: number;
}

/**
 * Forge's `setSelectables(cards, min, max)`: the cards its current selection
 * will take, and how many it needs. REPLACED by the next set, dropped by
 * `clearSelectables`.
 */
export interface LiveSelectables {
  cards: ReadonlySet<number>;
  min: number;
  max: number;
  /** The players this selection accepts, from the bridge; null when it could not tell (then every player is offered). */
  players: ReadonlySet<number> | null;
}

/** What the board may click right now — `Board`'s `BoardInteraction`, without the callbacks. */
export interface LiveClickables {
  selectable: ReadonlySet<number>;
  selectablePlayers: ReadonlySet<number>;
  /**
   * Forge has an OPEN SELECTION — `setSelectables` without its `clearSelectables`
   * yet. Exactly `match.selectables !== null`, and nothing else.
   *
   * It lets the arrange gesture stand down while Forge is asking without
   * `Board.tsx` reasoning about Forge's inputs itself. It is NOT the same
   * question as `selectable.has(id)`: at ordinary priority Forge names most of a
   * player's own permanents through the ACTIONABLE set — *"you could do
   * something with this"* — and arranging must not stand down for those
   * (`e2e/table-fit.spec.ts`). An open selection is Forge asking.
   *
   * It is deliberately independent of whether anything is clickable right now:
   * a queued ask or a dropped socket makes `selectable` empty while the
   * selection is still the input Forge is parked on.
   */
  selectionOpen: boolean;
}

/** Forge's two-button bar. `label1` is OK/Play, `label2` is Cancel/Draw. */
export interface LiveButtons {
  label1: string;
  label2: string;
  enable1: boolean;
  enable2: boolean;
  /** Why Forge would refuse button one now (the wire's `refusal1`): a press is not sent while it is set. */
  refusal1?: string;
  /** Which combat rule that refusal is (the wire's `refusalCause1`): what a press on the refused button says. */
  refusalCause1?: CombatRefusal;
  /** How much floating mana the end of this step would take (the wire's `manaLost`); absent, none. */
  manaLost?: number;
}

/** Why a held card may not be cast: the card whose effect forbids it, and for how long (Forge's `Duration`, counted from `durationPlayer`). */
export interface CastForbidden {
  readonly source: string;
  readonly duration?: string;
  readonly durationPlayer?: number;
}

/** What continuous effects change about a held card (the bridge's `heldChanges`): its cost now, by whom, and the keywords it is given. */
export interface HeldChange {
  /** The cost now and as printed, as cost tokens (`adapter.ts`'s `manaCostTokens`), with the cards that changed it. Absent when unchanged. */
  readonly cost?: {
    readonly now: readonly string[];
    readonly printed: readonly string[];
    readonly by: readonly string[];
    /** Whether its mana value went down or up (`same` for a change of colour alone). */
    readonly change: 'less' | 'more' | 'same';
  };
  /** The keywords it is given, as Forge writes them, each with the card that gives it: a flash to cast it with, a storm it would have once cast. */
  readonly grants?: readonly KeywordGrant[];
}

/** A keyword a continuous effect gives a held card (`HeldChange.grants`): Forge's word for it, and the card whose static gives it. */
export interface KeywordGrant {
  readonly keyword: string;
  readonly by: string;
}

/** Where another player's opening hand stands at this seat's Keep/Mulligan (the bridge's `mulligans`): mulligans taken, and the cards kept once they have. */
export interface MulliganSoFar {
  readonly playerId: number;
  readonly mulligans: number;
  readonly kept?: number;
}

/** Its folded state and the bridge's state facts beside it (`../fold.ts`), which `../adapter.ts`'s `toBoardView` draws. */
export interface LiveMatch extends Omit<FoldResult, 'seq'> {
  readonly matchId: string;
  /** From the snapshot. Null until one lands. */
  seat: number | null;
  /** This seat's Forge player id, from the snapshot. Null until one lands. */
  playerId: number | null;
  /** Where we are in OUR stream (per recipient). Null: nothing applied yet. */
  cursor: WireCursor | null;
  /** Forge's own `DeltaPacket.seq` of the last packet folded. */
  forgeSeq: number;
  /** What `Board` draws. Null until there is a state AND a viewer. */
  view: BoardView | null;
  /**
   * Every question open for this player, oldest first. See the module header:
   * a queue, because the server may hold more than one.
   */
  asks: LiveAsk[];
  /**
   * Every callId this client has replied to or aborted, on this connection to
   * this match process. A snapshot's re-send of the open asks can leave the
   * server after an answer did but before the server read it; the ask it
   * re-sends is one this client has settled, and drawing it again would offer
   * a second answer the server refuses (`stale-reply`). Kept across a resync
   * (one live connection delivers the answer in order), emptied by a join (an
   * answer sent around a reconnect may never have arrived, and the server's
   * re-send is then the question still open) and by an epoch change (a new
   * process numbers its asks afresh).
   */
  settled: Set<string>;
  /** When each open ask came off the socket and onto the board, for its `ask-timing` report ({@link reportAskTiming}). */
  askClock: Map<string, AskClock>;
  /**
   * The last reveal Forge was already answered for (an envelope marked
   * `displayOnly`, `@hadoku/shared`'s `ServerEnvelope`) that shows a card the
   * board does not draw: the notice's (`../prompts/RevealNotice.tsx`). Cards to
   * show, never a question, so never in {@link LiveMatch.asks}. Cleared by the
   * next real question ({@link applyFrame}), by {@link dismissReveal}, and by
   * anything that drops local state.
   */
  reveal: RevealAsk | null;
  /**
   * The last reveal of any kind — on the board or in the notice — its cards and
   * when it arrived, handed to the board for its beat (`numbers.ts`). Not
   * cleared by a question: what it resolves into comes after it. Not part of
   * the view: a fresh fold of the stream holds no reveal.
   */
  revealed: (Revealed & { readonly ask: RevealAsk }) | null;
  /**
   * The damage an open `assignCombatDamage` window assigns as it stands, by
   * card id, keyed to that ask's call — the board echoes it on the cards
   * ({@link damagePreviewOf}). Stale the moment its ask is no longer open.
   */
  damagePreview: { callId: string; amounts: ReadonlyMap<number, number> } | null;
  /**
   * Forge's current prompt line and button bar, from the `notify` frames
   * `showPromptMessage` and `updateButtons`.
   *
   * These are NOT a blocking ask — no `callId`, nothing to reply to. But the coin toss, the mulligan
   * and every "pass priority?" come through here, so a board that draws only
   * `asks` shows an empty table and the match never starts. The server already
   * stores and replays both on join (`match.ts`'s `resendAfterSnapshot`).
   */
  prompt: string | null;
  /**
   * The CARD `showPromptMessage` named, or null — Forge's third argument
   * (`IGuiGame.java:77`, `ProtocolMethod.java:39`), sent by `SeatGuiOffers.java`'s
   * `showPromptMessage` (`PlayBridge.java`'s `GSON` serializes nulls, so this key
   * survives as a null).
   *
   * It is the one part of an input's announcement that is FRESH: it arrives with
   * the prompt, in the same frame, whereas Forge's button bar is emitted BEFORE
   * the prompt and so lags it — against the real jar a priority prompt arrives
   * under a stale Yes/No bar. `payingMana` is built on that difference.
   */
  promptCard: number | null;
  /**
   * The optional trigger the current prompt asks about — its Forge storage key
   * and host card's name — or null. From the same frame as {@link prompt}
   * (`confirmAbility.trigger`), so it is exactly as fresh.
   */
  promptTrigger: { key: string; name: string } | null;
  /** {@link prompt} split into its decision and the ability text before it (`promptLines`), or null. From the same frame. */
  promptParts: PromptParts | null;
  /** At a Keep/Mulligan, where every other player's opening hand stands (`MulliganSoFar`), or null. From the same frame. */
  promptMulligans: readonly MulliganSoFar[] | null;
  /**
   * The floating pool's colours a press pays part of the open payment with (`SeatGuiOffers.java`'s
   * `poolPays`), or null. From the same frame as {@link prompt}; spent ({@link payFromPool}) until
   * Forge's next one.
   */
  promptPoolPays: readonly PoolColor[] | null;
  /** The pool pays the open payment more than one way (`SeatGuiOffers.java`'s `poolHasChoice`), from the same frame. */
  promptPoolChoice: boolean;
  /**
   * Forge's yes/no that is a choice of two colours (`SeatGuiOffers.java`'s `manaColorsAsked`): OK's colour, then
   * Cancel's. From the same frame as {@link prompt}; the mana ring answers it.
   */
  promptManaColors: readonly [PoolColor, PoolColor] | null;
  /** The costs and rules of the ability that yes/no is about (`SeatGuiOffers.java`'s `pickedManaMarks`), drawn on its discs. */
  promptManaMarks: Extract<ServerFrame, { method: 'showPromptMessage' }>['manaMarks'] | null;
  /**
   * The colours a pick on the mana ring showed for an ability that asks its colour next (`./mana-ring.ts`'s
   * `RingAnswer.then`), and the card the ability is on: that question is answered with them, so one pick is
   * the whole conversation. Dropped by the next question that is not that colour question, and by the next
   * prompt that is neither it nor about that card — the payment of the ability's own cost (a filter land's
   * {R/G}) is a prompt about it, and Forge asks the colours after it. `ability`: the ring was drawn on
   * the press, before Forge asked which ability (`manaRings`), so that question is answered with it too.
   */
  manaIntent: { readonly colors: readonly PoolColor[]; readonly source: number; readonly ability?: number } | null;
  /**
   * The offered mana sources whose abilities give a choice, by card, with those abilities as a click's
   * `getAbilityToPlay` would carry them (the offer's `manaRings`): the ring a press draws before
   * anything is sent. `null` when the offer did not say.
   */
  manaRings: ReadonlyMap<number, readonly OfferedAbility[]> | null;
  /** The optional triggers Forge answers for this seat, from the server's `forge:trigger-decisions`. */
  triggerDecisions: readonly RememberedTrigger[];
  /**
   * Your deck's colours, from the server's `forge:deck-colors`: what the match's
   * music is picked from (`../../sound/match-music.ts`). `undefined` until the
   * server has said; `null` when you hold no deck it knows (a watcher).
   */
  deckColors: readonly ManaColor[] | null | undefined;
  buttons: LiveButtons | null;
  /**
   * The one client-side hold on {@link LiveMatch.buttons} (`./bar-hold.ts`): set by
   * {@link pressButton}, cleared by the next `updateButtons`, and never standing longer than
   * `HOLD_MAX_MS`. Read the bar a seat may press through {@link liveBar}, never by
   * editing `buttons`.
   */
  barHold: BarHold | null;
  /**
   * Forge's own lock on an input that stays open: `InputAttack` turns both its buttons off as it takes
   * each attacker (`disablePrompt`, `InputAttack.java:173`) and shows them again once it has
   * (`updateMessage`). In declare attackers, a bar with neither button on, for the same input as the live bar
   * before it, with no press of this seat's outstanding, is that lock (any other input Forge turns off as it
   * takes a click is closing: a spell cast at priority): {@link buttons} keeps the bar it locked, so the
   * window stays drawn (`drawnBar`) while nothing on it can be pressed (`liveBar`). `shown` is the bar
   * Forge sent, what {@link buttons} becomes if Forge never shows the input again. Cleared by the next
   * `updateButtons`, by any window frame for another input (the locked one closed: a choice's last pick), and
   * never standing longer than `HOLD_MAX_MS`.
   */
  inputLock: (TimedHold & { readonly shown: LiveButtons }) | null;
  /** A press made on the window while {@link inputLock} stood (`whenUnlocked`): made as Forge shows the input again, dropped if it closes. */
  afterLock: (() => void) | null;
  /** The input {@link buttons} came with (`deliverFrame`'s `inputId`), null when the server named none. */
  buttonsInput: number | null;
  /**
   * A selection Forge has published whose own buttons have not come yet: Forge sends `setSelectables`
   * as the input starts and that input's `updateButtons` as it shows (`InputSelectTargets.java:68`,
   * then `:133-147`). Its pop-up waits for them, so it draws once, whole, with Cancel and Done
   * already on it. Cleared by the `updateButtons`, and never standing longer than `HOLD_MAX_MS`.
   */
  selectionAwaitsBar: TimedHold | null;
  /**
   * The input that opened {@link selectables} (`deliverFrame`'s `inputId` for its `setSelectables`), null
   * while none is open or the server named none. The same input publishing its offer again (each pick in a
   * choice of several cards, `InputBase.showSelection`) is the selection already drawn, not a new one:
   * its pop-up is up and does not wait for its buttons again.
   */
  selectablesInput: number | null;
  /**
   * The first half of a Forge window — a `showPromptMessage` or an `updateButtons` the server
   * marked `pairsWithNext` — held until its partner, the next frame, arrives, so the two are
   * applied together and {@link prompt} and {@link buttons} always belong to the same input.
   * Forge sends the halves in each input's own order (a confirm's Yes/No before its question,
   * a selection's question before its bar), so applying each as it came drew one input's line
   * under another's buttons for a frame. A chain is held whole: the server also marks a state
   * delta that lets the seat look at a library card, and what follows it, up to the decision that
   * shows the card (`games/magic/server/src/play/match.ts`'s `lookHold`).
   */
  windowHalf: HeldFrame[];
  /** Forge's current selection, from `setSelectables`. Null: none is open. */
  selectables: LiveSelectables | null;
  /**
   * What was SAID to this seat — `message` notifies: Forge's own game log as
   * this seat may read it, and whether full control is on. Display only; see
   * the module header. Newest last, capped at `SAYS_KEPT`.
   */
  says: Say[];
  /**
   * The die rolls this seat was told of as they came (`message`'s `roll`), each numbered once for the
   * page's life (`./dice.ts` draws a number it has not drawn), newest last, capped at `ROLLS_KEPT`. A
   * snapshot starts it empty: a roll it would bring back is history, read in the log.
   */
  rolls: ShownRoll[];
  /** The coin flips this seat was told of (`message`'s `flip`), kept as `rolls` are, for the table to draw (`./coin-flip.ts`). */
  flips: ShownFlip[];
  /**
   * Forge's current actionable set, from `setWeaklySelectable` — what the
   * input that is live right now will do something with. Null: Forge has named
   * nothing (it never has, or `clearWeaklySelectable` ended the last set).
   *
   * An EMPTY set is not null and does not mean the same thing: it is Forge
   * saying "nothing on this board is worth clicking", which is the answer at a
   * priority window with no legal action.
   */
  weaklySelectable: ReadonlySet<number> | null;
  /**
   * The input the last `setWeaklySelectable` came with (its envelope `input`, null for none): Forge's
   * set belongs to that input, as the bridge's `syncActionable` keeps it. A click on it counts only
   * under that input's window ({@link offerOfThisWindow}).
   */
  weaklySelectableInput: number | null;
  /**
   * The bridge's `manaOnly`, carried on the SAME `setWeaklySelectable`
   * frame (`games/magic/packages/forge-wire/src/tier-b.ts`) — the offered cards with no
   * non-mana play the seat can make now (a land, a mana rock like a Signet, a
   * man-land whose animation it cannot pay for), read by the bridge off Forge's
   * abilities and its affordability test, never card text.
   * `null` the same way `weaklySelectable: null` is: Forge has not said (the
   * field was absent on the frame, or the set was last cleared) — never an
   * empty set standing in for "nothing here is mana-only". Read by
   * `nothingToDecide`, below, folded in alongside the viewer's own
   * battlefield lands.
   */
  weaklySelectableManaOnly: ReadonlySet<number> | null;
  /**
   * The cards this seat holds that an effect forbids it to cast, by id, from
   * the bridge's `castForbidden` on the last `setWeaklySelectable` that carried
   * it. Kept through `clearWeaklySelectable`: the effect outlasts the window,
   * and the next set replaces it. Null when the bridge has not said.
   */
  castForbidden: ReadonlyMap<number, CastForbidden> | null;
  /**
   * The hand cards held back by their cost alone, by id, from the bridge's `unaffordable` on the
   * last `setWeaklySelectable` — read for that window only, so every set replaces it. Null when
   * the bridge has not said. What `mistakes.ts` reads to say "I don't have enough mana for that."
   */
  unaffordable: ReadonlySet<number> | null;
  /**
   * What continuous effects change about the cards this seat holds, by id, from
   * the bridge's `heldChanges` on the last `setWeaklySelectable` that carried
   * it — kept, and replaced, exactly as `castForbidden` is. Null when the
   * bridge has not said.
   */
  heldChanges: ReadonlyMap<number, HeldChange> | null;
  /**
   * The CARDS Forge's current input has marked, from `setHighlighted` — folded,
   * because that frame is incremental: `on: true` adds, `on: false` removes
   * (`AbstractGuiGame.java:322-337`). Null: Forge has never marked anything
   * since the last `clearSelectables`.
   *
   * Cards only. The frame carries players too, and they are dropped here on
   * purpose: the player rule below is Forge's published one — a player is
   * offered while a SELECTION is live and at no other time — and a highlight
   * is not that signal. See `boardInteraction`.
   */
  highlighted: ReadonlySet<number> | null;
  /**
   * The PLAYERS Forge's current input has marked — the other half of the same
   * `setHighlighted` fold. Never a clickability signal (see `highlighted`): it
   * answers only "has Forge applied my click yet", which `afterMarked` needs.
   */
  highlightedPlayers: ReadonlySet<number> | null;
  /**
   * The cards an open selection marked, and, once it closes, the marks it may still send late.
   *
   * `InputSelectTargets` marks the targets it starts with on Forge's EDT, later
   * (`InputSelectTargets.java:72`, `invokeInEdtNowOrLater`), while its own `done()` unmarks them on
   * the game thread at once; when the selection finishes first, the late mark arrives after its
   * `clearSelectables` and nothing ever unmarks it. Marked outside a selection, the card read as
   * clickable for turns, and every click on it was Forge's to refuse. So a mark for a card the closed selection
   * marked, arriving before Forge shows the next input, is that selection's and is dropped.
   */
  selectionMarks: { open: Set<number>; closed: ReadonlySet<number> | null };
  /** The input of the window last drawn (its frames' envelope `input`), sent with every act made on it; null before one. */
  inputId: number | null;
  /**
   * Forge has shown an input since this client last acted. See the module
   * header: without it, no card or player click is sent.
   */
  inputLive: boolean;
  /**
   * The input this seat's own answer has spent, until Forge shows a window again: a `getAbilityToPlay` for
   * a click made at priority, answered with an ability, stops that input (`InputPassPriority.onCardSelected`),
   * and nothing on the wire says so until the next input's frames. No click goes out on it
   * ({@link boardInteraction}), nor a press of the bar or of a life payment, which are refused;
   * a press on a card the board still draws waits for the next ({@link deferredSelect}).
   */
  spentInput: number | null;
  /** Cards and players clicked since Forge last spoke — not clickable again until it does. */
  spent: { cards: Set<number>; players: Set<number> };
  /**
   * The offer the board keeps DRAWING through Forge's silences (`./offer-hold.ts`): taken by
   * {@link selectCard}, {@link selectPlayer}, {@link pressButton} and Forge's `clearWeaklySelectable`,
   * read only by {@link drawnOffer}. Never a clickability signal — that is {@link boardInteraction},
   * always.
   */
  offerHold: OfferHold | null;
  /**
   * A press on a card only the held offer draws ({@link drawnOffer}): the outline said it could be
   * played, so the press is not refused — it is sent the moment Forge offers that card again
   * ({@link sendDeferredSelect}), and dropped, the card marked {@link refused}, if the hold ends
   * without it or a selection opens.
   */
  deferredSelect: { cardId: number; placement: Placement | undefined } | null;
  /**
   * The attackers this seat has POINTED AT, and the turn it pointed in.
   *
   * An attacker is marked AT SELECTION rather than after Forge's declaration
   * lands, so the intent is held here. It is an INTENT and nothing more — it never claims Forge's tapped state, and
   * `attackIntents` is the one reader (see its note on the disagreement).
   *
   * Keyed by turn because declare-attackers comes round again: an id from turn
   * 8's combat is not an intent in turn 13's.
   */
  attackIntent: { turn: number; ids: Set<number> } | null;
  /**
   * The card this seat most recently sent a `selectCard` for.
   *
   * A drag anchors its arrow to the card it was picked up from;
   * a CLICK has no such anchor, and the thing the player pointed at last is
   * what the arrow should come out of. Cleared by `clearSelectables` — the
   * input that took the click has stopped — and when the board is replaced (`dropOpenInput`).
   */
  lastSelectedCard: number | null;
  /**
   * The card whose click began this seat's current act: a click with no
   * selection open and no payment running, so never a target or a land tapped
   * to pay. The card a refusal ({@link LiveMatch.refused}) marks.
   */
  actCard: number | null;
  /**
   * The card Forge just turned away (`flashIncorrectAction`: a click it would
   * refuse, or a payment the server cancelled because nothing can pay it), or whose kept press
   * Forge's next input never took ({@link deferredSelect}), for {@link REFUSED_MS}. `seq` tells a second refusal of the same card from
   * the first, so the mark is drawn again.
   */
  refused: { card: number; seq: number } | null;
  /**
   * the line the seat's own mistake bubble (`./MistakeBubble.tsx`) should say now, or null.
   * Set beside {@link refused} by one classifier (`./mistakes.ts`'s `mistakeOfClick` /
   * `mistakeOfAutoCancel`), never guessed twice: this seat's own `reportRefusedClick` for a board
   * click Forge never saw, and `refuse` for the one `flashIncorrectAction` cause that classifier can
   * tell apart from the other two. `seq` is its own counter — see {@link MISTAKE_MS} — so a second
   * mistake of the same kind still restarts the bubble's timer. Cleared on its own clock, never by
   * {@link dropOpenInput}: the game moves on to the next input well before {@link MISTAKE_MS} is up,
   * and the bubble must not vanish the instant it does.
   */
  mistake: { key: MistakeKey; seq: number } | null;
  /**
   * The latest damage hits each `applyDelta` carried (`EffectJournal.java`'s `damage`), numbered as they
   * came (`DamageHit.seq`) and kept to the last {@link HITS_KEPT}: an event, never folded into state,
   * so a view drawn after several frames at once still holds every one of their hits.
   */
  hits: readonly DamageHit[];
  /** The same for the damage dealt to players (`EffectJournal.java`'s `faceDamage`), numbered with `hits`. */
  faceHits: readonly FaceHit[];
  /** The `seq` the next hit gets. */
  nextHitSeq: number;
  /** Why each permanent that died lately died (`EffectJournal.java`'s `deaths`), by card id, the last {@link HITS_KEPT}. */
  deathCauses: ReadonlyMap<number, DeathCause>;
  /**
   * Stack item ids that left the stack lately not by resolving cleanly (`EffectJournal.java`'s
   * `counteredStackItems`): a direct counter, or a fizzle (its own target gone when its turn to
   * resolve came). An event, never folded into state, kept to the last {@link HITS_KEPT} — the same
   * shape as {@link deathCauses}, since `live/placed.ts` only ever needs to know this ONCE, the
   * render where the item departs the stack.
   */
  counteredStackItems: ReadonlySet<number>;
  /**
   * How many identical triggers or copies of one spell still wait for their targets behind the open target question
   * (`showPromptMessage.targetAbility.more`), 0 for any other prompt. Above 0 the question offers
   * "same target for all".
   */
  promptTargetMore: number;
  /**
   * What the open selection is choosing (`showPromptMessage.selection`): `targets` true for a target choice,
   * false for any other pick — a cost's sacrifice or discard. `aimed` is what the ability that pick pays for
   * is already aimed at. Null for a prompt with no selection, or a bridge that could not tell.
   *
   * `sacrifice`, `offBattlefield` and `keepOne` say what the selection takes off the battlefield
   * (`SeatGuiOffers.java`'s `openSelection`) — see {@link doomAskOf}, the one place this client reads any of them.
   */
  promptSelection: {
    targets: boolean;
    aimed: readonly GameEntityRef[];
    sacrifice?: { cards: readonly CardRef[]; min: number; max: number };
    offBattlefield?: { cards: readonly CardRef[] };
    keepOne?: { cards: readonly CardRef[] };
  } | null;
  /** "Same target for all" ticked on the open target question: the seat's pick goes out with `sameTarget`. */
  sameTarget: boolean;
  /**
   * This seat's full-control toggle. The server's word after every snapshot,
   * this client's own last word in between. Off by default — and off is also
   * what a page that has not yet been answered a snapshot must draw, because
   * the alternative is drawing a hatch nobody opened.
   */
  fullControl: boolean;
  /**
   * This seat's End step checkbox — the opponent's End step held for a real play —
   * this client's own last word, same shape as `fullControl` but with no
   * server echo: `forge:stop-preference` is client → server only
   * (`apps/server/src/play/transport.ts`'s own `StopPreferenceSchema` note),
   * because unlike full control nothing about the ANSWER changes server-side
   * in a way this client needs told back — `ForgeSession.setStopPolicy` folds it
   * into the seat's `StopPolicy` and the next stop simply does or does not
   * fire. On by default, which is also the server's own default
   * (`DEFAULT_STOP_POLICY.stopWithPlayOnTheirTurn`).
   */
  stopAtEndStep: boolean;
  /** "Always stop at their end step": the same no-echo last word as {@link stopAtEndStep}. Off by default, as the server's is. */
  alwaysAtEndStep: boolean;
  /**
   * The opponent's-turn yield toggle — this client's own last word, no
   * server echo, same reasoning as `stopAtEndStep`. `null` is "never pressed
   * this match"; a real value is the turn it was pressed FOR, so a later
   * turn reads as off on its own, the same lazy compare `attackIntent` uses.
   */
  autoYield: { turn: number; on: boolean } | null;
  /**
   * This seat's one-shot stop at a phase, or null. The server holds it and
   * clears it once spent: its word after every snapshot and every change, this
   * client's own last word in between.
   */
  phaseStop: StopPhase | null;
  /**
   * Where a restart of the current turn stands, the server's word
   * (`forge:restart-state`): after every join and resync and on every change.
   * Null until the server has said.
   */
  restart: RestartState | null;
  /**
   * Every seat's identity, keyed by Forge PLAYER id. `seats[].playerId` is the
   * join key (the same id `BoardPlayer.id` already is), and this map carries only
   * the seats that had a non-blank `avatarId`: a seat with none is simply
   * absent from it, which is what `redraw` turns into `BoardPlayer.avatarId`
   * being absent too.
   *
   * **`null` until `forge:seats` has landed at least once, and a real (possibly
   * empty) `Map` after.** That is the whole of the three-state rule this field
   * exists to keep: "the seat table has not arrived yet" (`null`) is a
   * different fact from "it arrived, and this seat had no avatar" (a `Map`
   * with no entry for that player), even though both draw the same generated
   * bust — see `PlayerFace`. Reset to `null` on an epoch change
   * (`discardLocal`): a new Forge process can hand its players different ids,
   * and the resync that follows re-sends `forge:seats` for the new epoch.
   */
  avatarByPlayerId: ReadonlyMap<number, string> | null;
  /** Every seat holder's picture and cosmetics (`forge:seats`' `look`), keyed and reset like {@link avatarByPlayerId}. */
  lookByPlayerId: ReadonlyMap<number, Look> | null;
  /**
   * The face of the seat nobody holds — Forge's AI, playing as one of the room's
   * characters. It never opens a view, so `forge:seats` never names
   * its Forge player: the board gives it to the player no seat has named.
   */
  unclaimedAvatar: string | null;
  /**
   * The name Forge shows for each seat, keyed by Forge PLAYER id, from
   * `forge:seats`' `name`. Same three-state rule as
   * {@link LiveMatch.avatarByPlayerId}: `null` until the seat table has
   * arrived, then a real Map holding only the seats the server named.
   */
  nameByPlayerId: ReadonlyMap<number, string> | null;
  /**
   * Each SEAT's Forge player id, from `forge:seats`' `playerId`.
   * The join key for anything the server stamps with a seat and the board
   * keeps by player — an arrangement or a placement echo
   * (`arrangement-sync.ts`, `presence.ts`). A player's own window could read
   * "the other seat" off `isViewer`; a watcher cannot, because every echo is
   * someone else's and its bottom side is its own choice. Same three-state
   * rule as {@link LiveMatch.avatarByPlayerId}: `null` until the seat table
   * has arrived, then a real Map holding only the seats Forge has named.
   */
  playerIdBySeat: ReadonlyMap<number, number> | null;
  /**
   * Every seat's own open ask or mana payment, keyed by SEAT (0/1, not a
   * Forge player id — unlike {@link LiveMatch.avatarByPlayerId}), from
   * `forge:seats`' `waitingOn`
   * (`games/magic/server/src/play/match.ts`'s `waitingOnFor`). Same three-state rule
   * as {@link LiveMatch.avatarByPlayerId}: `null` until the seat table has
   * arrived, then a real Map holding only the seats that have one right now.
   * `LiveBoard.tsx`'s banner reads the OTHER seat's entry and owns turning
   * `method` into a verb; `hostCard` is already resolved against what THIS
   * viewer may see (`match.ts`'s own header on `waitingOnFor`), never a hand
   * card of the asking seat's.
   */
  waitingOn: ReadonlyMap<number, { method: string; hostCard: string | null }> | null;
  /** The seats whose player left, past the server's grace — `forge:seats`' `away`. */
  awaySeats: ReadonlySet<number>;
  /**
   * Another seat holds a window Forge forwarded it — `forge:seats`' `holds`, told at once, never
   * after `waitingOn`'s grace — and how many times one has begun to ({@link othersHalted}), so a hold
   * opened and closed between two renders still halts the chain on this screen (`./placed.ts`).
   */
  othersHold: boolean;
  othersHalted: number;
  /**
   * Each player's chess clock, keyed by Forge PLAYER id, from `forge:seats`' `clock` — the
   * server's reading and when this screen got it (`at`, its own `Date.now()`), so a running one
   * is counted down from there (`Clock.tsx`). `null` in a game without a clock.
   */
  clockByPlayerId: ReadonlyMap<number, PlayerClock> | null;
  /**
   * The coin toss while the winner's Play/Draw question is open —
   * `forge:seats`' `coinToss`, the same on every seat's entry. `winner` is a
   * SEAT; `playerId` is that seat's Forge player when the roster already names
   * it (the face and the name are looked up by it). `null` before the toss
   * and after the winner answers.
   */
  coinToss: { winner: number; playerId: number | null; at: number } | null;
  /**
   * This connection's seat, as `forge:role` last said; `null` until it has (a join's role follows its
   * snapshot), which acts as a seat does ({@link playsSeat}). `elsewhere`: a newer window took the seat,
   * so the page offers Play here instead of a board (a reconnect or reload carries {@link tabId}, and is
   * not another window). `watcher`: no seat, every hand shown, nothing sent, no controls, and the table
   * can be turned ({@link flipPerspective}); a replay is one too.
   */
  role: MatchRole['role'] | null;
  /** Where the frames come from: a server's socket, or a finished match's recording ({@link replayMatch}). */
  source: 'socket' | 'recording';
  /**
   * The Forge player a watcher drew at the BOTTOM when it is not the snapshot's own
   * ({@link flipPerspective}), remembered per match on this browser. Client-only: a watcher's wire
   * holds every hand whichever side is at the bottom. `null` is the snapshot's `playerId` — seat 0's.
   */
  perspective: number | null;
  /**
   * The bottom follows the turn: whoever's turn it is is drawn there, and the table cannot be turned
   * by hand. Only the front page's card (`../../front/FeaturedMatch.tsx`): a spectator keeps the
   * switch-perspective button and is never swapped on its own.
   */
  followsTurn: boolean;
  /**
   * This screen has seen the current Declare Attackers step's attack locked in (`attackLockedIn`), kept
   * until the step ends: once the attacker passes, a vigilant attack looks on the wire as it did mid-pick.
   */
  attackLocked: boolean;
  /**
   * The match has ended: the server's `ended` notice (`showErrorDialog`
   * marked `matchEnded`) or its `finishGame` has arrived, or Forge's own view says `GameOver`.
   * Sticky until a snapshot replaces the board, which re-sends the notice.
   */
  over: boolean;
  /**
   * The server's `finishGame` has arrived: the game is over for certain, even
   * when the view's `GameOver` property never does (its delta is whatever
   * flush follows the end, and sometimes none does). The server sends it to
   * every seat the moment Forge's game is over. Reset by a snapshot, which the
   * server follows with the frame again.
   */
  finished: boolean;
  /**
   * The server's ending notice (`showErrorDialog` marked `matchEnded`), in its words: the match
   * cannot go on, and no game result is coming — the JVM died, the server is stopping. `null` until
   * one arrives; reset by a snapshot, which the server follows with the notice again.
   */
  ended: { title: string; message: string } | null;
  /**
   * Who lost, by player id, as the end notice told it: the game's result even when this screen's
   * view never caught up with the end. `null` until a notice that carries it arrives; reset with
   * `finished`.
   */
  losers: ReadonlySet<number> | null;
  /** Why each loser lost, by player id, as Forge decided it (`finishGame`'s `lost`). `null` like `losers`. */
  lost: ReadonlyMap<number, Loss> | null;
  /** The server ended the game itself (`finishGame`'s `endedBy`): a game called a draw after eight hours. `null` like `losers`. */
  endedBy: EndedBy | null;
  /** The most recent failure worth showing. Cleared when a snapshot lands. */
  lastError: string | null;
  /** Why the most recent malformed envelope or frame was refused. */
  lastInvalid: TransportIssue[] | null;
  /** The server's build, from `forge:build`. Null until it says; a server older than the event never does. */
  serverBuild: string | null;
  /** Reloading the page for the server's newer build: nothing more is read or asked for. */
  reloading: boolean;
  lastVerdict: SeqVerdict | null;
  connected: boolean;
  /**
   * Acts made while the socket was down, sent once the rejoin is answered. Not left to socket.io's
   * own buffer: it sends a buffered emit as the socket reconnects, before the `connect` that
   * re-joins (socket.io-client's `onconnect`), so the server drops it as `c2s-not-joined` and the
   * press is lost. An act names the Forge input it was made on, so one Forge has moved past by
   * then is dropped by the server, never applied to the next window.
   */
  heldActs: ClientEnvelope[];
  everConnected: boolean;
  /** Dropped by a planned server restart, inside its quiet window (`restart-notice.ts`). */
  serverUpdating: boolean;
  /**
   * Back on a socket after a drop, and its join not answered yet: a restarted server answers once it
   * has adopted the match, which can be seconds after it listens. `updating` is what the drop was.
   */
  rejoin: { updating: boolean } | null;
  /** Joins sent again since one was last answered (`match-connection.ts`'s `MAX_JOIN_RETRIES`). */
  joinRetries: number;
  /**
   * This browser tab's id (`tab-id.ts`), sent with every join so a reconnect is known for the same tab.
   * Null until the page's id has settled: the first join waits for it, so it never carries an id the
   * tab's room claim does not.
   */
  tabId: string | null;
  /** A join or resync is in flight; inbound frames are being buffered. */
  awaitingSnapshot: boolean;
  /** Resyncs since a frame last applied. See `MAX_RESYNCS_WITHOUT_PROGRESS`. */
  resyncsWithoutProgress: number;
  stats: MatchStats;
  /** Bumped on every observable change — what React subscribes to. */
  revision: number;
  /* Internals. */
  transport: MatchTransport;
  buffer: unknown[];
  listeners: Set<() => void>;
}

export interface LiveMatchOptions {
  matchId: string;
  /** Defaults to a same-origin socket.io connection. */
  transport?: MatchTransport;
  /** Defaults to this page's settled id ({@link withSettledTabId}); a test that plays two tabs in one process passes its own. */
  tabId?: string;
  /**
   * Trouble before the board has a snapshot, told somewhere other than the socket — which is the
   * thing in trouble. Without it, a watcher's page can sit on "Connecting…" with no line about it on
   * the server.
   */
  report?: (what: MatchTrouble, detail: Record<string, unknown>) => void;
  /** The front page's card: the bottom follows the turn ({@link LiveMatch.followsTurn}). */
  followTurn?: boolean;
  /**
   * How this page reloads to meet a newer server (`../../stale-build.ts`). Only the standalone match
   * page passes it: an embed's bundle is its host page's, and a reload would fetch the same one.
   * Without it a board that cannot read the server resyncs, as it always has.
   */
  staleBuild?: StaleBuildReload;
}

export interface StaleBuildReload {
  /** This page's own build: `__HADOKU_UI_VERSION__`. */
  page: string;
  /** Claims the tab's one reload for a server build; false when it already reloaded for it. */
  claim(target: string): boolean;
  reload(): void;
}

export type MatchTrouble = MatchReportKind;

/** One open ask's clock: when its frame came off the socket and when the board took it. */
export interface AskClock {
  /** `Date.now()` as the socket handed the frame over; null when it did not come off one. */
  rx: number | null;
  /** `Date.now()` as the ask joined {@link LiveMatch.asks}. */
  applied: number;
  /** Asks already open ahead of it then. */
  behind: number;
  /** How many times the server sent it again (a resync re-sends every open ask). */
  resent: number;
}

/** A frame with what its envelope said to do with it: held in {@link LiveMatch.windowHalf} until the end of its chain, or read from a recording. */
export interface HeldFrame {
  frame: ServerFrame;
  /** A reveal shown, not kept: `@hadoku/shared`'s `ServerEnvelope.displayOnly`. */
  displayOnly?: true;
  forceNotice?: true;
  /** The reveal with this callId is over: `ServerEnvelope.revealOver`. */
  revealOver?: string;
  /** The input Forge showed this frame for (the envelope's `input`), when the server named one. */
  input?: number;
  /** When it came off the socket ({@link receivedAt}). */
  rx?: number | null;
}
