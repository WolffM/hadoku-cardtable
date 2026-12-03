/*
 * hadoku-cardtable: a human seat's controller.
 * Copyright (C) 2026  hadoku-cardtable contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;

import forge.LobbyPlayer;
import forge.game.Game;
import forge.game.GameEntityView;
import forge.game.ability.ApiType;
import forge.game.ability.effects.ChosenSet;
import forge.game.card.CardView;
import forge.game.cost.*;
import forge.game.player.DelayedReveal;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputLockUI;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.player.PlayerControllerHuman;
import forge.util.ITriggerEvent;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Forge's human controller, with the questions it asks one card at a time asked once.
 *
 * <p>Delve: {@code PlayerControllerHuman.chooseCardsToDelve} asks "Delve how many cards?"
 * ({@code getGui().one} over {@code 0..min(generic, graveyard)}), then "Exile which card (i/N)?"
 * once per card ({@code getGui().oneOrNone} over what is left of the graveyard). Here it is one
 * pick of up to that many graveyard cards: how many are picked is how many are delved, and none
 * picked is no delve, as Forge's cancel was.
 */
final class SeatController extends PlayerControllerHuman {
    private final MatchContext match;
    private final int seat;

    SeatController(final Game game, final forge.game.player.Player player, final LobbyPlayer lobbyPlayer) {
        super(game, player, lobbyPlayer);
        final PlayBridge.SeatPlayer sp = (PlayBridge.SeatPlayer) lobbyPlayer;
        match = sp.match;
        seat = sp.seat;
        match.seatControllers.put(seat, this);
        getInputQueue().addObserver((o, arg) -> emitInputState());
    }

    SeatController(final forge.game.player.Player slave, final LobbyPlayer lobbyPlayer, final PlayerControllerHuman owner) {
        super(slave, lobbyPlayer, owner);
        final PlayBridge.SeatPlayer sp = (PlayBridge.SeatPlayer) lobbyPlayer;
        match = sp.match;
        seat = sp.seat;
        // A mind-slave shares its owner's own InputQueue (PlayerControllerHuman.java:138,
        // `inputQueue = owner.getInputQueue();`), already observed by the owner's own
        // SeatController. A second observer here just emits the same seat's line twice on a
        // change — harmless, since the rebuild only ever reads the LATEST one.
        getInputQueue().addObserver((o, arg) -> emitInputState());
    }

    /**
     * No opening-hand action on a board that is set rather than dealt ({@link MatchContext#skipOpening}: a board
     * room, a resumed game). Forge runs opening-hand actions even in a Puzzle game
     * ({@code GameAction.runOpeningHandActions}, after the skipped mulligan), on the throwaway hand dealt before the
     * board is applied: a seat was asked which of cards it never held to activate (pk-park-resume).
     */
    @Override public List<SpellAbility> chooseSaToActivateFromOpeningHand(final List<SpellAbility> usableFromOpeningHand) {
        return match.skipOpening ? List.of() : super.chooseSaToActivateFromOpeningHand(usableFromOpeningHand);
    }

    /** The last {@code YIELD_SKIP_PHASE_DELAY} value {@link #chooseSpellAbilityToPlay} read; Forge's default is false. */
    private boolean readSkipPhaseDelay;

    /**
     * Emits {@code {"t":"pace-read","seat":n,"skipPhaseDelay":bool,"turn":n,"phase":"<PhaseType>"}}
     * each time the value this seat's game thread reads for {@code YIELD_SKIP_PHASE_DELAY}
     * changes. Read here, at the top of the call whose auto-pass branch decides Forge's
     * phase-pacing sleep ({@code PlayerControllerHuman.chooseSpellAbilityToPlay}, the
     * {@code getBoolPref} at {@code PlayerControllerHuman.java:1820}), from the same
     * {@code YieldController} that branch reads. The {@code pace} line says the bridge wrote the
     * pref; this one says Forge saw it, phase by phase, which a suite can assert without a clock.
     */
    @Override public List<SpellAbility> chooseSpellAbilityToPlay() {
        final boolean skip = getYieldController().getBoolPref(FPref.YIELD_SKIP_PHASE_DELAY);
        if (skip != readSkipPhaseDelay) {
            readSkipPhaseDelay = skip;
            final forge.game.phase.PhaseHandler ph = getGame().getPhaseHandler();
            final JsonObject o = PlayBridge.line("pace-read");
            o.addProperty("seat", seat);
            o.addProperty("skipPhaseDelay", skip);
            o.addProperty("turn", ph.getTurn());
            o.addProperty("phase", String.valueOf(ph.getPhase()));
            PlayBridge.emit(match.matchId, o);
        }
        return super.chooseSpellAbilityToPlay();
    }

