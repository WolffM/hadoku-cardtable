/*
 * hadoku-cardtable: a seat's Forge GUI.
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
import forge.card.MagicColor;
import forge.card.mana.ManaCost;
import forge.deck.CardPool;
import forge.game.Game;
import forge.game.GameEntityView;
import forge.game.GameView;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.ability.effects.ChosenSet;
import forge.game.card.CardFaceView;
import forge.game.card.CardView;
import forge.game.phase.PhaseType;
import forge.game.player.DelayedReveal;
import forge.game.player.IHasIcon;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.spellability.SpellAbilityView;
import forge.game.spellability.TargetChoices;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.match.input.InputPayMana;
import forge.gamemodes.match.YieldUpdate;
import forge.gamemodes.match.Selection;
import forge.gamemodes.net.DeltaPacket;
import forge.gamemodes.net.NetworkGuiGame;
import forge.gamemodes.net.server.DeltaSyncManager;
import forge.interfaces.IGameController;
import forge.item.PaperCard;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.localinstance.skin.FSkinProp;
import forge.player.AutoYieldStore;
import forge.player.PlayerControllerHuman;
import forge.player.PlayerZoneUpdate;
import forge.toolbox.MouseTriggerEvent;
import forge.trackable.TrackableCollection;
import forge.trackable.TrackableObject;
import forge.trackable.TrackableProperty;
import forge.trackable.TrackableTypes;
import forge.util.FSerializableFunction;
import forge.util.ITriggerEvent;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The client-side {@code IGuiGame} of one human seat. Stock
 * {@link NetworkGuiGame} applies each delta to this client's tracker (we call
 * {@code super}); every method a browser needs is re-emitted as a forge-wire frame.
 */
final class SeatGui extends NetworkGuiGame {
    final MatchContext match;
    final int seat;
    private final AtomicInteger calls = new AtomicInteger();
    final Map<String, PlayBridge.PendingAsk> pending = new ConcurrentHashMap<>();
    /**
     * What this seat was LAST TOLD the Game object's {@code Mulligan} property is —
     * real wire traffic or this bridge's own synthetic correction, either one. {@code
     * null} until either has said anything; see {@link #syncMulliganFlag()}.
     */
    volatile Boolean lastToldMulligan;

    /**
     * The ability this seat's controller is choosing a ruled set for, while its
     * {@code chooseEntitiesForEffect} runs ({@link SeatController#chooseEntitiesForEffect}), so the ask
     * can carry the rules its chosen set must meet ({@link #searchRules}). Null otherwise.
     */
    volatile SpellAbility searching;

    /**
     * The die rolls and coin flips this seat's controller was told of ({@link SeatController#notifyOfValue}),
     * each as {message Forge words it as, the frame's key, the fact}, in order: the {@code message} frame that
     * says it carries it ({@link #message}). Forge's own call reaches this seat over its protocol, after the
     * controller's.
     */
    final java.util.Deque<Object[]> told = new java.util.concurrent.ConcurrentLinkedDeque<>();

    /** The first {@link BridgeGui.EffectJournal} entry this seat has not been sent. */
    private long effectsFrom;

    /** The game this seat's last state frame drew, so a {@code setGameView} can tell a new game from one mid-game. */
    private Game drawn;

    /**
     * The damage and deaths since this seat's last state frame, added to {@code payload} as
     * {@code damage}, {@code deaths} and {@code faceDamage} when there are any. A new game's first
     * {@code setGameView} passes {@code false}: it skips past them, since nothing before it is news.
     * Returns the journal's head, which the caller marks as sent ({@code effectsFrom}) only once the
     * frame has gone: a frame that throws on its way leaves its hits for the next one, instead of
     * taking them with it.
     */
    long effectsSince(final JsonObject payload, final boolean send) {
        final BridgeGui.EffectJournal journal = match.effects;
        final long head = journal.head();
        if (send && head > effectsFrom) { journal.since(effectsFrom, payload); }
        return head;
    }

    /**
     * The life each player has committed to an open mana payment that Forge has not taken yet,
     * as this seat was last told it: player id → the payment and its amount.
     *
     * <p>A Phyrexian shard paid with life ({@code InputPayManaOfCostPayment.onPlayerSelected})
     * only adds 2 to the input's {@code phyLifeToLose}; {@code done()} pays all of it once the
     * whole cost is paid, and a cancelled payment pays none. So while a payment is open the
     * life total still reads the old value, and this is what the board subtracts from it.
     *
     * <p>Held past the payment's end when the payment completed: {@code done()} runs on the
     * game thread while this seat may still be handed packets built before it, and dropping
     * the amount then would draw the old total again for a frame. It is dropped with the
     * packet that carries the player's new {@code Life}, so the two land together. A
     * cancelled payment (unpaid, and finished or no longer its player's open input) drops it at
     * once: Forge took nothing.
     *
     * <p>Read off the payment itself once it is known, not off the input queue: Auto pays
     * through {@code InputPayMana.runAsAi}, which swaps the player's controller for an AI one
     * while it taps, so for those frames the player has no human queue to look in.
     */
    private final Map<Integer, Object[]> lifeHeld = new HashMap<>();
    /**
     * What this seat was last told {@link #lifePaying} is, so a press tells it only on a change, and
     * what a frame carries again when the read throws.
     */
    private JsonArray lifeTold = new JsonArray();

    /**
     * {@code [playerId, life]} for every player paying a cost with life right now, as of a frame
     * carrying {@code packet}'s objects ({@code null} for no packet); see {@link #lifeHeld}.
     */
    synchronized JsonArray lifePaying(final DeltaPacket packet) {
        if ("life-throw".equals(PlayBridge.FAULT)) {
            throw new IllegalStateException("cardtable.fault=life-throw: a test-only failure reading the life being paid");
        }
        final Game game = liveGame();
        final JsonArray out = new JsonArray();
        if (game == null) { lifeHeld.clear(); return out; }
        for (final forge.game.player.Player p : game.getPlayers()) {
            // Read once: the game thread swaps in an AI controller while it prices the highlight
            // (AvailableActions.canAfford), so a second read can find it gone mid-check.
            final PlayerControllerHuman hc = p.getController() instanceof PlayerControllerHuman c ? c : null;
            final boolean human = hc != null;
            final Object open = human ? hc.getInputQueue().getInput() : null;
            final Object[] held = lifeHeld.get(p.getId());
            final InputPayMana pay = open instanceof InputPayMana o && !o.isPaid() ? o : held == null ? null : (InputPayMana) held[0];
            if (pay == null) { continue; }
            try {
                if (pay.isPaid()) {
                    if (carriesLife(packet, p.getId())) { lifeHeld.remove(p.getId()); }
                } else if ((Boolean) field(pay, forge.gamemodes.match.input.InputBase.class, "finished") || (human && open != pay)) {
                    lifeHeld.remove(p.getId());
                } else {
                    final int life = (Integer) field(pay, InputPayMana.class, "phyLifeToLose");
                    if (life > 0) { lifeHeld.put(p.getId(), new Object[] { pay, life }); } else { lifeHeld.remove(p.getId()); }
                }
            } catch (final ReflectiveOperationException | RuntimeException e) {
                System.err.println("[bridge] lifePaying: could not read the open payment (" + e + ")");
                lifeHeld.remove(p.getId());
            }
            final Object[] now = lifeHeld.get(p.getId());
            if (now != null) {
                final JsonArray pair = new JsonArray();
                pair.add(p.getId());
                pair.add((Integer) now[1]);
                out.add(pair);
            }
        }
        return out;
    }

    /** Whether {@code packet} carries player {@code id}'s {@code Life}; a full view always does. */
    private static boolean carriesLife(final DeltaPacket packet, final int id) {
        if (packet == null) { return false; }
        final int key = DeltaPacket.makeDeltaKey(DeltaPacket.TYPE_PLAYER_VIEW, id);
        for (final Map<Integer, Map<TrackableProperty, Object>> objects : List.of(packet.getNewObjects(), packet.getObjectDeltas())) {
            final Map<TrackableProperty, Object> props = objects.get(key);
            if (props != null && props.containsKey(TrackableProperty.Life)) { return true; }
        }
        return false;
    }

    /**
     * Send a state frame with {@link #lifePaying} added to its payload, and remember it as told.
     * Under this seat's lock, so a press told from another seat's thread
     * ({@link #tellLifePaying}) can never overtake a frame that carries an older amount.
     *
     * <p>The read walks every player's controller while the game thread swaps them, and Forge's own
     * {@code Player.getController} can throw mid-swap (it checks {@code controlledBy} is not empty,
     * then reads its last entry). Then the frame carries what was last told: losing the frame lost
     * the packet and its hits, and Forge resynced the seat with a view that carries none.
     */
    synchronized void sendState(final JsonObject frame, final JsonObject payload, final DeltaPacket packet) {
        final JsonArray read = BoardFacts.orNull("lifePaying", () -> lifePaying(packet));
        final JsonArray paying = read != null ? read : lifeTold.deepCopy();
        payload.add("lifePaying", paying);
        lifeTold = paying;
        frame.add("payload", payload);
        frame(frame);
    }

    /**
     * Tell this seat a change to {@link #lifePaying} that no state frame carries: a press of
     * a payment's life button changes nothing on the view, so it is said in an empty packet's
     * frame, as {@link BoardFacts#broadcastIfWaiting} says waiting triggers.
     */
    synchronized void tellLifePaying() {
        final JsonArray now = BoardFacts.orNull("lifePaying", () -> lifePaying(null));
        if (now == null || now.equals(lifeTold)) { return; }
        final JsonObject payload = new JsonObject();
        payload.add("packet", BoardFacts.packetJson(liveGame(), new DeltaPacket(-1L, null, null, 0, null)));
        BoardFacts.addStackFacts(liveGame(), payload);
        sendState(notify("applyDelta"), payload, null);
    }

    /**
     * Whether Forge's phase-pacing sleep is OFF for this seat, which is
     * true from an End Turn click until the yield it started is over, and never else.
     *
     * <p>{@code PlayerControllerHuman.chooseSpellAbilityToPlay} sleeps
     * {@code FControlGamePlayback.phasesDelay} (about 205 ms) at every phase an
     * auto-passing player is "not set up to skip", unless {@code YIELD_SKIP_PHASE_DELAY}
     * is true ({@code PlayerControllerHuman.java:1685-1691}). The only auto-pass this
     * bridge ever starts is End Turn ({@code InputPassPriority.onCancel} →
     * {@code autoPassUntilEndOfTurn}); every other pass is a click our own server makes
     * on a live prompt and sleeps in nobody's code. So the sleep only ever shows after
     * an End Turn, and the operator's ruling — *"only when 'end turn' is clicked"* —
     * is exactly "off while the yield runs, back on after".
     *
     * <p>The preference lives in the SERVER's {@code YieldController} (each match is its
     * own JVM, and each seat has its own controller). It used to reach there as a
     * {@code SetYieldPref} envelope sent over this seat's network channel, on the
     * belief that one channel meant Forge would apply it before reading the click
     * (ledger Y26 — wrong, see {@link #setPhaseDelayOff}: both are void protocol
     * methods, and the server races them). {@link #setPhaseDelayOff} now writes the
     * override directly into the live {@code YieldController} the game thread itself
     * reads, synchronously on this call, before the click is even sent.
     */
    private volatile boolean phaseDelayOff;
    /** Button 2 as Forge last labelled it, to know that a cancel click IS an End Turn. */
    private volatile String lastLabel2 = "";
    private volatile boolean lastEnable2;
    /** Whether this seat's last bar was its composed wait's, not an input's: a Cancel under it can only be the yield's. */
    private volatile boolean waitBar;
    /** Forge's own label of the End Turn button ({@code InputPassPriority}, {@code lblEndTurn}). */
    private static final String END_TURN_LABEL = "End Turn";

    /**
     * This seat's client-side "event dispatch thread": one thread, so the seat's
     * protocol calls run in the order Forge sent them, exactly as the stock client's
     * EDT would run them — but a thread of its own. See {@link BridgeGui}.
     */
    final ExecutorService ui;
    volatile Thread uiThread;

    SeatGui(final MatchContext match, final int seat) {
        this.match = match;
        this.seat = seat;
        this.effectsFrom = match.effects.head();
        this.ui = Executors.newSingleThreadExecutor(r -> {
            final Thread t = new Thread(r, "seat-" + seat + "-ui-" + match.matchId);
            t.setDaemon(true);
            uiThread = t;
            return t;
        });
    }

    void emit(final JsonObject line) {
        match.emit(line);
    }

    /** This seat's match's live {@code Game}: {@link MatchContext#liveGame()}. */
    Game liveGame() {
        return match.liveGame();
    }

    void frame(final JsonObject frame) {
        final JsonObject o = PlayBridge.line("frame");
        o.addProperty("seat", seat);
        o.add("frame", frame);
        // The input this frame was shown for: what an act made on it names (MatchContext#actInputs). A
        // composed wait's frames were shown for none, whatever input is live as it is composed.
        final SeatController own = match.seatControllers.get(seat);
        final boolean waits = composingWait && Thread.currentThread() == uiThread;
        final int input = own == null || waits ? 0 : match.inputId(own.openInput());
        if (input > 0) { o.addProperty("input", input); }
        emit(o);
    }

    static JsonObject notify(final String method) {
        final JsonObject f = new JsonObject();
        f.addProperty("kind", "notify");
        f.addProperty("method", method);
        return f;
    }

    PlayBridge.PendingAsk open(final String method, final JsonObject frame) {
        final String callId = "s" + seat + "-" + calls.incrementAndGet();
        final PlayBridge.PendingAsk ask = new PlayBridge.PendingAsk(callId, method);
        frame.addProperty("kind", "ask");
        frame.addProperty("callId", callId);
        frame.addProperty("method", method);
        // The ask goes whether or not its source can be read: one that never went parks Forge for good.
        final JsonObject source = BoardFacts.orNull("askSource", this::askSource);
        if (source != null) { frame.add("source", source); }
        pending.put(callId, ask);
        BoardFacts.broadcastIfWaiting(match);
        return ask;
    }

