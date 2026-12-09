/*
 * hadoku-cardtable: a seat's Forge GUI, its second link: the notifies.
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
import com.google.gson.JsonObject;

import forge.card.MagicColor;
import forge.card.mana.ManaCost;
import forge.game.Game;
import forge.game.GameEntityView;
import forge.game.card.CardView;
import forge.game.phase.PhaseType;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.spellability.SpellAbilityView;
import forge.game.spellability.TargetChoices;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.input.InputPayMana;
import forge.gamemodes.match.Selection;
import forge.interfaces.IGameController;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.player.AutoYieldStore;
import forge.player.PlayerControllerHuman;
import forge.trackable.TrackableObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * The second link of a seat's Forge GUI ({@link SeatGui}): the Tier A/B notifies, each
 * re-emitted as a forge-wire frame.
 */
abstract class SeatGuiOffers extends SeatGuiFrames {
    SeatGuiOffers(final MatchContext match, final int seat) {
        super(match, seat);
    }

    // ------------------------------------------------ Tier A/B notifies

    @Override public void message(final String message, final String title) {
        final String blockRule = blockRefused(message);
        if (blockRule != null) {
            flashRefusal(blockRule);
            return;
        }
        final JsonObject f = notify("message");
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        final Object[] fact = told.peekFirst();
        if (fact != null && fact[0].equals(message)) {
            told.pollFirst();
            f.add((String) fact[1], (JsonObject) fact[2]);
        }
        frame(f);
    }

    @Override public void showErrorDialog(final String message, final String title) {
        final JsonObject f = notify("showErrorDialog");
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        frame(f);
    }

    // Empty on purpose: nothing reads a game-end notify, and Forge's own body is desktop timer cleanup the bridge never runs.
    @Override public void afterGameEnd() { }
    @Override public void finishGame() {
        // The `gameover` line goes first, so the server has told every seat before this arrives.
        BoardFacts.guarded("gameover", match::maybeEmitGameOverFirst);
        frame(notify("finishGame"));
    }
    private void clearSelectables() {
        convokeOffered = null;
        shownSelection = null;
        frame(notify("clearSelectables"));
    }

    /** One timer for every seat's composed wait ({@link #awaitNextInput}); the wait itself is composed on the seat's {@link #ui}. */
    private static final java.util.concurrent.ScheduledExecutorService WAITS = Executors.newSingleThreadScheduledExecutor(r -> {
        final Thread t = new Thread(r, "seat-wait");
        t.setDaemon(true);
        return t;
    });

    /** Guards {@link #heard} and {@link #composingWait}: a composed wait and the seat's next input never interleave. */
    private final Object waitLock = new Object();
    /** Bumped by each {@code awaitNextInput} and by each prompt or bar the seat's input sends. */
    private long heard;

    /**
     * The host's notice that this seat waits on someone else. The seat composes "Waiting for …"
     * (and the yield line) itself, as Forge's client does ({@code AbstractGuiGame.updatePromptForAwait}),
     * 250 ms later so a window that follows at once shows no wait between. Forge's own timer runs
     * on another thread and is cancelled only by the next prompt, while an input sends its bar
     * first: a wait composed between the two left the keep question with dead buttons. Here
     * the wait is dropped if any prompt or bar arrived after the notice, and composing it holds
     * off the next input's frames until it is out, so it can only ever come before them.
     * It is composed on the seat's own thread, between the seat's updates: Forge's client
     * applies an update with new objects by clearing every object it holds and refilling it
     * ({@code NetworkGuiGame.createObjectOnly}), and a wait read in that gap found no players
     * and said "Waiting for opponent...".
     */
    @Override public void awaitNextInput() {
        final long at;
        synchronized (waitLock) { at = ++heard; }
        // A yield's bar goes up at once, as the host painted it before the client composed it
        // (AbstractGuiGame.updateAutoPassPrompt): a yield that runs out within the delay was never shown.
        if (currentYieldMessage() != null) {
            composeWait(at);
            return;
        }
        WAITS.schedule(() -> {
            try {
                ui.execute(() -> composeWait(at));
            } catch (final java.util.concurrent.RejectedExecutionException e) {
                System.err.println("[bridge] seat " + seat + ": its wait came due after the seat closed");
            }
        }, 250, TimeUnit.MILLISECONDS);
    }

    /** Compose this seat's wait for notice {@code at}, unless a prompt or bar came after it. */
    private void composeWait(final long at) {
        synchronized (waitLock) {
            if (heard != at) { return; }
            composingWait = true;
            try {
                updatePromptForAwait(getCurrentPlayer());
            } catch (final RuntimeException e) {
                System.err.println("[bridge] seat " + seat + ": could not compose its wait (" + e + ")");
            } finally {
                composingWait = false;
            }
        }
    }

    /**
     * The yield line of this seat's wait, read off the host's {@code YieldController} for the seat. Forge's
     * client reads its own copy ({@code AbstractGuiGame.currentYieldMessage}), which the host keeps in step
     * by {@code applyYieldUpdate}; this seat's copy never heard of an End Turn pressed as Cancel at priority,
     * so its wait said "Waiting for …" with no yield and no Cancel. In process, the live one is right here.
     * Worded as Forge words it.
     */
    @Override protected String currentYieldMessage() {
        final PlayerControllerHuman human = liveHuman();
        if (human == null) { return null; }
        final forge.gamemodes.match.YieldController yielding = human.getYieldController();
        if (!yielding.isYieldActive()) { return null; }
        final forge.util.Localizer loc = forge.util.Localizer.getInstance();
        final forge.gamemodes.match.YieldMarker m = yielding.getAutoPassUntilMarker();
        if (m != null) { return loc.getMessage("lblYieldingUntilPhaseFmt", m.getPhaseOwner().getName(), m.getPhase().nameForUi); }
        if (yielding.autoPassUntilStackEmpty()) { return loc.getMessage("lblYieldingUntilStackClears"); }
        if (yielding.autoPassUntilEndOfTurn()) { return loc.getMessage("lblYieldingUntilEndOfTurn"); }
        return null;
    }

    /** A prompt or bar from the seat's input: any wait composed for an earlier notice is stale now. */
    private void heardInput() {
        synchronized (waitLock) {
            if (!composingWait) { heard++; }
        }
    }

    /**
     * A prompt: the input's own, or this seat's composed wait ({@link #composeWait}). A wait belongs to
     * no input, so nothing of the input that is live when it is composed goes with it — no actionable
     * set, no payment, no selection, no reads of the input's ability. The seat's next input can already be
     * live in Forge while its own frames are still on their way: the wait came due first, read that
     * input, found no scan made for it yet, and sent its actionable set as empty, ahead of the window that
     * named the card (scenario-start, CI runs 43185575454 and 43103204289: {@code [] [91]}). The input's
     * own frames say all of it.
     */
    @Override public void showPromptMessage(final PlayerView playerView, final String message, final CardView card) {
        heardInput();
        final boolean ofInput = !composingWait;
        syncActionable(ofInput);
        // See `syncMulliganFlag`: this is one of the two calls
        // `InputLondonMulligan.showMessage()` makes that Forge's OWN
        // `RemoteClientGuiGame` never syncs the trackable graph for.
        syncMulliganFlag();
        if (playerView == null) { return; }
        // A priority window the SEAT is shown is a real input: no yield is running, so
        // an End Turn's pacing exemption is over (it is only ever armed by the click).
        if (phaseDelayOff && message != null && message.startsWith("Priority:")) { setPhaseDelayOff(false); }
        final JsonObject f = notify("showPromptMessage");
        f.add("player", BridgeJson.ref("player", playerView.getId()));
        f.addProperty("message", BridgeJson.str(withoutAttackReason(message)));
        if (!ofInput) {
            openPayment = null;
            f.add("card", BridgeJson.refOrNull(card));
            frame(f);
            promptShown();
            return;
        }
        syncConvokeSelectables();
        // The payment this prompt shows, or none: Forge's "which ability?" inside a payment is asked
        // from the payment's own click, when the input queue may not report it (payInput).
        openPayment = myInput() instanceof InputPayMana pay ? pay : null;
        final CardView affected = decoration("soleAffectedCard", this::soleAffectedCard);
        f.add("card", BridgeJson.refOrNull(affected != null ? affected : card != null ? card : decoration("confirmCard", this::confirmCard)));
        // What the bridge adds to Forge's prompt is reads of Forge's own objects, and one that throws
        // is left off: the prompt itself always goes out. An optional replacement's confirm (a dredge)
        // throws from `promptParts`, whose ability has no activating player yet, and would cost the
        // seat its question.
        final JsonObject confirm = decoration("confirmAbility", this::confirmAbility);
        if (confirm != null) { f.add("confirmAbility", confirm); }
        final JsonObject target = decoration("targetAbility", this::targetAbility);
        if (target != null) { f.add("targetAbility", target); }
        final JsonObject selection = decoration("selection", this::openSelection);
        if (selection != null) { f.add("selection", selection); }
        final JsonObject parts = decoration("parts", () -> promptParts(message));
        if (parts != null) { f.add("parts", parts); }
        final JsonArray mulligans = decoration("mulligans", this::mulligansSoFar);
        if (mulligans != null) { f.add("mulligans", mulligans); }
        final JsonArray manaColors = decoration("manaColors", this::manaColorsAsked);
        final JsonObject marks = pickedManaMarks;
        pickedManaMarks = null;
        if (manaColors != null) {
            f.add("manaColors", manaColors);
            final JsonObject shown = marks != null ? marks : marksOfClicked();
            if (shown != null) { f.add("manaMarks", shown); }
        }
        final JsonArray scaled = decoration("costScaled", this::costScaledSources);
        if (scaled != null) { f.add("costScaled", scaled); }
        final JsonArray pays = decoration("poolPays", this::poolPays);
        if (pays != null) {
            f.add("poolPays", pays);
            if (Boolean.TRUE.equals(decoration("poolChoice", this::poolHasChoice))) { f.add("poolChoice", pays); }
        }
        frame(f);
        promptShown();
    }

    /** After any prompt this seat is sent: the game's waiting triggers and every seat's life payment. */
    private void promptShown() {
        BoardFacts.broadcastIfWaiting(match);
        // A press of a payment's life button re-shows its prompt and changes nothing else, and
        // a cancelled payment may move nothing either: every seat hears it from here.
        for (final SeatGui g : match.seatGuis.values()) { g.tellLifePaying(); }
    }

    /** One of {@link #showPromptMessage}'s reads of Forge, or null when it throws: the prompt goes without it. */
    static <T> T decoration(final String name, final java.util.function.Supplier<T> read) {
        return BoardFacts.orNull("showPromptMessage: " + name, read);
    }

