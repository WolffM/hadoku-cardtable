/*
 * hadoku-cardtable: a seat's Forge GUI, its first link: the transport and Tier C.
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
import com.google.gson.JsonObject;

import forge.game.Game;
import forge.game.GameEntityView;
import forge.game.GameView;
import forge.game.card.CardView;
import forge.game.card.CardView.CardStateView;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.gamemodes.match.input.InputPayMana;
import forge.gamemodes.net.DeltaPacket;
import forge.gamemodes.net.NetworkGuiGame;
import forge.gamemodes.net.server.DeltaSyncManager;
import forge.player.PlayerControllerHuman;
import forge.trackable.TrackableCollection;
import forge.trackable.TrackableObject;
import forge.trackable.TrackableProperty;
import forge.trackable.TrackableTypes;
import forge.trackable.TrackableTypes.TrackableType;
import forge.trackable.Tracker;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The first link of a seat's Forge GUI ({@link SeatGui}): how its frames reach the browser
 * (emit, frame, notify, the pending asks and their resend), and Tier C: the game view and each
 * delta, applied to this client's tracker through {@link NetworkGuiGame} and sent on as state frames.
 */
abstract class SeatGuiFrames extends NetworkGuiGame {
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
     * can carry the rules its chosen set must meet ({@link SeatGui#searchRules}). Null otherwise.
     */
    volatile SpellAbility searching;

    /**
     * The die rolls and coin flips this seat's controller was told of ({@link SeatController#notifyOfValue}),
     * each as {message Forge words it as, the frame's key, the fact}, in order: the {@code message} frame that
     * says it carries it ({@link SeatGui#message}). Forge's own call reaches this seat over its protocol, after the
     * controller's.
     */
    final java.util.Deque<Object[]> told = new java.util.concurrent.ConcurrentLinkedDeque<>();

    /** The first {@link EffectJournal} entry this seat has not been sent. */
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
        final EffectJournal journal = match.effects;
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
            // Read once: an AI controller is swapped in while a play is priced (the fork's AvailableActions.withAiController,
            // around its scan, affordable and offered; affordableX's own), so a second read can find it gone mid-check.
            final PlayerControllerHuman hc = p.getController() instanceof PlayerControllerHuman c ? c : null;
            final boolean human = hc != null;
            final Object open = human ? hc.getInputQueue().getInput() : null;
            final Object[] held = lifeHeld.get(p.getId());
            final InputPayMana pay = open instanceof InputPayMana o && !o.isPaid() ? o : held == null ? null : (InputPayMana) held[0];
            if (pay == null) { continue; }
            if (pay.isPaid()) {
                if (carriesLife(packet, p.getId())) { lifeHeld.remove(p.getId()); }
            } else if (pay.hasFinished() || (human && open != pay)) {
                lifeHeld.remove(p.getId());
            } else {
                final int life = pay.getPhyLifeToLose();
                if (life > 0) { lifeHeld.put(p.getId(), new Object[] { pay, life }); } else { lifeHeld.remove(p.getId()); }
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
     * an End Turn, and the switch is: off while that yield runs, back on after.
     *
     * <p>The preference lives in the SERVER's {@code YieldController} (each match is its
     * own JVM, and each seat has its own controller). {@link SeatGui#setPhaseDelayOff} writes the
     * override directly into the live {@code YieldController} the game thread itself
     * reads, synchronously on this call, before the click is even sent: sent over the
     * seat's network channel it would race the click (that method says why).
     */
    volatile boolean phaseDelayOff;
    /** Button 2 as Forge last labelled it, to know that a cancel click IS an End Turn. */
    volatile String lastLabel2 = "";
    volatile boolean lastEnable2;
    /** Whether this seat's last bar was its composed wait's, not an input's: a Cancel under it can only be the yield's. */
    volatile boolean waitBar;
    /** Forge's own label of the End Turn button ({@code InputPassPriority}, {@code lblEndTurn}). */
    static final String END_TURN_LABEL = "End Turn";

    /**
     * This seat's client-side "event dispatch thread": one thread, so the seat's
     * protocol calls run in the order Forge sent them, exactly as the stock client's
     * EDT would run them — but a thread of its own. See {@link BridgeGui}.
     */
    final ExecutorService ui;
    volatile Thread uiThread;

    SeatGuiFrames(final MatchContext match, final int seat) {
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
            final Set<forge.game.replacement.ReplacementEffect> running = new java.util.HashSet<>(game.getReplacementHandler().getHasRun());
            for (final forge.game.replacement.ReplacementEffect re : running) {
                if (re.getHostCard() == null) { continue; }
                card = re.getHostCard();
                text = re.getDescription();
                if (card.getController() == mine) { break; }
            }
        } catch (final RuntimeException e) { // a ConcurrentModificationException: the game thread changed the set under the copy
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
        BoardFacts.guarded("offZoneCards", () -> showOffZoneCards(items));
    }

    /**
     * Send this seat the offered cards that sit in no zone, before the ask that names them.
     *
     * <p>An ask carries only ids ({@link BridgeJson#refs}) and the browser reads every card's face off
     * the state stream, which {@code DeltaSyncManager} fills by walking the game's zones. A card Forge
     * made to be chosen and put in no zone is never walked: Key to the Archive's spellbook
     * ({@code DraftEffect}: three {@code Card.fromPaperCard}, then
     * {@code chooseSingleCardForZoneChange}) drew as "card #121" with no name. So each such card and
     * its faces go out in one state-only packet (sequence -1, as {@link #tellLifePaying}'s), encoded as
     * the stream encodes a new object ({@link #wireProps}), so they fold like any other card and the server's
     * projection gives them art. A card in no zone is visible to every seat (Forge's rule, and
     * {@code visibility.ts}'s).
     */
    private void showOffZoneCards(final Iterable<?> items) {
        final Map<Integer, Map<TrackableProperty, Object>> objects = new java.util.LinkedHashMap<>();
        for (final Object o : items) {
            if (!(o instanceof CardView cv) || cv.getZone() != null) { continue; }
            objects.put(DeltaPacket.makeDeltaKey(cv), wireProps(cv));
            for (final Object v : cv.getProps().values()) {
                if (v instanceof CardStateView face) { objects.put(DeltaPacket.makeDeltaKey(face), wireProps(face)); }
            }
        }
        if (objects.isEmpty()) { return; }
        final JsonObject payload = new JsonObject();
        payload.add("packet", BoardFacts.packetJson(liveGame(), new DeltaPacket(-1L, null, objects, 0, null)));
        BoardFacts.addStackFacts(liveGame(), payload);
        sendState(notify("applyDelta"), payload, null);
    }

    /**
     * Every property of {@code obj} as a state packet carries it: the tracker's delayed ones merged in
     * while it is frozen (a draft resolves inside a freeze), and each reference flattened to its id,
     * the way {@code DeltaSyncManager.toNetworkValue} flattens them (package-private there). A card
     * holds no {@code CombatView}, the one type that rule rebuilds rather than flattens.
     */
    private static Map<TrackableProperty, Object> wireProps(final TrackableObject obj) {
        final Map<TrackableProperty, Object> props = new java.util.EnumMap<>(obj.getProps());
        final Tracker tracker = obj.getTracker();
        if (tracker != null && tracker.isFrozen()) { props.putAll(tracker.getDelayedPropsFor(obj)); }
        final Map<TrackableProperty, Object> out = new java.util.EnumMap<>(TrackableProperty.class);
        for (final Map.Entry<TrackableProperty, Object> e : props.entrySet()) {
            out.put(e.getKey(), flattened(e.getKey().getType(), e.getValue()));
        }
        return out;
    }

    private static Object flattened(final TrackableType<?> type, final Object value) {
        if (value == null) { return null; }
        if (type == TrackableTypes.CardViewType || type == TrackableTypes.PlayerViewType || type == TrackableTypes.StackItemViewType) {
            return ((TrackableObject) value).getId();
        }
        if (type == TrackableTypes.GameEntityViewType) {
            return new int[]{ value instanceof CardView ? 0 : 1, ((GameEntityView) value).getId() };
        }
        if (type == TrackableTypes.CardViewCollectionType || type == TrackableTypes.PlayerViewCollectionType || type == TrackableTypes.StackItemViewListType) {
            final List<Integer> ids = new java.util.ArrayList<>();
            for (final Object o : (TrackableCollection<?>) value) { ids.add(o == null ? -1 : ((TrackableObject) o).getId()); }
            return ids;
        }
        if (type == TrackableTypes.CardStateViewType) { return ((CardStateView) value).getState().ordinal(); }
        return value;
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
        // so, and a stale flag would leave the hand unclickable through several of them.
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
     * for 3 s after reaching the London step.
     *
     * <h4>Why a direct read is safe here, once — not a graph walk</h4>
     *
     * This is called from {@link SeatGui#showPromptMessage} and {@link SeatGui#updateButtons},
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
    void syncMulliganFlag() {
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

    /** True while this seat composes its wait (on its {@link #ui} thread), whose own prompt and bar are not an input's. */
    volatile boolean composingWait;

    /** This seat's own live {@code Player}, or null when the game or the seat is not readable. */
    forge.game.player.Player liveSelf(final Game game) {
        if (game == null) { return null; }
        final PlayerView me = getCurrentPlayer();
        if (me == null) { return null; }
        for (final forge.game.player.Player p : game.getPlayers()) {
            if (p.getId() == me.getId()) { return p; }
        }
        return null;
    }
}
