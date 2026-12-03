/*
 * hadoku-cardtable: the facts a seat's prompts carry.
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
import com.google.gson.JsonObject;

import forge.card.MagicColor;
import forge.game.Game;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.phase.PhaseType;
import forge.game.spellability.SpellAbility;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.input.InputPayMana;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * The facts a seat's prompts carry, each a static read of what it is given: what a cost or an effect asks
 * (a sacrifice, a dig's zones, a chosen set's rules, a mana pick's marks), what a card may still do or what forbids
 * it, what a pool or a mana ability can pay, and which of Forge's questions the game thread is asking. None holds
 * a seat's state. {@link SeatGui} puts them on its frames; {@link SeatController} and {@link CostSteps} read a few.
 */
final class PromptFacts {
    private PromptFacts() { }

    /**
     * Whether the open selection for {@code sa} asks this seat what to sacrifice: a sacrifice
     * cost of a spell it casts or an ability it activates, or a sacrifice effect it must obey
     * (an edict, "each player sacrifices a creature").
     *
     * <p>A cost: Forge pushes every cost part it decides onto {@code game.costPaymentStack} for
     * as long as that part is being decided — a sacrifice or discard chosen before the targets
     * ({@code CostPayment.chooseObjectsBeforeTargets}, {@code CostPayment.java:157-178}) and
     * every part paid after them ({@code CostPayment.payCost}, {@code :209-240}) — and a cast
     * or activation goes through both ({@code PlaySpellAbility.java:678}, {@code :685}). A cost asked while an effect resolves (an "unless"
     * cost, {@code payCostDuringAbilityResolve}) visits its parts without it, and its input
     * carries the effect's own ability, so it is never reported. A trigger's cost is left out:
     * declining it is the player's choice. A sacrifice of the source itself is a confirm, not a
     * selection.
     *
     * <p>An effect: {@code SacrificeEffect} asks through {@code choosePermanentsToSacrifice}
     * ({@code SacrificeEffect.java:124-148} → {@code PlayerControllerHuman.choosePermanentsTo}),
     * whose input carries the effect's ability; its {@code Destroy$} form destroys instead and
     * is left out.
     */
    static boolean sacrificeAsked(final Game game, final forge.game.player.Player mine, final SpellAbility sa) {
        final forge.game.zone.CostPaymentStack.Entry top = game.costPaymentStack.peek();
        if (top != null && top.payment().getAbility() == sa) {
            return top.cost() instanceof forge.game.cost.CostSacrifice sacrifice && !sacrifice.payCostFromSource()
                    && !sa.isTrigger() && sa.getActivatingPlayer() == mine;
        }
        return sa.getApi() == forge.game.ability.ApiType.Sacrifice && !sa.hasParam("Destroy");
    }

    /**
     * Whether answering the open TARGET choice with one of its offered cards, as it now
     * stands, would send that card to a graveyard or exile: the class, from the ability's own API
     * and params, never a card name (a replacement effect — regeneration, "can't be destroyed" —
     * could still stop it; this reads intent, the same as the legend rule and a sacrifice choice
     * do). {@code Destroy} ({@code DestroyEffect}) always does. {@code ChangeZone}
     * ({@code ChangeZoneEffect}) covers far more than this — bounce to hand, library, a swap — so
     * only its own {@code Destination} of {@code Graveyard} or {@code Exile} counts. Every other
     * targeted API (a counter, a tap, a pump, a bounce) leaves the card on the battlefield and is
     * not this.
     */
    static boolean leavesBattlefield(final SpellAbility sa) {
        if (sa == null) { return false; }
        final forge.game.ability.ApiType api = sa.getApi();
        if (api == forge.game.ability.ApiType.Destroy) { return true; }
        if (api == forge.game.ability.ApiType.ChangeZone) {
            final String destination = sa.getParam("Destination");
            return "Graveyard".equals(destination) || "Exile".equals(destination);
        }
        return false;
    }