    /**
     * {@code mulligans}: on the Keep/Mulligan question ({@code InputConfirmMulligan}), where every
     * other player's opening hand stands — the mulligans each has taken (Forge's own count,
     * {@code PlayerStatistics.getMulliganCount}) and whether they have kept, with the cards they kept.
     * Forge asks in rounds ({@code MulliganService.runPlayerMulligans}): each round goes round the
     * table from the starting player, asking everyone who has not kept, so a player asked before this
     * one has answered this round (kept unless they mulliganed again in it) and one asked after has
     * answered the rounds before it. A London keep puts its bottom cards back as it is made
     * ({@code LondonMulligan.keep}), so a kept hand's size is the hand kept. A player with nothing to
     * say yet (no answer, no mulligan) is left out; null on every other prompt.
     */
    private JsonArray mulligansSoFar() {
        final Object input = myInput();
        if (!(input instanceof forge.gamemodes.match.input.InputConfirmMulligan)) { return null; }
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        if (mine == null) { return null; }
        final forge.game.player.Player first;
        try {
            first = (forge.game.player.Player) field(input, forge.gamemodes.match.input.InputConfirmMulligan.class, "startingPlayer");
        } catch (final ReflectiveOperationException e) {
            throw new IllegalStateException(e);
        }
        final int mineAt = game.getPosition(mine, first);
        final int mineTaken = mine.getStats().getMulliganCount();
        final JsonArray out = new JsonArray();
        for (final forge.game.player.Player p : game.getPlayers()) {
            if (p == mine) { continue; }
            final int taken = p.getStats().getMulliganCount();
            final boolean kept = game.getPosition(p, first) < mineAt ? taken <= mineTaken : taken < mineTaken;
            if (!kept && taken == 0) { continue; }
            final JsonObject o = new JsonObject();
            o.add("player", BridgeJson.ref("player", p.getId()));
            o.addProperty("mulligans", taken);
            if (kept) { o.addProperty("kept", p.getCardsIn(ZoneType.Hand).size()); }
            out.add(o);
        }
        return out.isEmpty() ? null : out;
    }

    /**
     * The one card an open confirm is about besides its host ({@code InputConfirm.affectedCards}), else null. Since
     * #13114 Forge hands such a card (the spell cascade or discover offers from exile) to the confirm as affected
     * rather than as the card to show, and shows the host; the seat's window draws the card the question is about,
     * as it did before. A confirm about several keeps the host (the wire's {@code confirmAbility.affected} lists them).
     */
    private CardView soleAffectedCard() {
        final Object input = myInput();
        if (!(input instanceof forge.gamemodes.match.input.InputConfirm)) { return null; }
        try {
            final List<?> affected = (List<?>) field(input, forge.gamemodes.match.input.InputConfirm.class, "affectedCards");
            return affected != null && affected.size() == 1 && affected.get(0) instanceof CardView c ? c : null;
        } catch (final ReflectiveOperationException e) {
            System.err.println("[bridge] soleAffectedCard: could not read the open confirm (" + e + ")");
            return null;
        }
    }

