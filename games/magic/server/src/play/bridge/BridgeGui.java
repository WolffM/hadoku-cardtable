/*
 * hadoku-cardtable: the headless GUI.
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

import forge.GuiDesktop;
import forge.card.MagicColor;
import forge.game.Game;
import forge.game.GameRules;
import forge.game.GameState;
import forge.game.GameType;
import forge.game.event.GameEventCombatUpdate;
import forge.game.card.CardView;
import forge.game.card.CounterType;
import forge.game.phase.PhaseType;
import forge.game.player.PlayerView;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.net.server.RemoteClientGuiGame;
import forge.gui.interfaces.IGuiGame;
import forge.localinstance.skin.FSkinProp;
import forge.player.PlayerControllerHuman;
import forge.sound.MusicPlaylist;

import com.google.common.eventbus.Subscribe;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The headless {@code GuiBase}.
 *
 * <p><b>Two "event dispatch threads", because one deadlocks.</b> Stock Forge runs its
 * server and its client in different processes, each with its own Swing EDT. This
 * bridge runs both in one JVM, and both halves use the EDT for blocking work:
 * <ul>
 *   <li>the SERVER's input code calls {@code tempShowZones} from inside
 *       {@code FThreads.invokeInEdtNowOrLater}
 *       ({@code InputSelectEntitiesFromList.java:65-68}), and that call parks the EDT
 *       in {@code RemoteClientGuiGame.syncAndSendAndWait} until the client replies;</li>
 *   <li>the CLIENT dispatches every protocol call on the EDT
 *       ({@code GameClientHandler} passes {@code runInEdt = true},
 *       {@code GameClientHandler.java:38}) — including that {@code tempShowZones}.</li>
 * </ul>
 * One EDT, so the ask the server is waiting on queues behind the server's own wait,
 * forever. Observed in the first live two-seat run: a cleanup-step discard froze the
 * game at turn 2, and a thread dump showed {@code AWT-EventQueue-0} parked in
 * {@code ReplyPool.get} under {@code InputSelectEntitiesFromList}. Wave 6 and 7's
 * spikes never met it because their remote seat was handed to the AI.
 *
 * <p>So work a seat's CLIENT submits "to the EDT" goes to that seat's own single
 * thread ({@link PlayBridge.SeatGui#ui}) and everything else still goes to the real EDT. A
 * client's calls are recognised by the thread they come from: each
 * {@code FGameClient} has its own {@code NioEventLoopGroup}
 * ({@code FGameClient.java:62}), so a client's channel reads — protocol calls and
 * lobby updates alike — always arrive on the one thread {@link PlayBridge#CLIENT_THREADS}
 * recorded from its first lobby update. Order within a seat is kept (one thread),
 * and seats no longer wait on each other or on the server.
 *
 * <p>The dialog overrides answer a dialog Forge might open on the SERVER side with no
 * one to see it; the values match
 * {@code forge-gui-desktop/src/test/java/forge/net/HeadlessGuiDesktop.java}, whose
 * comments say why each one is safe. Seats never reach these — their dialogs go
 * through {@link PlayBridge.SeatGui}.
 */
final class BridgeGui extends GuiDesktop {
    static PlayBridge.SeatGui seatUiOf(final Thread t) {
        for (final MatchContext m : PlayBridge.MATCHES.values()) {
            for (final PlayBridge.SeatGui s : m.seatGuis.values()) {
                if (s.uiThread == t) { return s; }
            }
        }
        return null;
    }

    @Override public boolean isGuiThread() {
        return super.isGuiThread() || seatUiOf(Thread.currentThread()) != null;
    }

    @Override public void invokeInEdtLater(final Runnable proc) {
        final PlayBridge.SeatGui client = PlayBridge.CLIENT_THREADS.get(Thread.currentThread());
        final PlayBridge.SeatGui own = client != null ? client : seatUiOf(Thread.currentThread());
        if (own != null) {
            own.ui.execute(proc);
        } else {
            super.invokeInEdtLater(proc);
        }
    }

    @Override public void invokeInEdtAndWait(final Runnable proc) {
        if (seatUiOf(Thread.currentThread()) != null) {
            proc.run();
            return;
        }
        final PlayBridge.SeatGui client = PlayBridge.CLIENT_THREADS.get(Thread.currentThread());
        if (client == null) {
            super.invokeInEdtAndWait(proc);
            return;
        }
        try {
            client.ui.submit(proc).get();
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException(e);
        } catch (final java.util.concurrent.ExecutionException e) {
            throw new RuntimeException(e.getCause());
        }
    }

    /**
     * {@code GuiDesktop.hostMatch} registers the match with the desktop's
     * {@code FControl}, which a headless process never creates (NPE at
     * {@code GuiDesktop.java:394}, observed on the first run of this bridge).
     *
     * <p><b>Wave 33 §S — the scenario hook.</b> {@link MatchContext#scenario}, when set, is
     * parsed once per match and applied from {@code HostedMatch}'s own
     * {@code startGameHook} — the identical seam Forge's own puzzle screens use
     * ({@code PuzzleScreen.java:63}: {@code hostedMatch.setStartGameHook(() ->
     * chosen.applyToGame(hostedMatch.getGame()))}). That hook runs from
     * {@code PhaseHandler.setupFirstTurn} ({@code :1018-1021}), AFTER
     * {@code MulliganService.perform()} ({@code GameAction.java:2351-2373}) and
     * before priority is given to either seat ({@code givePriorityToPlayer} is
     * still false) — so the mulligan still happens and a scenario starts the game
     * already in its scripted position.
     *
     * <p><b>Verified safe to call directly, not from a second {@code invoke}.</b>
     * {@code setupFirstTurn} runs on whatever thread called
     * {@code startFirstTurn} — here, the game thread {@code HostedMatch.startGame}
     * already dispatched onto via {@code game.getAction().invoke(() -> …
     * match.startGame(currentGame, startGameHook) …)} ({@code HostedMatch.java:280-294}).
     * {@code GameState.applyToGame} itself calls {@code game.getAction().invoke(() ->
     * applyGameOnThread(game))} ({@code GameState.java:582-583}), and
     * {@code GameAction.invoke} checks {@code ThreadUtil.isGameThread()} first and
     * runs the proc INLINE when it is already on it ({@code GameAction.java:2526-2531}
     * — the only other branch hands off to the game thread pool, which would be the
     * deadlock risk this comment is here to rule out). So the call chain
     * {@code startGameHook -> applyToGame -> invoke} never leaves the thread it
     * started on; see {@code wave33-evidence/s1-harness.md}.
     *
     * <p><b>Why {@link #refreshActionable} runs after the scenario applies.</b>
     * Wave 33 §S, the "empty actionable set at MAIN1" finding: the FIRST
     * {@code chooseSpellAbilityToPlay()} of the match runs during the natural
     * UNTAP step, before this hook has replaced anyone's hand, and caches its
     * (correctly empty, for UNTAP) result in {@code PlayerControllerHuman}'s
     * {@code cachedActionableCards}, which a later non-payment scan reuses
     * ({@code PlayerControllerHuman.getActionableCards}). Emptying that cache once the
     * scenario applies makes the first window's own scan read the scripted zones.
     * Nothing is sent from here: a seat's set goes out with the input it is for
     * ({@code syncActionable}), and a set sent now is for no input at all — the server
     * would forward it as the seat's offer while the other seat holds priority, and a
     * click on it is refused (ei-end-turn-interrupt).
     *
     * <p>The first window's set still lost intermittently: Wave 37 §A found the scan
     * was right and the CLIENT dropped its cards on decode. {@link #resyncSeats} runs
     * first for that; its doc is the cause.
     */
    @Override public HostedMatch hostMatch() {
        final MatchContext m = MatchContext.STARTING.get();
        if (m == null) {
            throw new IllegalStateException("hostMatch outside a match's start: no match is starting on " + Thread.currentThread().getName());
        }
        final HostedMatch hm = new HostedMatch() {
            /**
             * Every other {@code startMatch} overload lands here with the rules
             * {@code HostedMatch.getDefaultRules} built. Forge's own Adventure mode
             * turns the AI-cards warning off the same way ({@code DuelScene.java:519}):
             * it reveals the cards an AI deck plays badly to every seat at the start
             * ({@code Match.java:347}) and removes none of them.
             *
             * <p>Each human seat's player becomes a {@link PlayBridge.SeatPlayer} here, before
             * {@code Match} creates a game's players from them. The registered player is
             * the key of {@code guis} and of {@code GameLobby}'s slot map, so swapping
             * the player it holds keeps both.
             */
            @Override public void startMatch(final GameRules rules, final Set<GameType> variants,
                    final List<RegisteredPlayer> players, final Map<RegisteredPlayer, IGuiGame> guis,
                    final MusicPlaylist playlist) {
                final GameRules played = m.skipOpening ? puzzleRules(rules) : rules;
                played.setWarnAboutAICards(false);
                played.setFilteredHands(m.handSmoothing);
                // `players` is built from `activeSlots` in slot order (GameLobby.startGame), the
                // same order the seat-connect loop in `play` asserts seat i lands in slot i, so
                // index i here is this seat's own number — what SeatController needs to echo an
                // applied act under the right seat.
                for (int i = 0; i < players.size(); i++) {
                    final RegisteredPlayer rp = players.get(i);
                    if (rp.getPlayer() instanceof forge.player.LobbyPlayerHuman stock && !(stock instanceof PlayBridge.SeatPlayer)) {
                        rp.setPlayer(new PlayBridge.SeatPlayer(stock, m, i));
                    }
                    if (m.startingLife != null && !m.restore) { rp.setStartingLife(m.startingLife); }
                }
                super.startMatch(played, variants, players, guis, playlist);
            }

            /** {@code rules} under Forge's Puzzle game type ({@link MatchContext#skipOpening}); a game type is fixed when its rules are built. */
            private GameRules puzzleRules(final GameRules rules) {
                final GameRules puzzle = new GameRules(GameType.Puzzle);
                puzzle.setManaBurn(rules.hasManaBurn());
                puzzle.setOrderCombatants(rules.hasOrderCombatants());
                puzzle.setPoisonCountersToLose(rules.getPoisonCountersToLose());
                puzzle.setGamesPerMatch(rules.getGamesPerMatch());
                puzzle.setPlayForAnte(rules.useAnte());
                puzzle.setMatchAnteRarity(rules.getMatchAnteRarity());
                puzzle.setAnteIncludeBasicLands(rules.getAnteIncludeBasicLands());
                puzzle.setSideboardForAI(rules.getSideboardForAI());
                puzzle.setAISideboardingEnabled(rules.getAISideboardingEnabled());
                puzzle.setAllowCheatShuffle(rules.isAllowCheatShuffle());
                puzzle.setUseGrayText(rules.useGrayText());
                puzzle.setSimTimeout(rules.getSimTimeout());
                return puzzle;
            }
        };
        final String text = m.scenario;
        final GameState state;
        if (text != null) {
            state = new GameState();
            state.parse(Arrays.asList(text.split("\\r?\\n")));
            state.setRestore(m.restore);
            // A restore's text advances to its upkeep: done after every seat holds the restored game.
            state.setDeferAdvance(m.restore);
        } else {
            state = null;
        }
        // The game thread is a pooled one: the handler is this game's only while it runs.
        hm.setEndGameHook(() -> {
            Thread.currentThread().setUncaughtExceptionHandler(null);
            PlayBridge.GAME_THREADS.remove(Thread.currentThread(), m);
        });
        // Karn Liberated's restart runs this hook again on the same game: GameAction.playGame loops while
        // the game is RestartedByKarn and calls startFirstTurn(first, startGameHook) each time. A second run
        // put the room's scenario back over the restarted game (the operator, 2026-11-21: "put me back earlier
        // in the game") and subscribed every listener below a second time, so each log line went out twice.
        final boolean[] started = { false };
        hm.setStartGameHook(() -> {
            if (started[0]) {
                return;
            }
            started[0] = true;
            Thread.currentThread().setUncaughtExceptionHandler((t, e) -> m.fail("Forge's game thread failed", e));
            PlayBridge.GAME_THREADS.put(Thread.currentThread(), m);
            if (PlayBridge.AI_TIMEOUT_SEC >= 0) {
                hm.getGame().AI_TIMEOUT = PlayBridge.AI_TIMEOUT_SEC;
            }
            // HostedMatch.startGame set these from the JVM's preferences and GuiBase.isMobile; the
            // match's own setting wins.
            hm.getGame().AI_FLAT_MONTE_CARLO = !"off".equals(m.aiFlatMc);
            hm.getGame().AI_FLAT_MONTE_CARLO_MAX = "max".equals(m.aiFlatMc);
            hm.getGame().AI_FLAT_MONTE_CARLO_LITE = "lite".equals(m.aiFlatMc);
            // Undo (docs/planning/undo-plan.md): the host decides it per game, not the JVM's preference.
            hm.getGame().getUndoManager().setHostMode(forge.game.undo.UndoManager.Mode.FREE);
            hm.getGame().getUndoManager().setRetainedBudget(PlayBridge.UNDO_BUDGET_BYTES);
            if ("game-throw".equals(PlayBridge.FAULT)) {
                throw new Error("cardtable.fault=game-throw: a test-only failure on the game thread");
            }
            hm.getGame().subscribeToEvents(new CombatSync(hm.getGame()));
            hm.getGame().subscribeToEvents(new TurnSnapshot(hm.getGame(), m));
            hm.getGame().subscribeToEvents(m.effects.reset());
            KeywordGrants.of(hm.getGame());
            hm.getGame().subscribeToEvents(new PlayBridge.Impersonation(m));
            hm.getGame().subscribeToEvents(new Rewound(hm.getGame(), m));
            final GameLogForward log = GameLogForward.install(hm.getGame(), m);
            m.logForward = log;
            ModeCounts.install(hm.getGame(), m.modesPending);
            if (state == null) {
                log.listen();
                return;
            }
            state.applyToGame(hm.getGame());
            log.listen();
            resyncSeats(hm.getGame());
            refreshActionable(hm.getGame());
            // The upkeep's triggers ask the seats about cards the resync above has just shown them.
            state.advanceDeferred(hm.getGame());
        });
        return hm;
    }

