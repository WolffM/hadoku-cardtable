/*
 * hadoku-cardtable: what a resolution did that the view cannot say.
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

import forge.game.Game;
import forge.game.card.CardView;

import com.google.common.eventbus.Subscribe;

/**
 * What a resolution or a state-based action did that the view cannot say, as Forge fires it,
 * numbered as it happens. Each seat sends what happened since its own last state frame
 * ({@link SeatGui#effectsSince}), so it rides the frame that shows the result. A bounded window:
 * a seat that has not sent a frame for {@link #KEEP} entries loses the oldest.
 *
 * <ul>
 * <li>{@code damage}: every point of damage dealt to a card ({@code GameEventCardDamaged},
 * {@code Card.java:6229}) as {@code [targetId, sourceId, amount]}. A creature that takes lethal
 * damage is in its graveyard, its damage wiped, by the time the delta is built (a Slagstorm's five
 * creatures would just vanish).</li>
 * <li>{@code deaths}: why each permanent went to its graveyard ({@code GameEventCardDied}, the
 * fork's, pin {@code b6b2deff}) as {@code [cardId, cause]}, cause one of its {@code Cause}
 * names, so the board can say why. Read by name and by reflection, so this
 * file still compiles against a jar from before that event, where none ever comes.</li>
 * <li>{@code faceDamage}: every point of damage dealt to a player ({@code GameEventPlayerDamaged},
 * {@code Player.java:703}) as {@code [playerId, sourceId, amount, combat]} — the life total says
 * how much was lost, never who dealt it, and a creature's attack is drawn as that creature
 * ramming its player.</li>
 * <li>Damage to a planeswalker or a battle, combat or not, goes into {@code damage} too, though
 * Forge fires no {@code GameEventCardDamaged} for it (see {@link #countersLost}).</li>
 * </ul>
 */
final class EffectJournal {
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
     * The SpellAbility id ({@code SpellAbilityView.getId()}, stable for a SpellAbility's whole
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

    /** A spell or ability just went on the stack — remembers which stack item its own ability id became. */
    @Subscribe
    public synchronized void cast(final forge.game.event.GameEventSpellAbilityCast ev) {
        if (ev.sa() != null && ev.si() != null) { stackIdOfSa.put(ev.sa().getId(), ev.si().getId()); }
    }

    /**
     * A spell or ability resolving off the stack. {@code hasFizzled}: its own targets were gone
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
     * An item leaves the stack. One whose own {@code GameEventSpellResolved} never fired for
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
     * Damage to a planeswalker or a battle, from an attacker or a spell. Forge fires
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