    /**
     * Emits {@code {"t":"input","seat":n,"open":bool,"input":"<input class>"?}} whenever this
     * seat's {@code InputQueue} changes — an open or a close alike, so the rebuild (wave 78
     * §A, after the claw dispatch found the first version's time-based resend unsound: it
     * could double-apply an act onto whatever opened right after ActGate's own hold decided
     * the original was dropped) can wait for "this seat HAS an open input" before ever
     * sending, instead of guessing from a timeout whether one is about to.
     *
     * <p>Registered as a SECOND {@code Observer} on the seat's own {@code InputQueue}
     * ({@code InputQueue extends java.util.Observable}; {@code addObserver(inputProxy)} is
     * already its own constructor's only call, {@code InputQueue.java:41}) rather than by
     * overriding anything on {@code InputProxy} (its methods are all {@code final}). Computed
     * independently of {@code InputProxy}'s own {@code update()} via the SAME call it uses
     * ({@code getInputQueue().getActualInput(this)}, {@code InputProxy.java:54} /
     * {@code InputQueue.getActualInput}, which already returns a fresh {@code InputLockUI}
     * for "no real input" rather than null), so this needs no ordering guarantee between the
     * two observers — `java.util.Observable` does not document one.
     */
    private void emitInputState() {
        final Input actual = getInputQueue().getActualInput(this);
        final boolean open = actual != null && !(actual instanceof InputLockUI);
        final JsonObject o = PlayBridge.line("input");
        o.addProperty("seat", seat);
        o.addProperty("open", open);
        if (open) { o.addProperty("input", actual.getClass().getSimpleName()); }
        PlayBridge.emit(match.matchId, o);
        final boolean atPriority = open && actual instanceof forge.gamemodes.match.input.InputPassPriority;
        final var log = match.logForward;
        if (atPriority && log != null) { log.mark(); }
        emitUndoState(atPriority);
    }

    /** {@link #emitUndoState} off the seat's open input: a barrier can fall while the input stays (a mana ability that mills). */
    void refreshUndoState() {
        emitUndoState(getInputQueue().getInput() instanceof forge.gamemodes.match.input.InputPassPriority);
    }

    private boolean lastCanRewind;
    private long lastUndoVersion = -1;

    /**
     * {@code {"t":"undo","seat":n,"can":bool,"version":v}} when what this seat could take back changed: {@code can}
     * whether its priority prompt is open with a step of its own to rewind to ({@code canRewind}), {@code version}
     * the game's undo history count ({@code UndoManager.version}), which moves with every step and barrier. Told
     * on the input queue's every change, which every step and barrier of the seat's own history goes with.
     */
    private synchronized void emitUndoState(final boolean atPriority) {
        final Game game = getGame();
        if (game == null) { return; }
        final boolean can = atPriority && canRewind();
        final long version = game.getUndoManager().version();
        if (can == lastCanRewind && version == lastUndoVersion) { return; }
        lastCanRewind = can;
        lastUndoVersion = version;
        final JsonObject o = PlayBridge.line("undo");
        o.addProperty("seat", seat);
        o.addProperty("can", can);
        o.addProperty("version", version);
        o.addProperty("bytes", game.getUndoManager().retainedBytes());
        PlayBridge.emit(match.matchId, o);
    }