    /** Every text an input writes for its ability, as {@link SeatGui#promptParts} looks for it. */
    static java.util.List<String> abilityTexts(final SpellAbility sa) {
        final java.util.List<String> raw = new java.util.ArrayList<>();
        // Each read alone: an ability Forge cannot describe yet (an optional replacement's, no
        // activating player) throws from `getStackDescription`, and the others still match.
        for (final java.util.function.Supplier<String> read : java.util.List.<java.util.function.Supplier<String>>of(
                sa::toString, () -> sa.getRootAbility().toString(), sa::getStackDescription,
                () -> sa.getPayCosts() == null ? null : sa.getPayCosts().toString())) {
            raw.add(SeatGui.decoration("abilityTexts", read));
        }
        final java.util.List<String> texts = new java.util.ArrayList<>();
        for (final String r : raw) {
            if (r == null) { continue; }
            // `InputSelectTargets` and `InputPayManaOfCostPayment` rewrite these in the whole string.
            final String t = withCardName(r.replace("(Targeting ERROR)", ""), sa.getHostCard());
            for (final String s : new String[] { r, t }) {
                if (s.strip().length() > 1 && !texts.contains(s)) { texts.add(s); }
            }
        }
        return texts;
    }

    /** The letter of the pool's {@code i}th mana type in {@code ManaAtom.MANATYPES}' order: Forge's own short name, {@code C} for colourless. */
    static String poolLetter(final int i) { return forge.card.MagicColor.toShortString(forge.card.mana.ManaAtom.MANATYPES[i]); }

    /** {@link SeatGui#poolHasChoice}'s walk: every way to spend {@code left} on {@code cost}, keeping the sets that spend the most. */
    static void spendPool(final forge.game.mana.ManaCostBeingPaid cost, final int[] left, final int[] used, final forge.game.mana.ManaPool pool,
                                  final java.util.Set<String> ends, final int[] most, final java.util.Set<String> seen) {
        if (!seen.add(java.util.Arrays.toString(used))) { return; }
        boolean spent = false;
        for (int i = 0; i < left.length; i++) {
            if (left[i] == 0) { continue; }
            final forge.game.mana.ManaCostBeingPaid next = new forge.game.mana.ManaCostBeingPaid(cost);
            if (!next.ai_payMana(poolLetter(i), pool)) { continue; }
            spent = true;
            left[i]--;
            used[i]++;
            spendPool(next, left, used, pool, ends, most, seen);
            left[i]++;
            used[i]--;
        }
        if (spent) { return; }
        int n = 0;
        for (final int u : used) { n += u; }
        if (n > most[0]) { most[0] = n; ends.clear(); }
        if (n == most[0]) { ends.add(java.util.Arrays.toString(used)); }
    }

    /**
     * How much of {@code p}'s floating mana the end of the current step would take: what
     * {@code ManaPool.clearPool(true)} would remove now, read without running it. Forge's own
     * {@code ManaPool.willManaBeLostAtEndOfPhase} (what its pass prompt asks) still has a
     * {@code TODO isPersistentMana} and so says "lost" of mana that stays, so this follows
     * {@code clearPool} instead: no loss under a {@code LoseMana} replacement (Upwelling skips it,
     * Kruphix turns it colourless), none of a colour a {@code UnspentMana} static keeps (Omnath,
     * Locus of Mana's green), and none of a mana that is persistent ("until end of turn, you
     * don't lose this mana", outside cleanup) or combat mana (until end of combat).
     * {@code docs/FORGE_ANALYSIS.md} has the file and lines.
     */
    static int manaLostAtStepEnd(final forge.game.player.Player p) {
        try {
            return manaLostNow(p);
        } catch (final RuntimeException e) {
            System.err.println("[bridge] manaLost: could not read the pool (" + e + "); the bar goes without it");
            return 0;
        }
    }

    private static int manaLostNow(final forge.game.player.Player p) {
        if (p == null) { return 0; }
        final forge.game.mana.ManaPool pool = p.getManaPool();
        if (pool.isEmpty()) { return 0; }
        final Game game = p.getGame();
        final java.util.Map<forge.game.ability.AbilityKey, Object> runParams = forge.game.ability.AbilityKey.mapFromAffected(p);
        if (!game.getReplacementHandler().getReplacementList(forge.game.replacement.ReplacementType.LoseMana, runParams, forge.game.replacement.ReplacementLayer.Other).isEmpty()) { return 0; }
        final java.util.Collection<Byte> kept = forge.game.staticability.StaticAbilityUnspentMana.getManaToKeep(p);
        final forge.game.phase.PhaseHandler phase = game.getPhaseHandler();
        final boolean cleanup = phase.is(forge.game.phase.PhaseType.CLEANUP);
        int lost = 0;
        for (final forge.game.mana.Mana mana : pool) {
            if (kept.contains(mana.getColor())) { continue; }
            if (!cleanup && mana.isPersistentMana()) { continue; }
            if (!cleanup && mana.isCombatMana() && !phase.is(forge.game.phase.PhaseType.COMBAT_END)) { continue; }
            lost++;
        }
        return lost;
    }