    /**
     * The card this ask is raised on behalf of, with Forge's own text for the effect —
     * {@code {card, text}} on every ask ({@code refs.ts}'s {@code AskSourceSchema}), or null.
     *
     * <p>Forge's GUI calls drop the ability: {@code PlayerControllerHuman.chooseSomeType(kind, sa, …)}
     * asks {@code getGui().one(message, types)} with no {@code sa}, so a Cavern of Souls'
     * creature type arrives as a bare list. What the game is doing while the ask is open says
     * whose it is, read the way the rest of this bridge reads the live game: its thread is parked
     * on this ask, so nothing here moves under the read.
     * <ol>
     * <li>a replacement effect running ({@code ReplacementHandler.hasRun}, set around
     *     {@code executeReplacement}): an "As … enters" choice, asked while the card is still in
     *     the zone it is leaving. Its text is the effect's own description.</li>
     * <li>the stack item resolving ({@code MagicStack.isResolving}; the item stays on top until it
     *     has resolved): its stack description ({@link BoardFacts#stackText}).</li>
     * </ol>
     * A replacement wins: it is the innermost thing happening (a spell resolving puts a Cavern
     * onto the battlefield; the question is Cavern's). Null when neither applies, or when this
     * seat may not see the card.
     */
    private JsonObject askSource() {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        if (mine == null) { return null; }
        forge.game.card.Card card = null;
        String text = null;
        try {
            @SuppressWarnings("unchecked")
            final Set<forge.game.replacement.ReplacementEffect> running = new java.util.HashSet<>(
                    (Set<forge.game.replacement.ReplacementEffect>) field(game.getReplacementHandler(), forge.game.replacement.ReplacementHandler.class, "hasRun"));
            for (final forge.game.replacement.ReplacementEffect re : running) {
                if (re.getHostCard() == null) { continue; }
                card = re.getHostCard();
                text = re.getDescription();
                if (card.getController() == mine) { break; }
            }
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] askSource: could not read the running replacements (" + e + ")");
        }
        if (card == null && game.getStack().isResolving() && !game.getStack().isEmpty()) {
            final SpellAbilityStackInstance top = game.getStack().peek();
            card = top.getSourceCard();
            text = BoardFacts.stackText(top);
        }
        if (card == null || card.isFaceDown() || !card.getView().canBeShownTo(mine.getView())) { return null; }
        final JsonObject o = new JsonObject();
        o.add("card", BridgeJson.ref("card", card.getId()));
        o.addProperty("text", BridgeJson.str(text));
        return o;
    }

    /**
     * Send the ask and park this thread until the browser answers. Returns
     * {@link PlayBridge#ABORTED} if it never will. Forge's own reply wait is untimed
     * ({@code ReplyPool.java:29-37}); the timeout lives on the Node side and
     * arrives here as an {@code abort}.
     */
    JsonElement await(final PlayBridge.PendingAsk ask, final JsonObject frame) {
        ask.frame = frame;
        // An ask can be the very next thing after an input that cleared the flag (the
        // mulligan's bottom pick, then the order of the cards it bottoms): the client reads
        // the flag to decide what it is choosing, so it must be current before the ask lands.
        syncMulliganFlag();
        frame(frame);
        try {
            return ask.answer.get();
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
            return PlayBridge.ABORTED;
        } catch (final java.util.concurrent.ExecutionException e) {
            return PlayBridge.ABORTED;
        } finally {
            pending.remove(ask.callId);
        }
    }

    /**
     * Send every ask this seat is still parked on again, each with its original callId,
     * then a {@code resent} line naming them. The server asks for this when an act it sent
     * got nothing at all back: an ask frame lost on the way leaves Forge waiting on a
     * question nobody was shown. The server drops a callId it already has.
     */
    void resendPending() {
        final JsonArray callIds = new JsonArray();
        for (final PlayBridge.PendingAsk ask : pending.values()) {
            final JsonObject f = ask.frame;
            if (f == null) { continue; }
            frame(f);
            callIds.add(ask.callId);
        }
        final JsonObject o = PlayBridge.line("resent");
        o.addProperty("seat", seat);
        o.add("callIds", callIds);
        emit(o);
    }

    void resolve(final String callId, final JsonElement result) {
        final PlayBridge.PendingAsk ask = pending.get(callId);
        if (ask == null) {
            final JsonObject o = PlayBridge.line("stale");
            o.addProperty("seat", seat);
            o.addProperty("callId", callId);
            emit(o);
            return;
        }
        ask.answer.complete(result);
    }

    Object lookup(final PlayBridge.PendingAsk ask, final JsonElement refJson) {
        if (refJson == null || refJson.isJsonNull()) { return null; }
        final JsonObject r = refJson.getAsJsonObject();
        return ask.byKey.get(r.get("kind").getAsString() + ":" + r.get("id").getAsInt());
    }

    static String refKey(final Object o) {
        final JsonObject r = BridgeJson.refOf(o);
        return r == null ? null : r.get("kind").getAsString() + ":" + r.get("id").getAsInt();
    }

    void offer(final PlayBridge.PendingAsk ask, final Iterable<?> items) {
        if (items == null) { return; }
        for (final Object o : items) {
            final String k = refKey(o);
            if (k != null) { ask.byKey.put(k, o); }
        }
    }

    // ---------------------------------------------------------- Tier C

    @Override
    public void setGameView(final GameView gameView, final long sequenceNumber) {
        // Before anything else: see `maybeEmitGameOverFirst`'s doc.
        BoardFacts.guarded("gameover", match::maybeEmitGameOverFirst);
        super.setGameView(gameView, sequenceNumber);
        final GameView view = getGameView();
        if (view == null) { return; }
        // A fresh DeltaSyncManager's first walk puts every object in newObjects,
        // flattened by the same toNetworkValue the delta stream uses — so the full
        // state and a delta share one encoding, which is what tier-c.ts assumes.
        final DeltaPacket full = new DeltaSyncManager().collectDeltas(view);
        // Seed what this seat has been told, if the opening walk happens to carry
        // it — it never will in practice (Mulligan is not yet true when a match
        // opens), but this is the one other place `applyDelta` carries state, and
        // `syncMulliganFlag` is keyed on knowing what was ALREADY said.
        final Boolean seeded = mulliganIn(full.getNewObjects());
        if (seeded != null) { lastToldMulligan = seeded; }
        final JsonObject f = notify("setGameView");
        final JsonObject payload = new JsonObject();
        payload.add("gameView", BoardFacts.objectTable(liveGame(), full.getNewObjects()));
        payload.addProperty("sequenceNumber", sequenceNumber);
        BoardFacts.addStackFacts(liveGame(), payload);
        // Forge sends a whole view mid-game too, and the damage it shows may have come in no delta
        // before it: the hits ride it, or the life drops with no attacker drawn charging.
        final Game game = liveGame();
        final long effects = effectsSince(payload, game != null && game == drawn);
        sendState(f, payload, full);
        effectsFrom = effects;
        drawn = game;
    }

    @Override
    public void openView(final TrackableCollection<PlayerView> myPlayers) {
        final JsonObject f = notify("openView");
        final JsonObject payload = new JsonObject();
        final JsonArray ids = new JsonArray();
        for (final PlayerView p : myPlayers) { ids.add(p.getId()); }
        payload.add("myPlayers", ids);
        f.add("payload", payload);
        frame(f);
    }

    @Override
    public void applyDelta(final DeltaPacket packet) {
        if ("slow-view".equals(PlayBridge.FAULT) && packet != null && !packet.getNewObjects().isEmpty()) {
            try {
                Thread.sleep(400);
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        // Before anything else: see `maybeEmitGameOverFirst`'s doc.
        BoardFacts.guarded("gameover", match::maybeEmitGameOverFirst);
        // A REAL packet that happens to carry Mulligan (every normal input syncs
        // fine; only InputLondonMulligan's two no-sync calls do not, see
        // `syncMulliganFlag`) is what this seat was just told — record it so a
        // later `syncMulliganFlag` call does not send a redundant correction for
        // a value the wire already carried.
        if (packet != null) {
            Boolean told = mulliganIn(packet.getObjectDeltas());
            if (told == null) { told = mulliganIn(packet.getNewObjects()); }
            if (told != null) { lastToldMulligan = told; }
        }
        if (packet != null && (!packet.getNewObjects().isEmpty() || !packet.getObjectDeltas().isEmpty())) {
            final JsonObject f = notify("applyDelta");
            final JsonObject payload = new JsonObject();
            payload.add("packet", BoardFacts.packetJson(liveGame(), packet));
            BoardFacts.addStackFacts(liveGame(), payload);
            final Game game = liveGame();
            final long effects = effectsSince(payload, true);
            sendState(f, payload, packet);
            effectsFrom = effects;
            drawn = game;
        }
        if ("slow-apply".equals(PlayBridge.FAULT) && packet != null && !packet.getNewObjects().isEmpty()) {
            try {
                Thread.sleep(2_000);
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        super.applyDelta(packet);
        // And also here: an ordinary applyDelta is every bit as good a moment as a
        // prompt or a button to notice the live flag moved without the wire saying
        // so — the operator's report was that a stale hand stayed clickable-less
        // through several of exactly these.
        syncMulliganFlag();
    }

    /**
     * This seat's Game object's {@code Mulligan} property, read directly off the
     * SERVER'S live {@code Game} — not off anything this class receives over the
     * wire.
     *
     * <h4>Why this exists: Forge's own protocol never syncs it here</h4>
     *
     * {@code InputLondonMulligan.showMessage()} sets it correctly
     * (forge-game's {@code GameView.updateIsMulligan}, called from
     * {@code InputLondonMulligan.java:60} and cleared at {@code :105}) and then
     * makes exactly two {@code IGuiGame} calls — {@code updateButtons} and
     * {@code showMessage(String)}, which always passes {@code card = null}
     * ({@code InputBase.java:120-121}). Forge's server-side proxy,
     * {@code RemoteClientGuiGame}, only walks the trackable graph
     * ({@code syncAndSend}, which is what puts a property on a
     * {@code DeltaPacket}) for {@code showPromptMessage} when {@code card != null}
     * — its own comment says why: {@code card == null} is also the auto-pass
     * timer's path, which fires while the game thread is live, and walking the
     * graph there would race it ({@code RemoteClientGuiGame.java:330-337}).
     * {@code updateButtons} never syncs at all ({@code :346-348}). So the property
     * Forge just set is correct on the server and never reaches a
     * {@code DeltaPacket} for the life of this input — confirmed empirically, not
     * just read: {@code mulligan.jvm.test.ts} measured zero further wire frames
     * for 3 s after reaching the London step. Full citations and the raw dump are
     * in {@code docs/planning/wave30-evidence/B-item1-mulligan-root-cause.md}.
     *
     * <h4>Why a direct read is safe here, once — not a graph walk</h4>
     *
     * This is called from {@link #showPromptMessage} and {@link #updateButtons},
     * both invoked on THIS seat's own client channel thread in response to a
     * network message Forge's game thread sent as the very last synchronous act of
     * {@code InputSyncronizedBase.showAndWait()} before it parks on
     * {@code awaitLatchRelease()} — {@code InputQueue.setInput} →
     * {@code updateObservers} → {@code showMessageInitial} → {@code showMessage},
     * all synchronous, all ahead of the latch. By the time this runs, the thread
     * that wrote the property is blocked on the input, not mutating the game. This
     * is ONE property read ({@code TrackableObject.get}, a map lookup), not the
     * graph walk {@code RemoteClientGuiGame} itself avoids racing — a fundamentally
     * cheaper and narrower operation. It is also called from {@link #applyDelta},
     * where the same reasoning does not strictly apply (a real delta can arrive
     * between unrelated game-thread activity) but the read is still just as safe:
     * a boolean field, not a graph. The one theoretical window — this seat's
     * network thread outracing the game thread's own synchronous write — is caught
     * by the very next call of any of these three, every one of which fires again
     * before a browser could possibly need the value (every card click during this
     * input re-invokes {@code showMessage()}).
     */
    private Boolean liveMulliganFlag() {
        final Game game = liveGame();
        if (game == null) { return null; }
        final GameView live = game.getView();
        return live == null ? null : live.isMulligan();
    }

    /**
     * Compare the server's live {@link #liveMulliganFlag()} against
     * {@link #lastToldMulligan} and, on a real change, emit a synthetic
     * {@code applyDelta} carrying ONLY that property — in exactly the encoding
     * {@link BoardFacts#packetJson} already produces for a real one, so nothing downstream
     * (this lane's {@code visibility.ts}, or a client's fold) can tell it from one
     * Forge sent. Emits in BOTH directions: the true→false transition
     * ({@code InputLondonMulligan.done()}, after the step is answered) is just as
     * unsynced as true→false's opposite, for the same reason — without this, a
     * seat that once saw {@code Mulligan: true} would fold it forever.
     */
    private void syncMulliganFlag() {
        // Called ahead of a prompt, a bar, an ask and a delta: none of them waits on it.
        BoardFacts.guarded("syncMulliganFlag", this::syncMulliganFlagNow);
    }

    private void syncMulliganFlagNow() {
        final Boolean live = liveMulliganFlag();
        if (live == null) { return; }
        final Boolean last = lastToldMulligan;
        if (last != null && last.booleanValue() == live.booleanValue()) { return; }
        emitSyntheticMulliganDelta(live);
    }

    /**
     * Build and send the one-property synthetic delta {@link #syncMulliganFlag}
     * decided is needed, and apply it to this client's own local mirror exactly as
     * a real one would be ({@code super.applyDelta}, not {@code this.applyDelta} —
     * calling back through the override would re-run {@link #syncMulliganFlag}
     * pointlessly, since {@link #lastToldMulligan} is set here directly instead).
     */
    private void emitSyntheticMulliganDelta(final boolean value) {
        final GameView localView = getGameView();
        // No local Game object yet (before the first setGameView/openView) — there
        // is nothing to key the delta off and nothing downstream to receive it.
        if (localView == null) { return; }
        final Map<TrackableProperty, Object> props = new HashMap<>();
        props.put(TrackableProperty.Mulligan, value);
        final Map<Integer, Map<TrackableProperty, Object>> objectDeltas = new HashMap<>();
        objectDeltas.put(DeltaPacket.makeDeltaKey(DeltaPacket.TYPE_GAME_VIEW, localView.getId()), props);
        final DeltaPacket synthetic = new DeltaPacket(-1L, objectDeltas, null, 0, null);
        final JsonObject f = notify("applyDelta");
        final JsonObject payload = new JsonObject();
        payload.add("packet", BoardFacts.packetJson(liveGame(), synthetic));
        BoardFacts.addStackFacts(liveGame(), payload);
        sendState(f, payload, synthetic);
        super.applyDelta(synthetic);
        lastToldMulligan = value;
    }

    /** The Game object's {@code Mulligan} property in a raw (pre-JSON) delta map, if present. */
    static Boolean mulliganIn(final Map<Integer, Map<TrackableProperty, Object>> objects) {
        for (final Map.Entry<Integer, Map<TrackableProperty, Object>> e : objects.entrySet()) {
            if (DeltaPacket.getTypeFromDeltaKey(e.getKey()) != DeltaPacket.TYPE_GAME_VIEW) { continue; }
            final Object v = e.getValue().get(TrackableProperty.Mulligan);
            if (v instanceof Boolean b) { return b; }
        }
        return null;
    }

    // ------------------------------------------------ Tier A/B notifies

    @Override public void message(final String message, final String title) {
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

    @Override public void afterGameEnd() { frame(notify("afterGameEnd")); }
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
    /** True while this seat composes its wait (on its {@link #ui} thread), whose own prompt and bar are not an input's. */
    private volatile boolean composingWait;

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
        f.addProperty("message", BridgeJson.str(message));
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
        f.add("card", BridgeJson.refOrNull(card != null ? card : decoration("confirmCard", this::confirmCard)));
        // What the bridge adds to Forge's prompt is reads of Forge's own objects, and one that throws
        // is left off: the prompt itself always goes out. An optional replacement's confirm (a dredge)
        // threw from `promptParts`, whose ability has no activating player yet, and the seat was never
        // sent its question (the operator, 2026-10-23: "why isn't it showing the dredge card and
        // telling me the effect?").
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
    private static <T> T decoration(final String name, final java.util.function.Supplier<T> read) {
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
     * ({@link #sacrificeAsked}) {@code sacrifice} carries the cards it may sacrifice and how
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
                if (leavesBattlefield(sa)) {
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
            if (input instanceof forge.gamemodes.match.input.InputSelectEntitiesFromList<?> list && sacrificeAsked(game, mine, sa)) {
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
     * Whether the open selection for {@code sa} asks this seat what to sacrifice: a sacrifice
     * cost of a spell it casts or an ability it activates, or a sacrifice effect it must obey
     * (an edict, "each player sacrifices a creature").
     *
     * <p>A cost: Forge pushes every cost part it decides onto {@code game.costPaymentStack} for
     * as long as that part is being decided — a sacrifice or discard chosen before the targets
     * ({@code CostPayment.chooseObjectsBeforeTargets}, {@code CostPayment.java:157-178}) and
     * every part paid after them ({@code CostPayment.payCost}, {@code :209-240}) — and a cast
     * or activation goes through both ({@code PlaySpellAbility.java:678}, {@code :685}). A cost asked while an effect resolves (an "unless"
     * cost, {@code payCostDuringAbilityResolve}) visits its parts without it, and its input
     * carries the effect's own ability, so it is never reported. A trigger's cost is left out:
     * declining it is the player's choice. A sacrifice of the source itself is a confirm, not a
     * selection.
     *
     * <p>An effect: {@code SacrificeEffect} asks through {@code choosePermanentsToSacrifice}
     * ({@code SacrificeEffect.java:124-148} → {@code PlayerControllerHuman.choosePermanentsTo}),
     * whose input carries the effect's ability; its {@code Destroy$} form destroys instead and
     * is left out.
     */
    private static boolean sacrificeAsked(final Game game, final forge.game.player.Player mine, final SpellAbility sa) {
        final forge.game.zone.CostPaymentStack.Entry top = game.costPaymentStack.peek();
        if (top != null && top.payment().getAbility() == sa) {
            return top.cost() instanceof forge.game.cost.CostSacrifice sacrifice && !sacrifice.payCostFromSource()
                    && !sa.isTrigger() && sa.getActivatingPlayer() == mine;
        }
        return sa.getApi() == forge.game.ability.ApiType.Sacrifice && !sa.hasParam("Destroy");
    }

    /**
     * Whether answering the open TARGET choice with one of its offered cards, as it now
     * stands, would send that card to a graveyard or exile: the class, from the ability's own API
     * and params, never a card name (a replacement effect — regeneration, "can't be destroyed" —
     * could still stop it; this reads intent, the same as the legend rule and a sacrifice choice
     * do). {@code Destroy} ({@code DestroyEffect}) always does. {@code ChangeZone}
     * ({@code ChangeZoneEffect}) covers far more than this — bounce to hand, library, a swap — so
     * only its own {@code Destination} of {@code Graveyard} or {@code Exile} counts. Every other
     * targeted API (a counter, a tap, a pump, a bounce) leaves the card on the battlefield and is
     * not this.
     */
    private static boolean leavesBattlefield(final SpellAbility sa) {
        if (sa == null) { return false; }
        final forge.game.ability.ApiType api = sa.getApi();
        if (api == forge.game.ability.ApiType.Destroy) { return true; }
        if (api == forge.game.ability.ApiType.ChangeZone) {
            final String destination = sa.getParam("Destination");
            return "Graveyard".equals(destination) || "Exile".equals(destination);
        }
        return false;
    }

    /**
     * The last prompt {@link #promptParts} split, and its split. Forge re-shows a payment after
     * its input has left the queue's top (qt-prompt-parts, run 39845586028: Thrill of
     * Possibility's {1}{R} twice, the second with no input to read); the same words are the
     * same prompt, split the same way.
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
     * as the question (the operator, on Bone Shards' sacrifice: "Destroy target creature or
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
        for (final String said : abilityTexts(sa)) {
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

    /** Every text an input writes for its ability, as {@link #promptParts} looks for it. */
    private static java.util.List<String> abilityTexts(final SpellAbility sa) {
        final java.util.List<String> raw = new java.util.ArrayList<>();
        // Each read alone: an ability Forge cannot describe yet (an optional replacement's, no
        // activating player) throws from `getStackDescription`, and the others still match.
        for (final java.util.function.Supplier<String> read : java.util.List.<java.util.function.Supplier<String>>of(
                sa::toString, () -> sa.getRootAbility().toString(), sa::getStackDescription,
                () -> sa.getPayCosts() == null ? null : sa.getPayCosts().toString())) {
            raw.add(decoration("abilityTexts", read));
        }
        final java.util.List<String> texts = new java.util.ArrayList<>();
        for (final String r : raw) {
            if (r == null) { continue; }
            // `InputSelectTargets` and `InputPayManaOfCostPayment` rewrite these in the whole string.
            final String t = withCardName(r.replace("(Targeting ERROR)", ""), sa.getHostCard());
            for (final String s : new String[] { r, t }) {
                if (s.strip().length() > 1 && !texts.contains(s)) { texts.add(s); }
            }
        }
        return texts;
    }

    /** The letter of the pool's {@code i}th mana type in {@code ManaAtom.MANATYPES}' order: Forge's own short name, {@code C} for colourless. */
    private static String poolLetter(final int i) { return forge.card.MagicColor.toShortString(forge.card.mana.ManaAtom.MANATYPES[i]); }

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
     * The colours in this seat's floating pool a press would pay part of the open payment with,
     * else null: whenever a payment is open, however many ways the pool pays it. The operator,
     * 2026-10-22: *"i had BBB in the pool. all i could do was click auto to make payment. i
     * should have been able to click on my black mana to pay for the spell there."* A press is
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
                if (pool.getAmountOfColor(type) > 0 && cost.isAnyPartPayableWith(type, pool)) { out.add(poolLetter(i)); }
            }
            return out.isEmpty() ? null : out;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] poolPays: could not read the open payment (" + e + "); the pool is not offered");
            return null;
        }
    }

    /**
     * The pool pays the open payment more than one way, so spending it is the player's and the
     * server never auto-pays over it. The operator, 2026-10-21: *"if there is more mana in the
     * pool than is needed, we should require the player to click on the mana symbols in their
     * pool to pay for the spell rather than auto-pay"*.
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
            spendPool(cost, left, new int[left.length], pool, ends, new int[] { 0 }, new java.util.HashSet<>());
            return ends.size() >= 2;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] poolHasChoice: could not read the open payment (" + e + "); no choice is reported");
            return false;
        }
    }

    /** {@link #poolHasChoice}'s walk: every way to spend {@code left} on {@code cost}, keeping the sets that spend the most. */
    private static void spendPool(final forge.game.mana.ManaCostBeingPaid cost, final int[] left, final int[] used, final forge.game.mana.ManaPool pool,
                                  final java.util.Set<String> ends, final int[] most, final java.util.Set<String> seen) {
        if (!seen.add(java.util.Arrays.toString(used))) { return; }
        boolean spent = false;
        for (int i = 0; i < left.length; i++) {
            if (left[i] == 0) { continue; }
            final forge.game.mana.ManaCostBeingPaid next = new forge.game.mana.ManaCostBeingPaid(cost);
            if (!next.ai_payMana(poolLetter(i), pool)) { continue; }
            spent = true;
            left[i]--;
            used[i]++;
            spendPool(next, left, used, pool, ends, most, seen);
            left[i]++;
            used[i]--;
        }
        if (spent) { return; }
        int n = 0;
        for (final int u : used) { n += u; }
        if (n > most[0]) { most[0] = n; ends.clear(); }
        if (n == most[0]) { ends.add(java.util.Arrays.toString(used)); }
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
            if (field(input, c, "sa") != null || !producing((String) field(input, c, "message"))) { return null; }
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
     * wrapper's {@code yieldKey()}. {@link #act} stores a decision under it.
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

    /** This seat's open input, which the game thread is parked on; null when it has none or is not human. */
    private Object myInput() {
        final PlayerControllerHuman human = liveHuman();
        return human == null ? null : human.getInputQueue().getInput();
    }

    /** This seat's live human controller ({@link MatchContext#humanOf}), or null when the game or the seat is not readable. */
    private PlayerControllerHuman liveHuman() {
        return match.humanOf(liveSelf(liveGame()));
    }

    /** This seat's own live {@code Player}, or null when the game or the seat is not readable. */
    private forge.game.player.Player liveSelf(final Game game) {
        if (game == null) { return null; }
        final PlayerView me = getCurrentPlayer();
        if (me == null) { return null; }
        for (final forge.game.player.Player p : game.getPlayers()) {
            if (p.getId() == me.getId()) { return p; }
        }
        return null;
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
        final String refusal = enable1 ? buttonOneRefusal() : null;
        if (refusal != null) { f.addProperty("refusal1", refusal); }
        final int lost = manaLostAtStepEnd(liveSelf(liveGame()));
        if (lost > 0) { f.addProperty("manaLost", lost); }
        frame(f);
    }

    /**
     * How much of {@code p}'s floating mana the end of the current step would take: what
     * {@code ManaPool.clearPool(true)} would remove now, read without running it. Forge's own
     * {@code ManaPool.willManaBeLostAtEndOfPhase} (what its pass prompt asks) still has a
     * {@code TODO isPersistentMana} and so says "lost" of mana that stays, so this follows
     * {@code clearPool} instead: no loss under a {@code LoseMana} replacement (Upwelling skips it,
     * Kruphix turns it colourless), none of a colour a {@code UnspentMana} static keeps (Omnath,
     * Locus of Mana's green), and none of a mana that is persistent ("until end of turn, you
     * don't lose this mana", outside cleanup) or combat mana (until end of combat).
     * {@code docs/FORGE_ANALYSIS.md} has the file and lines.
     */
    private static int manaLostAtStepEnd(final forge.game.player.Player p) {
        try {
            return manaLostNow(p);
        } catch (final RuntimeException e) {
            System.err.println("[bridge] manaLost: could not read the pool (" + e + "); the bar goes without it");
            return 0;
        }
    }

    private static int manaLostNow(final forge.game.player.Player p) {
        if (p == null) { return 0; }
        final forge.game.mana.ManaPool pool = p.getManaPool();
        if (pool.isEmpty()) { return 0; }
        final Game game = p.getGame();
        final java.util.Map<forge.game.ability.AbilityKey, Object> runParams = forge.game.ability.AbilityKey.mapFromAffected(p);
        if (!game.getReplacementHandler().getReplacementList(forge.game.replacement.ReplacementType.LoseMana, runParams, forge.game.replacement.ReplacementLayer.Other).isEmpty()) { return 0; }
        final java.util.Collection<Byte> kept = forge.game.staticability.StaticAbilityUnspentMana.getManaToKeep(p);
        final forge.game.phase.PhaseHandler phase = game.getPhaseHandler();
        final boolean cleanup = phase.is(forge.game.phase.PhaseType.CLEANUP);
        int lost = 0;
        for (final forge.game.mana.Mana mana : pool) {
            if (kept.contains(mana.getColor())) { continue; }
            if (!cleanup && mana.isPersistentMana()) { continue; }
            if (!cleanup && mana.isCombatMana() && !phase.is(forge.game.phase.PhaseType.COMBAT_END)) { continue; }
            lost++;
        }
        return lost;
    }

    /**
     * Why Forge would refuse this seat's button one if it were pressed now, in Forge's own words;
     * null when it would take it.
     *
     * {@code InputBlock} enables its OK whatever the blocks are ({@code InputBlock.java:77}) and
     * only checks them once it is pressed: {@code onOk} runs {@code CombatUtil.validateBlocks}
     * and, on an error, shows it as a message and keeps the input open
     * ({@code InputBlock.java:100-111}) — a menace attacker with one blocker, a creature that
     * must block, one that can't block alone. {@code InputAttack}'s OK stops the input and
     * {@code PhaseHandler} then runs {@code CombatUtil.validateAttackers}, asking again on a
     * failure ({@code PhaseHandler.java:545-550}). Both validators are read here, against the
     * input that is live right now, on every bar the input sends: each click re-sends it
     * ({@code InputBlock.onCardSelected} → {@code showMessage}), after the click has changed
     * the combat. The game thread is parked on the input, so its combat is stable for the read.
     */
    private String buttonOneRefusal() {
        final Object input = myInput();
        try {
            if (input instanceof forge.gamemodes.match.input.InputBlock) {
                final var combat = (forge.game.combat.Combat) field(input, forge.gamemodes.match.input.InputBlock.class, "combat");
                final var defender = (forge.game.player.Player) field(input, forge.gamemodes.match.input.InputBlock.class, "defender");
                return combat == null ? null : forge.game.combat.CombatUtil.validateBlocks(combat, defender);
            }
            if (input instanceof forge.gamemodes.match.input.InputAttack) {
                final var combat = (forge.game.combat.Combat) field(input, forge.gamemodes.match.input.InputAttack.class, "combat");
                // PhaseHandler's own words for the same failure (`PhaseHandler.java:548`).
                return combat == null || forge.game.combat.CombatUtil.validateAttackers(combat) ? null : "Attack declaration invalid";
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
    private volatile Object shownSelection;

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
     * {@code InputSelectTargets} and {@code InputSelectEntitiesFromList} do. The seat was shown
     * "Choose artifact to tap for Improvise" with nothing to pick (the operator's match
     * m-e6863c7810f1). The cards are the input's own {@code availableCards}, the ones its
     * {@code onCardSelected} accepts; {@code min} is 0 and {@code max} the input's own, capped by
     * Waterbend's {@code maxSelectable}. No player is ever accepted.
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

    static Object field(final Object owner, final Class<?> declaring, final String name) throws ReflectiveOperationException {
        final java.lang.reflect.Field f = declaring.getDeclaredField(name);
        f.setAccessible(true);
        return f.get(owner);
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
     * seat got the prose and the OK/Auto bar and no entity at all, which is
     * the bug the operator reported as "the cards were not clickable — had
     * to press Auto".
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
                final forge.game.staticability.StaticAbility by = forbiddenBy(c, mine, statics);
                if (by == null) { continue; }
                final forge.game.card.Card host = by.getHostCard();
                final JsonObject o = new JsonObject();
                o.add("card", BridgeJson.ref("card", c.getId()));
                o.addProperty("source", sourceName(by));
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

    /** The {@code CantBeCast} static that forbids every spell of {@code c} to {@code mine}, or null. */
    private static forge.game.staticability.StaticAbility forbiddenBy(final forge.game.card.Card c, final forge.game.player.Player mine,
                                                                      final List<forge.game.staticability.StaticAbility> statics) {
        forge.game.staticability.StaticAbility first = null;
        boolean any = false;
        for (final SpellAbility sa : c.getSpells()) {
            any = true;
            sa.setActivatingPlayer(mine);
            final forge.game.card.Card onStack = forge.game.card.CardCopyService.getLKICopy(c);
            onStack.setLKICMC(-1);
            onStack.setLastKnownZone(mine.getGame().getStackZone());
            onStack.setCastFrom(c.getZone());
            onStack.setCastSA(sa);
            final List<forge.game.staticability.StaticAbility> mineToo = new ArrayList<>(statics);
            for (final forge.game.staticability.StaticAbility st : onStack.getStaticAbilities()) {
                if (st.checkConditions(forge.game.staticability.StaticAbilityMode.CantBeCast)) { mineToo.add(st); }
            }
            forge.game.staticability.StaticAbility by = null;
            for (final forge.game.staticability.StaticAbility st : mineToo) {
                if (forge.game.staticability.StaticAbilityCantBeCast.applyCantBeCastAbility(st, sa, onStack, mine)) { by = st; break; }
            }
            if (by == null) { return null; }
            if (first == null) { first = by; }
        }
        return any ? first : null;
    }

    /** The card a static belongs to as its player knows it: an effect's source card (Reflector Mage's effect is Reflector Mage's), else the static's own card. */
    static String sourceName(final forge.game.staticability.StaticAbility st) {
        final forge.game.card.Card host = st.getHostCard();
        return (host.isImmutable() && host.getEffectSource() != null ? host.getEffectSource() : host).getName();
    }

    /** One of a held card's {@code grants}: the keyword as Forge writes it, and the card whose static gives it. */
    private static JsonObject grant(final String keyword, final forge.game.staticability.StaticAbility st) {
        final JsonObject g = new JsonObject();
        g.addProperty("keyword", keyword);
        g.addProperty("by", sourceName(st));
        return g;
    }

    /**
     * The keywords a held spell would have once cast, added to {@code grants}: each keyword a
     * continuous static adds to the spells on the stack it affects ({@code AffectedZone$ Stack},
     * {@code AddKeyword$}: Ral, Crackling Wit's emblem, Prismari's "the next instant or sorcery
     * spell you cast this turn has storm"), asked with Forge's own {@code Affected$} test of that
     * static ({@code StaticAbilityContinuous.getAffectedCards}) on a copy of the card cast from
     * hand by this seat ({@code wasCastByYou}, {@code YouCtrl}). A keyword the card already has is
     * not a change and is left out.
     */
    private static void onceCast(final forge.game.card.Card c, final SpellAbility sa, final forge.game.player.Player mine,
                                 final List<forge.game.staticability.StaticAbility> onStack, final JsonArray grants) {
        if (onStack.isEmpty()) { return; }
        final forge.game.card.Card cast = forge.game.card.CardCopyService.getLKICopy(c);
        cast.setCastFrom(c.getZone());
        cast.setCastSA(sa);
        final Set<String> given = new java.util.HashSet<>();
        for (final forge.game.staticability.StaticAbility st : onStack) {
            final forge.game.card.Card host = st.getHostCard();
            if (!cast.isValid(st.getParam("Affected").split(","), host.getController(), host, st)) { continue; }
            for (final String keyword : st.getParam("AddKeyword").split(" & ")) {
                final String name = keyword.split(":")[0].trim();
                if (c.hasKeyword(name) || !given.add(name)) { continue; }
                grants.add(grant(name, st));
            }
        }
    }

    /**
     * {@code heldChanges}: what continuous effects change about the cards this seat holds — the
     * cost of each held spell as Forge would charge it now ({@code RaiseCost}, {@code ReduceCost}
     * and {@code SetCost} statics: Thalia, Jace's Sanctum, Trinisphere, a card's own affinity), or
     * the cheaper alternative cost a condition has unlocked now ({@link ConditionsOn#conditional}
     * and {@link ConditionsOn#usable}, the gate that lights the card: surge once another spell was
     * cast), and the keywords it is given ({@code grants}): a flash a {@code CastWithFlash} static
     * grants a card that has none (Vedalken Orrery), and what it would have once cast ({@link #onceCast}). Each entry names the cards whose statics did it, and an alternative cost by its name. A card nothing changes is not listed; the list is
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
                            grants.add(grant("Flash", st));
                            break;
                        }
                    }
                }
                onceCast(c, sa, mine, onStack, grants);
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
     * {@link #manaFacts}). The seat draws a source's ring on the press from it, before anything is
     * sent, and sends the click only for the pick, which then answers Forge's questions by the
     * ability's id and its colour. A choice is a colour, two mana abilities, or, at priority, a
     * non-mana ability beside the mana: every one the source can activate from the battlefield is
     * listed, and the seat then draws no ring for it, so the click's own offer is asked in the list of
     * abilities (the operator, 2026-11-30: "i wanted lands with non-mana abilities to skip the mana
     * ring entirely"), the ones it cannot take now named there {@link #withheld}. Omitted when nothing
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
                        if (onBattlefield(sa) && !sa.isManaAbility()) { sas.add(sa); }
                    }
                }
                final List<SpellAbilityView> views = new ArrayList<>();
                for (final SpellAbility sa : sas) { views.add(sa.getView()); }
                final JsonArray offered = BridgeJson.labelledAbilities(views);
                manaFactsOf(sas, offered);
                if (sas.size() == 1 && !choosesColour(offered.get(0).getAsJsonObject())) { continue; }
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

    /** One mana ability whose result is still a choice: a colour, a combination, or another land's colours. */
    private static boolean choosesColour(final JsonObject offered) {
        if (!offered.has("mana")) { return false; }
        final JsonObject m = offered.getAsJsonObject("mana");
        return (m.has("choose") && m.get("choose").getAsString().length() > 1) || m.has("reflects") || m.has("combination");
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
            final java.util.List<forge.game.card.Card> couldAttack = couldAttackBeforeAttacks(game, mine);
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
                if (playsOnlyWhatIsGone(c, mine)) {
                    manaOnly.add(BridgeJson.ref("card", cv.getId()));
                    continue;
                }
                boolean restricted = false;
                boolean taps = false;
                for (final SpellAbility sa : c.getAllPossibleAbilities(mine, true)) {
                    if (sa.isManaAbility()) { continue; }
                    if (!restricted && ((sa.getRestrictions() != null && !sa.getRestrictions().getPhases().isEmpty()) || (costAhead && fetchesLand(sa)))) {
                        restricted = true;
                    }
                    if (!taps && tapsOneOf(sa, couldAttack)) { taps = true; }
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
     * The creatures that could attack in the combat about to start, when this is ANOTHER
     * player's Beginning of Combat: theirs, untapped, and able to attack by Forge's own
     * {@code CombatUtil.canAttack} (summoning sickness, defender, every static that forbids it).
     * Empty in any other window, which leaves {@code tappers} empty.
     */
    static java.util.List<forge.game.card.Card> couldAttackBeforeAttacks(final Game game, final forge.game.player.Player mine) {
        final forge.game.phase.PhaseHandler ph = game.getPhaseHandler();
        if (ph.isPlayerTurn(mine) || ph.getPhase() != PhaseType.COMBAT_BEGIN) { return java.util.List.of(); }
        final java.util.List<forge.game.card.Card> out = new java.util.ArrayList<>();
        for (final forge.game.card.Card creature : ph.getPlayerTurn().getCreaturesInPlay()) {
            if (!creature.isTapped() && forge.game.combat.CombatUtil.canAttack(creature)) { out.add(creature); }
        }
        return out;
    }

    /** An ability that taps a target creature and can target one of {@code creatures}. */
    static boolean tapsOneOf(final SpellAbility sa, final java.util.List<forge.game.card.Card> creatures) {
        if (creatures.isEmpty() || !sa.usesTargeting()) { return false; }
        if (sa.getApi() != ApiType.Tap && sa.getApi() != ApiType.TapOrUntap) { return false; }
        for (final forge.game.card.Card creature : creatures) {
            if (sa.canTarget(creature)) { return true; }
        }
        return false;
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

    /**
     * A permanent whose every non-mana ability plays cards it names, and that names none now: a
     * Mosswort Bridge whose hidden card was already played ({@code AB$ Play | Defined$ ExiledWith}).
     * The rules let it be activated to do nothing, so Forge still offers it and the click stays; but
     * it is no reason to hold priority, and no more a play than a Forest (the operator, 2026-11-27).
     */
    private static boolean playsOnlyWhatIsGone(final forge.game.card.Card c, final forge.game.player.Player mine) {
        boolean any = false;
        for (final SpellAbility sa : c.getAllPossibleAbilities(mine, true)) {
            if (sa.isManaAbility()) { continue; }
            if (!playsNothing(sa)) { return false; }
            any = true;
        }
        return any;
    }

    /** An ability that only plays the cards its {@code Defined$} names (no target, nothing after), and names none. */
    private static boolean playsNothing(final SpellAbility sa) {
        if (sa.getApi() != ApiType.Play || sa.getSubAbility() != null || sa.usesTargeting() || !sa.hasParam("Defined")) { return false; }
        return AbilityUtils.getDefinedCards(sa.getHostCard(), sa.getParam("Defined"), sa).isEmpty();
    }

    /** A non-mana ability that puts a land onto the battlefield from its controller's library: a fetchland's. */
    private static boolean fetchesLand(final SpellAbility sa) {
        for (SpellAbility a = sa; a != null; a = a.getSubAbility()) {
            if (a.getApi() != forge.game.ability.ApiType.ChangeZone || !"Battlefield".equals(a.getParam("Destination"))
                    || a.getParam("Origin") == null || !a.getParam("Origin").contains("Library") || a.getParam("ChangeType") == null) {
                continue;
            }
            // "Land.Basic", "Mountain,Forest": a land, or a land's subtype, before any qualifier.
            for (final String type : a.getParam("ChangeType").split(",")) {
                final String head = type.split("\\.")[0].trim();
                if ("Land".equals(head) || forge.card.CardType.isALandType(head)) { return true; }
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

    /** Priority and payment: the inputs whose actionable set the seat's controller scans ({@link SeatController#lastActionable}). */
    private static boolean scansActionable(final Object input) {
        return input instanceof forge.gamemodes.match.input.InputPassPriority || input instanceof InputPayMana;
    }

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
        if (!atPrompt || !scansActionable(input)) { return; }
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
        if (!scansActionable(input)) {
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

    /** Forge turned the seat's act away (a click whose every ability it would refuse): the browser marks it. */
    @Override public void flashIncorrectAction() {
        frame(notify("flashIncorrectAction"));
    }

    // ------------------------------------------------------- the 15 asks

    @Override
    public boolean showConfirmDialog(final String message, final String title, final String yesButtonText,
                                     final String noButtonText, final boolean defaultYes) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("showConfirmDialog", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        f.addProperty("yesButtonText", BridgeJson.str(yesButtonText));
        f.addProperty("noButtonText", BridgeJson.str(noButtonText));
        f.addProperty("defaultYes", defaultYes);
        final JsonElement r = await(ask, f);
        // An abort answers what RemoteClientGuiGame.showConfirmDialog answers for a
        // null reply: the default (RemoteClientGuiGame.java:436).
        return r == PlayBridge.ABORTED ? defaultYes : r.getAsBoolean();
    }

    @Override
    public int showOptionDialog(final String message, final String title, final FSkinProp icon,
                                final List<String> options, final int defaultOption) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("showOptionDialog", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        if (icon == null) { f.add("icon", JsonNull.INSTANCE); } else { f.addProperty("icon", icon.name()); }
        f.add("options", BridgeJson.strings(options));
        f.addProperty("defaultOption", defaultOption);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? defaultOption : r.getAsInt();
    }

    @Override
    public String showInputDialog(final String message, final String title, final FSkinProp icon,
                                  final String initialInput, final List<String> inputOptions, final boolean isNumeric) {
        final String number = numberAfterOther;
        numberAfterOther = null;
        if (number != null && isNumeric) { return number; }
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("showInputDialog", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        if (icon == null) { f.add("icon", JsonNull.INSTANCE); } else { f.addProperty("icon", icon.name()); }
        f.addProperty("initialInput", BridgeJson.str(initialInput));
        f.add("inputOptions", BridgeJson.strings(inputOptions));
        f.addProperty("isNumeric", isNumeric);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED || r.isJsonNull() ? null : r.getAsString();
    }

    @Override
    public boolean confirm(final CardView c, final String question, final boolean defaultIsYes, final List<String> options) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("confirm", f);
        f.add("card", BridgeJson.refOrNull(c));
        f.addProperty("question", BridgeJson.str(question));
        f.addProperty("defaultIsYes", defaultIsYes);
        f.add("options", BridgeJson.strings(options));
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? defaultIsYes : r.getAsBoolean();
    }

    /** A choice list as {@code ChoiceOption}s keyed by position; the labels are rendered here. */
    <T> JsonArray choices(final PlayBridge.PendingAsk ask, final String prefix, final List<T> items,
                          final FSerializableFunction<T, String> display) {
        final JsonArray a = new JsonArray();
        if (items == null) { return a; }
        for (int i = 0; i < items.size(); i++) {
            final T item = items.get(i);
            final String key = prefix + i;
            ask.byKey.put(key, item);
            final JsonObject o = new JsonObject();
            o.addProperty("key", key);
            String label;
            try {
                label = display != null ? display.apply(item) : String.valueOf(item);
            } catch (final RuntimeException ex) {
                label = String.valueOf(item);
            }
            o.addProperty("label", BridgeJson.str(label));
            o.add("ref", BridgeJson.refOrNull(item));
            a.add(o);
        }
        return a;
    }

    @SuppressWarnings("unchecked")
    <T> List<T> byKeys(final PlayBridge.PendingAsk ask, final JsonElement keys) {
        final List<T> out = new ArrayList<>();
        for (final JsonElement k : keys.getAsJsonArray()) {
            final Object o = ask.byKey.get(k.getAsString());
            if (o == null) {
                throw new IllegalArgumentException("reply names key " + k + " that was not offered");
            }
            out.add((T) o);
        }
        return out;
    }

    /**
     * Whether a question is the colour of mana being made ({@code ManaEffect}'s
     * {@code lblSelectManaProduce}), and not a colour some other effect names (Painter's Servant,
     * Iona): only that one is the mana ring's.
     */
    private static boolean producing(final String message) {
        return forge.util.Localizer.getInstance().getMessage("lblSelectManaProduce").equals(message);
    }

    /** A list of colours ({@code PlayerControllerHuman.chooseColorCommon}) as their letters, choice by choice, or null for any other list. */
    private static <T> JsonArray colorsOf(final List<T> choices) {
        if (choices == null || choices.isEmpty()) { return null; }
        final JsonArray a = new JsonArray();
        for (final T c : choices) {
            if (!(c instanceof MagicColor.Color color)) { return null; }
            a.add(color == MagicColor.Color.COLORLESS ? "C" : MagicColor.toShortString(color.getColorMask()));
        }
        return a;
    }

    /**
     * The first of a modal spell's mode questions, as Forge counts them: how many
     * modes this seat picks in all and whose spell they are, or null for any other
     * list. {@link ModeCounts} recorded the count on the game thread just before
     * Forge asked; the spell's card is the abilities' own host. A spell that may pick
     * a mode again ({@code CanRepeatModes}) says so ({@code repeat}), and one whose modes
     * cost pawprints ({@code Pawprint}: Season of Loss) carries each mode's cost
     * ({@code costs}, in the list's order): its count is then the pawprints to spend,
     * which Forge itself spends that way ({@code PlayerControllerHuman.chooseModeForAbility}
     * offers only the modes the pawprints left still pay for).
     */
    private <T> JsonObject modesOf(final List<T> choices) {
        if (choices == null || choices.isEmpty() || !(choices.get(0) instanceof SpellAbilityView sa)) { return null; }
        final PlayerView me = getCurrentPlayer();
        final int[] count = me == null ? null : match.modesPending.remove(me.getId());
        if (count == null || sa.getHostCard() == null) { return null; }
        final JsonObject o = new JsonObject();
        o.addProperty("min", count[0]);
        o.addProperty("max", count[1]);
        o.add("card", BridgeJson.ref("card", sa.getHostCard().getId()));
        if (count[2] == 1) { o.addProperty("repeat", true); }
        final JsonArray costs = pawprintsOf(choices, sa.getHostCard().getId());
        if (costs != null) { o.add("costs", costs); }
        return o;
    }

    /**
     * Each mode's pawprints, in the order of {@code choices}, read off the spell's own modes
     * ({@code Choices} of the host's abilities, by id); null when any mode has none or is not found.
     */
    private <T> JsonArray pawprintsOf(final List<T> choices, final int hostId) {
        final Game game = liveGame();
        final forge.game.card.Card host = game == null ? null : game.findById(hostId);
        if (host == null) { return null; }
        try {
            final Map<Integer, String> paw = new HashMap<>();
            for (final SpellAbility root : host.getSpellAbilities()) {
                for (final forge.game.spellability.AbilitySub mode : root.getAdditionalAbilityList("Choices")) {
                    if (mode.hasParam("Pawprint")) { paw.put(mode.getId(), mode.getParam("Pawprint")); }
                }
            }
            final JsonArray out = new JsonArray();
            for (final T c : choices) {
                final String n = c instanceof SpellAbilityView v ? paw.get(v.getId()) : null;
                if (n == null) { return null; }
                out.add(Integer.parseInt(n));
            }
            return out;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] modes: could not read the modes' pawprints (" + ex + ")");
            return null;
        }
    }

    @Override
    public <T> List<T> getChoices(final String message, final int min, final int max, final List<T> choices,
                                  final List<T> selected, final FSerializableFunction<T, String> display) {
        final Integer cutoff = numberCutoff(choices);
        if (cutoff != null) { return numberAsk(message, choices, cutoff); }
        // A short X Forge listed whole (an XMax at or under its cutoff) still carries its mark.
        final boolean numbers = choices != null && !choices.isEmpty() && choices.stream().allMatch(c -> c instanceof Integer);
        return choiceAsk(message, min, max, choices, selected, display, numbers ? affordableX(announcing()) : null);
    }

    /** The least an open number ask reaches past its minimum (the operator, 2026-10-15: X "should allow going up to 20"). */
    static final int OPEN_NUMBER_REACH = 20;
    /** The highest X {@link #affordableX} tries: Forge's own hundred ({@code AbstractGuiGame.getInteger}). */
    static final int MOST_NUMBERS = 100;

    /** The number a pick above Forge's own list answers the "Other…" entry's numeric follow-up with; null otherwise. */
    private volatile String numberAfterOther;

    /**
     * The last number Forge listed when {@code choices} is {@code AbstractGuiGame.getInteger}'s cut-off
     * list (an announced X, {@code NumTimes}, a keyword cost's count: the integers {@code min..cutoff},
     * then {@code lblOtherInteger}, behind which Forge asks for any higher number as free text); null for
     * any other list.
     */
    private static Integer numberCutoff(final List<?> choices) {
        if (choices == null || choices.size() < 2) { return null; }
        if (!forge.util.Localizer.getInstance().getMessage("lblOtherInteger").equals(choices.get(choices.size() - 1))) { return null; }
        for (int i = 0; i < choices.size() - 1; i++) {
            if (!(choices.get(i) instanceof Integer n) || (i > 0 && n != (Integer) choices.get(i - 1) + 1)) { return null; }
        }
        return (Integer) choices.get(choices.size() - 2);
    }

    /**
     * Forge's cut-off number list as one list of numbers, past its cutoff: the browser draws it as a
     * slider, which has no place for a free-text second step. A mana X reaches the most X this seat
     * can pay ({@link #affordableX}, sent as {@code affordable}), and every list at least
     * {@link #OPEN_NUMBER_REACH} past its minimum, up to the ability's own {@code XMax}. A number
     * Forge listed is answered as itself; one above it is answered through Forge's own "Other…"
     * path ({@link #showInputDialog} gives Forge the number), so Forge still checks it against
     * the true maximum, which only it knows.
     */
    @SuppressWarnings("unchecked")
    private <T> List<T> numberAsk(final String message, final List<T> choices, final int cutoff) {
        final int min = (Integer) choices.get(0);
        final SpellAbility sa = announcing();
        final Integer affordable = affordableX(sa);
        int top = Math.max(cutoff, Math.max(min + OPEN_NUMBER_REACH, affordable == null ? min : affordable));
        if (affordable != null) { top = Math.min(top, forge.game.ability.AbilityUtils.getAnnouncementBounds(sa, "X").getMaximum()); }
        final List<Integer> numbers = new ArrayList<>();
        for (int n = min; n <= top; n++) { numbers.add(n); }
        final List<Integer> picked = choiceAsk(message, 0, 1, numbers, null, null, affordable == null ? null : Math.min(affordable, top));
        if (picked == null) { return null; }
        if (picked.isEmpty()) { return new ArrayList<>(); }
        final int n = picked.get(0);
        if (n <= cutoff) { return new ArrayList<>(List.of(choices.get(n - min))); }
        numberAfterOther = String.valueOf(n);
        return new ArrayList<>(List.of(choices.get(choices.size() - 1)));
    }

    /** The ability whose number Forge is announcing for this seat right now ({@code PlayerControllerHuman.getAnnouncing}), or null. */
    private SpellAbility announcing() {
        final PlayerControllerHuman human = liveHuman();
        if (human == null) { return null; }
        try {
            return (SpellAbility) PlayerControllerHuman.class.getMethod("getAnnouncing").invoke(human);
        } catch (final ReflectiveOperationException e) {
            System.err.println("[bridge] announcing: this Forge cannot name the ability being announced (" + e + "); the number ask goes without its mark");
            return null;
        }
    }

    /**
     * The most X this seat can pay for {@code sa}, or null when {@code sa} has no X in its mana cost.
     * Its mana cost is tried at each X the way the actionable highlight tries a play
     * ({@code AvailableActions.canAfford}: Forge's own payer, {@code ComputerUtilMana.canPayManaCost},
     * under an AI controller so nothing prompts), so the sources its other costs use (Kessig Wolf
     * Run's own tap) are left out. Forge's game thread is parked on this ask while it runs.
     */
    private Integer affordableX(final SpellAbility sa) {
        if (sa == null || sa.getPayCosts() == null) { return null; }
        final forge.game.cost.CostPartMana mana = sa.getPayCosts().getCostMana();
        if (mana == null || mana.getAmountOfX() == 0) { return null; }
        final forge.game.player.Player payer = sa.getActivatingPlayer();
        if (payer == null) { return null; }
        final int[] most = { 0 };
        payer.runWithController(() -> {
            for (int x = 1; x < MOST_NUMBERS && forge.ai.ComputerUtilMana.canPayManaCost(sa, payer, x, false); x++) { most[0] = x; }
        }, new forge.ai.PlayerControllerAi(payer.getGame(), payer, payer.getOriginalLobbyPlayer()));
        return most[0];
    }

    private <T> List<T> choiceAsk(final String message, final int min, final int max, final List<T> choices,
                                  final List<T> selected, final FSerializableFunction<T, String> display, final Integer affordable) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("getChoices", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("min", min);
        f.addProperty("max", max);
        if (affordable != null) { f.addProperty("affordable", affordable); }
        if (min == -1 && max == -1) {
            final Boolean staysVisible = revealStaysAtLibraryTop(choices);
            if (staysVisible != null) { f.addProperty("staysVisible", staysVisible); }
            if (revealChoiceFollows(choices)) { f.addProperty("choiceFollows", true); }
        }
        final boolean named = choices != null && !choices.isEmpty() && choices.get(0) instanceof CardFaceView;
        if (named) {
            // A card-name ask (`chooseSingleCardFace`): every face Forge's predicate let
            // through, tens of thousands of them. Each name is its own key, listed once.
            final JsonArray names = new JsonArray();
            for (final T item : choices) {
                final String name = ((CardFaceView) item).getName();
                if (ask.byKey.putIfAbsent(name, item) == null) { names.add(name); }
            }
            f.add("choices", new JsonArray());
            f.add("names", names);
        } else {
            f.add("choices", choices(ask, "c", choices, display));
            final JsonArray colors = producing(message) ? colorsOf(choices) : null;
            if (colors != null) {
                f.add("colors", colors);
                final JsonObject marks = pickedManaMarks != null ? pickedManaMarks : marksOfClicked();
                pickedManaMarks = null;
                if (marks != null) { f.add("manaMarks", marks); }
            }
            final JsonObject modes = modesOf(choices);
            if (modes != null) { f.add("modes", modes); }
            final JsonObject eachType = eachTypeOf(choices);
            if (eachType != null) { f.add("eachType", eachType); }
        }
        final JsonArray sel = new JsonArray();
        if (selected != null && choices != null) {
            for (final T s : selected) {
                final int i = choices.indexOf(s);
                if (i >= 0) { sel.add(named ? ((CardFaceView) s).getName() : "c" + i); }
            }
        }
        f.add("selected", sel);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? null : byKeys(ask, r);
    }

    @Override
    public <T> OrderResult<T> order(final String title, final String top, final int remainingObjectsMin,
                                    final int remainingObjectsMax, final List<T> sourceChoices, final List<T> destChoices,
                                    final CardView referenceCard, final boolean sideboardingMode, final boolean showRememberCheckbox) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("order", f);
        f.addProperty("title", BridgeJson.str(title));
        f.addProperty("top", BridgeJson.str(top));
        f.addProperty("remainingObjectsMin", remainingObjectsMin);
        f.addProperty("remainingObjectsMax", remainingObjectsMax);
        f.add("sourceChoices", choices(ask, "s", sourceChoices, null));
        f.add("destChoices", choices(ask, "d", destChoices, null));
        f.add("referenceCard", BridgeJson.refOrNull(referenceCard));
        f.addProperty("sideboardingMode", sideboardingMode);
        f.addProperty("showRememberCheckbox", showRememberCheckbox);
        final JsonObject destination = orderDestination(title, top);
        if (destination != null) { f.add("destination", destination); }
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final JsonObject o = r.getAsJsonObject();
        final List<T> ordered = byKeys(ask, o.get("ordered"));
        return new OrderResult<>(ordered, o.get("rememberDecision").getAsBoolean());
    }

    /**
     * Where an order's cards go ({@code OrderDestinationSchema}): the zone, its end, and which way
     * the answer's first card lies from the others once there. Null when the items are not cards
     * moving into a library or a graveyard.
     *
     * <p>Forge's caption does not say it. {@code PlayerControllerHuman.orderMoveToZoneList} labels a
     * library order "Closest to top" or "Closest to bottom" from {@code orderedMoveToTopOfLibrary},
     * which reads only {@code LibraryPosition}/{@code RevealedLibraryPosition} — Tezzeret's +1 (a
     * {@code Dig} whose rest go to {@code LibraryPosition2}, -1 by default) is labelled "Closest to
     * top" and goes to the bottom. What that caption does say is how Forge reads the answer: it
     * reverses it exactly when the caption is "Closest to top", then moves the cards one by one to
     * where the effect puts them. Each card moved goes next to the one before it, on the far side
     * from the rest of the zone, so the card moved FIRST ends next to the rest of the library: the
     * lowest of them on top, the highest of them at the bottom.
     *
     * <p>This seat is a network client: the question arrives here off the wire, while the server's
     * game thread that asked it is parked in {@code RemoteClientGuiGame}'s send-and-wait inside
     * the asking method of {@code PlayerControllerHuman}. That thread's stack says which question
     * this is ({@link #askingStack}); for a library order the end is read off the ability doing
     * the moving ({@link #libraryEndIsTop}).
     */
    private JsonObject orderDestination(final String title, final String top) {
        final forge.util.Localizer l = forge.util.Localizer.getInstance();
        final StackTraceElement[] frames = askingStack();
        String asker = null;
        for (final StackTraceElement frame : frames) {
            if (PlayerControllerHuman.class.getName().equals(frame.getClassName())) { asker = frame.getMethodName(); break; }
        }
        if (asker == null) {
            System.err.println("[bridge] orderDestination: no game thread parked in an order (" + title + " / " + top + ")");
            return null;
        }
        final boolean libraryTop = l.getMessage("lblTopOfLibrary").equals(top);
        switch (asker) {
            case "tuckCardsViaMulligan":
                // Under the library one after another (LondonMulligan.keep: moveToLibrary(c, -1)).
                return destination("library", false, true);
            case "arrangeForScry":
                if (l.getMessage("lblCardsToPutOnTheBottom").equals(top)) { return destination("library", false, true); }
                return libraryTop ? destination("library", true, true) : null;
            case "arrangeForSurveil":
                if (l.getMessage("lblCardsToPutInTheGraveyard").equals(top)) { return destination("graveyard", true, false); }
                return libraryTop ? destination("library", true, true) : null;
            case "orderMoveToZoneList":
                if (l.getMessage("lblChooseOrderCardsPutIntoGraveyard").equals(title)) { return destination("graveyard", true, false); }
                if (!l.getMessage("lblChooseOrderCardsPutIntoLibrary").equals(title)) { return null; }
                final boolean reversed = l.getMessage("lblClosestToTop").equals(top);
                final boolean onTop = libraryEndIsTop(frames, reversed);
                // The first card moved is the answer's last when reversed: next to the library,
                // so the lowest on top, the highest at the bottom.
                return destination("library", onTop, reversed == onTop);
            default:
                return null;
        }
    }

    /**
     * The rules a set chosen at once must meet ({@code ChooseEntitiesForEffectSchema}'s {@code rules}),
     * read from the ability's own parameters and checked with the same {@code Card} tests
     * {@code ChosenSet.meets} uses, so the seat can grey a card that would break one before Forge
     * refuses the set:
     * <ul>
     * <li>{@code DifferentNames}, {@code DifferentCMC}, {@code DifferentPower}, {@code ShareLandType} (and
     *     their {@code With…} spellings): the pairs of offered cards that may not be chosen together
     *     ({@code clash});</li>
     * <li>{@code WithTotalCMC}, {@code WithTotalPower}: each card's amount and the most the set may total;</li>
     * <li>{@code WithTotalCardTypes}: each card's card types and how many the set needs among them;</li>
     * <li>one card for each of a list of kinds ({@code ChosenSet.named}): the offered cards that fit
     *     each slot and its kind's name, whether the slots must be filled ({@code fill}), and whether
     *     each kind must be a different card ({@code distinct}) or one card may answer several;</li>
     * <li>{@code Exactly}: none, or exactly {@code max}.</li>
     * </ul>
     * Null when there are none, or when an offered card is not a card this seat may see.
     */
    private JsonArray searchRules(final SpellAbility sa, final List<? extends GameEntityView> offered, final int max) {
        final Game game = liveGame();
        final forge.game.player.Player mine = game == null ? null : liveSelf(game);
        if (mine == null) { return null; }
        final List<forge.game.card.Card> cards = new ArrayList<>();
        for (final GameEntityView v : offered) {
            if (!(v instanceof CardView cv) || !cv.canBeShownTo(mine.getView())) { return null; }
            final forge.game.card.Card c = game.findById(cv.getId());
            if (c == null) { return null; }
            cards.add(c);
        }
        final JsonArray rules = new JsonArray();
        clashRule(rules, ChosenSet.differentNames(sa), "differentNames", cards, (a, b) -> a.sharesNameWith(b));
        clashRule(rules, sa.hasParam("DifferentCMC"), "differentManaValues", cards, (a, b) -> a.sharesCMCWith(b));
        clashRule(rules, ChosenSet.differentPowers(sa), "differentPowers", cards, (a, b) -> a.getNetPower() == b.getNetPower());
        clashRule(rules, sa.hasParam("ShareLandType"), "shareLandType", cards, (a, b) -> !a.sharesLandTypeWith(b));
        totalRule(rules, sa, "WithTotalCMC", "totalManaValue", cards, forge.game.card.Card::getCMC);
        totalRule(rules, sa, "WithTotalPower", "totalPower", cards, forge.game.card.Card::getNetPower);
        if (sa.hasParam("WithTotalCardTypes")) {
            final JsonObject o = new JsonObject();
            o.addProperty("kind", "cardTypes");
            o.addProperty("atLeast", AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam("WithTotalCardTypes"), sa));
            final JsonObject values = new JsonObject();
            for (final forge.game.card.Card c : cards) {
                final JsonArray types = new JsonArray();
                for (final forge.card.CardType.CoreType t : c.getType().getCoreTypes()) { types.add(t.name()); }
                values.add(String.valueOf(c.getId()), types);
            }
            o.add("values", values);
            rules.add(o);
        }
        if (ChosenSet.slotted(sa)) {
            final JsonObject o = new JsonObject();
            o.addProperty("kind", "slots");
            final JsonArray slots = new JsonArray();
            final JsonArray kinds = new JsonArray();
            for (final ChosenSet.Slot slot : ChosenSet.named(sa, cards)) {
                final JsonArray ids = new JsonArray();
                for (final forge.game.card.Card c : slot.fits()) { ids.add(c.getId()); }
                slots.add(ids);
                kinds.add(slot.kind());
            }
            o.add("slots", slots);
            o.add("kinds", kinds);
            o.addProperty("fill", ChosenSet.mustFill(sa));
            o.addProperty("distinct", ChosenSet.distinct(sa));
            rules.add(o);
        }
        if (sa.hasParam("Exactly")) {
            final JsonObject o = new JsonObject();
            o.addProperty("kind", "exactly");
            o.addProperty("count", max);
            rules.add(o);
        }
        return rules.isEmpty() ? null : rules;
    }

    /** A pairwise rule: every pair of offered cards {@code clash} says may not be chosen together. */
    private static void clashRule(final JsonArray rules, final boolean applies, final String kind,
                                  final List<forge.game.card.Card> cards,
                                  final java.util.function.BiPredicate<forge.game.card.Card, forge.game.card.Card> clash) {
        if (!applies) { return; }
        final JsonArray pairs = new JsonArray();
        for (int i = 0; i < cards.size(); i++) {
            for (int j = i + 1; j < cards.size(); j++) {
                if (!clash.test(cards.get(i), cards.get(j))) { continue; }
                final JsonArray pair = new JsonArray();
                pair.add(cards.get(i).getId());
                pair.add(cards.get(j).getId());
                pairs.add(pair);
            }
        }
        final JsonObject o = new JsonObject();
        o.addProperty("kind", kind);
        o.add("clash", pairs);
        rules.add(o);
    }

    /** A total the chosen cards may not exceed; none when the amount is negative, as Forge reads it. */
    private static void totalRule(final JsonArray rules, final SpellAbility sa, final String param, final String kind,
                                  final List<forge.game.card.Card> cards, final java.util.function.ToIntFunction<forge.game.card.Card> amount) {
        if (!sa.hasParam(param)) { return; }
        final int most = AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam(param), sa);
        if (most < 0) { return; }
        final JsonObject o = new JsonObject();
        o.addProperty("kind", kind);
        o.addProperty("atMost", most);
        final JsonObject values = new JsonObject();
        for (final forge.game.card.Card c : cards) { values.addProperty(String.valueOf(c.getId()), amount.applyAsInt(c)); }
        o.add("values", values);
        rules.add(o);
    }

    /** The stack of the server thread parked in {@code ProtocolGuiGame.order}, or empty. */
    private static StackTraceElement[] askingStack() {
        return askingStack("order");
    }

    /**
     * The stack of the server thread parked in the host GUI's {@code method}, or empty: Forge's
     * {@code ProtocolGuiGame} asks (its subclass {@code RemoteClientGuiGame} only hosts the network).
     */
    private static StackTraceElement[] askingStack(final String method) {
        for (final StackTraceElement[] stack : Thread.getAllStackTraces().values()) {
            for (final StackTraceElement frame : stack) {
                if (forge.gamemodes.net.ProtocolGuiGame.class.getName().equals(frame.getClassName()) && method.equals(frame.getMethodName())) { return stack; }
            }
        }
        return new StackTraceElement[0];
    }

    /**
     * Where a {@code Dig}'s cards go ({@code ChooseEntitiesForEffectSchema}'s {@code dig}): the zone
     * the chosen ones go to and the zone the rest go to, read off the resolving {@code Dig} with the
     * defaults {@code DigEffect.resolve} gives them ({@code DigEffect.java:120-125}: the hand and the
     * bottom of the library), and its own text ({@link #digText}). Null when the question is not a
     * {@code Dig}'s, or the cards it looked at are not sent with it ({@code delayedReveal}, which the
     * server shows as one group).
     */
    private JsonObject digZones(final DelayedReveal looked) {
        if (looked == null) { return null; }
        boolean digging = false;
        for (final StackTraceElement frame : askingStack("chooseEntitiesForEffect")) {
            if (forge.game.ability.effects.DigEffect.class.getName().equals(frame.getClassName())) { digging = true; break; }
        }
        final Game game = liveGame();
        if (!digging || game == null || !game.getStack().isResolving() || game.getStack().isEmpty()) { return null; }
        SpellAbility sa = game.getStack().peek().getSpellAbility();
        while (sa != null && sa.getApi() != forge.game.ability.ApiType.Dig) { sa = sa.getSubAbility(); }
        if (sa == null) { return null; }
        final PlayerView me = getCurrentPlayer();
        final PlayerView owner = looked.getOwner();
        final JsonObject whose = owner != null && me != null && owner.getId() != me.getId() ? BridgeJson.ref("player", owner.getId()) : null;
        final JsonObject chosen = digZone(sa.getParamOrDefault("DestinationZone", "Hand"), sa.getParamOrDefault("LibraryPosition", "-1"), whose);
        final JsonObject rest = digZone(sa.getParamOrDefault("DestinationZone2", "Library"), sa.getParamOrDefault("LibraryPosition2", "-1"), whose);
        if (chosen == null || rest == null) { return null; }
        final JsonObject o = new JsonObject();
        o.add("chosen", chosen);
        o.add("rest", rest);
        final String text = digText(sa);
        if (text != null) { o.addProperty("text", text); }
        return o;
    }

    /**
     * The {@code ChooseCard} parameters a per-type pick may carry: none of them changes who picks, how
     * many, or from what. {@code DB} is the script line's own record type ({@code DB$ ChooseCard}).
     */
    private static final java.util.Set<String> EACH_TYPE_PARAMS = java.util.Set.of(
            "DB", "Choices", "ChoiceZone", "ChoiceTitle", "ChoiceTitleAppend", "RememberChosen", "ImprintChosen", "ForgetChosen",
            "SpellDescription", "StackDescription", "AILogic");

    /**
     * A {@code RepeatEach} over card types whose every turn is one optional {@code ChooseCard}
     * ({@code RepeatEachEffect.java:132}, Atraxa, Grand Unifier's "for each card type, you may put a
     * card of that type … into your hand"): Forge asks this seat a card type ({@code chooseSomeType}),
     * then a card of it, once per type. The first type question carries the whole of it
     * ({@code GetChoicesSchema}'s {@code eachType}), so the server asks it as one sheet: every card any
     * turn could offer with the types (of {@code choices}, the types left) it could be picked for —
     * the {@code ChooseCard}'s own {@code Choices} without its {@code ChosenType}, the test
     * {@code CardStateProperty} makes of it — where the picked cards go (the first {@code ChangeZone}
     * after the repeat), and where the rest go (a later one from the zone the cards are picked in;
     * else they stay there). Null for any other question, and for a {@code ChooseCard} that picks
     * more than one card, must pick, or is another player's to make.
     */
    private JsonObject eachTypeOf(final List<?> choices) {
        if (choices == null || choices.isEmpty() || !choices.stream().allMatch(c -> c instanceof String)) { return null; }
        boolean repeating = false;
        for (final StackTraceElement frame : askingStack("getChoices")) {
            if (forge.game.ability.effects.RepeatEachEffect.class.getName().equals(frame.getClassName())) { repeating = true; break; }
        }
        final Game game = liveGame();
        if (!repeating || game == null || !game.getStack().isResolving() || game.getStack().isEmpty()) { return null; }
        SpellAbility sa = game.getStack().peek().getSpellAbility();
        while (sa != null && !(sa.getApi() == forge.game.ability.ApiType.RepeatEach && sa.hasParam("RepeatTypesFrom"))) { sa = sa.getSubAbility(); }
        if (sa == null || sa.hasParam("ChooseOrder") && !"True".equals(sa.getParam("ChooseOrder"))) { return null; }
        final SpellAbility choose = sa.getAdditionalAbility("RepeatSubAbility");
        if (choose == null || choose.getApi() != forge.game.ability.ApiType.ChooseCard || choose.getSubAbility() != null
                || !EACH_TYPE_PARAMS.containsAll(choose.getMapParams().keySet()) || !choose.hasParam("Choices")) { return null; }
        final forge.game.player.Player picker = sa.getActivatingPlayer();
        final PlayerView me = getCurrentPlayer();
        if (picker == null || me == null || picker.getId() != me.getId()) { return null; }
        final forge.game.card.Card host = sa.getHostCard();
        final String choices0 = choose.getParam("Choices");
        final int dot = choices0.indexOf('.');
        String valid = choices0;
        if (dot >= 0) {
            final List<String> props = new ArrayList<>(java.util.Arrays.asList(choices0.substring(dot + 1).split("\\+")));
            if (!props.remove("ChosenType")) { return null; }
            valid = props.isEmpty() ? choices0.substring(0, dot) : choices0.substring(0, dot + 1) + String.join("+", props);
        } else { return null; }
        final List<ZoneType> zones = ZoneType.listValueOf(choose.getParamOrDefault("ChoiceZone", "Battlefield"));
        final forge.game.card.CardCollectionView pool = forge.game.card.CardLists.getValidCards(game.getCardsIn(zones), valid, picker, host, choose);
        final JsonArray cards = new JsonArray();
        final java.util.Set<Integer> owners = new java.util.HashSet<>();
        for (final forge.game.card.Card c : pool) {
            final JsonArray types = new JsonArray();
            for (final Object t : choices) { if (c.getType().hasStringType((String) t)) { types.add((String) t); } }
            if (types.isEmpty()) { continue; }
            final JsonObject one = new JsonObject();
            one.add("card", BridgeJson.ref("card", c.getId()));
            one.addProperty("name", c.getName());
            one.add("types", types);
            cards.add(one);
            owners.add(c.getOwner().getId());
        }
        if (cards.isEmpty() || zones.size() != 1) { return null; }
        final JsonObject whose = owners.size() == 1 && owners.iterator().next() != me.getId() ? BridgeJson.ref("player", owners.iterator().next()) : null;
        final String from = zones.get(0).name();
        SpellAbility chosenMove = null;
        SpellAbility restMove = null;
        for (SpellAbility next = sa.getSubAbility(); next != null; next = next.getSubAbility()) {
            final forge.game.ability.ApiType api = next.getApi();
            if (api != forge.game.ability.ApiType.ChangeZone && api != forge.game.ability.ApiType.ChangeZoneAll) { continue; }
            if (chosenMove == null) { chosenMove = next; }
            else if (restMove == null && from.equalsIgnoreCase(next.getParamOrDefault("Origin", ""))) { restMove = next; }
        }
        if (chosenMove == null || !chosenMove.hasParam("Destination")) { return null; }
        final JsonObject chosen = digZone(chosenMove.getParam("Destination"), chosenMove.getParamOrDefault("LibraryPosition", "0"), whose);
        final JsonObject rest = restMove == null
                ? digZone(from, "0", whose)
                : digZone(restMove.getParamOrDefault("Destination", from), restMove.getParamOrDefault("LibraryPosition", "0"), whose);
        if (chosen == null || rest == null) { return null; }
        final JsonObject o = new JsonObject();
        o.add("cards", cards);
        o.add("chosen", chosen);
        o.add("rest", rest);
        final String text = digText(sa);
        if (text != null) { o.addProperty("text", text); }
        return o;
    }

    /** {@code text} with Forge's {@code CARDNAME} and {@code NICKNAME} written as {@code host}'s name, as its inputs write them; as it is without a host. */
    static String withCardName(final String text, final forge.game.card.Card host) {
        if (host == null) { return text; }
        final String name = host.getTranslatedName();
        return text.replace("CARDNAME", name).replace("NICKNAME", forge.util.Lang.getInstance().getNickName(name));
    }

    /**
     * A {@code Dig}'s own written text, as its card says it: the {@code SpellDescription} of the
     * dig or of the ability it hangs off, else its trigger's description (Dragonlord Ojutai's dig
     * has none of its own: {@code TrigDig} is the trigger's {@code Execute}). Null when it has
     * neither. The server reads the action the seat takes out of it ({@code arrange.ts}'s
     * {@code digQuestion}).
     */
    static String digText(final SpellAbility dig) {
        final SpellAbility own = dig instanceof WrappedAbility w ? w.getWrappedAbility() : dig;
        for (SpellAbility s = own; s != null; s = s.getParent()) {
            final String said = s.getParam("SpellDescription");
            if (said != null && !said.isBlank()) { return withCardName(said, own.getHostCard()); }
        }
        final String triggered = own.getTrigger() == null ? "" : own.getTrigger().toString();
        return triggered.isBlank() ? null : triggered;
    }

    /** One of a {@code Dig}'s zones, its first card the highest; null for a zone the schema has no word for. */
    private static JsonObject digZone(final String zone, final String position, final JsonObject owner) {
        final JsonObject o = new JsonObject();
        switch (ZoneType.smartValueOf(zone)) {
            case Library:
                o.addProperty("zone", "library");
                o.addProperty("end", Integer.parseInt(position) >= 0 ? "top" : "bottom");
                o.addProperty("first", "top");
                break;
            case Graveyard:
                o.addProperty("zone", "graveyard");
                o.addProperty("end", "top");
                o.addProperty("first", "top");
                break;
            case Hand: o.addProperty("zone", "hand"); return o;
            case Exile: o.addProperty("zone", "exile"); return o;
            case Battlefield: o.addProperty("zone", "battlefield"); return o;
            default: return null;
        }
        if (owner != null) { o.add("owner", owner); }
        return o;
    }

    private static JsonObject destination(final String zone, final boolean onTop, final boolean firstHighest) {
        final JsonObject o = new JsonObject();
        o.addProperty("zone", zone);
        o.addProperty("end", onTop ? "top" : "bottom");
        o.addProperty("first", firstHighest ? "top" : "bottom");
        return o;
    }

    /**
     * Whether the cards being ordered go on top of the library: read off the ability moving them,
     * the effect on this thread's stack matched to the resolving item's ability or one of its
     * sub-abilities, and that effect's own position parameter with its own default — the same
     * expressions the effects pass to {@code GameAction.moveTo} ({@code DigEffect.java:124-125},
     * {@code ChangeZoneEffect}'s and {@code ChangeZoneAllEffect}'s {@code LibraryPosition} with 0,
     * {@code DigUntilEffect}'s {@code RevealedLibraryPosition}, {@code RearrangeTopOfLibraryEffect}'s
     * 0). A {@code Dig} orders its rest for {@code LibraryPosition2}, and its chosen cards (through
     * {@code GameActionUtil.orderCardsByTheirOwners}) for {@code LibraryPosition}. When no such
     * ability is found, Forge's own reading stands: it reverses exactly when it takes the cards to
     * go on top.
     */
    private boolean libraryEndIsTop(final StackTraceElement[] frames, final boolean reversed) {
        Class<?> effect = null;
        boolean byOwners = false;
        for (final StackTraceElement frame : frames) {
            if (forge.game.GameActionUtil.class.getName().equals(frame.getClassName()) && "orderCardsByTheirOwners".equals(frame.getMethodName())) { byOwners = true; }
            final Class<?> c = loaded(frame.getClassName());
            if (c != null && forge.game.ability.SpellAbilityEffect.class.isAssignableFrom(c)) { effect = c; break; }
        }
        final Game game = liveGame();
        if (effect == null || game == null || !game.getStack().isResolving() || game.getStack().isEmpty()) { return reversed; }
        SpellAbility sa = game.getStack().peek().getSpellAbility();
        while (sa != null && (sa.getApi() == null || sa.getApi().getSpellEffect().getClass() != effect)) { sa = sa.getSubAbility(); }
        if (sa == null) { return reversed; }
        final String param;
        final int otherwise;
        switch (sa.getApi()) {
            case RearrangeTopOfLibrary: return true;
            case Dig: param = byOwners ? "LibraryPosition" : "LibraryPosition2"; otherwise = -1; break;
            case DigUntil: param = "RevealedLibraryPosition"; otherwise = 0; break;
            default: param = "LibraryPosition"; otherwise = 0; break;
        }
        final int position = sa.hasParam(param)
                ? forge.game.ability.AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam(param), sa) : otherwise;
        return position >= 0;
    }

    private static Class<?> loaded(final String name) {
        if (!name.startsWith("forge.game.ability.effects.")) { return null; }
        try {
            return Class.forName(name, false, PlayBridge.class.getClassLoader());
        } catch (final ClassNotFoundException e) {
            return null;
        }
    }

    /**
     * Whether a plain reveal ({@code min == max == -1}, {@code AbstractGuiGame.reveal}'s own
     * shape) will leave every one of its library cards at that library's visible top once the
     * resolving ability finishes — read directly off Forge's LIVE state, never off anything
     * synced to the wire yet. A wire-timing read of "has the move already reached this
     * seat's queue" cannot tell a card moving to the bottom (Calibrated Blast's {@code
     * DigUntil}, {@code RevealedLibraryPosition$ -1}) from one Forge simply has not re-synced to
     * THIS seat yet — only one of this match's two seats gets an immediate re-sync (whichever
     * the next ask, the reflexive trigger's target selection, addresses), so a wire-timing read
     * is seat-dependent and exactly as flaky as that schedule.
     *
     * <p>Deliberately narrow, unlike {@link #libraryEndIsTop}'s thread-stack walk (built for
     * {@code order}'s caption, where a GUESSED default is harmless): this reads only the
     * SpellAbility actually resolving right now ({@code game.getStack().peek()}, and its own
     * sub-abilities — never a thread-stack scan, which can land on an unrelated
     * {@code SpellAbilityEffect} elsewhere on the same thread's call chain and answer for the
     * wrong ability entirely. A first version of this method reused that thread-stack walk and
     * reddened Dark Confidant's and Sorin, Grim Nemesis's own reveals in CI (`w67-reveal.spec.ts`,
     * `fx-effects.spec.ts`).
     *
     * <p>Also deliberately narrower than Calibrated Blast's own {@code DigUntil} might suggest:
     * a second version trusted ANY {@code Dig}'s {@code LibraryPosition2} the way {@link
     * #libraryEndIsTop} does for {@code order}'s caption, and that is what actually reddened
     * Dark Confidant — its own script is {@code DB$ Dig | ... | ChangeNum$ All | DestinationZone$
     * Hand}: EVERY dug card leaves the library for the hand, so there is no "rest" for {@code
     * LibraryPosition2} to place at all, and guessing the bottom for it was simply wrong. This
     * version trusts {@code Dig} not at all (the zone that keeps a REST and the zone that moves
     * everything out share the API but not this shape, and telling them apart for all of Dig's
     * params is a bigger survey than this fix), and trusts {@code DigUntil} only once its own
     * {@code RevealedDestination} says the revealed cards are staying in a library at all —
     * Calibrated Blast's own shape, {@code RevealedDestination$ Library | RevealedLibraryPosition$
     * -1}, and nothing broader.
     *
     * <p>Null whenever the top of the stack is not resolving, is not {@code DigUntil} staying in
     * a library (or {@code RearrangeTopOfLibrary}, which by definition always does), or none of
     * {@code choices} is a card currently in a library at all (a hand reveal, Secluded Glen, Fact
     * or Fiction's initial five, Dark Confidant, Sorin's +1, any {@code Dig}) — all of those have
     * no claim this fact is confident enough to make, and the client's own {@code drawsFaceUp}
     * already reads them correctly unaided.
     */
    private Boolean revealStaysAtLibraryTop(final List<?> choices) {
        final Game game = liveGame();
        if (game == null || choices == null || choices.isEmpty() || game.getStack().isEmpty() || !game.getStack().isResolving()) { return null; }
        boolean anyInLibrary = false;
        for (final Object o : choices) {
            if (!(o instanceof CardView cv)) { continue; }
            final forge.game.card.Card c = game.findById(cv.getId());
            if (c != null && c.getZone() != null && c.getZone().is(ZoneType.Library)) { anyInLibrary = true; break; }
        }
        if (!anyInLibrary) { return null; }
        final List<SpellAbility> parts = resolvingParts(game.getStack().peek().getSpellAbility());
        for (final SpellAbility sa : parts) {
            final forge.game.ability.ApiType api = sa.getApi();
            if (api == forge.game.ability.ApiType.RearrangeTopOfLibrary) { return true; }
            if (api == forge.game.ability.ApiType.DigUntil
                    && sa.hasParam("RevealedDestination") && ZoneType.Library == ZoneType.smartValueOf(sa.getParam("RevealedDestination"))) {
                final int position = sa.hasParam("RevealedLibraryPosition")
                        ? forge.game.ability.AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam("RevealedLibraryPosition"), sa) : 0;
                return position >= 0;
            }
        }
        return looksThenMoves(parts) ? Boolean.FALSE : null;
    }

    /**
     * Every part of a resolving ability, in the order its script reads: each sub-ability, and the
     * abilities a part runs by name ({@code Repeat}'s {@code RepeatSubAbility}, a choice's
     * {@code Choices}), each once.
     */
    private static List<SpellAbility> resolvingParts(final SpellAbility root) {
        final List<SpellAbility> out = new ArrayList<>();
        final java.util.Set<SpellAbility> seen = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        final java.util.ArrayDeque<SpellAbility> todo = new java.util.ArrayDeque<>();
        if (root != null) { todo.push(root); }
        while (!todo.isEmpty()) {
            final SpellAbility sa = todo.pop();
            if (!seen.add(sa)) { continue; }
            out.add(sa);
            final List<SpellAbility> next = new ArrayList<>(sa.getAdditionalAbilities().values());
            for (final List<? extends SpellAbility> list : sa.getAdditionalAbilityLists().values()) { next.addAll(list); }
            if (sa.getSubAbility() != null) { next.add(sa.getSubAbility()); }
            for (int i = next.size() - 1; i >= 0; i--) { todo.push(next.get(i)); }
        }
        return out;
    }

    /**
     * A look ({@code PeekAndReveal}) at a library's top whose resolution goes on to move library
     * cards: Lim-Dûl's Vault puts the five it looked at on the bottom each time its life is paid,
     * Domri Rade puts the creature it looked at into its hand. The look's cards are about to leave
     * the top, so the board's library is not where they are seen. A {@code Dig} that reveals what
     * it digs is no look of this kind (Dark Confidant: its reveal is the Dig's own), so a chain
     * with one says nothing.
     */
    private static boolean looksThenMoves(final List<SpellAbility> parts) {
        boolean looked = false;
        for (final SpellAbility sa : parts) {
            final forge.game.ability.ApiType api = sa.getApi();
            if (api == forge.game.ability.ApiType.PeekAndReveal) {
                looked = true;
            } else if (api == forge.game.ability.ApiType.Dig && !sa.hasParam("NoLooking")) {
                return false;
            } else if (looked && (api == forge.game.ability.ApiType.Dig || api == forge.game.ability.ApiType.ChangeZone
                    || api == forge.game.ability.ApiType.Mill || api == forge.game.ability.ApiType.DigUntil)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Whether this reveal is the front half of a discard this seat chooses: Forge's {@code DiscardEffect}
     * in a {@code Reveal…YouChoose}/{@code Look…YouChoose} mode (Thoughtseize, Duress) reveals the hand
     * and then, with the same resolving ability, asks its activator to choose from the valid cards
     * (DiscardEffect.java, the {@code YouChoose} branch). True only when that ask will come: this seat
     * activated it, the revealed cards are in a hand that can be discarded from, and some card in it is
     * valid for {@code DiscardValid}. The server holds the reveal for that choice instead of timing it.
     */
    private boolean revealChoiceFollows(final List<?> choices) {
        final Game game = liveGame();
        if (game == null || choices == null || choices.isEmpty() || game.getStack().isEmpty() || !game.getStack().isResolving()) { return false; }
        final forge.game.player.Player me = liveSelf(game);
        if (me == null) { return false; }
        forge.game.player.Player owner = null;
        for (final Object o : choices) {
            if (!(o instanceof CardView cv)) { return false; }
            final forge.game.card.Card c = game.findById(cv.getId());
            if (c == null || c.getZone() == null || !c.getZone().is(ZoneType.Hand)) { return false; }
            if (owner == null) { owner = c.getZone().getPlayer(); }
            else if (owner != c.getZone().getPlayer()) { return false; }
        }
        if (owner == null) { return false; }
        for (SpellAbility sa = game.getStack().peek().getSpellAbility(); sa != null; sa = sa.getSubAbility()) {
            if (sa.getApi() != ApiType.Discard) { continue; }
            final String mode = sa.getParamOrDefault("Mode", "");
            if (!(mode.startsWith("Reveal") || mode.startsWith("Look")) || !mode.endsWith("YouChoose")) { continue; }
            if (sa.getActivatingPlayer() != me || !owner.canDiscardBy(sa, true)) { return false; }
            final forge.game.card.Card source = sa.getHostCard();
            final int numCards = sa.hasParam("NumCards") ? AbilityUtils.calculateAmount(source, sa.getParam("NumCards"), sa) : 1;
            final forge.game.card.CardCollection valid = forge.game.card.CardLists.getValidCards(
                    owner.getCardsIn(ZoneType.Hand), sa.getParamOrDefault("DiscardValid", "Card"), source.getController(), source, sa);
            return numCards > 0 && !valid.isEmpty();
        }
        return false;
    }

    @Override
    public List<PaperCard> sideboard(final CardPool sideboard, final CardPool main, final String message) {
        final JsonObject o = PlayBridge.line("unsupported");
        o.addProperty("seat", seat);
        o.addProperty("method", "sideboard");
        emit(o);
        return null;
    }

    /**
     * Forge's {@code Player.assignCompanion} (Player.java:3105) asks for a companion as an optional
     * choice and then moves whatever comes back without checking for none: a "None" threw inside
     * {@code moveTo} and the game thread died, the game frozen at its first frame (the operator,
     * 2026-10-17: "Choose a companion, None. Completely deadlocked the game"). And "None" was all a
     * seat could pick: the companions are sideboard cards, which Forge's net client never tracked
     * ({@code TrackableSerializer.resolve}: "Could not resolve IdRef"), so the list arrived here as
     * nulls. Known by Forge's own message, the one thing this GUI call is given that says what is
     * being chosen.
     */
    static boolean isCompanionChoice(final String title) {
        return title != null && title.equals(forge.util.Localizer.getInstance().getMessage("lblChooseACompanion"));
    }

    /**
     * The companions {@code Player.assignCompanion} offers this seat, read off the live game by
     * Forge's own rules there (Player.java:3105-3163), in its order. Empty when the game cannot be
     * read.
     */
    private List<forge.game.card.Card> companionsOffered() {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        final List<forge.game.card.Card> out = new ArrayList<>();
        if (mine == null) { return out; }
        boolean uniqueNames = true;
        final Set<String> names = new java.util.HashSet<>();
        final Set<forge.card.CardType.CoreType> types = java.util.EnumSet.allOf(forge.card.CardType.CoreType.class);
        for (final forge.game.card.Card c : forge.game.card.CardLists.getNotType(mine.getCardsIn(ZoneType.Library), "Land")) {
            if (uniqueNames && !names.add(c.getName())) { uniqueNames = false; }
            types.retainAll(c.getPaperCard().getRules().getType().getCoreTypes());
        }
        final int deckSize = mine.getCardsIn(ZoneType.Library).size();
        final int minSize = game.getMatch().getRules().getGameType().getDeckFormat().getMainRange().getMinimum();
        for (final forge.game.card.Card c : mine.getCardsIn(ZoneType.Sideboard)) {
            for (final forge.game.keyword.KeywordInterface inst : c.getKeywords(forge.game.keyword.Keyword.COMPANION)) {
                if (!(inst instanceof forge.game.keyword.Companion k)) { continue; }
                final boolean legal = !k.hasSpecialRestriction()
                        ? mine.deckMatchesDeckRestriction(c, k.getDeckRestriction())
                        : switch (k.getSpecialRules()) {
                            case "UniqueNames" -> uniqueNames;
                            case "UniqueManaSymbols" -> mine.allCardsUniqueManaSymbols();
                            case "DeckSizePlus20" -> deckSize >= minSize + 20;
                            case "SharesCardType" -> !types.isEmpty();
                            default -> false;
                        };
                if (legal) { out.add(c); }
            }
        }
        return out;
    }

    /**
     * The companion question, as the seat can answer it: a required {@code getChoices} naming each
     * companion offered. Required, because Forge cannot take none; and choosing one obliges
     * nothing, since it waits in the command zone until its owner pays to take it. The reply is the
     * engine's own card view, which Forge's server matches by id ({@code TrackableObject.equals}).
     * Null when the offer read off the game is not the one Forge made, so the caller asks as before.
     */
    private GameEntityView chooseCompanion(final String title, final int offeredCount) {
        final List<forge.game.card.Card> offered = companionsOffered();
        if (offered.size() != offeredCount) {
            System.err.println("[bridge] companion: Forge offered " + offeredCount + ", the game reads " + offered.size());
            return null;
        }
        final List<String> labels = new ArrayList<>();
        for (final forge.game.card.Card c : offered) { labels.add(c.getName()); }
        final List<String> picked = choiceAsk(title, 1, 1, labels, null, null, null);
        final int at = picked == null || picked.isEmpty() ? 0 : Math.max(0, labels.indexOf(picked.get(0)));
        return offered.get(at).getView();
    }

    @Override
    public GameEntityView chooseSingleEntityForEffect(final String title, final List<? extends GameEntityView> optionList,
                                                     final DelayedReveal delayedReveal, final boolean isOptional) {
        if (isCompanionChoice(title) && !optionList.isEmpty()) {
            final GameEntityView companion = chooseCompanion(title, optionList.size());
            if (companion != null) { return companion; }
        }
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("chooseSingleEntityForEffect", f);
        offer(ask, optionList);
        f.addProperty("title", BridgeJson.str(title));
        f.add("optionList", BridgeJson.refs(optionList));
        f.add("delayedReveal", BridgeJson.delayedReveal(delayedReveal));
        f.addProperty("isOptional", isOptional);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? null : (GameEntityView) lookup(ask, r);
    }

    @Override
    public List<GameEntityView> chooseEntitiesForEffect(final String title, final List<? extends GameEntityView> optionList,
                                                        final int min, final int max, final DelayedReveal delayedReveal) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("chooseEntitiesForEffect", f);
        offer(ask, optionList);
        f.addProperty("title", BridgeJson.str(title));
        f.add("optionList", BridgeJson.refs(optionList));
        f.addProperty("min", min);
        f.addProperty("max", max);
        f.add("delayedReveal", BridgeJson.delayedReveal(delayedReveal));
        final JsonObject dig = digZones(delayedReveal);
        if (dig != null) { f.add("dig", dig); }
        final SpellAbility search = searching;
        final JsonArray rules = search == null ? null : BoardFacts.orNull("searchRules", () -> searchRules(search, optionList, max));
        if (rules != null) { f.add("rules", rules); }
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final List<GameEntityView> out = new ArrayList<>();
        for (final JsonElement e : r.getAsJsonArray()) { out.add((GameEntityView) lookup(ask, e)); }
        return out;
    }

    @Override
    public List<CardView> manipulateCardList(final String title, final Iterable<CardView> cards,
                                             final Iterable<CardView> manipulable, final boolean toTop,
                                             final boolean toBottom, final boolean toAnywhere) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("manipulateCardList", f);
        offer(ask, cards);
        f.addProperty("title", BridgeJson.str(title));
        f.add("cards", BridgeJson.refs(cards));
        f.add("manipulable", BridgeJson.refs(manipulable));
        f.addProperty("toTop", toTop);
        f.addProperty("toBottom", toBottom);
        f.addProperty("toAnywhere", toAnywhere);
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final List<CardView> out = new ArrayList<>();
        for (final JsonElement e : r.getAsJsonArray()) { out.add((CardView) lookup(ask, e)); }
        return out;
    }

    @Override
    public SpellAbilityView getAbilityToPlay(final CardView hostCard, final List<SpellAbilityView> abilities,
                                             final ITriggerEvent triggerEvent) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("getAbilityToPlay", f);
        offer(ask, abilities);
        f.add("hostCard", BridgeJson.ref("card", hostCard.getId()));
        final JsonArray offered = BridgeJson.labelledAbilities(abilities);
        faceAbilities(hostCard, offered);
        landFacts(hostCard, abilities, f, offered);
        manaFacts(abilities, offered);
        spellCosts(abilities, offered);
        f.add("abilities", offered);
        withheld(hostCard, abilities, f);
        f.add("triggerEvent", JsonNull.INSTANCE);
        pickedManaMarks = null;
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        pickedManaMarks = marksOfPick(offered, r);
        return (SpellAbilityView) lookup(ask, r);
    }

    /**
     * The abilities of a permanent Forge left off this offer, as {@code withheld}, each with its label
     * and {@code at}, its place among the abilities the picker lists for that card. Never an answer:
     * the reply is read off {@code abilities} alone. Left out when nothing is withheld.
     * <ul>
     * <li>A planeswalker: the loyalty abilities it cannot pay or may not activate now (Karn
     * Liberated's −3 at 1 loyalty). The operator, 2026-11-27: "for karn, and all planeswalkers …
     * show all abilities every time but only make the ones that are payable clickable."</li>
     * <li>A land or another mana source, clicked at priority: its non-mana abilities Forge cannot
     * take now (Raging Ravine's animation with two lands out), among its abilities on the
     * battlefield. A click that offered its mana alone was answered with no question and tapped it;
     * withheld, the click is a question, so the seat sees every choice the source has, the ones it
     * cannot take greyed. Never inside a payment, which offers mana abilities only.</li>
     * </ul>
     */
    private void withheld(final CardView hostCard, final List<SpellAbilityView> abilities, final JsonObject f) {
        final Game game = liveGame();
        if (game == null) { return; }
        try {
            final forge.game.card.Card host = game.findById(hostCard.getId());
            if (host == null || !host.isInPlay()) { return; }
            final java.util.Set<Integer> offered = new java.util.HashSet<>();
            for (final SpellAbilityView v : abilities) { offered.add(v.getId()); }
            final JsonArray out = host.isPlaneswalker() ? withheldOf(host, offered, SpellAbility::isPwAbility, sa -> true)
                : myInput() instanceof forge.gamemodes.match.input.InputPassPriority && isManaSource(host)
                    ? withheldOf(host, offered, SeatGui::onBattlefield, sa -> !sa.isManaAbility())
                : new JsonArray();
            if (!out.isEmpty()) { f.add("withheld", out); }
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] withheld: could not read the card's abilities (" + ex + ")");
        }
    }

    /**
     * Each of {@code host}'s {@code listed} abilities that {@code may} name and the offer left out, as a
     * ref with its label and {@code at}, its place among the listed ones in card order.
     */
    private static JsonArray withheldOf(final forge.game.card.Card host, final java.util.Set<Integer> offered,
                                        final java.util.function.Predicate<SpellAbility> listed, final java.util.function.Predicate<SpellAbility> may) {
        final JsonArray out = new JsonArray();
        int at = 0;
        for (final SpellAbility sa : host.getSpellAbilities()) {
            if (!listed.test(sa)) { continue; }
            if (!offered.contains(sa.getId()) && may.test(sa)) {
                final JsonObject r = BridgeJson.ref("spellAbility", sa.getId());
                r.addProperty("label", BridgeJson.str(sa.getView().toString()));
                r.addProperty("at", at);
                out.add(r);
            }
            at += 1;
        }
        return out;
    }

    /** An ability activated from the battlefield: what a click on the permanent can play (a cycling or channel land's own is played from the hand). */
    static boolean onBattlefield(final SpellAbility sa) {
        return sa.isActivatedAbility() && (sa.getRestrictions() == null || sa.getRestrictions().getZone() == ZoneType.Battlefield);
    }

    /** A land, or a permanent with a mana ability: a click on it may tap it for mana. */
    private static boolean isManaSource(final forge.game.card.Card host) {
        if (host.isLand()) { return true; }
        for (final SpellAbility sa : host.getSpellAbilities()) {
            if (sa.isManaAbility() && onBattlefield(sa)) { return true; }
        }
        return false;
    }

    /**
     * Names each offered ability's face ({@code face}) when they come from more than one: an
     * adventure (Bonecrusher Giant or Stomp), a modal double-faced card (Shatterskull Smashing or
     * its land), a split card (Fire or Ice), a Room's two locked doors. Forge offers these as one {@code getAbilityToPlay}
     * whose labels do not say which face is which, so the seat could not draw the faces to pick
     * from (the operator, 2026-10-17: "flip cards should show both art and let you pick
     * left/right"). Read off each of the card's abilities, by id, from its own face; left out when any
     * offered ability is on none of them, or all are on one face.
     */
    private void faceAbilities(final CardView hostCard, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        try {
            final forge.game.card.Card host = game.findById(hostCard.getId());
            if (host == null) { return; }
            final Map<Integer, String> faceOf = new HashMap<>();
            // An ability's own face: a split card's halves are on its combined face too.
            for (final forge.card.CardStateName name : host.getStates()) {
                for (final SpellAbility sa : host.getState(name).getSpellAbilities()) {
                    final forge.game.card.CardState own = sa.getCardState();
                    if (own != null) { faceOf.putIfAbsent(sa.getId(), own.getName()); }
                }
            }
            // A Room's unlock abilities are on no face's list: the card keeps one per door
            // (`Card.getUnlockAbility`), and it is that door's face.
            if (host.isRoom()) {
                for (final forge.card.CardStateName door : new forge.card.CardStateName[] { forge.card.CardStateName.LeftSplit, forge.card.CardStateName.RightSplit }) {
                    if (host.hasState(door)) { faceOf.putIfAbsent(host.getUnlockAbility(door).getId(), host.getState(door).getName()); }
                }
            }
            final List<String> faces = new ArrayList<>();
            for (final JsonElement e : offered) {
                final String face = faceOf.get(e.getAsJsonObject().get("id").getAsInt());
                if (face == null) { return; }
                faces.add(face);
            }
            if (new java.util.HashSet<>(faces).size() < 2) { return; }
            for (int i = 0; i < offered.size(); i++) { offered.get(i).getAsJsonObject().addProperty("face", faces.get(i)); }
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] faceAbilities: could not read the card's faces (" + ex + ")");
        }
    }

    /**
     * What the offer says about a LAND card, which its labels cannot: {@code hostLand} with the
     * zone the card is in, when the clicked card is a land by its current types, and
     * {@code playsLand} on the ability that plays it ({@link SpellAbility#isLandAbility()}).
     * {@code @hadoku/shared}'s {@code selfAnswer} reads them: one offer from a land off the
     * battlefield that does not play it (Cycling once the land drop is used) is a question, so
     * a click cannot cycle a land the seat meant to play.
     *
     * The ability is read through {@code PlayerControllerHuman.spellViewCache}, the map Forge
     * just built for this very offer: a land played by a may-play effect is a fresh copy whose id
     * is on none of the card's own abilities. Left out entirely when any of it cannot be read.
     */
    private void landFacts(final CardView hostCard, final List<SpellAbilityView> abilities, final JsonObject f, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        try {
            final forge.game.card.Card host = game.findById(hostCard.getId());
            if (host == null || !host.isLand() || host.getZone() == null) { return; }
            final Map<SpellAbilityView, SpellAbility> cache = offerCache(game, abilities);
            if (cache == null) { return; }
            for (int i = 0; i < abilities.size(); i++) {
                final SpellAbility sa = cache.get(abilities.get(i));
                if (sa == null) { return; }
                if (sa.isLandAbility()) { offered.get(i).getAsJsonObject().addProperty("playsLand", true); }
            }
            final JsonObject land = new JsonObject();
            land.addProperty("zone", host.getZone().getZoneType().name());
            f.add("hostLand", land);
        } catch (final ReflectiveOperationException | RuntimeException ex) {
            System.err.println("[bridge] landFacts: could not read the offer (" + ex + ")");
        }
    }

    /**
     * The costs and rules of the mana ability this seat just chose ({@link #manaOf}'s marks), for the
     * colour question Forge asks next about the same ability: that question (a list of colours, or the
     * two-colour yes/no) carries none of them, and City of Brass's 1 damage belongs on each colour
     * (the operator, 2026-11-05: "city of brass should show the red (1) on all 5 colors"). Taken by
     * the next producing colour question, dropped by any other prompt.
     */
    private volatile JsonObject pickedManaMarks;

    /** The card this seat last clicked: the mana source a payment activates without asking which ability. */
    private volatile int clickedCard = -1;

    /**
     * The marks for a colour question no pick came before ({@link #pickedManaMarks} is null): inside a
     * payment Forge activates a source's one mana ability without asking (City of Brass paying), so the
     * source is the card just clicked, and its one mana ability is the one asking.
     */
    private JsonObject marksOfClicked() {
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
            final JsonObject mana = manaOf(only, "");
            final JsonObject marks = new JsonObject();
            for (final String k : MARKS) { if (mana.has(k)) { marks.add(k, mana.get(k)); } }
            return marks.size() == 0 ? null : marks;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] marksOfClicked: could not read card " + clickedCard + " (" + ex + ")");
            return null;
        }
    }

    private static final String[] MARKS = { "life", "damage", "cost", "counter", "sacrifice", "tapType", "spendOnly" };

    private static JsonObject marksOfPick(final JsonArray offered, final JsonElement reply) {
        if (reply == null || !reply.isJsonObject() || !reply.getAsJsonObject().has("id")) { return null; }
        final int id = reply.getAsJsonObject().get("id").getAsInt();
        for (final JsonElement e : offered) {
            final JsonObject o = e.getAsJsonObject();
            if (o.get("id").getAsInt() != id || !o.has("mana")) { continue; }
            final JsonObject mana = o.getAsJsonObject("mana");
            final JsonObject marks = new JsonObject();
            for (final String k : MARKS) { if (mana.has(k)) { marks.add(k, mana.get(k)); } }
            return marks.size() == 0 ? null : marks;
        }
        return null;
    }

    /** The map Forge built for this very offer ({@code PlayerControllerHuman.spellViewCache}) from views to its abilities, or null. */
    @SuppressWarnings("unchecked")
    private Map<SpellAbilityView, SpellAbility> offerCache(final Game game, final List<SpellAbilityView> abilities) throws ReflectiveOperationException {
        for (final forge.game.player.Player p : game.getPlayers()) {
            if (!(p.getController() instanceof PlayerControllerHuman human)) { continue; }
            final Map<SpellAbilityView, SpellAbility> own =
                (Map<SpellAbilityView, SpellAbility>) field(human, PlayerControllerHuman.class, "spellViewCache");
            if (own != null && own.keySet().containsAll(abilities)) { return own; }
        }
        return null;
    }

    /**
     * What each offered MANA ability makes and what it costs ({@code mana}), read off Forge's own
     * ability, so the seat's ring draws every result of a mana source at the click (the operator,
     * 2026-11-05: "ideally it's a custom visual and it appears directly on the mouse-cursor").
     * Forge asks in two steps (this offer, then the colour inside the ability); the ring answers
     * both from one pick, so it must know the colours before Forge asks for them.
     *
     * <ul>
     * <li>{@code makes}: the fixed result, colour letters ({@code "WU"} for a bounce land);
     *     {@code choose}: the colours one is chosen from ({@code "WUBRG"} for any colour);
     *     {@code reflects}: the colours come from other lands, and Forge asks for them next.</li>
     * <li>{@code amount}: how many of it now (an {@code Amount$ X} counts what it counts).</li>
     * <li>{@code combination}: the amount is split among {@code choose} ({@code assignGenericAmount}):
     *     a filter land's pair, Cascading Cataracts' five.</li>
     * <li>{@code cost}: mana paid first, in Forge's notation; {@code life}; {@code counter}, the
     *     counter type removed; {@code sacrifice} ({@code self}, or the type sacrificed);
     *     {@code tapType}, the type of permanent tapped.</li>
     * <li>{@code damage}: what the source deals its controller for the tap, from its own
     *     sub-ability or its tap trigger ({@code Defined$ You}).</li>
     * <li>{@code spendOnly}: the mana has a spending rule ({@code creature} or {@code other}).</li>
     * </ul>
     * Left off an ability it cannot read: the ring then draws that ability by its label.
     */
    private void manaFacts(final List<SpellAbilityView> abilities, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        final Map<SpellAbilityView, SpellAbility> cache;
        try {
            cache = offerCache(game, abilities);
        } catch (final ReflectiveOperationException | RuntimeException ex) {
            System.err.println("[bridge] manaFacts: could not read the offer (" + ex + ")");
            return;
        }
        if (cache == null) { return; }
        final List<SpellAbility> sas = new ArrayList<>();
        for (final SpellAbilityView v : abilities) { sas.add(cache.get(v)); }
        manaFactsOf(sas, offered);
    }

    /**
     * What each offered SPELL costs to cast that way ({@code cost}), in Forge's own notation
     * ({@code Cost.toSimpleString}). Forge's label for a spell is its description alone
     * ({@code SpellAbility.toUnsuppressedString}): an activated ability's label starts with its
     * cost, a spell's never does, so the ways to cast one card read alike. Baleful Mastery's two
     * (CoffeeTraveler, 2026-11-27: "doesn't allow you to cast it for 4") were both "If the {1}{B}
     * cost was paid, an opponent draws a card. Exile target creature or planeswalker." and the
     * {3}{B} cast said its cost nowhere. Abilities that are not spells carry their cost in the
     * label already and get nothing here.
     */
    private void spellCosts(final List<SpellAbilityView> abilities, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        final Map<SpellAbilityView, SpellAbility> cache;
        try {
            cache = offerCache(game, abilities);
        } catch (final ReflectiveOperationException | RuntimeException ex) {
            System.err.println("[bridge] spellCosts: could not read the offer (" + ex + ")");
            return;
        }
        if (cache == null) { return; }
        for (int i = 0; i < abilities.size(); i++) {
            final SpellAbility sa = cache.get(abilities.get(i));
            if (sa == null || !sa.isSpell() || sa.getPayCosts() == null) { continue; }
            final String cost = sa.getPayCosts().toSimpleString();
            if (!cost.isEmpty()) { offered.get(i).getAsJsonObject().addProperty("cost", cost); }
        }
    }

    /** {@link #manaFacts} for abilities already in hand: {@code offered.get(i)} is {@code sas.get(i)}'s ref. */
    private void manaFactsOf(final List<SpellAbility> sas, final JsonArray offered) {
        final String owed = owedInPayment();
        final forge.game.mana.ManaCostBeingPaid paying = paymentCost();
        final forge.game.player.Player payer = paying == null ? null : paymentPayer();
        for (int i = 0; i < sas.size(); i++) {
            final SpellAbility sa = sas.get(i);
            if (sa == null || !sa.isManaAbility() || sa.getManaPart() == null) { continue; }
            try {
                final JsonObject mana = manaOf(sa, owed);
                if (paying != null && payer != null && !paysAny(mana, paying, payer)) { mana.addProperty("paysNothing", true); }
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
                if (cost.needsColor(forge.card.mana.ManaAtom.MANATYPES[i], payer.getManaPool())) { out.append(poolLetter(i)); }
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
     * Whether any mana an ability makes pays some part of the open payment, by Forge's own test
     * ({@code ManaCostBeingPaid.isAnyPartPayableWith}): Breeding Pool's {U} pays nothing of Birds of
     * Paradise's {G}, and the ring greys it out. A reflecting source is never judged here.
     */
    private static boolean paysAny(final JsonObject mana, final forge.game.mana.ManaCostBeingPaid cost, final forge.game.player.Player payer) {
        if (mana.has("reflects")) { return true; }
        // Any mana pays generic still owed; otherwise only a type the cost still needs, by the test
        // InputPayMana itself uses for what is owed (needsColor; isAnyPartPayableWith read the pool's
        // colour conversions and let Tundra's {U} through for an owed {W}).
        if (cost.getGenericManaAmount() > 0) { return true; }
        final String letters = mana.has("choose") ? mana.get("choose").getAsString() : mana.has("makes") ? mana.get("makes").getAsString() : "";
        for (final char c : letters.toCharArray()) {
            final byte type = c == 'C' ? forge.card.mana.ManaAtom.COLORLESS : MagicColor.fromName(c);
            if (cost.needsColor(type, payer.getManaPool())) { return true; }
        }
        return letters.isEmpty();
    }

    /** {@code owed}: {@link #owedInPayment}; an ability that can make some of it offers just those colours, as Forge will. */
    private static JsonObject manaOf(final SpellAbility sa, final String owed) {
        final forge.game.spellability.AbilityManaPart mp = sa.getManaPart();
        final forge.game.card.Card host = sa.getHostCard();
        final JsonObject m = new JsonObject();
        if (sa.getApi() == ApiType.ManaReflected) {
            m.addProperty("reflects", true);
        } else if (mp.isComboMana() || mp.isAnyMana()) {
            String choose = (mp.isComboMana() ? mp.getComboColors(sa) : "W U B R G").replace(" ", "");
            final StringBuilder express = new StringBuilder();
            for (final char c : choose.toCharArray()) { if (owed.indexOf(c) >= 0) { express.append(c); } }
            if (express.length() > 0 && !(mp.isComboMana() && sa.hasParam("Amount"))) { choose = express.toString(); }
            m.addProperty("choose", choose);
        } else {
            m.addProperty("makes", mp.mana(sa).replace(" ", ""));
        }
        final int amount = sa.hasParam("Amount") ? AbilityUtils.calculateAmount(host, sa.getParam("Amount"), sa) : 1;
        m.addProperty("amount", amount);
        if (mp.isComboMana() && (amount > 1 || "X".equals(sa.getParam("Amount"))) && !sa.hasParam("Each")) { m.addProperty("combination", true); }
        for (final forge.game.cost.CostPart part : sa.getPayCosts().getCostParts()) {
            if (part instanceof forge.game.cost.CostPartMana cm) {
                if (!cm.getMana().isNoCost()) { m.addProperty("cost", cm.getMana().toString()); }
            } else if (part instanceof forge.game.cost.CostPayLife) {
                m.addProperty("life", part.getAbilityAmount(sa));
            } else if (part instanceof forge.game.cost.CostRemoveCounter rc) {
                m.addProperty("counter", rc.counter.getName().toLowerCase(java.util.Locale.ROOT));
            } else if (part instanceof forge.game.cost.CostSacrifice) {
                m.addProperty("sacrifice", part.payCostFromSource() ? "self" : part.getType());
            } else if (part instanceof forge.game.cost.CostTapType) {
                m.addProperty("tapType", part.getType());
            }
        }
        int damage = 0;
        for (SpellAbility sub = sa.getSubAbility(); sub != null; sub = sub.getSubAbility()) {
            damage += damageToYou(host, sub);
        }
        for (final forge.game.trigger.Trigger t : host.getTriggers()) {
            final forge.game.trigger.TriggerType mode = t.getMode();
            if (mode != forge.game.trigger.TriggerType.Taps && mode != forge.game.trigger.TriggerType.TapsForMana) { continue; }
            final SpellAbility run = t.ensureAbility();
            if (run != null) { damage += damageToYou(host, run); }
        }
        if (damage > 0) { m.addProperty("damage", damage); }
        final String rule = mp.getManaRestrictions();
        if (rule != null && !rule.isEmpty()) { m.addProperty("spendOnly", rule.contains("Creature") ? "creature" : "other"); }
        return m;
    }

    /** Damage this ability deals its controller ({@code DealDamage} with {@code Defined$ You}), or 0. */
    private static int damageToYou(final forge.game.card.Card host, final SpellAbility sa) {
        if (sa.getApi() != ApiType.DealDamage || !"You".equals(sa.getParam("Defined")) || !sa.hasParam("NumDmg")) { return 0; }
        return AbilityUtils.calculateAmount(host, sa.getParam("NumDmg"), sa);
    }

    @Override
    public Map<CardView, Integer> assignCombatDamage(final CardView attacker, final List<CardView> blockers,
                                                     final int damage, final GameEntityView defender,
                                                     final boolean overrideOrder, final boolean maySkip) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("assignCombatDamage", f);
        offer(ask, blockers);
        offer(ask, Collections.singletonList(attacker));
        f.add("attacker", BridgeJson.ref("card", attacker.getId()));
        f.add("blockers", BridgeJson.refs(blockers));
        f.addProperty("damage", damage);
        f.add("defender", BridgeJson.refOrNull(defender));
        f.addProperty("overrideOrder", overrideOrder);
        f.addProperty("maySkip", maySkip);
        combatFacts(f, attacker, blockers, defender);
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final Map<CardView, Integer> out = new LinkedHashMap<>();
        for (final JsonElement e : r.getAsJsonArray()) {
            final JsonObject o = e.getAsJsonObject();
            out.put((CardView) lookup(ask, o.get("target")), o.get("amount").getAsInt());
        }
        return out;
    }

    /**
     * Forge's own combat facts for a damage assignment, read off the views exactly as its
     * dialog reads them (`VAssignCombatDamage`'s constructor and `getDamageToKill`): the damage
     * that kills each blocker (`LethalDamage`; a planeswalker's loyalty, a battle's defense,
     * 1 when the attacker has deathtouch), whether damage may go past them to the defender
     * (trample, with a defender), and whether the attacker may divide as it chooses.
     */
    private void combatFacts(final JsonObject f, final CardView attacker, final List<CardView> blockers,
                             final GameEntityView defender) {
        final CardView.CardStateView a = attacker.getCurrentState();
        final boolean deathtouch = a.hasDeathtouch();
        final JsonArray lethal = new JsonArray();
        for (final CardView b : blockers) {
            final CardView.CardStateView s = b.getCurrentState();
            int kill = Math.max(0, b.getLethalDamage());
            if (s.getType().isPlaneswalker()) { kill = Integer.parseInt(s.getLoyalty()); }
            else if (s.getType().isBattle()) { kill = Integer.parseInt(s.getDefense()); }
            else if (deathtouch) { kill = Math.min(kill, 1); }
            lethal.add(kill);
        }
        f.add("lethal", lethal);
        f.addProperty("trample", defender != null && a.hasTrample());
        f.addProperty("divide", a.hasDivideDamage());
    }

    @Override
    public Map<Object, Integer> assignGenericAmount(final CardView effectSource, final Map<Object, Integer> target,
                                                    final int amount, final boolean atLeastOne, final String amountLabel) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("assignGenericAmount", f);
        f.add("effectSource", BridgeJson.ref("card", effectSource.getId()));
        final JsonArray entries = new JsonArray();
        for (final Map.Entry<Object, Integer> e : target.entrySet()) {
            final JsonObject entry = new JsonObject();
            final JsonObject key = new JsonObject();
            final Object k = e.getKey();
            // A mana combination (PlayerControllerHuman.specifyManaCombo) keys the map by
            // MagicColor.Color, not by the Byte IGuiGame's doc still names.
            if (k instanceof MagicColor.Color c) {
                key.addProperty("target", "manaColor");
                key.addProperty("color", c.getColorMask());
                ask.byKey.put("manaColor:" + c.getColorMask(), k);
            } else {
                key.addProperty("target", "entity");
                key.add("ref", BridgeJson.refOf(k));
                ask.byKey.put(refKey(k), k);
            }
            entry.add("key", key);
            entry.addProperty("amount", e.getValue() == null ? 0 : e.getValue());
            entries.add(entry);
        }
        f.add("target", entries);
        f.addProperty("amount", amount);
        f.addProperty("atLeastOne", atLeastOne);
        f.addProperty("amountLabel", BridgeJson.str(amountLabel));
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final Map<Object, Integer> out = new LinkedHashMap<>();
        for (final JsonElement e : r.getAsJsonArray()) {
            final JsonObject o = e.getAsJsonObject();
            final JsonObject key = o.getAsJsonObject("key");
            final Object k = "manaColor".equals(key.get("target").getAsString())
                    ? ask.byKey.get("manaColor:" + key.get("color").getAsByte())
                    : lookup(ask, key.get("ref"));
            out.put(k, o.get("amount").getAsInt());
        }
        return out;
    }

    // ------------------------------------ the rest: nothing a browser draws

    @Override protected void updateCurrentPlayer(final PlayerView player) { }
    @Override public boolean isUiSetToSkipPhase(final PlayerView playerTurn, final PhaseType phase) { return false; }
    @Override public void showCombat() { }
    @Override public void alertUser() { }
    @Override public void updatePhase(final boolean saveState) { }
    @Override public void updateTurn(final PlayerView player) { }
    @Override public void updatePlayerControl() { }
    @Override public void enableOverlay() { }
    @Override public void disableOverlay() { }
    @Override public void showManaPool(final PlayerView player) { }
    @Override public void hideManaPool(final PlayerView player) { }
    @Override public void updateStack() { }
    @Override public void updateZones(final Iterable<PlayerZoneUpdate> zonesToUpdate) { }
    @Override public void updateCards(final Iterable<CardView> cards) { }
    @Override public void updateManaPool(final Iterable<PlayerView> manaPoolUpdate) { }
    @Override public void updateLives(final Iterable<PlayerView> livesUpdate) { }
    @Override public void updateShards(final Iterable<PlayerView> shardsUpdate) { }
    @Override public void setPanelSelection(final CardView hostCard) { }
    @Override public void setCard(final CardView card) { }
    @Override public void setPlayerAvatar(final LobbyPlayer player, final IHasIcon ihi) { }

    /**
     * Forge's Cancel on this seat's open mana payment, and on nothing else: the server's
     * auto-cancel of a cost Forge says cannot be paid ({@code match.ts}'s
     * {@code maybeCancelUnpayable}). A plain {@code selectButtonCancel} lands on whatever input
     * is open by the time it arrives, and a payment Auto was already paying ends before then,
     * so the press became the next priority window's End Turn (af57, run 39163377412: Brainstorm
     * paid, then alice yielded the turn). Pressed on the payment itself, read now: not one that
     * is paid, finished, or being paid by Auto.
     */
    void cancelPayment() {
        final Object open = myInput();
        if (!(open instanceof InputPayMana pay)) {
            System.err.println("[bridge] cancel-payment: seat " + seat + " has no open payment (" + open + "), nothing pressed");
            return;
        }
        try {
            final boolean paid = pay.isPaid() || ((forge.game.mana.ManaCostBeingPaid) field(pay, InputPayMana.class, "manaCost")).isPaid();
            if (paid || (Boolean) field(pay, InputPayMana.class, "locked")) {
                System.err.println("[bridge] cancel-payment: seat " + seat + "'s payment is " + (paid ? "paid" : "being paid by Auto") + ", nothing pressed");
                return;
            }
        } catch (final ReflectiveOperationException e) {
            throw new IllegalStateException("cancel-payment: could not read the open payment", e);
        }
        pay.selectButtonCancel();
    }

    /**
     * Cancel on the bar Forge shows while this seat yields ("Yielding until end of turn"): the
     * yield ends now, as Forge's own {@code InputLockUI.selectButtonCancel} ends it
     * ({@code YieldController.clearActiveYieldAndDispatch}). That bar stands with no input of
     * the seat's waiting, and Forge's ActGate holds a press until one does, up to five seconds
     * apiece: re-armed at every phase, the presses queued, and every later act of the seat,
     * a concede among them, waited behind them (monkey run 42340666519). Returns whether it
     * ended a yield; anything else, or a yield that did not end, goes to Forge as it came.
     */
    private boolean cancelYield() {
        final PlayerControllerHuman human = liveHuman();
        if (human == null) { return false; }
        final Input open = human.getInputQueue().getInput();
        // The bar can stand over a priority window the yield is passing (the seat composes it on each
        // notice, AbstractGuiGame.updatePromptForAwait): Cancel there is the bar's too, never End Turn again.
        if (open != null && !(open instanceof InputLockUI) && !(open instanceof forge.gamemodes.match.input.InputPassPriority)) { return false; }
        final forge.gamemodes.match.YieldController yields = human.getYieldController();
        if (!yields.isYieldActive()) { return false; }
        yields.clearActiveYieldAndDispatch();
        if (yields.isYieldActive()) { return false; }
        System.err.println("[bridge] seat " + seat + ": Cancel ended its yield");
        return true;
    }

    /**
     * Takes back this seat's last action ({@code PlayerControllerHuman.rewindLastAction}), if its history is still
     * at {@code version}: what the opponent allowed. The game thread restores the previous checkpoint, then
     * {@link Rewound} resyncs every seat. Answers {@code {"t":"rewind","seat":n,"ok":bool}}.
     */
    void rewind(final long version) {
        final Game game = liveGame();
        final PlayerControllerHuman human = match.humanOf(liveSelf(game));
        final boolean ok = human != null && game.getUndoManager().version() == version && human.rewindLastAction();
        if (!ok && match.seatControllers.get(seat) instanceof SeatController mineNow) { mineNow.refreshUndoState(); }
        final JsonObject o = PlayBridge.line("rewind");
        o.addProperty("seat", seat);
        o.addProperty("ok", ok);
        o.addProperty("version", version);
        emit(o);
    }

    // ------------------------------------------------ acts, browser → Forge

    /** An act made on input {@code input} (0: the act names none, and is judged as Forge judges it): see {@link MatchContext#actInputs}. */
    private void madeOn(final int input, final String method, final int id) {
        if (input > 0) { match.actInputs(seat).add(new Object[] { method, id, input }); }
    }

    /**
     * Run an act from Node on this seat's own {@code ui} thread, after every update the seat was sent
     * before it, so the act finds the cards it names and reads the seat's view as the seat applies it.
     *
     * <p>An act names cards by id, and {@link #card}/{@link #player} look them up in the client's
     * tracker; Forge's client then encodes the act against the same tracker ({@code FGameClient.trySend}).
     * Read from the thread that reads stdin, those reads raced the seat's thread: {@link #applyDelta} sends Node a
     * frame before Forge's client applies it, and the client registers a frame's new objects only in that
     * apply ({@code NetworkGuiGame.createObjectOnly}), so an act naming a card Node had just been shown
     * found {@code no card} and was rejected; and the tracker is a plain hash table
     * ({@code Tracker.objLookups}) the seat's thread writes while it applies. The stock client never had
     * either: its clicks come from the thread that applies its updates.
     *
     * <p>Acts stay in the order Node sent them (one executor). A concede goes at once: it names nothing,
     * and must reach Forge while the seat's thread is parked on an ask ({@link #await}). A failed act
     * says so as {@code rejected}.
     */
    void actOnUi(final JsonObject frame, final int input, final String raw) {
        if ("concede".equals(frame.get("method").getAsString())) {
            act(frame, input);
            return;
        }
        ui.execute(() -> {
            try {
                act(frame, input);
            } catch (final RuntimeException e) {
                PlayBridge.rejected(match, raw, e);
            }
        });
    }

    private void act(final JsonObject frame, final int input) {
        final IGameController c = getGameController();
        if (c == null) {
            throw new IllegalStateException("seat " + seat + " has no game controller yet");
        }
        final String method = frame.get("method").getAsString();
        switch (method) {
            case "selectButtonOk" -> {
                madeOn(input, method, -1);
                c.selectButtonOk();
            }
            case "selectButtonCancel" -> {
                // End Turn is Forge's own button 2 at a priority window. The exemption is
                // set BEFORE the click is sent, and setPhaseDelayOff now writes it directly
                // into the live YieldController (see its own comment) instead of racing the
                // click over the network, so this ordering is real rather than assumed.
                if (lastEnable2 && END_TURN_LABEL.equals(lastLabel2)) { setPhaseDelayOff(true); }
                if (cancelYield()) { return; }
                // A wait's bar, whose one live button is the yield's Cancel, composed while an earlier press was on its
                // way and pressed after that press ended the yield. Sent on, Forge's ActGate would hold it for the
                // seat's next input and answer that priority window as End Turn, yielding again.
                if (waitBar) {
                    PlayBridge.dropped(match, seat, method, -1, "its yield had already ended");
                    return;
                }
                madeOn(input, method, -1);
                c.selectButtonCancel();
            }
            case "concede" -> c.concede();
            case "useMana" -> c.useMana(frame.get("color").getAsByte());
            case "selectPlayer" -> {
                final PlayerView who = player(frame.get("player"));
                madeOn(input, method, who.getId());
                c.selectPlayer(who, trigger(frame.get("triggerEvent")));
            }
            case "selectCard" -> {
                final CardView picked = card(frame.get("card"));
                clickedCard = picked.getId();
                // A click sent to answer a selection: for that selection only (MatchContext#selectionClicks).
                if (frame.has("forSelection") && frame.get("forSelection").getAsBoolean()) {
                    final Object selection = shownSelection;
                    if (selection == null) {
                        PlayBridge.dropped(match, seat, "selectCard", picked.getId(), "its selection had already closed");
                        return;
                    }
                    match.selectionClicks(seat).add(new Object[] { picked.getId(), selection });
                }
                final List<CardView> others = new ArrayList<>();
                for (final JsonElement e : frame.getAsJsonArray("otherCardViewsToSelect")) { others.add(card(e)); }
                madeOn(input, method, picked.getId());
                c.selectCard(picked, others, trigger(frame.get("triggerEvent")));
            }
            case "sendYieldUpdate" -> setTriggerDecision(frame.getAsJsonObject("update"));
            default -> throw new IllegalArgumentException("not an act: " + method);
        }
    }

    /**
     * Switch Forge's phase-pacing sleep for this seat's controller, and say so on the
     * protocol (a {@code pace} line) so a suite and a log can see when it flipped.
     *
     * <p><b>Ledger Y26 — why this does not go over the network.</b> Every human seat is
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
     * threads run in either order once dispatched, and worse under CPU load (observed:
     * {@code known_flaky} 2 of 4 CI runs) — this is X1's finding, now with its exact
     * mechanism. {@code PlayerControllerHuman.setYieldPref} is also a dead end for this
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

    /**
     * A remembered answer to an optional trigger, or {@code ASK} to forget it. Only the
     * {@code triggerDecision} arm of {@code YieldUpdate} is taken from a browser.
     *
     * <p>Written straight into the server's live {@code YieldController} for the same
     * reason {@link #setPhaseDelayOff} is: the seat's {@code NetGameController} would
     * send it as its own network message, dispatched on a fresh thread, racing the Yes
     * the browser presses right after it. The server's controller for a remote seat
     * keeps decisions in its per-game cache, and {@code YieldController.apply} is the
     * path Forge's own {@code sendYieldUpdate} takes into it
     * ({@code YieldController.java:379-380}), read back by {@code getTriggerDecision}
     * ({@code :274-281}) when {@code confirmTrigger} next asks.
     */
    void setTriggerDecision(final JsonObject update) {
        if (!"triggerDecision".equals(update.get("update").getAsString())) {
            throw new IllegalArgumentException("only a triggerDecision is taken from a seat: " + update);
        }
        final PlayerControllerHuman human = liveHuman();
        if (human == null) {
            throw new IllegalStateException("seat " + seat + " has no live PlayerControllerHuman");
        }
        human.getYieldController().apply(new YieldUpdate.TriggerDecision(
            update.get("storageKey").getAsString(),
            AutoYieldStore.TriggerDecision.valueOf(update.get("decision").getAsString())));
    }

    CardView card(final JsonElement ref) {
        final int id = ref.getAsJsonObject().get("id").getAsInt();
        final CardView cv = getGameView().getTracker().getObj(TrackableTypes.CardViewType, id);
        if (cv == null) { throw new IllegalArgumentException("no card " + id + " in seat " + seat + "'s view"); }
        return cv;
    }

    PlayerView player(final JsonElement ref) {
        final int id = ref.getAsJsonObject().get("id").getAsInt();
        final PlayerView pv = getGameView().getTracker().getObj(TrackableTypes.PlayerViewType, id);
        if (pv == null) { throw new IllegalArgumentException("no player " + id + " in seat " + seat + "'s view"); }
        return pv;
    }

    static ITriggerEvent trigger(final JsonElement e) {
        if (e == null || e.isJsonNull()) { return null; }
        final JsonObject o = e.getAsJsonObject();
        return new MouseTriggerEvent(o.get("button").getAsInt(), o.get("x").getAsInt(), o.get("y").getAsInt());
    }
}
