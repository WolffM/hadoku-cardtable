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
import forge.card.CardDb;
import forge.card.CardRules;
import forge.card.CardTypeView;
import forge.card.ICardFace;
import forge.card.mana.ManaCost;
import forge.deck.CardPool;
import forge.deck.Deck;
import forge.deck.DeckSection;
import forge.deck.io.DeckSerializer;
import forge.game.Game;
import forge.game.GameEndReason;
import forge.game.GameRules;
import forge.game.GameType;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.card.CardView;
import forge.game.card.CounterType;
import forge.game.keyword.KeywordCollectionView;
import forge.game.keyword.KeywordView;
import forge.game.player.DelayedReveal;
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
import forge.gamemodes.match.LobbySlot;
import forge.gamemodes.match.input.ActGate;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.match.LobbySlotType;
import forge.gamemodes.net.ChatMessage;
import forge.gamemodes.net.DeltaPacket;
import forge.gamemodes.net.client.ClientGameLobby;
import forge.gamemodes.net.client.FGameClient;
import forge.gamemodes.net.event.UpdateLobbyPlayerEvent;
import forge.gamemodes.net.server.FServerManager;
import forge.gamemodes.net.server.RemoteClient;
import forge.gamemodes.net.server.RemoteClientGuiGame;
import forge.gamemodes.net.server.ServerGameLobby;
import forge.gui.GuiBase;
import forge.interfaces.IGameController;
import forge.interfaces.ILobbyListener;
import forge.interfaces.IUpdateable;
import forge.item.IPaperCard;
import forge.item.PaperCard;
import forge.localinstance.properties.ForgeConstants;
import forge.localinstance.properties.ForgeNetPreferences;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
import forge.player.GamePlayerUtil;
import forge.player.PlayerControllerHuman;
import forge.trackable.TrackableCollection;
import forge.trackable.TrackableObject;
import forge.trackable.TrackableProperty;
import forge.util.FileSection;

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
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.security.SecureRandom;
import java.util.Random;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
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
 * <p><b>The one exception: {@link SeatGui#liveMulliganFlag()}.</b> Forge's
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
 * one), and everything per match lives in its {@link MatchContext}. {@code --host} hosts any
 * number of matches, each addressed by its id. See {@code docs/spikes/multi-match-jvm.md}.
 *
 * <p><b>Protocol.</b> Stdout carries JSON lines and nothing else — {@code System.out} is
 * pointed at stderr before Forge is touched, so Forge's own logging cannot interleave.
 * Lines out: {@code warm}, {@code ready}, {@code frame} (a
 * {@code @hadoku/forge-wire} ServerFrame for one seat), {@code probe}, {@code gameover}, {@code log}
 * (one entry of Forge's game log, or an action it does not log, worded per player:
 * {@link BridgeGui.GameLogForward}), {@code cutoff} (Forge cut an AI decision short:
 * {@link CutoffWatch}),
 * {@code fatal}. Lines in: {@code start}, {@code reply}, {@code abort}, {@code act},
 * {@code probe}, {@code stop}. See {@link #main}.
 *
 * <p><b>What is not forwarded.</b> The events arm of every {@code applyDelta} is left out:
 * events carry card names, including the card an opponent just drew, and the Node side
 * has no per-event visibility rule. What a player may read of the game's events is
 * Forge's own game log, which {@code log} carries instead. What forge-wire does not model is not
 * forwarded either. {@code sideboard} is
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

    /** What a line about no match in particular carries as its {@code match}: the host's own id. */
    static volatile String processId = "";

    /** Every match this JVM hosts, by id. */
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
     * {@code act-throw}: a seat's OK press throws as Forge's server runs it, as an engine bug in an act would.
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
     * throws before its match's hook ran. Whose it is cannot be told, so it is printed like anything else.
     * Installed after Forge's own {@code forge.error.ExceptionHandler} is loaded, because that
     * class's static initializer replaces the default handler whenever it first loads.
     */
    static void uncaught(final Thread t, final Throwable e) {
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
        emit(match, fatalLine(message, cause));
        Runtime.getRuntime().halt(1);
    }

    /**
     * A {@code fatal} line: what failed, and where it threw, on the line itself. Stderr is a file of the
     * run, often gone by the time anyone reads the failure, and a {@code ConcurrentModificationException}'s
     * message names nothing. The whole trace still goes to stderr.
     */
    static JsonObject fatalLine(final String message, final Throwable cause) {
        final JsonObject o = line("fatal");
        o.addProperty("message", message + (cause == null ? "" : ": " + cause));
        if (cause != null) {
            final JsonArray frames = new JsonArray();
            final StackTraceElement[] trace = cause.getStackTrace();
            for (int i = 0; i < Math.min(FATAL_FRAMES, trace.length); i++) {
                frames.add(trace[i].toString());
            }
            o.add("frames", frames);
            cause.printStackTrace(System.err);
        }
        return o;
    }

    /** How many of a failure's stack frames its {@code fatal} line carries. */
    private static final int FATAL_FRAMES = 12;

    // =========================================================== configuration

    /** {@code {"matchId":..,"seed":long?,"seats":[{"name":..,"ai":bool,"deck":".dck text"|null}, ...]}} */
    record SeatConfig(String name, boolean ai, String deck) { }

    /** A match ended by its own {@link MatchContext#fatal}; the others go on. */
    static final class MatchFailed extends RuntimeException {
        private static final long serialVersionUID = 1L;

        MatchFailed(final String message) {
            super(message);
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
     * The state channel carries no SpellAbilityView objects, so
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

    // ---- Tier C: the tagged encoding tier-c.ts reads ----

    static JsonObject tagged(final String t) {
        final JsonObject o = new JsonObject();
        o.addProperty("t", t);
        return o;
    }

    /**
     * One value {@code DeltaSyncManager.toNetworkValue} leaves in a packet, tagged by its Java type;
     * {@code tier-c.ts} is fitted to exactly this form.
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
            // server; a measurement found zero of these in 73,549 values. One arriving means the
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
     * What each stack item targets, when that target is itself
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

    /** The bridge's own facts beside a state frame's packet: what each stack item targets on the stack, the triggers still to go on it, what resolved abilities left waiting, who made each token, and which creatures can't block. */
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

    /**
     * A human seat's Forge player, the stock {@link forge.player.LobbyPlayerHuman} except that the
     * controller it makes for each game is a {@link SeatController}. {@link BridgeGui#hostMatch}
     * puts one in place of every human {@link RegisteredPlayer} Forge's lobby registered, before the
     * match makes its first game, so every game of the match and a mind-slave control alike ask
     * through it.
     */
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

    // ==================================================================== main

    /** Where every match's Forge server listens and its seats connect: nothing off this machine reaches it. */
    static final InetAddress LOOPBACK = InetAddress.getLoopbackAddress();

    /**
     * A free loopback port, held by a socket bound to it that does not listen, for a server about to
     * bind it. A port picked by binding 0 and closing that socket at once is free again until the
     * server binds it, and anything on the machine that binds port 0 or connects out can be handed it
     * in between: a match then failed to start with {@code BindException: Address already in use}.
     * While this socket holds the port, Linux hands it to no other bind of port 0 or outgoing
     * connection, and refuses a bind of it without {@code SO_REUSEADDR}. Forge's server binds it with
     * {@code SO_REUSEADDR} ({@code FServerManager.startServer}), which Linux allows beside a bound socket
     * that is not listening, so the port passes from this socket to the server with no moment free.
     * Close it once the server is bound.
     */
    static Socket holdPort() throws IOException {
        final Socket hold = new Socket();
        try {
            hold.setReuseAddress(true);
            hold.bind(new InetSocketAddress(LOOPBACK, 0));
            return hold;
        } catch (final IOException e) {
            hold.close();
            throw e;
        }
    }

    /**
     * {@code PlayBridge --host <hostId>} boots Forge's model alone, says {@code warm}, and then takes
     * any number of {@code start} lines addressed to {@code hostId}, each starting one more match on a
     * Forge server of its own. Every match's lines carry its own id, its commands are routed by it, and
     * its {@code stop} ends it alone, answered by a {@code stopped} line. A {@code stop} addressed to
     * {@code hostId}, or stdin closing, ends the JVM.
     */
    public static void main(final String[] args) throws Exception {
        protocol = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
        System.setOut(new CutoffWatch(System.err));
        installUncaught();
        startAlive();
        if (args.length != 2 || !"--host".equals(args[0])) {
            fatal(processId, "PlayBridge takes --host <hostId>", null);
        }
        processId = args[1];
        final long bootStart = System.currentTimeMillis();
        bootModel();
        final JsonObject warm = line("warm");
        warm.addProperty("bootMs", System.currentTimeMillis() - bootStart);
        emit(processId, warm);
        readCommands();
        // Stdin closed: the Node side is gone, and matches nobody can reach are not worth a JVM.
        Runtime.getRuntime().halt(0);
    }

    /**
     * A {@code start}: one more match, on a thread and a Forge server of its own. The thread is not a
     * {@code Game…} one ({@code ThreadUtil.isGameThread} goes by name), so Forge runs this match's game
     * on its own {@code Game-N} pool.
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
                    startMatch(match, startAt);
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
            final List<Deck> decks = new ArrayList<>();
            for (int i = 0; i < match.seats.size(); i++) {
                final SeatConfig seat = match.seats.get(i);
                final Deck deck = seat.deck() == null ? randomPrecon(new Random()) : parseDeck(seat.deck());
                decks.add(deck);
                final RegisteredPlayer rp = new RegisteredPlayer(deck);
                rp.setPlayer(GamePlayerUtil.createAiPlayer(seat.name(), i));
                if (match.startingLife != null) { rp.setStartingLife(match.startingLife); }
                players.add(rp);
            }
            final GameRules rules = new GameRules(GameType.Constructed);
            rules.setAppliedVariants(EnumSet.of(GameType.Constructed));
            rules.setGamesPerMatch(match.headlessBestOf);
            final forge.game.Match forgeMatch = new forge.game.Match(rules, players, "Bot game");

            readyLine(match, 0, decks, startAt);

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
        final byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        final String credential = HexFormat.of().formatHex(secret);
        final FServerManager server = new FServerManager();
        server.requireCredential(credential);
        final Socket hold = holdPort();
        final int port = hold.getLocalPort();
        try (hold) {
            server.startServer(port, LOOPBACK);
        }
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
     * Names the seat Forge's coin toss hands the choice to, without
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
     * Says {@code ready} for a match whose seats are dealt: its Forge server's port ({@code 0} for a bot game,
     * which has none), the JVM's age, how long since the match was handed over ({@code startAt}), and each
     * seat's {@code ai}, deck and {@code removed}, the cards the deck named that Forge has no card for. Forge
     * drops those as the game starts ({@code Deck.getValid}) and reveals them in a "Removed from your Deck" list.
     */
    static void readyLine(final MatchContext match, final int forgePort, final List<Deck> decks, final long startAt) {
        final JsonObject ready = line("ready");
        ready.addProperty("forgePort", forgePort);
        final long now = System.currentTimeMillis();
        ready.addProperty("bootMs", now - java.lang.management.ManagementFactory.getRuntimeMXBean().getStartTime());
        ready.addProperty("startMs", now - startAt);
        final JsonArray seats = new JsonArray();
        for (int i = 0; i < decks.size(); i++) {
            final JsonObject s = new JsonObject();
            s.addProperty("seat", i);
            s.addProperty("ai", match.seats.get(i).ai());
            s.addProperty("deck", decks.get(i).getName());
            final JsonArray removed = new JsonArray();
            for (final String name : unsupportedIn(decks.get(i))) {
                removed.add(name);
                System.err.println("[bridge] ERROR seat " + i + ": Forge has no card \"" + name + "\" and removes it from the deck");
            }
            s.add("removed", removed);
            seats.add(s);
        }
        ready.add("seats", seats);
        match.emit(ready);
    }

    /**
     * The match: decks, seats, clients, go, and then park until it is stopped. {@code startAt}
     * is when the match was handed to this JVM (its {@code start}); the {@code ready} line's
     * {@code startMs} is measured from it, and its {@code bootMs} from the JVM's own start, which
     * includes however long the host sat idle.
     *
     * <p>Runs on the match's own thread ({@link #startHosted}'s). Anything
     * thrown on it, an {@code Error} included, fails the match through {@link MatchContext#fail}
     * before its seats are closed, so the match reads as {@code fatal}, never as a clean stop.
     */
    static void startMatch(final MatchContext match, final long startAt) {
        final List<FGameClient> clients = match.clients;
        Booted booted = null;
        try {
            booted = bootServer();
            play(match, booted, startAt, clients);
            match.stop.await();
            endGame(match);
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
            // The host goes on, without this match's threads.
            for (final SeatGui g : match.seatGuis.values()) {
                CLIENT_THREADS.values().removeIf(s -> s == g);
                g.ui.shutdownNow();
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

        readyLine(match, port, decks, startAt);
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
     * A match stopped while its game runs is conceded by every human seat, and every ask a seat is
     * parked on is answered as aborted until Forge's game is over, so its game thread finishes
     * instead of waiting for good on a seat that is gone.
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
     * The concede race, a BACKSTOP only. Were this loop, polling at 500 ms, the
     * ONLY way the {@code gameover} line is emitted, it would lose: {@code GameOver}
     * itself reaches a browser far faster, as an ordinary wire-synced {@code GameView} property (the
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
        final BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        try {
            String raw;
            while ((raw = in.readLine()) != null) {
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
        if (cmd.has("match") && processId.equals(cmd.get("match").getAsString())) {
            switch (cmd.get("t").getAsString()) {
                case "start" -> startHosted(cmd.getAsJsonObject("config"));
                case "stop" -> Runtime.getRuntime().halt(0);
                default -> throw new IllegalArgumentException("a host takes start or stop, got " + cmd.get("t"));
            }
            return;
        }
        final MatchContext match = addressed(cmd);
        if (match == null) {
            throw new IllegalArgumentException("no match " + cmd.get("match") + " is hosted here");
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
     * back through the seat's client, inside a live match. Diagnostic — the Node side only exposes it behind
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