    /** The {@code CantBeCast} static that forbids every spell of {@code c} to {@code mine}, or null. */
    static forge.game.staticability.StaticAbility forbiddenBy(final forge.game.card.Card c, final forge.game.player.Player mine,
                                                                      final List<forge.game.staticability.StaticAbility> statics) {
        forge.game.staticability.StaticAbility first = null;
        boolean any = false;
        for (final SpellAbility sa : c.getSpells()) {
            any = true;
            sa.setActivatingPlayer(mine);
            final forge.game.card.Card onStack = forge.game.card.CardCopyService.getLKICopy(c);
            onStack.setLKICMC(-1);
            onStack.setLastKnownZone(mine.getGame().getStackZone());
            onStack.setCastFrom(c.getZone());
            onStack.setCastSA(sa);
            final List<forge.game.staticability.StaticAbility> mineToo = new ArrayList<>(statics);
            for (final forge.game.staticability.StaticAbility st : onStack.getStaticAbilities()) {
                if (st.checkConditions(forge.game.staticability.StaticAbilityMode.CantBeCast)) { mineToo.add(st); }
            }
            forge.game.staticability.StaticAbility by = null;
            for (final forge.game.staticability.StaticAbility st : mineToo) {
                if (forge.game.staticability.StaticAbilityCantBeCast.applyCantBeCastAbility(st, sa, onStack, mine)) { by = st; break; }
            }
            if (by == null) { return null; }
            if (first == null) { first = by; }
        }
        return any ? first : null;
    }

    /** The card a static belongs to as its player knows it: an effect's source card (Reflector Mage's effect is Reflector Mage's), else the static's own card. */
    static String sourceName(final forge.game.staticability.StaticAbility st) {
        final forge.game.card.Card host = st.getHostCard();
        return (host.isImmutable() && host.getEffectSource() != null ? host.getEffectSource() : host).getName();
    }

    /** One of a held card's {@code grants}: the keyword as Forge writes it, and the card whose static gives it. */
    static JsonObject grant(final String keyword, final forge.game.staticability.StaticAbility st) {
        final JsonObject g = new JsonObject();
        g.addProperty("keyword", keyword);
        g.addProperty("by", sourceName(st));
        return g;
    }

    /**
     * The keywords a held spell would have once cast, added to {@code grants}: each keyword a
     * continuous static adds to the spells on the stack it affects ({@code AffectedZone$ Stack},
     * {@code AddKeyword$}: Ral, Crackling Wit's emblem, Prismari's "the next instant or sorcery
     * spell you cast this turn has storm"), asked with Forge's own {@code Affected$} test of that
     * static ({@code StaticAbilityContinuous.getAffectedCards}) on a copy of the card cast from
     * hand by this seat ({@code wasCastByYou}, {@code YouCtrl}). A keyword the card already has is
     * not a change and is left out.
     */
    static void onceCast(final forge.game.card.Card c, final SpellAbility sa, final forge.game.player.Player mine,
                                 final List<forge.game.staticability.StaticAbility> onStack, final JsonArray grants) {
        if (onStack.isEmpty()) { return; }
        final forge.game.card.Card cast = forge.game.card.CardCopyService.getLKICopy(c);
        cast.setCastFrom(c.getZone());
        cast.setCastSA(sa);
        final Set<String> given = new java.util.HashSet<>();
        for (final forge.game.staticability.StaticAbility st : onStack) {
            final forge.game.card.Card host = st.getHostCard();
            if (!cast.isValid(st.getParam("Affected").split(","), host.getController(), host, st)) { continue; }
            for (final String keyword : st.getParam("AddKeyword").split(" & ")) {
                final String name = keyword.split(":")[0].trim();
                if (c.hasKeyword(name) || !given.add(name)) { continue; }
                grants.add(grant(name, st));
            }
        }
    }

    /** One mana ability whose result is still a choice: a colour, a combination, or another land's colours. */
    static boolean choosesColour(final JsonObject offered) {
        if (!offered.has("mana")) { return false; }
        final JsonObject m = offered.getAsJsonObject("mana");
        return (m.has("choose") && m.get("choose").getAsString().length() > 1) || m.has("reflects") || m.has("combination");
    }

