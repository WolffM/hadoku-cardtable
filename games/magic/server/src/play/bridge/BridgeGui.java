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
import com.google.gson.JsonObject;

import forge.GuiDesktop;
import forge.card.MagicColor;
import forge.game.Game;
import forge.game.GameRules;
import forge.game.GameState;
import forge.game.GameType;
import forge.game.event.GameEvent;
import forge.game.event.GameEventCombatChanged;
import forge.game.phase.PhaseType;
import forge.game.player.RegisteredPlayer;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.net.server.RemoteClientGuiGame;
import forge.gui.interfaces.IGuiGame;
import forge.localinstance.skin.FSkinProp;
import forge.player.PlayerControllerHuman;
import forge.sound.MusicPlaylist;

import com.google.common.eventbus.Subscribe;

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
 * {@code ReplyPool.get} under {@code InputSelectEntitiesFromList}. A test
 * client never meets it when its remote seat is handed to the AI.
 *
 * <p>So work a seat's CLIENT submits "to the EDT" goes to that seat's own single
 * thread ({@link SeatGui#ui}) and everything else still goes to the real EDT. A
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
 * through {@link SeatGui}.
 */
final class BridgeGui extends GuiDesktop {
    static SeatGui seatUiOf(final Thread t) {
        for (final MatchContext m : PlayBridge.MATCHES.values()) {
            for (final SeatGui s : m.seatGuis.values()) {
                if (s.uiThread == t) { return s; }
            }
        }
        return null;
    }

    @Override public boolean isGuiThread() {
        return super.isGuiThread() || seatUiOf(Thread.currentThread()) != null;
    }

    @Override public void invokeInEdtLater(final Runnable proc) {
        final SeatGui client = PlayBridge.CLIENT_THREADS.get(Thread.currentThread());
        final SeatGui own = client != null ? client : seatUiOf(Thread.currentThread());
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
        final SeatGui client = PlayBridge.CLIENT_THREADS.get(Thread.currentThread());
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
     * <p><b>The scenario hook.</b> {@link MatchContext#scenario}, when set, is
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
     * started on.
     *
     * <p><b>Why {@link #refreshActionable} runs after the scenario applies.</b>
     * The "empty actionable set at MAIN1" finding: the FIRST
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
     * <p>The first window's set can still be lost when the scan is right and the
     * CLIENT drops its cards on decode. {@link #resyncSeats} runs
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
                    // A drafted conspiracy starts in the command zone: Forge deals a player's
                    // conspiracies only once its limited match has assigned them from the deck's
                    // Conspiracy section (`LimitedMatch.java:168`, `Player.java:3165`). A restored
                    // game takes its command zone from the snapshot, which keeps a hidden agenda face
                    // down with its name (`GameState`'s `|FaceDown`, `|NamedCard`), so it is not dealt
                    // and named a second time.
                    if (!m.restore) { rp.assignConspiracies(); }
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
        // would put the room's scenario back over the restarted game, rewinding it, and subscribe every
        // listener below a second time, so each log line would go out twice.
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
            if (m.cubePack != null) {
                m.cubePack.install(hm.getGame());
            }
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
     * Every seat sees a declaration as it is made: the defender's blocks on the
     * attacker's screen, the attacker's attacks on the defender's.
     *
     * <p>{@code InputBlock}/{@code InputAttack} fire {@code GameEventCombatChanged}
     * after each click has changed {@code Combat} ({@code InputBlock.java:161},
     * {@code InputAttack.java:374}; upstream retired {@code GameEventCombatUpdate} for it,
     * c53c5dd2768, #13542). Effects fire it too (Amass, Incubate, a block effect) in the middle of a
     * resolution, whose events the forwarder batches as it always has, so a flush happens only
     * while some seat is declaring: its input is an {@code InputAttack} or {@code InputBlock}. The
     * acting seat's own stream carries the change with its next prompt, but every other seat hears
     * of it only through its {@code GameEventForwarder}, which flushes on priority, at the end of a
     * turn and when an input queue changes ({@code GameEventForwarder.java:41-51}, {@code :72-75}).
     * Inside one input none of those happens, so a click sat in the buffer until the next prompt.
     * Flushing every seat's buffer here, on the thread that fired the event (where the forwarder
     * itself flushes), sends each click as it lands.
     *
     * <p><b>After the forwarder, not before.</b> Guava's {@code EventBus} hands an event to the
     * subscribers of its own class before those of an interface it implements, and the forwarders
     * take {@code GameEvent}. A subscriber of {@code GameEventCombatChanged} itself ran first and
     * flushed a buffer that did not hold the change yet, so the other seat saw no block until
     * alice's next prompt (forge.yml 52836499131, {@code w54-blockers.spec.ts:183}). Taking
     * {@code GameEvent} too puts this among the forwarders' own subscribers, in registration order,
     * and {@code HostedMatch.startGame} registers the forwarders before the start-game hook
     * registers this.
     */
    static final class CombatSync {
        private final Game game;

        CombatSync(final Game game) {
            this.game = game;
        }

        @Subscribe
        public void combatUpdated(final GameEvent ev) {
            if (!(ev instanceof GameEventCombatChanged) || !declaring()) {
                return;
            }
            for (final var player : game.getPlayers()) {
                if (player.getController() instanceof PlayerControllerHuman human
                        && human.getGui() instanceof RemoteClientGuiGame remote
                        && remote.getForwarder() != null) {
                    remote.getForwarder().flush();
                }
            }
        }

        private boolean declaring() {
            for (final var player : game.getPlayers()) {
                if (player.getController() instanceof PlayerControllerHuman human) {
                    final Object in = human.getInputQueue().getInput();
                    if (in instanceof forge.gamemodes.match.input.InputAttack || in instanceof forge.gamemodes.match.input.InputBlock) {
                        return true;
                    }
                }
            }
            return false;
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
     * as {@code modes} ({@link SeatGui#modesOf}), and the server asks the seat once,
     * a spell that may pick one mode again ({@code CanRepeatModes}) included: it is
     * recorded with {@code allowRepeat}, and the seat counts each mode rather than ticks it.
     * It is set with {@code PlayerControllerHuman.setMacros}.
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
                human.setMacros(new ModeCounts(human.macros(), player.getId(), pending));
            }
        }

        @Override public List<String> consumeRememberedModeChoice(final List<String> choices, final int min, final int num, final boolean allowRepeat) {
            final List<String> remembered = forge.consumeRememberedModeChoice(choices, min, num, allowRepeat);
            if (remembered == null && num > 1) { pending.put(playerId, new int[] { min, num, allowRepeat ? 1 : 0 }); }
            return remembered;
        }

        @Override public void addRememberedAction(final forge.game.player.actions.PlayerAction action) { forge.addRememberedAction(action); }
        @Override public void repeatRememberedActions() { forge.repeatRememberedActions(); }
        @Override public void cancelPlayback() { forge.cancelPlayback(); }
        @Override public void pauseOrStepPlayback() { forge.pauseOrStepPlayback(); }
        @Override public void cancelCurrentMacro() { forge.cancelCurrentMacro(); }
        @Override public void onEmptyStackPriority() { forge.onEmptyStackPriority(); }
        @Override public void forgetLoop() { forge.forgetLoop(); }
        @Override public boolean isReplaying() { return forge.isReplaying(); }
        @Override public boolean isPaused() { return forge.isPaused(); }
        @Override public boolean hasRememberedActions() { return forge.hasRememberedActions(); }
        @Override public boolean canRepeat() { return forge.canRepeat(); }
        @Override public void applyState(final State state) { forge.applyState(state); }
        @Override public Boolean consumeRememberedConfirm(final forge.game.card.CardView card) { return forge.consumeRememberedConfirm(card); }
        @Override public forge.game.spellability.SpellAbility rememberedManaAbility(final List<forge.game.spellability.SpellAbility> choices) {
            return forge.rememberedManaAbility(choices);
        }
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
     * Make every seat's client hold the scenario's cards before any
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
     * arrives with the scenario's cards dropped ({@link BridgeJson#refs} skips the nulls) —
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
     * Empty each human seat's cached actionable set, so the first priority window's scan
     * ({@code getActionableCards}) reads the scenario's scripted zones instead of reusing the
     * UNTAP step's empty set. See {@link #hostMatch}'s doc. It sends nothing.
     */
    private static void refreshActionable(final Game game) {
        if (game == null) { return; }
        for (final var player : game.getPlayers()) {
            if (player.getController() instanceof PlayerControllerHuman human) { human.clearActionableCache(); }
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
