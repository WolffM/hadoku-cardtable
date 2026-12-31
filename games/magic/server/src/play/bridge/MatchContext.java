/*
 * hadoku-cardtable: one match and everything that is its own.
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
import forge.game.GameType;
import forge.game.player.RegisteredPlayer;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.match.input.ActGate;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.net.client.FGameClient;
import forge.gamemodes.net.server.FServerManager;
import forge.gamemodes.net.server.ServerGameLobby;
import forge.player.PlayerControllerHuman;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * One match and everything that is its own: its config, its Forge server and lobby, its
 * seats, its journal of effects. Nothing per match is static, so one JVM can host several;
 * what stays static is per JVM — Forge's model, the stdout protocol,
 * {@link PlayBridge#CLIENT_THREADS} (each seat client has threads of its own).
 */
final class MatchContext {
    /**
     * The match a {@code hostMatch} call on this thread is for. Forge's lobby asks the
     * process-wide GUI ({@link BridgeGui}) for a {@code HostedMatch} with no argument, on the
     * thread that runs {@code lobby.startGame()}'s runnable — {@link PlayBridge#play}'s own.
     */
    static final ThreadLocal<MatchContext> STARTING = new ThreadLocal<>();

    /** Stamped on every line out and required on every line in. */
    final String matchId;

    /**
     * Optional. Seeds the match's own random (shuffles, the coin toss) and the
     * precon pick, so a test run can be repeated. A match is still not fully
     * deterministic: the AI and thread timing are not seeded.
     */
    final Long seed;

    /**
     * Optional. A TEST-only starting position: the text of a Forge puzzle
     * file's {@code [state]} section ({@code humanlife=}, {@code humanhand=}, … — see
     * {@code GameState.parseLine}), applied to the match once the mulligan step is over
     * and before either seat is given priority. {@code null} for an ordinary match. The
     * Node side only ever sets this behind {@code CARDTABLE_PLAY_PROBE=1}
     * ({@code socket.ts}'s {@code parseStartBody}); the bridge itself does not gate it —
     * a production server simply never sends it.
     */
    final String scenario;

    /**
     * Optional. A board-state room's match opens on {@link #scenario}'s board with no
     * coin toss and no mulligan: the match runs under Forge's Puzzle game type, whose
     * only effects in {@code GameAction.startGame} are exactly those two skips (seat 0
     * goes first; the scenario's {@code activeplayer=} still decides whose turn it is)
     * and no sideboarding between games. {@code false} keeps the ordinary opening.
     */
    final boolean skipOpening;

    /**
     * Optional. {@link #scenario} is this match's own turn-start snapshot ({@link TurnSnapshot}),
     * restored after its host failed: {@code GameState.setRestore} puts the board back running no
     * replacement effect, so no seat is asked "pay 2 life?" for a land that was already there.
     */
    final boolean restore;

    /**
     * Optional, with {@link #restore}: the state of the match's random ({@link PlayBridge.MatchRandom#state}) as the
     * snapshot's turn began, put back at the restored game's own first upkeep ({@link TurnSnapshot}), the
     * moment it was read. Without it the turn replays on a different random, and a shuffle in it (Land
     * Tax's, before the draw) deals a different card.
     */
    final Long rng;

    /** The match's own random, made by {@link PlayBridge#play}; {@link TurnSnapshot} reads and restores its state. */
    volatile PlayBridge.MatchRandom random;

    /**
     * The room's hand smoothing setting: Forge's filtered hands, a rule of this game
     * ({@code GameRules.setFilteredHands}), which keeps the opening hand closer to the
     * deck's land ratio and weights each mulligan's redraw toward it
     * ({@code forge.game.mulligan.HandSmoothing}). Absent is off, Forge's own default;
     * a room always says which.
     */
    final boolean handSmoothing;

    /**
     * How hard Forge's AI thinks in this match: Forge's Flat Monte Carlo search, which plays each
     * of an AI decision's options out a few times on a copy of the game and takes the best.
     * {@code off}, {@code base} (the AI profile's own search), {@code lite} (Forge's phone
     * setting) or {@code max} (its desktop setting). The server's {@code CARDTABLE_AI_FLAT_MC};
     * absent or unknown is {@code off}, the heuristic AI alone.
     */
    final String aiFlatMc;