    /**
     * What a resolution or a state-based action did that the view cannot say, as Forge fires it,
     * numbered as it happens. Each seat sends what happened since its own last state frame
     * ({@link PlayBridge.SeatGui#effectsSince}), so it rides the frame that shows the result. A bounded window:
     * a seat that has not sent a frame for {@link #KEEP} entries loses the oldest.
     *
     * <ul>
     * <li>{@code damage}: every point of damage dealt to a card ({@code GameEventCardDamaged},
     * {@code Card.java:6229}) as {@code [targetId, sourceId, amount]}. A creature that takes lethal
     * damage is in its graveyard, its damage wiped, by the time the delta is built (the operator,
     * 2026-10-15: Slagstorm and five creatures "instantly went to the graveyard").</li>
     * <li>{@code deaths}: why each permanent went to its graveyard ({@code GameEventCardDied}, the
     * fork's, pin {@code b6b2deff}) as {@code [cardId, cause]}, cause one of its {@code Cause}
     * names — the operator: "forge should tell the cause". Read by name and by reflection, so this
     * file still compiles against a jar from before that event, where none ever comes.</li>
     * <li>{@code faceDamage}: every point of damage dealt to a player ({@code GameEventPlayerDamaged},
     * {@code Player.java:703}) as {@code [playerId, sourceId, amount, combat]} — the life total says
     * how much was lost, never who dealt it, and a creature's attack is drawn as that creature
     * ramming its player (the operator, 2026-10-16).</li>
     * <li>Damage to a planeswalker or a battle, combat or not, goes into {@code damage} too, though
     * Forge fires no {@code GameEventCardDamaged} for it (see {@link #countersLost}).</li>
     * </ul>
     */
    static final class EffectJournal {
        static final int KEEP = 256;
        private final MatchContext match;
        private record Entry(long seq, JsonArray damage, JsonArray death, JsonArray face, Integer countered) {}
        private final java.util.ArrayDeque<Entry> entries = new java.util.ArrayDeque<>();
        private long next = 1;

        /**
         * Each planeswalker or battle that lost loyalty or defense this turn, with how many of the damage
         * instances it received this turn are journaled already: the ones after that are hits still to journal.
         */
        private final java.util.Map<forge.game.card.Card, Integer> watched = new java.util.IdentityHashMap<>();

        /**
         * AE27: the SpellAbility id ({@code SpellAbilityView.getId()}, stable for a SpellAbility's whole
         * life — {@code SpellAbility.getView()} always returns the same cached view) that each stack item
         * went on the stack as, by that SAME id — {@code GameEventSpellAbilityCast} is the one event that
         * carries both ({@code sa}, the ability; {@code si}, the stack item it was just pushed as:
         * {@code MagicStack.push} always creates {@code si} before firing it). Never cleared: ids are
         * {@code SpellAbility}'s own incrementing counter, never reused inside a game. {@link #removed}
         * and {@link #resolved} both key off it to recover the stack item id their events do not carry.
         */
        private final java.util.Map<Integer, Integer> stackIdOfSa = new java.util.HashMap<>();
        /**
         * SpellAbility ids whose own {@code GameEventSpellResolved} has fired, read and consumed by
         * {@link #removed}: the {@code GameEventSpellRemovedFromStack} that follows an ordinary
         * resolution (fizzled or not) is that spell leaving the stack it just resolved off, never a
         * counter — only an item removed with NO resolved event of its own ever having fired (
         * {@code CounterEffect.resolve}'s {@code removeFromStack} calls {@code game.getStack().remove(si)}
         * directly on its TARGET, which never runs {@code SpellAbility.resolve()}; confirmed against the
         * real jar, {@code scenario-countered-counterspell.jvm.test.ts}) is one.
         */
        private final java.util.Set<Integer> resolvedSaIds = new java.util.HashSet<>();

        EffectJournal(final MatchContext match) {
            this.match = match;
        }

        private Game liveGame() {
            return match.liveGame();
        }

        /** A new game: nothing has happened yet. Returns itself, to subscribe. */
        synchronized EffectJournal reset() {
            entries.clear();
            watched.clear();
            stackIdOfSa.clear();
            resolvedSaIds.clear();
            return this;
        }

        private synchronized void add(final JsonArray damage, final JsonArray death, final JsonArray face, final Integer countered) {
            entries.addLast(new Entry(next++, damage, death, face, countered));
            while (entries.size() > KEEP) { entries.removeFirst(); }
        }