    /**
     * The card an open confirm that names none is about: its ability's host. Forge's own libgdx
     * path shows it for an optional replacement ({@code PlayerControllerHuman.confirmReplacementEffect},
     * the ability's host card); the desktop path's {@code InputConfirm} is handed only the ability.
     */
    private CardView confirmCard() {
        final Object input = myInput();
        if (!(input instanceof forge.gamemodes.match.input.InputConfirm)) { return null; }
        try {
            final var sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputConfirm.class, "sa");
            return sa == null || sa.getHostCard() == null ? null : sa.getHostCard().getView();
        } catch (final ReflectiveOperationException e) {
            System.err.println("[bridge] confirmCard: could not read the open confirm (" + e + ")");
            return null;
        }
    }

    /**
     * The trigger or spell copy an open target selection is for, or null for any other prompt.
     *
     * {@code abilityId} is the targeted ability itself, unwrapped from its trigger: the
     * same {@code SpellAbility} an effect later hands {@code confirmAction} on resolution
     * ({@code DamageDealEffect.java:180-184}'s "Do you want to deal ..."), so the server can
     * tell a confirm for a target this seat already chose. {@code trigger} names the group
     * the question belongs to — the trigger of its card ({@link BoardFacts#triggerKey}), shared by
     * identical instances, or the spell a copy was made of ({@link BoardFacts#copyKey}), shared by
     * every copy one effect makes — {@code more} counts the questions of that group still to
     * come behind this one, and {@code players} the players this selection accepts.
     */
    private JsonObject targetAbility() {
        final Game game = liveGame();
        final PlayerControllerHuman human = match.humanOf(liveSelf(game));
        if (human == null) { return null; }
        try {
            final SpellAbility sa = BoardFacts.targetedAbility(human);
            if (sa == null || sa.getHostCard() == null) { return null; }
            final SpellAbility root = sa.getRootAbility();
            final String key;
            int more = 0;
            if (root.isTrigger() && root.getTrigger() != null) {
                key = BoardFacts.triggerKey(root);
                for (final WrappedAbility w : BoardFacts.pendingTriggers(game)) {
                    if (w.getWrappedAbility() != root && BoardFacts.triggerKey(w).equals(key)) { more += 1; }
                }
            } else if (root.isCopied() && root.getHostCard().isCopiedSpell() && root.getHostCard().getCopiedPermanent() != null) {
                final forge.game.card.Card original = root.getHostCard().getCopiedPermanent();
                key = BoardFacts.copyKey(original);
                more = BoardFacts.copiesStillToTarget(game, original);
            } else {
                return null;
            }
            final JsonObject o = new JsonObject();
            o.add("hostCard", BridgeJson.ref("card", sa.getHostCard().getId()));
            o.addProperty("abilityId", sa.getId());
            o.addProperty("trigger", key);
            o.addProperty("more", more);
            // Read here, with this input live: the selection's own `players` is read while
            // `InputSelectTargets`'s constructor runs (`:68`), before it is the open input.
            final JsonArray players = legalPlayers();
            if (players != null) { o.add("players", players); }
            return o;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] targetAbility: could not read the open selection (" + e + ")");
            return null;
        }
    }

    /**
     * What the open selection is choosing, or null when no selection input is open.
     *
     * {@code setSelectables} is sent from the two selection inputs' constructors
     * ({@code InputSelectTargets.java:68}, {@code InputSelectEntitiesFromList.java:57}), before
     * either is the open input, so it cannot say which one sent it; this prompt is shown with
     * the input live. {@code targets} is true for a target choice and false for any other pick
     * — a sacrifice or discard a cost asks for, a "choose a creature". On a pick that pays for
     * an ability whose targets are already chosen — a creature to tap or a card to exile for
     * a cost, picked as it is paid after the targets (rule 601.2c before 601.2h); a sacrifice
     * or discard is chosen before them — {@code aimed} carries those targets, so the seat can
     * be shown what the ability is aimed at while it pays. On a pick of what to sacrifice
     * ({@link PromptFacts#sacrificeAsked}) {@code sacrifice} carries the cards it may sacrifice and how
     * many it must, so the server can take the only legal sacrifice itself.
     */
    private JsonObject openSelection() {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        if (mine == null || !(match.humanOf(mine) instanceof PlayerControllerHuman human)) { return null; }
        final Object input = human.getInputQueue().getInput();
        final JsonObject o = new JsonObject();
        try {
            if (input instanceof forge.gamemodes.match.input.InputSelectTargets) {
                o.addProperty("targets", true);
                final SpellAbility sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputSelectTargets.class, "sa");
                if (PromptFacts.leavesBattlefield(sa)) {
                    final List<Object> cards = new ArrayList<>();
                    for (final Object c : (List<?>) field(input, forge.gamemodes.match.input.InputSelectTargets.class, "choices")) {
                        if (c instanceof forge.game.card.Card card) { cards.add(card.getView()); }
                    }
                    if (!cards.isEmpty()) {
                        final JsonObject offBattlefield = new JsonObject();
                        offBattlefield.add("cards", BridgeJson.refs(cards));
                        o.add("offBattlefield", offBattlefield);
                    }
                }
                return o;
            }
            if (!(input instanceof forge.gamemodes.match.input.InputSelectManyBase)) { return null; }
            o.addProperty("targets", false);
            final SpellAbility sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputSelectManyBase.class, "sa");
            if (sa == null) { return o; }
            final List<Object> aimed = new ArrayList<>();
            for (final TargetChoices choices : sa.getAllTargetChoices()) {
                for (final forge.game.card.Card c : choices.getTargetCards()) { if (!aimed.contains(c.getView())) { aimed.add(c.getView()); } }
                for (final forge.game.player.Player p : choices.getTargetPlayers()) { if (!aimed.contains(p.getView())) { aimed.add(p.getView()); } }
            }
            if (!aimed.isEmpty()) { o.add("aimed", BridgeJson.refs(aimed)); }
            if (input instanceof forge.gamemodes.match.input.InputSelectEntitiesFromList<?> list && PromptFacts.sacrificeAsked(game, mine, sa)) {
                final JsonObject sacrifice = new JsonObject();
                final List<Object> cards = new ArrayList<>();
                for (final Object c : list.getValidChoices()) { if (c instanceof forge.game.card.Card card) { cards.add(card.getView()); } }
                sacrifice.add("cards", BridgeJson.refs(cards));
                sacrifice.addProperty("min", (Integer) field(input, forge.gamemodes.match.input.InputSelectManyBase.class, "min"));
                sacrifice.addProperty("max", (Integer) field(input, forge.gamemodes.match.input.InputSelectManyBase.class, "max"));
                o.add("sacrifice", sacrifice);
            }
            /*
             * The legend rule. `GameAction.handleLegendRule` calls
             * `PlayerController.chooseSingleEntityForEffect(cc, EmptySa(ApiType.InternalLegendaryRule, …), title, null)`,
             * but every option it offers is a BATTLEFIELD card, so `PlayerControllerHuman.useSelectCardsInput`
             * (battlefield and hand always qualify; a GUI-thread guard that is never true on this headless server)
             * routes it through `InputSelectEntitiesFromList` — this same branch, not the
             * `chooseSingleEntityForEffect` RPC — min and max both 1. Measured against real Forge: a scripted
             * board with two legendaries of one name asks exactly this way, never the RPC
             * (`af397-legend-rule.jvm.test.ts`). The ability's own API is the whole of the test — never a card
             * name — and it is this one constant, not a family: nothing else sets it.
             */
            if (input instanceof forge.gamemodes.match.input.InputSelectEntitiesFromList<?> list && sa.getApi() == forge.game.ability.ApiType.InternalLegendaryRule) {
                final List<Object> cards = new ArrayList<>();
                for (final Object c : list.getValidChoices()) { if (c instanceof forge.game.card.Card card) { cards.add(card.getView()); } }
                if (cards.size() > 1) {
                    final JsonObject keepOne = new JsonObject();
                    keepOne.add("cards", BridgeJson.refs(cards));
                    o.add("keepOne", keepOne);
                }
            }
            return o;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] openSelection: could not read the open input (" + e + ")");
            return null;
        }
    }

    /**
     * The last prompt {@link #promptParts} split, and its split. Forge re-shows a payment after
     * its input has left the queue's top (Thrill of Possibility's {1}{R} twice, the second with no
     * input to read); the same words are the same prompt, split the same way.
     */
    private String partsMessage;
    private JsonObject partsSplit;

    /**
     * The open input's prompt split into the decision it asks for and the ability text Forge
     * wrote in front of it, or null when the prompt holds no ability text.
     *
     * With {@code UI_DETAILED_SPELLDESC_IN_PROMPT} on (Forge's default,
     * {@code ForgePreferences.java:110}) every input that works for an ability writes that
     * ability's description into its one prompt string ahead of its own question:
     * {@code InputSelectManyBase.showMessage} (a cost's sacrifice, discard, exile or tap, and an
     * effect's card choice) as {@code "<card>\n - <ability>\n<question>"},
     * {@code InputSelectTargets.showMessage} as {@code "<card> - <ability>\n\n<question>"},
     * {@code InputConfirm.showMessage} the same, {@code InputPayManaOfCostPayment.getMessage} as
     * {@code "<stack description>\n\n<question>"}, and
     * {@code InputSelectCardsForConvokeOrImprovise.getMessage} as
     * {@code "<stack description>\n<question>"}. A seat reading the one string reads the ability
     * as the question (Bone Shards' sacrifice: "Destroy target creature or
     * planeswalker. (Additional cost: Sacrifice a creature) Select creature to sacrifice (1
     * left)").
     *
     * The ability is the input's own {@code SpellAbility}, so its text is found in the prompt
     * exactly, not guessed at: {@code question} is what follows it (with any line before the
     * card's name, a payment's {@code messagePrefix}, kept), {@code context} is the ability's
     * text (a trigger's without Forge's bracket of trigger objects, {@link BoardFacts#withoutTriggerObjects}), and {@code input} says which input asked ({@code select}, {@code target},
     * {@code confirm}, {@code pay}). {@code message} stays the whole string.
     */
    private JsonObject promptParts(final String message) {
        if (message == null) { return null; }
        final Object input = myInput();
        final String kind;
        final SpellAbility sa;
        try {
            if (input instanceof forge.gamemodes.match.input.InputSelectTargets) {
                kind = "target";
                sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputSelectTargets.class, "sa");
            } else if (input instanceof forge.gamemodes.match.input.InputSelectManyBase) {
                kind = "select";
                sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputSelectManyBase.class, "sa");
            } else if (input instanceof forge.gamemodes.match.input.InputConfirm) {
                kind = "confirm";
                sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputConfirm.class, "sa");
            } else if (input instanceof InputPayMana) {
                kind = "pay";
                sa = (SpellAbility) field(input, InputPayMana.class, "saPaidFor");
            } else {
                return message.equals(partsMessage) ? partsSplit.deepCopy() : null;
            }
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] promptParts: could not read the open input (" + e + "); the prompt goes whole");
            return null;
        }
        if (sa == null) { return null; }
        String context = null;
        int at = -1;
        for (final String said : PromptFacts.abilityTexts(sa)) {
            final int i = message.indexOf(said);
            // Forge writes the ability first, or after the card's " - ", or after a line of its own.
            final boolean leads = i == 0 || (i > 0 && (message.startsWith(" - ", i - 3) || message.charAt(i - 1) == '\n'));
            if (leads && (context == null || said.length() > context.length())) { context = said; at = i; }
        }
        if (context == null) { return null; }
        final String after = message.substring(at + context.length()).strip();
        if (after.isEmpty()) { return null; }
        // What precedes the ability: the card's name and Forge's " - " (dropped, the frame's
        // `card` names it), after any line of the input's own (kept, it is part of the ask).
        final java.util.regex.Matcher lead = java.util.regex.Pattern.compile("(?s)(.*?)[^\\n]*\\n? - $").matcher(message.substring(0, at));
        final String kept = (lead.matches() ? lead.group(1) : message.substring(0, at)).strip();
        final JsonObject o = new JsonObject();
        o.addProperty("question", kept.isEmpty() ? after : kept + "\n" + after);
        o.addProperty("context", BoardFacts.withoutTriggerObjects(sa, context.strip()));
        o.addProperty("input", kind);
        partsMessage = message;
        partsSplit = o;
        return o;
    }

    /** The open mana payment's cost and this seat's pool, or null when no payment is open or the pool is empty. */
    private Object[] openPoolPayment() throws ReflectiveOperationException {
        if (!(myInput() instanceof InputPayMana pay) || pay.isPaid()) { return null; }
        final forge.game.player.Player mine = liveSelf(liveGame());
        final forge.game.mana.ManaCostBeingPaid cost = (forge.game.mana.ManaCostBeingPaid) field(pay, InputPayMana.class, "manaCost");
        final forge.game.mana.ManaPool pool = mine.getManaPool();
        if (cost == null || cost.isPaid() || pool.isEmpty()) { return null; }
        return new Object[] { cost, pool };
    }

    /**
     * The cards of this seat that could pay the open payment with a mana ability whose amount is read off
     * the card its own cost exiles or sacrifices (Food Chain, Priest of Yawgmoth;
     * {@code AvailableActions.scalesWithItsCost}), else null. Such a source makes as much as that card
     * says, so it is never one mana: the server's "no way to pay" count leaves it out (auto.ts's {@code noWayToPay}).
     */
    private JsonArray costScaledSources() {
        if (openPayment == null) { return null; }
        final forge.game.player.Player mine = liveSelf(liveGame());
        if (mine == null) { return null; }
        final JsonArray out = new JsonArray();
        for (final forge.game.card.Card c : mine.getCardsIn(ZoneType.Battlefield)) {
            for (final SpellAbility ma : c.getManaAbilities()) {
                if (forge.ai.AvailableActions.scalesWithItsCost(ma)) { out.add(c.getId()); break; }
            }
        }
        return out.isEmpty() ? null : out;
    }

    /**
     * The colours in this seat's floating pool a press would pay part of the open payment with,
     * else null: whenever a payment is open, however many ways the pool pays it, so floating BBB pays
     * a black spell by a press, not only by Auto. A press is
     * {@code useMana} ({@code InputPayMana.useManaFromPool}), Forge's own pool payment.
     */
    private JsonArray poolPays() {
        try {
            final Object[] open = openPoolPayment();
            if (open == null) { return null; }
            final forge.game.mana.ManaCostBeingPaid cost = (forge.game.mana.ManaCostBeingPaid) open[0];
            final forge.game.mana.ManaPool pool = (forge.game.mana.ManaPool) open[1];
            final JsonArray out = new JsonArray();
            for (int i = 0; i < forge.card.mana.ManaAtom.MANATYPES.length; i++) {
                final byte type = forge.card.mana.ManaAtom.MANATYPES[i];
                if (pool.getAmountOfColor(type) > 0 && cost.isAnyPartPayableWith(type, pool)) { out.add(PromptFacts.poolLetter(i)); }
            }
            return out.isEmpty() ? null : out;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] poolPays: could not read the open payment (" + e + "); the pool is not offered");
            return null;
        }
    }

    /**
     * The pool pays the open payment more than one way, so spending it is the player's and the
     * server never auto-pays over it.
     *
     * "More than one way" is Forge's own arithmetic on the open {@code InputPayMana}'s cost:
     * every order of spending the pool one mana at a time ({@code ManaCostBeingPaid.ai_payMana},
     * which applies what a press applies) ends in some set of mana spent; the sets that spend
     * the most are the payments the pool can make. Two different sets ({R} or {G} for {1}) is
     * a choice; one set ({R} for {R}, or either {R} of {R}{R}) is not.
     */
    private boolean poolHasChoice() {
        try {
            final Object[] open = openPoolPayment();
            if (open == null) { return false; }
            final forge.game.mana.ManaCostBeingPaid cost = (forge.game.mana.ManaCostBeingPaid) open[0];
            final forge.game.mana.ManaPool pool = (forge.game.mana.ManaPool) open[1];
            final int[] left = new int[forge.card.mana.ManaAtom.MANATYPES.length];
            int total = 0;
            for (int i = 0; i < left.length; i++) { left[i] = pool.getAmountOfColor(forge.card.mana.ManaAtom.MANATYPES[i]); total += left[i]; }
            // Each mana is one step; a pool past this size is not searched (its pips still press).
            if (total > 12) { return false; }
            final java.util.Set<String> ends = new java.util.HashSet<>();
            PromptFacts.spendPool(cost, left, new int[left.length], pool, ends, new int[] { 0 }, new java.util.HashSet<>());
            return ends.size() >= 2;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] poolHasChoice: could not read the open payment (" + e + "); no choice is reported");
            return false;
        }
    }

    /**
     * A choice of exactly two colours, which Forge asks as a yes/no rather than a list
     * ({@code PlayerControllerHuman.chooseColorCommon} → {@code InputConfirm.confirm} with the two
     * colour names as its buttons; probed: Reflecting Pool, Adarkar Wastes, Shivan Reef, Exotic
     * Orchard): the colours of OK and Cancel, in that order, or null for any other prompt. Read
     * off the buttons Forge made from {@code MagicColor.Color}'s own names.
     */
    private JsonArray manaColorsAsked() {
        final Object input = myInput();
        if (!(input instanceof forge.gamemodes.match.input.InputConfirm)) { return null; }
        final Class<?> c = forge.gamemodes.match.input.InputConfirm.class;
        try {
            if (field(input, c, "sa") != null || !PromptFacts.producing((String) field(input, c, "message"))) { return null; }
            final JsonArray out = new JsonArray();
            for (final String button : new String[] { "yesButtonText", "noButtonText" }) {
                final String text = (String) field(input, c, button);
                String letter = null;
                for (final MagicColor.Color color : MagicColor.Color.values()) {
                    if (color.getTranslatedName().equals(text)) { letter = color == MagicColor.Color.COLORLESS ? "C" : MagicColor.toShortString(color.getColorMask()); }
                }
                if (letter == null) { return null; }
                out.add(letter);
            }
            return out;
        } catch (final ReflectiveOperationException e) {
            System.err.println("[bridge] manaColorsAsked: could not read the open confirm (" + e + "); it stays a yes/no");
            return null;
        }
    }

    /**
     * The ability a Yes/No confirm belongs to, or null.
     *
     * Forge asks a cost confirm ("sacrifice Augur of Skulls?") through
     * {@code HumanCostDecision} → {@code PlayerControllerHuman.confirmPayment} →
     * {@code InputConfirm.confirm(controller, sa, question)}, and an optional
     * trigger through {@code confirmTrigger} → the same {@code InputConfirm} with the
     * trigger's wrapper. Both reach this method with {@code card == null}, so the
     * prose is all the wire carried and the two could not be told apart. The input
     * itself still holds the {@code SpellAbility} ({@code InputConfirm.sa}), and the
     * game thread is parked on it while its prompt is shown, so it is read here the
     * way {@link #legalPlayers} reads its input. The server answers Yes only when
     * the seat chose this same ability from {@code getAbilityToPlay} just before
     * ({@code auto.ts}'s {@code chosenCostConfirm}); every other confirm still asks.
     *
     * <p>An optional trigger's confirm also names the trigger ({@code trigger}): its
     * {@code InputConfirm.sa} is the {@code WrappedAbility} {@code confirmTrigger} was
     * handed ({@code PlayerControllerHuman.java:787-828}), and {@code key} is the
     * storage key Forge's own default auto-decision mode keeps an answer under — per
     * ability ({@code UI_AUTO_DECISION_MODE} = {@code AUTO_DECISION_PER_ABILITY},
     * {@code ForgePreferences.java:147}), so {@code AutoYieldStore.abilitySuffix} of the
     * wrapper's {@code yieldKey()}. {@link SeatGui#act} stores a decision under it.
     *
     * <p>An optional search's "Search your hand?" also names the search ({@code search},
     * {@link #optionalSearch}), so the server can answer the one a No gains nothing on.
     */
    private JsonObject confirmAbility() {
        final Object input = myInput();
        if (!(input instanceof forge.gamemodes.match.input.InputConfirm)) { return null; }
        final forge.game.player.Player mine = liveSelf(liveGame());
        try {
            final var sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputConfirm.class, "sa");
            if (sa == null || sa.getHostCard() == null) { return null; }
            final JsonObject o = new JsonObject();
            o.add("hostCard", BridgeJson.ref("card", sa.getHostCard().getId()));
            o.addProperty("abilityId", sa.getId());
            if (((forge.gamemodes.match.input.InputConfirm) input).getController() instanceof SeatController asker && asker.decidingCostOf(sa)) {
                o.addProperty("cost", true);
            }
            if (sa instanceof WrappedAbility w && w.getTrigger() != null) {
                final JsonObject trigger = new JsonObject();
                trigger.addProperty("key", AutoYieldStore.abilitySuffix(w.yieldKey()));
                trigger.addProperty("name", w.getTrigger().getHostCard().getName());
                trigger.addProperty("abilityId", w.getWrappedAbility().getId());
                o.add("trigger", trigger);
            }
            final JsonObject search = optionalSearch(sa, (String) field(input, forge.gamemodes.match.input.InputConfirm.class, "message"), mine);
            if (search != null) { o.add("search", search); }
            @SuppressWarnings("unchecked")
            final List<CardView> affected = (List<CardView>) field(input, forge.gamemodes.match.input.InputConfirm.class, "affectedCards");
            if (affected != null && !affected.isEmpty()) { o.add("affected", BridgeJson.refs(affected)); }
            return o;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] confirmAbility: could not read the open confirm (" + e + "); it stays a question");
            return null;
        }
    }

    /**
     * The search a Yes/No confirm asks permission for, or null when the confirm is anything else.
     *
     * A ChangeZone from a hidden zone with {@code Optional$} asks "Search {player's} {zones}?"
     * before its card choice ({@code ChangeZoneEffect.changeHiddenOriginResolve}, the
     * {@code ChangeZoneGeneral} confirm built from {@code lblSearchPlayerZoneConfirm}). Forge does
     * not hand the confirm mode to {@code InputConfirm}, so the question is recognised as that
     * one by rebuilding Forge's own sentence for this ability and each player, exactly as the
     * effect does, and comparing it with the open input's message: the same ability's later
     * "Cancel Search?" ({@code lblCancelSearchUpToSelectNumCards}) never matches. Abilities whose
     * question is worded otherwise ({@code OptionalPrompt}, {@code Defined},
     * {@code OriginAlternative}) are not reported.
     *
     * {@code player} is whose zones are searched; {@code mayChooseNothing} is whether the card
     * choice after a Yes lets the decider pick nothing ({@code !mandatory} there, and
     * {@code AtRandom} picks for them).
     */
    private JsonObject optionalSearch(final SpellAbility sa, final String message, final forge.game.player.Player decider) {
        if (message == null || sa.getApi() != forge.game.ability.ApiType.ChangeZone || !sa.isHidden()) { return null; }
        if (!sa.hasParam("Optional") || !sa.hasParam("Origin")) { return null; }
        for (final String worded : new String[] {"OptionalPrompt", "Defined", "ChooseFromDefined", "OriginAlternative"}) {
            if (sa.hasParam(worded)) { return null; }
        }
        final List<ZoneType> origin = ZoneType.listValueOf(sa.getParam("Origin"));
        final String prompt = forge.util.Localizer.getInstance().getMessage("lblSearchPlayerZoneConfirm", "{player's}",
                forge.util.Lang.joinHomogenous(origin, ZoneType::getTranslatedName).toLowerCase());
        for (final forge.game.player.Player searched : decider.getGame().getPlayers()) {
            if (!forge.util.MessageUtil.formatMessage(prompt, decider, searched).equals(message)) { continue; }
            final JsonObject o = new JsonObject();
            final JsonArray zones = new JsonArray();
            for (final ZoneType z : origin) { zones.add(z.name()); }
            o.add("origin", zones);
            o.add("player", BridgeJson.ref("player", searched.getId()));
            o.addProperty("mayChooseNothing", !sa.hasParam("Mandatory") && !sa.hasParam("AtRandom"));
            return o;
        }
        return null;
    }

    /**
     * {@code message} without the reason {@code InputAttack} appends to its prompt (its {@code rejectionReason},
     * after a blank line, {@code InputAttack.updateMessage}, #12053): the seat says a refused attack as a mistake,
     * never in Forge's explanation.
     */
    private String withoutAttackReason(final String message) {
        final Object input = myInput();
        if (message == null || !(input instanceof forge.gamemodes.match.input.InputAttack)) { return message; }
        try {
            final Object reason = field(input, forge.gamemodes.match.input.InputAttack.class, "rejectionReason");
            final String tail = "\n\n" + reason;
            return reason != null && message.endsWith(tail) ? message.substring(0, message.length() - tail.length()) : message;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] withoutAttackReason: could not read the open attack (" + e + "); the prompt goes out as Forge wrote it");
            return message;
        }
    }

    /** This seat's open input, which the game thread is parked on; null when it has none or is not human. */
    Object myInput() {
        final PlayerControllerHuman human = liveHuman();
        return human == null ? null : human.getInputQueue().getInput();
    }

    /** This seat's live human controller ({@link MatchContext#humanOf}), or null when the game or the seat is not readable. */
    PlayerControllerHuman liveHuman() {
        return match.humanOf(liveSelf(liveGame()));
    }

    @Override public void updateButtons(final PlayerView owner, final String label1, final String label2,
                                        final boolean enable1, final boolean enable2, final boolean focus1) {
        heardInput();
        // The other of the two — see `syncMulliganFlag`.
        syncMulliganFlag();
        if (owner == null) { return; }
        lastLabel2 = label2 == null ? "" : label2;
        lastEnable2 = enable2;
        waitBar = composingWait;
        // A composed wait's bar is no input's: the convoke offer belongs to the input's own bar.
        if (!composingWait) { syncConvokeSelectables(); }
        final JsonObject f = notify("updateButtons");
        f.add("owner", BridgeJson.ref("player", owner.getId()));
        f.addProperty("label1", BridgeJson.str(label1));
        f.addProperty("label2", BridgeJson.str(label2));
        f.addProperty("enable1", enable1);
        f.addProperty("enable2", enable2);
        f.addProperty("focus1", focus1);
        final Refusal refusal = enable1 ? buttonOneRefusal() : null;
        if (refusal != null) {
            f.addProperty("refusal1", refusal.words());
            f.addProperty("refusalCause1", refusal.cause());
        }
        final int lost = PromptFacts.manaLostAtStepEnd(liveSelf(liveGame()));
        if (lost > 0) { f.addProperty("manaLost", lost); }
        frame(f);
    }

    /** Forge's refusal of a combat declaration: its own words, and the rule they name ({@link CombatRefusal}). */
    record Refusal(String words, String cause) { }

    /**
     * Why Forge would refuse this seat's button one if it were pressed now, in Forge's own words and as the rule
     * the seat says ({@link CombatRefusal}); null when it would take it.
     *
     * {@code InputBlock} enables its OK whatever the blocks are ({@code InputBlock.java:77}) and
     * only checks them once it is pressed: {@code onOk} runs {@code CombatUtil.validateBlocks}
     * and, on an error, shows it as a message and keeps the input open
     * ({@code InputBlock.java:100-111}) — a menace attacker with one blocker, a creature that
     * must block, one that can't block alone. {@code InputAttack}'s OK refuses an attack that can be
     * made legal with a warning dialog ({@code InputAttack.onOk}, #12053), and {@code PhaseHandler}
     * runs {@code CombatUtil.validateAttackers} once it stops ({@code PhaseHandler.java:545-550}).
     * Both validators are read here, against the
     * input that is live right now, on every bar the input sends: each click re-sends it
     * ({@code InputBlock.onCardSelected} → {@code showMessage}), after the click has changed
     * the combat. The game thread is parked on the input, so its combat is stable for the read.
     */
    private Refusal buttonOneRefusal() {
        final Object input = myInput();
        try {
            if (input instanceof forge.gamemodes.match.input.InputBlock) {
                final var combat = (forge.game.combat.Combat) field(input, forge.gamemodes.match.input.InputBlock.class, "combat");
                final var defender = (forge.game.player.Player) field(input, forge.gamemodes.match.input.InputBlock.class, "defender");
                final String words = combat == null ? null : forge.game.combat.CombatUtil.validateBlocks(combat, defender);
                return words == null ? null : new Refusal(words, CombatRefusal.ofBlock(combat, defender, words));
            }
            if (input instanceof forge.gamemodes.match.input.InputAttack) {
                final var combat = (forge.game.combat.Combat) field(input, forge.gamemodes.match.input.InputAttack.class, "combat");
                // PhaseHandler's own words for the same failure (`PhaseHandler.java:548`).
                return combat == null || forge.game.combat.CombatUtil.validateAttackers(combat) ? null
                        : new Refusal("Attack declaration invalid", CombatRefusal.ofAttack(combat));
            }
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] buttonOneRefusal: could not read the open input (" + e + "); button one stays as Forge set it");
        }
        return null;
    }

    /**
     * The cards a selection input offers, with the players its open input accepts ({@link #legalPlayers}).
     * Forge sends a prompt's selection once its input is open ({@code InputBase.showSelection}), so the
     * players are read off the right input.
     */
    private void setSelectables(final Iterable<CardView> cards, final int min, final int max) {
        // Forge's own selection replaces the one this bridge published.
        convokeOffered = null;
        final JsonObject f = selectablesFrame(cards, min, max);
        final JsonArray players = legalPlayers();
        if (players != null) { f.add("players", players); }
        frame(f);
        shownSelection = myInput();
    }

    /**
     * The input whose selection this seat was last shown ({@code setSelectables}), until it is cleared:
     * what a click sent to answer a selection is for ({@link MatchContext#selectionClicks}). Read off
     * the input as the selection goes out, so a click is never aimed at whatever opened after it.
     */
    volatile Object shownSelection;

    private JsonObject selectablesFrame(final Iterable<CardView> cards, final int min, final int max) {
        final JsonObject f = notify("setSelectables");
        f.add("cards", BridgeJson.refs(cards));
        f.addProperty("min", Math.max(0, min));
        f.addProperty("max", Math.max(0, max));
        return f;
    }

    /** The improvise, convoke or Waterbend pick whose cards this seat was sent, while it is open; see {@link #syncConvokeSelectables}. */
    private Object convokeOffered;

    /**
     * Publish an open improvise, convoke or Waterbend pick as a selection, and withdraw it once
     * that pick is no longer the open input.
     *
     * Forge asks which artifacts or creatures to tap through
     * {@code InputSelectCardsForConvokeOrImprovise} ({@code CostAdjustment.adjustCostByConvokeOrImprovise}),
     * an {@code InputSelectManyBase} that never calls {@code IGuiGame.setSelectables}: only
     * {@code InputSelectTargets} and {@code InputSelectEntitiesFromList} do, so without this the
     * seat is shown "Choose artifact to tap for Improvise" with nothing to pick. The cards are the
     * input's own {@code availableCards}, the ones its {@code onCardSelected} accepts; {@code min}
     * is 0 and {@code max} the input's own, capped by Waterbend's {@code maxSelectable}. No player is ever accepted.
     *
     * Called from {@link #showPromptMessage} and {@link #updateButtons}, which every input sends
     * as it is shown and while it is open, on this seat's channel thread with the game thread
     * parked on that input (see {@link #liveMulliganFlag}). The pick's own message and bar
     * come after its cards, the order Forge's selection inputs send them in; the next input's
     * first prompt or bar is preceded by the {@code clearSelectables} Forge itself never sends
     * for this one.
     */
    private void syncConvokeSelectables() {
        final Object input = myInput();
        if (input == convokeOffered) { return; }
        if (convokeOffered != null) { clearSelectables(); }
        if (!(input instanceof forge.gamemodes.match.input.InputSelectCardsForConvokeOrImprovise)) { return; }
        try {
            final var declaring = forge.gamemodes.match.input.InputSelectCardsForConvokeOrImprovise.class;
            final List<CardView> cards = new ArrayList<>();
            for (final Object c : (Iterable<?>) field(input, declaring, "availableCards")) { cards.add(((forge.game.card.Card) c).getView()); }
            final Integer cap = (Integer) field(input, declaring, "maxSelectable");
            final int max = (Integer) field(input, forge.gamemodes.match.input.InputSelectManyBase.class, "max");
            final JsonObject f = selectablesFrame(cards, 0, cap == null ? max : Math.min(max, cap));
            f.add("players", new JsonArray());
            frame(f);
            convokeOffered = input;
            shownSelection = input;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] syncConvokeSelectables: could not read the open pick (" + e + "); nothing offered");
        }
    }

    /**
     * The players this seat's open selection would accept, or null when that cannot be read.
     *
     * Forge publishes cards only ({@code IGuiGame.setSelectables}) and checks a player only
     * once it is clicked. For a target selection this runs the same checks as
     * {@code InputSelectTargets.onPlayerSelected} ({@code :334-362}) for every player, against
     * the input that is live right now: the game thread is parked on it, so its spell and
     * filter are stable for the read. A choose-from-list selection offers the players in its
     * {@code validChoices}. Any other input, or any reflection failure, is null, and the
     * browser then keeps offering every player.
     */
    private JsonArray legalPlayers() {
        final Game game = liveGame();
        final Object input = myInput();
        try {
            final JsonArray out = new JsonArray();
            if (input instanceof forge.gamemodes.match.input.InputSelectTargets) {
                final var sa = (forge.game.spellability.SpellAbility) field(input, forge.gamemodes.match.input.InputSelectTargets.class, "sa");
                final boolean mustTargetFiltered = (Boolean) field(input, forge.gamemodes.match.input.InputSelectTargets.class, "mustTargetFiltered");
                @SuppressWarnings("unchecked")
                final var filter = (java.util.function.Predicate<forge.game.GameObject>) field(input, forge.gamemodes.match.input.InputSelectTargets.class, "filter");
                for (final forge.game.player.Player p : game.getPlayers()) {
                    if (p.hasLost() || mustTargetFiltered) { continue; }
                    if (sa.isSpell() && sa.getHostCard().isAura() && !p.canBeAttached(sa.getHostCard(), sa)) { continue; }
                    if (!sa.canTarget(p)) { continue; }
                    if (filter != null && !filter.test(p)) { continue; }
                    out.add(BridgeJson.ref("player", p.getId()));
                }
                return out;
            }
            if (input instanceof forge.gamemodes.match.input.InputSelectEntitiesFromList) {
                final var valid = (Iterable<?>) field(input, forge.gamemodes.match.input.InputSelectEntitiesFromList.class, "validChoices");
                for (final Object choice : valid) {
                    if (choice instanceof forge.game.player.Player p) { out.add(BridgeJson.ref("player", p.getId())); }
                }
                return out;
            }
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] legalPlayers: could not read the open input (" + e + "); every player stays offered");
        }
        return null;
    }

    /**
     * The entities the CURRENT input has marked — the third and last thing
     * Forge says per-entity, and the one a bridge that read only the first two drops.
     *
     * {@code setSelectables} comes from the two selection inputs and
     * {@code setWeaklySelectable} from priority and payment. An input that
     * is neither speaks only through this method, and
     * {@code InputLondonMulligan} is exactly that one
     * ({@code InputLondonMulligan.java:138,144}): without this frame the
     * seat gets the prose and the OK/Auto bar and no entity at all: its cards
     * are not clickable and only Auto answers.
     *
     * <p>Unlike the other two this is INCREMENTAL and signed: {@code true}
     * marks, {@code false} unmarks, one call per change against a set the
     * GUI keeps ({@code AbstractGuiGame.java:322-337}). The boolean is on
     * the wire and the client folds; replacing a set here would lose the
     * un-highlight at {@code InputLondonMulligan.java:144}.
     *
     * <p>{@code super} is called for the same reason as
     * {@code setWeaklySelectable}: this seat's own tracker then answers
     * {@code isHighlighted} as the stock client's would. It costs nothing —
     * the two things {@code AbstractGuiGame.setHighlighted} calls back into
     * are {@code updateCards} (a no-op default,
     * {@code AbstractGuiGame.java:946}) and {@code updateLives} (a no-op
     * here, {@code :1147}).
     *
     * <p>The argument is {@code Iterable<GameEntityView>}, not
     * {@code Iterable<CardView>} (IGuiGame.java:265) — a player travels
     * through it too ({@code InputSelectTargets.java:409}) — so
     * {@link BridgeJson#refs} is what encodes it, and it emits {@code card} and
     * {@code player} refs as they arrive.
     */
    private void setHighlighted(final Iterable<GameEntityView> entities, final boolean on) {
        final JsonObject f = notify("setHighlighted");
        f.add("entities", BridgeJson.refs(entities));
        f.addProperty("on", on);
        frame(f);
    }

    /**
     * Forge's answer to "what is worth clicking RIGHT NOW", at priority and
     * during payment — see `games/magic/packages/forge-wire/src/tier-b.ts`.
     *
     * {@code setSelectables} is sent only by the two selection inputs, so
     * without this pair a client has nothing to go on at priority and has to
     * invent an affordance. {@code super} is called so this seat's own
     * tracker answers {@code isWeaklySelectable} as the stock client's would;
     * the browser gets the list.
     *
     * Forge sends the iterable WEIGHTED (a card twice when the auto-tap
     * preview also names it); {@link BridgeJson#refs} keeps it as sent.
     */
    private void setWeaklySelectable(final Iterable<CardView> cards) {
        final JsonObject f = notify("setWeaklySelectable");
        f.add("cards", BridgeJson.refs(cards));
        offerFacts(f, cards);
        manaRings(f, cards);
        castForbidden(f);
        unaffordable(f);
        heldChanges(f);
        frame(f);
    }

    /**
     * {@code unaffordable}: this seat's hand cards held back by their cost alone
     * ({@link SeatController#unaffordable}), read for the input this set is shown for — never
     * another's, so a stale reading is omitted rather than sent. Omitted, the browser says nothing
     * about mana, as it did before.
     */
    private void unaffordable(final JsonObject f) {
        if (!(liveHuman() instanceof SeatController controller)) { return; }
        final Object[] read = controller.unaffordable();
        if (read[0] == null || read[0] != myInput()) { return; }
        final JsonArray out = new JsonArray();
        for (final Object id : (java.util.Set<?>) read[1]) { out.add(BridgeJson.ref("card", (Integer) id)); }
        f.add("unaffordable", out);
    }

    /**
     * {@code castForbidden}: the cards this seat holds that an effect forbids it to cast — a
     * {@code CantBeCast} static (Reflector Mage's effect, Silence's, Meddling Mage's), asked the
     * way {@code StaticAbilityCantBeCast.cantBeCastAbility} asks it when a cast begins and the
     * fork's {@code AvailableActions.passesRestrictions} asks it for the highlight: of the spell
     * as it would stand on the stack. Not mana, not timing — a card is named only when a static
     * says no. Each entry names the static's source (the card that made an effect, not the
     * effect) and, for an effect, Forge's own {@code Duration} and the player it is counted from.
     *
     * Read with the game thread parked on the input that pushed the set, as {@link #offerFacts}
     * reads. A failure omits the field, which the browser reads as "unchanged".
     */
    private void castForbidden(final JsonObject f) {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        if (mine == null) { return; }
        try {
            final List<forge.game.staticability.StaticAbility> statics = new ArrayList<>();
            for (final forge.game.card.Card c : game.getCardsIn(ZoneType.STATIC_ABILITIES_SOURCE_ZONES)) {
                for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                    if (st.checkConditions(forge.game.staticability.StaticAbilityMode.CantBeCast)) { statics.add(st); }
                }
            }
            final JsonArray out = new JsonArray();
            final java.util.Set<Integer> seen = new java.util.HashSet<>();
            final List<forge.game.card.Card> held = new ArrayList<>(mine.getCardsIn(ZoneType.Hand));
            held.addAll(mine.getCardsIn(ZoneType.Flashback));
            for (final forge.game.card.Card c : held) {
                if (!seen.add(c.getId())) { continue; }
                final forge.game.staticability.StaticAbility by = PromptFacts.forbiddenBy(c, mine, statics);
                if (by == null) { continue; }
                final forge.game.card.Card host = by.getHostCard();
                final JsonObject o = new JsonObject();
                o.add("card", BridgeJson.ref("card", c.getId()));
                o.addProperty("source", PromptFacts.sourceName(by));
                if (host.isImmutable()) {
                    final SpellAbility made = host.getEffectSourceAbility();
                    final String duration = made == null ? null : made.getParamOrDefault("Duration", "EndOfTurn");
                    if (duration != null && !"Permanent".equals(duration)) {
                        o.addProperty("duration", duration);
                        o.add("durationPlayer", BridgeJson.ref("player", host.getController().getId()));
                    }
                }
                out.add(o);
            }
            f.add("castForbidden", out);
        } catch (final RuntimeException e) {
            System.err.println("[bridge] castForbidden: could not read the cast restrictions (" + e + "); the hand keeps its last marks");
        }
    }

    /**
     * {@code heldChanges}: what continuous effects change about the cards this seat holds — the
     * cost of each held spell as Forge would charge it now ({@code RaiseCost}, {@code ReduceCost}
     * and {@code SetCost} statics: Thalia, Jace's Sanctum, Trinisphere, a card's own affinity), or
     * the cheaper alternative cost a condition has unlocked now ({@link ConditionsOn#conditional}
     * and {@link ConditionsOn#usable}, the gate that lights the card: surge once another spell was
     * cast), and the keywords it is given ({@code grants}): a flash a {@code CastWithFlash} static
     * grants a card that has none (Vedalken Orrery), and what it would have once cast ({@link PromptFacts#onceCast}). Each entry names the cards whose statics did it, and an alternative cost by its name. A card nothing changes is not listed; the list is
     * the whole hand's, so a cost that went back to printed drops out.
     *
     * The cost is {@code CostAdjustment}'s own arithmetic, step by step in its order (raises on the
     * {@code Cost}, then reductions, then pips, then set costs), called per static so each source is
     * known. Those steps are private, hence reflection; what is left out is what asks the player
     * while paying — delve, convoke, improvise, assist, and an "up to" reduction — which change a
     * cast, not the card.
     *
     * Read with the game thread parked on the input that pushed the set, as {@link #castForbidden}
     * reads, and sent only on this seat's own channel: a hand is never on another seat's wire.
     * A failure omits the field, which the browser reads as "unchanged".
     */
    private void heldChanges(final JsonObject f) {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        if (mine == null) { return; }
        try {
            final CostSteps steps = CostSteps.get();
            final List<forge.game.card.Card> around = new ArrayList<>(game.getCardsIn(ZoneType.Battlefield));
            around.addAll(game.getCardsIn(ZoneType.Stack));
            around.addAll(game.getCardsIn(ZoneType.Command));
            final List<forge.game.staticability.StaticAbility> flash = new ArrayList<>();
            for (final forge.game.card.Card c : game.getCardsIn(ZoneType.STATIC_ABILITIES_SOURCE_ZONES)) {
                for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                    if (st.checkConditions(forge.game.staticability.StaticAbilityMode.CastWithFlash)) { flash.add(st); }
                }
            }
            final List<forge.game.staticability.StaticAbility> onStack = new ArrayList<>();
            for (final forge.game.card.Card c : game.getCardsIn(ZoneType.STATIC_ABILITIES_SOURCE_ZONES)) {
                for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                    if (st.hasParam("AddKeyword") && st.hasParam("Affected") && st.hasParam("AffectedZone")
                            && ZoneType.listValueOf(st.getParam("AffectedZone")).contains(ZoneType.Stack)
                            && st.checkConditions(forge.game.staticability.StaticAbilityMode.Continuous)) { onStack.add(st); }
                }
            }
            final JsonArray out = new JsonArray();
            for (final forge.game.card.Card c : mine.getCardsIn(ZoneType.Hand)) {
                final SpellAbility sa = c.getFirstSpellAbility();
                if (sa == null || !sa.isSpell() || sa.getPayCosts() == null) { continue; }
                sa.setActivatingPlayer(mine);
                final JsonObject o = new JsonObject();
                final java.util.LinkedHashSet<String> by = new java.util.LinkedHashSet<>();
                final ManaCost printed = new forge.game.mana.ManaCostBeingPaid(sa.getPayCosts().getTotalMana()).toManaCost();
                ManaCost now = steps.cost(sa, around, by);
                for (final SpellAbility alt : c.getSpellAbilities()) {
                    if (!alt.isIntrinsic() || !alt.isSpell() || alt.getPayCosts() == null
                            || !ConditionsOn.conditional(alt, mine) || !ConditionsOn.usable(alt, c, mine)) { continue; }
                    alt.setActivatingPlayer(mine);
                    final java.util.LinkedHashSet<String> altBy = new java.util.LinkedHashSet<>();
                    altBy.add(alt.getAlternativeCost().name());
                    final ManaCost altNow = steps.cost(alt, around, altBy);
                    if (altNow.getCMC() < now.getCMC()) {
                        now = altNow;
                        by.clear();
                        by.addAll(altBy);
                    }
                }
                if (!ManaCost.serialize(now).equals(ManaCost.serialize(printed))) {
                    o.addProperty("cost", ManaCost.serialize(now));
                    o.addProperty("printed", ManaCost.serialize(printed));
                    final JsonArray sources = new JsonArray();
                    by.forEach(sources::add);
                    o.add("costBy", sources);
                }
                final JsonArray grants = new JsonArray();
                if (!c.isInstant() && !c.hasKeyword(forge.game.keyword.Keyword.FLASH)) {
                    for (final forge.game.staticability.StaticAbility st : flash) {
                        if (forge.game.staticability.StaticAbilityCastWithFlash.applyWithFlashAbility(st, sa, c, mine)) {
                            grants.add(PromptFacts.grant("Flash", st));
                            break;
                        }
                    }
                }
                PromptFacts.onceCast(c, sa, mine, onStack, grants);
                if (!grants.isEmpty()) { o.add("grants", grants); }
                if (o.size() == 0) { continue; }
                o.add("card", BridgeJson.ref("card", c.getId()));
                out.add(o);
            }
            f.add("heldChanges", out);
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] heldChanges: could not read the held cards' costs (" + e + "); the hand keeps its last tags");
        }
    }

    /**
     * {@code manaRings}: each offered permanent of this seat's whose abilities give a choice, with
     * those abilities as a click's {@code getAbilityToPlay} would carry them (refs, labels and
     * {@link SeatGui#manaFacts}). The seat draws a source's ring on the press from it, before anything is
     * sent, and sends the click only for the pick, which then answers Forge's questions by the
     * ability's id and its colour. A choice is a colour, two mana abilities, or, at priority, a
     * non-mana ability beside the mana: every one the source can activate from the battlefield is
     * listed, and the seat then draws no ring for it, so the click's own offer is asked in the list of
     * abilities, the ones it cannot take now named there {@link SeatGui#withheld}. Omitted when nothing
     * has a choice or on failure.
     */
    private void manaRings(final JsonObject f, final Iterable<CardView> cards) {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        if (mine == null || cards == null) { return; }
        // At priority only: a payment offers mana abilities alone.
        final boolean atPriority = myInput() instanceof forge.gamemodes.match.input.InputPassPriority;
        try {
            final JsonArray rings = new JsonArray();
            final java.util.Set<Integer> seen = new java.util.HashSet<>();
            for (final CardView cv : cards) {
                if (cv == null || !seen.add(cv.getId())) { continue; }
                final forge.game.card.Card c = game.findById(cv.getId());
                if (c == null || !c.isInPlay() || c.getController() != mine) { continue; }
                final List<SpellAbility> sas = new ArrayList<>();
                for (final SpellAbility sa : c.getAllPossibleAbilities(mine, true)) {
                    if (sa.isManaAbility() && sa.getManaPart() != null) { sas.add(sa); }
                }
                if (sas.isEmpty()) { continue; }
                if (atPriority) {
                    for (final SpellAbility sa : c.getSpellAbilities()) {
                        if (PromptFacts.onBattlefield(sa) && !sa.isManaAbility()) { sas.add(sa); }
                    }
                }
                final List<SpellAbilityView> views = new ArrayList<>();
                for (final SpellAbility sa : sas) { views.add(sa.getView()); }
                final JsonArray offered = BridgeJson.labelledAbilities(views);
                manaFactsOf(sas, offered);
                if (sas.size() == 1 && !PromptFacts.choosesColour(offered.get(0).getAsJsonObject())) { continue; }
                final JsonObject ring = new JsonObject();
                ring.add("card", BridgeJson.ref("card", cv.getId()));
                ring.add("abilities", offered);
                rings.add(ring);
            }
            if (!rings.isEmpty()) { f.add("manaRings", rings); }
        } catch (final RuntimeException e) {
            System.err.println("[bridge] manaRings: could not read the offered sources (" + e + ")");
        }
    }

    /**
     * Two facts about the offered cards, read off Forge's own
     * abilities rather than card text, added to the frame as strict optional fields.
     *
     * <ul>
     * <li>{@code manaOnly}: the offered cards with no non-mana play the seat could make
     * now — a Forest, a dual, a Signet ({@code {1},{T}}), and a Celestial Colonnade whose
     * {3}{W}{U} the seat cannot pay. The server's "nothing left to do, pass" reads this and
     * nothing else: tapping for mana is never by itself a reason to hold priority, but a
     * land with a non-mana ability the seat can take (Ghost Quarter, a fetchland, a
     * man-land it can pay for) is not in it, so it holds the window the way an instant in
     * hand does.</li>
     * <li>{@code phaseRestricted}: the offered permanents this seat controls that are a
     * play and have a playable non-mana ability whose {@code ActivationPhases}
     * restriction ({@code SpellAbilityRestriction}, {@code SpellAbilityVariables.getPhases})
     * is met now — Augur of Skulls in its controller's upkeep. Battlefield only, never the
     * hand: the card and its text are on the table for everyone. Also, while a cost this
     * seat must pay is ahead in this step ({@link #costAhead}), the permanents whose
     * non-mana ability puts a land onto the battlefield (a fetchland): the rules let it be
     * cracked now and never inside the payment (CR 605.1a), so this phase is its only use
     * for that payment.</li>
     * <li>{@code animates}: the offered permanents that can make themselves a creature that
     * could still fight this turn — a Mutavault before its controller's attack, an Inkmoth
     * Nexus before the other player's blocks: the fork's {@code AvailableActions.Scan#animates},
     * the same rule that decides whether such an ability is a play at all.</li>
     * <li>{@code tappers}: at another player's Beginning of Combat, the offered permanents this
     * seat controls with a playable non-mana ability that taps a target creature
     * ({@code ApiType.Tap}, {@code TapOrUntap}) and can target one of that player's creatures
     * that could attack ({@code CombatUtil.canAttack}) — a Master Decoy before the attack it
     * stops — and the offered cards in this seat's hand with such a spell (Ice, Frost Breath),
     * since a play in hand is one the seat can cast now. Empty in every other window.</li>
     * <li>{@code attackers}: how many creatures attack in the game's current combat, 0
     * outside one — whether a combat step is one anybody attacked in. Read off the live
     * game in the same window, so it never trails the prompt the way a state delta can.</li>
     * </ul>
     *
     * "A play" is the fork's {@code AvailableActions.Scan#plays}, which the game thread
     * records in the same walk that built the offered set, by the test the highlight and a
     * click's ability list use (affordable, targetable, allowed). It is read here, never
     * recomputed: that test runs under a swapped AI controller, and swapping it from this
     * thread while the game thread runs let the AI act for the seat (an e2e match saw
     * Gideon Blackblade's +1 activated with no click). {@code getAllPossibleAbilities} alone
     * is no substitute: its {@code canPlay} never checks mana, so a Colonnade read as a play.
     *
     * Read on this seat's channel thread, which never evaluates a card in hand: a hand spell's
     * {@code getAllPossibleAbilities} freezes the game's tracker and clears what it queued
     * ({@code GameActionUtil.getAlternativeCosts}, CR 601.3e), and from here that raced the game
     * thread casting a spell, whose stack item then never got its caster (an
     * Ice, held at priority as someone else's). The hand's tappers come from
     * {@link SeatController#handTappers}, read where the game is parked. No scan (an AI seat, a window with no full walk)
     * or a failure omits both fields, which the server reads as "no such card" — the stop
     * it always made.
     */
    private void offerFacts(final JsonObject f, final Iterable<CardView> cards) {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        if (mine == null || cards == null) { return; }
        // The plays of the scan that pushed this set, made on the game thread. Absent (an AI
        // seat, no full scan) omits both fields, which keeps the stop.
        final forge.ai.AvailableActions.Scan scan = match.humanOf(mine) instanceof forge.player.PlayerControllerHuman human
                ? human.getActionableScan() : null;
        if (scan == null) { return; }
        final java.util.Set<Integer> plays = new java.util.HashSet<>();
        for (final CardView p : scan.plays()) { plays.add(p.getId()); }
        final java.util.Set<Integer> animating = new java.util.HashSet<>();
        for (final CardView a : scan.animates()) { animating.add(a.getId()); }
        final Object[] held = match.humanOf(mine) instanceof SeatController controller ? controller.handTappers() : new Object[] { null, null };
        final java.util.Set<?> handTappers = held[0] != null && held[0] == myInput() ? (java.util.Set<?>) held[1] : java.util.Set.of();
        try {
            final boolean costAhead = costAhead(game, mine);
            final java.util.List<forge.game.card.Card> couldAttack = PromptFacts.couldAttackBeforeAttacks(game, mine);
            final JsonArray manaOnly = new JsonArray();
            final JsonArray phaseRestricted = new JsonArray();
            final JsonArray animates = new JsonArray();
            final JsonArray tappers = new JsonArray();
            final java.util.Set<Integer> seen = new java.util.HashSet<>();
            for (final CardView cv : cards) {
                if (cv == null || !seen.add(cv.getId())) { continue; }
                final forge.game.card.Card c = game.findById(cv.getId());
                if (c == null) { continue; }
                // Offered with no play to make: for its mana, or for the undo of a mana tap.
                // Never a reason to hold priority.
                if (!plays.contains(cv.getId())) {
                    manaOnly.add(BridgeJson.ref("card", cv.getId()));
                    continue;
                }
                // A spell in hand that taps an attacker is a tapper too (Ice), read off the scan's own
                // thread (handTappers); every list here is otherwise battlefield-only
                if (handTappers.contains(cv.getId())) {
                    tappers.add(BridgeJson.ref("card", cv.getId()));
                    continue;
                }
                if (!c.isInPlay() || c.getController() != mine) { continue; }
                if (PromptFacts.playsOnlyWhatIsGone(c, mine)) {
                    manaOnly.add(BridgeJson.ref("card", cv.getId()));
                    continue;
                }
                boolean restricted = false;
                boolean taps = false;
                for (final SpellAbility sa : c.getAllPossibleAbilities(mine, true)) {
                    if (sa.isManaAbility()) { continue; }
                    if (!restricted && ((sa.getRestrictions() != null && !sa.getRestrictions().getPhases().isEmpty()) || (costAhead && PromptFacts.fetchesLand(sa)))) {
                        restricted = true;
                    }
                    if (!taps && PromptFacts.tapsOneOf(sa, couldAttack)) { taps = true; }
                }
                if (restricted) { phaseRestricted.add(BridgeJson.ref("card", cv.getId())); }
                if (taps) { tappers.add(BridgeJson.ref("card", cv.getId())); }
                if (animating.contains(cv.getId())) { animates.add(BridgeJson.ref("card", cv.getId())); }
            }
            f.add("manaOnly", manaOnly);
            f.add("phaseRestricted", phaseRestricted);
            f.add("animates", animates);
            f.add("tappers", tappers);
            final forge.game.combat.Combat combat = game.getCombat();
            f.addProperty("attackers", combat == null ? 0 : combat.getAttackers().size());
        } catch (final RuntimeException e) {
            System.err.println("[bridge] offerFacts: could not read the offered abilities (" + e + "); the window keeps its stop");
        }
    }

    /**
     * A cost this seat will be asked to pay later in this step, which mana it does not have
     * yet could still pay: an attack tax on one of its creatures at its own Beginning of
     * Combat (Forge's own {@code CombatUtil.getAttackCost}, over every static that sets one —
     * Propaganda, Ghostly Prison, Elephant Grass), or, in its own upkeep, its trigger on the
     * stack that is paid or else ({@code UnlessCost}, cumulative upkeep, echo — the params
     * Forge's own keyword triggers carry, {@code CardFactoryUtil}).
     */
    private boolean costAhead(final Game game, final forge.game.player.Player mine) {
        final forge.game.phase.PhaseHandler ph = game.getPhaseHandler();
        if (!ph.isPlayerTurn(mine)) { return false; }
        if (ph.getPhase() == PhaseType.COMBAT_BEGIN) {
            for (final forge.game.card.Card creature : mine.getCreaturesInPlay()) {
                if (!forge.game.combat.CombatUtil.canAttack(creature)) { continue; }
                for (final forge.game.player.Player defender : mine.getOpponents()) {
                    if (forge.game.combat.CombatUtil.canAttack(creature, defender)
                            && forge.game.combat.CombatUtil.getAttackCost(game, creature, defender) != null) {
                        return true;
                    }
                }
            }
            return false;
        }
        if (ph.getPhase() == PhaseType.UPKEEP) {
            for (final SpellAbilityStackInstance si : game.getStack()) {
                if (si.getActivatingPlayer() != mine) { continue; }
                for (SpellAbility sa = si.getSpellAbility(); sa != null; sa = sa.getSubAbility()) {
                    if (sa.hasParam("UnlessCost") || sa.hasParam("CumulativeUpkeep") || sa.hasParam("Echo")) { return true; }
                }
            }
        }
        return false;
    }

    private void clearWeaklySelectable() {
        actionableFor = null;
        frame(notify("clearWeaklySelectable"));
    }

    /** The input ({@link forge.gamemodes.match.Selection#input}) whose offer this seat was last sent as {@code setSelectables}. */
    private int selectablesFor;

    /**
     * Whether the input selection {@code input} came from is this seat's open input. A selection reaches
     * this GUI late, on its channel thread, after the deltas ahead of it ({@code GameClientHandler.decodeArgs}),
     * so by then the game thread may have moved on to the next input: what the selection says is about the
     * input that sent it, never about whatever {@link #myInput} reads now. 0 (no input named it) is taken
     * as the open one.
     */
    private boolean isOpen(final int input) {
        return input == 0 || myInput() instanceof forge.gamemodes.match.input.InputBase open && open.getSelectionId() == input;
    }

    /** The selection this seat was last sent ({@link #setSelection}). */
    private Selection sentSelection = Selection.NONE;

    /** The input the actionable set this seat was last sent belongs to, or null once it is cleared. */
    private Object actionableFor;

    /**
     * Keep the actionable set with the input it was sent for: cleared once another input is open,
     * and, at a priority or payment prompt, the set the controller scanned for that input, an
     * empty one included: to the server an empty set means "nothing to do here", and no set means
     * "not said". It goes out ahead of the prompt, as Forge sent it.
     */
    private void syncActionable(final boolean atPrompt) {
        final Object input = myInput();
        if (actionableFor != null && actionableFor != input) {
            clearWeaklySelectable();
        }
        if (!atPrompt || !PromptFacts.scansActionable(input)) { return; }
        if (!(liveHuman() instanceof SeatController controller)) { return; }
        final Object[] scanned = controller.lastActionable();
        @SuppressWarnings("unchecked")
        final List<CardView> cards = scanned[0] == input ? (List<CardView>) scanned[1] : List.of();
        setWeaklySelectable(cards);
        actionableFor = input;
    }

    /**
     * Forge's one call for what a prompt marks ({@code Selection}): the cards it offers with their
     * bounds, what is chosen so far, and what is worth clicking. Sent to the browser as the frames it
     * has always read: {@code setSelectables} / {@code clearSelectables} for the offer,
     * {@code setHighlighted} on and off for what changed in the chosen set, and
     * {@code setWeaklySelectable} / {@code clearWeaklySelectable} for the actionable cards, which go
     * out with every selection that has them, as Forge pushed them with every priority prompt.
     * {@code super} keeps this seat's own tracker answering {@code isSelectable} and
     * {@code isHighlighted} as the stock client's would.
     */
    @Override public void setSelection(final Selection next) {
        final Selection selection = next == null ? Selection.NONE : next;
        super.setSelection(selection);
        final Selection prev = sentSelection;
        sentSelection = selection;
        syncActionable(false);
        final List<GameEntityView> off = new ArrayList<>();
        for (final TrackableObject o : prev.chosen()) {
            if (o instanceof GameEntityView e && !selection.chosen().contains(o)) { off.add(e); }
        }
        final List<GameEntityView> on = new ArrayList<>();
        for (final TrackableObject o : selection.chosen()) {
            if (o instanceof GameEntityView e && !prev.chosen().contains(o) && !on.contains(e)) { on.add(e); }
        }
        if (!off.isEmpty()) { setHighlighted(off, false); }
        // An offer of players alone (Lightning Bolt with no creature out) is a selection too.
        final boolean offers = !selection.cards().isEmpty() || !selection.targets().isEmpty();
        final boolean offered = !prev.cards().isEmpty() || !prev.targets().isEmpty();
        final boolean open = isOpen(selection.input());
        if (offers) {
            // Once per input, as Forge sent it from the input's constructor: a pick that takes a player
            // out of the offer (Kolaghan's Command's first mode), or a card chosen, is not a new
            // selection to answer.
            if (!offered || selection.input() != selectablesFor || !selection.cards().equals(prev.cards())
                    || selection.min() != prev.min() || selection.max() != prev.max()) {
                if (open) {
                    setSelectables(selection.cards(), selection.min(), selection.max());
                } else if (offered) {
                    // Its input closed before the offer got here: nothing to answer, and the last offer is older still.
                    clearSelectables();
                }
                selectablesFor = selection.input();
            }
        } else if (offered) {
            clearSelectables();
        }
        // Priority's and payment's set goes out with their prompt (syncActionable); a combat
        // declaration's goes out with its selection, while its input is open, an empty one included:
        // Forge's attack and block declarations always said theirs (pushAttackerCandidates,
        // pushBlockerCandidates), and with every candidate declared it is empty while a declared
        // attacker is still the click that calls it back.
        final Object input = myInput();
        if (!PromptFacts.scansActionable(input)) {
            final boolean declares = input instanceof forge.gamemodes.match.input.InputAttack || input instanceof forge.gamemodes.match.input.InputBlock;
            if (open && (declares || !selection.actionable().isEmpty())) {
                setWeaklySelectable(selection.actionable());
                actionableFor = input;
            } else if (actionableFor != null) {
                clearWeaklySelectable();
            }
        }
        if (!on.isEmpty()) { setHighlighted(on, true); }
    }

    /**
     * The seat's client lost Forge's server. Forge's client now tries to come back on its own
     * (FGameClient.onDisconnected) and tells its lobby nothing while it does, so this is where a
     * lost seat is heard: the match fails at once, as it did when nothing reconnected, rather than
     * leaving both players waiting through a two-minute backoff.
     */
    @Override public void onReconnectStateChanged(final forge.gamemodes.net.client.FGameClient.ReconnectState state,
                                                  final int attemptIndex, final int nextDelaySeconds) {
        super.onReconnectStateChanged(state, attemptIndex, nextDelaySeconds);
        if (state != forge.gamemodes.net.client.FGameClient.ReconnectState.CONNECTED) {
            match.seatDisconnected(seat);
        }
    }

    /**
     * The rule a refused block's OK breaks, when {@code message} is {@code InputBlock.onOk}'s refusal: Forge's
     * validator's own verdict for this seat's open block ({@code InputBlock.java:103-111}); null for any other message.
     */
    private String blockRefused(final String message) {
        final Object input = myInput();
        if (message == null || !(input instanceof forge.gamemodes.match.input.InputBlock)) { return null; }
        try {
            final var combat = (forge.game.combat.Combat) field(input, forge.gamemodes.match.input.InputBlock.class, "combat");
            final var defender = (forge.game.player.Player) field(input, forge.gamemodes.match.input.InputBlock.class, "defender");
            return combat != null && message.equals(forge.game.combat.CombatUtil.validateBlocks(combat, defender))
                    ? CombatRefusal.ofBlock(combat, defender, message) : null;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] blockRefused: could not read the open block (" + e + "); Forge's message goes out as it is");
            return null;
        }
    }

    /**
     * Forge refused this seat's combat declaration: the seat is told which rule ({@link CombatRefusal}) rather
     * than Forge's explanation, and says it as a mistake.
     */
    void flashRefusal(final String rule) {
        final JsonObject f = notify("flashIncorrectAction");
        f.addProperty("cause", rule);
        frame(f);
    }

    /** Forge turned the seat's act away (a click whose every ability it would refuse): the browser marks it. */
    @Override public void flashIncorrectAction() {
        frame(notify("flashIncorrectAction"));
    }

    /**
     * The costs and rules of the mana ability this seat just chose ({@link PromptFacts#manaOf}'s marks), for the
     * colour question Forge asks next about the same ability: that question (a list of colours, or the
     * two-colour yes/no) carries none of them, and City of Brass's 1 damage belongs on each colour.
     * Taken by the next producing colour question, dropped by any other prompt.
     */
    volatile JsonObject pickedManaMarks;

    /** The card this seat last clicked: the mana source a payment activates without asking which ability. */
    volatile int clickedCard = -1;

    /**
     * The marks for a colour question no pick came before ({@link #pickedManaMarks} is null): inside a
     * payment Forge activates a source's one mana ability without asking (City of Brass paying), so the
     * source is the card just clicked, and its one mana ability is the one asking.
     */
    JsonObject marksOfClicked() {
        final Game game = liveGame();
        if (game == null || clickedCard < 0) { return null; }
        try {
            final forge.game.card.Card host = game.findById(clickedCard);
            if (host == null) { return null; }
            SpellAbility only = null;
            for (final SpellAbility sa : host.getManaAbilities()) {
                if (only != null) { return null; }
                only = sa;
            }
            if (only == null || only.getManaPart() == null) { return null; }
            final JsonObject mana = PromptFacts.manaOf(only, "");
            final JsonObject marks = new JsonObject();
            for (final String k : PromptFacts.MARKS) { if (mana.has(k)) { marks.add(k, mana.get(k)); } }
            return marks.size() == 0 ? null : marks;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] marksOfClicked: could not read card " + clickedCard + " (" + ex + ")");
            return null;
        }
    }

    /** {@link SeatGui#manaFacts} for abilities already in hand: {@code offered.get(i)} is {@code sas.get(i)}'s ref. */
    void manaFactsOf(final List<SpellAbility> sas, final JsonArray offered) {
        final String owed = owedInPayment();
        final forge.game.mana.ManaCostBeingPaid paying = paymentCost();
        final forge.game.player.Player payer = paying == null ? null : paymentPayer();
        for (int i = 0; i < sas.size(); i++) {
            final SpellAbility sa = sas.get(i);
            if (sa == null || !sa.isManaAbility() || sa.getManaPart() == null) { continue; }
            try {
                final JsonObject mana = PromptFacts.manaOf(sa, owed);
                if (paying != null && payer != null && !PromptFacts.paysAny(mana, paying, payer)) { mana.addProperty("paysNothing", true); }
                offered.get(i).getAsJsonObject().add("mana", mana);
            } catch (final RuntimeException ex) {
                System.err.println("[bridge] manaFacts: could not read " + sa + " (" + ex + ")");
            }
        }
    }

    /** The payment {@link #showPromptMessage} last showed, kept until a prompt that is not a payment. */
    private volatile InputPayMana openPayment;

    /** The open payment: the input queue's, or the one last shown while it is unpaid. */
    private InputPayMana payInput() {
        if (myInput() instanceof InputPayMana pay) { return pay; }
        final InputPayMana shown = openPayment;
        return shown != null && !shown.isPaid() ? shown : null;
    }

    /**
     * The mana types the open payment still needs, as letters, the way {@code InputPayMana.activateManaAbility}
     * computes its {@code colorNeeded}: Forge then fills a chosen ability's colour from these without
     * asking (probed: City of Brass, Adarkar Wastes paying {U}). Empty outside a payment, or when only
     * generic mana is left.
     */
    private String owedInPayment() {
        final InputPayMana pay = payInput();
        if (pay == null) { return ""; }
        try {
            final forge.game.mana.ManaCostBeingPaid cost = (forge.game.mana.ManaCostBeingPaid) field(pay, InputPayMana.class, "manaCost");
            final forge.game.player.Player payer = (forge.game.player.Player) field(pay, InputPayMana.class, "player");
            final StringBuilder out = new StringBuilder();
            for (int i = 0; i < forge.card.mana.ManaAtom.MANATYPES.length; i++) {
                if (cost.needsColor(forge.card.mana.ManaAtom.MANATYPES[i], payer.getManaPool())) { out.append(PromptFacts.poolLetter(i)); }
            }
            return out.toString();
        } catch (final ReflectiveOperationException | RuntimeException ex) {
            System.err.println("[bridge] owedInPayment: could not read the payment (" + ex + ")");
            return "";
        }
    }

    /** The open payment's cost, or null outside a payment. */
    private forge.game.mana.ManaCostBeingPaid paymentCost() {
        final InputPayMana pay = payInput();
        if (pay == null) { return null; }
        try {
            return (forge.game.mana.ManaCostBeingPaid) field(pay, InputPayMana.class, "manaCost");
        } catch (final ReflectiveOperationException | RuntimeException ex) {
            return null;
        }
    }

    private forge.game.player.Player paymentPayer() {
        final InputPayMana pay = payInput();
        if (pay == null) { return null; }
        try {
            return (forge.game.player.Player) field(pay, InputPayMana.class, "player");
        } catch (final ReflectiveOperationException | RuntimeException ex) {
            return null;
        }
    }

    /**
     * Switch Forge's phase-pacing sleep for this seat's controller, and say so on the
     * protocol (a {@code pace} line) so a suite and a log can see when it flipped.
     *
     * <p><b>Why this does not go over the network.</b> Every human seat is
     * a real {@link forge.gamemodes.net.client.FGameClient}; {@link #getGameController()}
     * returns that seat's {@code NetGameController}, and calling an {@code IGameController}
     * method on it sends a Netty message to the server rather than mutating anything here.
     * {@code NetGameController.setYieldPref} (forge's {@code net/client/NetGameController.java:191})
     * wraps the call as {@code ProtocolMethod.sendYieldUpdate} with a
     * {@code YieldUpdate.SetYieldPref} envelope and sends it; {@code selectButtonCancel}
     * sends its own message right after, on the SAME channel. Both are {@code void}
     * protocol methods, so neither gets a reply the bridge could wait on (confirmed:
     * {@code IGameController.setYieldPref}/{@code .selectButtonCancel} both return
     * {@code void}, and {@code GameProtocolHandler.channelRead} only replies for a
     * non-void return type). And "same channel" only orders the DECODE: the server's
     * {@code GameServerHandler} is built with {@code runInEdt = false}
     * ({@code net/server/GameServerHandler.java:17}), so {@code GameProtocolHandler
     * .channelRead} dispatches every decoded message via
     * {@code FThreads.invokeInBackgroundThread} ({@code gui/FThreads.java:55-61}), which
     * is a bare {@code new Thread(proc, …).start()} — a fresh, unsynchronized thread per
     * message, not a queue. Two messages decoded in order can still have their handler
     * threads run in either order once dispatched, more often under CPU load.
     * {@code PlayerControllerHuman.setYieldPref} is also a dead end for this
     * pref on its own terms: its body is {@code if (pref != YIELD_AUTO_PASS_NO_ACTIONS ||
     * !parseBoolean(value)) return;} ({@code player/PlayerControllerHuman.java:3904-3910}),
     * so even a same-thread server call would do nothing for
     * {@code YIELD_SKIP_PHASE_DELAY} — the pref only ever takes effect through
     * {@code YieldController.setPref}, reached from {@code applyYieldUpdate}
     * ({@code gamemodes/match/YieldController.java:387-388}), which this bridge's own
     * class comment says is deliberately not forwarded.
     *
     * <p>So instead of sending anything, this writes straight into the SAME live
     * {@code YieldController} the game thread reads ({@code PlayerControllerHuman
     * .java:1690}, via {@code getBoolPref} → {@code getStringPref},
     * {@code YieldController.java:90-96}, both {@code synchronized} on the controller
     * so the write is visible with no extra signal needed) — found the server's real
     * {@code PlayerControllerHuman} the same way {@link #confirmAbility()} does, via
     * {@link #liveSelf}. That write happens-before this method returns, which happens
     * before {@code act()} even sends the click, so there is only one network message
     * left on the wire to race: itself.
     */
    void setPhaseDelayOff(final boolean off) {
        final IGameController c = getGameController();
        if (c == null || phaseDelayOff == off) { return; }
        phaseDelayOff = off;
        final PlayerControllerHuman human = liveHuman();
        if (human != null) {
            human.getYieldController().setPref(FPref.YIELD_SKIP_PHASE_DELAY, String.valueOf(off));
        } else {
            System.err.println("[bridge] setPhaseDelayOff: no live PlayerControllerHuman for seat " + seat + "; pacing exemption NOT applied");
        }
        final JsonObject o = PlayBridge.line("pace");
        o.addProperty("seat", seat);
        o.addProperty("skipPhaseDelay", off);
        o.addProperty("at", System.currentTimeMillis());
        emit(o);
    }
}