    /**
     * The creatures that could attack in the combat about to start, when this is ANOTHER
     * player's Beginning of Combat: theirs, untapped, and able to attack by Forge's own
     * {@code CombatUtil.canAttack} (summoning sickness, defender, every static that forbids it).
     * Empty in any other window, which leaves {@code tappers} empty.
     */
    static java.util.List<forge.game.card.Card> couldAttackBeforeAttacks(final Game game, final forge.game.player.Player mine) {
        final forge.game.phase.PhaseHandler ph = game.getPhaseHandler();
        if (ph.isPlayerTurn(mine) || ph.getPhase() != PhaseType.COMBAT_BEGIN) { return java.util.List.of(); }
        final java.util.List<forge.game.card.Card> out = new java.util.ArrayList<>();
        for (final forge.game.card.Card creature : ph.getPlayerTurn().getCreaturesInPlay()) {
            if (!creature.isTapped() && forge.game.combat.CombatUtil.canAttack(creature)) { out.add(creature); }
        }
        return out;
    }

    /** An ability that taps a target creature and can target one of {@code creatures}. */
    static boolean tapsOneOf(final SpellAbility sa, final java.util.List<forge.game.card.Card> creatures) {
        if (creatures.isEmpty() || !sa.usesTargeting()) { return false; }
        if (sa.getApi() != ApiType.Tap && sa.getApi() != ApiType.TapOrUntap) { return false; }
        for (final forge.game.card.Card creature : creatures) {
            if (sa.canTarget(creature)) { return true; }
        }
        return false;
    }

    /**
     * A permanent whose every non-mana ability plays cards it names, and that names none now: a
     * Mosswort Bridge whose hidden card was already played ({@code AB$ Play | Defined$ ExiledWith}).
     * The rules let it be activated to do nothing, so Forge still offers it and the click stays; but
     * it is no reason to hold priority, and no more a play than a Forest (the operator, 2026-11-27).
     */
    static boolean playsOnlyWhatIsGone(final forge.game.card.Card c, final forge.game.player.Player mine) {
        boolean any = false;
        for (final SpellAbility sa : c.getAllPossibleAbilities(mine, true)) {
            if (sa.isManaAbility()) { continue; }
            if (!playsNothing(sa)) { return false; }
            any = true;
        }
        return any;
    }

    /** An ability that only plays the cards its {@code Defined$} names (no target, nothing after), and names none. */
    private static boolean playsNothing(final SpellAbility sa) {
        if (sa.getApi() != ApiType.Play || sa.getSubAbility() != null || sa.usesTargeting() || !sa.hasParam("Defined")) { return false; }
        return AbilityUtils.getDefinedCards(sa.getHostCard(), sa.getParam("Defined"), sa).isEmpty();
    }

    /** A non-mana ability that puts a land onto the battlefield from its controller's library: a fetchland's. */
    static boolean fetchesLand(final SpellAbility sa) {
        for (SpellAbility a = sa; a != null; a = a.getSubAbility()) {
            if (a.getApi() != forge.game.ability.ApiType.ChangeZone || !"Battlefield".equals(a.getParam("Destination"))
                    || a.getParam("Origin") == null || !a.getParam("Origin").contains("Library") || a.getParam("ChangeType") == null) {
                continue;
            }
            // "Land.Basic", "Mountain,Forest": a land, or a land's subtype, before any qualifier.
            for (final String type : a.getParam("ChangeType").split(",")) {
                final String head = type.split("\\.")[0].trim();
                if ("Land".equals(head) || forge.card.CardType.isALandType(head)) { return true; }
            }
        }
        return false;
    }

    /** Priority and payment: the inputs whose actionable set the seat's controller scans ({@link SeatController#lastActionable}). */
    static boolean scansActionable(final Object input) {
        return input instanceof forge.gamemodes.match.input.InputPassPriority || input instanceof InputPayMana;
    }

    /**
     * Whether a question is the colour of mana being made ({@code ManaEffect}'s
     * {@code lblSelectManaProduce}), and not a colour some other effect names (Painter's Servant,
     * Iona): only that one is the mana ring's.
     */
    static boolean producing(final String message) {
        return forge.util.Localizer.getInstance().getMessage("lblSelectManaProduce").equals(message);
    }

    /** A list of colours ({@code PlayerControllerHuman.chooseColorCommon}) as their letters, choice by choice, or null for any other list. */
    static <T> JsonArray colorsOf(final List<T> choices) {
        if (choices == null || choices.isEmpty()) { return null; }
        final JsonArray a = new JsonArray();
        for (final T c : choices) {
            if (!(c instanceof MagicColor.Color color)) { return null; }
            a.add(color == MagicColor.Color.COLORLESS ? "C" : MagicColor.toShortString(color.getColorMask()));
        }
        return a;
    }