    /**
     * The ability whose cost this controller is deciding right now, as it is cast or activated, or null.
     *
     * <p>Forge decides each part of a cost in {@code HumanCostDecision}'s {@code visit} of it
     * ({@code CostPayment.payCost} and {@code chooseObjectsBeforeTargets} → {@code part.accept}), and a
     * Yes/No raised in there with that ability on it asks whether to pay a part the ability already has:
     * most through {@code confirmPayment} ("Sacrifice Black Lotus?"), "Remove all counters?" through
     * {@code InputConfirm.confirm} directly ({@code visit(CostRemoveCounter)}). Forge asks every other
     * Yes/No of an ability through the same {@code InputConfirm} with the same ability on it, and only
     * where it is asked from tells them apart. An optional additional cost is asked before any part is
     * decided ({@code PlaySpellAbility.playAbility} → {@code GameActionUtil.addExtraKeywordCost}:
     * "Pay for Offspring? {B}"); what paying a decided part sets off is asked after its visit returned
     * ({@code payAsDecided}: a die roll's "Increase or Decrease?" carries the ability too); a cost an
     * effect asks for as it resolves is the payer's to decline ({@link #getCostDecisionMaker}).
     *
     * <p>A mana ability activated while a mana part is decided nests its own decisions, so the outer
     * ability is put back when the inner visit returns. Read by {@code SeatGui.confirmAbility} while the
     * game thread is parked on the confirm; written on the game thread alone.
     */
    private volatile SpellAbility decidingCostOf;

    boolean decidingCostOf(final SpellAbility sa) { return sa != null && decidingCostOf == sa; }

    /**
     * {@code HumanCostDecision} for a spell being cast or an ability being activated, which says so for
     * as long as each part is decided ({@link #decidingCostOf}). Forage's Yes/No is the exception: with
     * three cards to exile it chooses between two ways to pay (sacrifice a Food, or exile them), which
     * the click on the ability did not, so it is left as Forge has it; without them a No only cancels.
     */
    private final class CastCostDecision extends forge.player.HumanCostDecision {
        CastCostDecision(final forge.game.player.Player payer, final SpellAbility sa, final String prompt) {
            super(SeatController.this, payer, sa, false, prompt);
        }

        private PaymentDecision deciding(final java.util.function.Supplier<PaymentDecision> visit) {
            final SpellAbility outer = decidingCostOf;
            decidingCostOf = ability;
            try {
                return visit.get();
            } finally {
                decidingCostOf = outer;
            }
        }

        @Override public PaymentDecision visit(final CostAddMana cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostBehold cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostBeholdExile cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostBlight cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostChooseColor cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostChooseCreatureType cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostCollectEvidence cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostDamage cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostDiscard cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostDraw cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostEnlist cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostExert cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostExile cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostExiledMoveToGrave cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostExileFromStack cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostFlipCoin cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostForage cost) {
            // HumanCostDecision.visit(CostForage)'s own test of the second way to pay
            final boolean mayExile = forge.game.card.CardLists.filter(player.getCardsIn(forge.game.zone.ZoneType.Graveyard), forge.game.card.CardPredicates.canExiledBy(ability, isEffect())).size() >= 3;
            return mayExile ? super.visit(cost) : deciding(() -> super.visit(cost));
        }
        @Override public PaymentDecision visit(final CostGainControl cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostGainLife cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostMill cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPartMana cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPayEnergy cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPayLife cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPayShards cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPromiseGift cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPutCardToLib cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPutCounter cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostPutCounterYou cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostRemoveAnyCounter cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostRemoveCounter cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostReturn cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostReveal cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostRevealChosen cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostRollDice cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostSacrifice cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostTap cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostTapType cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostUnattach cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostUntap cost) { return deciding(() -> super.visit(cost)); }
        @Override public PaymentDecision visit(final CostUntapType cost) { return deciding(() -> super.visit(cost)); }
    }

    /** A cost paid while an effect resolves ("unless you pay", echo, cumulative upkeep) keeps Forge's own decisions: each of its questions is a choice. */
    @Override
    public CostDecisionMakerBase getCostDecisionMaker(final forge.game.player.Player payer, final SpellAbility sa, final boolean effect, final String prompt) {
        return effect ? super.getCostDecisionMaker(payer, sa, effect, prompt) : new CastCostDecision(payer, sa, prompt);
    }

    @Override
    public forge.game.card.CardCollectionView chooseCardsToDelve(final int genericAmount, final forge.game.card.CardCollection grave) {
        final int most = Math.min(genericAmount, grave.size());
        if (most == 0) { return forge.game.card.CardCollection.EMPTY; }
        final forge.game.GameEntityViewMap<forge.game.card.Card, CardView> byView = GameEntityView.getMap(grave);
        final List<CardView> picked = getGui().getChoices(forge.util.Localizer.getInstance().getMessage("lblDelveHowManyCards"),
                0, most, byView.getTrackableKeys(), null, null);
        final forge.game.card.CardCollection toExile = new forge.game.card.CardCollection();
        if (picked != null) { byView.addToList(picked, toExile); }
        return toExile;
    }