    /**
     * Optional. Names the seat ({@code 0} or {@code 1}) the room wants
     * asked play-or-draw. {@code null} (the room sent no {@code chooser}): the
     * match's coin toss is untouched.
     * {@link PlayBridge#play} applies it by rigging the match's random, since
     * {@code forge/} always tosses a fresh coin for the first game of its own
     * {@code Match} — see {@link PlayBridge.RiggedCoinToss}'s doc for why that is enough.
     */
    final Integer chooser;

    /**
     * Optional. Both seats' starting life, a room ruleset's ({@code ForgeSpecFields.startingLife}),
     * set on every {@link RegisteredPlayer} before Forge builds the game, which reads it
     * ({@code Game}'s constructor, {@code RegisteredPlayer.getStartingLife}). {@code null}: Forge's 20.
     * A {@link #restore} keeps its snapshot's own life and ignores it.
     */
    final Integer startingLife;

    /**
     * Optional. The game type, a room ruleset's command zone ({@code ForgeSpecFields.command}):
     * {@link GameType#Commander} or {@link GameType#Oathbreaker}, applied to the lobby before it starts
     * ({@code GameLobby.applyVariant}), so {@code RegisteredPlayer.forVariants} deals each deck's
     * {@code [Commander]} section into its command zone and Commander adds 20 life. {@code null}: Constructed.
     */
    final GameType variant;

    /**
     * Optional. The table's commander, a room ruleset's ({@code ForgeSpecFields.sharedCommander}): the name of
     * the one card {@link PlayBridge#play} puts in every deck's command zone, in a {@link GameType#Commander}
     * {@link #variant}. {@code null}: each deck's command zone is its own.
     */
    final String sharedCommander;

    /** Optional. The pack Booster Tutor opens: the cube this match's decks were drafted from ({@link CubePack}). */
    final CubePack cubePack;

    final List<PlayBridge.SeatConfig> seats = new ArrayList<>();

    /**
     * Optional. A bot game: AI against AI, played straight through Forge's own {@code Match} with no
     * server, no seat and no frame ({@link PlayBridge#playHeadless}), as Forge's {@code sim} mode does.
     * {@code bestOf} games at most, first to a majority; each game past {@code gameS} seconds of wall
     * clock is drawn, as Forge's sim clock draws one. {@code 0} for an ordinary match.
     */
    final int headlessBestOf;
    final int headlessGameS;

    /** The game a bot game is playing now, for its {@code stop}; null between games and in any other match. */
    volatile Game headlessGame;

    /**
     * The server's own lobby, set once in {@link PlayBridge#play} — the one live
     * {@code Game} every {@link SeatGui} reads off directly for
     * {@link SeatGui#liveMulliganFlag()}. See that method's doc for why a seat's
     * client-side {@code IGuiGame} reads the SERVER's object at all.
     */
    volatile ServerGameLobby lobby;

    /** This match's Forge server, set with {@link #lobby}: its own port, clients and event loops. */
    volatile FServerManager server;

    final Map<Integer, SeatGui> seatGuis = new ConcurrentHashMap<>();

    /**
     * Each seat's own {@link SeatController}, as it was made: read for the seat's open input
     * ({@link SeatGui#frame}). Never through {@code Player.getController()}, which a scan swaps for
     * an AI's for its length ({@code runWithController}, {@code heldBackByCost}): a frame emitted
     * then read no input, went untagged, and the seat's next act named the window before it.
     */
    final Map<Integer, SeatController> seatControllers = new ConcurrentHashMap<>();
    /** The current game's log forward, which a rewind truncates ({@link GameLogForward#mark}). */
    volatile GameLogForward logForward;