        @Subscribe
        public void cardDamaged(final forge.game.event.GameEventCardDamaged ev) {
            if (ev.card() == null || ev.amount() <= 0) { return; }
            final JsonArray hit = new JsonArray();
            hit.add(ev.card().getId());
            hit.add(ev.source() == null ? -1 : ev.source().getId());
            hit.add(ev.amount());
            add(hit, null, null, null);
        }

        @Subscribe
        public void playerDamaged(final forge.game.event.GameEventPlayerDamaged ev) {
            if (ev.target() == null || ev.amount() <= 0) { return; }
            final JsonArray hit = new JsonArray();
            hit.add(ev.target().getId());
            hit.add(ev.source() == null ? -1 : ev.source().getId());
            hit.add(ev.amount());
            hit.add(ev.combat());
            add(null, null, hit, null);
        }

        /** AE27: a spell or ability just went on the stack — remembers which stack item its own ability id became. */
        @Subscribe
        public synchronized void cast(final forge.game.event.GameEventSpellAbilityCast ev) {
            if (ev.sa() != null && ev.si() != null) { stackIdOfSa.put(ev.sa().getId(), ev.si().getId()); }
        }

        /**
         * AE27: a spell or ability resolving off the stack. {@code hasFizzled}: its own targets were gone
         * when it got there — a spell countered by circumstance rather than by another spell, drawn the
         * same as a direct counter ({@code placed.ts}'s wire-driven crack-and-fade), never the ordinary
         * glide a clean resolution gets.
         */
        @Subscribe
        public synchronized void resolved(final forge.game.event.GameEventSpellResolved ev) {
            if (ev.spell() == null) { return; }
            resolvedSaIds.add(ev.spell().getId());
            if (ev.hasFizzled()) {
                final Integer stackId = stackIdOfSa.get(ev.spell().getId());
                if (stackId != null) { add(null, null, null, stackId); }
            }
        }

        /**
         * AE27: an item leaves the stack. One whose own {@code GameEventSpellResolved} never fired for
         * it — {@link #resolved} would have marked its ability id in {@link #resolvedSaIds} — left by a
         * direct counter ({@code CounterEffect.removeFromStack}), never by resolving: journaled the same
         * as a fizzle, above.
         */
        @Subscribe
        public synchronized void removed(final forge.game.event.GameEventSpellRemovedFromStack ev) {
            if (ev.sa() == null || resolvedSaIds.remove(ev.sa().getId())) { return; }
            final Integer stackId = stackIdOfSa.get(ev.sa().getId());
            if (stackId != null) { add(null, null, null, stackId); }
        }

        /**
         * Damage to a planeswalker or a battle, from an attacker or a spell (the operator, 2026-10-17: "make
         * sure that works when attacking planeswalkers also"; "cover spells too"). Forge fires
         * {@code GameEventCardDamaged} for a creature only ({@code Card.java:6207-6229}): on anything else the
         * damage just takes loyalty or defense counters off, before Forge records the hit on the card itself
         * ({@code GameEntity.receiveDamage}, from {@code CardDamageHistory.registerDamage}, with its source in
         * {@code Game.getDamageLKI}). So a counter lost marks the card watched for the rest of the turn, and
         * every event after journals each damage instance it has received since ({@link #journalWatched}). A
         * counter lost to a cost or an effect is no damage instance and journals nothing; a card that is a
         * creature too has its hit already.
         */
        @Subscribe
        public synchronized void countersLost(final forge.game.event.GameEventCardCounters ev) {
            journalWatched();
            if (ev.card() == null || ev.newValue() >= ev.oldValue()) { return; }
            if (!ev.type().is(forge.game.card.CounterEnumType.LOYALTY) && !ev.type().is(forge.game.card.CounterEnumType.DEFENSE)) { return; }
            final Game game = liveGame();
            final forge.game.card.Card card = game == null ? null : game.findById(ev.card().getId());
            if (card == null || card.isCreature()) { return; }
            watched.putIfAbsent(card, card.getDamageReceivedThisTurn().size());
        }

        /** Every damage instance a watched card has received since it was last journaled, as a hit from its source. */
        private void journalWatched() {
            if (watched.isEmpty()) { return; }
            final Game game = liveGame();
            if (game == null) { return; }
            for (final java.util.Map.Entry<forge.game.card.Card, Integer> w : watched.entrySet()) {
                final java.util.List<org.apache.commons.lang3.tuple.Pair<Integer, Boolean>> got = w.getKey().getDamageReceivedThisTurn();
                // Nothing new; or the record was cleared at cleanup, and counts from empty.
                if (got.size() <= w.getValue()) {
                    w.setValue(got.size());
                    continue;
                }
                for (final org.apache.commons.lang3.tuple.Pair<Integer, Boolean> dmg : got.subList(w.getValue(), got.size())) {
                    final org.apache.commons.lang3.tuple.Pair<forge.game.card.Card, forge.game.GameEntity> lki = game.getDamageLKI(dmg);
                    final JsonArray hit = new JsonArray();
                    hit.add(w.getKey().getId());
                    hit.add(lki == null || lki.getLeft() == null ? -1 : lki.getLeft().getId());
                    hit.add(dmg.getLeft());
                    add(hit, null, null, null);
                }
                w.setValue(got.size());
            }
        }

        /** Every event, so {@code GameEventCardDied} is heard without naming its class (see above). */
        @Subscribe
        public synchronized void any(final forge.game.event.GameEvent ev) {
            if (ev instanceof forge.game.event.GameEventTurnBegan) { watched.clear(); }
            else if (!(ev instanceof forge.game.event.GameEventCardCounters)) { journalWatched(); }
            if (!"GameEventCardDied".equals(ev.getClass().getSimpleName())) { return; }
            try {
                final Object card = ev.getClass().getMethod("card").invoke(ev);
                final Object cause = ev.getClass().getMethod("cause").invoke(ev);
                if (!(card instanceof CardView view) || cause == null) { return; }
                final JsonArray death = new JsonArray();
                death.add(view.getId());
                death.add(cause.toString());
                add(null, death, null, null);
            } catch (final ReflectiveOperationException e) {
                System.err.println("[bridge] GameEventCardDied: could not read it (" + e + ")");
            }
        }

        /** The number the next entry will get: a cursor past everything so far. */
        synchronized long head() {
            return next;
        }

        /**
         * Every entry numbered at or after {@code from}, oldest first, into {@code payload}'s
         * {@code damage}, {@code deaths}, {@code faceDamage} and {@code counteredStackItems}.
         */
        synchronized void since(final long from, final JsonObject payload) {
            final JsonArray damage = new JsonArray();
            final JsonArray deaths = new JsonArray();
            final JsonArray faces = new JsonArray();
            final JsonArray countered = new JsonArray();
            for (final Entry e : entries) {
                if (e.seq() < from) { continue; }
                if (e.damage() != null) { damage.add(e.damage()); }
                if (e.death() != null) { deaths.add(e.death()); }
                if (e.face() != null) { faces.add(e.face()); }
                if (e.countered() != null) { countered.add(e.countered()); }
            }
            if (!damage.isEmpty()) { payload.add("damage", damage); }
            if (!deaths.isEmpty()) { payload.add("deaths", deaths); }
            if (!faces.isEmpty()) { payload.add("faceDamage", faces); }
            if (!countered.isEmpty()) { payload.add("counteredStackItems", countered); }
        }
    }

    /**
     * Every seat sees a declaration as it is made: the defender's blocks on the
     * attacker's screen, the attacker's attacks on the defender's.
     *
     * <p>{@code InputBlock}/{@code InputAttack} fire {@code GameEventCombatUpdate}
     * after each click has changed {@code Combat} ({@code InputBlock.java:87-88},
     * {@code InputAttack.java:358-359}). The acting seat's own stream carries the change
     * with its next prompt, but every other seat hears of it only through its
     * {@code GameEventForwarder}, which flushes when an event arrives 500 ms or more
     * after its last flush, or when an input queue changes
     * ({@code GameEventForwarder.java:38-46}, {@code :65-68}). Inside one input no
     * queue changes, so a click within 500 ms of the previous one sat in the buffer
     * until the next click — measured: an undo 300 ms after a block never reached the
     * attacker. Flushing every seat's buffer here, on the thread that fired the event
     * (where the forwarder itself flushes), sends each click as it lands.
     */
    static final class CombatSync {
        private final Game game;

        CombatSync(final Game game) {
            this.game = game;
        }

        @Subscribe
        public void combatUpdated(final GameEventCombatUpdate ev) {
            for (final var player : game.getPlayers()) {
                if (player.getController() instanceof PlayerControllerHuman human
                        && human.getGui() instanceof RemoteClientGuiGame remote
                        && remote.getForwarder() != null) {
                    remote.getForwarder().flush();
                }
            }
        }
    }

    /**
     * The game at the start of each turn, as Forge's own {@code GameState} text: one
     * {@code snapshot} line per turn, which the server keeps so a match whose JVM is lost can
     * start again from it ({@code match.ts}'s {@code restore}).
     *
     * <p><b>When.</b> As the turn's upkeep begins: {@code PhaseHandler.advanceToNextPhase} fires
     * {@code GameEventTurnPhase(UPKEEP, "")} after the untap step has ended and before
     * {@code onPhaseBegin} runs the upkeep, on the game thread (Guava's {@code EventBus} is
     * synchronous). The board is untapped, nothing is on the stack and no upkeep trigger has
     * fired. Additional upkeeps ({@code "Additional"}) and dev moves ({@code "dev"}) are not a
     * turn's start.
     *
     * <p><b>Restoring it.</b> The text is a scenario that applies as it stands, under
     * {@link MatchContext#skipOpening}: it names the untap step as the phase and asks
     * {@code GameState} to advance to the upkeep ({@code activephaseadvance}), so the restored
     * game runs the upkeep's turn-based actions and triggers exactly once, as the lost game was
     * about to. A restore fires this event too, and snapshots the game it just restored.
     */
    static final class TurnSnapshot {
        private static final String AT_UPKEEP = "activephase=UPKEEP\n";
        private final Game game;
        private final MatchContext match;
        /** A restore's {@link MatchContext#rng}, until the restored game's first upkeep puts it back. */
        private Long pendingRng;