    /** The least an open number ask reaches past its minimum (the operator, 2026-10-15: X "should allow going up to 20"). */
    static final int OPEN_NUMBER_REACH = 20;

    /** The highest X {@link SeatGui#affordableX} tries: Forge's own hundred ({@code AbstractGuiGame.getInteger}). */
    static final int MOST_NUMBERS = 100;

    /**
     * The last number Forge listed when {@code choices} is {@code AbstractGuiGame.getInteger}'s cut-off
     * list (an announced X, {@code NumTimes}, a keyword cost's count: the integers {@code min..cutoff},
     * then {@code lblOtherInteger}, behind which Forge asks for any higher number as free text); null for
     * any other list.
     */
    static Integer numberCutoff(final List<?> choices) {
        if (choices == null || choices.size() < 2) { return null; }
        if (!forge.util.Localizer.getInstance().getMessage("lblOtherInteger").equals(choices.get(choices.size() - 1))) { return null; }
        for (int i = 0; i < choices.size() - 1; i++) {
            if (!(choices.get(i) instanceof Integer n) || (i > 0 && n != (Integer) choices.get(i - 1) + 1)) { return null; }
        }
        return (Integer) choices.get(choices.size() - 2);
    }

    /** A pairwise rule: every pair of offered cards {@code clash} says may not be chosen together. */
    static void clashRule(final JsonArray rules, final boolean applies, final String kind,
                                  final List<forge.game.card.Card> cards,
                                  final java.util.function.BiPredicate<forge.game.card.Card, forge.game.card.Card> clash) {
        if (!applies) { return; }
        final JsonArray pairs = new JsonArray();
        for (int i = 0; i < cards.size(); i++) {
            for (int j = i + 1; j < cards.size(); j++) {
                if (!clash.test(cards.get(i), cards.get(j))) { continue; }
                final JsonArray pair = new JsonArray();
                pair.add(cards.get(i).getId());
                pair.add(cards.get(j).getId());
                pairs.add(pair);
            }
        }
        final JsonObject o = new JsonObject();
        o.addProperty("kind", kind);
        o.add("clash", pairs);
        rules.add(o);
    }

