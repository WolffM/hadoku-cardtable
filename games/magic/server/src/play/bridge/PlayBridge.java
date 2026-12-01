/*
 * hadoku-cardtable: the Forge match bridge.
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

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import forge.LobbyPlayer;
import forge.StaticData;
import forge.GuiDesktop;
import forge.card.CardDb;
import forge.card.CardRules;
import forge.card.CardTypeView;
import forge.card.ICardFace;
import forge.card.MagicColor;
import forge.card.mana.ManaCost;
import forge.deck.CardPool;
import forge.deck.Deck;
import forge.deck.DeckSection;
import forge.deck.io.DeckSerializer;
import forge.game.Game;
import forge.game.GameEndReason;
import forge.game.GameEntityView;
import forge.game.GameRules;
import forge.game.GameState;
import forge.game.GameType;
import forge.game.GameView;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.ability.effects.ChosenSet;
import forge.game.event.GameEventCombatUpdate;
import forge.game.card.CardFaceView;
import forge.game.card.CardView;
import forge.game.card.CounterType;
import forge.game.cost.*;
import forge.game.keyword.KeywordCollectionView;
import forge.game.keyword.KeywordView;
import forge.game.phase.PhaseType;
import forge.game.player.DelayedReveal;
import forge.game.player.IHasIcon;
import forge.game.player.PlayerView;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.spellability.SpellAbilityView;
import forge.game.spellability.StackItemView;
import forge.game.spellability.TargetChoices;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.GameLobby.GameLobbyData;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.match.LobbySlot;
import forge.gamemodes.match.input.ActGate;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.match.input.InputPayMana;
import forge.gamemodes.match.LobbySlotType;
import forge.gamemodes.match.NextGameDecision;
import forge.gamemodes.match.YieldUpdate;
import forge.gamemodes.match.Selection;
import forge.gamemodes.net.ChatMessage;
import forge.gamemodes.net.DeltaPacket;
import forge.gamemodes.net.NetworkGuiGame;
import forge.gamemodes.net.client.ClientGameLobby;
import forge.gamemodes.net.client.FGameClient;
import forge.gamemodes.net.event.UpdateLobbyPlayerEvent;
import forge.gamemodes.net.server.DeltaSyncManager;
import forge.gamemodes.net.server.FServerManager;
import forge.gamemodes.net.server.RemoteClient;
import forge.gamemodes.net.server.RemoteClientGuiGame;
import forge.gamemodes.net.server.ServerGameLobby;
import forge.gui.GuiBase;
import forge.gui.interfaces.IGuiGame;
import forge.interfaces.IGameController;
import forge.interfaces.ILobbyListener;
import forge.interfaces.IUpdateable;
import forge.item.IPaperCard;
import forge.item.PaperCard;
import forge.localinstance.properties.ForgeConstants;
import forge.localinstance.properties.ForgeNetPreferences;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.localinstance.skin.FSkinProp;
import forge.model.FModel;
import forge.player.AutoYieldStore;
import forge.player.GamePlayerUtil;
import forge.player.PlayerControllerHuman;
import forge.player.PlayerZoneUpdate;
import forge.sound.MusicPlaylist;
import forge.toolbox.MouseTriggerEvent;
import forge.trackable.TrackableCollection;
import forge.trackable.TrackableObject;
import forge.trackable.TrackableProperty;
import forge.trackable.TrackableTypes;
import forge.util.FSerializableFunction;
import forge.util.FileSection;
import forge.util.ITriggerEvent;

import com.google.common.collect.Multiset;
import com.google.common.eventbus.Subscribe;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.security.SecureRandom;
import java.util.Random;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;

import org.apache.commons.lang3.tuple.Pair;

/**
 * One Forge match, driven over stdin/stdout by the Node server
 * ({@code packages/game-server/src/play/host.ts}). Read {@code games/magic/server/src/play/README.md}
 * first.
 *
 * <p><b>Shape: architecture (b) of {@code docs/spikes/itoclient.md}.</b> The match is
 * hosted by stock Forge — {@link FServerManager}'s Netty server, a {@link ServerGameLobby},
 * a {@link RemoteClientGuiGame} per seat building that seat's delta stream — and every
 * human seat is a real, stock {@link FGameClient} connected to it over loopback. What is
 * ours is the client's {@code IGuiGame}, {@link SeatGui}: where Forge's desktop client
 * would draw, it writes one JSON line per protocol call. Nothing in {@code forge/} is
 * modified, and — with one exception — nothing here reaches into Forge's server: the
 * seam is the one {@code IToClient} already crosses.
 *
 * <p><b>The one exception: {@link SeatGui#liveMulliganFlag()}.</b> Wave 30 §B. Forge's
 * own server-side proxy, {@code RemoteClientGuiGame}, syncs the trackable graph
 * (walks it and puts a changed property on a {@code DeltaPacket}) only for the
 * {@code showPromptMessage} overload carrying a {@code CardView}, never for
 * {@code updateButtons} or the no-card {@code showPromptMessage} —
 * {@code RemoteClientGuiGame.java:330-337}, whose own comment says why: the
 * {@code card == null} path is shared with the live-game-thread auto-pass timer, and
 * walking the graph there would race it. {@code InputLondonMulligan} sets
 * {@code GameView.Mulligan} correctly and then makes exactly those two unsynced calls,
 * so the flag never reaches a {@code DeltaPacket} for the life of that input — read
 * from {@code forge/}'s real source in the deploy tree, and measured: see
 * {@code docs/planning/wave30-evidence/B-item1-mulligan-root-cause.md}. {@link MatchContext#lobby}
 * (set once in {@link #play}) is what lets {@link SeatGui} read the SERVER's live
 * {@code Game} directly for that one property instead of waiting on a wire that never
 * carries it; {@link SeatGui#syncMulliganFlag()} is where every read happens and why
 * each one is safe.
 *
 * <p><b>Matches per JVM.</b> Each match has a Forge server of its own (our fork makes
 * {@link FServerManager} an instance per server; {@code getInstance()} is only the default
 * one), and everything per match lives in its {@link MatchContext}. A cold start or a spare
 * hosts one match and exits with it, which is how {@code host.ts} runs every match today;
 * {@code --host} ({@link #hostMode}) hosts any number, each addressed by its id. See
 * {@code docs/spikes/multi-match-jvm.md}.
 *
 * <p><b>Protocol.</b> Stdout carries JSON lines and nothing else — {@code System.out} is
 * pointed at stderr before Forge is touched, so Forge's own logging cannot interleave.
 * Lines out: {@code warm} (a spare only), {@code ready}, {@code frame} (a
 * {@code @hadoku/forge-wire} ServerFrame for one seat), {@code probe}, {@code gameover}, {@code log}
 * (one entry of Forge's game log, or an action it does not log, worded per player:
 * {@link BridgeGui.GameLogForward}), {@code cutoff} (Forge cut an AI decision short:
 * {@link CutoffWatch}),
 * {@code fatal}. Lines in: {@code start} (a spare's first line only), {@code reply},
 * {@code abort}, {@code act}, {@code probe}, {@code stop}. See {@link #main} for the
 * warm spare.
 *
 * <p><b>What is not forwarded.</b> The events arm of every {@code applyDelta} is left out:
 * events carry card names, including the card an opponent just drew, and the Node side
 * has no per-event visibility rule. What a player may read of the game's events is
 * Forge's own game log, which {@code log} carries instead. {@code applyYieldUpdate} and the 20 protocol
 * methods outside the 38 a browser needs are not forwarded either. {@code sideboard} is
 * answered with {@code null} (keep the deck as it is) and reported — a one-game match
 * never asks it.
 */
public final class PlayBridge {

    private PlayBridge() { }

    /** Stdout, before it is redirected. The only thing that writes to it is {@link #emit}. */
    private static PrintStream protocol;

    /**
     * {@code serializeNulls}: the default Gson silently DROPS a member whose value is
     * JSON null, and on this wire null is a value — {@code showPromptMessage.card},
     * a cleared property in a delta. Observed on the first run: every prompt arrived
     * without its {@code card} key and failed forge-wire's strict schema.
     */
    private static final Gson GSON = new GsonBuilder().serializeNulls().create();

    /**
     * What a line about no match in particular carries as its {@code match}: a spare's or a
     * host's own id until it hosts anything, and in a one-match JVM the match's id from then
     * on — so a one-match JVM stamps every line with its match, as it always has.
     */
    static volatile String processId = "";

    /**
     * {@code --host <hostId>}: this JVM hosts any number of matches at once, each begun by a
     * {@code start} line and ended by its own {@code stop}, and runs until stdin closes or a
     * {@code stop} names the host. Otherwise (a cold start or a spare) it hosts one match and
     * exits with it. Test- and host-agent-only today: {@code host.ts} still runs one JVM per
     * match. See {@code docs/spikes/multi-match-jvm.md}.
     */
    static volatile boolean hostMode = false;

    /** Every match this JVM hosts, by id: one, unless {@link #hostMode}. */
    static final Map<String, MatchContext> MATCHES = new ConcurrentHashMap<>();

    /**
     * How often {@link #startAlive} says {@code alive}. {@code host.ts} fails a match whose JVM
     * has said nothing for {@code JvmHostConfig.unresponsiveMs}; see its "Liveness" section for
     * the numbers.
     */
    static final long ALIVE_MS = Long.getLong("cardtable.aliveMs", 2000L);

    /**
     * A TEST-only fault, off unless {@code -Dcardtable.fault=<kind>} is on the JVM's command line,
     * which {@code host.ts} never puts there (a test does, through
     * {@code CARDTABLE_PLAY_JVM_OPTS}/{@code JvmHostConfig.jvmOpts}). {@code game-throw}: the game
     * thread throws an {@code Error} from inside the game, as an engine bug would.
     * {@code oom}: a thread of its own runs out of heap once the match is ready.
     * {@code match-throw}: the match's own thread throws an {@code Error} once the match is ready.
     * {@code slow-view}: a seat's thread holds each update that brings new objects 400 ms before it
     * applies it, as a loaded host does, so what reads the seat's view mid-update can be seen.
     * {@code slow-scan}: a seat's actionable scan for a live input waits 1 s before it starts, as a loaded
     * host does, so the input is open in Forge well before any of its frames reach the seat.
     * {@code slow-apply}: the same update is sent to Node first and then held 2 s before the seat's
     * client applies it, so what Node does with a card it was just shown meets a view without it.
     * {@code life-throw}: every read of {@link SeatGui#lifePaying} throws, as one did when the game thread
     * took a mind-control controller off a player between Forge's own isEmpty and lastEntry.
     */
    static final String FAULT = System.getProperty("cardtable.fault", "");

    /**
     * A TEST-only override of Forge's AI cutoff ({@code Game.AI_TIMEOUT}, 5 s), in seconds: off
     * unless {@code -Dcardtable.aiTimeoutSec=<n>} is on the JVM's command line, which
     * {@code host.ts} never puts there. {@code 0} cuts every AI scan short, so a test can make
     * {@link CutoffWatch} speak.
     */
    static final int AI_TIMEOUT_SEC = Integer.getInteger("cardtable.aiTimeoutSec", -1);

    /**
     * The heap one game's undo history may pin ({@code UndoManager.setRetainedBudget}), in bytes. Forge's own cap is a
     * seventh of the heap for its one game; a JVM here hosts up to {@code MATCHES_PER_JVM} (25), so each game gets a
     * seventh of the heap shared out among them, unless {@code -Dcardtable.undoBudgetMb} says otherwise. The oldest
     * steps go first when a history outgrows it, and a history that reaches back only to the opponent's last
     * priority is a few steps long.
     */
    static final long UNDO_BUDGET_BYTES = Long.getLong("cardtable.undoBudgetMb", Runtime.getRuntime().maxMemory() / 7 / 25 >> 20) << 20;

    /**
     * How long Forge's priority-time scan ({@code AvailableActions.scan}) may run, in ms. Forge's own budget is 50 ms a
     * card, 1.5 s at most ({@code PlayerControllerHuman.computeAvailableActionsBudgetMs}), and a scan that runs out
     * marks every card it has not reached as a play. Desktop Forge spends that budget to keep its own window
     * responsive. Here the scan is what the seat is offered and what the auto-pass reads, and a click on a card is
     * checked in full ({@code InputPassPriority.onCardSelected}, {@code AvailableActions.offered}) with no budget, so a
     * card the cut-short scan offered is refused: Remand on an empty stack, a scan of 22 cards on a loaded claw (#92).
     * So the scan is given the time to finish. This is a hang guard, not a budget; {@code -Dcardtable.scanBudgetMs}
     * overrides it, which only a test does.
     */
    static final int SCAN_BUDGET_MS = Integer.getInteger("cardtable.scanBudgetMs", 10_000);

    /**
     * Each match's game thread while its game runs, set by its start-game hook and cleared by its
     * end-game hook ({@link BridgeGui#hostMatch}): Forge's game threads are pooled and unnamed per
     * match, so this is how {@link CutoffWatch} knows whose game printed.
     */
    static final Map<Thread, MatchContext> GAME_THREADS = new ConcurrentHashMap<>();

    /**
     * Forge's own {@code System.out}, on its way to stderr, watched for one line:
     * {@code AiController.chooseSpellAbilityToPlayFromList} prints {@link #MARK} and the eval
     * thread's stack, on the game thread, each time its wall-clock cutoff
     * ({@code Game.AI_TIMEOUT}) stops an AI decision short and the AI plays its best so far. No
     * protocol call says so, and it is the one sign that a host is too slow for its AI. Each
     * becomes a {@code cutoff} line for the match whose game thread printed it
     * ({@link #GAME_THREADS}), with {@code where} the eval thread's top Forge frame (absent when
     * the cutoff came before the eval thread reached Forge's code); one from a
     * thread no match owns is the JVM's, stamped with {@link #processId}. The text still reaches
     * stderr as it was.
     */
    static final class CutoffWatch extends PrintStream {
        static final String MARK = "AI eval thread at timeout:";

        CutoffWatch(final PrintStream to) {
            super(to, true, StandardCharsets.UTF_8);
        }

        @Override public void println(final Object x) { seen(String.valueOf(x)); super.println(x); }
        @Override public void println(final String x) { seen(x); super.println(x); }

        private static void seen(final String text) {
            if (text == null || !text.startsWith(MARK)) { return; }
            final JsonObject o = line("cutoff");
            for (final String l : text.split("\n")) {
                final String f = l.trim();
                if (f.startsWith("at forge.")) {
                    final String call = f.substring(3, f.indexOf('(') > 0 ? f.indexOf('(') : f.length());
                    final int method = call.lastIndexOf('.');
                    final int owner = call.lastIndexOf('.', method - 1);
                    o.addProperty("where", call.substring(owner + 1));
                    break;
                }
            }
            final MatchContext m = GAME_THREADS.get(Thread.currentThread());
            if (m != null) {
                m.emit(o);
            } else {
                emit(processId, o);
            }
        }
    }

    /**
     * Liveness, from a thread no game, seat or Netty work runs on: one {@code alive} line every
     * {@link #ALIVE_MS} for as long as the JVM runs, from before Forge boots. A JVM that is
     * stopped (SIGSTOP), wedged in a stop-the-world pause or otherwise not scheduled says
     * nothing, and {@code host.ts} notices the silence. It says nothing about a single match's
     * game: a dead game thread is {@link #uncaught}'s.
     */
    static void startAlive() {
        final Thread t = new Thread(() -> {
            while (true) {
                try {
                    Thread.sleep(ALIVE_MS);
                } catch (final InterruptedException e) {
                    return;
                }
                emit(processId, line("alive"));
            }
        }, "bridge-alive");
        t.setDaemon(true);
        t.start();
    }

    /**
     * Forge runs a game through {@code GameAction.invoke} → {@code ThreadUtil.invokeInGameThread},
     * a bare {@code ExecutorService.execute} with no handler, so a throw out of the game ends
     * the game thread and nothing else: the players would wait for good. Each match's start-game
     * hook therefore gives the thread its game runs on a handler of its own that fails that match
     * ({@link BridgeGui#hostMatch}); a per-thread handler outranks the JVM's default, whoever
     * sets that.
     *
     * <p>This is the JVM's default, for what the per-thread one cannot cover: a game thread that
     * throws before its match's hook ran. In a one-match JVM that thread can only be the match's;
     * in a {@link #hostMode} JVM it cannot be told whose, and is printed like anything else.
     * Installed after Forge's own {@code forge.error.ExceptionHandler} is loaded, because that
     * class's static initializer replaces the default handler whenever it first loads.
     */
    static void uncaught(final Thread t, final Throwable e) {
        if (!hostMode && t.getName().startsWith("Game") && MATCHES.size() == 1) {
            MATCHES.values().iterator().next().fail("Forge's game thread failed", e);
            return;
        }
        System.err.print("Exception in thread \"" + t.getName() + "\" ");
        e.printStackTrace(System.err);
    }

    static void installUncaught() throws ClassNotFoundException {
        Class.forName("forge.error.ExceptionHandler");
        Thread.setDefaultUncaughtExceptionHandler(PlayBridge::uncaught);
    }

    static synchronized void emit(final String match, final JsonObject line) {
        line.addProperty("match", match);
        protocol.println(GSON.toJson(line));
        protocol.flush();
    }

    /**
     * {@code {"t":"dropped","seat":n,"method":"selectCard","card":id,"why":"…"}}: a click this bridge
     * kept from Forge, because the selection it was sent to answer had closed
     * ({@link MatchContext#selectionClicks}). Never applied, so never echoed as {@code applied}.
     */
    static void dropped(final MatchContext match, final int seat, final String method, final int card, final String why) {
        final JsonObject o = line("dropped");
        o.addProperty("seat", seat);
        o.addProperty("method", method);
        o.addProperty("card", card);
        o.addProperty("why", why);
        emit(match.matchId, o);
    }

    static JsonObject line(final String type) {
        final JsonObject o = new JsonObject();
        o.addProperty("t", type);
        return o;
    }

    /** The JVM cannot go on: say so for {@code match} and exit. */
    static void fatal(final String match, final String message, final Throwable cause) {
        final JsonObject o = line("fatal");
        o.addProperty("message", message + (cause == null ? "" : ": " + cause));
        emit(match, o);
        if (cause != null) {
            cause.printStackTrace(System.err);
        }
        Runtime.getRuntime().halt(1);
    }

    // =========================================================== configuration

    /** {@code {"matchId":..,"seed":long?,"seats":[{"name":..,"ai":bool,"deck":".dck text"|null}, ...]}} */
    record SeatConfig(String name, boolean ai, String deck) { }

    static MatchContext readConfig(final Path file) throws IOException {
        return new MatchContext(JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject());
    }

    /** A match ended by its own {@link MatchContext#fatal} in a {@link #hostMode} JVM; the others go on. */
    static final class MatchFailed extends RuntimeException {
        private static final long serialVersionUID = 1L;

        MatchFailed(final String message) {
            super(message);
        }
    }

