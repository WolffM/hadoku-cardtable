/*
 * hadoku-cardtable: whether a card's conditional ability is on.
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

import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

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
final class ConditionsOn {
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