        TurnSnapshot(final Game game, final MatchContext match) {
            this.game = game;
            this.match = match;
            this.pendingRng = match.restore ? match.rng : null;
        }

        @Subscribe
        public void phase(final forge.game.event.GameEventTurnPhase ev) {
            if (ev.phase() != PhaseType.UPKEEP || !ev.phaseDesc().isEmpty()) { return; }
            final long at = System.nanoTime();
            final PlayBridge.MatchRandom random = match.random;
            if (pendingRng != null) {
                random.restore(pendingRng);
                pendingRng = null;
            }
            final GameState state = new GameState();
            state.initFromGame(game);
            final String taken = state.toString();
            if (!taken.contains(AT_UPKEEP)) {
                System.err.println("[bridge] ERROR turn " + game.getPhaseHandler().getTurn() + ": no snapshot, GameState did not write " + AT_UPKEEP.trim());
                return;
            }
            final String text = taken.replace(AT_UPKEEP, "activephase=UNTAP\nactivephaseadvance=UPKEEP\n");
            final JsonObject o = PlayBridge.line("snapshot");
            o.addProperty("turn", game.getPhaseHandler().getTurn());
            o.addProperty("state", text);
            o.addProperty("rng", random.state());
            o.addProperty("ms", (System.nanoTime() - at) / 1_000_000.0);
            final JsonArray lossy = new JsonArray();
            for (final String kind : lossy()) { lossy.add(kind); }
            if (!lossy.isEmpty()) { o.add("lossy", lossy); }
            match.emit(o);
        }

        /**
         * What the game holds that the text above cannot ({@code docs/planning/restart-turn-plan.md}
         * part 2): {@code GameState.unwritten}, which the fork keeps beside the text it describes, so a
         * kind leaves the list in the same commit that teaches the text to carry it. A restart refuses
         * a turn whose snapshot names any of it, rather than restore a board that is not the game's.
         */
        private List<String> lossy() {
            return GameState.unwritten(game);
        }
    }

    /**
     * Forge's own game log, one {@code log} line per entry, worded for each player —
     * and the game actions Forge's log has no entry for, written here in its words.
     *
     * <p>{@code GameLog} is what Forge's desktop log panel draws: its
     * {@code GameLogFormatter} turns the game's events into entries (a cast and its
     * target, damage, life, combat, a land, a discard, a mill, a card put into a
     * graveyard or exile from the battlefield, a scry, a turn) and a few effects add
     * their own. It is an {@code Observable}, notified on the game thread as each entry
     * is added, so this reads the game exactly as it stands when the entry was written.
     *
     * <p><b>What Forge does not log</b> is read off the same game's events, on the same
     * thread, and joins the same stream: a draw and any other move between library,
     * hand, battlefield, graveyard and exile ({@code GameEventCardChangeZone}, fired by
     * {@code GameAction.changeZone}; a draw is the move {@code Player.doDraw} marks
     * {@code setDrawnThisTurn}), a token ({@code GameEventCardChangeZone} from no zone,
     * {@code GameAction.java:582}), a tap or untap ({@code GameEventCardTapped},
     * {@code Card.tap}/{@code untap}) and a counter put or removed
     * ({@code GameEventCardCounters}, {@code Card.java:1788}, {@code :1917}). Each is held
     * as a {@link Pending} until the next entry Forge writes, so a burst is one line —
     * the untap step is "Bob untaps their permanents", three tokens are one "creates
     * three" — and so nothing is said twice:
     * <ul>
     * <li>an entry that names the card of a held line, other than a new token ("Unsummon - Return Llanowar
     * Elves to its owner's hand.", "Alice played Mountain", a mana ability's line for
     * the land it tapped) is that line, and the held line is dropped;</li>
     * <li>what happens while a spell or ability resolves waits for that resolution's
     * own line ({@code GameEventSpellResolved} fires after the effect,
     * {@code MagicStack.java:660}), which already says what it did in general terms
     * ("Alice draws a card."): the held line then goes only to the players it tells
     * a card name, and a token only when that line does not already name it outside
     * reminder text ("create a 1/1 white Spirit creature token");</li>
     * <li>a payment is one line: Forge writes one {@code MANA} entry per mana ability
     * ({@code MagicStack.java:321}), and the run of them up to the next other entry is
     * sent as "Alice taps Forest and Forest for {G}{G}".</li>
     * </ul>
     * A priority window ({@code GameEventPlayerPriority}) or a new step sends whatever
     * is still held.
     *
     * <p>Forge's log is written to be public, but its words carry card names the way
     * {@code CardView.toString()} does, {@code "Name (id)"}, and so do the lines written
     * here. Each name is checked against Forge's own visibility rule,
     * {@code CardView.canBeShownTo}, for each player, on the card as it is NOW (a
     * discarded card is already in the graveyard when its line is written): a card the
     * player may see keeps its name and is listed with its id, so the browser can hand
     * that exact card to the inspector; one they may not is "a card", and a run of them
     * is counted ("Bob draws three cards"). A card that left a public zone (a bounced
     * creature) keeps the name it had there. A name this cannot place is never guessed
     * at: a player who may not see that card gets no line at all ({@code text: null}).
     *
     * <p>{@code PHASE} entries are not sent: one per step, and the phase rail says it.
     */
    @SuppressWarnings("deprecation")
    /**
     * After a rewind ({@code UndoManager.undo}) has put the game back: the views were refreshed in place, under
     * the delta sync's feet, so every seat is sent the whole state again ({@link #resyncSeats}), and the server
     * hears {@code {"t":"rewound"}}. The log's own lines went with {@code GameLog.truncateTo}
     * ({@link GameLogForward}'s {@code log-truncated}).
     */
    static final class Rewound {
        private final Game game;
        private final MatchContext match;

        Rewound(final Game game, final MatchContext match) {
            this.game = game;
            this.match = match;
        }

        @Subscribe
        public void restored(final forge.game.event.GameEventSnapshotRestored e) {
            if (e.start()) { return; }
            resyncSeats(game);
            match.emit(PlayBridge.line("rewound"));
        }

        /** Whatever the game did may have ended a seat's history (a draw, a mill, a reveal): each seat's undo line follows. */
        @Subscribe
        public void any(final forge.game.event.GameEvent e) {
            for (final SeatController seat : match.seatControllers.values()) { seat.refreshUndoState(); }
        }
    }

    static final class GameLogForward implements java.util.Observer {
        private static final java.util.regex.Pattern CARD_ID = java.util.regex.Pattern.compile(" \\((\\d+)\\)");
        private static final java.util.regex.Pattern HIDDEN_RUN = java.util.regex.Pattern.compile("\\ba card((?:, a card)*,? and a card)");
        private static final java.util.regex.Pattern REMINDER = java.util.regex.Pattern.compile("\\([^)]*\\)");
        private static final java.util.regex.Pattern MANA_ADDED = java.util.regex.Pattern.compile("Add ([^.]*)");
        private static final java.util.Set<ZoneType> LOGGED_ZONES = java.util.EnumSet.of(
                ZoneType.Library, ZoneType.Hand, ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile);
        private static final java.util.Set<ZoneType> PUBLIC_ZONES = java.util.EnumSet.of(
                ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile);

        /** A game action Forge's log has no entry for. */
        private enum Kind { MOVE, TOKEN, TAP, UNTAP, COUNTER }

        /**
         * One action waiting for the entry that closes it. {@code shown}: a moved card
         * that left a public zone, named to everyone; a token's printed power and
         * toughness as it entered. {@code of}: the id of the stack item that was
         * resolving when it happened (0 for none); it waits for that resolution's line.
         */
        private record Pending(Kind kind, forge.game.player.Player player, forge.game.card.Card card,
                ZoneType from, ZoneType to, CounterType counter, int delta, String shown, int of) {
            boolean resolving() { return of > 0; }
        }

        private final Game game;
        private int sent;
        private final List<Pending> pending = new ArrayList<>();
        private final List<forge.game.GameLogEntry> payment = new ArrayList<>();
        /**
         * Each stack item's targets that were in a public zone when it went on the stack, by
         * the item's id. Its own lines may name them wherever they are when the line is
         * written (Azorius Charm's attacker is in its owner's library by then, and was public
         * when it was targeted).
         */
        private final Map<Integer, java.util.Set<Integer>> shownTargets = new java.util.HashMap<>();

        private final MatchContext match;

        private GameLogForward(final Game game, final MatchContext match) {
            this.game = game;
            this.match = match;
            this.sent = game.getGameLog().getLogEntries(null).size();
        }

        /** Forwards Forge's log from now on; {@link #listen} adds the actions it does not log. */
        static GameLogForward install(final Game game, final MatchContext match) {
            final GameLogForward forward = new GameLogForward(game, match);
            game.getGameLog().addObserver(forward);
            return forward;
        }