    /**
     * The human controller deciding for {@code p}: its own, or, while a scan has swapped an AI's in
     * for the scan's length ({@code runWithController}), the seat controller made for it. A read from
     * a seat's thread runs alongside the game thread's scan; through {@code Player.getController()}
     * alone it read "no human" then (no input, no offer facts, no yield). A mind-slave's controller
     * is human and is returned as it is. Null for a player no seat holds.
     */
    PlayerControllerHuman humanOf(final forge.game.player.Player p) {
        if (p == null) { return null; }
        if (p.getController() instanceof PlayerControllerHuman h) { return h; }
        for (final SeatController sc : seatControllers.values()) {
            if (sc.getPlayer() == p) { return sc; }
        }
        return null;
    }
    /**
     * Each player's last call of a coin flip ({@link SeatController#chooseBinary}): heads or not, and how many
     * coins they had flipped this turn when they called it — the flip it is for is told before Forge counts it.
     */
    final Map<Integer, int[]> coinCalls = new ConcurrentHashMap<>();

    /**
     * The applied-act echo's own ordering. One counter for BOTH
     * seats, so {@code applied} lines from either one share a single, strictly
     * increasing {@code seq}: Forge's {@code ActGate} already takes every act of
     * this game one at a time in arrival order (ticket order), so this just
     * stamps that same order onto the lines the echo emits, for the recorder to
     * trust without re-deriving it. See {@link SeatController#applied}.
     */
    final AtomicLong appliedSeq = new AtomicLong();

    /**
     * Each seat's clicks sent to answer a selection, oldest first: the card and the selection's own
     * input, recorded as the click leaves this seat's client ({@link SeatGui#act}) and taken by the
     * click itself where Forge applies it ({@link SeatController#selectCard}). Forge's {@link ActGate}
     * holds a click until the game waits on an input and then gives it to WHATEVER input that is
     * — what lets a creature clicked right after a land play cast. A click that answered a
     * selection (Brainstorm's "up to 2 cards") is never meant for the next input, though: a burst
     * of them, past the last one the selection took, reached the priority window after it, where a
     * castable card would have been cast. So such a click is applied only to its own selection.
     */
    final Map<Integer, java.util.Deque<Object[]>> selectionClicks = new ConcurrentHashMap<>();

    java.util.Deque<Object[]> selectionClicks(final int seat) {
        return selectionClicks.computeIfAbsent(seat, s -> new java.util.concurrent.ConcurrentLinkedDeque<>());
    }

    /**
     * Every input Forge opens, numbered as it is first seen: the id each seat's {@code frame} lines
     * carry ({@link SeatGui#frame}) and its acts name back ({@link #actInputs}). Weak, so a closed
     * input is never held; 0 is "no input open".
     */
    private final Map<Object, Integer> inputIds = java.util.Collections.synchronizedMap(new java.util.WeakHashMap<>());
    private final java.util.concurrent.atomic.AtomicInteger nextInputId = new java.util.concurrent.atomic.AtomicInteger();

    int inputId(final Object input) {
        if (input == null || input instanceof InputLockUI) { return 0; }
        return inputIds.computeIfAbsent(input, k -> nextInputId.incrementAndGet());
    }

    /**
     * Each seat's acts that name the input they were made on, oldest first: the method, the card or
     * player (-1 for a button) and the input's id, recorded as the act leaves the seat's client
     * ({@link SeatGui#act}) and taken where Forge applies it ({@link SeatController#madeOnAnother}).
     * Forge's {@link ActGate} holds an act made between two inputs and hands it to whatever input
     * opens next; an act made on an input that is gone by then answered a window the seat never saw
     * (a click Forge refused there, a Cancel that became the next window's End Turn). Checked
     * at the moment Forge applies it, so no ordering between the bridge's lines matters.
     */
    final Map<Integer, java.util.Deque<Object[]>> actInputs = new ConcurrentHashMap<>();

    java.util.Deque<Object[]> actInputs(final int seat) {
        return actInputs.computeIfAbsent(seat, s -> new java.util.concurrent.ConcurrentLinkedDeque<>());
    }

