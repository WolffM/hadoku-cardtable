/*
 * hadoku-cardtable: the bridge's JSON encoders.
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

import forge.card.CardTypeView;
import forge.card.mana.ManaCost;
import forge.game.card.CardView;
import forge.game.card.CounterType;
import forge.game.keyword.KeywordCollectionView;
import forge.game.keyword.KeywordView;
import forge.game.player.DelayedReveal;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbilityView;
import forge.game.spellability.StackItemView;
import forge.game.zone.ZoneType;
import forge.gamemodes.net.DeltaPacket;
import forge.item.IPaperCard;
import forge.trackable.TrackableCollection;
import forge.trackable.TrackableObject;

import com.google.common.collect.Multiset;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * How the bridge writes Forge's values as forge-wire's JSON: entity references ({@code refs.ts}),
 * strings, zones, tagged values, and {@link #encode} for a trackable property's value.
 */
final class BridgeJson {
    private BridgeJson() { }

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
}
