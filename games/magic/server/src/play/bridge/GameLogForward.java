/*
 * hadoku-cardtable: Forge's game log, worded for each seat.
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

import forge.game.Game;
import forge.game.card.CardView;
import forge.game.card.CounterType;
import forge.game.phase.PhaseType;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.zone.ZoneType;

import com.google.common.eventbus.Subscribe;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

final class GameLogForward implements java.util.Observer {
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