    /**
     * The concede race, ORDERED shut rather than merely
     * narrowed. {@code false} until the {@code gameover} line is emitted,
     * exactly once ({@link #gameOverEmitted}'s {@code compareAndSet} is the
     * only writer).
     *
     * <p>The race: a browser learns the game is over from an ORDINARY
     * wire-synced {@code GameView} property (the client's {@code
     * view.gameOver}, `apps/ui/src/play/adapter.ts`'s {@code readBool(game,
     * 'GameOver')}) — carried by whatever {@code setGameView}/{@code
     * applyDelta} call happens to include it. {@code Match.status} only
     * becomes {@code 'over'} once THIS bridge emits a {@code gameover} line;
     * were that line to come only from {@link PlayBridge#watchForGameOver}, a
     * thread polling {@code game.isGameOver()} on its own clock, a client
     * could see the end and a reconnect-and-second-concede could reach the
     * server before the next poll tick, landing on {@code Match.status ===
     * 'running'} and skipping the refusal entirely, as 3 of 10 concede runs once did.
     *
     * <p>{@link #maybeEmitGameOverFirst()} closes this by ORDER rather than by
     * a narrower window: called at the top of {@link SeatGui#setGameView} and
     * {@link SeatGui#applyDelta} — the only two places a {@code GameOver}
     * property can reach a seat's wire — it checks the SAME live {@code Game}
     * {@link #lobby} already reads for {@link SeatGui#liveMulliganFlag()}, and
     * if it is over, emits {@code gameover} BEFORE the frame that is about to
     * carry {@code GameOver} to the client. Both lines go out on the same
     * `stdout` stream, read by Node in that same order (`host.ts`'s line
     * reader, one JSON object per line) and processed by {@code match.ts}'s
     * `onLine` synchronously in arrival order — so {@code Match.status} is
     * {@code 'over'} before the state frame that lets any client learn the
     * same thing is even written, let alone acted on. {@link PlayBridge#watchForGameOver}
     * stays as a backstop for the one case this does not cover — the match
     * ending with no seat connected to notice via a frame at all (a bot vs
     * bot match, out of scope for this bridge, but cheap to keep correct for).
     */
    final AtomicBoolean gameOverEmitted = new AtomicBoolean(false);

    /** What this match's resolutions did that the view cannot say ({@link EffectJournal}). */
    final EffectJournal effects = new EffectJournal(this);

    /** Per player id, the mode count a remembered choice could not answer ({@link BridgeGui.ModeCounts}). */
    final Map<Integer, int[]> modesPending = new ConcurrentHashMap<>();

    /** Counted down by this match's {@code stop}, or by stdin closing. */
    final CountDownLatch stop = new CountDownLatch(1);

    /** The config object itself, from a {@code start} command. */
    MatchContext(final JsonObject root) {
        matchId = root.get("matchId").getAsString();
        seed = root.has("seed") && !root.get("seed").isJsonNull() ? root.get("seed").getAsLong() : null;
        scenario = root.has("scenario") && !root.get("scenario").isJsonNull() ? root.get("scenario").getAsString() : null;
        handSmoothing = root.has("handSmoothing") && root.get("handSmoothing").getAsBoolean();
        final String flatMc = root.has("aiFlatMc") && !root.get("aiFlatMc").isJsonNull() ? root.get("aiFlatMc").getAsString() : "off";
        aiFlatMc = switch (flatMc) {
            case "base", "lite", "max" -> flatMc;
            default -> "off";
        };
        skipOpening = root.has("skipOpening") && root.get("skipOpening").getAsBoolean();
        restore = root.has("restore") && root.get("restore").getAsBoolean();
        rng = root.has("rng") && !root.get("rng").isJsonNull() ? root.get("rng").getAsLong() : null;
        chooser = root.has("chooser") && !root.get("chooser").isJsonNull() ? root.get("chooser").getAsInt() : null;
        startingLife = root.has("startingLife") && !root.get("startingLife").isJsonNull() ? root.get("startingLife").getAsInt() : null;
        final String command = root.has("command") && !root.get("command").isJsonNull() ? root.get("command").getAsString() : null;
        variant = command == null ? null : switch (command) {
            case "commander" -> GameType.Commander;
            case "oathbreaker" -> GameType.Oathbreaker;
            default -> throw new IllegalArgumentException("command is commander or oathbreaker, not " + command);
        };
        sharedCommander = root.has("sharedCommander") && !root.get("sharedCommander").isJsonNull() ? root.get("sharedCommander").getAsString() : null;
        cubePack = CubePack.of(root);
        if (sharedCommander != null && variant != GameType.Commander) {
            throw new IllegalArgumentException("sharedCommander is for a command: commander match");
        }
        final JsonObject headless = root.has("headless") && root.get("headless").isJsonObject() ? root.getAsJsonObject("headless") : null;
        headlessBestOf = headless == null ? 0 : headless.get("bestOf").getAsInt();
        headlessGameS = headless == null ? 0 : headless.get("gameS").getAsInt();
        for (final JsonElement e : root.getAsJsonArray("seats")) {
            final JsonObject s = e.getAsJsonObject();
            seats.add(new PlayBridge.SeatConfig(
                    s.get("name").getAsString(),
                    s.has("ai") && s.get("ai").getAsBoolean(),
                    s.has("deck") && !s.get("deck").isJsonNull() ? s.get("deck").getAsString() : null));
        }
    }

