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
 * {@code CostAdjustment}'s steps, called one static at a time so the bridge knows which card changed
 * a held spell's cost ({@code SeatGui.heldChanges}). Forge's public {@code adjust(ManaCostBeingPaid, …)}
 * runs the same steps but asks the payer as it goes (which reduction first, delve, convoke) and names
 * no source, so it cannot answer "what would this cost and why" without a prompt. Each step is the
 * fork's public wrapper of the private one ({@code CostAdjustment.applyRaiseCost} and its siblings).
 */
final class CostSteps {
    private CostSteps() { }

    /**
     * The mana {@code sa} would cost its activating player now, in {@code CostAdjustment.adjust}'s
     * order, from the statics of {@code around} (the battlefield, stack and command zones) and of
     * the card itself. Every static that changed it is added to {@code by}, by its source's name.
     */
    static ManaCost cost(final SpellAbility sa, final List<forge.game.card.Card> around, final java.util.Set<String> by) {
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
            forge.game.cost.CostAdjustment.applyRaiseCost(raised, sa, st);
            if (!before.equals(ManaCost.serialize(raised.getTotalMana()))) { by.add(PromptFacts.sourceName(st)); }
        }
        final forge.game.mana.ManaCostBeingPaid paid = new forge.game.mana.ManaCostBeingPaid(raised.getTotalMana());
        int generic = 0;
        for (final forge.game.staticability.StaticAbility st : reductions) {
            if (st.hasParam("UpTo") || !forge.game.cost.CostAdjustment.isRequirementMet(sa, st)) { continue; }
            final String before = paid.toString();
            final int less = forge.game.cost.CostAdjustment.applyReduceCost(st, sa, paid, generic);
            generic += less;
            if (less > 0 || !before.equals(paid.toString())) { by.add(PromptFacts.sourceName(st)); }
        }
        paid.decreaseGenericMana(generic);
        for (final String pip : sa.getPipsToReduce()) {
            paid.decreaseShard(forge.card.mana.ManaCostShard.parseNonGeneric(pip), 1);
        }
        for (final forge.game.staticability.StaticAbility st : sets) {
            final String before = paid.toString();
            forge.game.cost.CostAdjustment.applySetCost(st, sa, paid);
            if (!before.equals(paid.toString())) { by.add(PromptFacts.sourceName(st)); }
        }
        return paid.toManaCost();
    }
}