    /**
     * A die roll and a coin flip are told as prose alone ({@code RollDiceEffect.rollDiceForPlayer}: "Alice
     * rolled 3, 17", with an ignored and a natural line when the roll had them; {@code FlipCoinEffect.flipCoin}:
     * "heads", or "win" for a called flip), and the board draws the die or the coin itself. Read here, where
     * Forge still holds the ability, and handed to the seat's {@code message} frame that says it
     * ({@link PlayBridge.SeatGui#message}) as its {@code roll} ({@link PlayBridge.DieRoll}) or its {@code flip} ({@link PlayBridge.CoinFlip}).
     */
    @Override
    public void notifyOfValue(final SpellAbility sa, final forge.game.GameObject relatedTarget, final String value) {
        final PlayBridge.SeatGui gui = match.seatGuis.get(seat);
        final boolean messaged = sa == null || !sa.isManaAbility() && (sa.getHostCard() == null || !getGui().isLibgdxPort());
        if (gui != null && messaged) {
            final JsonObject roll = PlayBridge.orNull("roll", () -> PlayBridge.DieRoll.of(sa, relatedTarget, value, getPlayer()));
            final JsonObject flip = roll != null ? null : PlayBridge.orNull("flip", () -> PlayBridge.CoinFlip.of(sa, relatedTarget, value, getPlayer(), match.coinCalls));
            if (roll != null || flip != null) {
                final String said = forge.util.MessageUtil.formatNotificationMessage(sa, getPlayer(), relatedTarget, value);
                gui.told.addLast(new Object[] { said, roll != null ? "roll" : "flip", roll != null ? roll : flip });
                while (gui.told.size() > PlayBridge.DieRoll.KEPT) { gui.told.pollFirst(); }
            }
        }
        super.notifyOfValue(sa, relatedTarget, value);
    }

    /** A coin's call, kept for the flip it is for ({@link MatchContext#coinCalls}): every seat draws that flip's face. */
    @Override
    public boolean chooseBinary(final SpellAbility sa, final String question, final forge.game.player.PlayerController.BinaryChoiceType kindOfChoice, final Boolean defaultVal) {
        final boolean answer = super.chooseBinary(sa, question, kindOfChoice, defaultVal);
        if (kindOfChoice == forge.game.player.PlayerController.BinaryChoiceType.HeadsOrTails) {
            match.coinCalls.put(getPlayer().getId(), new int[] { answer ? 1 : 0, getPlayer().getNumFlipsThisTurn() });
        }
        return answer;
    }

    /**
     * A set chosen at once under rules ({@code ChosenSet}: a constrained search, a card of each type,
     * a total or different powers; any search, for its {@code Exactly}) asks through this seat's GUI with no ability
     * ({@code chooseEntitiesForEffect}); the seat's {@link PlayBridge.SeatGui} holds it for the length of the call,
     * so the ask can carry the rules the chosen set must meet ({@link PlayBridge.SeatGui#searchRules}). Forge's
     * search ({@code chooseCardsForZoneChange}) reaches the GUI through this method too.
     */
    @Override
    public <T extends forge.game.GameEntity> List<T> chooseEntitiesForEffect(final forge.util.collect.FCollectionView<T> optionList,
            final int min, final int max, final DelayedReveal delayedReveal, final SpellAbility sa, final String title,
            final forge.game.player.Player targetedPlayer, final Map<String, Object> params) {
        final PlayBridge.SeatGui gui = match.seatGuis.get(seat);
        final boolean ruled = gui != null && (ChosenSet.constrains(sa) || sa != null && sa.getApi() == ApiType.ChangeZone);
        if (ruled) { gui.searching = sa; }
        try {
            return super.chooseEntitiesForEffect(optionList, min, max, delayedReveal, sa, title, targetedPlayer, params);
        } finally {
            if (ruled) { gui.searching = null; }
        }
    }

    // ------------------------------------------------ the applied-act echo (wave 78 §A)