    /**
     * One match and everything that is its own: its config, its Forge server and lobby, its
     * seats, its journal of effects. Nothing per match is static, so one JVM can host several
     * ({@link #hostMode}); what stays static is per JVM — Forge's model, the stdout protocol,
     * {@link #CLIENT_THREADS} (each seat client has threads of its own).
     */
    static final class MatchContext {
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
         * Optional. Wave 33 §S — a TEST-only starting position: the text of a Forge puzzle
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
         * Optional, with {@link #restore}: the state of the match's random ({@link MatchRandom#state}) as the
         * snapshot's turn began, put back at the restored game's own first upkeep ({@link TurnSnapshot}), the
         * moment it was read. Without it the turn replays on a different random, and a shuffle in it (Land
         * Tax's, before the draw) deals a different card.
         */
        final Long rng;

        /** The match's own random, made by {@link #play}; {@link TurnSnapshot} reads and restores its state. */
        volatile MatchRandom random;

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
         * Wave 71 §E. Optional. Names the seat ({@code 0} or {@code 1}) the room wants
         * asked play-or-draw. {@code null} (the room sent no {@code chooser}): the
         * match's coin toss is untouched, byte-identical to before this wave.
         * {@link PlayBridge#play} applies it by rigging the match's random, since
         * {@code forge/} always tosses a fresh coin for the first game of its own
         * {@code Match} — see {@link RiggedCoinToss}'s doc for why that is enough.
         */
        final Integer chooser;

        /**
         * Optional. Both seats' starting life, a room ruleset's ({@code ForgeSpecFields.startingLife}),
         * set on every {@link RegisteredPlayer} before Forge builds the game, which reads it
         * ({@code Game}'s constructor, {@code RegisteredPlayer.getStartingLife}). {@code null}: Forge's 20.
         * A {@link #restore} keeps its snapshot's own life and ignores it.
         */
        final Integer startingLife;

        final List<SeatConfig> seats = new ArrayList<>();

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
        volatile BridgeGui.GameLogForward logForward;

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
         * Wave 78 §A — the applied-act echo's own ordering. One counter for BOTH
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
         * (a click Forge refused there, a Cancel that became the next window's End Turn, #40). Checked
         * at the moment Forge applies it, so no ordering between the bridge's lines matters.
         */
        final Map<Integer, java.util.Deque<Object[]>> actInputs = new ConcurrentHashMap<>();

        java.util.Deque<Object[]> actInputs(final int seat) {
            return actInputs.computeIfAbsent(seat, s -> new java.util.concurrent.ConcurrentLinkedDeque<>());
        }

        /**
         * Wave 33 §S item 4 — the concede race, ORDERED shut rather than merely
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
         * before wave 33 that line came only from {@link PlayBridge#watchForGameOver}, a
         * thread polling {@code game.isGameOver()} on its own clock — so a client
         * could see the end and a reconnect-and-second-concede could reach the
         * server before the next poll tick, landing on {@code Match.status ===
         * 'running'} and skipping the refusal entirely (measured: 3 of 10 runs of
         * `e2e/w31.spec.ts`'s concede test; see {@code wave33-evidence/s4-concede.md}).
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

        /** What this match's resolutions did that the view cannot say ({@link BridgeGui.EffectJournal}). */
        final BridgeGui.EffectJournal effects = new BridgeGui.EffectJournal(this);

        /** Per player id, the mode count a remembered choice could not answer ({@link BridgeGui.ModeCounts}). */
        final Map<Integer, int[]> modesPending = new ConcurrentHashMap<>();

        /** Counted down by this match's {@code stop}, or by stdin closing. */
        final CountDownLatch stop = new CountDownLatch(1);

        /** The config object itself — from the file (cold) or a {@code start} command. */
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
            final JsonObject headless = root.has("headless") && root.get("headless").isJsonObject() ? root.getAsJsonObject("headless") : null;
            headlessBestOf = headless == null ? 0 : headless.get("bestOf").getAsInt();
            headlessGameS = headless == null ? 0 : headless.get("gameS").getAsInt();
            for (final JsonElement e : root.getAsJsonArray("seats")) {
                final JsonObject s = e.getAsJsonObject();
                seats.add(new SeatConfig(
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
            final boolean allAi = seats.stream().allMatch(SeatConfig::ai);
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

        void emit(final JsonObject line) {
            PlayBridge.emit(matchId, line);
        }

        /** Set once by {@link #fail}: a match is failed at most once, whoever notices first. */
        final AtomicBoolean failed = new AtomicBoolean(false);

        /**
         * This match cannot go on, said from outside the match's code: the game thread's
         * uncaught-exception handler ({@link PlayBridge#uncaught}), a seat client's Netty thread
         * ({@link #seatDisconnected}), or a throw out of the match's own thread
         * ({@link PlayBridge#startMatch}). Never throws. A one-match JVM says {@code fatal} and
         * exits, as {@link #fatal} does; a {@link #hostMode} JVM says {@code fatal} for this
         * match and stops it, and its own thread unwinds through {@link PlayBridge#startMatch}.
         */
        void fail(final String message, final Throwable cause) {
            if (!failed.compareAndSet(false, true)) { return; }
            if (!hostMode) {
                PlayBridge.fatal(matchId, message, cause);
            }
            final JsonObject o = line("fatal");
            o.addProperty("message", message + (cause == null ? "" : ": " + cause));
            // Where it threw, on the line itself: stderr is a file of the run, often gone by the time
            // anyone reads the failure, and a ConcurrentModificationException's message names nothing.
            if (cause != null) {
                final JsonArray frames = new JsonArray();
                final StackTraceElement[] trace = cause.getStackTrace();
                for (int i = 0; i < Math.min(FATAL_FRAMES, trace.length); i++) {
                    frames.add(trace[i].toString());
                }
                o.add("frames", frames);
            }
            emit(o);
            if (cause != null) {
                cause.printStackTrace(System.err);
            }
            stop.countDown();
        }

        /** How many of a failure's stack frames its {@code fatal} line carries. */
        private static final int FATAL_FRAMES = 12;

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

        /** The seats' loopback clients ({@link #startMatch}). */
        final List<FGameClient> clients = new java.util.concurrent.CopyOnWriteArrayList<>();

        /**
         * This match cannot go on. A one-match JVM exits, as it always has; a {@link #hostMode}
         * JVM ends this match alone ({@link MatchFailed}, caught by the match's own thread).
         */
        void fatal(final String message, final Throwable cause) {
            if (!hostMode) {
                PlayBridge.fatal(matchId, message, cause);
            }
            final JsonObject o = line("fatal");
            o.addProperty("message", message + (cause == null ? "" : ": " + cause));
            emit(o);
            if (cause != null) {
                cause.printStackTrace(System.err);
            }
            throw new MatchFailed(message);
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

        /** See {@link #gameOverEmitted}'s doc. Idempotent; safe to call from any seat's thread. */
        void maybeEmitGameOverFirst() {
            final Game game = liveGame();
            if (game == null || !game.isGameOver()) { return; }
            if (!gameOverEmitted.compareAndSet(false, true)) { return; }
            final JsonObject o = line("gameover");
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

    /**
     * A seat's {@code .dck} text as Forge's deck — the one place every deck, drafted or from the
     * library, becomes the deck Forge plays. Each card line is first given the name Forge's card
     * database files the card under ({@link #forgeCardName}).
     */
    static Deck parseDeck(final String dck) {
        final List<String> lines = Arrays.asList(dck.split("\\r?\\n"));
        final Map<String, List<String>> sections = FileSection.parseSections(lines);
        final CardDb cards = StaticData.instance().getCommonCards();
        // DeckSerializer.readDeckMetadata reads "metadata" by this exact name; every other section holds cards.
        sections.replaceAll((name, body) -> "metadata".equals(name) ? body : forgeCardLines(body, n -> cards.getRules(n, false)));
        final Deck deck = DeckSerializer.fromSections(sections);
        if (deck == null || deck.getMain() == null || deck.getMain().countAll() == 0) {
            throw new IllegalArgumentException("the .dck text has no main deck");
        }
        return deck;
    }

    /** {@code lines} of a card section, each naming its card by {@link #forgeCardName}; anything else as it was. */
    static List<String> forgeCardLines(final List<String> lines, final Function<String, CardRules> rules) {
        final List<String> out = new ArrayList<>(lines.size());
        for (final String line : lines) {
            // Forge's own reading of a card line: its count, then the request (CardPool.processCardList).
            final List<Pair<String, Integer>> read = CardPool.processCardList(List.of(line));
            if (read.isEmpty()) { out.add(line); continue; }
            final String request = read.get(0).getLeft();
            final String name = CardDb.CardRequest.fromString(request).cardName;
            final String forge = forgeCardName(name, rules);
            out.add(forge.equals(name) ? line : read.get(0).getRight() + " " + forge + request.substring(name.length()));
        }
        return out;
    }

    /**
     * The name Forge's card database files a card under, for a name written {@code Front // Back}
     * the way Scryfall names every two-faced card (and so the cube, and a drafted deck's lines).
     *
     * Forge's name is {@code CardRules.getName()} ({@code forge-core/.../card/CardRules.java:200}):
     * both faces joined with {@code " // "} only when the layout combines them
     * ({@code CardSplitType.Split}, the one {@code FaceSelectionMethod.COMBINE}: split, aftermath,
     * fuse and rooms, all {@code AlternateMode:Split}), the front face alone for every other layout
     * (transform, modal double-faced, adventure, flip, omen, meld). {@code CardDb.addCard} indexes a
     * card under that name and each face's own, never the joined pair, so a transform card named the
     * Scryfall way is no card at all and Forge removes it at the start of the match.
     *
     * The front face's card is the card only when its other face is the back face named. A split
     * card's halves are no card's primary name, so its joined name is kept as written; a pair that
     * is not one card is left for Forge to refuse.
     */
    static String forgeCardName(final String name, final Function<String, CardRules> rules) {
        final int cut = name.indexOf(" // ");
        if (cut < 0) { return name; }
        final CardRules card = rules.apply(name.substring(0, cut));
        final ICardFace back = card == null ? null : card.getOtherPart();
        return back != null && back.getName().equals(name.substring(cut + 4)) ? card.getName() : name;
    }

    /** The cards of {@code deck} Forge has no card for: what {@code Deck.getValid} removes when the match starts. */
    static List<String> unsupportedIn(final Deck deck) {
        final List<String> out = new ArrayList<>();
        for (final Map.Entry<DeckSection, CardPool> part : deck) {
            for (final Map.Entry<PaperCard, Integer> e : part.getValue()) {
                if (e.getKey().getRules() != null && e.getKey().getRules().isUnsupported()) { out.add(e.getKey().getName()); }
            }
        }
        return out;
    }

    /** A random quest precon with at least 40 cards in its main deck. */
    static Deck randomPrecon(final Random random) {
        final File dir = new File(ForgeConstants.QUEST_PRECON_DIR);
        final File[] files = dir.listFiles((d, n) -> n.endsWith(".dck"));
        if (files == null || files.length == 0) {
            throw new IllegalStateException("no precon decks in " + dir.getAbsolutePath());
        }
        return randomPrecon(files, random);
    }

    /**
     * {@link #randomPrecon(Random)} over the precon files {@code listing}, in the order a directory
     * listing gave them. That order is the filesystem's and differs between hosts, so the files are
     * put in name order before the shuffle: the same seed deals the same precon on every machine.
     */
    static Deck randomPrecon(final File[] listing, final Random random) {
        final List<File> shuffled = new ArrayList<>(Arrays.asList(listing));
        shuffled.sort(java.util.Comparator.comparing(File::getName));
        Collections.shuffle(shuffled, random);
        for (final File f : shuffled) {
            final Deck d = DeckSerializer.fromFile(f);
            if (d != null && d.getMain() != null && d.getMain().countAll() >= 40) {
                return d;
            }
        }
        throw new IllegalStateException("no precon in " + Arrays.toString(listing) + " has 40 cards");
    }

    // ============================================================ JSON encoding

    static JsonObject ref(final String kind, final int id) {
        final JsonObject o = new JsonObject();
        o.addProperty("kind", kind);
        o.addProperty("id", id);
        return o;
    }

    /** A {@code refs.ts} reference, or null for a value that is not an entity. */
    static JsonObject refOf(final Object o) {
        if (o instanceof CardView cv) { return ref("card", cv.getId()); }
        if (o instanceof PlayerView pv) { return ref("player", pv.getId()); }
        if (o instanceof SpellAbilityView sa) { return ref("spellAbility", sa.getId()); }
        if (o instanceof StackItemView si) { return ref("stackItem", si.getId()); }
        return null;
    }

    static JsonElement refOrNull(final Object o) {
        final JsonObject r = refOf(o);
        return r == null ? JsonNull.INSTANCE : r;
    }

    /**
     * An ability ref WITH its label — {@link SpellAbilityView#toString()}, which
     * is Forge's "cost then description" (SpellAbilityView.java:42-55, from
     * {@code toUnsuppressedString}): {@code {1}, Sacrifice Pyrite Spellbomb: Draw a card.}
     *
     * Wave 19 lane B: the state channel carries no SpellAbilityView objects, so
     * without this the browser can only draw "ability #243". The braces stay
     * Forge's notation; the client says them in words ({@code plainRulesText},
     * because {@code {T}} is a WotC mark). Omitted when empty, so the frame is
     * the same shape an older bridge sent.
     */
    static JsonArray labelledAbilities(final Iterable<SpellAbilityView> abilities) {
        final JsonArray a = new JsonArray();
        if (abilities != null) {
            for (final SpellAbilityView sa : abilities) {
                final JsonObject r = ref("spellAbility", sa.getId());
                final String label = sa.toString();
                if (label != null && !label.isEmpty()) { r.addProperty("label", label); }
                a.add(r);
            }
        }
        return a;
    }

    static JsonArray refs(final Iterable<?> items) {
        final JsonArray a = new JsonArray();
        if (items != null) {
            for (final Object o : items) {
                final JsonObject r = refOf(o);
                if (r != null) { a.add(r); }
            }
        }
        return a;
    }

    static JsonArray strings(final Iterable<String> items) {
        final JsonArray a = new JsonArray();
        if (items != null) {
            for (final String s : items) { a.add(s == null ? "" : s); }
        }
        return a;
    }

    static String str(final String s) {
        return s == null ? "" : s;
    }

    static JsonArray zones(final Collection<ZoneType> zs) {
        final JsonArray a = new JsonArray();
        if (zs != null) {
            for (final ZoneType z : zs) { a.add(z.name()); }
        }
        return a;
    }

    static JsonElement delayedReveal(final DelayedReveal dr) {
        if (dr == null) { return JsonNull.INSTANCE; }
        final JsonObject o = new JsonObject();
        o.add("cards", refs(dr.getCards()));
        o.add("zones", zones(dr.getZone()));
        o.add("owner", ref("player", dr.getOwner().getId()));
        o.addProperty("messagePrefix", str(dr.getMessagePrefix()));
        return o;
    }

    // ---- Tier C: the same tagged encoding Wave 7's JsonDelta proved lossless ----

    static JsonObject tagged(final String t) {
        final JsonObject o = new JsonObject();
        o.addProperty("t", t);
        return o;
    }

    /**
     * {@code scripts/spike/tierc/src/JsonDelta.java}'s {@code encode}, the STATE half only:
     * the values {@code DeltaSyncManager.toNetworkValue} leaves in a packet. It proved
     * 73,549 of 73,549 values round-trip; {@code tier-c.ts} is fitted to exactly this form.
     */
    @SuppressWarnings("unchecked")
    static JsonElement encode(final Object v) {
        if (v == null) { return JsonNull.INSTANCE; }
        if (v instanceof Boolean b) { final JsonObject o = tagged("bool"); o.addProperty("v", b); return o; }
        if (v instanceof Integer i) { final JsonObject o = tagged("int"); o.addProperty("v", i); return o; }
        if (v instanceof Long l) { final JsonObject o = tagged("long"); o.addProperty("v", l); return o; }
        if (v instanceof Short s) { final JsonObject o = tagged("short"); o.addProperty("v", s); return o; }
        if (v instanceof Byte b) { final JsonObject o = tagged("byte"); o.addProperty("v", b); return o; }
        if (v instanceof Float f) { final JsonObject o = tagged("float"); o.addProperty("v", f); return o; }
        if (v instanceof Double d) { final JsonObject o = tagged("double"); o.addProperty("v", d); return o; }
        if (v instanceof String s) { final JsonObject o = tagged("str"); o.addProperty("v", s); return o; }
        if (v instanceof Enum<?> e) {
            final JsonObject o = tagged("enum");
            o.addProperty("c", e.getDeclaringClass().getName());
            o.addProperty("v", e.name());
            return o;
        }
        if (v instanceof int[] ints) {
            final JsonObject o = tagged("ints");
            final JsonArray a = new JsonArray();
            for (final int i : ints) { a.add(i); }
            o.add("v", a);
            return o;
        }
        if (v instanceof TrackableObject || v instanceof TrackableCollection<?>) {
            // toNetworkValue flattens every reference to an id before a packet leaves the
            // server; Wave 7 measured zero of these in 73,549 values. One arriving means the
            // server stopped flattening, and tier-c.ts would refuse the frame anyway.
            throw new IllegalStateException("unflattened reference " + v.getClass().getName());
        }
        if (v instanceof Multiset<?> ms) {
            final JsonObject o = tagged("multiset");
            final JsonArray a = new JsonArray();
            for (final Multiset.Entry<?> e : ((Multiset<Object>) ms).entrySet()) {
                final JsonArray pair = new JsonArray();
                pair.add(e.getElement() instanceof CounterType ct ? ct.getName() : String.valueOf(e.getElement()));
                pair.add(e.getCount());
                a.add(pair);
            }
            o.add("v", a);
            return o;
        }
        if (v instanceof Map<?, ?> m) {
            final JsonObject o = tagged("map");
            final JsonArray a = new JsonArray();
            for (final Map.Entry<?, ?> e : m.entrySet()) {
                final JsonArray pair = new JsonArray();
                pair.add(encode(e.getKey()));
                pair.add(encode(e.getValue()));
                a.add(pair);
            }
            o.add("v", a);
            return o;
        }
        if (v instanceof Set<?> s) {
            final JsonObject o = tagged("set");
            final JsonArray a = new JsonArray();
            for (final Object item : s) { a.add(encode(item)); }
            o.add("v", a);
            return o;
        }
        if (v instanceof Collection<?> c) {
            final JsonObject o = tagged("list");
            final JsonArray a = new JsonArray();
            for (final Object item : c) { a.add(encode(item)); }
            o.add("v", a);
            return o;
        }
        if (v instanceof ManaCost mc) {
            final JsonObject o = tagged("manacost");
            o.addProperty("v", ManaCost.serialize(mc));
            return o;
        }
        if (v instanceof CardTypeView ctv) {
            // NOT ctv.toString(): CardType.parse cannot read it back (docs/spikes/tier-c.md).
            final JsonObject o = tagged("cardtype");
            final JsonArray sup = new JsonArray();
            for (final Enum<?> e : ctv.getSupertypes()) { sup.add(e.name()); }
            final JsonArray core = new JsonArray();
            for (final Enum<?> e : ctv.getCoreTypes()) { core.add(e.name()); }
            final JsonArray sub = new JsonArray();
            for (final String s : ctv.getSubtypes()) { sub.add(s); }
            final JsonArray exc = new JsonArray();
            for (final String s : ctv.getExcludedCreatureSubTypes()) { exc.add(s); }
            o.add("sup", sup);
            o.add("core", core);
            o.add("sub", sub);
            o.addProperty("all", ctv.hasAllCreatureTypes());
            o.add("exc", exc);
            return o;
        }
        if (v instanceof KeywordCollectionView kcv) {
            final JsonObject o = tagged("keywords");
            final JsonArray a = new JsonArray();
            for (final KeywordView kv : kcv) { a.add(kv.original()); }
            o.add("v", a);
            return o;
        }
        if (v instanceof IPaperCard pc) {
            final JsonObject o = tagged("papercard");
            o.addProperty("n", pc.getName());
            o.addProperty("e", pc.getEdition());
            o.addProperty("a", pc.getArtIndex());
            o.addProperty("f", pc.isFoil());
            return o;
        }
        if (v instanceof DeltaPacket.CombatData cd) {
            final JsonObject o = tagged("combat");
            o.add("atk", intListList(cd.bandAttackerIds));
            final JsonArray defs = new JsonArray();
            if (cd.bandDefenderRefs != null) {
                for (final int[] r : cd.bandDefenderRefs) {
                    final JsonArray ra = new JsonArray();
                    if (r != null) { for (final int i : r) { ra.add(i); } }
                    defs.add(ra);
                }
            }
            o.add("def", defs);
            o.add("blk", intListList(cd.bandBlockerIds));
            o.add("pblk", intListList(cd.bandPlannedBlockerIds));
            return o;
        }
        throw new IllegalStateException("no JSON form for " + v.getClass().getName());
    }

    static JsonArray intListList(final List<List<Integer>> lists) {
        final JsonArray outer = new JsonArray();
        if (lists != null) {
            for (final List<Integer> inner : lists) {
                final JsonArray ia = new JsonArray();
                if (inner != null) { for (final Integer i : inner) { ia.add(i); } }
                outer.add(ia);
            }
        }
        return outer;
    }

    static JsonObject objectTable(final Game game, final Map<Integer, Map<TrackableProperty, Object>> m) {
        final JsonObject out = new JsonObject();
        for (final Map.Entry<Integer, Map<TrackableProperty, Object>> e : m.entrySet()) {
            final int deltaKey = e.getKey();
            final JsonObject props = new JsonObject();
            props.addProperty("_type", DeltaPacket.getTypeFromDeltaKey(deltaKey));
            props.addProperty("_id", DeltaPacket.getIdFromDeltaKey(deltaKey));
            final boolean stackItem = DeltaPacket.getTypeFromDeltaKey(deltaKey) == DeltaPacket.TYPE_STACK_ITEM_VIEW;
            final boolean card = DeltaPacket.getTypeFromDeltaKey(deltaKey) == DeltaPacket.TYPE_CARD_VIEW;
            for (final Map.Entry<TrackableProperty, Object> pe : e.getValue().entrySet()) {
                final Object v = stackItem && pe.getKey() == TrackableProperty.Description
                        ? liveStackText(game, DeltaPacket.getIdFromDeltaKey(deltaKey), pe.getValue())
                        : card && pe.getKey() == TrackableProperty.ChosenCards && spentChoice(game, DeltaPacket.getIdFromDeltaKey(deltaKey))
                        ? List.of() : pe.getValue();
                props.add(pe.getKey().name(), encode(v));
            }
            // DeltaSyncManager never puts a propertyless object in either map (:257, :281).
            if (props.size() > 2) {
                out.add(String.valueOf(Integer.toUnsignedLong(deltaKey)), props);
            }
        }
        return out;
    }

    /**
     * Whether the cards card {@code id} chose are only what an effect of it chose while it resolved:
     * nothing the card has that lasts (a static ability, a trigger, a replacement, an activated
     * ability, or a count one of them names) reads its chosen cards. Forge keeps a card's
     * {@code ChosenCards} until a {@code Cleanup} clears them ({@code ClearChosenCard}), and a
     * {@code ChooseCard} whose card never clears them leaves the last card it picked on the card for
     * good (Atraxa, Grand Unifier's last per-type pick; {@code CardDetailUtil} shows it as
     * "(chosen card: …)"). The operator, 2026-10-20: <i>"it seems to show a pill of the chosen card on
     * top of atraxa after she resolves"</i>. Such a choice is bookkeeping, so the board is sent none
     * of it ({@link #objectTable}); one a lasting ability reads (Tyrannical Pitlord's, Koh's) is a
     * fact about the permanent and is sent. False when the card cannot be read.
     */
    static boolean spentChoice(final Game game, final int id) {
        final forge.game.card.Card c = game == null ? null : game.findById(id);
        if (c == null) { return false; }
        try {
            final List<forge.game.CardTraitBase> lasting = new ArrayList<>();
            lasting.addAll(c.getStaticAbilities());
            lasting.addAll(c.getTriggers());
            lasting.addAll(c.getReplacementEffects());
            for (final SpellAbility sa : c.getSpellAbilities()) { if (sa.isActivatedAbility()) { lasting.add(sa); } }
            for (final forge.game.CardTraitBase t : lasting) {
                for (final String value : t.getMapParams().values()) {
                    if (readsChosenCard(value)) { return false; }
                    final String named = c.hasSVar(value) ? c.getSVar(value) : null;
                    if (named != null && !named.startsWith("DB$") && readsChosenCard(named)) { return false; }
                }
            }
            return true;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] spentChoice: could not read card " + id + " (" + ex + "); its chosen cards are sent");
            return false;
        }
    }

    private static boolean readsChosenCard(final String text) {
        return text.contains("ChosenCard");
    }

    /**
     * A stack item's description as every seat reads it: Forge's own, without the bracket a
     * trigger's ends in. {@code WrappedAbility.getStackDescription} appends
     * {@code " [" + Trigger.getImportantStackObjects + "]"}, the objects Forge's own debug view
     * tracks for the trigger ("Damage Source: Dragonlord Ojutai, Damaged: Bella, Amount: 6",
     * "Zone Changer: …", "Phase: …"). The trigger's text, what it remembered and its targets stay.
     * The bracket is rebuilt from the same trigger and taken off only when the description ends in
     * exactly it, so any other text reaches the seat as Forge wrote it. The two readers: the
     * {@code Description} of every stack item a packet carries ({@link #objectTable}) and the
     * resolving item an ask names as its source ({@code askSource}).
     */
    static String stackText(final SpellAbilityStackInstance si) {
        return withoutTriggerObjects(si.getSpellAbility(), si.getStackDescription());
    }

    /**
     * {@code said}, a text Forge wrote for {@code sa}, without the bracket of trigger objects
     * {@code WrappedAbility} ends its text in ({@link #stackText}), when it ends in exactly it.
     * Read for a stack item's text and for the ability text an input writes into its prompt
     * ({@code promptParts}: {@code WrappedAbility.toString} ends in the same bracket).
     */
    static String withoutTriggerObjects(final SpellAbility sa, final String said) {
        if (!(sa instanceof WrappedAbility wrapped) || wrapped.getTrigger() == null) { return said; }
        final String important = wrapped.getTrigger().getImportantStackObjects(wrapped);
        final String note = " [" + important + "]";
        return !important.isEmpty() && said.endsWith(note) ? said.substring(0, said.length() - note.length()) : said;
    }

    /**
     * {@link #stackText} for the live stack item {@code id}, or Forge's {@code Description} as the
     * packet has it when the item is no longer on the live stack (it resolved before the packet was
     * read, and no seat draws it again).
     */
    static Object liveStackText(final Game game, final int id, final Object forge) {
        if (game == null) { return forge; }
        for (final SpellAbilityStackInstance si : game.getStack()) {
            if (si.getId() == id) { return stackText(si); }
        }
        return forge;
    }

    /**
     * Wave 49 §A — what each stack item targets, when that target is itself
     * ANOTHER item on the stack (a spell counter-targeting a spell, or an
     * ability targeting an ability).
     *
     * <p>Not a {@code TrackableProperty}: {@code forge/} is stock upstream
     * (AGENTS.md — "Don't modify `forge/` until the fork exists"), so this
     * bridge does not get to add a 215th constant to that enum, and
     * {@code StackItemView}'s own {@code TargetCards}/{@code TargetPlayers}
     * (the two collections it DOES publish) are typed
     * {@code CardViewCollectionType}/{@code PlayerViewCollectionType} —
     * {@code TargetChoices.getTargetSpells()} is a disjoint third arm neither
     * one carries, confirmed against the real jar by
     * {@code scenario-w46-b-counterspell.jvm.test.ts}. So this method reads
     * the live {@code Game}'s own {@code MagicStack} directly and sends the
     * pairing as a SIBLING
     * of {@code packet}/{@code gameView} in the frame's own payload —
     * additive to the envelope (`games/magic/packages/forge-wire/src/tier-c.ts`'s
     * {@code StackTargetSpellsSchema}), not to {@code STATE_PROPERTIES}.
     *
     * <p>One pair per stack item that targets another stack item, from the
     * item's own targets or any sub-instance's ({@link #stackTargetOf}):
     * Forge's own stack-target ask ({@code TargetSelection.chooseCardFromStack})
     * offers one choice at a time, so a real game never has a second one to
     * lose by keeping only the first match.
     */
    static JsonArray stackTargetSpellsJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        final Map<SpellAbility, Integer> owner = new HashMap<>();
        for (final SpellAbilityStackInstance si : game.getStack()) {
            owner.put(si.getSpellAbility(), si.getId());
        }
        for (final SpellAbilityStackInstance si : game.getStack()) {
            final Integer toId = stackTargetOf(si, owner);
            if (toId != null) {
                final JsonArray pair = new JsonArray();
                pair.add(si.getId());
                pair.add(toId);
                out.add(pair);
            }
        }
        return out;
    }

    /**
     * The card that set each triggered stack item off, when it is not the item's own card: the
     * attacker a "whenever a creature attacks" trigger acts on, the creature an "enters" or "dies"
     * trigger was for. Forge acts on it through the trigger's own triggering objects ({@code
     * Defined$ TriggeredAttackerLKICopy}), never a target, so {@code StackItemView} carries
     * nothing that links two identical triggers to their two creatures (the operator, 2026-11-09:
     * Jace, Architect of Thought's +1 met two attackers and drew two chips that looked one). As
     * {@code [stackItemId, cardId]} pairs, one per such card ({@link #triggeredByIds}).
     */
    static JsonArray stackTriggeredByJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        for (final SpellAbilityStackInstance si : game.getStack()) {
            for (final JsonElement id : triggeredByIds(game, si.getSpellAbility())) {
                final JsonArray pair = new JsonArray();
                pair.add(si.getId());
                pair.add(id.getAsInt());
                out.add(pair);
            }
        }
        return out;
    }

    /**
     * The cards among {@code sa}'s triggering objects that a player can point at: each one Forge
     * names on its own (a {@code Card} value, never a batch, whose one trigger already says it is
     * for all of them), not the trigger's own card, and on a battlefield or in a graveyard now.
     * Empty for anything that is not a trigger.
     */
    static JsonArray triggeredByIds(final Game game, final SpellAbility sa) {
        final JsonArray out = new JsonArray();
        if (sa == null || !sa.isTrigger() || sa.getHostCard() == null) { return out; }
        final Set<Integer> seen = new java.util.LinkedHashSet<>();
        for (final Object value : sa.getTriggeringObjects().values()) {
            if (!(value instanceof forge.game.card.Card card) || card.getId() == sa.getHostCard().getId()) { continue; }
            final forge.game.card.Card now = game.getCardState(card, null);
            if (now == null || now.getZone() == null) { continue; }
            final ZoneType zone = now.getZone().getZoneType();
            if ((zone == ZoneType.Battlefield || zone == ZoneType.Graveyard) && seen.add(now.getId())) { out.add(now.getId()); }
        }
        return out;
    }

    /**
     * The first other stack item {@code si} targets, read down its whole
     * sub-instance chain: a charm's or a Command's chosen mode is a
     * sub-ability ({@code CharmEffect.chainAbilities}), so its targets sit on
     * {@code si.getSubInstance()}, never on {@code si} itself.
     *
     * <p>Two disjoint ways a stack item names another: {@code TargetChoices}
     * (an actual target, chosen by whoever cast or activated it — a
     * counterspell) or a Counter effect's own {@code Defined$} victim (named
     * by Forge's own triggering/remembered-object machinery, never chosen —
     * ward's generated trigger: {@code CardFactoryUtil.java}, "{@code DB$
     * Counter | Defined$ TriggeredSourceSA | ...}"). Both are read here so
     * the wire carries the pairing either way; {@link #counterDefinedTargetOf}
     * is the second arm.
     */
    private static Integer stackTargetOf(final SpellAbilityStackInstance si, final Map<SpellAbility, Integer> owner) {
        for (SpellAbilityStackInstance at = si; at != null; at = at.getSubInstance()) {
            final TargetChoices tc = at.getTargetChoices();
            if (tc != null) {
                for (final SpellAbility targetSa : tc.getTargetSpells()) {
                    final Integer toId = owner.get(targetSa);
                    if (toId != null) { return toId; }
                }
            }
            final Integer definedToId = counterDefinedTargetOf(at.getSpellAbility(), owner);
            if (definedToId != null) { return definedToId; }
        }
        return null;
    }

    /**
     * A {@code ApiType.Counter} ability's own {@code Defined$} victim, when
     * that victim is itself a spell/ability still on the stack — the shape
     * ward's trigger uses (and any other Counter-on-Defined effect: a
     * triggered ability's {@code Remembered}/{@code Triggered*} reference),
     * never a target a player chose. Resolved with Forge's own
     * {@code AbilityUtils.getDefinedSpellAbilities} — the same call
     * {@code CounterEffect.resolve} itself makes — never by matching the
     * card's name or its keyword text.
     */
    private static Integer counterDefinedTargetOf(final SpellAbility ability, final Map<SpellAbility, Integer> owner) {
        if (ability == null || ability.getApi() != ApiType.Counter || !ability.hasParam("Defined")) { return null; }
        for (final SpellAbility victim : AbilityUtils.getDefinedSpellAbilities(ability.getHostCard(), ability.getParam("Defined"), ability)) {
            final Integer toId = owner.get(victim);
            if (toId != null) { return toId; }
        }
        return null;
    }

    /** The bridge's own facts beside a state frame's packet: what each stack item targets on the stack, the triggers still to go on it, what resolved abilities left waiting, who made each token, and which creatures can't block. */
    /**
     * One of the bridge's own reads of Forge beside a frame, or null when it throws: the frame goes without
     * it. The bridge reads Forge's live objects from a seat's thread while the game thread moves them, and
     * one read that threw took the whole frame with it — an optional replacement's confirm (a dredge) was
     * never sent its question (the operator, 2026-10-23). Said on stderr, which the host logs
     * (`host.ts`'s `bridgeDiagnostics`).
     */
    static <T> T orNull(final String what, final java.util.function.Supplier<T> read) {
        try {
            return read.get();
        } catch (final RuntimeException e) {
            System.err.println("[bridge] " + what + " could not be read (" + e + "); the frame goes without it");
            return null;
        }
    }

    /** A step the bridge takes before a frame, skipped when it throws so the frame still goes; see {@link #orNull}. */
    static void guarded(final String what, final Runnable step) {
        try {
            step.run();
        } catch (final RuntimeException e) {
            System.err.println("[bridge] " + what + " failed (" + e + "); the frame goes without it");
        }
    }

    static void addStackFacts(final Game game, final JsonObject payload) {
        // The stack is walked off the game thread, and what it targets is resolved through Forge's own
        // ability reads (`stackTargetOf`): a state frame never waits on them.
        final JsonArray stackTargets = orNull("stackTargetSpells", () -> stackTargetSpellsJson(game));
        if (stackTargets != null) { payload.add("stackTargetSpells", stackTargets); }
        final JsonArray triggeredBy = orNull("stackTriggeredBy", () -> stackTriggeredByJson(game));
        if (triggeredBy != null) { payload.add("stackTriggeredBy", triggeredBy); }
        final JsonArray pending = pendingTriggersJson(game);
        if (pending != null) { payload.add("pendingTriggers", pending); }
        final JsonArray effects = waitingEffectsJson(game);
        if (effects != null) { payload.add("waitingEffects", effects); }
        final JsonArray effectSources = orNull("effectSources", () -> effectSourcesJson(game));
        if (effectSources != null) { payload.add("effectSources", effectSources); }
        final JsonArray tokens = tokenSourcesJson(game);
        if (tokens != null) { payload.add("tokenSources", tokens); }
        final JsonArray keywordSources = orNull("keywordSources", () -> KeywordGrants.json(game));
        if (keywordSources != null) { payload.add("keywordSources", keywordSources); }
        final JsonArray cantBlock = cantBlockJson(game);
        if (cantBlock != null) { payload.add("cantBlock", cantBlock); }
        final JsonArray canBlockPairs = canBlockJson(game);
        if (canBlockPairs != null) { payload.add("canBlock", canBlockPairs); }
        final JsonArray printedTypes = printedTypesJson(game);
        if (printedTypes != null) { payload.add("printedTypes", printedTypes); }
        final JsonArray printedPT = printedPTJson(game);
        if (printedPT != null) { payload.add("printedPT", printedPT); }
        final JsonArray conditionMet = conditionMetJson(game);
        if (conditionMet != null) { payload.add("conditionMet", conditionMet); }
    }

    /**
     * The permanents on a battlefield whose type line is not the one printed on them, as
     * {@code [cardId, printedType, printedToken]} ({@code printedType} in the same {@code cardtype}
     * encoding the view's own {@code Type} uses; {@code printedToken} whether the printed card is a
     * token). The view carries only the current line ({@code Type}, {@code CardState.getTypeWithChanges})
     * and the current {@code Token} flag; the printed card is Forge's own too, read here: {@link #printed}.
     * A permanent is named when either differs — a token copy of a card is a token printed as a card,
     * whatever its types. Face-down permanents are left out: their printed line is the hidden face's. A
     * full snapshot each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray printedTypesJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Battlefield)) {
                    if (c.isFaceDown()) { continue; }
                    final Printed printed = printed(c);
                    final JsonElement type = encode(printed.type());
                    if (type.equals(encode(c.getType())) && printed.token() == c.isToken()) { continue; }
                    final JsonArray row = new JsonArray();
                    row.add(c.getId());
                    row.add(type);
                    row.add(printed.token());
                    out.add(row);
                }
            }
            return out;
        } catch (final RuntimeException | ReflectiveOperationException e) {
            System.err.println("[bridge] printedTypes: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    /**
     * The creatures on a battlefield whose power or toughness is not the one printed on them, as
     * {@code [cardId, printedPower, printedToughness]} (the operator, 2026-10-17: "creature gave +1/0
     * to enhance a creatures power, it should have shown the number in green if the stats have been
     * changed"). The view carries only the current numbers ({@code Power}, {@code Toughness}); the
     * printed ones are the face's own base ({@code CardState.getBasePowerString}: a copy's is the
     * copied card's, and an effect that SETS power and toughness leaves it alone). It is the state's
     * string, not {@code Card.getBasePowerString}, because the card's falls back to "0" for a face
     * with nothing printed — a planeswalker or a land that is a creature only by an effect (Gideon
     * Blackblade on his turn, a manland) would read as printed 0/0 and draw as buffed. A face with no
     * printed number, or one that is not a number — Tarmogoyf's {@code *}, a characteristic-defining
     * ability — has nothing to compare against and is left out, as are face-down permanents. A full
     * snapshot each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray printedPTJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Battlefield)) {
                    if (c.isFaceDown() || !c.isCreature()) { continue; }
                    final Integer power = integerOrNull(c.getCurrentState().getBasePowerString());
                    final Integer toughness = integerOrNull(c.getCurrentState().getBaseToughnessString());
                    if (power == null || toughness == null) { continue; }
                    if (power == c.getNetPower() && toughness == c.getNetToughness()) { continue; }
                    final JsonArray row = new JsonArray();
                    row.add(c.getId());
                    row.add(power);
                    row.add(toughness);
                    out.add(row);
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] printedPT: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    static Integer integerOrNull(final String s) {
        if (s == null || !s.matches("-?\\d+")) { return null; }
        return Integer.valueOf(s);
    }

    /** A permanent's printed card: its type line, and whether that card is a token. */
    record Printed(CardTypeView type, boolean token) {}

    /**
     * A permanent's printed card: the type of the face it shows before any effect changed it, plus its
     * own characteristic-defining abilities (Changeling's every creature type is printed, CR 604.3).
     * A copy's printed card is the copied one ({@link #printedBase}), so the copy effect's own exception
     * — Phyrexian Metamorph's or Vaultborn Tyrant's "it's an artifact in addition" — reads as the change
     * it is, and a token copy of a card was printed as that card, not as a token.
     */
    static Printed printed(final forge.game.card.Card c) throws ReflectiveOperationException {
        final java.lang.reflect.Field cda = forge.game.card.Card.class.getDeclaredField("changedCardTypesCharacterDefining");
        cda.setAccessible(true);
        @SuppressWarnings("unchecked")
        final com.google.common.collect.Table<Long, Long, forge.card.ICardChangedType> own =
                (com.google.common.collect.Table<Long, Long, forge.card.ICardChangedType>) cda.get(c);
        final Printed base = printedBase(c, c.getCurrentStateName(), 0);
        return new Printed(base.type().getTypeWithChanges(own.values()), base.token());
    }

    /**
     * The printed card behind {@code state} on {@code c}, before Layer 4. A permanent that became a copy
     * ({@code CardCloneStates.getOrigin}) is the card it copied, followed through a copy of a copy,
     * bounded so two copies of each other cannot loop; a copy shows its origin's CURRENT face as its own
     * front face ({@code CardFactory.getCloneStates}), so the front face is looked up on the origin as
     * that. A token that was CREATED as a copy ({@code CopyPermanentEffect.getProtoType}: Vaultborn
     * Tyrant, Cackling Counterpart, embalm, myriad) has no origin — its own faces are the copiable values
     * with the exception already in them — but it is built from the copied card's paper card, whose
     * rules are the printed face ({@link #paperFaceType}). Any other card is its own state
     * ({@code getOriginalState}, never a clone's).
     */
    static Printed printedBase(final forge.game.card.Card c, final forge.card.CardStateName state, final int depth) {
        if (c.isCloned() && depth < 8 && c.getCloneStates() instanceof java.util.NavigableMap<Long, forge.game.card.CardCloneStates> clones) {
            final forge.game.card.Card origin = clones.lastEntry().getValue().getOrigin();
            if (origin != null && origin != c) {
                return printedBase(origin, state == forge.card.CardStateName.Original ? origin.getCurrentStateName() : state, depth + 1);
            }
        }
        final forge.item.IPaperCard paper = c.getPaperCard();
        if (c.isToken() && c.getCopiedPermanent() != null && paper != null && paper.getRules() != null) {
            return new Printed(paperFaceType(paper.getRules(), state), paper.isToken());
        }
        final forge.game.card.CardState own = c.getOriginalState(state);
        return new Printed((own != null ? own : c.getState(state)).getType(), c.isToken());
    }

    /** The printed type of {@code state}'s face in {@code rules}: the whole card for its front, the matching part for any other face. */
    static CardTypeView paperFaceType(final CardRules rules, final forge.card.CardStateName state) {
        final ICardFace face = switch (state) {
            case Original -> null;
            case LeftSplit -> rules.getMainPart();
            case RightSplit, Backside, Flipped, Secondary, Meld -> rules.getOtherPart();
            default -> rules.getSpecializeParts() == null ? null : rules.getSpecializeParts().get(state);
        };
        return face != null ? face.getType() : rules.getType();
    }

    /**
     * The creatures on a battlefield that can't block: their ids, by Forge's own rule
     * ({@code CombatUtil.canBlock(Card, true)} — a "can't block" keyword, a {@code CantBlock}
     * static such as Pacifism's, or "can't block alone" with no other creature). {@code nextTurn}
     * leaves tapped and phased-out out of it: the fact is the creature's own restriction, not its
     * state this turn. Never on the view: {@code CardView} has no property for it. A full snapshot
     * each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray cantBlockJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCreaturesInPlay()) {
                    if (!forge.game.combat.CombatUtil.canBlock(c, true)) { out.add(c.getId()); }
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] cantBlock: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    /**
     * Who may block whom, while there is combat: {@code [attackerId, [blockerId, …]]} for every
     * attacker, naming each creature of the player it attacks that could block it by Forge's own pair
     * rule ({@code CombatUtil.canBeBlocked(attacker, combat, defender)} and
     * {@code CombatUtil.canBlock(attacker, blocker)} — protection, flying, "can't be blocked by …",
     * an untapped creature that may block at all). It leaves out what depends on the blocks already
     * assigned (how many a creature may block, lure, menace's count): a block the board moves is
     * taken off first, and Done Blocking still refuses a whole declaration Forge does not accept.
     * Without it the board offered every attacker to every blocker, and {@code InputBlock} refused the
     * illegal pairs without a word. Empty out of combat. A full snapshot each time.
     *
     * <p>Null when combat cannot be read (the game thread moved it under the read): the frame then
     * omits the field and the client keeps what it had.
     */
    static JsonArray canBlockJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            final forge.game.combat.Combat combat = game.getCombat();
            if (combat == null) { return out; }
            for (final forge.game.card.Card attacker : combat.getAttackers()) {
                final forge.game.player.Player defender = combat.getDefenderPlayerByAttacker(attacker);
                if (defender == null) { continue; }
                final JsonArray blockers = new JsonArray();
                if (forge.game.combat.CombatUtil.canBeBlocked(attacker, combat, defender)) {
                    for (final forge.game.card.Card c : defender.getCreaturesInPlay()) {
                        if (forge.game.combat.CombatUtil.canBlock(attacker, c)) { blockers.add(c.getId()); }
                    }
                }
                final JsonArray pair = new JsonArray();
                pair.add(attacker.getId());
                pair.add(blockers);
                out.add(pair);
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] canBlock: could not read combat (" + e + ")");
            return null;
        }
    }

    /** The zones the board draws a card face in. A library is never read; the visibility layer keeps another seat's hand from it. */
    private static final List<ZoneType> DRAWN_ZONES = List.of(ZoneType.Hand, ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile);

    /**
     * The cards the board draws ({@link #DRAWN_ZONES}) whose own conditional ability is on right now —
     * metalcraft with three artifacts, threshold with seven cards in the graveyard, delirium, hellbent,
     * revolt, morbid, raid, ferocious, spell mastery, coven, "as long as you control …". Never on the
     * view: {@code CardView} has no property for it. Every verdict is Forge's own check, on the card's
     * own intrinsic traits ({@link ConditionsOn}), which asks each only in the zones it works in;
     * nothing here knows an ability word or a zone a card's condition belongs to. A full snapshot
     * each time; a face-down card is never read.
     *
     * <p>Null when the cards cannot be read (the game thread moved them under the read): the frame
     * then omits the field and the client keeps what it had. A card whose own check Forge cannot
     * answer outside its resolution (Pulse of the Forge's "that player", with no target yet) stays
     * dark, is reported once, and every other card is still read.
     */
    static JsonArray conditionMetJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(DRAWN_ZONES)) {
                    if (!c.isFaceDown() && metOrUnaskable(c)) { out.add(c.getId()); }
                }
            }
            return out;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] conditionMet: could not read the cards (" + e + ")");
            return null;
        }
    }

