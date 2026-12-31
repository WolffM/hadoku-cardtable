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
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import forge.LobbyPlayer;
import forge.StaticData;
import forge.card.CardDb;
import forge.card.CardRules;
import forge.card.ICardFace;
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
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.gamemodes.match.GameLobby.GameLobbyData;
import forge.gamemodes.match.LobbySlot;
import forge.gamemodes.match.input.ActGate;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.match.LobbySlotType;
import forge.gamemodes.net.ChatMessage;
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
import forge.item.PaperCard;
import forge.localinstance.properties.ForgeConstants;
import forge.localinstance.properties.ForgeNetPreferences;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
import forge.player.GamePlayerUtil;
import forge.player.PlayerControllerHuman;
import forge.util.FileSection;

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
 * {@link GameLogForward}), {@code cutoff} (Forge cut an AI decision short:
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
     * {@code late-finish}: 1 s after a match says {@code stopped}, each of its seats is told {@code finishGame},
     * as Forge's client does when its game's end reaches the seat only after the bridge has let the match go.
     * {@code slow-gameover}: the thread that says {@code gameover} first holds it 1 s before it is written, as a
     * loaded host does, so every other thread that learns of the end meets a line claimed and not yet out.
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
     * card the cut-short scan offered is refused: Remand on an empty stack, a scan of 22 cards on a loaded claw.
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
        match.emit(o);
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
        sections.replaceAll((name, body) -> "metadata".equals(name) ? body : forgeCardLines(body, n -> cards.getRules(n, true)));
        final Deck deck = DeckSerializer.fromSections(sections);
        if (deck == null || deck.getMain() == null || deck.getMain().countAll() == 0) {
            throw new IllegalArgumentException("the .dck text has no main deck");
        }
        return deck;
    }

    /**
     * The companion a seat's {@code .dck} text names, by the name Forge's card database files it under:
     * its {@code companion=} metadata line (`@hadoku/deck`'s {@code COMPANION_KEY}), chosen while the deck
     * was built. Null when the deck names none. Forge's reader ignores the key, so this is the only reader.
     */
    static String companionOf(final String dck) {
        final List<String> meta = FileSection.parseSections(Arrays.asList(dck.split("\\r?\\n"))).get("metadata");
        if (meta == null) { return null; }
        for (final String line : meta) {
            final int eq = line.indexOf('=');
            if (eq > 0 && line.substring(0, eq).trim().equalsIgnoreCase("companion")) {
                final String name = line.substring(eq + 1).trim();
                if (name.isEmpty()) { return null; }
                final CardDb cards = StaticData.instance().getCommonCards();
                return forgeCardName(name, n -> cards.getRules(n, true));
            }
        }
        return null;
    }

    /**
     * Each of {@code decks} with the card called {@code name} as its whole command zone: the table's commander
     * ({@link MatchContext#sharedCommander}). Put into the parsed deck and never written as a {@code [Commander]}
     * line, because Forge's reader moves a card that could lead no deck out of that section and into the main
     * deck ({@code Deck.normalizeDeferredSections}); a game deals whatever the section holds
     * ({@code RegisteredPlayer.forVariants}) and makes it a commander.
     */
    static void shareCommander(final List<Deck> decks, final String name) {
        final PaperCard commander = StaticData.instance().getCommonCards().getCard(name);
        if (commander == null) {
            throw new IllegalArgumentException("no card named " + name + " to be the table's commander");
        }
        for (final Deck deck : decks) {
            final CardPool zone = deck.getOrCreate(DeckSection.Commander);
            zone.clear();
            zone.add(commander);
        }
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
     * The front face's card is the card only when its other face is the back face named; a pair
     * that is not one card is left for Forge to refuse.
     *
     * Scryfall names a Universes Within card by its flavor names on both faces ({@code Havengul
     * Laboratory // Havengul Mystery}), where Forge's card is {@code Hawkins National Laboratory}
     * with those as one variant's names ({@code Variant:UniversesWithin:FlavorName:} under each
     * face). Forge files that printing under the variant's own name
     * ({@code CardRules.getDisplayNameForVariant}), which is the name returned, so the card keeps
     * the names it was asked by.
     *
     * A name Forge has no card under is tried once more in Forge's punctuation
     * ({@link #forgePunctuation}).
     *
     * {@code rules} finds a card by any face's name or flavor name ({@code CardDb.getRules(n, true)}).
     */
    static String forgeCardName(final String name, final Function<String, CardRules> rules) {
        if (rules.apply(name) == null) {
            final String forge = forgePunctuation(name);
            if (!forge.equals(name)) { return forgeCardName(forge, rules); }
        }
        final int cut = name.indexOf(" // ");
        if (cut < 0) { return name; }
        final String front = name.substring(0, cut);
        final String backName = name.substring(cut + 4);
        final CardRules card = rules.apply(front);
        final ICardFace back = card == null ? null : card.getOtherPart();
        if (back == null) { return name; }
        if (card.getMainPart().getName().equalsIgnoreCase(front) && back.getName().equals(backName)) { return card.getName(); }
        final Set<String> variants = card.getSupportedFunctionalVariants();
        if (variants == null) { return name; }
        for (final String variant : variants) {
            final ICardFace main = card.getMainPart().getFunctionalVariant(variant);
            final ICardFace other = back.getFunctionalVariant(variant);
            if (main != null && other != null && front.equalsIgnoreCase(main.getFlavorName()) && backName.equals(other.getFlavorName())) {
                return card.getDisplayNameForVariant(variant);
            }
        }
        return name;
    }

    /**
     * Punctuation Scryfall prints where Forge's card scripts write the ASCII character, Scryfall's
     * then Forge's: {@code Ratonhnhaké꞉ton} (U+A789) is Forge's {@code Ratonhnhaké:ton}. The same
     * table as carddata's {@code FORGE_PUNCTUATION} ({@code resolve.ts}), which says where it was read.
     */
    private static final String[][] FORGE_PUNCTUATION = { { "\uA789", ":" }, { "\u2014", "-" } };

    /** {@code name} in Forge's punctuation ({@link #FORGE_PUNCTUATION}). */
    static String forgePunctuation(final String name) {
        String out = name;
        for (final String[] pair : FORGE_PUNCTUATION) { out = out.replace(pair[0], pair[1]); }
        return out;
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
            o.add("player", BridgeJson.ref("player", roller.getId()));
            final Integer sides = attractions ? Integer.valueOf(6) : sides(sa);
            if (sides == null) { o.add("sides", com.google.gson.JsonNull.INSTANCE); } else { o.addProperty("sides", sides); }
            o.add("results", ints(results));
            if (ignored != null && !ignored.isEmpty()) { o.add("ignored", ints(ignored)); }
            final forge.game.card.Card host = sa == null ? null : sa.getHostCard();
            final boolean shown = host != null && !host.isFaceDown() && host.getView().canBeShownTo(viewer.getView());
            o.add("source", shown ? BridgeJson.ref("card", host.getId()) : com.google.gson.JsonNull.INSTANCE);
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
            o.add("player", BridgeJson.ref("player", flipper.getId()));
            if (heads == null) { o.add("outcome", com.google.gson.JsonNull.INSTANCE); } else { o.addProperty("outcome", heads ? "heads" : "tails"); }
            if (won == null) { o.add("won", com.google.gson.JsonNull.INSTANCE); } else { o.addProperty("won", won); }
            final forge.game.card.Card host = sa.getHostCard();
            final boolean shown = host != null && !host.isFaceDown() && host.getView().canBeShownTo(viewer.getView());
            o.add("source", shown ? BridgeJson.ref("card", host.getId()) : com.google.gson.JsonNull.INSTANCE);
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
            super(stock.getIdentity());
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
                match.closeWith(line("stopped"));
                if ("late-finish".equals(FAULT)) {
                    CompletableFuture.runAsync(() -> {
                        System.err.println("[bridge] cardtable.fault=late-finish: match " + match.matchId + "'s seats told finishGame after its stop");
                        match.seatGuis.values().forEach(SeatGui::finishGame);
                    }, CompletableFuture.delayedExecutor(1, TimeUnit.SECONDS)).exceptionally(e -> { e.printStackTrace(System.err); return null; });
                }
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
                    if (match.cubePack != null) {
                        match.cubePack.install(game);
                    }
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
        if (match.sharedCommander != null) {
            shareCommander(decks, match.sharedCommander);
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

        // A Commander or Oathbreaker room: Forge's own lobby deals each deck's command zone and its life.
        if (match.variant != null) {
            lobby.applyVariant(match.variant);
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
                match.emit(o);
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
     * {@code Match.status === 'running'} and skipping the refusal entirely,
     * as 3 of 10 concede runs once did.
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
        if (about == null) { emit(processId, o); } else { about.emit(o); }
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
            case "rewind" -> seat(match, cmd).rewind(cmd.get("version").getAsLong(), cmd.has("deeper") && cmd.get("deeper").getAsBoolean());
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