    /**
     * <p><b>Why this needs no fork change.</b> {@code IGameController} is implemented
     * directly by {@code PlayerControllerHuman} ({@code player/PlayerControllerHuman.java:109}),
     * and {@code this} SeatController IS the live object {@code GameLobby.startGame}'s runnable
     * registers as {@code gameControllers.get(slot)} ({@code GameLobby.java:559-560}, from
     * {@code p.getController()} — the real {@code Player}'s controller, the one
     * {@code SeatPlayer.createIngamePlayer} set). The server's own net dispatch
     * ({@code GameServerHandler.getToInvoke}, {@code net/server/GameServerHandler.java:77-80})
     * invokes the decoded protocol call straight on that object, and Forge's prior fork change
     * (ActGate, {@code a77e5ea8e1d}/{@code ad902a1e744}) already wraps that invocation in a
     * single, strictly-ordered, one-at-a-time gate per game — so by the time an overridden
     * method here runs, no other act of this game is being applied concurrently. This override
     * sits exactly at the point {@code selectButtonOk}/{@code selectCard}/… forward into
     * {@code InputProxy} ({@code PlayerControllerHuman.java:2808-2862}, {@code :2841-2849} for
     * {@code selectCard}'s own forward), which is the moment Forge actually consumes the act.
     *
     * <p><b>Applied vs. dropped.</b> {@code InputProxy}'s own methods are all
     * {@code if (inp != null) inp.selectXxx(...)} ({@code InputProxy.java}), so an act Forge
     * drops (no input open, or the hold timed out — {@code ActGate}'s own
     * {@code BETWEEN_INPUTS_MS}/{@code ActGate.settle}) is one where {@code getInputProxy()
     * .getInput()} reads null or an {@code InputLockUI} the instant this method runs — the SAME
     * test {@code ActGate.settleThenRun} itself uses to decide whether an act is
     * really waiting on an input ({@code input != null && !(input instanceof InputLockUI)},
     * {@code ActGate.java:73}); an act that settles into a game already over is dropped there
     * and never reaches this method. Read it BEFORE calling {@code super}, since the call is
     * what may close this input and open the next one.
     */
    private Object liveInput() {
        final Object in = getInputProxy().getInput();
        return in instanceof InputLockUI ? null : in;
    }

    /** The input open on this seat now, or null: what its frames are tagged with ({@link PlayBridge.SeatGui#frame}). */
    Object openInput() {
        final Object in = getInputQueue().getInput();
        return in instanceof InputLockUI ? null : in;
    }

    /**
     * Whether this act was made on an input other than the one Forge is applying it to: taken off
     * its record ({@link MatchContext#actInputs}) and, if so, dropped with a {@code dropped} line,
     * never applied. An act with no record named no input and is applied as Forge applies it.
     */
    private boolean madeOnAnother(final String method, final int id, final Object before) {
        final var pending = match.actInputs(seat);
        for (final var it = pending.iterator(); it.hasNext();) {
            final Object[] entry = it.next();
            if (method.equals(entry[0]) && (int) entry[1] == id) {
                it.remove();
                final int open = match.inputId(before);
                if ((int) entry[2] == open) { return false; }
                System.err.println("[bridge] seat " + seat + " " + method + " " + id + " made on input " + entry[2] + ", open input " + open
                        + (before == null ? " (none)" : " (" + before.getClass().getSimpleName() + ")") + ": dropped");
                PlayBridge.dropped(match, seat, method, id, "made on an input Forge has moved past");
                return true;
            }
        }
        return false;
    }

    /** The selection this seat's click on {@code cardId} was sent to answer, taken off its record; null for any other click. */
    private Object takeSelectionClick(final int cardId) {
        final var pending = match.selectionClicks(seat);
        for (final var it = pending.iterator(); it.hasNext();) {
            final Object[] entry = it.next();
            if ((int) entry[0] == cardId) {
                it.remove();
                return entry[1];
            }
        }
        return null;
    }

    /**
     * The hand cards held back by their cost alone, and the input they were read for — for
     * {@code unaffordable} on that input's {@code setWeaklySelectable} ({@link PlayBridge.SeatGui#unaffordable}).
     * A card is one when the fork's scan of this window offers nothing on it and one of its
     * playable spells fails the fork's {@code AvailableActions.canAfford}: "I don't have enough mana for that" is then
     * true of it, whatever else may also stand in its way. A spell its timing forbids is not
     * playable ({@code getAllPossibleAbilities(…, true)}), so a sorcery out of turn is never one.
     */
    private volatile Object[] unaffordable = { null, java.util.Set.of() };