    /** The card names whose check Forge threw on, each reported once. */
    private static final Set<String> UNASKABLE_CONDITIONS = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** {@link ConditionsOn#met}, with a check Forge throws on read as not met; a move under the read still fails the frame. */
    private static boolean metOrUnaskable(final forge.game.card.Card c) throws ReflectiveOperationException {
        try {
            return ConditionsOn.met(c);
        } catch (final java.util.ConcurrentModificationException moved) {
            throw moved;
        } catch (final RuntimeException e) {
            if (UNASKABLE_CONDITIONS.add(c.getName())) {
                System.err.println("[bridge] condition of " + c.getName() + " cannot be asked outside its resolution (" + e + ")");
            }
            return false;
        }
    }

    /**
     * Whether a card's conditional ability is on, asked of Forge's own checks. Four places carry a
     * condition, and each is asked with the method Forge itself asks it with:
     * <ul>
     * <li>a static ability: {@code StaticAbility.checkConditions} ({@code Condition$ Metalcraft},
     *     {@code CheckSVar$}, {@code IsPresent$} …), on a copy that is active in every zone, so a
     *     card in hand is asked what it would be on the battlefield;</li>
     * <li>a trigger's or replacement's intervening "if": {@code CardTraitBase.meetsCommonRequirements}
     *     ({@code Delirium$ True}, {@code Revolt$ True}, {@code CheckSVar$} …);</li>
     * <li>a spell or ability, a trigger's effect, and each sub-ability under them:
     *     {@code SpellAbilityCondition.areMet} ({@code ConditionCheckSVar$}, {@code ConditionPresent$},
     *     {@code Condition$ Metalcraft} …) — not a replacement's effect, whose condition is a land's
     *     "enters tapped unless …", a drawback rather than a bonus — and
     *     an activated ability's {@code Activation$ Threshold}-style restriction. A spell or ability
     *     lights only while Forge's own restriction lets it be used
     *     ({@code SpellAbilityRestriction.checkOtherRestrictions}): that is the restriction above,
     *     and it is what decides an alternative cost. Forge makes each way of casting a spell its own
     *     copy, paid that way by construction, so the surge copy's {@code Condition$ Surge} always
     *     holds there; whether it lights is whether the spell can be cast that way now (surge's
     *     "another spell this turn", spectacle's, prowl's, freerunning's). Such a copy lights
     *     whether or not its script has a "paid" bonus ({@link #conditional}), and the hand shows its
     *     cost while it does ({@code SeatGui.heldChanges});</li>
     * <li>a branching count: an SVar {@code Count$<Name>.<if>.<else>} (Galvanic Blast's
     *     {@code Count$Metalcraft.4.2}, {@code Count$Compare X GE1.<if>.<else>}), asked through
     *     {@code AbilityUtils.xCount} with two marker numbers in place of its branches: the marker
     *     that comes back says which branch Forge took. Any other SVar returns neither marker. Only
     *     an SVar one of the traits above names as an amount is asked: a replacement's own plumbing
     *     (Starting Town's "enters tapped unless …" count) is not a bonus.</li>
     * </ul>
     * Whether a trait HAS a condition is not a list of ability words either: its parameter map is
     * wrapped in a {@link Recorder} while Forge's checker reads it, and a trait the checker found no
     * parameter of is unconditional.
     *
     * <p>A trait in {@link #quiet} never lights a card: the default branch of an "instead" (Forge
     * scripts one as two traits comparing the same count, Fiery Impulse's {@code LT2} beside its spell
     * mastery's {@code GE2}, and the default is the one met when nothing has been counted), and a lone
     * check that means "none" ({@code EQ0}, a {@code False} flag). A branching count lights only when
     * the branch Forge takes now is not the one it takes at 0. Nor does a check that is only a turn
     * or a phase ("during your turn"): it is when an ability works, and would light the card every
     * turn. Nor does a presence check whose only subject is the card itself ({@code IsPresent$ Card.Self},
     * {@link #self}): the card being where it is, not a condition it can meet. Nor does a combat
     * trigger's count of the creatures its own declaration made attackers or blockers
     * ({@link #declared}): Frontline Medic's battalion is the attack, not a state. Nor does a count of the
     * card's memory that the same ability acts on ({@link #referent}): Spell Queller's guard that "the
     * exiled card" is still there, its referent and not a condition. Nor do two triggers on one event
     * one of which always holds ({@link #eitherOr}): Preacher of the Schism's draw while you have the
     * most life, its token while it attacks the player who has. Nor does a static whose
     * only effect is a permission to play a card ({@link #permission}): Gravecrawler castable from the
     * graveyard is the can-act glow's, not a condition's.
     *
     * <p>A card shows its condition where the condition works ({@link #worksHere}): a static, trigger
     * or replacement is asked only in the zones Forge makes it active in, and a spell or activated
     * ability only in the zone it is cast or activated from (Anger's haste works from the graveyard,
     * so it lights there and never on the battlefield; a spell mastery in a graveyard is not asked),
     * and in hand also when it works on the battlefield — what the card would be once cast. And a trait whose event is this card itself
     * doing something it can no longer do from where it is ({@link #spent}) is not asked: a
     * "when this enters, if …" on a card already on the battlefield, a "when you cast this spell,
     * if …" on a permanent.
     */
    static final class ConditionsOn {
        private static final int IF = 1_000_001;
        private static final int ELSE = 1_000_002;
        /**
         * An activated ability's "activate only if …" keys, of everything
         * {@code SpellAbilityRestriction.setRestrictions} reads; the rest of what it reads is a zone, a
         * timing or a limit, which are not conditions.
         */
        private static final Set<String> RESTRICTION_CONDITIONS = Set.of("Activation", "CheckSVar", "IsPresent", "ActivationLifeTotal");
        private static java.lang.reflect.Method commonRequirements;
        private static java.lang.reflect.Method generateLayer;
        private static java.lang.reflect.Field mapParams;

        /** A parameter map that remembers which of its keys a checker found. */
        static final class Recorder extends com.google.common.collect.ForwardingMap<String, String> {
            private final Map<String, String> params;
            final Set<String> found = new java.util.LinkedHashSet<>();
            Recorder(final Map<String, String> params) { this.params = params; }
            @Override protected Map<String, String> delegate() { return params; }
            @Override public boolean containsKey(final Object key) {
                final boolean has = params.containsKey(key);
                if (has) { found.add((String) key); }
                return has;
            }
            @Override public String get(final Object key) {
                final String v = params.get(key);
                if (v != null) { found.add((String) key); }
                return v;
            }
        }

        static boolean met(final forge.game.card.Card c) throws ReflectiveOperationException {
            final forge.game.player.Player controller = c.getController();
            if (controller == null || c.getZone() == null) { return false; }
            final ZoneType here = c.getZone().getZoneType();
            /* Every parameter value of the traits asked below, with the trait it is on: the SVars they name are the amounts the branch probe asks. */
            final Map<String, forge.game.CardTraitBase> named = new HashMap<>();
            final List<forge.game.CardTraitBase> asked = new ArrayList<>();
            for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                if (st.isIntrinsic()) { asked.add(st); }
            }
            for (final forge.game.trigger.Trigger t : c.getTriggers()) {
                if (!t.isIntrinsic()) { continue; }
                asked.add(t);
                for (SpellAbility s = t.getOverridingAbility(); s != null; s = s.getSubAbility()) { asked.add(s); }
            }
            for (final forge.game.replacement.ReplacementEffect r : c.getReplacementEffects()) {
                if (r.isIntrinsic()) { asked.add(r); }
            }
            for (final SpellAbility sa : c.getSpellAbilities()) {
                if (!sa.isIntrinsic()) { continue; }
                for (SpellAbility s = sa; s != null; s = s.getSubAbility()) { asked.add(s); }
            }
            final Set<forge.game.CardTraitBase> quiet = quiet(c, asked);
            quiet.addAll(eitherOr(c));
            for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                if (!st.isIntrinsic()) { continue; }
                name(named, st);
                if (!quiet.contains(st) && worksHere(st, here) && staticOn(st, c) && !permission(st)) { return true; }
            }
            for (final forge.game.trigger.Trigger t : c.getTriggers()) {
                if (!t.isIntrinsic() || !worksHere(t.getActiveZone(), here) || spent(t, here)) { continue; }
                name(named, t);
                for (SpellAbility s = t.getOverridingAbility(); s != null; s = s.getSubAbility()) { name(named, s); }
                if ((!quiet.contains(t) && commonOn(t)) || chainOn(t.getOverridingAbility(), controller, quiet)) { return true; }
            }
            for (final forge.game.replacement.ReplacementEffect r : c.getReplacementEffects()) {
                if (r.isIntrinsic() && !quiet.contains(r) && worksHere(r.getActiveZone(), here) && !spent(r, here) && commonOn(r)) { return true; }
            }
            for (final SpellAbility sa : c.getSpellAbilities()) {
                if (!sa.isIntrinsic() || !worksHere(sa, here)) { continue; }
                for (SpellAbility s = sa; s != null; s = s.getSubAbility()) { name(named, s); }
                if (((!quiet.contains(sa) && restricted(sa)) || chainOn(sa, controller, quiet) || conditional(sa, controller)) && usable(sa, c, controller)) { return true; }
            }
            return branchOn(c, named);
        }

        /** Whether Forge's own restriction lets {@code p} cast or activate {@code sa} of {@code c} now. */
        static boolean usable(final SpellAbility sa, final forge.game.card.Card c, final forge.game.player.Player p) {
            return sa.getRestrictions().checkOtherRestrictions(c, sa, p);
        }

        /**
         * Whether {@code sa} is a way of casting its spell that a condition unlocks (surge, spectacle,
         * prowl, freerunning), as Forge's restriction decides it
         * ({@code SpellAbilityRestriction.alternativeCostMet}); an unconditional alternative cost (evoke,
         * dash, overload …) and the spell's own cost are not.
         */
        static boolean conditional(final SpellAbility sa, final forge.game.player.Player p) {
            return forge.game.spellability.SpellAbilityRestriction.alternativeCostMet(sa, p) != null;
        }

        /** The static modes whose whole effect is a permission to cast a spell. */
        private static final Set<forge.game.staticability.StaticAbilityMode> PERMISSION_MODES =
                EnumSet.of(forge.game.staticability.StaticAbilityMode.CastWithFlash);

        /**
         * Whether a static's only effect is a permission to play a card: {@code Mode$ CastWithFlash}
         * (Bard's Company's "as though it had flash if you control a Human"), or a continuous effect
         * whose only effect Forge's own layer sort ({@code StaticAbility.generateLayer}, read through a
         * {@link Recorder}) finds is {@code MayPlay$} — Gravecrawler's "you may cast this from your
         * graveyard as long as you control a Zombie", with its {@code MayPlayWithoutManaCost$},
         * {@code MayPlayAltManaCost$}, {@code MayPlayWithFlash$}, {@code MayPlayLimit$} and
         * {@code MayLookAt$}, which that sort does not read. Its being live is the card being
         * playable, which Forge's actionable set already shows (the can-act glow), so it is not a
         * condition.
         */
        private static boolean permission(final forge.game.staticability.StaticAbility st) throws ReflectiveOperationException {
            for (final forge.game.staticability.StaticAbilityMode mode : st.getMode()) {
                if (PERMISSION_MODES.contains(mode)) { continue; }
                if (mode != forge.game.staticability.StaticAbilityMode.Continuous) { return false; }
                final forge.game.staticability.StaticAbility copy = st.copy(st.getHostCard(), true);
                final Recorder effects = new Recorder(copy.getMapParams());
                mapParams().set(copy, effects);
                generateLayer().invoke(copy);
                if (!effects.found.equals(Set.of("MayPlay"))) { return false; }
            }
            return !st.getMode().isEmpty();
        }

        /** {@link #worksHere(Set, ZoneType)} for a static, whose zone Forge leaves unset for "on the battlefield" ({@code StaticAbility.zonesCheck}). */
        private static boolean worksHere(final forge.game.staticability.StaticAbility st, final ZoneType here) {
            if (st.isCharacteristicDefining()) { return true; }
            return worksHere(st.getActiveZone() == null ? EnumSet.of(ZoneType.Battlefield) : st.getActiveZone(), here);
        }

        /**
         * {@link #worksHere(Set, ZoneType)} for a spell or ability: the zone Forge casts or activates it
         * from ({@code SpellAbilityRestriction.checkZoneRestrictions}: a spell's hand, an ability's
         * battlefield, an {@code ActivationZone$}, a flashback's graveyard) and its
         * {@code AdditionalActivationZone$}.
         */
        private static boolean worksHere(final SpellAbility sa, final ZoneType here) {
            final ZoneType from = sa.getRestrictions().getZone();
            if (from == null) { return true; }
            final Set<ZoneType> zones = EnumSet.of(from);
            if (sa.hasParam("AdditionalActivationZone")) { zones.add(ZoneType.smartValueOf(sa.getParam("AdditionalActivationZone"))); }
            return worksHere(zones, here);
        }

        /**
         * Whether a trait Forge makes active in {@code zones} (null: anywhere) is asked of a card in
         * {@code here}: where it works, or in hand when it works on the battlefield.
         */
        private static boolean worksHere(final Set<ZoneType> zones, final ZoneType here) {
            return zones == null || zones.isEmpty() || zones.contains(here)
                    || (here == ZoneType.Hand && zones.contains(ZoneType.Battlefield));
        }

        /** The trigger modes whose event is a spell being cast or copied. */
        private static final Set<forge.game.trigger.TriggerType> CAST = EnumSet.of(
                forge.game.trigger.TriggerType.SpellCast, forge.game.trigger.TriggerType.SpellCastOrCopy,
                forge.game.trigger.TriggerType.SpellCopy, forge.game.trigger.TriggerType.SpellAbilityCast,
                forge.game.trigger.TriggerType.SpellAbilityCopy);

        /**
         * Whether a trigger's or replacement's event is this card itself ({@code ValidCard$ Card.Self})
         * doing something it can no longer do from {@code here}: moving from here to where the trait
         * waits for it ({@link #movesFrom}), or being cast while it is on the battlefield. A card in
         * hand is never spent: it is asked what it would do once cast.
         */
        private static boolean spent(final forge.game.CardTraitBase trait, final ZoneType here) {
            if (here == ZoneType.Hand || !trait.hasParam("ValidCard") || !self(trait.getParam("ValidCard"))) { return false; }
            if (trait instanceof final forge.game.trigger.Trigger t) {
                if (CAST.contains(t.getMode())) { return here == ZoneType.Battlefield; }
                return t.getMode() == forge.game.trigger.TriggerType.ChangesZone && !movesFrom(trait, here);
            }
            return trait instanceof final forge.game.replacement.ReplacementEffect r
                    && r.getMode() == forge.game.replacement.ReplacementType.Moved && !movesFrom(trait, here);
        }

        /**
         * Whether a move of the card from {@code here} to another zone meets the trait's zones, read as
         * {@code TriggerChangesZone.performTest} reads them: {@code Origin$}, {@code Destination$}
         * ({@code Any} or absent for every zone), {@code ExcludedOrigins$}, {@code ExcludedDestinations$}.
         */
        private static boolean movesFrom(final forge.game.CardTraitBase trait, final ZoneType here) {
            if (!among(trait, "Origin", here, true) || among(trait, "ExcludedOrigins", here, false)) { return false; }
            for (final ZoneType to : ZoneType.values()) {
                if (to != here && among(trait, "Destination", to, true) && !among(trait, "ExcludedDestinations", to, false)) { return true; }
            }
            return false;
        }