        /**
         * Starts reading the game's events. Called once the game is set up (after a
         * scenario has put its cards in place), so setting up a board is not logged.
         */
        void listen() {
            game.subscribeToEvents(this);
        }

        /** How many {@code log} lines had gone out when Forge's log held each count of entries, at its last count. */
        private final java.util.TreeMap<Integer, Integer> linesAt = new java.util.TreeMap<>();
        private int lines;

        /** A seat's priority prompt opened: what a rewind to here keeps of the log is what has gone out now. */
        synchronized void mark() {
            linesAt.put(game.getGameLog().size(), lines);
        }

        @Override
        public synchronized void update(final java.util.Observable o, final Object arg) {
            // Newest first, as Forge returns it.
            final List<forge.game.GameLogEntry> entries = game.getGameLog().getLogEntries(null);
            if (entries.size() < sent) {
                truncated(entries.size());
                return;
            }
            for (int i = entries.size() - 1 - sent; i >= 0; i--) {
                final forge.game.GameLogEntry entry = entries.get(i);
                sent++;
                written(entry);
            }
        }

        private void written(final forge.game.GameLogEntry entry) {
            // A mana colour picked for a payment ("Alice picked {G}", PlayerControllerHuman.notifyOfValue,
            // typed LAND with no card): the payment line already says what the mana was.
            if (entry.type() == forge.game.GameLogEntryType.LAND && entry.sourceCard() == null) { return; }
            // "Turn 12": Forge's count of rounds, which the turn lines already number turn by turn.
            if (entry.type() == forge.game.GameLogEntryType.GAME_OUTCOME && entry.message() != null
                    && entry.message().matches(java.util.regex.Pattern.quote(forge.util.Localizer.getInstance().getMessage("lblTurn")) + " \\d+")) {
                return;
            }
            final java.util.Set<Integer> named = namedIds(entry);
            // A token is new: a later line naming it ("… gain hexproof") did not say it was created.
            pending.removeIf(p -> p.kind() != Kind.TOKEN && p.card() != null && named.contains(p.card().getId()));
            if (entry.type() == forge.game.GameLogEntryType.MANA) {
                send(false, null);
                payment.add(entry);
                return;
            }
            final SpellAbilityStackInstance added = entry.type() == forge.game.GameLogEntryType.STACK_ADD ? stackItemOf(entry) : null;
            final String paid = added == null ? null : takePayment(added.getActivatingPlayer());
            sendPayment();
            if (entry.type() == forge.game.GameLogEntryType.PHASE) {
                send(true, null);
                return;
            }
            final boolean resolution = entry.type() == forge.game.GameLogEntryType.STACK_RESOLVE
                    && entry.sourceCard() != null && game.getStack().isResolving() && game.getStack().peek() != null;
            send(false, resolution ? entry : null);
            final JsonObject meta = new JsonObject();
            String message = entry.message();
            if (added != null) {
                meta.addProperty("actor", added.getActivatingPlayer().getId());
                meta.addProperty("stack", added.getId());
                final SpellAbilityStackInstance under = below(added);
                if (under != null) { meta.addProperty("parent", under.getId()); }
                if (paid != null && !paid.isEmpty()) { meta.addProperty("mana", paid); }
                shownTargets.put(added.getId(), publicTargets(added));
            } else if (resolution) {
                final SpellAbilityStackInstance done = game.getStack().peek();
                meta.addProperty("resolves", done.getId());
                message = resolved(done, entry);
            } else if (entry.type() != forge.game.GameLogEntryType.COMBAT) {
                // Combat is its own block; an attack Forge logs while the stack resolves is not the spell's doing.
                final int of = resolvingId();
                if (of > 0) { meta.addProperty("of", of); }
            }
            if (entry.type() == forge.game.GameLogEntryType.TURN) {
                meta.addProperty("turn", game.getPhaseHandler().getTurn());
                if (game.getPhaseHandler().getPlayerTurn() != null) { meta.addProperty("actor", game.getPhaseHandler().getPlayerTurn().getId()); }
            }
            if (entry.type() == forge.game.GameLogEntryType.LIFE) { life(meta, message); }
            if (!meta.has("actor") && entry.sourceCard() != null) {
                final forge.game.card.Card source = game.findById(entry.sourceCard().getId());
                if (source != null && source.getController() != null) { meta.addProperty("actor", source.getController().getId()); }
            }
            forward(entry.type(), message, entry.sourceCard(), java.util.Set.of(), false, meta);
        }

        /** The stack item a {@code STACK_ADD} entry is about: the newest one of its card. */
        private SpellAbilityStackInstance stackItemOf(final forge.game.GameLogEntry entry) {
            for (final SpellAbilityStackInstance si : game.getStack()) {
                if (entry.sourceCard() == null || si.getSourceCard() != null && si.getSourceCard().getId() == entry.sourceCard().getId()) { return si; }
            }
            return null;
        }

        /** The item directly under {@code si} on the stack: what {@code si} was put on top of. */
        private SpellAbilityStackInstance below(final SpellAbilityStackInstance si) {
            boolean found = false;
            for (final SpellAbilityStackInstance each : game.getStack()) {
                if (found) { return each; }
                found = each == si;
            }
            return null;
        }

        /** The stack item resolving now, 0 for none. */
        private int resolvingId() {
            if (!game.getStack().isResolving()) { return 0; }
            final SpellAbilityStackInstance si = game.getStack().peek();
            return si == null ? 0 : si.getId();
        }

        /** {@code si}'s target cards that are in a public zone, face up, now (as it goes on the stack). */
        private static java.util.Set<Integer> publicTargets(final SpellAbilityStackInstance si) {
            final java.util.Set<Integer> ids = new java.util.HashSet<>();
            for (final forge.game.spellability.TargetChoices tc : si.getSpellAbility().getAllTargetChoices()) {
                for (final forge.game.card.Card c : tc.getTargetCards()) {
                    if (c.getZone() != null && PUBLIC_ZONES.contains(c.getZone().getZoneType()) && !c.isFaceDown()) { ids.add(c.getId()); }
                }
            }
            return ids;
        }

        /**
         * A resolution's line, said as what it did where Forge's says what the card is. A
         * permanent spell's is {@code "Grizzly Bears - Creature 2 / 2"}: its PRINTED stats, so a
         * Prime Speaker Zegana that entered with four counters read 1/1. It now says how it
         * entered: as a 5/5, with 4 loyalty, attached to the creature it was bestowed on. A spell
         * that fizzled is named with its id, so the name can show the card, and says why.
         */
        private String resolved(final SpellAbilityStackInstance si, final forge.game.GameLogEntry entry) {
            final String message = entry.message() == null ? "" : entry.message();
            final forge.game.card.Card host = game.findById(entry.sourceCard().getId());
            if (host == null) { return message; }
            if (message.equals(forge.util.Localizer.getInstance().getMessage("lblLogCardAbilityFizzles", host.getName()))) {
                return host.getView() + (si.isSpell() ? " fizzles: no legal target." : "'s ability fizzles: no legal target.");
            }
            if (!si.isSpell() || !host.isPermanent() || !host.isInZone(ZoneType.Battlefield)) { return message; }
            final forge.game.card.Card on = host.getAttachedTo();
            if (on != null) { return host.getView() + " enters attached to " + on.getView() + "."; }
            if (host.isCreature()) { return host.getView() + " enters as a " + host.getNetPower() + "/" + host.getNetToughness() + "."; }
            if (host.isPlaneswalker()) { return host.getView() + " enters with " + host.getCurrentLoyalty() + " loyalty."; }
            return host.getView() + " enters.";
        }

        private static final java.util.regex.Pattern LIFE_LINE = java.util.regex.Pattern.compile("^Life: (.+) (-?\\d+) > (-?\\d+)$");

        /** A {@code LIFE} line's change ("Life: Bob 20 > 17", {@code lblLogPlayerLifeChange}) as numbers. */
        private void life(final JsonObject meta, final String message) {
            final java.util.regex.Matcher m = LIFE_LINE.matcher(message == null ? "" : message);
            if (!m.matches()) { return; }
            for (final forge.game.player.Player p : game.getPlayers()) {
                if (!p.getName().equals(m.group(1))) { continue; }
                final JsonObject life = new JsonObject();
                life.addProperty("player", p.getId());
                life.addProperty("from", Integer.parseInt(m.group(2)));
                life.addProperty("to", Integer.parseInt(m.group(3)));
                meta.add("life", life);
                meta.addProperty("actor", p.getId());
                return;
            }
        }

        /**
         * The held payment as the mana that paid for a spell or ability {@code payer} just put on
         * the stack ({@code "{G}{G}{U}"}, empty when nothing was made), or null when the run is not
         * wholly that player's own cards' mana abilities and goes as lines of its own.
         */
        private String takePayment(final forge.game.player.Player payer) {
            if (payment.isEmpty() || payer == null) { return null; }
            final StringBuilder mana = new StringBuilder();
            for (final forge.game.GameLogEntry entry : payment) {
                final String message = entry.message() == null ? "" : entry.message();
                final java.util.regex.Matcher id = CARD_ID.matcher(message);
                final forge.game.card.Card card = id.find() ? game.findById(Integer.parseInt(id.group(1))) : null;
                if (card == null || card.getController() != payer) { return null; }
                mana.append(produced(card, message.substring(id.end())));
            }
            payment.clear();
            return mana.toString();
        }

