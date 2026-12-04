/*
 * hadoku-cardtable: which combat rule a declaration Forge refuses breaks.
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

import java.util.List;
import java.util.Map;
import java.util.Set;

import org.apache.commons.lang3.tuple.Pair;

import forge.game.GameEntity;
import forge.game.card.Card;
import forge.game.card.CardLists;
import forge.game.combat.AttackConstraints;
import forge.game.combat.AttackRequirement;
import forge.game.combat.AttackRestriction;
import forge.game.combat.AttackRestrictionType;
import forge.game.combat.Combat;
import forge.game.combat.CombatUtil;
import forge.game.player.Player;
import forge.game.staticability.StaticAbilityBlockRestrict;
import forge.game.staticability.StaticAbilityCantAttackBlock;

/**
 * Which rule a combat declaration breaks, for a declaration Forge refuses: forge-wire's {@code CombatRefusalSchema},
 * which the seat says as a mistake. Read off Forge's own constraints in the order Forge's own explanations take
 * them, never off its text: an attack as {@code CombatExplainer.explainInvalidAttack} walks its
 * {@code AttackConstraints} (the attack as a whole, each attacker's restrictions, then what must attack), a block as
 * {@code CombatUtil.validateBlocks} returns its first failure (what must block, then
 * {@code validateBlockRestrictions}: a blocker that can't block alone, the most blockers, an attacker's number of
 * blockers, too few or too many by {@code StaticAbilityCantAttackBlock.getMinMaxBlocker}, the bounds
 * {@code canAttackerBeBlockedWithAmount} itself reads).
 */
final class CombatRefusal {
    private CombatRefusal() { }

    /** The rule {@code combat}'s declared attack breaks; call it only for an attack Forge refuses. */
    static String ofAttack(final Combat combat) {
        final AttackConstraints constraints = combat.getAttackConstraints();
        final Map<Card, GameEntity> declared = combat.getAttackersAndDefenders();
        if (!constraints.getGlobalRestrictions().isLegal(declared)) { return "attack"; }
        for (final Map.Entry<Card, GameEntity> e : declared.entrySet()) {
            final AttackRestriction restriction = constraints.getRestrictions().get(e.getKey());
            if (restriction == null) { continue; }
            if (!restriction.canAttack(e.getValue())) { return "attack"; }
            final Set<AttackRestrictionType> violated = restriction.getViolation(declared);
            if (violated.contains(AttackRestrictionType.ONLY_ALONE)) { return "attack-only-alone"; }
            if (!violated.isEmpty()) { return "attack-not-alone"; }
        }
        // A creature that has to attack and stayed home, where a legal attack has it attack: one sent at another
        // defender than its requirement names is the plain refusal.
        final Map<Card, GameEntity> best = constraints.getLegalAttackers().getLeft();
        for (final Map.Entry<Card, AttackRequirement> e : constraints.getRequirements().entrySet()) {
            final AttackRequirement requirement = e.getValue();
            final Card card = e.getKey();
            if (requirement.hasRequirement() && declared.get(card) == null
                    && requirement.countOwnViolations(null) > requirement.countOwnViolations(best.get(card))) {
                return "must-attack";
            }
        }
        return "attack";
    }

    /** The rule {@code defending}'s declared block breaks, given Forge's refusal of it ({@code CombatUtil.validateBlocks}). */
    static String ofBlock(final Combat combat, final Player defending, final String refusal) {
        final List<Card> blockers = CardLists.filterControlledBy(combat.getAllBlockers(), defending);
        // validateBlocks asks what must block first, and answers the restrictions' verdict only when that holds.
        if (!refusal.equals(CombatUtil.validateBlockRestrictions(combat, defending, blockers))) { return "must-block"; }
        for (final Card blocker : blockers) {
            final boolean cantBlockAlone = blocker.hasKeyword("CARDNAME can't attack or block alone.") || blocker.hasKeyword("CARDNAME can't block alone.");
            if (blockers.size() < 2 && cantBlockAlone) { return "block-not-alone"; }
            if (blockers.size() < 3 && blocker.hasKeyword("CARDNAME can't block unless at least two other creatures block.")) { return "block-not-alone"; }
            if (blocker.hasKeyword("CARDNAME can't block unless a creature with greater power also blocks.")
                    && blockers.stream().noneMatch(other -> other.getNetPower() > blocker.getNetPower())) {
                return "block-not-alone";
            }
        }
        if (blockers.size() > StaticAbilityBlockRestrict.blockRestrictNum(defending)) { return "block"; }
        for (final Card attacker : combat.getAttackers()) {
            final int count = combat.getBlockers(attacker).size();
            if (count == 0) { continue; }
            final Pair<Integer, Integer> minMax = StaticAbilityCantAttackBlock.getMinMaxBlocker(attacker, combat.getDefenderPlayerByAttacker(attacker));
            if (count < minMax.getLeft()) { return "block-too-few"; }
            if (count > minMax.getRight()) { return "block-too-many"; }
        }
        return "block";
    }
}