        /** Whether the trait's zone list {@code key} names {@code zone}; {@code absent} when it has none or says {@code Any}. */
        private static boolean among(final forge.game.CardTraitBase trait, final String key, final ZoneType zone, final boolean absent) {
            final String zones = trait.getParam(key);
            if (zones == null || zones.equals("Any")) { return absent; }
            return ZoneType.listValueOf(zones).contains(zone);
        }

        private static void name(final Map<String, forge.game.CardTraitBase> named, final forge.game.CardTraitBase trait) {
            for (final String value : trait.getMapParams().values()) { named.putIfAbsent(value, trait); }
        }

        private static boolean staticOn(final forge.game.staticability.StaticAbility st, final forge.game.card.Card c) throws ReflectiveOperationException {
            final forge.game.staticability.StaticAbility copy = st.copy(c, true);
            copy.setActiveZone(java.util.EnumSet.allOf(ZoneType.class));
            final Recorder zones = new Recorder(copy.getMapParams());
            mapParams().set(copy, zones);
            copy.zonesCheck();
            final Recorder all = new Recorder(zones.params);
            mapParams().set(copy, all);
            final boolean on = copy.checkConditions();
            all.found.removeAll(zones.found);
            return on && counts(all.found, copy);
        }

        private static boolean commonOn(final forge.game.CardTraitBase trait) throws ReflectiveOperationException {
            final Recorder r = new Recorder(trait.getMapParams());
            final boolean on = (Boolean) commonRequirements().invoke(trait, r);
            return on && counts(r.found, trait);
        }

        /** Whether an activated ability's own restriction is an "activate only if …" ({@link #RESTRICTION_CONDITIONS}). */
        private static boolean restricted(final SpellAbility sa) {
            if (!sa.isActivatedAbility()) { return false; }
            final Recorder r = new Recorder(sa.getMapParams());
            new forge.game.spellability.SpellAbilityRestriction().setRestrictions(r);
            r.found.retainAll(RESTRICTION_CONDITIONS);
            return counts(r.found, sa);
        }

        /**
         * A spell or ability and every sub-ability under it. Forge asks a condition of the player
         * activating it; a card in hand has none yet, so the chain is asked on a copy its controller
         * activates (the live one is never touched).
         */
        private static boolean chainOn(final SpellAbility root, final forge.game.player.Player controller, final Set<forge.game.CardTraitBase> quiet) {
            if (root == null) { return false; }
            SpellAbility asked = null;
            for (SpellAbility s = root; s != null; s = s.getSubAbility()) {
                if (quiet.contains(s)) { continue; }
                final Recorder r = new Recorder(s.getMapParams());
                new forge.game.spellability.SpellAbilityCondition().setConditions(r);
                if (!counts(r.found, s)) { continue; }
                if (asked == null) { asked = root.getActivatingPlayer() == null ? root.copy(root.getHostCard(), controller, true) : root; }
                final SpellAbility same = same(asked, root, s);
                if (same != null && same.getConditions().areMet(same)) { return true; }
            }
            return false;
        }

        /** {@code s}'s place in {@code root}'s chain, in {@code copy}'s chain. */
        private static SpellAbility same(final SpellAbility copy, final SpellAbility root, final SpellAbility s) {
            SpellAbility a = copy;
            for (SpellAbility b = root; b != null && a != null; b = b.getSubAbility(), a = a.getSubAbility()) {
                if (b == s) { return a; }
            }
            return null;
        }

        /**
         * The card's branching counts that one of its asked traits names as an amount, each asked through
         * that trait: on when Forge takes a different branch now than at the floor. A branch is itself an
         * either/or; only a {@code Compare} (its comparison asked at 0) takes the first branch there.
         */
        private static boolean branchOn(final forge.game.card.Card c, final Map<String, forge.game.CardTraitBase> named) {
            for (final Map.Entry<String, String> svar : c.getSVars().entrySet()) {
                final forge.game.CardTraitBase asker = named.get(svar.getKey());
                final String expression = svar.getValue();
                if (asker == null || !expression.startsWith("Count$") || expression.contains("/")) { continue; }
                final String[] parts = expression.split("\\.");
                if (parts.length != 3) { continue; }
                try {
                    final boolean now = forge.game.ability.AbilityUtils.xCount(c, parts[0] + "." + IF + "." + ELSE, asker) == IF;
                    final String[] compare = parts[0].split(" ");
                    final boolean floor = compare[0].equals("Count$Compare") && compare.length == 3
                            && new Check(compare[1], compare[2], asker).holds(0);
                    if (now != floor) { return true; }
                } catch (final RuntimeException notABranch) {
                    // Not a branching count: Forge could not read it with markers in its branches.
                }
            }
            return false;
        }

        /**
         * One count a trait compares: what it counts (an SVar's expression, a "present" spec with its
         * zone and owner, the mana a spell was paid with, a flag), the comparison, and the trait.
         */
        static final class Check {
            final String count;
            final String compare;
            final forge.game.CardTraitBase trait;
            Check(final String count, final String compare, final forge.game.CardTraitBase trait) {
                this.count = count;
                this.compare = compare;
                this.trait = trait;
            }
            /** Whether {@code value} meets the comparison, by Forge's own compare, its right side counted by Forge for the trait. */
            boolean holds(final int value) {
                return forge.util.Expressions.compare(value, compare, right());
            }
            int right() {
                return forge.game.ability.AbilityUtils.calculateAmount(trait.getHostCard(), compare.substring(2), trait);
            }
        }

        /**
         * The traits that never light, from the counts they compare:
         * <ul>
         * <li>the default branch of an "instead". Forge scripts one as two or more traits comparing the
         *     same count with comparisons that between them take every value exactly once (Fiery
         *     Impulse's {@code LT2} beside its spell mastery's {@code GE2}, Scythecat Cub's {@code NE2}
         *     beside {@code EQ2}, Mythos of Illuna's mana not spent beside spent, a flag's
         *     {@code False} beside {@code True}); the one met when nothing has been counted is the
         *     default;</li>
         * <li>a lone check that means "none" — met at 0 and not at 1 ({@code EQ0}, {@code LT1}, a
         *     {@code False} flag, "not present", mana not spent): Curious Obsession's "if you didn't
         *     attack".</li>
         * </ul>
         * Any other lone comparison lights when met, whichever way it points: Bloodghast's opponent at
         * {@code LE10} life, a god's devotion below five.
         *
         * <p><b>One count's floor is the notable state, not the default</b> (Infernal Tutor):
         * {@code Count$ValidHand …} is a hand, which starts full and is spent toward empty over the
         * game, so reaching its floor — no cards in hand — is Hellbent (CR 702.78a), the rare state a
         * card's "Hellbent —" clause is written to light for, not the "nothing has happened yet"
         * default the rule above assumes a floor means. Infernal Tutor pairs exactly that floor
         * ({@code ConditionSVarCompare$ LT1}, its printed Hellbent clause) against the ordinary branch
         * left to default to {@code GE1} by omitting the compare — so the general rule, unchanged,
         * would call the floor "default" and light the card on every full hand instead of none. Every
         * other complementary pair this file is proven against counts a resource that starts at zero
         * and is built up DURING the window being asked about (attackers declared, creatures that died,
         * mana spent) — Arrow Storm's Raid, Gruesome Discovery's Morbid, Mythos of Illuna's mana spent —
         * so their floor genuinely is the common, default state, and {@link #floorIsRare} leaves them
         * exactly as this rule already had them.
         */
        private static boolean floorIsRare(final String count) {
            return count.startsWith("svar:Count$ValidHand");
        }

        private static Set<forge.game.CardTraitBase> quiet(final forge.game.card.Card c, final List<forge.game.CardTraitBase> traits) {
            final Map<String, List<Check>> byCount = new HashMap<>();
            for (final forge.game.CardTraitBase trait : traits) {
                for (final Check check : checks(c, trait)) { byCount.computeIfAbsent(check.count, k -> new ArrayList<>()).add(check); }
            }
            final Set<forge.game.CardTraitBase> quiet = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
            for (final Map.Entry<String, List<Check>> group : byCount.entrySet()) {
                final List<Check> same = group.getValue();
                final boolean rare = floorIsRare(group.getKey());
                for (final Check a : same) {
                    if (!rare && a.holds(0) && !a.holds(1)) { quiet.add(a.trait); continue; }
                    for (final Check b : same) {
                        if (b.trait != a.trait && complementary(a, b) && (rare ? !a.holds(0) : a.holds(0))) { quiet.add(a.trait); }
                    }
                }
            }
            return quiet;
        }

        /** A "has the most … or is tied for it" player property: in any game at least one player has it. */
        private static final java.util.regex.Pattern MOST = java.util.regex.Pattern.compile("(You|Player|Opponent)\\.(withMost\\w+)");

        /**
         * The card's triggers on one event (the same mode and {@code ValidCard$}) that between them
         * cover every state of a two-seat game, so one of them is always on and lighting tells the
         * player nothing. That is a pair asking one {@link #MOST} property of the two seats: one
         * requires it of you ({@code CheckDefinedPlayer$ You.withMostLife}), the other of your
         * opponent — the attacked player ({@code Attacked$ Player.withMostLife}, a seat only attacks
         * its opponent) or {@code CheckDefinedPlayer$ Opponent.…}. With ties counted, whoever is not
         * behind has it: Preacher of the Schism draws while you lead and makes a token while it attacks
         * the leader. A planeswalker or battle attacked meets neither, which is the attack, not a state.
         */
        private static Set<forge.game.trigger.Trigger> eitherOr(final forge.game.card.Card c) {
            final Set<forge.game.trigger.Trigger> out = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
            for (final forge.game.trigger.Trigger mine : c.getTriggers()) {
                final String yours = most(mine.getParam("CheckDefinedPlayer"), "You");
                if (!mine.isIntrinsic() || yours == null) { continue; }
                for (final forge.game.trigger.Trigger theirs : c.getTriggers()) {
                    if (theirs == mine || !theirs.isIntrinsic() || theirs.getMode() != mine.getMode()
                            || !java.util.Objects.equals(theirs.getParam("ValidCard"), mine.getParam("ValidCard"))) { continue; }
                    final String attacked = theirs.getMode() == forge.game.trigger.TriggerType.Attacks ? most(theirs.getParam("Attacked"), "Player") : null;
                    if (yours.equals(attacked) || yours.equals(most(theirs.getParam("Attacked"), "Opponent"))
                            || yours.equals(most(theirs.getParam("CheckDefinedPlayer"), "Opponent"))) {
                        out.add(mine);
                        out.add(theirs);
                    }
                }
            }
            return out;
        }

        /** The {@link #MOST} property {@code value} asks of {@code subject}, or null when it asks none. */
        private static String most(final String value, final String subject) {
            if (value == null) { return null; }
            final java.util.regex.Matcher m = MOST.matcher(value.trim());
            return m.matches() && m.group(1).equals(subject) ? m.group(2) : null;
        }

        /** Whether exactly one of the two comparisons holds at every value from 0 to the larger of their right sides. */
        private static boolean complementary(final Check a, final Check b) {
            final int top = Math.min(1000, Math.max(0, Math.max(a.right(), b.right())));
            for (int v = 0; v <= top; v++) {
                if (a.holds(v) == b.holds(v)) { return false; }
            }
            return true;
        }

        /** The counts {@code trait}'s parameters compare, in Forge's names for them, with Forge's default comparison {@code GE1}. */
        private static List<Check> checks(final forge.game.card.Card c, final forge.game.CardTraitBase trait) {
            final Map<String, String> p = trait.getMapParams();
            final List<Check> out = new ArrayList<>();
            svar(out, c, trait, p, "CheckSVar", "SVarCompare");
            svar(out, c, trait, p, "CheckSecondSVar", "SecondSVarCompare");
            svar(out, c, trait, p, "ConditionCheckSVar", "ConditionSVarCompare");
            for (final Presence presence : PRESENCES) {
                final String spec = p.get(presence.spec);
                if (spec == null || ownSubject(trait, spec)) { continue; }
                final StringBuilder count = new StringBuilder("present:").append(spec);
                for (final String where : presence.where) { count.append('|').append(p.get(where)); }
                out.add(new Check(count.toString(), presence.compare(p), trait));
            }
            for (final String spent : List.of("ManaSpent", "ConditionManaSpent")) {
                if (p.containsKey(spent)) { out.add(new Check("mana:" + p.get(spent), "EQ1", trait)); }
            }
            for (final String notSpent : List.of("ManaNotSpent", "ConditionManaNotSpent")) {
                if (p.containsKey(notSpent)) { out.add(new Check("mana:" + p.get(notSpent), "EQ0", trait)); }
            }
            for (final Map.Entry<String, String> e : p.entrySet()) {
                final String v = e.getValue();
                if (timing(e.getKey(), v)) { continue; }
                if ("True".equalsIgnoreCase(v)) { out.add(new Check("flag:" + e.getKey(), "EQ1", trait)); }
                if ("False".equalsIgnoreCase(v) || "None".equalsIgnoreCase(v)) { out.add(new Check("flag:" + e.getKey(), "EQ0", trait)); }
            }
            return out;
        }

        private static void svar(final List<Check> out, final forge.game.card.Card c, final forge.game.CardTraitBase trait, final Map<String, String> p, final String check, final String compare) {
            final String name = p.get(check);
            if (name == null) { return; }
            final String expression = c.getSVar(name);
            out.add(new Check("svar:" + (expression == null || expression.isEmpty() ? name : expression), p.getOrDefault(compare, "GE1"), trait));
        }

        /**
         * One of Forge's "how many cards match" checks, in its own parameter names: the spec, the key
         * of its comparison (null for {@code ConditionNotPresent$}, always {@code EQ0}), and the keys
         * saying where it looks.
         */
        record Presence(String spec, String compareKey, String fixedCompare, List<String> where) {
            String compare(final Map<String, String> p) {
                return compareKey == null ? fixedCompare : p.getOrDefault(compareKey, fixedCompare);
            }
        }

        private static final List<Presence> PRESENCES = List.of(
                new Presence("IsPresent", "PresentCompare", "GE1", List.of("PresentZone", "PresentPlayer", "PresentDefined")),
                new Presence("IsPresent2", "PresentCompare2", "GE1", List.of("PresentZone2", "PresentPlayer2")),
                new Presence("ConditionPresent", "ConditionCompare", "GE1", List.of("ConditionZone", "ConditionPlayerDefined", "ConditionDefined")),
                new Presence("ConditionPresent2", "ConditionCompare2", "GE1", List.of("ConditionZone", "ConditionPlayerDefined", "ConditionDefined2")),
                new Presence("ConditionNotPresent", null, "EQ0", List.of("ConditionZone", "ConditionPlayerDefined", "ConditionDefined")));

        /**
         * Whether a presence spec's only subject is the card itself, unqualified — {@code Card.Self}, or
         * {@code Card.StrictlySelf} (the same object, not one that left and came back), in whatever
         * zone or defined set. That is Forge's "only while this card is here" (Kappa Cannoneer's
         * trigger, Oubliette's phasing, Durkwood Tracker's activation, Edgar Markov's eminence) or "if it was
         * this card" (an "if you do" checking what was remembered), never a printed condition, and
         * the card's own presence would light it for as long as it stays. A qualified self
         * ({@code Card.Self+untapped}, {@code +attacking}, level counters, a solved case) is a
         * printed "as long as this …" the card's own state turns on and off, and still counts.
         */
        private static boolean self(final String spec) {
            return SELF.contains(spec.trim());
        }

        private static final Set<String> SELF = Set.of("Card.Self", "Card.StrictlySelf");

        /**
         * Whether a presence spec of {@code trait} counts what the trait is not conditioned on but
         * about: the card itself ({@link #self}), or the creatures a combat trigger's own declaration
         * put in a combat role ({@link #declared}).
         */
        private static boolean ownSubject(final forge.game.CardTraitBase trait, final String spec) {
            return self(spec) || declared(trait, spec);
        }

        /**
         * Whether {@code trait} is a trigger on a combat declaration (Forge's {@code Attack…} and
         * {@code Block…} modes: attackers or blockers declared, a creature attacking, blocking,
         * blocked or not) whose presence spec counts creatures in a combat role (a Forge property
         * {@code attacking…}, {@code blocking…}, {@code blocked…}). Those creatures are the event's own,
         * declared by the very event the trigger waits on: Frontline Medic's battalion
         * ({@code IsPresent$ Creature.attacking+Other | PresentCompare$ GE2}) counts anyone's attackers,
         * so it is met while the opponent attacks with two and while its trigger has already fired,
         * and never before an attack, which is when the player could act on it. A combat trigger's
         * standing board is still a condition: Courageous Goblin's "attacks while you control a
         * creature with power 4 or greater" ({@code Creature.YouCtrl+powerGE4}).
         */
        private static boolean declared(final forge.game.CardTraitBase trait, final String spec) {
            if (!(trait instanceof final forge.game.trigger.Trigger t)) { return false; }
            final String mode = t.getMode().name();
            if (!mode.startsWith("Attack") && !mode.startsWith("Block")) { return false; }
            for (final String property : spec.split("[.+,]")) {
                final String p = property.trim();
                if (p.startsWith("attack") || p.startsWith("block")) { return true; }
            }
            return false;
        }

        /**
         * Whether the condition keys a checker {@code found} make a condition this card lights for: at
         * least one that is neither timing, nor part of a presence check on the trait's own subject
         * ({@link #ownSubject}), nor a check on the trait's own referent.
         */
        private static boolean counts(final Set<String> found, final forge.game.CardTraitBase trait) {
            final Map<String, String> params = trait.getMapParams();
            final Set<String> conditions = new java.util.HashSet<>(found);
            conditions.removeIf(key -> timing(key, params.get(key)));
            conditions.removeAll(ownPresence(trait));
            conditions.removeAll(referent(trait));
            return !conditions.isEmpty();
        }

        /** Forge's SVar checks, each with the key of its comparison. */
        private static final Map<String, String> SVAR_CHECKS = Map.of(
                "CheckSVar", "SVarCompare", "CheckSecondSVar", "SecondSVarCompare", "ConditionCheckSVar", "ConditionSVarCompare");

        /** What a card remembers of the objects its own abilities chose, as Forge's SVar and Defined$ values name it. */
        private static final List<String> MEMORIES = List.of("Remembered", "Imprinted");

        /**
         * The keys of the trait's SVar checks that count the card's memory ({@link #MEMORIES}:
         * {@code Remembered$Amount}, {@code Count$RememberedSize}, {@code Imprinted$…}) when another of
         * the trait's own parameters names that memory as what it acts on. That check is the
         * ability's referent — "the exiled card", "that card", "if you do" — met whenever there is
         * something for the ability to act on, not a condition the game state builds toward: Spell
         * Queller's "the exiled card's owner may cast it" ({@code Defined$ Remembered.ExiledWithSource},
         * guarded by {@code Remembered$Amount EQ1}), on the whole time it holds a spell. A check whose
         * trait only counts the memory is still a condition: Cobra Trap's alternative cost counting
         * the permanents an opponent destroyed this turn. A zone count is not memory: Veteran
         * Survivor's {@code ExiledWith$Amount}.
         */
        private static Set<String> referent(final forge.game.CardTraitBase trait) {
            final Map<String, String> params = trait.getMapParams();
            final Set<String> out = new java.util.HashSet<>();
            for (final Map.Entry<String, String> check : SVAR_CHECKS.entrySet()) {
                final String name = params.get(check.getKey());
                if (name == null) { continue; }
                final String expression = trait.getSVar(name);
                for (final String memory : MEMORIES) {
                    if (!expression.startsWith(memory) && !expression.startsWith("Count$" + memory)) { continue; }
                    final boolean actsOn = params.entrySet().stream().anyMatch(p -> !p.getKey().equals(check.getKey())
                            && !p.getKey().equals(check.getValue()) && p.getValue().startsWith(memory));
                    if (actsOn) {
                        out.add(check.getKey());
                        out.add(check.getValue());
                    }
                }
            }
            return out;
        }

        /**
         * The keys of the presence checks that count the trait's own subject ({@link #ownSubject}),
         * less any key a real presence check on the same trait shares (two of Forge's checks read one
         * {@code ConditionZone$}).
         */
        private static Set<String> ownPresence(final forge.game.CardTraitBase trait) {
            final Map<String, String> params = trait.getMapParams();
            final Set<String> own = new java.util.HashSet<>();
            final Set<String> real = new java.util.HashSet<>();
            for (final Presence presence : PRESENCES) {
                final String spec = params.get(presence.spec);
                if (spec == null) { continue; }
                final Set<String> keys = ownSubject(trait, spec) ? own : real;
                keys.add(presence.spec);
                if (presence.compareKey != null) { keys.add(presence.compareKey); }
                keys.addAll(presence.where);
            }
            own.removeAll(real);
            return own;
        }

        /**
         * Whether a key is a turn or phase — {@code PlayerTurn$}, {@code Phases$},
         * {@code ConditionPlayerTurn$}, {@code ActivationPhases$}, {@code Condition$ PlayerTurn}: "during
         * your turn" is when an ability works, not a count the player builds toward, and would light
         * the card every turn.
         */
        private static boolean timing(final String key, final String value) {
            return key.contains("Turn") || key.contains("Phase")
                    || (key.equals("Condition") && value != null && (value.contains("Turn") || value.contains("Phase")));
        }

        private static java.lang.reflect.Method commonRequirements() throws NoSuchMethodException {
            if (commonRequirements == null) {
                final java.lang.reflect.Method m = forge.game.CardTraitBase.class.getDeclaredMethod("meetsCommonRequirements", Map.class);
                m.setAccessible(true);
                commonRequirements = m;
            }
            return commonRequirements;
        }

        private static java.lang.reflect.Method generateLayer() throws NoSuchMethodException {
            if (generateLayer == null) {
                final java.lang.reflect.Method m = forge.game.staticability.StaticAbility.class.getDeclaredMethod("generateLayer");
                m.setAccessible(true);
                generateLayer = m;
            }
            return generateLayer;
        }