        private static java.util.Set<Integer> namedIds(final forge.game.GameLogEntry entry) {
            final java.util.Set<Integer> ids = new java.util.HashSet<>();
            final java.util.regex.Matcher m = CARD_ID.matcher(entry.message() == null ? "" : entry.message());
            while (m.find()) { ids.add(Integer.parseInt(m.group(1))); }
            if (entry.sourceCard() != null) { ids.add(entry.sourceCard().getId()); }
            return ids;
        }

        @Subscribe
        public synchronized void zoneChanged(final forge.game.event.GameEventCardChangeZone ev) {
            if (game.getAge() != forge.game.GameStage.Play || ev.to() == null || ev.card() == null) { return; }
            final forge.game.card.Card card = game.findById(ev.card().getId());
            if (card == null) { return; }
            final ZoneType to = ev.to().zoneType();
            if (ev.from() == null) {
                if (card.isToken() && to == ZoneType.Battlefield) {
                    final String pt = card.isCreature() ? card.getNetPower() + "/" + card.getNetToughness() + " " : "";
                    hold(Kind.TOKEN, card.getController(), card, null, to, null, 0, pt);
                }
                return;
            }
            final ZoneType from = ev.from().zoneType();
            // Forge logs a permanent put into a graveyard or exile itself (GameLogFormatter.visit(GameEventCardChangeZone)).
            final boolean logged = from == ZoneType.Battlefield && (to == ZoneType.Graveyard || to == ZoneType.Exile);
            if (from == to || logged || !LOGGED_ZONES.contains(from) || !LOGGED_ZONES.contains(to)) { return; }
            hold(Kind.MOVE, card.getOwner(), card, from, to, null, 0, PUBLIC_ZONES.contains(from) && !card.isFaceDown() ? "public" : null);
        }

        @Subscribe
        public synchronized void tapped(final forge.game.event.GameEventCardTapped ev) {
            if (game.getAge() != forge.game.GameStage.Play || ev.card() == null) { return; }
            final forge.game.card.Card card = game.findById(ev.card().getId());
            // A card leaving the battlefield tapped is untapped on its way out (GameAction.java:537): the move says it.
            if (card == null || !card.isInZone(ZoneType.Battlefield)) { return; }
            final forge.game.phase.PhaseHandler ph = game.getPhaseHandler();
            // The untap step untaps everything, every turn: a line a turn that says nothing.
            if (!ev.tapped() && ph.getPhase() == PhaseType.UNTAP && card.getController() == ph.getPlayerTurn()) { return; }
            hold(ev.tapped() ? Kind.TAP : Kind.UNTAP, card.getController(), card, null, null, null, 0, null);
        }

        @Subscribe
        public synchronized void counters(final forge.game.event.GameEventCardCounters ev) {
            if (game.getAge() != forge.game.GameStage.Play || ev.card() == null || ev.newValue() == ev.oldValue()) { return; }
            final forge.game.card.Card card = game.findById(ev.card().getId());
            if (card == null || !card.isInZone(ZoneType.Battlefield) && !card.isInZone(ZoneType.Exile)) { return; }
            final int delta = ev.newValue() - ev.oldValue();
            final Pending last = pending.isEmpty() ? null : pending.get(pending.size() - 1);
            if (last != null && last.kind() == Kind.COUNTER && last.card() == card && last.counter().equals(ev.type())
                    && Integer.signum(last.delta()) == Integer.signum(delta)) {
                pending.set(pending.size() - 1, new Pending(Kind.COUNTER, last.player(), card, null, null, ev.type(),
                        last.delta() + delta, null, last.of()));
                return;
            }
            hold(Kind.COUNTER, card.getController(), card, null, null, ev.type(), delta, null);
        }

        /** A player is given priority: nothing that happened before it is still unsaid. */
        @Subscribe
        public synchronized void priority(final forge.game.event.GameEventPlayerPriority ev) {
            sendPayment();
            send(true, null);
        }

        private void hold(final Kind kind, final forge.game.player.Player player, final forge.game.card.Card card,
                final ZoneType from, final ZoneType to, final CounterType counter, final int delta, final String shown) {
            pending.add(new Pending(kind, player, card, from, to, counter, delta, shown, resolvingId()));
        }

        /**
         * Sends the held lines, oldest first, a run of the same action by the same
         * player as one line. {@code all}: the ones waiting for a resolution's line
         * too (no resolution is in progress any more). {@code resolution}: the line
         * of the resolution they waited for, which has already said what they did.
         */
        private void send(final boolean all, final forge.game.GameLogEntry resolution) {
            final List<Pending> out = new ArrayList<>();
            for (final java.util.Iterator<Pending> it = pending.iterator(); it.hasNext(); ) {
                final Pending p = it.next();
                if (p.resolving() && !all && resolution == null) { continue; }
                it.remove();
                if (p.resolving() && resolution != null && p.kind() == Kind.TOKEN && says(resolution, p.card())) { continue; }
                out.add(p);
            }
            for (int i = 0; i < out.size(); ) {
                final Pending first = out.get(i);
                final List<Pending> run = new ArrayList<>();
                while (i < out.size() && sameLine(first, out.get(i))) { run.add(out.get(i++)); }
                say(run, resolution != null && first.resolving());
            }
        }

        /** Whether a resolution's line already names this token's kind, outside reminder text. */
        private static boolean says(final forge.game.GameLogEntry resolution, final forge.game.card.Card token) {
            final String kind = token.getName().replaceFirst("(?i)\\s*token$", "").trim().toLowerCase(java.util.Locale.ROOT);
            final String text = REMINDER.matcher(resolution.message() == null ? "" : resolution.message()).replaceAll("");
            return !kind.isEmpty() && text.toLowerCase(java.util.Locale.ROOT).contains(kind);
        }

        private static boolean drawn(final Pending p) {
            return p.kind() == Kind.MOVE && p.from() == ZoneType.Library && p.to() == ZoneType.Hand && p.card().getDrawnThisTurn();
        }

        private static boolean sameLine(final Pending a, final Pending b) {
            if (a.kind() != b.kind() || a.player() != b.player() || a.of() != b.of()) { return false; }
            return switch (a.kind()) {
                case MOVE -> drawn(a) == drawn(b) && a.from() == b.from() && a.to() == b.to();
                case COUNTER -> a == b;
                default -> true;
            };
        }

        private void say(final List<Pending> run, final boolean revealOnly) {
            final Pending first = run.get(0);
            final String who = first.player() == null ? "" : first.player().getName();
            final List<String> cards = new ArrayList<>();
            final java.util.Set<Integer> publicIds = new java.util.HashSet<>();
            for (final Pending p : run) {
                if (p.card() == null) { continue; }
                cards.add(p.card().getView().toString());
                if (p.kind() == Kind.MOVE && p.shown() != null) { publicIds.add(p.card().getId()); }
            }
            final String list = forge.util.Lang.joinHomogenous(cards);
            final forge.game.GameLogEntryType type;
            final String text;
            switch (first.kind()) {
                case MOVE -> {
                    type = forge.game.GameLogEntryType.ZONE_CHANGE;
                    text = drawn(first)
                            ? who + " draws " + list + "."
                            : list + (run.size() == 1 ? " was" : " were") + " put into " + first.to() + " from " + first.from() + ".";
                }
                case TOKEN -> {
                    type = forge.game.GameLogEntryType.ZONE_CHANGE;
                    text = who + " creates " + tokens(run) + ".";
                }
                case TAP, UNTAP -> {
                    type = forge.game.GameLogEntryType.INFORMATION;
                    text = who + (first.kind() == Kind.TAP ? " taps " : " untaps ") + list + ".";
                }
                default -> {
                    type = forge.game.GameLogEntryType.INFORMATION;
                    final int n = Math.abs(first.delta());
                    final String counter = first.counter().getName() + " counter";
                    text = list + (first.delta() > 0 ? " gets " : " loses ")
                            + (n == 1 ? (forge.util.Lang.startsWithVowel(counter) ? "an " : "a ") + counter : forge.util.Lang.nounWithNumeral(n, counter))
                            + ".";
                }
            }
            final JsonObject meta = new JsonObject();
            if (first.player() != null) { meta.addProperty("actor", first.player().getId()); }
            if (first.resolving()) { meta.addProperty("of", first.of()); }
            forward(type, text, null, publicIds, revealOnly, meta);
        }

        /** "a 1/1 Goblin Token (45)", "three 1/1 Goblin Token (45)s and a Clue Token (48)". */
        private static String tokens(final List<Pending> run) {
            final Map<String, List<Pending>> byName = new java.util.LinkedHashMap<>();
            for (final Pending p : run) { byName.computeIfAbsent(p.shown() + p.card().getName(), k -> new ArrayList<>()).add(p); }
            final List<String> parts = new ArrayList<>();
            for (final List<Pending> same : byName.values()) {
                final Pending p = same.get(0);
                final String one = p.shown() + p.card().getView().toString();
                parts.add(same.size() == 1
                        ? (forge.util.Lang.startsWithVowel(one) ? "an " : "a ") + one
                        : forge.util.Lang.getNumeral(same.size()) + " " + one + "s");
            }
            return forge.util.Lang.joinHomogenous(parts);
        }