    /**
     * The actionable cards of this seat's last priority or payment scan, with the input it was made
     * for. Forge works it out before it shows the input's prompt; its selection reaches the seat's
     * GUI later (a selection is decoded after the deltas before it), so the GUI reads it here.
     */
    private volatile Object[] lastActionable = { null, List.of() };

    Object[] lastActionable() { return lastActionable; }

    Object[] unaffordable() { return unaffordable; }

    /**
     * Read here because this is where the fork reads the offer itself: on the input's own showing,
     * the game parked on it, so the AI payer it asks under a swapped controller cannot act for the
     * seat (asked from the channel thread, it once did — see {@code offerFacts}).
     */
    @Override
    public List<CardView> getActionableCards(final boolean paymentMode, final Iterable<CardView> emphasized) {
        // Run on Forge's event thread while the game thread waits on the input, and it swaps this seat's
        // player's controller for an AI's (ours, heldBackByCost; the fork's own AvailableActions.scan). An
        // input that finished meanwhile let the game thread ask that player for its next decision under the
        // swap — the suspect in yield.jvm's run 42403314200 (#40's follow-up). Said when it happens.
        final Object shown = liveInput();
        if ("slow-scan".equals(PlayBridge.FAULT) && shown != null) {
            try {
                Thread.sleep(1_000);
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        if (!paymentMode) {
            unaffordable = new Object[] { shown, heldBackByCost() };
            handTappers = new Object[] { shown, tappersInHand() };
        }
        final List<CardView> actionable = super.getActionableCards(paymentMode, emphasized);
        if (shown != null) { lastActionable = new Object[] { shown, List.copyOf(actionable) }; }
        final Object after = liveInput();
        if (shown != null && after != shown) {
            System.err.println("[bridge] seat " + seat + ": its input " + shown.getClass().getSimpleName() + " finished while its offer scan held a swapped controller (now "
                    + (after == null ? "none" : after.getClass().getSimpleName()) + ")");
            final JsonObject o = PlayBridge.line("scan-overtaken");
            o.addProperty("seat", seat);
            o.addProperty("input", shown.getClass().getSimpleName());
            PlayBridge.emit(match.matchId, o);
        }
        return actionable;
    }

    /**
     * The hand cards with a playable spell that taps a creature that could attack now, at another
     * player's Beginning of Combat (Ice, Frost Breath), and the input they were read for: for
     * {@code offerFacts}' {@code tappers}, read here for the reason {@link #heldBackByCost} is.
     */
    private java.util.Set<Integer> tappersInHand() {
        final forge.game.player.Player me = getPlayer();
        final java.util.List<forge.game.card.Card> couldAttack = PlayBridge.SeatGui.couldAttackBeforeAttacks(me.getGame(), me);
        if (couldAttack.isEmpty()) { return java.util.Set.of(); }
        final java.util.Set<Integer> out = new java.util.HashSet<>();
        try {
            for (final forge.game.card.Card c : me.getCardsIn(ZoneType.Hand).threadSafeIterable()) {
                for (final SpellAbility sa : c.getAllPossibleAbilities(me, true)) {
                    if (!sa.isManaAbility() && PlayBridge.SeatGui.tapsOneOf(sa, couldAttack)) { out.add(c.getId()); break; }
                }
            }
        } catch (final RuntimeException e) {
            System.err.println("[bridge] tappers: could not read the hand's spells (" + e + "); none named");
            return java.util.Set.of();
        }
        return out;
    }
    private volatile Object[] handTappers = { null, java.util.Set.of() };
    Object[] handTappers() { return handTappers; }

    private java.util.Set<Integer> heldBackByCost() {
        final forge.game.player.Player me = getPlayer();
        final java.util.Set<Integer> out = new java.util.HashSet<>();
        // What this window offers is the fork's own scan of it; a card it marks has something to take.
        // No scan (none run for this window) names nothing.
        final forge.ai.AvailableActions.Scan scan = getActionableScan();
        if (scan == null) { return out; }
        final java.util.Set<Integer> offered = new java.util.HashSet<>();
        for (final CardView cv : scan.actionable()) { offered.add(cv.getId()); }
        try {
            final java.lang.reflect.Method canAfford = forge.ai.AvailableActions.class.getDeclaredMethod("canAfford", SpellAbility.class, forge.game.player.Player.class);
            canAfford.setAccessible(true);
            final java.util.Map<forge.game.card.Card, List<SpellAbility>> spells = new java.util.LinkedHashMap<>();
            for (final forge.game.card.Card c : me.getCardsIn(ZoneType.Hand).threadSafeIterable()) {
                final List<SpellAbility> playable = new ArrayList<>();
                for (final SpellAbility sa : c.getAllPossibleAbilities(me, true)) {
                    if (!sa.isManaAbility() && !sa.isLandAbility()) { playable.add(sa); }
                }
                if (!playable.isEmpty() && !offered.contains(c.getId())) { spells.put(c, playable); }
            }
            if (spells.isEmpty()) { return out; }
            final RuntimeException[] failed = { null };
            me.runWithController(() -> {
                try {
                    for (final var e : spells.entrySet()) {
                        for (final SpellAbility sa : e.getValue()) {
                            if (!(boolean) canAfford.invoke(null, sa, me)) { out.add(e.getKey().getId()); break; }
                        }
                    }
                } catch (final ReflectiveOperationException ex) {
                    failed[0] = new IllegalStateException(ex);
                }
            }, new forge.ai.PlayerControllerAi(me.getGame(), me, me.getOriginalLobbyPlayer()));
            if (failed[0] != null) { throw failed[0]; }
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] unaffordable: could not read the hand's costs (" + e + "); none named");
            return java.util.Set.of();
        }
        return out;
    }

    /**
     * Emits {@code {"t":"applied","seat":n,"seq":k,"input":"<input class>","act":<the act, in
     * the same shape {@code host.ts}'s {@code BridgeCommand}'s {@code act} frame sent it>}} —
     * never, when {@code inputBeforeCall} is null: this act was never applied, so it is never
     * echoed, and the recorder (wave 78 §A item 2) must never log it.
     *
     * <p><b>Called BEFORE {@code super.selectXxx(...)}, not after — found live.</b> Several of
     * these methods do not return once Forge has merely dispatched the click: {@code
     * InputPassPriority.onCardSelected} calls {@code getAbilityToPlay} INSIDE {@code
     * selectCard}'s own call ({@code InputPassPriority.java:361}), which is a BLOCKING ask —
     * the server-side {@code getAbilityToPlay} does not return until the SAME seat's reply
     * arrives (it is not gated by {@code ActGate}'s {@code ACTS} set at all: a reply answers an
     * already-open ask on its own path). Emitting after {@code super.selectCard(...)} returned
     * put that reply's own log line (built at {@code host.send} time, immediately) BEFORE this
     * act's `applied` line in the log — the rebuild then read the reply before the act that
     * opens its ask, and the ask never arrives, every time, at the exact same point: a two-human
     * jar run reproduced it identically across three tries. Emitting here, the instant {@code
     * before != null} proves the click WILL reach the open input (before any of its own
     * recursive consequences run), keeps every act's line ahead of anything that act causes.
     */
    private void applied(final Object inputBeforeCall, final JsonObject act) {
        if (inputBeforeCall == null) { return; }
        echoApplied(inputBeforeCall.getClass().getSimpleName(), act);
    }

    private void echoApplied(final String input, final JsonObject act) {
        final JsonObject o = PlayBridge.line("applied");
        o.addProperty("seat", seat);
        o.addProperty("seq", match.appliedSeq.incrementAndGet());
        o.addProperty("input", input);
        o.add("act", act);
        PlayBridge.emit(match.matchId, o);
    }

    /** {@code act.kind}/{@code act.method}: the two fields every {@code ClientAction} (`forge-wire`'s `envelope.ts`) has. */
    private static JsonObject act(final String method) {
        final JsonObject o = new JsonObject();
        o.addProperty("kind", "act");
        o.addProperty("method", method);
        return o;
    }

    /** {@code refs.ts}'s {@code TriggerEventSchema}: null where the client sent none. */
    private static JsonElement triggerEventJson(final ITriggerEvent e) {
        if (e == null) { return JsonNull.INSTANCE; }
        final JsonObject o = new JsonObject();
        o.addProperty("button", e.getButton());
        o.addProperty("x", e.getX());
        o.addProperty("y", e.getY());
        return o;
    }

    /**
     * Run one of this seat's acts as Forge's server received it. Forge's handler
     * ({@code GameProtocolHandler.channelRead}) logs a throw out of an act and swallows it: the
     * seat's input stands, nothing more is ever shown for it, and the seat goes silent with no
     * error (a {@code ConcurrentModificationException} in an act did exactly that before Forge's
     * show-latch). The act's failure is this match's ({@link MatchContext#fail}), so both seats are
     * told it ended. It is rethrown, so Forge's own handling of it is unchanged.
     */
    private <T> T acting(final String method, final java.util.function.Supplier<T> act) {
        try {
            if ("act-throw".equals(PlayBridge.FAULT) && "selectButtonOk".equals(method)) {
                throw new IllegalStateException("cardtable.fault=act-throw: a test-only failure in a seat's act");
            }
            return act.get();
        } catch (final RuntimeException | Error e) {
            match.fail("seat " + seat + "'s " + method + " failed in Forge", e);
            throw e;
        }
    }

    private void acting(final String method, final Runnable act) {
        acting(method, () -> {
            act.run();
            return null;
        });
    }

    /**
     * A concede needs no input: Forge runs it whether or not the seat has one open, so it is echoed
     * whenever it runs, tagged {@code none} when the seat had none. Echoed only on an open input, a
     * concede from a seat waiting on its opponent was applied and never logged, and its game's
     * rebuild stopped on the board before it. One into a game already over never gets here
     * ({@code ActGate.settleThenRun} drops it), so it is never echoed.
     */
    @Override
    public void concede() {
        acting("concede", () -> {
            final Object before = liveInput();
            echoApplied(before == null ? "none" : before.getClass().getSimpleName(), act("concede"));
            super.concede();
        });
    }

    @Override
    public void useMana(final byte mana) {
        acting("useMana", () -> {
            final Object before = liveInput();
            final JsonObject a = act("useMana");
            a.addProperty("color", mana);
            applied(before, a);
            super.useMana(mana);
        });
    }

    @Override
    public void selectButtonOk() {
        acting("selectButtonOk", () -> {
            final Object before = liveInput();
            if (madeOnAnother("selectButtonOk", -1, before)) { return; }
            applied(before, act("selectButtonOk"));
            super.selectButtonOk();
        });
    }

    @Override
    public void selectButtonCancel() {
        acting("selectButtonCancel", () -> {
            final Object before = liveInput();
            if (madeOnAnother("selectButtonCancel", -1, before)) { return; }
            applied(before, act("selectButtonCancel"));
            super.selectButtonCancel();
        });
    }

    @Override
    public void selectPlayer(final PlayerView playerView, final ITriggerEvent triggerEvent) {
        acting("selectPlayer", () -> {
            final Object before = liveInput();
            if (madeOnAnother("selectPlayer", playerView.getId(), before)) { return; }
            final JsonObject a = act("selectPlayer");
            a.add("player", PlayBridge.ref("player", playerView.getId()));
            a.add("triggerEvent", triggerEventJson(triggerEvent));
            applied(before, a);
            super.selectPlayer(playerView, triggerEvent);
        });
    }

    @Override
    public boolean selectCard(final CardView cardView, final List<CardView> otherCardViewsToSelect, final ITriggerEvent triggerEvent) {
        return acting("selectCard", () -> clicked(cardView, otherCardViewsToSelect, triggerEvent));
    }

    private boolean clicked(final CardView cardView, final List<CardView> otherCardViewsToSelect, final ITriggerEvent triggerEvent) {
        final Object before = liveInput();
        if (madeOnAnother("selectCard", cardView.getId(), before)) {
            takeSelectionClick(cardView.getId());
            return false;
        }
        final Object selection = takeSelectionClick(cardView.getId());
        if (selection != null && selection != before) {
            PlayBridge.dropped(match, seat, "selectCard", cardView.getId(), "its selection had closed before Forge reached it");
            return false;
        }
        final JsonObject a = act("selectCard");
        a.add("card", PlayBridge.ref("card", cardView.getId()));
        final JsonArray others = new JsonArray();
        if (otherCardViewsToSelect != null) {
            for (final CardView c : otherCardViewsToSelect) { others.add(PlayBridge.ref("card", c.getId())); }
        }
        a.add("otherCardViewsToSelect", others);
        a.add("triggerEvent", triggerEventJson(triggerEvent));
        applied(before, a);
        return super.selectCard(cardView, otherCardViewsToSelect, triggerEvent);
    }

    @Override
    public void undoLastAction() {
        acting("undoLastAction", () -> super.undoLastAction());
    }

    @Override
    public void alphaStrike() {
        acting("alphaStrike", () -> super.alphaStrike());
    }
}