        private static java.lang.reflect.Field mapParams() throws NoSuchFieldException {
            if (mapParams == null) {
                final java.lang.reflect.Field f = forge.game.CardTraitBase.class.getDeclaredField("mapParams");
                f.setAccessible(true);
                mapParams = f;
            }
            return mapParams;
        }
    }

    /**
     * Which card made each effect card a stack item or a waiting trigger comes from: {@code
     * [effectId, sourceId]}, off {@code Card.getEffectSource}. An effect card is Forge's stand-in for
     * "until your next turn, whenever …" (Jace, Architect of Thought's +1): its trigger's source is the
     * effect, named {@code "<source> (<id>)'s Effect"} with Forge's own card id in it, and drawn
     * nowhere. The operator, 2026-11-09: name the chip for the card that made it. Read off every
     * command zone and every trigger's host, so a trigger still on the stack after its effect ended
     * keeps its source. A full snapshot each time.
     */
    static JsonArray effectSourcesJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        final List<forge.game.card.Card> hosts = new ArrayList<>();
        for (final forge.game.player.Player p : game.getPlayers()) { hosts.addAll(p.getCardsIn(ZoneType.Command)); }
        for (final SpellAbilityStackInstance si : game.getStack()) { hosts.add(si.getSourceCard()); }
        try {
            for (final WrappedAbility w : pendingTriggers(game)) { hosts.add(w.getHostCard()); }
        } catch (final ReflectiveOperationException e) {
            throw new IllegalStateException("the waiting triggers could not be read", e);
        }
        final Set<Integer> seen = new java.util.HashSet<>();
        for (final forge.game.card.Card c : hosts) {
            final forge.game.card.Card source = c == null || !c.isImmutable() ? null : c.getEffectSource();
            if (source == null || source.getId() == c.getId() || !seen.add(c.getId())) { continue; }
            final JsonArray pair = new JsonArray();
            pair.add(c.getId());
            pair.add(source.getId());
            out.add(pair);
        }
        return out;
    }

    /**
     * Which card gave each keyword a battlefield card has from an effect (the operator, 2026-11-28: a
     * keyword's tip said "from an effect" and should name the card). Forge keeps a layer-6 keyword change
     * per {@code (timestamp, static ability id)} ({@code Card.changedCardKeywords},
     * {@code Card.addChangedCardKeywords}): a static's change names its ability, whose host is the source
     * (an aura, an equipment, an anthem), but a one-shot effect's ({@code PumpEffect}, {@code PumpAllEffect},
     * {@code AnimateEffectBase}, {@code ProtectEffect} …) is filed under static id 0 with nothing but its
     * timestamp. Those are made while their spell or ability resolves, so this journal reads each new one
     * as it appears ({@code GameEventCardStatsChanged}, which those effects fire, the resolution's own
     * {@code GameEventSpellResolved}, and every state frame) and files its timestamp under
     * {@code MagicStack.getResolvingAbility()}'s host; one first seen outside a resolution is filed as
     * unknown, so a later resolution never claims it. One journal per game.
     */
    static final class KeywordGrants {
        private static final java.util.Map<Game, KeywordGrants> BY_GAME = java.util.Collections.synchronizedMap(new java.util.WeakHashMap<>());
        private static final int UNKNOWN = -1;

        private final Game game;
        private final java.util.Map<Long, Integer> sourceOf = new java.util.HashMap<>();

        private KeywordGrants(final Game game) {
            this.game = game;
        }

        /** The game's journal, made and subscribed the first time it is asked for. */
        static KeywordGrants of(final Game game) {
            synchronized (BY_GAME) {
                return BY_GAME.computeIfAbsent(game, g -> {
                    final KeywordGrants k = new KeywordGrants(g);
                    g.subscribeToEvents(k);
                    return k;
                });
            }
        }

        @Subscribe
        public void statsChanged(final forge.game.event.GameEventCardStatsChanged ev) {
            note();
        }

        @Subscribe
        public void resolved(final forge.game.event.GameEventSpellResolved ev) {
            note();
        }

        /** Files every effect keyword change on a battlefield not seen yet under what is resolving now. */
        private synchronized void note() {
            final forge.game.zone.MagicStack stack = game.getStack();
            final SpellAbility resolving = stack.isResolving() ? stack.getResolvingAbility() : null;
            final forge.game.card.Card host = resolving == null ? null : shown(resolving.getHostCard());
            final int source = host == null ? UNKNOWN : host.getId();
            for (final forge.game.card.Card c : game.getCardsIn(ZoneType.Battlefield)) {
                for (final com.google.common.collect.Table.Cell<Long, Long, forge.game.keyword.KeywordsChange> cell : c.getChangedCardKeywords().cellSet()) {
                    if (cell.getColumnKey() != 0L) { continue; }
                    sourceOf.putIfAbsent(cell.getRowKey(), source);
                }
            }
        }

        /** The card the board draws for {@code host}: an effect card (drawn nowhere) is the card that made it. */
        private static forge.game.card.Card shown(final forge.game.card.Card host) {
            return host != null && host.isImmutable() && host.getEffectSource() != null ? host.getEffectSource() : host;
        }

        /** The card a keyword instance came from, or null when Forge's record does not say. */
        private synchronized Integer sourceOf(final long timestamp, final forge.game.keyword.KeywordInterface kw) {
            final forge.game.staticability.StaticAbility st = kw.getStatic();
            if (st != null) { return st.getHostCard() == null ? null : shown(st.getHostCard()).getId(); }
            final Integer id = sourceOf.get(timestamp);
            return id == null || id == UNKNOWN ? null : id;
        }

        /**
         * {@code [cardId, keyword, sourceId]} for every keyword an effect gave a battlefield card whose
         * source is known, the keyword in Forge's own words ({@code KeywordInterface.getOriginal}). A full
         * snapshot each time; null when the battlefields cannot be read, so the client keeps what it had.
         */
        static JsonArray json(final Game game) {
            if (game == null) { return new JsonArray(); }
            final KeywordGrants grants = of(game);
            grants.note();
            final JsonArray out = new JsonArray();
            for (final forge.game.card.Card c : game.getCardsIn(ZoneType.Battlefield)) {
                for (final com.google.common.collect.Table.Cell<Long, Long, forge.game.keyword.KeywordsChange> cell : c.getChangedCardKeywords().cellSet()) {
                    for (final forge.game.keyword.KeywordInterface kw : cell.getValue().getKeywords()) {
                        final Integer source = grants.sourceOf(cell.getRowKey(), kw);
                        if (source == null) { continue; }
                        final JsonArray row = new JsonArray();
                        row.add(c.getId());
                        row.add(kw.getOriginal());
                        row.add(source);
                        out.add(row);
                    }
                }
            }
            return out;
        }
    }

    /**
     * Which card made each token on a battlefield: {@code [tokenId, sourceId]}, the host of the ability
     * that created it ({@code Card.getTokenSpawningAbility}, set by {@code TokenEffectBase}) — Kalitas,
     * Traitor of Ghet for the Zombie its replacement makes, a planeswalker for its loyalty ability's
     * token. Never on the view: Forge's {@code CardView} has no property for it. A token whose ability
     * Forge does not keep (a copy, a token made by a game rule) is left out. A full snapshot each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray tokenSourcesJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Battlefield)) {
                    final SpellAbility made = c.isToken() ? c.getTokenSpawningAbility() : null;
                    final forge.game.card.Card host = made == null ? null : made.getHostCard();
                    if (host == null || host.getId() == c.getId()) { continue; }
                    final JsonArray pair = new JsonArray();
                    pair.add(c.getId());
                    pair.add(host.getId());
                    out.add(pair);
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] tokenSources: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    /**
     * What an ability left waiting on the card that made it, once it resolved: every delayed
     * trigger Forge holds ({@code TriggerHandler}'s private {@code delayedTriggers} and the
     * {@code playerDefinedDelayedTriggers} still to start — Narset Transcendent's -2, "when you cast
     * your next instant or sorcery spell…", lives there until it fires), and every effect in a command
     * zone that names its source ({@code Card.getEffectSource}, an "until end of turn" effect a
     * permanent created). Neither rides the view: a delayed trigger is on no card and on no stack, and
     * an effect card is drawn nowhere. {@code source} is the host card's id, {@code text} Forge's own
     * description; an emblem is a lasting part of its player, not a wait, and is left out.
     *
     * <p>Null when the trigger lists cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    @SuppressWarnings("unchecked")
    static JsonArray waitingEffectsJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            final forge.game.trigger.TriggerHandler handler = game.getTriggerHandler();
            final List<forge.game.trigger.Trigger> triggers = new ArrayList<>(
                    (List<forge.game.trigger.Trigger>) SeatGui.field(handler, forge.game.trigger.TriggerHandler.class, "delayedTriggers"));
            triggers.addAll(((com.google.common.collect.Multimap<?, forge.game.trigger.Trigger>)
                    SeatGui.field(handler, forge.game.trigger.TriggerHandler.class, "playerDefinedDelayedTriggers")).values());
            for (final forge.game.trigger.Trigger t : triggers) {
                final forge.game.card.Card host = t.getHostCard();
                final String text = t.toString();
                if (host == null || text.isEmpty()) { continue; }
                out.add(waitingEffect(host, text, "trigger"));
            }
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Command)) {
                    final forge.game.card.Card source = c.getEffectSource();
                    if (!c.isImmutable() || c.isEmblem() || source == null) { continue; }
                    final List<String> said = new ArrayList<>();
                    for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                        final String d = st.toString();
                        if (!d.isEmpty()) { said.add(d); }
                    }
                    for (final forge.game.trigger.Trigger t : c.getTriggers()) {
                        final String d = t.toString();
                        if (!d.isEmpty()) { said.add(d); }
                    }
                    out.add(waitingEffect(source, said.isEmpty() ? c.getName() : String.join(" ", said), "effect"));
                }
            }
            return out;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] waitingEffects: could not read the delayed triggers (" + e + ")");
            return null;
        }
    }

    private static JsonObject waitingEffect(final forge.game.card.Card source, final String text, final String kind) {
        final JsonObject o = new JsonObject();
        o.addProperty("source", source.getId());
        o.addProperty("text", text);
        o.addProperty("kind", kind);
        return o;
    }

    /**
     * Every seat told the waiting triggers now, with nothing else changed, whenever a question opens
     * while any wait: a batch is formed on the game thread with no trackable property moving, so no
     * delta would carry it before its first question (the order of the batch, its first target). An
     * empty packet, as {@code emitSyntheticMulliganDelta} sends.
     */
    static void broadcastIfWaiting(final MatchContext match) {
        final Game game = match.liveGame();
        try {
            if (game == null || pendingTriggers(game).isEmpty()) { return; }
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] broadcastIfWaiting: could not read the waiting triggers (" + e + ")");
            return;
        }
        for (final SeatGui g : match.seatGuis.values()) {
            final JsonObject f = SeatGui.notify("applyDelta");
            final JsonObject payload = new JsonObject();
            payload.add("packet", packetJson(game, new DeltaPacket(-1L, null, null, 0, null)));
            addStackFacts(game, payload);
            f.add("payload", payload);
            g.frame(f);
        }
    }

    /**
     * The triggers Forge has collected but not yet put on the stack: the batch
     * {@code MagicStack.chooseOrderOfSimultaneousStackEntry} hands the controller
     * ({@code activePlayerSAs}, {@code MagicStack.java:878-909}) while
     * {@code PlayerControllerHuman.orderAndPlaySimultaneousSa} asks each one's targets in
     * turn ({@code :2370-2394}), plus the ones still waiting in
     * {@code simultaneousStackEntryList} for their controller's turn at it. Both lists are
     * private and stock upstream has no getter, so they are read the way
     * {@link SeatGui#legalPlayers} reads its input. A trigger already on the stack is not
     * pending. {@code current} marks the one whose target question is open.
     *
     * <p>Null when the lists cannot be read (the game thread moved them under the read):
     * the frame then omits the field and the client keeps what it had.
     */
    static JsonArray pendingTriggersJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final WrappedAbility w : pendingTriggers(game)) {
                final JsonObject o = new JsonObject();
                o.addProperty("id", w.getId());
                o.addProperty("hostCard", w.getHostCard().getId());
                o.addProperty("controller", w.getActivatingPlayer() == null ? w.getHostCard().getController().getId() : w.getActivatingPlayer().getId());
                o.addProperty("key", w.yieldKey());
                final JsonArray by = triggeredByIds(game, w);
                if (!by.isEmpty()) { o.add("triggeredBy", by); }
                if (isTargeting(w)) { o.addProperty("current", true); }
                out.add(o);
            }
            return out;
        } catch (final ReflectiveOperationException | RuntimeException e) {
            System.err.println("[bridge] pendingTriggers: could not read the waiting triggers (" + e + ")");
            return null;
        }
    }

    @SuppressWarnings("unchecked")
    static List<WrappedAbility> pendingTriggers(final Game game) throws ReflectiveOperationException {
        final forge.game.zone.MagicStack stack = game.getStack();
        final Set<SpellAbility> onStack = new java.util.HashSet<>();
        for (final SpellAbilityStackInstance si : stack) { onStack.add(si.getSpellAbility()); }
        final Set<SpellAbility> waiting = new java.util.LinkedHashSet<>();
        waiting.addAll(new ArrayList<>((List<SpellAbility>) SeatGui.field(stack, forge.game.zone.MagicStack.class, "activePlayerSAs")));
        waiting.addAll(new ArrayList<>((List<SpellAbility>) SeatGui.field(stack, forge.game.zone.MagicStack.class, "simultaneousStackEntryList")));
        final List<WrappedAbility> out = new ArrayList<>();
        for (final SpellAbility sa : waiting) {
            if (sa instanceof WrappedAbility w && !onStack.contains(sa) && w.getHostCard() != null && w.getTrigger() != null) { out.add(w); }
        }
        return out;
    }

    /** Whether {@code w}'s controller has its target question open right now. */
    private static boolean isTargeting(final WrappedAbility w) throws ReflectiveOperationException {
        final forge.game.player.Player who = w.getActivatingPlayer() == null ? w.getHostCard().getController() : w.getActivatingPlayer();
        if (who == null || !(who.getController() instanceof PlayerControllerHuman human)) { return false; }
        final SpellAbility asked = targetedAbility(human);
        return asked != null && (asked == w || asked == w.getWrappedAbility());
    }

    /** The ability {@code human}'s open target selection is for, unwrapped from its trigger; null for any other input. */
    static SpellAbility targetedAbility(final PlayerControllerHuman human) throws ReflectiveOperationException {
        final Object input = human.getInputQueue().getInput();
        if (!(input instanceof forge.gamemodes.match.input.InputSelectTargets)) { return null; }
        final SpellAbility sa = (SpellAbility) SeatGui.field(input, forge.gamemodes.match.input.InputSelectTargets.class, "sa");
        return sa instanceof WrappedAbility w ? w.getWrappedAbility() : sa;
    }

    /** One trigger of one card, whichever instance: identical triggers from the same source share it. */
    static String triggerKey(final SpellAbility sa) {
        return sa.getHostCard().getId() + ":" + sa.getTrigger().getId();
    }

    /** The copies of one spell: every copy one effect makes of it shares this. */
    static String copyKey(final forge.game.card.Card original) {
        return "copy:" + original.getId();
    }

    /**
     * How many more copies of {@code original} will still be asked for targets after the one asked now;
     * 0 when that cannot be told.
     *
     * Storm and every other "copy it N times" ({@code CopySpellAbilityEffect.resolve}) makes all its
     * copies at once and hands them to {@code orderAndPlaySimultaneousSa}, which asks each copy's new
     * targets in turn ({@code SpellAbility.setupNewTargets}). The stack is frozen while the effect
     * resolves ({@code MagicStack.resolveStack}), so the effect is still the top of the stack and each
     * copy already answered waits in {@code MagicStack.frozenStack}: the copies still to ask are the
     * effect's own count, less those, less the one open now. A copy made by anything else (an effect
     * that is not the resolving one) is 0, and asked on its own as before.
     */
    @SuppressWarnings("unchecked")
    static int copiesStillToTarget(final Game game, final forge.game.card.Card original) throws ReflectiveOperationException {
        final forge.game.zone.MagicStack stack = game.getStack();
        if (stack.isEmpty()) { return 0; }
        final SpellAbility top = stack.peekAbility();
        SpellAbility effect = top instanceof WrappedAbility w ? w.getWrappedAbility() : top;
        while (effect != null && effect.getApi() != forge.game.ability.ApiType.CopySpellAbility) { effect = effect.getSubAbility(); }
        if (effect == null) { return 0; }
        final int total = effect.hasParam("Amount") ? forge.game.ability.AbilityUtils.calculateAmount(effect.getHostCard(), effect.getParam("Amount"), effect) : 1;
        int answered = 0;
        for (final SpellAbilityStackInstance si : new ArrayList<>((java.util.Collection<SpellAbilityStackInstance>) SeatGui.field(stack, forge.game.zone.MagicStack.class, "frozenStack"))) {
            final forge.game.card.Card host = si.getSpellAbility().getHostCard();
            if (host != null && host.isCopiedSpell() && host.getCopiedPermanent() != null && host.getCopiedPermanent().getId() == original.getId()) { answered += 1; }
        }
        return Math.max(0, total - answered - 1);
    }

    static JsonObject packetJson(final Game game, final DeltaPacket p) {
        final JsonObject o = new JsonObject();
        o.addProperty("seq", p.getSequenceNumber());
        o.addProperty("checksum", p.getChecksum());
        final JsonArray cp = new JsonArray();
        if (p.getChecksumProperties() != null) {
            for (final int i : p.getChecksumProperties()) { cp.add(i); }
        }
        o.add("checksumProperties", cp);
        o.add("newObjects", objectTable(game, p.getNewObjects()));
        o.add("objectDeltas", objectTable(game, p.getObjectDeltas()));
        // Deliberately empty — see the class comment.
        o.add("events", new JsonArray());
        return o;
    }

    // ================================================================ the seats

    /**
     * Each seat client's Netty thread, mapped to its seat. See {@link BridgeGui} for why
     * the bridge needs to know which thread is a client's.
     */
    static final Map<Thread, SeatGui> CLIENT_THREADS = new ConcurrentHashMap<>();

    /** A blocking question waiting on the browser. */
    /**
     * {@code CostAdjustment}'s private steps, called one static at a time so the bridge knows which
     * card changed a held spell's cost ({@code SeatGui.heldChanges}). Forge's public
     * {@code adjust(ManaCostBeingPaid, …)} runs the same steps but asks the payer as it goes (which
     * reduction first, delve, convoke) and names no source, so it cannot answer "what would this cost
     * and why" without a prompt. Resolved once; a Forge that renamed a step fails here, loudly, and the
     * hand goes without tags.
     */
    static final class CostSteps {
        private static CostSteps instance;
        private final java.lang.reflect.Method requirement;
        private final java.lang.reflect.Method raise;
        private final java.lang.reflect.Method reduce;
        private final java.lang.reflect.Method set;

        private CostSteps() throws ReflectiveOperationException {
            final Class<?> ca = forge.game.cost.CostAdjustment.class;
            final Class<?> st = forge.game.staticability.StaticAbility.class;
            final Class<?> paid = forge.game.mana.ManaCostBeingPaid.class;
            requirement = ca.getDeclaredMethod("checkRequirement", SpellAbility.class, st);
            raise = ca.getDeclaredMethod("applyRaiseCostAbility", forge.game.cost.Cost.class, SpellAbility.class, st);
            reduce = ca.getDeclaredMethod("applyReduceCostAbility", st, SpellAbility.class, paid, int.class);
            set = ca.getDeclaredMethod("applySetCostAbility", st, SpellAbility.class, paid);
            for (final java.lang.reflect.Method m : List.of(requirement, raise, reduce, set)) { m.setAccessible(true); }
        }

        static synchronized CostSteps get() throws ReflectiveOperationException {
            if (instance == null) { instance = new CostSteps(); }
            return instance;
        }

        /**
         * The mana {@code sa} would cost its activating player now, in {@code CostAdjustment.adjust}'s
         * order, from the statics of {@code around} (the battlefield, stack and command zones) and of
         * the card itself. Every static that changed it is added to {@code by}, by its source's name.
         */
        ManaCost cost(final SpellAbility sa, final List<forge.game.card.Card> around, final java.util.Set<String> by)
                throws ReflectiveOperationException {
            final forge.game.card.Card host = sa.getHostCard();
            final List<forge.game.card.Card> cards = new ArrayList<>(around);
            if (!cards.contains(host)) { cards.add(host); }
            final List<forge.game.staticability.StaticAbility> raises = new ArrayList<>();
            final List<forge.game.staticability.StaticAbility> reductions = new ArrayList<>();
            final List<forge.game.staticability.StaticAbility> sets = new ArrayList<>();
            for (final forge.game.card.Card c : cards) {
                for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                    if (st.checkMode(forge.game.staticability.StaticAbilityMode.RaiseCost)) { raises.add(st); }
                    else if (st.checkMode(forge.game.staticability.StaticAbilityMode.ReduceCost)) { reductions.add(st); }
                    else if (st.checkMode(forge.game.staticability.StaticAbilityMode.SetCost)) { sets.add(st); }
                }
            }
            final forge.game.cost.Cost raised = sa.getPayCosts().copy();
            for (final forge.game.staticability.StaticAbility st : raises) {
                final String before = ManaCost.serialize(raised.getTotalMana());
                raise.invoke(null, raised, sa, st);
                if (!before.equals(ManaCost.serialize(raised.getTotalMana()))) { by.add(SeatGui.sourceName(st)); }
            }
            final forge.game.mana.ManaCostBeingPaid paid = new forge.game.mana.ManaCostBeingPaid(raised.getTotalMana());
            int generic = 0;
            for (final forge.game.staticability.StaticAbility st : reductions) {
                if (st.hasParam("UpTo") || !(boolean) requirement.invoke(null, sa, st)) { continue; }
                final String before = paid.toString();
                final int less = (int) reduce.invoke(null, st, sa, paid, generic);
                generic += less;
                if (less > 0 || !before.equals(paid.toString())) { by.add(SeatGui.sourceName(st)); }
            }
            paid.decreaseGenericMana(generic);
            for (final String pip : sa.getPipsToReduce()) {
                paid.decreaseShard(forge.card.mana.ManaCostShard.parseNonGeneric(pip), 1);
            }
            for (final forge.game.staticability.StaticAbility st : sets) {
                final String before = paid.toString();
                set.invoke(null, st, sa, paid);
                if (!before.equals(paid.toString())) { by.add(SeatGui.sourceName(st)); }
            }
            return paid.toManaCost();
        }
    }

    static final class PendingAsk {
        final String callId;
        final String method;
        final CompletableFuture<JsonElement> answer = new CompletableFuture<>();
        /** The frame as sent, kept for {@link SeatGui#resendPending}. Null until {@link SeatGui#await} sends it. */
        volatile JsonObject frame;
        /** The offered objects by key, so a reply's refs resolve to the very objects Forge sent. */
        final Map<String, Object> byKey = new HashMap<>();

        PendingAsk(final String callId, final String method) {
            this.callId = callId;
            this.method = method;
        }
    }

    /** Sentinel: the browser will not answer. */
    static final JsonObject ABORTED = new JsonObject();

    /**
     * The client-side {@code IGuiGame} of one human seat. Stock
     * {@link NetworkGuiGame} applies each delta to this client's tracker (we call
     * {@code super}); every method a browser needs is re-emitted as a forge-wire frame.
     */
    static final class SeatGui extends NetworkGuiGame {
        final MatchContext match;
        final int seat;
        private final AtomicInteger calls = new AtomicInteger();
        final Map<String, PendingAsk> pending = new ConcurrentHashMap<>();
        /** SpellAbilityViews this seat has been offered, for {@code selectAbility}. */
        final Map<Integer, SpellAbilityView> abilities = new ConcurrentHashMap<>();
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
            if ("life-throw".equals(FAULT)) {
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
            final JsonArray read = orNull("lifePaying", () -> lifePaying(packet));
            final JsonArray paying = read != null ? read : lifeTold.deepCopy();
            payload.add("lifePaying", paying);
            lifeTold = paying;
            frame.add("payload", payload);
            frame(frame);
        }

        /**
         * Tell this seat a change to {@link #lifePaying} that no state frame carries: a press of
         * a payment's life button changes nothing on the view, so it is said in an empty packet's
         * frame, as {@link #broadcastIfWaiting} says waiting triggers.
         */
        synchronized void tellLifePaying() {
            final JsonArray now = orNull("lifePaying", () -> lifePaying(null));
            if (now == null || now.equals(lifeTold)) { return; }
            final JsonObject payload = new JsonObject();
            payload.add("packet", packetJson(liveGame(), new DeltaPacket(-1L, null, null, 0, null)));
            addStackFacts(liveGame(), payload);
            sendState(notify("applyDelta"), payload, null);
        }

        /**
         * Wave 32, Q5 — whether Forge's phase-pacing sleep is OFF for this seat, which is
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
            final JsonObject o = line("frame");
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

        PendingAsk open(final String method, final JsonObject frame) {
            final String callId = "s" + seat + "-" + calls.incrementAndGet();
            final PendingAsk ask = new PendingAsk(callId, method);
            frame.addProperty("kind", "ask");
            frame.addProperty("callId", callId);
            frame.addProperty("method", method);
            // The ask goes whether or not its source can be read: one that never went parks Forge for good.
            final JsonObject source = orNull("askSource", this::askSource);
            if (source != null) { frame.add("source", source); }
            pending.put(callId, ask);
            broadcastIfWaiting(match);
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
         *     has resolved): its stack description ({@link #stackText}).</li>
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
                text = stackText(top);
            }
            if (card == null || card.isFaceDown() || !card.getView().canBeShownTo(mine.getView())) { return null; }
            final JsonObject o = new JsonObject();
            o.add("card", ref("card", card.getId()));
            o.addProperty("text", str(text));
            return o;
        }

        /**
         * Send the ask and park this thread until the browser answers. Returns
         * {@link #ABORTED} if it never will. Forge's own reply wait is untimed
         * ({@code ReplyPool.java:29-37}); the timeout lives on the Node side and
         * arrives here as an {@code abort}.
         */
        JsonElement await(final PendingAsk ask, final JsonObject frame) {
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
                return ABORTED;
            } catch (final java.util.concurrent.ExecutionException e) {
                return ABORTED;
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
            for (final PendingAsk ask : pending.values()) {
                final JsonObject f = ask.frame;
                if (f == null) { continue; }
                frame(f);
                callIds.add(ask.callId);
            }
            final JsonObject o = line("resent");
            o.addProperty("seat", seat);
            o.add("callIds", callIds);
            emit(o);
        }

        void resolve(final String callId, final JsonElement result) {
            final PendingAsk ask = pending.get(callId);
            if (ask == null) {
                final JsonObject o = line("stale");
                o.addProperty("seat", seat);
                o.addProperty("callId", callId);
                emit(o);
                return;
            }
            ask.answer.complete(result);
        }

        Object lookup(final PendingAsk ask, final JsonElement refJson) {
            if (refJson == null || refJson.isJsonNull()) { return null; }
            final JsonObject r = refJson.getAsJsonObject();
            return ask.byKey.get(r.get("kind").getAsString() + ":" + r.get("id").getAsInt());
        }

        static String refKey(final Object o) {
            final JsonObject r = refOf(o);
            return r == null ? null : r.get("kind").getAsString() + ":" + r.get("id").getAsInt();
        }

        void offer(final PendingAsk ask, final Iterable<?> items) {
            if (items == null) { return; }
            for (final Object o : items) {
                final String k = refKey(o);
                if (k != null) { ask.byKey.put(k, o); }
                if (o instanceof SpellAbilityView sa) { abilities.put(sa.getId(), sa); }
            }
        }

        // ---------------------------------------------------------- Tier C

        @Override
        public void setGameView(final GameView gameView, final long sequenceNumber) {
            // Wave 33 §S item 4 — before anything else: see `maybeEmitGameOverFirst`'s doc.
            guarded("gameover", match::maybeEmitGameOverFirst);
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
            payload.add("gameView", objectTable(liveGame(), full.getNewObjects()));
            payload.addProperty("sequenceNumber", sequenceNumber);
            addStackFacts(liveGame(), payload);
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
            if ("slow-view".equals(FAULT) && packet != null && !packet.getNewObjects().isEmpty()) {
                try {
                    Thread.sleep(400);
                } catch (final InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            // Wave 33 §S item 4 — before anything else: see `maybeEmitGameOverFirst`'s doc.
            guarded("gameover", match::maybeEmitGameOverFirst);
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
                payload.add("packet", packetJson(liveGame(), packet));
                addStackFacts(liveGame(), payload);
                final Game game = liveGame();
                final long effects = effectsSince(payload, true);
                sendState(f, payload, packet);
                effectsFrom = effects;
                drawn = game;
            }
            if ("slow-apply".equals(FAULT) && packet != null && !packet.getNewObjects().isEmpty()) {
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
         * wire. Wave 30 §B.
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
         * {@link #packetJson} already produces for a real one, so nothing downstream
         * (this lane's {@code visibility.ts}, or a client's fold) can tell it from one
         * Forge sent. Emits in BOTH directions: the true→false transition
         * ({@code InputLondonMulligan.done()}, after the step is answered) is just as
         * unsynced as true→false's opposite, for the same reason — without this, a
         * seat that once saw {@code Mulligan: true} would fold it forever.
         */
        private void syncMulliganFlag() {
            // Called ahead of a prompt, a bar, an ask and a delta: none of them waits on it.
            guarded("syncMulliganFlag", this::syncMulliganFlagNow);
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
            payload.add("packet", packetJson(liveGame(), synthetic));
            addStackFacts(liveGame(), payload);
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
            f.addProperty("message", str(message));
            f.addProperty("title", str(title));
            final Object[] fact = told.peekFirst();
            if (fact != null && fact[0].equals(message)) {
                told.pollFirst();
                f.add((String) fact[1], (JsonObject) fact[2]);
            }
            frame(f);
        }

        @Override public void showErrorDialog(final String message, final String title) {
            final JsonObject f = notify("showErrorDialog");
            f.addProperty("message", str(message));
            f.addProperty("title", str(title));
            frame(f);
        }

        @Override public void afterGameEnd() { frame(notify("afterGameEnd")); }
        @Override public void finishGame() {
            // The `gameover` line goes first, so the server has told every seat before this arrives.
            guarded("gameover", match::maybeEmitGameOverFirst);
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
            final forge.game.player.Player mine = liveSelf(liveGame());
            if (mine == null || !(match.humanOf(mine) instanceof PlayerControllerHuman human)) { return null; }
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
            f.add("player", ref("player", playerView.getId()));
            f.addProperty("message", str(message));
            if (!ofInput) {
                openPayment = null;
                f.add("card", refOrNull(card));
                frame(f);
                promptShown();
                return;
            }
            syncConvokeSelectables();
            // The payment this prompt shows, or none: Forge's "which ability?" inside a payment is asked
            // from the payment's own click, when the input queue may not report it (payInput).
            openPayment = myInput() instanceof InputPayMana pay ? pay : null;
            f.add("card", refOrNull(card != null ? card : decoration("confirmCard", this::confirmCard)));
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
            broadcastIfWaiting(match);
            // A press of a payment's life button re-shows its prompt and changes nothing else, and
            // a cancelled payment may move nothing either: every seat hears it from here.
            for (final SeatGui g : match.seatGuis.values()) { g.tellLifePaying(); }
        }

        /** One of {@link #showPromptMessage}'s reads of Forge, or null when it throws: the prompt goes without it. */
        private static <T> T decoration(final String name, final java.util.function.Supplier<T> read) {
            return orNull("showPromptMessage: " + name, read);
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
                o.add("player", ref("player", p.getId()));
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
         * the question belongs to — the trigger of its card ({@link #triggerKey}), shared by
         * identical instances, or the spell a copy was made of ({@link #copyKey}), shared by
         * every copy one effect makes — {@code more} counts the questions of that group still to
         * come behind this one, and {@code players} the players this selection accepts.
         */
        private JsonObject targetAbility() {
            final Game game = liveGame();
            final forge.game.player.Player mine = liveSelf(game);
            if (mine == null || !(match.humanOf(mine) instanceof PlayerControllerHuman human)) { return null; }
            try {
                final SpellAbility sa = targetedAbility(human);
                if (sa == null || sa.getHostCard() == null) { return null; }
                final SpellAbility root = sa.getRootAbility();
                final String key;
                int more = 0;
                if (root.isTrigger() && root.getTrigger() != null) {
                    key = triggerKey(root);
                    for (final WrappedAbility w : pendingTriggers(game)) {
                        if (w.getWrappedAbility() != root && triggerKey(w).equals(key)) { more += 1; }
                    }
                } else if (root.isCopied() && root.getHostCard().isCopiedSpell() && root.getHostCard().getCopiedPermanent() != null) {
                    final forge.game.card.Card original = root.getHostCard().getCopiedPermanent();
                    key = copyKey(original);
                    more = copiesStillToTarget(game, original);
                } else {
                    return null;
                }
                final JsonObject o = new JsonObject();
                o.add("hostCard", ref("card", sa.getHostCard().getId()));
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
                            offBattlefield.add("cards", refs(cards));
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
                if (!aimed.isEmpty()) { o.add("aimed", refs(aimed)); }
                if (input instanceof forge.gamemodes.match.input.InputSelectEntitiesFromList<?> list && sacrificeAsked(game, mine, sa)) {
                    final JsonObject sacrifice = new JsonObject();
                    final List<Object> cards = new ArrayList<>();
                    for (final Object c : list.getValidChoices()) { if (c instanceof forge.game.card.Card card) { cards.add(card.getView()); } }
                    sacrifice.add("cards", refs(cards));
                    sacrifice.addProperty("min", (Integer) field(input, forge.gamemodes.match.input.InputSelectManyBase.class, "min"));
                    sacrifice.addProperty("max", (Integer) field(input, forge.gamemodes.match.input.InputSelectManyBase.class, "max"));
                    o.add("sacrifice", sacrifice);
                }
                /*
                 * AF397 — the legend rule. `GameAction.handleLegendRule` calls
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
                        keepOne.add("cards", refs(cards));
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
         * AF397 — whether answering the open TARGET choice with one of its offered cards, as it now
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
         * Wave 52 §S (B) — the ability a Yes/No confirm belongs to, or null.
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
         * text (a trigger's without Forge's bracket of trigger objects, {@link #withoutTriggerObjects}), and {@code input} says which input asked ({@code select}, {@code target},
         * {@code confirm}, {@code pay}). {@code message} stays the whole string.
         */
        /**
         * The last prompt {@link #promptParts} split, and its split. Forge re-shows a payment after
         * its input has left the queue's top (qt-prompt-parts, run 39845586028: Thrill of
         * Possibility's {1}{R} twice, the second with no input to read); the same words are the
         * same prompt, split the same way.
         */
        private String partsMessage;
        private JsonObject partsSplit;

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
            o.addProperty("context", withoutTriggerObjects(sa, context.strip()));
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

        private JsonObject confirmAbility() {
            final Object input = myInput();
            if (!(input instanceof forge.gamemodes.match.input.InputConfirm)) { return null; }
            final forge.game.player.Player mine = liveSelf(liveGame());
            try {
                final var sa = (SpellAbility) field(input, forge.gamemodes.match.input.InputConfirm.class, "sa");
                if (sa == null || sa.getHostCard() == null) { return null; }
                final JsonObject o = new JsonObject();
                o.add("hostCard", ref("card", sa.getHostCard().getId()));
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
                o.add("player", ref("player", searched.getId()));
                o.addProperty("mayChooseNothing", !sa.hasParam("Mandatory") && !sa.hasParam("AtRandom"));
                return o;
            }
            return null;
        }

        /** This seat's open input, which the game thread is parked on; null when it has none or is not human. */
        private Object myInput() {
            final forge.game.player.Player mine = liveSelf(liveGame());
            return mine != null && match.humanOf(mine) instanceof PlayerControllerHuman human ? human.getInputQueue().getInput() : null;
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
            f.add("owner", ref("player", owner.getId()));
            f.addProperty("label1", str(label1));
            f.addProperty("label2", str(label2));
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
            f.add("cards", refs(cards));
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
                        out.add(ref("player", p.getId()));
                    }
                    return out;
                }
                if (input instanceof forge.gamemodes.match.input.InputSelectEntitiesFromList) {
                    final var valid = (Iterable<?>) field(input, forge.gamemodes.match.input.InputSelectEntitiesFromList.class, "validChoices");
                    for (final Object choice : valid) {
                        if (choice instanceof forge.game.player.Player p) { out.add(ref("player", p.getId())); }
                    }
                    return out;
                }
            } catch (final ReflectiveOperationException | RuntimeException e) {
                System.err.println("[bridge] legalPlayers: could not read the open input (" + e + "); every player stays offered");
            }
            return null;
        }

        private static Object field(final Object owner, final Class<?> declaring, final String name) throws ReflectiveOperationException {
            final java.lang.reflect.Field f = declaring.getDeclaredField(name);
            f.setAccessible(true);
            return f.get(owner);
        }

        /**
         * The entities the CURRENT input has marked — the third and last thing
         * Forge says per-entity, and until Wave 22 the one this bridge dropped.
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
         * {@link #refs} is what encodes it, and it emits {@code card} and
         * {@code player} refs as they arrive.
         */
        private void setHighlighted(final Iterable<GameEntityView> entities, final boolean on) {
            final JsonObject f = notify("setHighlighted");
            f.add("entities", refs(entities));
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
         * preview also names it); {@link #refs} keeps it as sent.
         */
        private void setWeaklySelectable(final Iterable<CardView> cards) {
            final JsonObject f = notify("setWeaklySelectable");
            f.add("cards", refs(cards));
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
            final forge.game.player.Player mine = liveSelf(liveGame());
            if (mine == null || !(match.humanOf(mine) instanceof SeatController controller)) { return; }
            final Object[] read = controller.unaffordable();
            if (read[0] == null || read[0] != myInput()) { return; }
            final JsonArray out = new JsonArray();
            for (final Object id : (java.util.Set<?>) read[1]) { out.add(ref("card", (Integer) id)); }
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
                    o.add("card", ref("card", c.getId()));
                    o.addProperty("source", sourceName(by));
                    if (host.isImmutable()) {
                        final SpellAbility made = host.getEffectSourceAbility();
                        final String duration = made == null ? null : made.getParamOrDefault("Duration", "EndOfTurn");
                        if (duration != null && !"Permanent".equals(duration)) {
                            o.addProperty("duration", duration);
                            o.add("durationPlayer", ref("player", host.getController().getId()));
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
        private static String sourceName(final forge.game.staticability.StaticAbility st) {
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
                    o.add("card", ref("card", c.getId()));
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
                    final JsonArray offered = labelledAbilities(views);
                    manaFactsOf(sas, offered);
                    if (sas.size() == 1 && !choosesColour(offered.get(0).getAsJsonObject())) { continue; }
                    final JsonObject ring = new JsonObject();
                    ring.add("card", ref("card", cv.getId()));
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
         * Wave 52 §S — two facts about the offered cards, read off Forge's own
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
         * thread casting a spell, whose stack item then never got its caster (cardtable AF664's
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
                        manaOnly.add(ref("card", cv.getId()));
                        continue;
                    }
                    // A spell in hand that taps an attacker is a tapper too (Ice), read off the scan's own
                    // thread (handTappers); every list here is otherwise battlefield-only
                    if (handTappers.contains(cv.getId())) {
                        tappers.add(ref("card", cv.getId()));
                        continue;
                    }
                    if (!c.isInPlay() || c.getController() != mine) { continue; }
                    if (playsOnlyWhatIsGone(c, mine)) {
                        manaOnly.add(ref("card", cv.getId()));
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
                    if (restricted) { phaseRestricted.add(ref("card", cv.getId())); }
                    if (taps) { tappers.add(ref("card", cv.getId())); }
                    if (animating.contains(cv.getId())) { animates.add(ref("card", cv.getId())); }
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
        private static java.util.List<forge.game.card.Card> couldAttackBeforeAttacks(final Game game, final forge.game.player.Player mine) {
            final forge.game.phase.PhaseHandler ph = game.getPhaseHandler();
            if (ph.isPlayerTurn(mine) || ph.getPhase() != PhaseType.COMBAT_BEGIN) { return java.util.List.of(); }
            final java.util.List<forge.game.card.Card> out = new java.util.ArrayList<>();
            for (final forge.game.card.Card creature : ph.getPlayerTurn().getCreaturesInPlay()) {
                if (!creature.isTapped() && forge.game.combat.CombatUtil.canAttack(creature)) { out.add(creature); }
            }
            return out;
        }

        /** An ability that taps a target creature and can target one of {@code creatures}. */
        private static boolean tapsOneOf(final SpellAbility sa, final java.util.List<forge.game.card.Card> creatures) {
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

        /** A non-mana ability that puts a land onto the battlefield from its controller's library: a fetchland's. */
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
            final forge.game.player.Player mine = liveSelf(liveGame());
            if (mine == null || !(match.humanOf(mine) instanceof SeatController controller)) { return; }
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
            final PendingAsk ask = open("showConfirmDialog", f);
            f.addProperty("message", str(message));
            f.addProperty("title", str(title));
            f.addProperty("yesButtonText", str(yesButtonText));
            f.addProperty("noButtonText", str(noButtonText));
            f.addProperty("defaultYes", defaultYes);
            final JsonElement r = await(ask, f);
            // An abort answers what RemoteClientGuiGame.showConfirmDialog answers for a
            // null reply: the default (RemoteClientGuiGame.java:436).
            return r == ABORTED ? defaultYes : r.getAsBoolean();
        }

        @Override
        public int showOptionDialog(final String message, final String title, final FSkinProp icon,
                                    final List<String> options, final int defaultOption) {
            final JsonObject f = new JsonObject();
            final PendingAsk ask = open("showOptionDialog", f);
            f.addProperty("message", str(message));
            f.addProperty("title", str(title));
            if (icon == null) { f.add("icon", JsonNull.INSTANCE); } else { f.addProperty("icon", icon.name()); }
            f.add("options", strings(options));
            f.addProperty("defaultOption", defaultOption);
            final JsonElement r = await(ask, f);
            return r == ABORTED ? defaultOption : r.getAsInt();
        }

        @Override
        public String showInputDialog(final String message, final String title, final FSkinProp icon,
                                      final String initialInput, final List<String> inputOptions, final boolean isNumeric) {
            final String number = numberAfterOther;
            numberAfterOther = null;
            if (number != null && isNumeric) { return number; }
            final JsonObject f = new JsonObject();
            final PendingAsk ask = open("showInputDialog", f);
            f.addProperty("message", str(message));
            f.addProperty("title", str(title));
            if (icon == null) { f.add("icon", JsonNull.INSTANCE); } else { f.addProperty("icon", icon.name()); }
            f.addProperty("initialInput", str(initialInput));
            f.add("inputOptions", strings(inputOptions));
            f.addProperty("isNumeric", isNumeric);
            final JsonElement r = await(ask, f);
            return r == ABORTED || r.isJsonNull() ? null : r.getAsString();
        }

        @Override
        public boolean confirm(final CardView c, final String question, final boolean defaultIsYes, final List<String> options) {
            final JsonObject f = new JsonObject();
            final PendingAsk ask = open("confirm", f);
            f.add("card", refOrNull(c));
            f.addProperty("question", str(question));
            f.addProperty("defaultIsYes", defaultIsYes);
            f.add("options", strings(options));
            final JsonElement r = await(ask, f);
            return r == ABORTED ? defaultIsYes : r.getAsBoolean();
        }

        /** A choice list as {@code ChoiceOption}s keyed by position; the labels are rendered here. */
        <T> JsonArray choices(final PendingAsk ask, final String prefix, final List<T> items,
                              final FSerializableFunction<T, String> display) {
            final JsonArray a = new JsonArray();
            if (items == null) { return a; }
            for (int i = 0; i < items.size(); i++) {
                final T item = items.get(i);
                final String key = prefix + i;
                ask.byKey.put(key, item);
                if (item instanceof SpellAbilityView sa) { abilities.put(sa.getId(), sa); }
                final JsonObject o = new JsonObject();
                o.addProperty("key", key);
                String label;
                try {
                    label = display != null ? display.apply(item) : String.valueOf(item);
                } catch (final RuntimeException ex) {
                    label = String.valueOf(item);
                }
                o.addProperty("label", str(label));
                o.add("ref", refOrNull(item));
                a.add(o);
            }
            return a;
        }

        @SuppressWarnings("unchecked")
        <T> List<T> byKeys(final PendingAsk ask, final JsonElement keys) {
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
            o.add("card", ref("card", sa.getHostCard().getId()));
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
            final forge.game.player.Player mine = liveSelf(liveGame());
            if (mine == null || !(match.humanOf(mine) instanceof PlayerControllerHuman human)) { return null; }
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
            final PendingAsk ask = open("getChoices", f);
            f.addProperty("message", str(message));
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
            return r == ABORTED ? null : byKeys(ask, r);
        }

        @Override
        public <T> OrderResult<T> order(final String title, final String top, final int remainingObjectsMin,
                                        final int remainingObjectsMax, final List<T> sourceChoices, final List<T> destChoices,
                                        final CardView referenceCard, final boolean sideboardingMode, final boolean showRememberCheckbox) {
            final JsonObject f = new JsonObject();
            final PendingAsk ask = open("order", f);
            f.addProperty("title", str(title));
            f.addProperty("top", str(top));
            f.addProperty("remainingObjectsMin", remainingObjectsMin);
            f.addProperty("remainingObjectsMax", remainingObjectsMax);
            f.add("sourceChoices", choices(ask, "s", sourceChoices, null));
            f.add("destChoices", choices(ask, "d", destChoices, null));
            f.add("referenceCard", refOrNull(referenceCard));
            f.addProperty("sideboardingMode", sideboardingMode);
            f.addProperty("showRememberCheckbox", showRememberCheckbox);
            final JsonObject destination = orderDestination(title, top);
            if (destination != null) { f.add("destination", destination); }
            final JsonElement r = await(ask, f);
            if (r == ABORTED) { return null; }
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
            final JsonObject whose = owner != null && me != null && owner.getId() != me.getId() ? ref("player", owner.getId()) : null;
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
                one.add("card", ref("card", c.getId()));
                one.addProperty("name", c.getName());
                one.add("types", types);
                cards.add(one);
                owners.add(c.getOwner().getId());
            }
            if (cards.isEmpty() || zones.size() != 1) { return null; }
            final JsonObject whose = owners.size() == 1 && owners.iterator().next() != me.getId() ? ref("player", owners.iterator().next()) : null;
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
         * synced to the wire yet. AF403: a wire-timing read of "has the move already reached this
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
            final JsonObject o = line("unsupported");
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
            final PendingAsk ask = open("chooseSingleEntityForEffect", f);
            offer(ask, optionList);
            f.addProperty("title", str(title));
            f.add("optionList", refs(optionList));
            f.add("delayedReveal", delayedReveal(delayedReveal));
            f.addProperty("isOptional", isOptional);
            final JsonElement r = await(ask, f);
            return r == ABORTED ? null : (GameEntityView) lookup(ask, r);
        }

        @Override
        public List<GameEntityView> chooseEntitiesForEffect(final String title, final List<? extends GameEntityView> optionList,
                                                            final int min, final int max, final DelayedReveal delayedReveal) {
            final JsonObject f = new JsonObject();
            final PendingAsk ask = open("chooseEntitiesForEffect", f);
            offer(ask, optionList);
            f.addProperty("title", str(title));
            f.add("optionList", refs(optionList));
            f.addProperty("min", min);
            f.addProperty("max", max);
            f.add("delayedReveal", delayedReveal(delayedReveal));
            final JsonObject dig = digZones(delayedReveal);
            if (dig != null) { f.add("dig", dig); }
            final SpellAbility search = searching;
            final JsonArray rules = search == null ? null : orNull("searchRules", () -> searchRules(search, optionList, max));
            if (rules != null) { f.add("rules", rules); }
            final JsonElement r = await(ask, f);
            if (r == ABORTED) { return null; }
            final List<GameEntityView> out = new ArrayList<>();
            for (final JsonElement e : r.getAsJsonArray()) { out.add((GameEntityView) lookup(ask, e)); }
            return out;
        }

        @Override
        public List<CardView> manipulateCardList(final String title, final Iterable<CardView> cards,
                                                 final Iterable<CardView> manipulable, final boolean toTop,
                                                 final boolean toBottom, final boolean toAnywhere) {
            final JsonObject f = new JsonObject();
            final PendingAsk ask = open("manipulateCardList", f);
            offer(ask, cards);
            f.addProperty("title", str(title));
            f.add("cards", refs(cards));
            f.add("manipulable", refs(manipulable));
            f.addProperty("toTop", toTop);
            f.addProperty("toBottom", toBottom);
            f.addProperty("toAnywhere", toAnywhere);
            final JsonElement r = await(ask, f);
            if (r == ABORTED) { return null; }
            final List<CardView> out = new ArrayList<>();
            for (final JsonElement e : r.getAsJsonArray()) { out.add((CardView) lookup(ask, e)); }
            return out;
        }

        @Override
        public SpellAbilityView getAbilityToPlay(final CardView hostCard, final List<SpellAbilityView> abilities,
                                                 final ITriggerEvent triggerEvent) {
            final JsonObject f = new JsonObject();
            final PendingAsk ask = open("getAbilityToPlay", f);
            offer(ask, abilities);
            f.add("hostCard", ref("card", hostCard.getId()));
            final JsonArray offered = labelledAbilities(abilities);
            faceAbilities(hostCard, offered);
            landFacts(hostCard, abilities, f, offered);
            manaFacts(abilities, offered);
            spellCosts(abilities, offered);
            f.add("abilities", offered);
            withheld(hostCard, abilities, f);
            f.add("triggerEvent", JsonNull.INSTANCE);
            pickedManaMarks = null;
            final JsonElement r = await(ask, f);
            if (r == ABORTED) { return null; }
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
                    final JsonObject r = ref("spellAbility", sa.getId());
                    r.addProperty("label", str(sa.getView().toString()));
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

        /**
         * The mana types the open payment still needs, as letters, the way {@code InputPayMana.activateManaAbility}
         * computes its {@code colorNeeded}: Forge then fills a chosen ability's colour from these without
         * asking (probed: City of Brass, Adarkar Wastes paying {U}). Empty outside a payment, or when only
         * generic mana is left.
         */
        /** The payment {@link #showPromptMessage} last showed, kept until a prompt that is not a payment. */
        private volatile InputPayMana openPayment;

        /** The open payment: the input queue's, or the one last shown while it is unpaid. */
        private InputPayMana payInput() {
            if (myInput() instanceof InputPayMana pay) { return pay; }
            final InputPayMana shown = openPayment;
            return shown != null && !shown.isPaid() ? shown : null;
        }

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
            final PendingAsk ask = open("assignCombatDamage", f);
            offer(ask, blockers);
            offer(ask, Collections.singletonList(attacker));
            f.add("attacker", ref("card", attacker.getId()));
            f.add("blockers", refs(blockers));
            f.addProperty("damage", damage);
            f.add("defender", refOrNull(defender));
            f.addProperty("overrideOrder", overrideOrder);
            f.addProperty("maySkip", maySkip);
            combatFacts(f, attacker, blockers, defender);
            final JsonElement r = await(ask, f);
            if (r == ABORTED) { return null; }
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
            final PendingAsk ask = open("assignGenericAmount", f);
            f.add("effectSource", ref("card", effectSource.getId()));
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
                    key.add("ref", refOf(k));
                    ask.byKey.put(refKey(k), k);
                }
                entry.add("key", key);
                entry.addProperty("amount", e.getValue() == null ? 0 : e.getValue());
                entries.add(entry);
            }
            f.add("target", entries);
            f.addProperty("amount", amount);
            f.addProperty("atLeastOne", atLeastOne);
            f.addProperty("amountLabel", str(amountLabel));
            final JsonElement r = await(ask, f);
            if (r == ABORTED) { return null; }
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
            final forge.game.player.Player mine = liveSelf(liveGame());
            if (mine == null || !(match.humanOf(mine) instanceof PlayerControllerHuman human)) { return false; }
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
            final forge.game.player.Player mine = liveSelf(game);
            final boolean ok = mine != null && match.humanOf(mine) instanceof PlayerControllerHuman human
                    && game.getUndoManager().version() == version && human.rewindLastAction();
            if (!ok && match.seatControllers.get(seat) instanceof SeatController mineNow) { mineNow.refreshUndoState(); }
            final JsonObject o = line("rewind");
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
         * Read from {@code bridge-stdin} those reads raced the seat's thread: {@link #applyDelta} sends Node a
         * frame before Forge's client applies it, and the client registers a frame's new objects only in that
         * apply ({@code NetworkGuiGame.createObjectOnly}), so an act naming a card Node had just been shown
         * found {@code no card} and was rejected; and the tracker is a plain hash table
         * ({@code Tracker.objLookups}) the seat's thread writes while it applies. The stock client never had
         * either: its clicks come from the thread that applies its updates.
         *
         * <p>Acts stay in the order Node sent them (one executor). A concede goes at once: it names nothing,
         * and must reach Forge while the seat's thread is parked on an ask ({@link #await}). A failed act
         * says so as {@code rejected}, as it did from {@code bridge-stdin}.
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
                    rejected(match, raw, e);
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
                        dropped(match, seat, method, -1, "its yield had already ended");
                        return;
                    }
                    madeOn(input, method, -1);
                    c.selectButtonCancel();
                }
                case "concede" -> c.concede();
                case "requestResync" -> c.requestResync();
                case "useMana" -> c.useMana(frame.get("color").getAsByte());
                case "nextGameDecision" -> c.nextGameDecision(NextGameDecision.valueOf(frame.get("decision").getAsString()));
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
                            dropped(match, seat, "selectCard", picked.getId(), "its selection had already closed");
                            return;
                        }
                        match.selectionClicks(seat).add(new Object[] { picked.getId(), selection });
                    }
                    final List<CardView> others = new ArrayList<>();
                    for (final JsonElement e : frame.getAsJsonArray("otherCardViewsToSelect")) { others.add(card(e)); }
                    madeOn(input, method, picked.getId());
                    c.selectCard(picked, others, trigger(frame.get("triggerEvent")));
                }
                case "selectAbility" -> {
                    final int id = frame.getAsJsonObject("ability").get("id").getAsInt();
                    final SpellAbilityView sa = abilities.get(id);
                    if (sa == null) {
                        throw new IllegalArgumentException("spell ability " + id + " was never offered to seat " + seat);
                    }
                    c.selectAbility(sa);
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
            final forge.game.player.Player mine = liveSelf(liveGame());
            if (mine != null && match.humanOf(mine) instanceof PlayerControllerHuman human) {
                human.getYieldController().setPref(FPref.YIELD_SKIP_PHASE_DELAY, String.valueOf(off));
            } else {
                System.err.println("[bridge] setPhaseDelayOff: no live PlayerControllerHuman for seat " + seat + "; pacing exemption NOT applied");
            }
            final JsonObject o = line("pace");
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
            final forge.game.player.Player mine = liveSelf(liveGame());
            if (mine == null || !(match.humanOf(mine) instanceof PlayerControllerHuman human)) {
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

    /**
     * A human seat's Forge player, the stock {@link forge.player.LobbyPlayerHuman} except that the
     * controller it makes for each game is a {@link SeatController}. {@link BridgeGui#hostMatch}
     * puts one in place of every human {@link RegisteredPlayer} Forge's lobby registered, before the
     * match makes its first game, so every game of the match and a mind-slave control alike ask
     * through it.
     */
    /**
     * A die roll as the board draws it ({@code tier-a.ts}'s {@code DieRollSchema}): {@code player}, {@code sides}
     * (null when no die this reads names it), {@code results} in Forge's order, {@code ignored} when the roll
     * dropped some, and {@code source}, the card it came from, when the seat may see it.
     */
    static final class DieRoll {
        /** Rolls a seat may be told of before its {@code message} frame says the first: a handful, never a backlog. */
        static final int KEPT = 8;
        /** Where a template's argument goes, so the template's own words can be read around it. */
        private static final String SLOT = "\u0001";

        private DieRoll() { }

        /**
         * The roll {@code value} tells of, or null when it tells of none. {@code RollDiceEffect} words a roll
         * with {@code lblPlayerRolledResult} (or {@code lblAttractionRollResult}, a d6 to visit Attractions)
         * over the roller and its results, joined {@code ", "}, then {@code lblIgnoredRolls} on a line of its
         * own when it ignored some: the same templates, filled with a marker, give the words around them.
         */
        static JsonObject of(final SpellAbility sa, final forge.game.GameObject relatedTarget, final String value, final forge.game.player.Player viewer) {
            if (!(relatedTarget instanceof forge.game.player.Player roller) || value == null) { return null; }
            final String[] lines = value.split("\r?\n");
            final forge.util.Localizer words = forge.util.Localizer.getInstance();
            boolean attractions = false;
            List<Integer> results = between(lines[0], words.getMessage("lblPlayerRolledResult", roller, SLOT));
            if (results == null) {
                results = between(lines[0], words.getMessage("lblAttractionRollResult", roller, SLOT));
                attractions = true;
            }
            if (results == null || results.isEmpty()) { return null; }
            List<Integer> ignored = null;
            for (int i = 1; i < lines.length && ignored == null; i++) { ignored = between(lines[i], words.getMessage("lblIgnoredRolls", SLOT)); }
            final JsonObject o = new JsonObject();
            o.add("player", ref("player", roller.getId()));
            final Integer sides = attractions ? Integer.valueOf(6) : sides(sa);
            if (sides == null) { o.add("sides", com.google.gson.JsonNull.INSTANCE); } else { o.addProperty("sides", sides); }
            o.add("results", ints(results));
            if (ignored != null && !ignored.isEmpty()) { o.add("ignored", ints(ignored)); }
            final forge.game.card.Card host = sa == null ? null : sa.getHostCard();
            final boolean shown = host != null && !host.isFaceDown() && host.getView().canBeShownTo(viewer.getView());
            o.add("source", shown ? ref("card", host.getId()) : com.google.gson.JsonNull.INSTANCE);
            return o;
        }

        /**
         * The die's sides as Forge rolls it: a {@code RollDice} ability's {@code Sides} ({@code RollDiceEffect.resolve},
         * 6 when it names none), or a cost's {@code CostRollDice} ({@code payAsDecided}). Null for anything else.
         */
        static Integer sides(final SpellAbility sa) {
            if (sa == null) { return null; }
            if (sa.getApi() == ApiType.RollDice) { return AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParamOrDefault("Sides", "6"), sa); }
            if (sa.getPayCosts() == null) { return null; }
            for (final forge.game.cost.CostPart part : sa.getPayCosts().getCostParts()) {
                if (part instanceof forge.game.cost.CostRollDice die) { return Integer.valueOf(die.getType()); }
            }
            return null;
        }

        /** The comma-joined numbers {@code line} holds where {@code template} holds {@link #SLOT}, or null when the words around it differ. */
        static List<Integer> between(final String line, final String template) {
            final int at = template.indexOf(SLOT);
            if (at < 0) { return null; }
            final String before = template.substring(0, at);
            final String after = template.substring(at + SLOT.length());
            if (!line.startsWith(before) || !line.endsWith(after) || line.length() < before.length() + after.length()) { return null; }
            final List<Integer> out = new ArrayList<>();
            for (final String n : line.substring(before.length(), line.length() - after.length()).split(",")) {
                try { out.add(Integer.valueOf(n.trim())); } catch (final NumberFormatException e) { return null; }
            }
            return out;
        }

        private static JsonArray ints(final List<Integer> values) {
            final JsonArray a = new JsonArray();
            for (final Integer v : values) { a.add(v); }
            return a;
        }
    }

    /**
     * A coin flip as the board draws it ({@code tier-a.ts}'s {@code CoinFlipSchema}): {@code player}, the face it
     * came up ({@code heads}, {@code tails}, or null when the call it was judged against is unknown), {@code won}
     * (null when nobody called it), and {@code source}, the card it came from, when the seat may see it.
     */
    static final class CoinFlip {
        private CoinFlip() { }

        /**
         * The flip {@code value} tells of, or null when it tells of none. {@code FlipCoinEffect.flipCoin} tells a
         * flip nobody called as its face ({@code lblHeads}/{@code lblTails}) and a called one as its outcome
         * ({@code lblWin}/{@code lblLose}); a called flip's face is the call when won and the other when lost.
         */
        static JsonObject of(final SpellAbility sa, final forge.game.GameObject relatedTarget, final String value, final forge.game.player.Player viewer, final Map<Integer, int[]> calls) {
            if (sa == null || sa.getApi() != ApiType.FlipCoin || !(relatedTarget instanceof forge.game.player.Player flipper) || value == null) { return null; }
            final forge.util.Localizer words = forge.util.Localizer.getInstance();
            Boolean heads = null;
            Boolean won = null;
            if (value.equals(words.getMessage("lblHeads"))) { heads = Boolean.TRUE; }
            else if (value.equals(words.getMessage("lblTails"))) { heads = Boolean.FALSE; }
            else if (value.equals(words.getMessage("lblWin"))) { won = Boolean.TRUE; }
            else if (value.equals(words.getMessage("lblLose"))) { won = Boolean.FALSE; }
            else { return null; }
            if (won != null) {
                final int[] call = calls.get(flipper.getId());
                if (call != null && call[1] == flipper.getNumFlipsThisTurn()) { heads = (call[0] == 1) == won; }
            }
            final JsonObject o = new JsonObject();
            o.add("player", ref("player", flipper.getId()));
            if (heads == null) { o.add("outcome", com.google.gson.JsonNull.INSTANCE); } else { o.addProperty("outcome", heads ? "heads" : "tails"); }
            if (won == null) { o.add("won", com.google.gson.JsonNull.INSTANCE); } else { o.addProperty("won", won); }
            final forge.game.card.Card host = sa.getHostCard();
            final boolean shown = host != null && !host.isFaceDown() && host.getView().canBeShownTo(viewer.getView());
            o.add("source", shown ? ref("card", host.getId()) : com.google.gson.JsonNull.INSTANCE);
            return o;
        }
    }

    static final class SeatPlayer extends forge.player.LobbyPlayerHuman {
        /** This seat's match and index, so {@link SeatController} can echo an applied act (see its own doc). */
        final MatchContext match;
        final int seat;

        SeatPlayer(final LobbyPlayer stock, final MatchContext match, final int seat) {
            super(stock.getName(), stock.getAvatarIndex(), stock.getSleeveIndex());
            setAvatarCardImageKey(stock.getAvatarCardImageKey());
            setSleeveArtKey(stock.getSleeveArtKey());
            setSleeveArtOffset(stock.getSleeveArtOffset());
            this.match = match;
            this.seat = seat;
        }

        @Override
        public forge.game.player.Player createIngamePlayer(final Game game, final int id) {
            // LobbyPlayerHuman.createIngamePlayer with this controller: a player takes one first controller only.
            final forge.game.player.Player player = new forge.game.player.Player(forge.util.GuiDisplayUtil.personalizeHuman(getName()), game, id);
            player.setFirstController(new SeatController(game, player, this));
            return player;
        }

        @Override
        public forge.game.player.PlayerController createMindSlaveController(final forge.game.player.Player master, final forge.game.player.Player slave) {
            return new SeatController(slave, this, (PlayerControllerHuman) master.getController());
        }
    }

    /**
     * Forge's human controller, with the questions it asks one card at a time asked once.
     *
     * <p>Delve: {@code PlayerControllerHuman.chooseCardsToDelve} asks "Delve how many cards?"
     * ({@code getGui().one} over {@code 0..min(generic, graveyard)}), then "Exile which card (i/N)?"
     * once per card ({@code getGui().oneOrNone} over what is left of the graveyard). Here it is one
     * pick of up to that many graveyard cards: how many are picked is how many are delved, and none
     * picked is no delve, as Forge's cancel was.
     */
    static final class SeatController extends PlayerControllerHuman {
        private final MatchContext match;
        private final int seat;

        SeatController(final Game game, final forge.game.player.Player player, final LobbyPlayer lobbyPlayer) {
            super(game, player, lobbyPlayer);
            final SeatPlayer sp = (SeatPlayer) lobbyPlayer;
            match = sp.match;
            seat = sp.seat;
            match.seatControllers.put(seat, this);
            getInputQueue().addObserver((o, arg) -> emitInputState());
        }

        SeatController(final forge.game.player.Player slave, final LobbyPlayer lobbyPlayer, final PlayerControllerHuman owner) {
            super(slave, lobbyPlayer, owner);
            final SeatPlayer sp = (SeatPlayer) lobbyPlayer;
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
                final JsonObject o = line("pace-read");
                o.addProperty("seat", seat);
                o.addProperty("skipPhaseDelay", skip);
                o.addProperty("turn", ph.getTurn());
                o.addProperty("phase", String.valueOf(ph.getPhase()));
                emit(match.matchId, o);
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
            final JsonObject o = line("input");
            o.addProperty("seat", seat);
            o.addProperty("open", open);
            if (open) { o.addProperty("input", actual.getClass().getSimpleName()); }
            emit(match.matchId, o);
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
            final JsonObject o = line("undo");
            o.addProperty("seat", seat);
            o.addProperty("can", can);
            o.addProperty("version", version);
            o.addProperty("bytes", game.getUndoManager().retainedBytes());
            emit(match.matchId, o);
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
         * ({@link SeatGui#message}) as its {@code roll} ({@link DieRoll}) or its {@code flip} ({@link CoinFlip}).
         */
        @Override
        public void notifyOfValue(final SpellAbility sa, final forge.game.GameObject relatedTarget, final String value) {
            final SeatGui gui = match.seatGuis.get(seat);
            final boolean messaged = sa == null || !sa.isManaAbility() && (sa.getHostCard() == null || !getGui().isLibgdxPort());
            if (gui != null && messaged) {
                final JsonObject roll = orNull("roll", () -> DieRoll.of(sa, relatedTarget, value, getPlayer()));
                final JsonObject flip = roll != null ? null : orNull("flip", () -> CoinFlip.of(sa, relatedTarget, value, getPlayer(), match.coinCalls));
                if (roll != null || flip != null) {
                    final String said = forge.util.MessageUtil.formatNotificationMessage(sa, getPlayer(), relatedTarget, value);
                    gui.told.addLast(new Object[] { said, roll != null ? "roll" : "flip", roll != null ? roll : flip });
                    while (gui.told.size() > DieRoll.KEPT) { gui.told.pollFirst(); }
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
         * ({@code chooseEntitiesForEffect}); the seat's {@link SeatGui} holds it for the length of the call,
         * so the ask can carry the rules the chosen set must meet ({@link SeatGui#searchRules}). Forge's
         * search ({@code chooseCardsForZoneChange}) reaches the GUI through this method too.
         */
        @Override
        public <T extends forge.game.GameEntity> List<T> chooseEntitiesForEffect(final forge.util.collect.FCollectionView<T> optionList,
                final int min, final int max, final DelayedReveal delayedReveal, final SpellAbility sa, final String title,
                final forge.game.player.Player targetedPlayer, final Map<String, Object> params) {
            final SeatGui gui = match.seatGuis.get(seat);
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

        /** The input open on this seat now, or null: what its frames are tagged with ({@link SeatGui#frame}). */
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
                    dropped(match, seat, method, id, "made on an input Forge has moved past");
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
         * {@code unaffordable} on that input's {@code setWeaklySelectable} ({@link SeatGui#unaffordable}).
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
            if ("slow-scan".equals(FAULT) && shown != null) {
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
                final JsonObject o = line("scan-overtaken");
                o.addProperty("seat", seat);
                o.addProperty("input", shown.getClass().getSimpleName());
                emit(match.matchId, o);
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
            final java.util.List<forge.game.card.Card> couldAttack = SeatGui.couldAttackBeforeAttacks(me.getGame(), me);
            if (couldAttack.isEmpty()) { return java.util.Set.of(); }
            final java.util.Set<Integer> out = new java.util.HashSet<>();
            try {
                for (final forge.game.card.Card c : me.getCardsIn(ZoneType.Hand).threadSafeIterable()) {
                    for (final SpellAbility sa : c.getAllPossibleAbilities(me, true)) {
                        if (!sa.isManaAbility() && SeatGui.tapsOneOf(sa, couldAttack)) { out.add(c.getId()); break; }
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
            final JsonObject o = line("applied");
            o.addProperty("seat", seat);
            o.addProperty("seq", match.appliedSeq.incrementAndGet());
            o.addProperty("input", input);
            o.add("act", act);
            emit(match.matchId, o);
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
                if ("act-throw".equals(FAULT) && "selectButtonOk".equals(method)) {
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
                a.add("player", ref("player", playerView.getId()));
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
                dropped(match, seat, "selectCard", cardView.getId(), "its selection had closed before Forge reached it");
                return false;
            }
            final JsonObject a = act("selectCard");
            a.add("card", ref("card", cardView.getId()));
            final JsonArray others = new JsonArray();
            if (otherCardViewsToSelect != null) {
                for (final CardView c : otherCardViewsToSelect) { others.add(ref("card", c.getId())); }
            }
            a.add("otherCardViewsToSelect", others);
            a.add("triggerEvent", triggerEventJson(triggerEvent));
            applied(before, a);
            return super.selectCard(cardView, otherCardViewsToSelect, triggerEvent);
        }

        @Override
        public void selectAbility(final SpellAbilityView sa) {
            acting("selectAbility", () -> {
                final Object before = liveInput();
                final JsonObject a = act("selectAbility");
                a.add("ability", ref("spellAbility", sa.getId()));
                applied(before, a);
                super.selectAbility(sa);
            });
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
     * thread ({@link SeatGui#ui}) and everything else still goes to the real EDT. A
     * client's calls are recognised by the thread they come from: each
     * {@code FGameClient} has its own {@code NioEventLoopGroup}
     * ({@code FGameClient.java:62}), so a client's channel reads — protocol calls and
     * lobby updates alike — always arrive on the one thread {@link #CLIENT_THREADS}
     * recorded from its first lobby update. Order within a seat is kept (one thread),
     * and seats no longer wait on each other or on the server.
     *
     * <p>The dialog overrides answer a dialog Forge might open on the SERVER side with no
     * one to see it; the values match
     * {@code forge-gui-desktop/src/test/java/forge/net/HeadlessGuiDesktop.java}, whose
     * comments say why each one is safe. Seats never reach these — their dialogs go
     * through {@link SeatGui}.
     */
    static final class BridgeGui extends GuiDesktop {
        static SeatGui seatUiOf(final Thread t) {
            for (final MatchContext m : MATCHES.values()) {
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
            final SeatGui client = CLIENT_THREADS.get(Thread.currentThread());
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
            final SeatGui client = CLIENT_THREADS.get(Thread.currentThread());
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
                 * <p>Each human seat's player becomes a {@link SeatPlayer} here, before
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
                        if (rp.getPlayer() instanceof forge.player.LobbyPlayerHuman stock && !(stock instanceof SeatPlayer)) {
                            rp.setPlayer(new SeatPlayer(stock, m, i));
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
                GAME_THREADS.remove(Thread.currentThread(), m);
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
                GAME_THREADS.put(Thread.currentThread(), m);
                if (AI_TIMEOUT_SEC >= 0) {
                    hm.getGame().AI_TIMEOUT = AI_TIMEOUT_SEC;
                }
                // HostedMatch.startGame set these from the JVM's preferences and GuiBase.isMobile; the
                // match's own setting wins.
                hm.getGame().AI_FLAT_MONTE_CARLO = !"off".equals(m.aiFlatMc);
                hm.getGame().AI_FLAT_MONTE_CARLO_MAX = "max".equals(m.aiFlatMc);
                hm.getGame().AI_FLAT_MONTE_CARLO_LITE = "lite".equals(m.aiFlatMc);
                // Undo (docs/planning/undo-plan.md): the host decides it per game, not the JVM's preference.
                hm.getGame().getUndoManager().setHostMode(forge.game.undo.UndoManager.Mode.FREE);
                hm.getGame().getUndoManager().setRetainedBudget(UNDO_BUDGET_BYTES);
                if ("game-throw".equals(FAULT)) {
                    throw new Error("cardtable.fault=game-throw: a test-only failure on the game thread");
                }
                hm.getGame().subscribeToEvents(new CombatSync(hm.getGame()));
                hm.getGame().subscribeToEvents(new TurnSnapshot(hm.getGame(), m));
                hm.getGame().subscribeToEvents(m.effects.reset());
                KeywordGrants.of(hm.getGame());
                hm.getGame().subscribeToEvents(new Impersonation(m));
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
         * ({@link SeatGui#effectsSince}), so it rides the frame that shows the result. A bounded window:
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
                final MatchRandom random = match.random;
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
                final JsonObject o = line("snapshot");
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
                match.emit(line("rewound"));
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
                final JsonObject o = line("log");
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
                final JsonObject o = line("log-truncated");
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
         * as {@code modes} ({@link SeatGui#modesOf}), and the server asks the seat once,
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
         * arrives with the scenario's cards dropped ({@link #refs} skips the nulls) —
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

    // ==================================================================== main

    /** Where every match's Forge server listens and its seats connect: nothing off this machine reaches it. */
    static final InetAddress LOOPBACK = InetAddress.getLoopbackAddress();

    static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0, 0, LOOPBACK)) {
            return s.getLocalPort();
        }
    }

    /** Stdin, shared: a spare reads its {@code start} line from it, then {@link #readCommands} the rest. */
    static final BufferedReader IN = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));

    /**
     * Three ways in. {@code PlayBridge <config.json>} is a cold start: read the match, boot
     * Forge, play. {@code PlayBridge --spare <spareId>} is the warm spare
     * ({@code host.ts}): boot Forge and its server with no match, say {@code warm}, then
     * block on stdin for ONE {@code start} line carrying the same config object the file
     * would have held. Everything {@link #bootModel} and {@link #bootServer} do is independent
     * of the match, so a spare and a cold start run the same code in a different order.
     *
     * <p>Until {@code start} the spare's lines carry {@code spareId} as their
     * {@code match}; from then on, the match's id. The {@code start} command itself is
     * addressed to {@code spareId} and names the match in its config.
     *
     * <p>{@code PlayBridge --host <hostId>} ({@link #hostMode}) boots Forge's model alone, says
     * {@code warm}, and then takes any number of {@code start} lines addressed to {@code hostId},
     * each starting one more match on a Forge server of its own. Every match's lines carry its
     * own id, its commands are routed by it, and its {@code stop} ends it alone, answered by a
     * {@code stopped} line. A {@code stop} addressed to {@code hostId}, or stdin closing, ends
     * the JVM.
     */
    public static void main(final String[] args) throws Exception {
        protocol = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
        System.setOut(new CutoffWatch(System.err));
        installUncaught();
        startAlive();
        if (args.length == 2 && "--host".equals(args[0])) {
            hostMode = true;
            processId = args[1];
            final long bootStart = System.currentTimeMillis();
            bootModel();
            final JsonObject warm = line("warm");
            warm.addProperty("bootMs", System.currentTimeMillis() - bootStart);
            emit(processId, warm);
            readCommands();
            // Stdin closed: the Node side is gone, and matches nobody can reach are not worth a JVM.
            Runtime.getRuntime().halt(0);
            return;
        }
        final MatchContext match;
        final Booted booted;
        final long startAt;
        if (args.length == 2 && "--spare".equals(args[0])) {
            processId = args[1];
            final long bootStart = System.currentTimeMillis();
            bootModel();
            booted = bootServerOrExit();
            final JsonObject warm = line("warm");
            warm.addProperty("bootMs", System.currentTimeMillis() - bootStart);
            emit(processId, warm);
            final String first = IN.readLine();
            if (first == null) {
                // Node went away before this spare was needed. Nothing to clean up but Netty.
                Runtime.getRuntime().halt(0);
            }
            final JsonObject cmd = JsonParser.parseString(first).getAsJsonObject();
            if (!cmd.has("match") || !processId.equals(cmd.get("match").getAsString())) {
                fatal(processId, "the spare's first command is not addressed to spare " + processId, null);
            }
            final String t = cmd.get("t").getAsString();
            if ("stop".equals(t)) {
                Runtime.getRuntime().halt(0);
            }
            if (!"start".equals(t)) {
                fatal(processId, "a spare's first command is start or stop, got " + t, null);
            }
            startAt = System.currentTimeMillis();
            match = new MatchContext(cmd.getAsJsonObject("config"));
        } else if (args.length == 1) {
            match = readConfig(Path.of(args[0]));
            processId = match.matchId;
            startAt = System.currentTimeMillis();
            bootModel();
            booted = bootServerOrExit();
        } else {
            fatal(processId, "usage: PlayBridge <config.json> | PlayBridge --spare <spareId> | PlayBridge --host <hostId>", null);
            return;
        }
        processId = match.matchId;
        if (match.refusal() != null) {
            fatal(processId, match.refusal(), null);
        }
        MATCHES.put(match.matchId, match);
        startMatch(match, () -> booted, startAt);
        // Netty's event loops are non-daemon in places; do not wait for them.
        Runtime.getRuntime().halt(0);
    }

    /**
     * {@link #hostMode}'s {@code start}: one more match, on a thread and a Forge server of its own.
     * The thread is not a {@code Game…} one ({@code ThreadUtil.isGameThread} goes by name), so
     * Forge runs this match's game on its own {@code Game-N} pool, as for a one-match JVM.
     */
    static void startHosted(final JsonObject config) {
        final MatchContext match = new MatchContext(config);
        if (match.refusal() != null) {
            throw new IllegalArgumentException(match.refusal());
        }
        if (MATCHES.putIfAbsent(match.matchId, match) != null) {
            throw new IllegalArgumentException("match " + match.matchId + " is already hosted here");
        }
        final long startAt = System.currentTimeMillis();
        final Thread t = new Thread(() -> {
            try {
                if (match.headlessBestOf > 0) {
                    playHeadless(match, startAt);
                } else {
                    startMatch(match, PlayBridge::bootServer, startAt);
                }
            } finally {
                MATCHES.remove(match.matchId);
                GAME_THREADS.values().removeIf(owner -> owner == match);
                match.emit(line("stopped"));
            }
        }, "bridge-match-" + match.matchId);
        t.setDaemon(true);
        t.start();
    }

    /**
     * A bot game ({@link MatchContext#headlessBestOf}): two Forge AIs play a best-of-N on Forge's own
     * {@code Match}, the way {@code SimulateMatch.simulate} does ({@code forge-gui-desktop/.../view/
     * SimulateMatch.java}: {@code new Match(rules, players, …)}, then {@code createGame},
     * {@code setNoGUIUser} and {@code startGame} per game until {@code isMatchOver}). Nothing of
     * {@code SimulateMatch} itself is called: it prints its log to stdout, which is this bridge's
     * protocol.
     *
     * <p>Says {@code ready}, then one {@code gameover} per game (its {@code seat}, {@code null} for a
     * draw, and its {@code ms}), and {@link #startHosted} says {@code stopped} once it returns. A game
     * still going after {@code gameS} seconds is drawn, as Forge's sim clock draws one
     * ({@code GameRules.getSimTimeout}); a {@code stop} draws the game in play and plays no more.
     */
    static void playHeadless(final MatchContext match, final long startAt) {
        try {
            final List<RegisteredPlayer> players = new ArrayList<>();
            final JsonArray seatInfo = new JsonArray();
            for (int i = 0; i < match.seats.size(); i++) {
                final SeatConfig seat = match.seats.get(i);
                final Deck deck = seat.deck() == null ? randomPrecon(new Random()) : parseDeck(seat.deck());
                final RegisteredPlayer rp = new RegisteredPlayer(deck);
                rp.setPlayer(GamePlayerUtil.createAiPlayer(seat.name(), i));
                if (match.startingLife != null) { rp.setStartingLife(match.startingLife); }
                players.add(rp);
                final JsonObject s = new JsonObject();
                s.addProperty("seat", i);
                s.addProperty("ai", true);
                s.addProperty("deck", deck.getName());
                final JsonArray removed = new JsonArray();
                for (final String name : unsupportedIn(deck)) { removed.add(name); }
                s.add("removed", removed);
                seatInfo.add(s);
            }
            final GameRules rules = new GameRules(GameType.Constructed);
            rules.setAppliedVariants(EnumSet.of(GameType.Constructed));
            rules.setGamesPerMatch(match.headlessBestOf);
            final forge.game.Match forgeMatch = new forge.game.Match(rules, players, "Bot game");

            final JsonObject ready = line("ready");
            ready.addProperty("forgePort", 0);
            final long now = System.currentTimeMillis();
            ready.addProperty("bootMs", now - java.lang.management.ManagementFactory.getRuntimeMXBean().getStartTime());
            ready.addProperty("startMs", now - startAt);
            ready.add("seats", seatInfo);
            match.emit(ready);

            final ExecutorService games = Executors.newSingleThreadExecutor(r -> new Thread(r, "bot-game-" + match.matchId));
            try {
                for (int n = 0; n < match.headlessBestOf && !forgeMatch.isMatchOver() && match.stop.getCount() > 0; n++) {
                    final Game game = forgeMatch.createGame();
                    game.setNoGUIUser();
                    match.headlessGame = game;
                    final long began = System.currentTimeMillis();
                    final java.util.concurrent.Future<?> played = games.submit(() -> forgeMatch.startGame(game));
                    try {
                        played.get(match.headlessGameS, TimeUnit.SECONDS);
                    } catch (final java.util.concurrent.TimeoutException e) {
                        // Forge's own sim clock: a game too long is a draw (SimulateMatch.simulateSingleMatch).
                        game.setGameOver(GameEndReason.Draw);
                        try { played.get(30, TimeUnit.SECONDS); } catch (final java.util.concurrent.TimeoutException stuck) { played.cancel(true); }
                    } catch (final java.util.concurrent.ExecutionException e) {
                        match.fail("a bot game's game failed", e.getCause());
                        return;
                    } finally {
                        match.headlessGame = null;
                    }
                    if (match.stop.getCount() == 0) { return; }
                    final JsonObject over = line("gameover");
                    final var outcome = game.getOutcome();
                    final LobbyPlayer winner = outcome == null || outcome.isDraw() ? null : outcome.getWinningLobbyPlayer();
                    Integer seat = null;
                    for (int i = 0; i < players.size(); i++) {
                        if (winner != null && players.get(i).getPlayer().equals(winner)) { seat = i; }
                    }
                    over.addProperty("winner", winner == null ? null : winner.getName());
                    over.addProperty("seat", seat);
                    over.addProperty("ms", System.currentTimeMillis() - began);
                    match.emit(over);
                }
            } finally {
                games.shutdownNow();
            }
        } catch (final Exception | StackOverflowError e) {
            match.fail("a bot game failed", e);
        }
    }

    /** {@link #bootServer} for a one-match JVM, which cannot go on without it. */
    static Booted bootServerOrExit() {
        try {
            return bootServer();
        } catch (final IOException e) {
            fatal(processId, e.getMessage(), null);
            return null;
        }
    }

    /** A match's Forge server on its port, with an empty lobby, admitting only clients that log in with {@code credential}. */
    record Booted(int port, FServerManager server, ServerGameLobby lobby, String credential) { }

    /** Everything that is the JVM's, not a match's: Forge's model and preferences, and the GUI hooks. */
    static void bootModel() {
        GuiBase.setInterface(new BridgeGui());
        FModel.initialize(null, prefs -> {
            prefs.setPref(FPref.LOAD_CARD_SCRIPTS_LAZILY, false);
            prefs.setPref(FPref.UI_LANGUAGE, "en-US");
            // Limited decks are 40 cards; constructed legality is not ours to enforce here.
            prefs.setPref(FPref.ENFORCE_DECK_LEGALITY, false);
            // Forge's priority-time "what can I actually click" scan. It defaults to
            // "false" (ForgePreferences.java:100), and while it is false
            // PlayerControllerHuman.pushActionableCards sends clearWeaklySelectable and
            // nothing else (:1551-1558) — so the browser would have no answer outside a
            // selection and would go back to inventing one. UI_SHOW_AUTOTAP_PREVIEW is
            // deliberately left off: it only raises a card's WEIGHT inside the same set
            // (:1580-1589), and our board reads the set, not the weights.
            prefs.setPref(FPref.UI_SHOW_ACTIONABLE_HIGHLIGHTS, true);
            prefs.setPref(FPref.YIELD_AVAILABLE_ACTIONS_BUDGET_MS, String.valueOf(SCAN_BUDGET_MS));
            // Off for any game this JVM does not host itself; a hosted game's undo is set per game in the
            // start-game hook (UndoManager.setHostMode), where the bridge also gives it its share of the heap.
            prefs.setPref(FPref.UI_UNDO_MODE, ForgeConstants.UNDO_MODE_OFF);
            // Forge's Flat Monte Carlo AI is set per match (MatchContext.aiFlatMc, applied in the start-game
            // hook). The JVM-wide preference stays off: Forge also reads it to keep AI-only cards in the decks
            // it generates for the AI, and every deck here is one a seat brought.
            prefs.setPref(FPref.MATCH_AI_FLAT_MONTE_CARLO, false);
            return null;
        });
        if (StaticData.instance() == null) {
            fatal(processId, "Forge did not initialise (no StaticData) — is res/ in the working directory?", null);
        }
        FModel.getPreferences().setPref(FPref.ENFORCE_DECK_LEGALITY, false);
        // Belt and braces: FModel.initialize only runs its lambda on a FIRST init, and
        // YieldController.getStringPref falls back to FModel for any pref a client did
        // not override (YieldController.java:90-96).
        FModel.getPreferences().setPref(FPref.UI_SHOW_ACTIONABLE_HIGHLIGHTS, true);
        FModel.getPreferences().setPref(FPref.YIELD_AVAILABLE_ACTIONS_BUDGET_MS, String.valueOf(SCAN_BUDGET_MS));
        // UPnP ASK opens a modal dialog inside startServer (docs/spikes/forge-server.md).
        FModel.getNetPreferences().setPref(ForgeNetPreferences.FNetPref.UPnP, "NEVER");
        // AFK auto-pass would have Forge act for a human who is thinking. The Node side
        // owns the timeout on every ask; see README.md.
        FModel.getNetPreferences().setPref(ForgeNetPreferences.FNetPref.NET_AFK_TIMEOUT, "0");
        RemoteClientGuiGame.useDeltaSync = true;
        // A spell target on the stack is asked as a choice (TargetSelection.chooseCardFromStack), the
        // ask the browser answers; Forge's own clients pick it from their stack view instead.
        forge.gamemodes.net.ProtocolGuiGame.pickStackTargets = false;
    }

    /**
     * A Forge server of the match's own, on a free loopback port: not
     * {@code FServerManager.getInstance()}, the one process-wide default, so a JVM can run one
     * per match. It listens on loopback alone, and admits only a client that logs in with the
     * match's own random credential, which only this match's seat clients are given: anything
     * else on this machine that opens the port is closed unheard, and never holds a slot.
     */
    static Booted bootServer() throws IOException {
        final int port = freePort();
        final byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        final String credential = HexFormat.of().formatHex(secret);
        final FServerManager server = new FServerManager();
        server.requireCredential(credential);
        server.startServer(port, LOOPBACK);
        if (!server.isHosting()) {
            throw new IOException("Forge's server did not start on 127.0.0.1:" + port);
        }
        final ServerGameLobby lobby = new ServerGameLobby(server);
        server.setLobby(lobby);
        lobby.setListener(new IUpdateable() {
            @Override public void update(final boolean fullUpdate) { server.updateLobbyState(); }
            @Override public void update(final int slot, final LobbySlotType type) { }
        });
        return new Booted(port, server, lobby, credential);
    }

    /**
     * A match's own random: {@code java.util.Random}'s generator, draw for draw (the same seed deals the same
     * game it always did), with its state readable and settable, which {@code Random} keeps private. A turn's
     * snapshot carries that state ({@link TurnSnapshot}), so a restarted turn shuffles and rolls exactly as the
     * turn it replaces did.
     */
    static final class MatchRandom extends Random {
        private static final long serialVersionUID = 1L;
        private static final long MULTIPLIER = 0x5DEECE66DL;
        private static final long ADDEND = 0xBL;
        private static final long MASK = (1L << 48) - 1;
        private long state;

        MatchRandom(final long seed) {
            super(seed);   // Random's constructor calls the setSeed below for a subclass
        }

        @Override public synchronized void setSeed(final long seed) {
            state = (seed ^ MULTIPLIER) & MASK;
        }

        @Override protected synchronized int next(final int bits) {
            state = (state * MULTIPLIER + ADDEND) & MASK;
            return (int) (state >>> (48 - bits));
        }

        /** The generator's 48-bit state: {@link #restore} with it and every later draw repeats. */
        synchronized long state() { return state; }

        synchronized void restore(final long s) { state = s & MASK; }
    }

    /**
     * Wave 71 §E. Names the seat Forge's coin toss hands the choice to, without
     * touching {@code forge/}.
     *
     * <p><b>What the toss actually is.</b> {@code GameAction.determineFirstTurnPlayer}
     * (only reached because every game we host is the first game of a fresh
     * {@code Match}: {@code isFirstGame = lastGameOutcome == null}) does
     * {@code goesFirst = Aggregates.random(game.getPlayers())}, then asks THAT
     * player's controller {@code chooseStartingPlayer}. {@code game.getPlayers()} is
     * a two-element {@code List<Player>} in seat order (seats connect in order in
     * {@link #play}, and {@code GameLobby.startGame}/{@code Game}'s constructor
     * never reorder them), and {@code Aggregates.random(List)} is exactly
     * {@code list.get(MyRandom.getRandom().nextInt(list.size()))}
     * ({@code forge/forge-core/src/main/java/forge/util/Aggregates.java:131-140}). So
     * forcing that one {@code nextInt(2)} call to return {@link MatchContext#chooser} makes
     * {@code goesFirst} the named seat — exactly the seat asked play-or-draw, and so
     * the seat {@code match.ts}'s {@code noteCoinToss} records as {@code coinToss.winner}.
     *
     * <p><b>Why "the first {@code nextInt(2)} call from {@code Aggregates.random}"
     * is unambiguous.</b> A plain {@code nextInt(2)} is not: {@code Collections.shuffle}
     * calls it too, as the last swap of ANY shuffle of 2+ elements (the Fisher-Yates
     * loop's {@code i} reaches 2 before it reaches 1) — and both library shuffles run
     * before the toss, in {@code Match.prepareAllZones}, ahead of
     * {@code GameAction.startGame}. Gating on the caller being
     * {@code forge.util.Aggregates.random} (checked by walking the stack, since
     * {@code forge/} gives us no other seam) excludes those. Consuming the rig only
     * ONCE then matters for the opposite reason: {@code Aggregates.random} also backs
     * random-target card effects during real play (e.g. "target a random player"),
     * which must roll honestly — {@code consumed} stops the rig from reaching them.
     * Ante and "Power Play" are the only other callers {@code determineFirstTurnPlayer}
     * itself has ahead of the toss, and neither applies to a pod or constructed 1v1.
     *
     * <p>Every other {@code Random} method some other caller of {@code MyRandom.getRandom()}
     * might use is delegated to {@code real} untouched, so a seeded run
     * ({@code seed.jvm.test.ts}) stays exactly as reproducible as before this wave.
     */
    static final class RiggedCoinToss extends Random {
        private static final long serialVersionUID = 1L;
        private final Random real;
        private final int chooser;
        private final AtomicBoolean consumed = new AtomicBoolean(false);

        RiggedCoinToss(final Random real, final int chooser) {
            this.real = real;
            this.chooser = chooser;
        }

        private static boolean fromAggregatesRandom() {
            for (final StackTraceElement f : Thread.currentThread().getStackTrace()) {
                if ("forge.util.Aggregates".equals(f.getClassName()) && "random".equals(f.getMethodName())) {
                    return true;
                }
            }
            return false;
        }

        @Override public int nextInt(final int bound) {
            // Order matters: a shuffle's own nextInt(2) (its last swap) must NOT consume
            // this, or the real toss right after it would go unrigged. Only a hit on
            // BOTH the bound and the caller spends it.
            if (bound == 2 && !consumed.get() && fromAggregatesRandom() && consumed.compareAndSet(false, true)) {
                return chooser;
            }
            return real.nextInt(bound);
        }

        @Override public int nextInt() { return real.nextInt(); }
        @Override public long nextLong() { return real.nextLong(); }
        @Override public boolean nextBoolean() { return real.nextBoolean(); }
        @Override public double nextDouble() { return real.nextDouble(); }
        @Override public float nextFloat() { return real.nextFloat(); }
        @Override public double nextGaussian() { return real.nextGaussian(); }
        @Override public void nextBytes(final byte[] bytes) { real.nextBytes(bytes); }
    }

    /**
     * The match: decks, seats, clients, go, and then park until it is stopped. {@code startAt}
     * is when the match was handed to this JVM (the config file read, or the {@code start}); the
     * {@code ready} line's {@code startMs} is measured from it, and its {@code bootMs}
     * from the JVM's own start — which for a spare includes however long it sat idle.
     *
     * <p>Runs on the match's own thread (the JVM's main one, or {@link #startHosted}'s). Anything
     * thrown on it, an {@code Error} included, fails the match through {@link MatchContext#fail}
     * before its seats are closed, so the match reads as {@code fatal}, never as a clean stop.
     */
    static void startMatch(final MatchContext match, final Callable<Booted> boot, final long startAt) {
        final List<FGameClient> clients = match.clients;
        Booted booted = null;
        try {
            booted = boot.call();
            play(match, booted, startAt, clients);
            match.stop.await();
            if (hostMode) {
                endGame(match);
            }
        } catch (final MatchFailed e) {
            System.err.println("[bridge] match " + match.matchId + " failed: " + e.getMessage());
        } catch (final Throwable e) {
            match.fail("the match failed", e);
        } finally {
            for (final FGameClient c : clients) {
                try { c.close(); } catch (final RuntimeException e) { e.printStackTrace(System.err); }
            }
            if (booted != null) {
                try { booted.server().stopServer(); } catch (final RuntimeException e) { e.printStackTrace(System.err); }
            }
            // A one-match JVM exits next; a host goes on, without this match's threads.
            if (hostMode) {
                for (final SeatGui g : match.seatGuis.values()) {
                    CLIENT_THREADS.values().removeIf(s -> s == g);
                    g.ui.shutdownNow();
                }
            }
        }
    }

    static void play(final MatchContext match, final Booted booted, final long startAt, final List<FGameClient> clients) throws Exception {
        final List<SeatConfig> seats = match.seats;
        final int port = booted.port();
        final ServerGameLobby lobby = booted.lobby();
        match.server = booted.server();
        match.lobby = lobby;
        final Random random = match.seed == null ? new Random() : new Random(match.seed);
        // The match's own random (forge.util.MyRandom): bound to this thread while it builds the
        // lobby's players and starts the match, so HostedMatch's Match adopts it and every thread
        // that works for the game draws from it. No other match in the JVM can touch it.
        final MatchRandom seeded = new MatchRandom(match.seed == null ? new SecureRandom().nextLong() : match.seed);
        match.random = seeded;
        final Random matchRandom = match.chooser == null ? seeded : new RiggedCoinToss(seeded, match.chooser);
        final forge.util.MyRandom.Scope matchRng = forge.util.MyRandom.bind(matchRandom);
        final List<Deck> decks = new ArrayList<>();
        for (final SeatConfig s : seats) {
            decks.add(s.deck() != null ? parseDeck(s.deck()) : randomPrecon(random));
        }

        for (int i = 0; i < seats.size(); i++) {
            final SeatConfig s = seats.get(i);
            final LobbySlot slot = lobby.getSlot(i);
            slot.setType(s.ai() ? LobbySlotType.AI : LobbySlotType.OPEN);
            slot.setName(s.name());
            slot.setDeck(decks.get(i));
            slot.setIsReady(s.ai());
        }

        // Connect the human seats IN SEAT ORDER: ServerGameLobby.connectPlayer hands each
        // arrival the first OPEN slot, so sequential connects are what makes seat i
        // land in slot i — asserted below rather than assumed.
        for (int i = 0; i < seats.size(); i++) {
            if (seats.get(i).ai()) { continue; }
            final int seat = i;
            final SeatGui gui = new SeatGui(match, i);
            match.seatGuis.put(i, gui);
            final ClientGameLobby clientLobby = new ClientGameLobby();
            final CountDownLatch assigned = new CountDownLatch(1);
            final AtomicInteger mySlot = new AtomicInteger(-1);
            final FGameClient client = new FGameClient(seats.get(i).name(), gui, LOOPBACK.getHostAddress(), port);
            client.setCredential(booted.credential());
            client.addLobbyListener(new ILobbyListener() {
                @Override public void update(final GameLobbyData state, final int slot) {
                    // This runs on the client's channel thread: record it (see BridgeGui).
                    CLIENT_THREADS.put(Thread.currentThread(), gui);
                    clientLobby.setData(state);
                    if (slot >= 0 && mySlot.compareAndSet(-1, slot)) {
                        clientLobby.setLocalPlayer(slot);
                        assigned.countDown();
                    }
                }
                @Override public void message(final String source, final String message, final ChatMessage.MessageType type) { }
                @Override public void close() { match.seatDisconnected(seat); }
                @Override public ClientGameLobby getLobby() { return clientLobby; }
            });
            client.connect();
            clients.add(client);
            if (!assigned.await(30, TimeUnit.SECONDS)) {
                match.fatal("seat " + i + " was never given a lobby slot", null);
            }
            if (mySlot.get() != i) {
                match.fatal("seat " + i + " landed in lobby slot " + mySlot.get(), null);
            }
            final UpdateLobbyPlayerEvent ready = UpdateLobbyPlayerEvent.isReadyUpdate(true);
            clientLobby.applyToSlot(i, ready);
            client.send(ready);
        }

        final long readyDeadline = System.currentTimeMillis() + 30_000;
        while (true) {
            boolean all = true;
            for (int i = 0; i < seats.size(); i++) { all &= lobby.getSlot(i).isReady(); }
            if (all) { break; }
            if (System.currentTimeMillis() > readyDeadline) { match.fatal("the seats never all became ready", null); }
            Thread.sleep(50);
        }

        final Runnable start = lobby.startGame();
        if (start == null) {
            match.fatal("Forge refused to start the match (lobby.startGame returned null)", null);
        }

        final JsonObject ready = line("ready");
        ready.addProperty("forgePort", port);
        final long now = System.currentTimeMillis();
        ready.addProperty("bootMs", now - java.lang.management.ManagementFactory.getRuntimeMXBean().getStartTime());
        ready.addProperty("startMs", now - startAt);
        final JsonArray seatInfo = new JsonArray();
        for (int i = 0; i < seats.size(); i++) {
            final JsonObject s = new JsonObject();
            s.addProperty("seat", i);
            s.addProperty("ai", seats.get(i).ai());
            s.addProperty("deck", decks.get(i).getName());
            // Forge drops these from the seat's deck as the game starts (Deck.getValid) and reveals
            // them in a "Removed from your Deck" list: a card the deck named that Forge has no card for.
            final JsonArray removed = new JsonArray();
            for (final String name : unsupportedIn(decks.get(i))) {
                removed.add(name);
                System.err.println("[bridge] ERROR seat " + i + ": Forge has no card \"" + name + "\" and removes it from the deck");
            }
            s.add("removed", removed);
            seatInfo.add(s);
        }
        ready.add("seats", seatInfo);
        match.emit(ready);
        if ("match-throw".equals(FAULT)) {
            throw new Error("cardtable.fault=match-throw: a test-only failure on the match's own thread");
        }
        if ("oom".equals(FAULT)) {
            final Thread oom = new Thread(() -> {
                final long[] tooBig = new long[(int) Math.min(Integer.MAX_VALUE - 16L, Runtime.getRuntime().maxMemory() / 4)];
                System.err.println("[bridge] cardtable.fault=oom allocated " + tooBig.length);
            }, "bridge-fault-oom");
            oom.setDaemon(true);
            oom.start();
        }

        if (!hostMode) {
            final Thread reader = new Thread(PlayBridge::readCommands, "bridge-stdin");
            reader.setDaemon(true);
            reader.start();
        }

        final Thread watcher = new Thread(() -> watchForGameOver(match), "bridge-gameover-" + match.matchId);
        watcher.setDaemon(true);
        watcher.start();

        // BridgeGui.hostMatch, called from inside `start`, reads which match it is for off this thread.
        MatchContext.STARTING.set(match);
        try {
            start.run();
        } catch (final RuntimeException e) {
            match.fatal("Forge failed while starting the match", e);
        } finally {
            MatchContext.STARTING.remove();
            matchRng.close();
        }
    }

    /**
     * {@link #hostMode}: a match stopped while its game runs is conceded by every human seat, and
     * every ask a seat is parked on is answered as aborted until Forge's game is over, so its game
     * thread finishes instead of waiting for good on a seat that is gone. A one-match JVM has no
     * need: it exits.
     */
    static void endGame(final MatchContext match) throws InterruptedException {
        final Game game = match.liveGame();
        if (game == null || game.isGameOver()) { return; }
        for (final SeatGui g : match.seatGuis.values()) {
            final IGameController c = g.getGameController();
            if (c != null) { c.concede(); }
        }
        final long started = System.currentTimeMillis();
        final long deadline = started + 10_000;
        boolean hostConceded = false;
        while (!game.isGameOver() && System.currentTimeMillis() < deadline) {
            for (final SeatGui g : match.seatGuis.values()) {
                for (final PendingAsk ask : g.pending.values()) { ask.answer.complete(ABORTED); }
            }
            // A seat whose client lost Forge's server cannot send its concede, and Forge keeps its seat
            // for a reconnect: its player concedes on the host, through the game's act gate, never while a
            // prompt is being shown (ActGate.withViews).
            if (!hostConceded && System.currentTimeMillis() - started > 1_000) {
                hostConceded = true;
                final ActGate gate = ActGate.of(game);
                for (final forge.game.player.Player p : game.getPlayers()) {
                    if (!p.hasLost() && match.humanOf(p) instanceof SeatController controller) {
                        gate.runFirst(() -> gate.withViews(controller::concede));
                    }
                }
            }
            Thread.sleep(20);
        }
        if (!game.isGameOver()) {
            System.err.println("[bridge] match " + match.matchId + ": the game was not over 10 s after every seat conceded");
        }
    }

    /**
     * The game ends as a draw, through Forge's own end: every player's {@code intentionalDraw()} and
     * {@code setGameOver(GameEndReason.Draw)}, what a "the game is a draw" card does
     * ({@code GameDrawEffect}). The server asks for it when a
     * game has run eight hours (`Match.forceDraw`). Taken through the game's {@link ActGate} like a
     * concede, once the game waits on an input, so it never runs beside the game thread's own moves
     * (a concede that did met a {@code ConcurrentModificationException}, `concede-deal.jvm.test.ts`);
     * then every human seat's input queue is let go, as Forge's own concede does, since a seat
     * parked on an input is woken by nothing else. The {@code gameover} line follows as for any end.
     */
    /**
     * A spell or ability put on the stack for a seat's player while that player's controller was not
     * a human's: the AI made a play for the seat (the offer scan's controller swap,
     * {@link SeatController#pushActionableCards}, or any other). Never expected; an {@code impersonated} line names it, so it is an event in the log
     * and not a mystery on the board. A mind-slave's controller is a human's and is not one.
     */
    static final class Impersonation {
        private final MatchContext match;

        Impersonation(final MatchContext match) {
            this.match = match;
        }

        @Subscribe
        public void cast(final forge.game.event.GameEventSpellAbilityCast ev) {
            // The event carries views; the ability just pushed is the stack's top (MagicStack.push fires it after).
            final Game game = match.liveGame();
            final SpellAbility sa = game == null || game.getStack().isEmpty() ? null : game.getStack().peekAbility();
            final forge.game.player.Player p = sa == null ? null : sa.getActivatingPlayer();
            if (p == null || p.getController() instanceof PlayerControllerHuman) { return; }
            for (final var e : match.seatControllers.entrySet()) {
                if (e.getValue().getPlayer() != p) { continue; }
                final JsonObject o = line("impersonated");
                o.addProperty("seat", e.getKey());
                o.addProperty("card", sa.getHostCard() == null ? -1 : sa.getHostCard().getId());
                o.addProperty("ability", String.valueOf(sa));
                o.addProperty("controller", p.getController().getClass().getSimpleName());
                o.addProperty("thread", Thread.currentThread().getName());
                emit(match.matchId, o);
                System.err.println("[bridge] the AI put " + sa + " on the stack for seat " + e.getKey() + " (controller " + p.getController().getClass().getSimpleName() + ")");
                return;
            }
        }
    }

    static void forceDraw(final MatchContext match) {
        final Game game = match.liveGame();
        if (game == null || game.isGameOver()) { return; }
        final List<PlayerControllerHuman> humans = new ArrayList<>();
        for (final forge.game.player.Player p : game.getRegisteredPlayers()) {
            if (match.humanOf(p) instanceof PlayerControllerHuman h) { humans.add(h); }
        }
        final ActGate gate = ActGate.of(game);
        final long ticket = gate.ticket();
        final Thread t = new Thread(() -> gate.run(ticket, () -> {
            // Any seat's live input is the game waiting; against the AI on its turn, none comes and the cap lets it through.
            gate.settle(() -> game.isGameOver() || humans.stream().anyMatch(h -> {
                final Input input = h.getInputProxy().getInput();
                return input != null && !(input instanceof InputLockUI);
            }), 5_000);
            if (game.isGameOver()) { return; }
            // Forge's own draw (`GameDrawEffect`, `DrawOfferCoordinator`): every player still in the game
            // draws, then the game ends. Without the first half `onGameOver` makes each of them a winner.
            // Never while a prompt is being shown: its show walks the views (ActGate.withViews).
            gate.withViews(() -> {
                for (final forge.game.player.Player p : game.getPlayers()) { p.intentionalDraw(); }
                game.setGameOver(GameEndReason.Draw);
                for (final PlayerControllerHuman h : humans) { h.getInputQueue().onGameOver(true); }
            });
        }), "bridge-draw-" + match.matchId);
        t.setDaemon(true);
        t.start();
    }

    /**
     * Wave 33 §S item 4 — the concede race, now a BACKSTOP only. Until wave 33
     * this loop, polling at 500 ms, was the ONLY way the {@code gameover} line
     * was ever emitted — and {@code GameOver} itself reaches a browser far
     * faster, as an ordinary wire-synced {@code GameView} property (the
     * client's {@code view.gameOver}, `apps/ui/src/play/adapter.ts:861`), so a
     * client could learn the game had ended and a reconnect-and-second-concede
     * could beat this loop's next tick to the server, landing on
     * {@code Match.status === 'running'} and skipping the refusal entirely
     * (measured: 3 of 10 runs of `e2e/w31.spec.ts`'s concede test; see
     * `wave33-evidence/s4-concede.md`).
     *
     * <p>The real fix is {@link MatchContext#maybeEmitGameOverFirst()}, called from
     * {@link SeatGui#setGameView} and {@link SeatGui#applyDelta} — the only
     * two places a {@code GameOver} property can reach a seat's wire — which
     * closes the race by ORDER: the {@code gameover} line is always written
     * before the state frame that would let any client learn the same thing,
     * on the same stream, read by Node in that order. This loop still exists
     * for the one case that reasoning does not cover — a match nobody is
     * connected to, so no seat's {@code setGameView}/{@code applyDelta} ever
     * runs to trigger it — and shares {@link MatchContext#gameOverEmitted} with it, so
     * whichever notices first is the one that emits. It ends with its match.
     */
    static void watchForGameOver(final MatchContext match) {
        try {
            while (!match.stop.await(20, TimeUnit.MILLISECONDS)) {
                final Game game = match.liveGame();
                if (game != null && game.isGameOver()) {
                    match.maybeEmitGameOverFirst();
                    return;
                }
            }
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    static void readCommands() {
        try {
            String raw;
            while ((raw = IN.readLine()) != null) {
                if (raw.isBlank()) { continue; }
                JsonObject cmd = null;
                try {
                    cmd = JsonParser.parseString(raw).getAsJsonObject();
                    handle(cmd, raw);
                } catch (final RuntimeException e) {
                    rejected(cmd == null ? null : addressed(cmd), raw, e);
                }
            }
        } catch (final IOException e) {
            e.printStackTrace(System.err);
        }
        // Stdin closed: the Node side is gone, and a match nobody can reach is not worth a JVM.
        for (final MatchContext m : MATCHES.values()) { m.stop.countDown(); }
    }

    /** Node's command {@code raw} was refused: what it was told, under the match it named ({@code null}: none). */
    static void rejected(final MatchContext about, final String raw, final RuntimeException e) {
        final JsonObject o = line("rejected");
        o.addProperty("message", e.toString());
        o.addProperty("command", raw.length() > 200 ? raw.substring(0, 200) : raw);
        emit(about == null ? processId : about.matchId, o);
    }

    /** The hosted match {@code cmd} names, or {@code null}. */
    static MatchContext addressed(final JsonObject cmd) {
        final JsonElement id = cmd.get("match");
        return id == null || !id.isJsonPrimitive() ? null : MATCHES.get(id.getAsString());
    }

    static SeatGui seat(final MatchContext match, final JsonObject cmd) {
        final int s = cmd.get("seat").getAsInt();
        final SeatGui gui = match.seatGuis.get(s);
        if (gui == null) { throw new IllegalArgumentException("no human seat " + s); }
        return gui;
    }

    static void handle(final JsonObject cmd, final String raw) {
        if (hostMode && cmd.has("match") && processId.equals(cmd.get("match").getAsString())) {
            switch (cmd.get("t").getAsString()) {
                case "start" -> startHosted(cmd.getAsJsonObject("config"));
                case "stop" -> Runtime.getRuntime().halt(0);
                default -> throw new IllegalArgumentException("a host takes start or stop, got " + cmd.get("t"));
            }
            return;
        }
        final MatchContext match = addressed(cmd);
        if (match == null) {
            throw new IllegalArgumentException(hostMode
                    ? "no match " + cmd.get("match") + " is hosted here"
                    : "command is not for match " + processId);
        }
        switch (cmd.get("t").getAsString()) {
            case "reply" -> seat(match, cmd).resolve(cmd.get("callId").getAsString(), cmd.get("result"));
            case "abort" -> seat(match, cmd).resolve(cmd.get("callId").getAsString(), ABORTED);
            case "act" -> seat(match, cmd).actOnUi(cmd.getAsJsonObject("frame"), cmd.has("input") ? cmd.get("input").getAsInt() : 0, raw);
            case "cancel-payment" -> seat(match, cmd).cancelPayment();
            case "rewind" -> seat(match, cmd).rewind(cmd.get("version").getAsLong());
            case "resend-pending" -> seat(match, cmd).resendPending();
            case "probe" -> probe(match, cmd);
            case "draw" -> forceDraw(match);
            case "stop" -> {
                match.stop.countDown();
                final Game playing = match.headlessGame;
                if (playing != null && !playing.isGameOver()) { playing.setGameOver(GameEndReason.Draw); }
            }
            default -> throw new IllegalArgumentException("unknown command " + cmd.get("t"));
        }
    }

    /**
     * A real {@code showConfirmDialog} from the SERVER side of Forge, to one seat: the
     * stock {@link RemoteClientGuiGame} for that slot sends it over Netty exactly as the
     * engine would, and blocks in {@code sendAndWait} until the browser's answer comes
     * back through the seat's client. Wave 6 proved this seam with a test client; this
     * runs it inside a live match. Diagnostic — the Node side only exposes it behind
     * {@code CARDTABLE_PLAY_PROBE=1}.
     */
    static void probe(final MatchContext match, final JsonObject cmd) {
        final int s = cmd.get("seat").getAsInt();
        final String message = cmd.has("message") ? cmd.get("message").getAsString() : "Probe: answer me";
        final String probeId = cmd.get("probeId").getAsString();
        final Thread t = new Thread(() -> {
            final JsonObject o = line("probe");
            o.addProperty("probeId", probeId);
            o.addProperty("seat", s);
            try {
                final RemoteClient client = match.server.findClientByIndex(s);
                if (client == null || client.getGui() == null) {
                    throw new IllegalStateException("no remote client GUI at slot " + s);
                }
                final long t0 = System.nanoTime();
                final boolean answer = client.getGui().showConfirmDialog(message, "cardtable probe", "Yes", "No", false);
                o.addProperty("answer", answer);
                o.addProperty("ms", (System.nanoTime() - t0) / 1_000_000.0);
            } catch (final RuntimeException e) {
                o.addProperty("error", e.toString());
            }
            match.emit(o);
        }, "bridge-probe");
        t.setDaemon(true);
        t.start();
    }
}