        /** The held run of mana abilities, as one line per player: "Alice taps Forest and Forest for {G}{G}." */
        private void sendPayment() {
            if (payment.isEmpty()) { return; }
            final List<forge.game.GameLogEntry> run = new ArrayList<>(payment);
            payment.clear();
            forge.game.player.Player payer = null;
            final List<String> cards = new ArrayList<>();
            final StringBuilder mana = new StringBuilder();
            boolean tapped = true;
            for (final forge.game.GameLogEntry entry : run) {
                final String message = entry.message() == null ? "" : entry.message();
                final java.util.regex.Matcher id = CARD_ID.matcher(message);
                final forge.game.card.Card card = id.find() ? game.findById(Integer.parseInt(id.group(1))) : null;
                if (card == null) {
                    // Not a card's mana ability: Forge's own line as it is.
                    forward(entry.type(), message, entry.sourceCard(), java.util.Set.of(), false, new JsonObject());
                    continue;
                }
                if (payer != null && payer != card.getController()) {
                    forward(forge.game.GameLogEntryType.MANA, paid(payer, cards, mana, tapped), null, java.util.Set.of(), false, actor(payer));
                    cards.clear();
                    mana.setLength(0);
                    tapped = true;
                }
                payer = card.getController();
                cards.add(card.getView().toString());
                tapped &= card.isTapped();
                mana.append(produced(card, message.substring(id.end())));
            }
            if (payer != null) { forward(forge.game.GameLogEntryType.MANA, paid(payer, cards, mana, tapped), null, java.util.Set.of(), false, actor(payer)); }
        }

        private static String paid(final forge.game.player.Player payer, final List<String> cards, final CharSequence mana, final boolean tapped) {
            return payer.getName() + (tapped ? " taps " : " uses ") + forge.util.Lang.joinHomogenous(cards)
                    + (mana.length() == 0 ? "" : " for " + mana) + ".";
        }

        /**
         * What a mana ability made, off the ability itself
         * ({@code AbilityManaPart.getLastManaProduced}); the {@code "Add …"} of the
         * ability's text when it cannot be told which ability it was. {@code rest} is the
         * entry's text after the card, {@code " - <ability>"} ({@code MagicStack.java:321}).
         */
        private static String produced(final forge.game.card.Card card, final String rest) {
            final String text = rest.startsWith(" - ") ? rest.substring(3) : rest;
            SpellAbility used = null;
            for (final SpellAbility sa : card.getManaAbilities()) {
                if (text.equals(sa.toString()) || card.getManaAbilities().size() == 1) { used = sa; }
            }
            if (used != null && used.getManaPart() != null && !used.getManaPart().getLastManaProduced().isEmpty()) {
                final StringBuilder sb = new StringBuilder();
                for (final forge.game.mana.Mana m : used.getManaPart().getLastManaProduced()) { sb.append('{').append(m).append('}'); }
                return sb.toString();
            }
            final java.util.regex.Matcher add = MANA_ADDED.matcher(text);
            return add.find() ? add.group(1).trim() : "";
        }

        private static JsonObject actor(final forge.game.player.Player p) {
            final JsonObject meta = new JsonObject();
            meta.addProperty("actor", p.getId());
            return meta;
        }

        /**
         * One line to every player, each in their own words ({@link #worded}), with its public
         * {@code meta} (the wire's {@code GameLogMeta}). A line no actor was found for is the
         * doing of the player its words open with ("Bob didn't block …").
         */
        private void forward(final forge.game.GameLogEntryType type, final String message, final CardView source,
                final java.util.Set<Integer> publicIds, final boolean revealOnly, final JsonObject meta) {
            if (!meta.has("actor") && message != null) {
                for (final forge.game.player.Player p : game.getPlayers()) {
                    if (message.regionMatches(true, 0, p.getName() + " ", 0, p.getName().length() + 1)) { meta.addProperty("actor", p.getId()); break; }
                }
            }
            final PhaseType step = game.getPhaseHandler().getPhase();
            if (step != null) { meta.addProperty("phase", step.name()); }
            final int item = meta.has("resolves") ? meta.get("resolves").getAsInt() : meta.has("of") ? meta.get("of").getAsInt() : 0;
            final java.util.Set<Integer> targets = shownTargets.get(item);
            final java.util.Set<Integer> shown;
            if (targets == null || targets.isEmpty()) {
                shown = publicIds;
            } else {
                shown = new java.util.HashSet<>(publicIds);
                shown.addAll(targets);
            }
            final JsonObject o = PlayBridge.line("log");
            o.addProperty("type", type.name());
            o.add("meta", meta);
            final JsonArray players = new JsonArray();
            for (final forge.game.player.Player p : game.getPlayers()) {
                players.add(worded(message, source, p.getView(), shown, revealOnly));
            }
            o.add("players", players);
            match.emit(o);
            lines++;
        }

        /**
         * Forge's log went back to {@code size} entries (a rewind, {@code GameLog.truncateTo}): the lines sent since
         * the prompt at that size go too, {@code {"t":"log-truncated","keep":n}}, and what waited to be told with a
         * later entry is dropped, since it did not happen.
         */
        private void truncated(final int size) {
            sent = size;
            pending.clear();
            payment.clear();
            final Map.Entry<Integer, Integer> at = linesAt.floorEntry(size);
            linesAt.tailMap(size, false).clear();
            final int keep = at == null ? 0 : at.getValue();
            if (keep >= lines) { return; }
            lines = keep;
            final JsonObject o = PlayBridge.line("log-truncated");
            o.addProperty("keep", keep);
            match.emit(o);
        }

        /**
         * {@code raw} as {@code viewer} may read it. {@code publicIds}: cards named to
         * everyone whatever their zone now. {@code revealOnly}: a line the viewer gets
         * only if it names them a card — Forge's own line has already said the rest.
         */
        private JsonObject worded(final String raw, final CardView source, final PlayerView viewer,
                final java.util.Set<Integer> publicIds, final boolean revealOnly) {
            final JsonObject out = new JsonObject();
            out.addProperty("player", viewer.getId());
            final String message = raw == null ? "" : raw;
            final JsonArray cards = new JsonArray();
            final StringBuilder text = new StringBuilder();
            final java.util.regex.Matcher m = CARD_ID.matcher(message);
            int at = 0;
            boolean namesACard = false;
            while (m.find()) {
                final int id = Integer.parseInt(m.group(1));
                final forge.game.card.Card card = game.findById(id);
                final CardView view = card == null ? null : card.getView();
                final String before = message.substring(at, m.start());
                at = m.end();
                if (view == null) {
                    // Gone from the game (a token that left the battlefield): it was public where it was.
                    text.append(before);
                    continue;
                }
                final String name = view.getName();
                final boolean placed = name != null && !name.isEmpty() && before.endsWith(name);
                final boolean visible = view.canBeShownTo(viewer);
                final boolean shown = visible || publicIds.contains(id);
                if (!placed && !shown) {
                    return silent(out);
                }
                if (!shown) {
                    text.append(before, 0, before.length() - name.length()).append("a card");
                    continue;
                }
                namesACard = true;
                text.append(before);
                // Listed only where the viewer can see it now: the inspector has nothing to show of a
                // bounced card in another hand, and the server holds a line until its listed cards show.
                if (placed && visible) { cards.add(cardRef(id, name)); }
            }
            text.append(message.substring(at));
            if (revealOnly && !namesACard) {
                return silent(out);
            }
            final java.util.regex.Matcher hidden = HIDDEN_RUN.matcher(text);
            final StringBuilder counted = new StringBuilder();
            while (hidden.find()) {
                final int n = hidden.group().split("a card", -1).length - 1;
                hidden.appendReplacement(counted, forge.util.Lang.getNumeral(n) + " cards");
            }
            hidden.appendTail(counted);
            // "a card was …" opens a sentence; a player's name stays as they wrote it.
            if (!counted.isEmpty() && !opensWithAName(counted)) { counted.setCharAt(0, Character.toUpperCase(counted.charAt(0))); }
            out.addProperty("text", counted.toString());
            final forge.game.card.Card host = source == null ? null : game.findById(source.getId());
            if (host != null && host.getView().canBeShownTo(viewer)) {
                final String name = host.getView().getName();
                boolean listed = false;
                for (final JsonElement c : cards) { listed |= c.getAsJsonObject().get("id").getAsInt() == host.getId(); }
                if (!listed && name != null && !name.isEmpty() && counted.indexOf(name) >= 0) { cards.add(cardRef(host.getId(), name)); }
            }
            out.add("cards", cards);
            return out;
        }

        private boolean opensWithAName(final CharSequence text) {
            for (final forge.game.player.Player p : game.getPlayers()) {
                final String name = p.getName();
                if (text.length() > name.length() && text.toString().regionMatches(true, 0, name, 0, name.length())) { return true; }
            }
            return false;
        }

        /** The line is not this viewer's to read. */
        private static JsonObject silent(final JsonObject out) {
            out.add("text", JsonNull.INSTANCE);
            out.add("cards", new JsonArray());
            return out;
        }

        private static JsonObject cardRef(final int id, final String name) {
            final JsonObject c = new JsonObject();
            c.addProperty("id", id);
            c.addProperty("name", name);
            return c;
        }
    }

