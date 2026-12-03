/*
 * hadoku-cardtable: the steps of a held spell's cost.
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

import forge.card.mana.ManaCost;
import forge.game.spellability.SpellAbility;

import java.util.ArrayList;
import java.util.List;

/**
 * {@code CostAdjustment}'s private steps, called one static at a time so the bridge knows which
 * card changed a held spell's cost ({@code SeatGui.heldChanges}). Forge's public
 * {@code adjust(ManaCostBeingPaid, …)} runs the same steps but asks the payer as it goes (which
 * reduction first, delve, convoke) and names no source, so it cannot answer "what would this cost
 * and why" without a prompt. Resolved once; a Forge that renamed a step fails here, loudly, and the
 * hand goes without tags.
 */
final class CostSteps {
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
            if (!before.equals(ManaCost.serialize(raised.getTotalMana()))) { by.add(PlayBridge.SeatGui.sourceName(st)); }
        }
        final forge.game.mana.ManaCostBeingPaid paid = new forge.game.mana.ManaCostBeingPaid(raised.getTotalMana());
        int generic = 0;
        for (final forge.game.staticability.StaticAbility st : reductions) {
            if (st.hasParam("UpTo") || !(boolean) requirement.invoke(null, sa, st)) { continue; }
            final String before = paid.toString();
            final int less = (int) reduce.invoke(null, st, sa, paid, generic);
            generic += less;
            if (less > 0 || !before.equals(paid.toString())) { by.add(PlayBridge.SeatGui.sourceName(st)); }
        }
        paid.decreaseGenericMana(generic);
        for (final String pip : sa.getPipsToReduce()) {
            paid.decreaseShard(forge.card.mana.ManaCostShard.parseNonGeneric(pip), 1);
        }
        for (final forge.game.staticability.StaticAbility st : sets) {
            final String before = paid.toString();
            set.invoke(null, st, sa, paid);
            if (!before.equals(paid.toString())) { by.add(PlayBridge.SeatGui.sourceName(st)); }
        }
        return paid.toManaCost();
    }
}