    /**
     * Why this config cannot be played, or null. Asked before Forge is touched. A match
     * with no human seat cannot: Forge's {@code HostedMatch.startGame} watches such a game
     * through {@code GuiBase.getInterface().getNewGuiGame()}, which here is the desktop
     * GUI, and its Swing frame throws {@code HeadlessException} on the match's thread. A bot game
     * ({@link #headlessBestOf}) never reaches {@code HostedMatch}, so it is the one that may, and must.
     */
    String refusal() {
        if (seats.size() != 2) { return "a match has exactly two seats, got " + seats.size(); }
        final boolean allAi = seats.stream().allMatch(PlayBridge.SeatConfig::ai);
        if (headlessBestOf > 0) {
            if (!allAi) { return "a bot game is AI against AI"; }
            // Forge tells its players apart by name (LobbyPlayer.equals): one name would be one player.
            if (seats.get(0).name().equals(seats.get(1).name())) { return "a bot game's two seats need two names"; }
            if (headlessGameS <= 0) { return "a bot game needs a clock for each game"; }
            return null;
        }
        if (allAi) { return "a match needs a human seat: Forge cannot host AI against AI headless"; }
        return null;
    }

    /**
     * Set by {@link #closeWith} under {@link PlayBridge#emit}'s lock: the match has said {@code stopped}, and a
     * line its threads still deliver (Forge's client hands a seat its {@code finishGame} after the match let it
     * go) is refused. The JVM's lines are routed by id alone, and a restore of this id may already run here.
     */
    private boolean closed;
    /** Lines refused since stderr last counted them, and when it did. */
    private int refused;
    private long refusedSaidAt;

    /** Every line about this match goes out here, and none after its {@code stopped}. */
    void emit(final JsonObject line) {
        synchronized (PlayBridge.class) {
            if (!closed) { PlayBridge.emit(matchId, line); return; }
            refused++;
            final long now = System.currentTimeMillis();
            if (now - refusedSaidAt < 1000) { return; }
            System.err.println("[bridge] match " + matchId + ": " + refused + " line(s) after its stop, not sent (the last a " + line.get("t") + " on " + Thread.currentThread().getName() + ")");
            refusedSaidAt = now;
            refused = 0;
        }
    }

    /** Says {@code line}, this match's last: nothing is sent for it after ({@link #closed}). */
    void closeWith(final JsonObject line) {
        synchronized (PlayBridge.class) {
            PlayBridge.emit(matchId, line);
            closed = true;
        }
    }

    /** Set once by {@link #fail}: a match is failed at most once, whoever notices first. */
    final AtomicBoolean failed = new AtomicBoolean(false);