    /** A total the chosen cards may not exceed; none when the amount is negative, as Forge reads it. */
    static void totalRule(final JsonArray rules, final SpellAbility sa, final String param, final String kind,
                                  final List<forge.game.card.Card> cards, final java.util.function.ToIntFunction<forge.game.card.Card> amount) {
        if (!sa.hasParam(param)) { return; }
        final int most = AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam(param), sa);
        if (most < 0) { return; }
        final JsonObject o = new JsonObject();
        o.addProperty("kind", kind);
        o.addProperty("atMost", most);
        final JsonObject values = new JsonObject();
        for (final forge.game.card.Card c : cards) { values.addProperty(String.valueOf(c.getId()), amount.applyAsInt(c)); }
        o.add("values", values);
        rules.add(o);
    }

    /** The stack of the server thread parked in {@code ProtocolGuiGame.order}, or empty. */
    static StackTraceElement[] askingStack() {
        return askingStack("order");
    }

    /**
     * The stack of the server thread parked in the host GUI's {@code method}, or empty: Forge's
     * {@code ProtocolGuiGame} asks (its subclass {@code RemoteClientGuiGame} only hosts the network).
     */
    static StackTraceElement[] askingStack(final String method) {
        for (final StackTraceElement[] stack : Thread.getAllStackTraces().values()) {
            for (final StackTraceElement frame : stack) {
                if (forge.gamemodes.net.ProtocolGuiGame.class.getName().equals(frame.getClassName()) && method.equals(frame.getMethodName())) { return stack; }
            }
        }
        return new StackTraceElement[0];
    }

    /**
     * The {@code ChooseCard} parameters a per-type pick may carry: none of them changes who picks, how
     * many, or from what. {@code DB} is the script line's own record type ({@code DB$ ChooseCard}).
     */
    static final java.util.Set<String> EACH_TYPE_PARAMS = java.util.Set.of(
            "DB", "Choices", "ChoiceZone", "ChoiceTitle", "ChoiceTitleAppend", "RememberChosen", "ImprintChosen", "ForgetChosen",
            "SpellDescription", "StackDescription", "AILogic");

    /** {@code text} with Forge's {@code CARDNAME} and {@code NICKNAME} written as {@code host}'s name, as its inputs write them; as it is without a host. */
    static String withCardName(final String text, final forge.game.card.Card host) {
        if (host == null) { return text; }
        final String name = host.getTranslatedName();
        return text.replace("CARDNAME", name).replace("NICKNAME", forge.util.Lang.getInstance().getNickName(name));
    }

    /**
     * A {@code Dig}'s own written text, as its card says it: the {@code SpellDescription} of the
     * dig or of the ability it hangs off, else its trigger's description (Dragonlord Ojutai's dig
     * has none of its own: {@code TrigDig} is the trigger's {@code Execute}). Null when it has
     * neither. The server reads the action the seat takes out of it ({@code arrange.ts}'s
     * {@code digQuestion}).
     */
    static String digText(final SpellAbility dig) {
        final SpellAbility own = dig instanceof WrappedAbility w ? w.getWrappedAbility() : dig;
        for (SpellAbility s = own; s != null; s = s.getParent()) {
            final String said = s.getParam("SpellDescription");
            if (said != null && !said.isBlank()) { return withCardName(said, own.getHostCard()); }
        }
        final String triggered = own.getTrigger() == null ? "" : own.getTrigger().toString();
        return triggered.isBlank() ? null : triggered;
    }

    /** One of a {@code Dig}'s zones, its first card the highest; null for a zone the schema has no word for. */
    static JsonObject digZone(final String zone, final String position, final JsonObject owner) {
        final JsonObject o = new JsonObject();
        switch (ZoneType.smartValueOf(zone)) {
            case Library:
                o.addProperty("zone", "library");
                o.addProperty("end", Integer.parseInt(position) >= 0 ? "top" : "bottom");
                o.addProperty("first", "top");
                break;
            case Graveyard:
                o.addProperty("zone", "graveyard");
                o.addProperty("end", "top");
                o.addProperty("first", "top");
                break;
            case Hand: o.addProperty("zone", "hand"); return o;
            case Exile: o.addProperty("zone", "exile"); return o;
            case Battlefield: o.addProperty("zone", "battlefield"); return o;
            default: return null;
        }
        if (owner != null) { o.add("owner", owner); }
        return o;
    }

    static JsonObject destination(final String zone, final boolean onTop, final boolean firstHighest) {
        final JsonObject o = new JsonObject();
        o.addProperty("zone", zone);
        o.addProperty("end", onTop ? "top" : "bottom");
        o.addProperty("first", firstHighest ? "top" : "bottom");
        return o;
    }

    static Class<?> loaded(final String name) {
        if (!name.startsWith("forge.game.ability.effects.")) { return null; }
        try {
            return Class.forName(name, false, PlayBridge.class.getClassLoader());
        } catch (final ClassNotFoundException e) {
            return null;
        }
    }

    /**
     * Every part of a resolving ability, in the order its script reads: each sub-ability, and the
     * abilities a part runs by name ({@code Repeat}'s {@code RepeatSubAbility}, a choice's
     * {@code Choices}), each once.
     */
    static List<SpellAbility> resolvingParts(final SpellAbility root) {
        final List<SpellAbility> out = new ArrayList<>();
        final java.util.Set<SpellAbility> seen = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        final java.util.ArrayDeque<SpellAbility> todo = new java.util.ArrayDeque<>();
        if (root != null) { todo.push(root); }
        while (!todo.isEmpty()) {
            final SpellAbility sa = todo.pop();
            if (!seen.add(sa)) { continue; }
            out.add(sa);
            final List<SpellAbility> next = new ArrayList<>(sa.getAdditionalAbilities().values());
            for (final List<? extends SpellAbility> list : sa.getAdditionalAbilityLists().values()) { next.addAll(list); }
            if (sa.getSubAbility() != null) { next.add(sa.getSubAbility()); }
            for (int i = next.size() - 1; i >= 0; i--) { todo.push(next.get(i)); }
        }
        return out;
    }

    /**
     * A look ({@code PeekAndReveal}) at a library's top whose resolution goes on to move library
     * cards: Lim-Dûl's Vault puts the five it looked at on the bottom each time its life is paid,
     * Domri Rade puts the creature it looked at into its hand. The look's cards are about to leave
     * the top, so the board's library is not where they are seen. A {@code Dig} that reveals what
     * it digs is no look of this kind (Dark Confidant: its reveal is the Dig's own), so a chain
     * with one says nothing.
     */
    static boolean looksThenMoves(final List<SpellAbility> parts) {
        boolean looked = false;
        for (final SpellAbility sa : parts) {
            final forge.game.ability.ApiType api = sa.getApi();
            if (api == forge.game.ability.ApiType.PeekAndReveal) {
                looked = true;
            } else if (api == forge.game.ability.ApiType.Dig && !sa.hasParam("NoLooking")) {
                return false;
            } else if (looked && (api == forge.game.ability.ApiType.Dig || api == forge.game.ability.ApiType.ChangeZone
                    || api == forge.game.ability.ApiType.Mill || api == forge.game.ability.ApiType.DigUntil)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Forge's {@code Player.assignCompanion} (Player.java:3105) asks for a companion as an optional
     * choice and then moves whatever comes back without checking for none: a "None" threw inside
     * {@code moveTo} and the game thread died, the game frozen at its first frame (the operator,
     * 2026-10-17: "Choose a companion, None. Completely deadlocked the game"). And "None" was all a
     * seat could pick: the companions are sideboard cards, which Forge's net client never tracked
     * ({@code TrackableSerializer.resolve}: "Could not resolve IdRef"), so the list arrived here as
     * nulls. Known by Forge's own message, the one thing this GUI call is given that says what is
     * being chosen.
     */
    static boolean isCompanionChoice(final String title) {
        return title != null && title.equals(forge.util.Localizer.getInstance().getMessage("lblChooseACompanion"));
    }

    /**
     * Each of {@code host}'s {@code listed} abilities that {@code may} name and the offer left out, as a
     * ref with its label and {@code at}, its place among the listed ones in card order.
     */
    static JsonArray withheldOf(final forge.game.card.Card host, final java.util.Set<Integer> offered,
                                        final java.util.function.Predicate<SpellAbility> listed, final java.util.function.Predicate<SpellAbility> may) {
        final JsonArray out = new JsonArray();
        int at = 0;
        for (final SpellAbility sa : host.getSpellAbilities()) {
            if (!listed.test(sa)) { continue; }
            if (!offered.contains(sa.getId()) && may.test(sa)) {
                final JsonObject r = BridgeJson.ref("spellAbility", sa.getId());
                r.addProperty("label", BridgeJson.str(sa.getView().toString()));
                r.addProperty("at", at);
                out.add(r);
            }
            at += 1;
        }
        return out;
    }

    /** An ability activated from the battlefield: what a click on the permanent can play (a cycling or channel land's own is played from the hand). */
    static boolean onBattlefield(final SpellAbility sa) {
        return sa.isActivatedAbility() && (sa.getRestrictions() == null || sa.getRestrictions().getZone() == ZoneType.Battlefield);
    }

    /** A land, or a permanent with a mana ability: a click on it may tap it for mana. */
    static boolean isManaSource(final forge.game.card.Card host) {
        if (host.isLand()) { return true; }
        for (final SpellAbility sa : host.getSpellAbilities()) {
            if (sa.isManaAbility() && onBattlefield(sa)) { return true; }
        }
        return false;
    }

    static final String[] MARKS = { "life", "damage", "cost", "counter", "sacrifice", "tapType", "spendOnly" };

    static JsonObject marksOfPick(final JsonArray offered, final JsonElement reply) {
        if (reply == null || !reply.isJsonObject() || !reply.getAsJsonObject().has("id")) { return null; }
        final int id = reply.getAsJsonObject().get("id").getAsInt();
        for (final JsonElement e : offered) {
            final JsonObject o = e.getAsJsonObject();
            if (o.get("id").getAsInt() != id || !o.has("mana")) { continue; }
            final JsonObject mana = o.getAsJsonObject("mana");
            final JsonObject marks = new JsonObject();
            for (final String k : MARKS) { if (mana.has(k)) { marks.add(k, mana.get(k)); } }
            return marks.size() == 0 ? null : marks;
        }
        return null;
    }

    /**
     * Whether any mana an ability makes pays some part of the open payment, by Forge's own test
     * ({@code ManaCostBeingPaid.isAnyPartPayableWith}): Breeding Pool's {U} pays nothing of Birds of
     * Paradise's {G}, and the ring greys it out. A reflecting source is never judged here.
     */
    static boolean paysAny(final JsonObject mana, final forge.game.mana.ManaCostBeingPaid cost, final forge.game.player.Player payer) {
        if (mana.has("reflects")) { return true; }
        // Any mana pays generic still owed; otherwise only a type the cost still needs, by the test
        // InputPayMana itself uses for what is owed (needsColor; isAnyPartPayableWith read the pool's
        // colour conversions and let Tundra's {U} through for an owed {W}).
        if (cost.getGenericManaAmount() > 0) { return true; }
        final String letters = mana.has("choose") ? mana.get("choose").getAsString() : mana.has("makes") ? mana.get("makes").getAsString() : "";
        for (final char c : letters.toCharArray()) {
            final byte type = c == 'C' ? forge.card.mana.ManaAtom.COLORLESS : MagicColor.fromName(c);
            if (cost.needsColor(type, payer.getManaPool())) { return true; }
        }
        return letters.isEmpty();
    }

    /** {@code owed}: {@link SeatGui#owedInPayment}; an ability that can make some of it offers just those colours, as Forge will. */
    static JsonObject manaOf(final SpellAbility sa, final String owed) {
        final forge.game.spellability.AbilityManaPart mp = sa.getManaPart();
        final forge.game.card.Card host = sa.getHostCard();
        final JsonObject m = new JsonObject();
        if (sa.getApi() == ApiType.ManaReflected) {
            m.addProperty("reflects", true);
        } else if (mp.isComboMana() || mp.isAnyMana()) {
            String choose = (mp.isComboMana() ? mp.getComboColors(sa) : "W U B R G").replace(" ", "");
            final StringBuilder express = new StringBuilder();
            for (final char c : choose.toCharArray()) { if (owed.indexOf(c) >= 0) { express.append(c); } }
            if (express.length() > 0 && !(mp.isComboMana() && sa.hasParam("Amount"))) { choose = express.toString(); }
            m.addProperty("choose", choose);
        } else {
            m.addProperty("makes", mp.mana(sa).replace(" ", ""));
        }
        final int amount = sa.hasParam("Amount") ? AbilityUtils.calculateAmount(host, sa.getParam("Amount"), sa) : 1;
        m.addProperty("amount", amount);
        if (mp.isComboMana() && (amount > 1 || "X".equals(sa.getParam("Amount"))) && !sa.hasParam("Each")) { m.addProperty("combination", true); }
        for (final forge.game.cost.CostPart part : sa.getPayCosts().getCostParts()) {
            if (part instanceof forge.game.cost.CostPartMana cm) {
                if (!cm.getMana().isNoCost()) { m.addProperty("cost", cm.getMana().toString()); }
            } else if (part instanceof forge.game.cost.CostPayLife) {
                m.addProperty("life", part.getAbilityAmount(sa));
            } else if (part instanceof forge.game.cost.CostRemoveCounter rc) {
                m.addProperty("counter", rc.counter.getName().toLowerCase(java.util.Locale.ROOT));
            } else if (part instanceof forge.game.cost.CostSacrifice) {
                m.addProperty("sacrifice", part.payCostFromSource() ? "self" : part.getType());
            } else if (part instanceof forge.game.cost.CostTapType) {
                m.addProperty("tapType", part.getType());
            }
        }
        int damage = 0;
        for (SpellAbility sub = sa.getSubAbility(); sub != null; sub = sub.getSubAbility()) {
            damage += damageToYou(host, sub);
        }
        for (final forge.game.trigger.Trigger t : host.getTriggers()) {
            final forge.game.trigger.TriggerType mode = t.getMode();
            if (mode != forge.game.trigger.TriggerType.Taps && mode != forge.game.trigger.TriggerType.TapsForMana) { continue; }
            final SpellAbility run = t.ensureAbility();
            if (run != null) { damage += damageToYou(host, run); }
        }
        if (damage > 0) { m.addProperty("damage", damage); }
        final String rule = mp.getManaRestrictions();
        if (rule != null && !rule.isEmpty()) { m.addProperty("spendOnly", rule.contains("Creature") ? "creature" : "other"); }
        return m;
    }

    /** Damage this ability deals its controller ({@code DealDamage} with {@code Defined$ You}), or 0. */
    private static int damageToYou(final forge.game.card.Card host, final SpellAbility sa) {
        if (sa.getApi() != ApiType.DealDamage || !"You".equals(sa.getParam("Defined")) || !sa.hasParam("NumDmg")) { return 0; }
        return AbilityUtils.calculateAmount(host, sa.getParam("NumDmg"), sa);
    }
}