    /**
     * How many modes a modal spell's caster picks, as Forge itself counts them.
     *
     * <p>{@code CharmEffect.makeChoices} works out {@code min} and {@code num} ("choose
     * two", "choose one or both", "choose one or more") and hands them to
     * {@code PlayerControllerHuman.chooseModeForAbility}, which then asks ONE mode at a
     * time — {@code getGui().one(...)} per mode, {@code oneOrNone} past {@code min}
     * ({@code PlayerControllerHuman.java:1925-1951}) — so the wire never carries the
     * count. Just before that loop the controller offers the choice to its macro system
     * ({@code macros().consumeRememberedModeChoice(choices, min, num, allowRepeat)},
     * {@code :1917}), with the count. Each human seat's macro system is wrapped here
     * (Forge's own {@code RecordActionsMacroSystem} kept underneath, every call passed
     * through) so that call also leaves {@code {min, num}} under the chooser's player
     * id; the seat's next {@code getChoices} — Forge's first mode question — carries it
     * as {@code modes} ({@link PlayBridge.SeatGui#modesOf}), and the server asks the seat once,
     * a spell that may pick one mode again ({@code CanRepeatModes}) included: it is
     * recorded with {@code allowRepeat}, and the seat counts each mode rather than ticks it.
     * The private {@code macros} field is set by reflection, as
     * {@link #refreshActionable} does; no Forge file changes.
     */
    static final class ModeCounts implements forge.interfaces.IMacroSystem {
        private final forge.interfaces.IMacroSystem forge;
        private final int playerId;
        private final Map<Integer, int[]> pending;

        private ModeCounts(final forge.interfaces.IMacroSystem forge, final int playerId, final Map<Integer, int[]> pending) {
            this.forge = forge;
            this.playerId = playerId;
            this.pending = pending;
        }

        static void install(final Game game, final Map<Integer, int[]> pending) {
            for (final var player : game.getPlayers()) {
                if (!(player.getController() instanceof PlayerControllerHuman human) || human.macros() instanceof ModeCounts) { continue; }
                try {
                    final java.lang.reflect.Field macros = PlayerControllerHuman.class.getDeclaredField("macros");
                    macros.setAccessible(true);
                    macros.set(human, new ModeCounts(human.macros(), player.getId(), pending));
                } catch (final ReflectiveOperationException e) {
                    System.err.println("[bridge] ModeCounts: macros reflection failed (" + e + "); modes are asked one at a time");
                }
            }
        }

        @Override public List<String> consumeRememberedModeChoice(final List<String> choices, final int min, final int num, final boolean allowRepeat) {
            final List<String> remembered = forge.consumeRememberedModeChoice(choices, min, num, allowRepeat);
            if (remembered == null && num > 1) { pending.put(playerId, new int[] { min, num, allowRepeat ? 1 : 0 }); }
            return remembered;
        }

        @Override public void addRememberedAction(final forge.game.player.actions.PlayerAction action) { forge.addRememberedAction(action); }
        @Override public void setRememberedActions() { forge.setRememberedActions(); }
        @Override public void nextRememberedAction() { forge.nextRememberedAction(); }
        @Override public void repeatRememberedActions() { forge.repeatRememberedActions(); }
        @Override public void cancelPlayback() { forge.cancelPlayback(); }
        @Override public void cancelCurrentMacro() { forge.cancelCurrentMacro(); }
        @Override public boolean isRecording() { return forge.isRecording(); }
        @Override public boolean isReplaying() { return forge.isReplaying(); }
        @Override public boolean hasRememberedActions() { return forge.hasRememberedActions(); }
        @Override public Byte consumeRememberedColorChoice(final List<MagicColor.Color> choices) { return forge.consumeRememberedColorChoice(choices); }
        @Override public Map<Byte, Integer> consumeRememberedManaCombo(final List<MagicColor.Color> choices, final int manaAmount, final boolean different) {
            return forge.consumeRememberedManaCombo(choices, manaAmount, different);
        }
        @Override public List<String> consumeRememberedAbilityOrder(final List<String> choices) { return forge.consumeRememberedAbilityOrder(choices); }
        @Override public org.apache.commons.lang3.tuple.ImmutablePair<forge.game.card.CardCollection, forge.game.card.CardCollection> consumeRememberedScry(final forge.game.card.CardCollection topN) {
            return forge.consumeRememberedScry(topN);
        }
        @Override public String playbackText() { return forge.playbackText(); }
    }

    /**
     * Wave 37 §A — make every seat's client hold the scenario's cards before any
     * frame that names them is decoded, so the first priority window offers exactly
     * what the scripted zones make castable, every time.
     *
     * <p><b>The race.</b> The in-JVM client resolves a frame's card references while
     * its netty thread DECODES the frame ({@code CObjectInputStream.resolveObject} →
     * {@code TrackableSerializer.resolve}, {@code TrackableSerializer.java:136-141}: an
     * id its tracker does not hold yet becomes {@code null}). The cards
     * {@code applyToGame} just created reach the client in an {@code applyDelta},
     * and a delta's new objects enter the tracker only when
     * {@code NetworkGuiGame.applyDelta} runs ({@code NetworkGuiGame.java:66-107}, via
     * {@code createObjectOnly}, {@code :427-462}) — dispatched to the GUI thread
     * ({@code GameClientHandler} is {@code super(true)}, {@code GameClientHandler.java:38};
     * {@code GameProtocolHandler.java:117-118}), which here is the seat's own
     * {@code seat-N-ui} executor ({@link BridgeGui#invokeInEdtLater}). So a
     * {@code setWeaklySelectable} decoded before that executor has applied the delta
     * arrives with the scenario's cards dropped ({@link PlayBridge#refs} skips the nulls) —
     * the empty first window CI failed on. Our own hook push lost it almost always;
     * the real priority window's push lost it whenever the seat's executor was still
     * behind its netty thread.
     *
     * <p><b>The fix is ordering, not timing.</b> {@code setResyncPending} is Forge's
     * own resync request ({@code RemoteClientGuiGame.java:266-269}): the next
     * {@code updateGameView} on the game thread — the one {@code setWeaklySelectable}
     * performs before it sends ({@code :507-510}) — sends the full state as
     * {@code setGameView} instead of a delta ({@code :223-227}, {@code :275-283}). The
     * client registers a {@code setGameView}'s objects ON THE NETTY THREAD, in
     * {@code beforeCall}, before the next frame on that channel is even decoded
     * ({@code GameClientHandler.java:116-126}: {@code updateObjLookup} plus
     * {@code refreshTrackerCardViews}). One channel, one netty thread, frames in
     * order: every frame after it resolves the scenario's cards. Scenario-only — the
     * hook is set only when {@link MatchContext#scenario} is non-null.
     *
     * <p><b>Sent now, to every seat.</b> Left pending, the full state went with the seat's
     * own next {@code updateGameView}, which only the seat given the first window has
     * soon: the other seat kept the apply's deltas — the scenario's cards dropped from
     * them — until play reached it, so a restored game drew its waiting player's board
     * without the cards it had just restored (a Wurm token, restore.jvm). This runs on
     * the game thread right after {@code applyToGame}, where {@code updateGameView} may run.
     */
    private static void resyncSeats(final Game game) {
        if (game == null) { return; }
        for (final var player : game.getPlayers()) {
            if (player.getController() instanceof PlayerControllerHuman human
                    && human.getGui() instanceof RemoteClientGuiGame remote) {
                remote.setResyncPending();
                remote.updateGameView();
            }
        }
    }

    /**
     * Empty each human seat's {@code cachedActionableCards} (by reflection on Forge's
     * {@code private} field; no Forge file changes), so the first priority window's scan
     * ({@code getActionableCards}) reads the scenario's scripted zones instead of reusing the
     * UNTAP step's empty set. See {@link #hostMatch}'s doc. It sends nothing.
     */
    private static void refreshActionable(final Game game) {
        if (game == null) { return; }
        for (final var player : game.getPlayers()) {
            if (player.getController() instanceof PlayerControllerHuman human) {
                try {
                    final java.lang.reflect.Field cache = PlayerControllerHuman.class.getDeclaredField("cachedActionableCards");
                    cache.setAccessible(true);
                    cache.set(human, null);
                } catch (final ReflectiveOperationException e) {
                    // Forge's own field renamed under us: the first window reuses
                    // whatever's cached rather than fail the match over a highlight.
                    System.err.println("[bridge] refreshActionable: cachedActionableCards reflection failed: " + e);
                }
            }
        }
    }
    @Override public void showSpellShop() { }
    @Override public void showBazaar() { }
    @Override public int showOptionDialog(final String message, final String title, final FSkinProp icon,
                                          final List<String> options, final int defaultOption) {
        System.err.println("[bridge] server-side dialog, dismissed: " + title + ": " + message);
        return -1;
    }
    @Override public String showInputDialog(final String message, final String title, final FSkinProp icon,
                                            final String initialInput, final List<String> inputOptions, final boolean isNumeric) {
        System.err.println("[bridge] server-side input, defaulted: " + title + ": " + message);
        if (initialInput != null) { return initialInput; }
        if (inputOptions != null && !inputOptions.isEmpty()) { return inputOptions.get(0); }
        return isNumeric ? "0" : "";
    }
    @Override public void showImageDialog(final forge.localinstance.skin.ISkinImage image, final String message, final String title) { }
    @Override public String showFileDialog(final String title, final String defaultDir) { return null; }
    @Override public void showBugReportDialog(final String title, final String text, final boolean showExitAppBtn) {
        System.err.println("[bridge] bug report - " + title + ":\n" + text);
    }
    @Override public forge.sound.IAudioClip createAudioClip(final String filename) { return null; }
    @Override public forge.sound.IAudioMusic createAudioMusic(final String filename) { return null; }
    @Override public void startAltSoundSystem(final String filename, final boolean isSynchronized) { }
}