    /**
     * This match cannot go on, said from outside the match's code: the game thread's
     * uncaught-exception handler ({@link PlayBridge#uncaught}), a seat client's Netty thread
     * ({@link #seatDisconnected}), or a throw out of the match's own thread
     * ({@link PlayBridge#startMatch}). Never throws. Says {@code fatal} for this match and stops
     * it, and its own thread unwinds through {@link PlayBridge#startMatch}.
     */
    void fail(final String message, final Throwable cause) {
        if (!failed.compareAndSet(false, true)) { return; }
        emit(PlayBridge.fatalLine(message, cause));
        stop.countDown();
    }

    /**
     * A seat's loopback client lost its connection to this match's Forge server
     * ({@code FGameClient}'s {@code channelInactive} tells every lobby listener). Nothing
     * reconnects it — Forge's server forgets the client, and every later press logs
     * {@code No encoder in client pipeline} — so the seat can never act again and the match
     * is failed, which tells both players. A close this bridge made itself (the match was
     * stopped, or its game is over) is not a failure.
     */
    void seatDisconnected(final int seat) {
        // Forge's clients try to come back on their own; this match is over, so none of them does.
        for (final FGameClient c : clients) { c.beginShutdown(); }
        if (stop.getCount() == 0 || gameOverEmitted.get()) { return; }
        fail("seat " + seat + " lost its connection to Forge's server", null);
    }

    /** The seats' loopback clients ({@link PlayBridge#startMatch}). */
    final List<FGameClient> clients = new java.util.concurrent.CopyOnWriteArrayList<>();

    /** This match cannot go on: it ends alone ({@link PlayBridge.MatchFailed}, caught by the match's own thread). */
    void fatal(final String message, final Throwable cause) {
        emit(PlayBridge.fatalLine(message, cause));
        throw new PlayBridge.MatchFailed(message);
    }

    /**
     * The live {@code Game}, straight off {@link #lobby} — the same access
     * {@link SeatGui#liveMulliganFlag()} uses, and for the same reason: this
     * bridge's own synthetic/additive data has no other route to the engine's
     * current truth.
     */
    Game liveGame() {
        final ServerGameLobby l = lobby;
        if (l == null) { return null; }
        final HostedMatch hosted = l.getHostedMatch();
        return hosted == null ? null : hosted.getGame();
    }

    /**
     * See {@link #gameOverEmitted}'s doc. Idempotent; safe to call from any seat's thread. One thread at a
     * time, so a caller that finds the line claimed returns only once it is written: whatever it sends next,
     * Forge's own {@code finishGame} above all, comes after it.
     */
    synchronized void maybeEmitGameOverFirst() {
        final Game game = liveGame();
        if (game == null || !game.isGameOver()) { return; }
        if (!gameOverEmitted.compareAndSet(false, true)) { return; }
        if ("slow-gameover".equals(PlayBridge.FAULT)) {
            try {
                Thread.sleep(1_000);
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        final JsonObject o = PlayBridge.line("gameover");
        final var outcome = game.getOutcome();
        o.addProperty("winner", outcome == null || outcome.getWinningLobbyPlayer() == null
                ? null : outcome.getWinningLobbyPlayer().getName());
        // Who lost, by the ids the views carry: the server tells every seat with this
        // (`Match.finishSeat`), because neither `GameOver` nor `finishGame()` is sure to reach one.
        final JsonArray losers = new JsonArray();
        // Why each of them lost, in Forge's own terms (`PlayerOutcome.lossState`, `GameLossReason`), so a
        // screen says what Forge decided instead of guessing it from the board.
        final JsonArray lost = new JsonArray();
        for (final forge.game.player.Player p : game.getRegisteredPlayers()) {
            if (!p.hasLost()) { continue; }
            losers.add(p.getId());
            final forge.game.player.PlayerOutcome why = p.getOutcome();
            final JsonObject l = new JsonObject();
            l.addProperty("player", p.getId());
            l.addProperty("reason", why.lossState.name());
            if (why.loseConditionSpell != null) { l.addProperty("source", why.loseConditionSpell); }
            lost.add(l);
        }
        o.add("losers", losers);
        o.add("lost", lost);
        emit(o);
    }
}
