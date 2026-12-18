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
 * a cost: a held spell's ({@code SeatGui.heldChanges}) or a permanent's activated ability's
 * ({@code BoardFacts.abilityCostsJson}). Forge's public {@code adjust(ManaCostBeingPaid, …)}
 * runs the same steps but asks the payer as it goes (which reduction first, delve, convoke) and names
 * no source, so it cannot answer "what would this cost and why" without a prompt. Each step is the
 * fork's public wrapper of the private one ({@code CostAdjustment.applyRaiseCost} and its siblings).
 */
final class CostSteps {
    private CostSteps() { }

    /** The statics of {@code cards} that change a cost ({@code RaiseCost}, {@code ReduceCost}, {@code SetCost}), in the cards' order. */
    static List<forge.game.staticability.StaticAbility> statics(final List<forge.game.card.Card> cards) {
        final List<forge.game.staticability.StaticAbility> out = new ArrayList<>();
        for (final forge.game.card.Card c : cards) {
            for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                if (mode(st) != null) { out.add(st); }
            }
        }
        return out;
    }

    /** Which cost step a static is, or null when it changes no cost. */
    private static forge.game.staticability.StaticAbilityMode mode(final forge.game.staticability.StaticAbility st) {
        for (final forge.game.staticability.StaticAbilityMode m : List.of(
                forge.game.staticability.StaticAbilityMode.RaiseCost,
                forge.game.staticability.StaticAbilityMode.ReduceCost,
                forge.game.staticability.StaticAbilityMode.SetCost)) {
            if (st.checkMode(m)) { return m; }
        }
        return null;
    }

    /** Whether {@code sa} changes its own cost, with no static: its {@code RaiseCost$} or {@code ReduceCost$}, or a power-up the turn its card entered. */
    static boolean changesItself(final SpellAbility sa) {
        return sa.hasParam("RaiseCost") || sa.hasParam("ReduceCost") || sa.isPowerUp();
    }

    /**
     * The mana {@code sa} would cost its activating player now, in {@code CostAdjustment.adjust}'s
     * order, from the statics of {@code around} (the battlefield, stack and command zones) and of
     * the card itself. Every card that changed it is added to {@code by}, by name.
     */
    static ManaCost cost(final SpellAbility sa, final List<forge.game.card.Card> around, final java.util.Set<String> by) {
        final forge.game.card.Card host = sa.getHostCard();
        final List<forge.game.card.Card> cards = new ArrayList<>(around);
        if (!cards.contains(host)) { cards.add(host); }
        return costUnder(sa, statics(cards), by);
    }

    /**
     * The same over the cost statics already gathered ({@link #statics}). The ability's own
     * changes come where {@code adjust} takes them: its {@code RaiseCost$} before any static's raise,
     * its {@code ReduceCost$} and its power-up before any static's reduction (Tamiyo's Logbook: "this
     * ability costs {1} less to activate for each other artifact you control").
     */
    static ManaCost costUnder(final SpellAbility sa, final List<forge.game.staticability.StaticAbility> statics, final java.util.Set<String> by) {
        final forge.game.card.Card host = sa.getHostCard();
        final forge.game.cost.Cost raised = sa.getPayCosts().copy();
        if (sa.hasParam("RaiseCost")) {
            final String raise = sa.getParam("RaiseCost");
            final String before = ManaCost.serialize(raised.getTotalMana());
            raised.add(sa.hasSVar(raise)
                    ? new forge.game.cost.Cost(ManaCost.get(forge.game.ability.AbilityUtils.calculateAmount(host, raise, sa)), false)
                    : new forge.game.cost.Cost(raise, false));
            if (!before.equals(ManaCost.serialize(raised.getTotalMana()))) { by.add(host.getName()); }
        }
        for (final forge.game.staticability.StaticAbility st : statics) {
            if (!st.checkMode(forge.game.staticability.StaticAbilityMode.RaiseCost)) { continue; }
            final String before = ManaCost.serialize(raised.getTotalMana());
            forge.game.cost.CostAdjustment.applyRaiseCost(raised, sa, st);
            if (!before.equals(ManaCost.serialize(raised.getTotalMana()))) { by.add(PromptFacts.sourceName(st)); }
        }
        final forge.game.mana.ManaCostBeingPaid paid = new forge.game.mana.ManaCostBeingPaid(raised.getTotalMana());
        final String unreduced = paid.toString();
        int generic = 0;
        if (sa.hasParam("ReduceCost")) {
            final String shards = sa.getParam("ReduceCost");
            final int less = forge.game.ability.AbilityUtils.calculateAmount(host, sa.getParamOrDefault("ReduceAmount", shards), sa);
            if (sa.hasParam("ReduceAmount") && less > 0) {
                paid.subtractManaCost(new ManaCost((shards + " ").repeat(less)));
            } else {
                generic += less;
            }
        }
        if (sa.isPowerUp() && host.enteredThisTurn()) { paid.subtractManaCost(host.getManaCost()); }
        if ((generic > 0 && paid.getUnpaidShards(forge.card.mana.ManaCostShard.GENERIC) > 0) || !unreduced.equals(paid.toString())) { by.add(host.getName()); }
        for (final forge.game.staticability.StaticAbility st : statics) {
            if (!st.checkMode(forge.game.staticability.StaticAbilityMode.ReduceCost)) { continue; }
            if (st.hasParam("UpTo") || !forge.game.cost.CostAdjustment.isRequirementMet(sa, st)) { continue; }
            final String before = paid.toString();
            final int less = forge.game.cost.CostAdjustment.applyReduceCost(st, sa, paid, generic);
            generic += less;
            if (less > 0 || !before.equals(paid.toString())) { by.add(PromptFacts.sourceName(st)); }
        }
        paid.decreaseGenericMana(generic);
        if (sa.isSpell()) {
            for (final String pip : sa.getPipsToReduce()) {
                paid.decreaseShard(forge.card.mana.ManaCostShard.parseNonGeneric(pip), 1);
            }
        }
        for (final forge.game.staticability.StaticAbility st : statics) {
            if (!st.checkMode(forge.game.staticability.StaticAbilityMode.SetCost)) { continue; }
            final String before = paid.toString();
            forge.game.cost.CostAdjustment.applySetCost(st, sa, paid);
            if (!before.equals(paid.toString())) { by.add(PromptFacts.sourceName(st)); }
        }
        return paid.toManaCost();
    }
}
