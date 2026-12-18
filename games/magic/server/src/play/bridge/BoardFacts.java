/*
 * hadoku-cardtable: the bridge's board facts.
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

import forge.card.CardRules;
import forge.card.CardTypeView;
import forge.card.ICardFace;
import forge.game.Game;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.spellability.TargetChoices;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.net.DeltaPacket;
import forge.player.PlayerControllerHuman;
import forge.trackable.TrackableProperty;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Facts about the live board that Forge's wire does not carry, read off the server's own
 * {@code Game}: what the stack says and targets, printed types and power, what can and cannot
 * block, met conditions, effect and token sources, waiting effects and pending triggers; and a
 * delta packet as JSON.
 */
final class BoardFacts {
    private BoardFacts() { }

    static JsonObject objectTable(final Game game, final Map<Integer, Map<TrackableProperty, Object>> m) {
        final JsonObject out = new JsonObject();
        for (final Map.Entry<Integer, Map<TrackableProperty, Object>> e : m.entrySet()) {
            final int deltaKey = e.getKey();
            final JsonObject props = new JsonObject();
            props.addProperty("_type", DeltaPacket.getTypeFromDeltaKey(deltaKey));
            props.addProperty("_id", DeltaPacket.getIdFromDeltaKey(deltaKey));
            final boolean stackItem = DeltaPacket.getTypeFromDeltaKey(deltaKey) == DeltaPacket.TYPE_STACK_ITEM_VIEW;
            final boolean card = DeltaPacket.getTypeFromDeltaKey(deltaKey) == DeltaPacket.TYPE_CARD_VIEW;
            final int id = DeltaPacket.getIdFromDeltaKey(deltaKey);
            for (final Map.Entry<TrackableProperty, Object> pe : e.getValue().entrySet()) {
                final TrackableProperty p = pe.getKey();
                final Object v = stackItem && p == TrackableProperty.Description ? liveStackText(game, id, pe.getValue())
                        : card && p == TrackableProperty.ChosenCards && spentChoice(game, id) ? List.of()
                        : card && p == TrackableProperty.ExiledWith && pe.getValue() instanceof Integer keeper && heldForNothing(game, id, keeper) ? null
                        : pe.getValue();
                props.add(p.name(), BridgeJson.encode(v));
            }
            // DeltaSyncManager never puts a propertyless object in either map (:257, :281).
            if (props.size() > 2) {
                out.add(String.valueOf(Integer.toUnsignedLong(deltaKey)), props);
            }
        }
        return out;
    }

    /**
     * Whether the cards card {@code id} chose are only what an effect of it chose while it resolved:
     * nothing the card has that lasts (a static ability, a trigger, a replacement, an activated
     * ability, or a count one of them names) reads its chosen cards. Forge keeps a card's
     * {@code ChosenCards} until a {@code Cleanup} clears them ({@code ClearChosenCard}), and a
     * {@code ChooseCard} whose card never clears them leaves the last card it picked on the card for
     * good (Atraxa, Grand Unifier's last per-type pick; {@code CardDetailUtil} shows it as
     * "(chosen card: …)"), so Atraxa would wear a pill of her last pick once she resolves. Such a
     * choice is bookkeeping, so the board is sent none
     * of it ({@link #objectTable}); one a lasting ability reads (Tyrannical Pitlord's, Koh's) is a
     * fact about the permanent and is sent. False when the card cannot be read.
     */
    static boolean spentChoice(final Game game, final int id) {
        final forge.game.card.Card c = game == null ? null : game.findById(id);
        if (c == null) { return false; }
        try {
            for (final forge.game.CardTraitBase t : lasting(c)) {
                for (final String value : t.getMapParams().values()) {
                    if (readsChosenCard(value)) { return false; }
                    final String named = c.hasSVar(value) ? c.getSVar(value) : null;
                    if (named != null && !named.startsWith("DB$") && readsChosenCard(named)) { return false; }
                }
            }
            return true;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] spentChoice: could not read card " + id + " (" + ex + "); its chosen cards are sent");
            return false;
        }
    }

    private static boolean readsChosenCard(final String text) {
        return text.contains("ChosenCard");
    }

    /** What a card has that lasts: its static abilities, triggers, replacements and activated abilities. */
    private static List<forge.game.CardTraitBase> lasting(final forge.game.card.Card c) {
        final List<forge.game.CardTraitBase> out = new ArrayList<>();
        out.addAll(c.getStaticAbilities());
        out.addAll(c.getTriggers());
        out.addAll(c.getReplacementEffects());
        for (final SpellAbility sa : c.getSpellAbilities()) { if (sa.isActivatedAbility()) { out.add(sa); } }
        return out;
    }

    /**
     * Whether the face-up card {@code id}'s {@code ExiledWith}, the card {@code keeper} that exiled it,
     * is bookkeeping: {@code keeper} never reads what it exiled ({@link #readsWhatItExiled}). Forge names
     * the card that exiled it on every card an effect or a cost exiles, and the board draws each face-up
     * one as a chip on that permanent, so Food Chain's cost and Lion Sash's graveyard exile would wear
     * chips for cards they never look at again. Such a link is sent as none ({@link #objectTable}), as a
     * spent chosen card is ({@link #spentChoice}). A face-down card always keeps its keeper: the board
     * tucks it under that permanent. False when either card cannot be found.
     */
    private static boolean heldForNothing(final Game game, final int id, final int keeper) {
        final forge.game.card.Card c = game == null ? null : game.findById(id);
        return c != null && !c.isFaceDown() && !readsWhatItExiled(game, keeper);
    }

    /**
     * Whether anything card {@code keeperId} has that lasts reads what it exiled: a param that names
     * it ({@code Defined$ ExiledWith}, {@code ExiledWith$Amount}, {@code Creature.ExiledWithSource}),
     * or an exile that lasts until something happens ({@code Duration$ UntilHostLeavesPlay}), in the
     * trait or in any SVar it names, followed through the SVars those name (Banisher Priest's exile is
     * its trigger's {@code TrigExile}, Oblivion Ring's return its {@code TrigReturn}). Food Chain's
     * {@code Exiled$CardManaCost} reads the cost it paid, not what it holds. True when the card cannot
     * be found or read, so its link is sent.
     */
    static boolean readsWhatItExiled(final Game game, final int keeperId) {
        final forge.game.card.Card c = game == null ? null : game.findById(keeperId);
        if (c == null) { return true; }
        try {
            final Set<String> seen = new HashSet<>();
            for (final forge.game.CardTraitBase t : lasting(c)) {
                if (readsExiled(c, t.getMapParams(), seen)) { return true; }
            }
            return false;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] readsWhatItExiled: could not read card " + keeperId + " (" + ex + "); what it exiled names it");
            return true;
        }
    }

    private static boolean readsExiled(final forge.game.card.Card c, final Map<String, String> params, final Set<String> seen) {
        if ("Exile".equals(params.get("Destination")) && params.getOrDefault("Duration", "").startsWith("Until")) { return true; }
        for (final String value : params.values()) {
            if (value.contains("ExiledWith")) { return true; }
            if (c.hasSVar(value) && seen.add(value)
                    && readsExiled(c, forge.util.FileSection.parseToMap(c.getSVar(value), forge.util.FileSection.DOLLAR_SIGN_KV_SEPARATOR), seen)) {
                return true;
            }
        }
        return false;
    }

    /**
     * A stack item's description as every seat reads it: Forge's own, without the bracket a
     * trigger's ends in. {@code WrappedAbility.getStackDescription} appends
     * {@code " [" + Trigger.getImportantStackObjects + "]"}, the objects Forge's own debug view
     * tracks for the trigger ("Damage Source: Dragonlord Ojutai, Damaged: Bella, Amount: 6",
     * "Zone Changer: …", "Phase: …"). The trigger's text, what it remembered and its targets stay.
     * The bracket is rebuilt from the same trigger and taken off only when the description ends in
     * exactly it, so any other text reaches the seat as Forge wrote it. The two readers: the
     * {@code Description} of every stack item a packet carries ({@link #objectTable}) and the
     * resolving item an ask names as its source ({@code askSource}).
     */
    static String stackText(final SpellAbilityStackInstance si) {
        return withoutTriggerObjects(si.getSpellAbility(), si.getStackDescription());
    }

    /**
     * {@code said}, a text Forge wrote for {@code sa}, without the bracket of trigger objects
     * {@code WrappedAbility} ends its text in ({@link #stackText}), when it ends in exactly it.
     * Read for a stack item's text and for the ability text an input writes into its prompt
     * ({@code promptParts}: {@code WrappedAbility.toString} ends in the same bracket).
     */
    static String withoutTriggerObjects(final SpellAbility sa, final String said) {
        if (!(sa instanceof WrappedAbility wrapped) || wrapped.getTrigger() == null) { return said; }
        final String important = wrapped.getTrigger().getImportantStackObjects(wrapped);
        final String note = " [" + important + "]";
        return !important.isEmpty() && said.endsWith(note) ? said.substring(0, said.length() - note.length()) : said;
    }

    /**
     * {@link #stackText} for the live stack item {@code id}, or Forge's {@code Description} as the
     * packet has it when the item is no longer on the live stack (it resolved before the packet was
     * read, and no seat draws it again).
     */
    static Object liveStackText(final Game game, final int id, final Object forge) {
        if (game == null) { return forge; }
        for (final SpellAbilityStackInstance si : game.getStack()) {
            if (si.getId() == id) { return stackText(si); }
        }
        return forge;
    }

    /**
     * What each stack item targets, when that target is itself
     * ANOTHER item on the stack (a spell counter-targeting a spell, or an
     * ability targeting an ability).
     *
     * <p>Not a {@code TrackableProperty}: {@code forge/} is stock upstream
     * (AGENTS.md — "Don't modify `forge/` until the fork exists"), so this
     * bridge does not get to add a 215th constant to that enum, and
     * {@code StackItemView}'s own {@code TargetCards}/{@code TargetPlayers}
     * (the two collections it DOES publish) are typed
     * {@code CardViewCollectionType}/{@code PlayerViewCollectionType} —
     * {@code TargetChoices.getTargetSpells()} is a disjoint third arm neither
     * one carries, confirmed against the real jar by
     * {@code scenario-w46-b-counterspell.jvm.test.ts}. So this method reads
     * the live {@code Game}'s own {@code MagicStack} directly and sends the
     * pairing as a SIBLING
     * of {@code packet}/{@code gameView} in the frame's own payload —
     * additive to the envelope (`games/magic/packages/forge-wire/src/tier-c.ts`'s
     * {@code StackTargetSpellsSchema}), not to {@code STATE_PROPERTIES}.
     *
     * <p>One pair per stack item that targets another stack item, from the
     * item's own targets or any sub-instance's ({@link #stackTargetOf}):
     * Forge's own stack-target ask ({@code TargetSelection.chooseCardFromStack})
     * offers one choice at a time, so a real game never has a second one to
     * lose by keeping only the first match.
     */
    static JsonArray stackTargetSpellsJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        final Map<SpellAbility, Integer> owner = new HashMap<>();
        for (final SpellAbilityStackInstance si : game.getStack()) {
            owner.put(si.getSpellAbility(), si.getId());
        }
        for (final SpellAbilityStackInstance si : game.getStack()) {
            final Integer toId = stackTargetOf(si, owner);
            if (toId != null) {
                final JsonArray pair = new JsonArray();
                pair.add(si.getId());
                pair.add(toId);
                out.add(pair);
            }
        }
        return out;
    }

    /**
     * The card that set each triggered stack item off, when it is not the item's own card: the
     * attacker a "whenever a creature attacks" trigger acts on, the creature an "enters" or "dies"
     * trigger was for. Forge acts on it through the trigger's own triggering objects ({@code
     * Defined$ TriggeredAttackerLKICopy}), never a target, so {@code StackItemView} carries
     * nothing that links two identical triggers to their two creatures (Jace, Architect of Thought's
     * +1 meeting two attackers would draw two chips that look like one). As
     * {@code [stackItemId, cardId]} pairs, one per such card ({@link #triggeredByIds}).
     */
    static JsonArray stackTriggeredByJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        for (final SpellAbilityStackInstance si : game.getStack()) {
            for (final JsonElement id : triggeredByIds(game, si.getSpellAbility())) {
                final JsonArray pair = new JsonArray();
                pair.add(si.getId());
                pair.add(id.getAsInt());
                out.add(pair);
            }
        }
        return out;
    }

    /**
     * The cards among {@code sa}'s triggering objects that a player can point at: each one Forge
     * names on its own (a {@code Card} value, never a batch, whose one trigger already says it is
     * for all of them), not the trigger's own card, and on a battlefield or in a graveyard now.
     * Empty for anything that is not a trigger.
     */
    static JsonArray triggeredByIds(final Game game, final SpellAbility sa) {
        final JsonArray out = new JsonArray();
        if (sa == null || !sa.isTrigger() || sa.getHostCard() == null) { return out; }
        final Set<Integer> seen = new java.util.LinkedHashSet<>();
        for (final Object value : sa.getTriggeringObjects().values()) {
            if (!(value instanceof forge.game.card.Card card) || card.getId() == sa.getHostCard().getId()) { continue; }
            final forge.game.card.Card now = game.getCardState(card, null);
            if (now == null || now.getZone() == null) { continue; }
            final ZoneType zone = now.getZone().getZoneType();
            if ((zone == ZoneType.Battlefield || zone == ZoneType.Graveyard) && seen.add(now.getId())) { out.add(now.getId()); }
        }
        return out;
    }

    /**
     * The first other stack item {@code si} targets, read down its whole
     * sub-instance chain: a charm's or a Command's chosen mode is a
     * sub-ability ({@code CharmEffect.chainAbilities}), so its targets sit on
     * {@code si.getSubInstance()}, never on {@code si} itself.
     *
     * <p>Two disjoint ways a stack item names another: {@code TargetChoices}
     * (an actual target, chosen by whoever cast or activated it — a
     * counterspell) or a Counter effect's own {@code Defined$} victim (named
     * by Forge's own triggering/remembered-object machinery, never chosen —
     * ward's generated trigger: {@code CardFactoryUtil.java}, "{@code DB$
     * Counter | Defined$ TriggeredSourceSA | ...}"). Both are read here so
     * the wire carries the pairing either way; {@link #counterDefinedTargetOf}
     * is the second arm.
     */
    private static Integer stackTargetOf(final SpellAbilityStackInstance si, final Map<SpellAbility, Integer> owner) {
        for (SpellAbilityStackInstance at = si; at != null; at = at.getSubInstance()) {
            final TargetChoices tc = at.getTargetChoices();
            if (tc != null) {
                for (final SpellAbility targetSa : tc.getTargetSpells()) {
                    final Integer toId = owner.get(targetSa);
                    if (toId != null) { return toId; }
                }
            }
            final Integer definedToId = counterDefinedTargetOf(at.getSpellAbility(), owner);
            if (definedToId != null) { return definedToId; }
        }
        return null;
    }

    /**
     * A {@code ApiType.Counter} ability's own {@code Defined$} victim, when
     * that victim is itself a spell/ability still on the stack — the shape
     * ward's trigger uses (and any other Counter-on-Defined effect: a
     * triggered ability's {@code Remembered}/{@code Triggered*} reference),
     * never a target a player chose. Resolved with Forge's own
     * {@code AbilityUtils.getDefinedSpellAbilities} — the same call
     * {@code CounterEffect.resolve} itself makes — never by matching the
     * card's name or its keyword text.
     */
    private static Integer counterDefinedTargetOf(final SpellAbility ability, final Map<SpellAbility, Integer> owner) {
        if (ability == null || ability.getApi() != ApiType.Counter || !ability.hasParam("Defined")) { return null; }
        for (final SpellAbility victim : AbilityUtils.getDefinedSpellAbilities(ability.getHostCard(), ability.getParam("Defined"), ability)) {
            final Integer toId = owner.get(victim);
            if (toId != null) { return toId; }
        }
        return null;
    }

    /**
     * One of the bridge's own reads of Forge beside a frame, or null when it throws: the frame goes without
     * it. The bridge reads Forge's live objects from a seat's thread while the game thread moves them, and
     * one read that threw took the whole frame with it — an optional replacement's confirm (a dredge) was
     * never sent its question. Said on stderr, which the host logs
     * (`host.ts`'s `bridgeDiagnostics`).
     */
    static <T> T orNull(final String what, final java.util.function.Supplier<T> read) {
        try {
            return read.get();
        } catch (final RuntimeException e) {
            System.err.println("[bridge] " + what + " could not be read (" + e + "); the frame goes without it");
            return null;
        }
    }

    /** A step the bridge takes before a frame, skipped when it throws so the frame still goes; see {@link #orNull}. */
    static void guarded(final String what, final Runnable step) {
        try {
            step.run();
        } catch (final RuntimeException e) {
            System.err.println("[bridge] " + what + " failed (" + e + "); the frame goes without it");
        }
    }

    /** The bridge's own facts beside a state frame's packet: what each stack item targets on the stack, the triggers still to go on it, what resolved abilities left waiting, who made each token, and which creatures can't block. */
    static void addStackFacts(final Game game, final JsonObject payload) {
        // The stack is walked off the game thread, and what it targets is resolved through Forge's own
        // ability reads (`stackTargetOf`): a state frame never waits on them.
        final JsonArray stackTargets = orNull("stackTargetSpells", () -> stackTargetSpellsJson(game));
        if (stackTargets != null) { payload.add("stackTargetSpells", stackTargets); }
        final JsonArray triggeredBy = orNull("stackTriggeredBy", () -> stackTriggeredByJson(game));
        if (triggeredBy != null) { payload.add("stackTriggeredBy", triggeredBy); }
        final JsonArray pending = pendingTriggersJson(game);
        if (pending != null) { payload.add("pendingTriggers", pending); }
        final JsonArray effects = waitingEffectsJson(game);
        if (effects != null) { payload.add("waitingEffects", effects); }
        final JsonArray effectSources = orNull("effectSources", () -> effectSourcesJson(game));
        if (effectSources != null) { payload.add("effectSources", effectSources); }
        final JsonArray tokens = tokenSourcesJson(game);
        if (tokens != null) { payload.add("tokenSources", tokens); }
        final JsonArray keywordSources = orNull("keywordSources", () -> KeywordGrants.json(game));
        if (keywordSources != null) { payload.add("keywordSources", keywordSources); }
        final JsonArray cantBlock = cantBlockJson(game);
        if (cantBlock != null) { payload.add("cantBlock", cantBlock); }
        final JsonArray canBlockPairs = canBlockJson(game);
        if (canBlockPairs != null) { payload.add("canBlock", canBlockPairs); }
        final JsonArray printedTypes = printedTypesJson(game);
        if (printedTypes != null) { payload.add("printedTypes", printedTypes); }
        final JsonArray printedPT = printedPTJson(game);
        if (printedPT != null) { payload.add("printedPT", printedPT); }
        final JsonArray conditionMet = conditionMetJson(game);
        if (conditionMet != null) { payload.add("conditionMet", conditionMet); }
        final JsonArray abilityCosts = orNull("abilityCosts", () -> abilityCostsJson(game));
        if (abilityCosts != null) { payload.add("abilityCosts", abilityCosts); }
    }

    /**
     * What each permanent's activated abilities cost now, where that is not what is printed: {@code
     * {card, costs: [{cost, printed, by}]}}, one entry per changed ability in the card's own order,
     * {@code cost} and {@code printed} as {@code ManaCost.serialize} writes a view's, {@code by} the
     * cards that changed it — the permanent itself for its ability's own reduction (Tamiyo's Logbook,
     * {1} less for each other artifact), a static's card for the rest (Heartstone, Suppression Field).
     * Never on the view: Forge's {@code CardView} has a card's mana cost and no ability's. The
     * arithmetic is {@link CostSteps}', as a held spell's is, for the permanent's controller; an
     * ability activated from another zone (channel) is not the permanent's. Each ability is asked as
     * a copy, so nothing the game thread reads is written here. A permanent nothing changes is not
     * named, a face-down one never read. A full snapshot each time.
     *
     * <p>An ability whose cost Forge cannot work out outside its activation is left out and reported
     * once by card; a move under the read fails the whole read, and the frame goes without the field.
     */
    static JsonArray abilityCostsJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        final List<forge.game.card.Card> around = new ArrayList<>(game.getCardsIn(ZoneType.Battlefield));
        around.addAll(game.getCardsIn(ZoneType.Stack));
        around.addAll(game.getCardsIn(ZoneType.Command));
        final List<forge.game.staticability.StaticAbility> statics = CostSteps.statics(around);
        // A static for spells alone (Thalia, a Medallion: most of them) changes no ability, and no ability is copied to ask it.
        statics.removeIf((st) -> "Spell".equals(st.getParam("Type")));
        for (final forge.game.player.Player p : game.getPlayers()) {
            for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Battlefield)) {
                if (c.isFaceDown()) { continue; }
                final JsonArray costs = new JsonArray();
                for (final SpellAbility sa : c.getSpellAbilities()) {
                    if (!sa.isActivatedAbility() || sa.getPayCosts() == null || sa.getRestrictions().getZone() != ZoneType.Battlefield) { continue; }
                    if (statics.isEmpty() && !CostSteps.changesItself(sa)) { continue; }
                    final JsonObject changed = abilityCostChanged(sa, c, p, statics);
                    if (changed != null) { costs.add(changed); }
                }
                if (costs.isEmpty()) { continue; }
                final JsonObject row = new JsonObject();
                row.addProperty("card", c.getId());
                row.add("costs", costs);
                out.add(row);
            }
        }
        return out;
    }

    /** The card names with an ability whose cost Forge threw on, each reported once. */
    private static final Set<String> UNASKABLE_COSTS = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** One ability's {@code {cost, printed, by}} for {@link #abilityCostsJson}, or null when it costs {@code p} what is printed or cannot be asked. */
    private static JsonObject abilityCostChanged(final SpellAbility sa, final forge.game.card.Card c, final forge.game.player.Player p, final List<forge.game.staticability.StaticAbility> statics) {
        try {
            final SpellAbility asked = sa.copy(c, p, true);
            if (asked == null) { return null; }
            asked.setActivatingPlayer(p);
            final java.util.LinkedHashSet<String> by = new java.util.LinkedHashSet<>();
            final String printed = forge.card.mana.ManaCost.serialize(new forge.game.mana.ManaCostBeingPaid(asked.getPayCosts().getTotalMana()).toManaCost());
            final String now = forge.card.mana.ManaCost.serialize(CostSteps.costUnder(asked, statics, by));
            if (now.equals(printed)) { return null; }
            final JsonObject o = new JsonObject();
            o.addProperty("cost", now);
            o.addProperty("printed", printed);
            final JsonArray sources = new JsonArray();
            by.forEach(sources::add);
            o.add("by", sources);
            return o;
        } catch (final java.util.ConcurrentModificationException moved) {
            throw moved;
        } catch (final RuntimeException e) {
            if (UNASKABLE_COSTS.add(c.getName())) {
                System.err.println("[bridge] an ability cost of " + c.getName() + " cannot be asked outside its activation (" + e + ")");
            }
            return null;
        }
    }

    /**
     * The permanents on a battlefield whose type line is not the one printed on them, as
     * {@code [cardId, printedType, printedToken]} ({@code printedType} in the same {@code cardtype}
     * encoding the view's own {@code Type} uses; {@code printedToken} whether the printed card is a
     * token). The view carries only the current line ({@code Type}, {@code CardState.getTypeWithChanges})
     * and the current {@code Token} flag; the printed card is Forge's own too, read here: {@link #printed}.
     * A permanent is named when either differs — a token copy of a card is a token printed as a card,
     * whatever its types. Face-down permanents are left out: their printed line is the hidden face's. A
     * full snapshot each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray printedTypesJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Battlefield)) {
                    if (c.isFaceDown()) { continue; }
                    final Printed printed = printed(c);
                    final JsonElement type = BridgeJson.encode(printed.type());
                    if (type.equals(BridgeJson.encode(c.getType())) && printed.token() == c.isToken()) { continue; }
                    final JsonArray row = new JsonArray();
                    row.add(c.getId());
                    row.add(type);
                    row.add(printed.token());
                    out.add(row);
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] printedTypes: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    /**
     * The creatures on a battlefield whose power or toughness is not the one printed on them, as
     * {@code [cardId, printedPower, printedToughness]}, so the board can mark a number an effect
     * changed. The view carries only the current numbers ({@code Power}, {@code Toughness}); the
     * printed ones are the face's own base ({@code CardState.getBasePowerString}: a copy's is the
     * copied card's, and an effect that SETS power and toughness leaves it alone). It is the state's
     * string, not {@code Card.getBasePowerString}, because the card's falls back to "0" for a face
     * with nothing printed — a planeswalker or a land that is a creature only by an effect (Gideon
     * Blackblade on his turn, a manland) would read as printed 0/0 and draw as buffed. A face with no
     * printed number, or one that is not a number — Tarmogoyf's {@code *}, a characteristic-defining
     * ability — has nothing to compare against and is left out, as are face-down permanents. A full
     * snapshot each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray printedPTJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Battlefield)) {
                    if (c.isFaceDown() || !c.isCreature()) { continue; }
                    final Integer power = integerOrNull(c.getCurrentState().getBasePowerString());
                    final Integer toughness = integerOrNull(c.getCurrentState().getBaseToughnessString());
                    if (power == null || toughness == null) { continue; }
                    if (power == c.getNetPower() && toughness == c.getNetToughness()) { continue; }
                    final JsonArray row = new JsonArray();
                    row.add(c.getId());
                    row.add(power);
                    row.add(toughness);
                    out.add(row);
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] printedPT: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    static Integer integerOrNull(final String s) {
        if (s == null || !s.matches("-?\\d+")) { return null; }
        return Integer.valueOf(s);
    }

    /** A permanent's printed card: its type line, and whether that card is a token. */
    record Printed(CardTypeView type, boolean token) {}

    /**
     * A permanent's printed card: the type of the face it shows before any effect changed it, plus its
     * own characteristic-defining abilities (Changeling's every creature type is printed, CR 604.3).
     * A copy's printed card is the copied one ({@link #printedBase}), so the copy effect's own exception
     * — Phyrexian Metamorph's or Vaultborn Tyrant's "it's an artifact in addition" — reads as the change
     * it is, and a token copy of a card was printed as that card, not as a token.
     */
    static Printed printed(final forge.game.card.Card c) {
        final Printed base = printedBase(c, c.getCurrentStateName(), 0);
        return new Printed(base.type().getTypeWithChanges(c.getChangedCardTypesCharacterDefining()), base.token());
    }

    /**
     * The printed card behind {@code state} on {@code c}, before Layer 4. A permanent that became a copy
     * ({@code CardCloneStates.getOrigin}) is the card it copied, followed through a copy of a copy,
     * bounded so two copies of each other cannot loop; a copy shows its origin's CURRENT face as its own
     * front face ({@code CardFactory.getCloneStates}), so the front face is looked up on the origin as
     * that. A token that was CREATED as a copy ({@code CopyPermanentEffect.getProtoType}: Vaultborn
     * Tyrant, Cackling Counterpart, embalm, myriad) has no origin — its own faces are the copiable values
     * with the exception already in them — but it is built from the copied card's paper card, whose
     * rules are the printed face ({@link #paperFaceType}). Any other card is its own state
     * ({@code getOriginalState}, never a clone's).
     */
    static Printed printedBase(final forge.game.card.Card c, final forge.card.CardStateName state, final int depth) {
        if (c.isCloned() && depth < 8 && c.getCloneStates() instanceof java.util.NavigableMap<Long, forge.game.card.CardCloneStates> clones) {
            final forge.game.card.Card origin = clones.lastEntry().getValue().getOrigin();
            if (origin != null && origin != c) {
                return printedBase(origin, state == forge.card.CardStateName.Original ? origin.getCurrentStateName() : state, depth + 1);
            }
        }
        final forge.item.IPaperCard paper = c.getPaperCard();
        if (c.isToken() && c.getCopiedPermanent() != null && paper != null && paper.getRules() != null) {
            return new Printed(paperFaceType(paper.getRules(), state), paper.isToken());
        }
        final forge.game.card.CardState own = c.getOriginalState(state);
        return new Printed((own != null ? own : c.getState(state)).getType(), c.isToken());
    }

    /** The printed type of {@code state}'s face in {@code rules}: the whole card for its front, the matching part for any other face. */
    static CardTypeView paperFaceType(final CardRules rules, final forge.card.CardStateName state) {
        final ICardFace face = switch (state) {
            case Original -> null;
            case LeftSplit -> rules.getMainPart();
            case RightSplit, Backside, Flipped, Secondary, Meld -> rules.getOtherPart();
            default -> rules.getSpecializeParts() == null ? null : rules.getSpecializeParts().get(state);
        };
        return face != null ? face.getType() : rules.getType();
    }

    /**
     * The creatures on a battlefield that can't block: their ids, by Forge's own rule
     * ({@code CombatUtil.canBlock(Card, true)} — a "can't block" keyword, a {@code CantBlock}
     * static such as Pacifism's, or "can't block alone" with no other creature). {@code nextTurn}
     * leaves tapped and phased-out out of it: the fact is the creature's own restriction, not its
     * state this turn. Never on the view: {@code CardView} has no property for it. A full snapshot
     * each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray cantBlockJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCreaturesInPlay()) {
                    if (!forge.game.combat.CombatUtil.canBlock(c, true)) { out.add(c.getId()); }
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] cantBlock: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    /**
     * Who may block whom, while there is combat: {@code [attackerId, [blockerId, …]]} for every
     * attacker, naming each creature of the player it attacks that could block it by Forge's own pair
     * rule ({@code CombatUtil.canBeBlocked(attacker, combat, defender)} and
     * {@code CombatUtil.canBlock(attacker, blocker)} — protection, flying, "can't be blocked by …",
     * an untapped creature that may block at all). It leaves out what depends on the blocks already
     * assigned (how many a creature may block, lure, menace's count): a block the board moves is
     * taken off first, and Done Blocking still refuses a whole declaration Forge does not accept.
     * Without it the board offered every attacker to every blocker, and {@code InputBlock} refused the
     * illegal pairs without a word. Empty out of combat. A full snapshot each time.
     *
     * <p>Null when combat cannot be read (the game thread moved it under the read): the frame then
     * omits the field and the client keeps what it had.
     */
    static JsonArray canBlockJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            final forge.game.combat.Combat combat = game.getCombat();
            if (combat == null) { return out; }
            for (final forge.game.card.Card attacker : combat.getAttackers()) {
                final forge.game.player.Player defender = combat.getDefenderPlayerByAttacker(attacker);
                if (defender == null) { continue; }
                final JsonArray blockers = new JsonArray();
                if (forge.game.combat.CombatUtil.canBeBlocked(attacker, combat, defender)) {
                    for (final forge.game.card.Card c : defender.getCreaturesInPlay()) {
                        if (forge.game.combat.CombatUtil.canBlock(attacker, c)) { blockers.add(c.getId()); }
                    }
                }
                final JsonArray pair = new JsonArray();
                pair.add(attacker.getId());
                pair.add(blockers);
                out.add(pair);
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] canBlock: could not read combat (" + e + ")");
            return null;
        }
    }

    /** The zones the board draws a card face in. A library is never read; the visibility layer keeps another seat's hand from it. */
    private static final List<ZoneType> DRAWN_ZONES = List.of(ZoneType.Hand, ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile);

    /**
     * The cards the board draws ({@link #DRAWN_ZONES}) whose own conditional ability is on right now —
     * metalcraft with three artifacts, threshold with seven cards in the graveyard, delirium, hellbent,
     * revolt, morbid, raid, ferocious, spell mastery, coven, "as long as you control …". Never on the
     * view: {@code CardView} has no property for it. Every verdict is Forge's own check, on the card's
     * own intrinsic traits ({@link ConditionsOn}), which asks each only in the zones it works in;
     * nothing here knows an ability word or a zone a card's condition belongs to. A full snapshot
     * each time; a face-down card is never read.
     *
     * <p>Null when the cards cannot be read (the game thread moved them under the read): the frame
     * then omits the field and the client keeps what it had. A card whose own check Forge cannot
     * answer outside its resolution (Pulse of the Forge's "that player", with no target yet) stays
     * dark, is reported once, and every other card is still read.
     */
    static JsonArray conditionMetJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(DRAWN_ZONES)) {
                    if (!c.isFaceDown() && metOrUnaskable(c)) { out.add(c.getId()); }
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] conditionMet: could not read the cards (" + e + ")");
            return null;
        }
    }

    /** The card names whose check Forge threw on, each reported once. */
    private static final Set<String> UNASKABLE_CONDITIONS = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** {@link ConditionsOn#met}, with a check Forge throws on read as not met; a move under the read still fails the frame. */
    private static boolean metOrUnaskable(final forge.game.card.Card c) {
        try {
            return ConditionsOn.met(c);
        } catch (final java.util.ConcurrentModificationException moved) {
            throw moved;
        } catch (final RuntimeException e) {
            if (UNASKABLE_CONDITIONS.add(c.getName())) {
                System.err.println("[bridge] condition of " + c.getName() + " cannot be asked outside its resolution (" + e + ")");
            }
            return false;
        }
    }

    /**
     * Which card made each effect card a stack item or a waiting trigger comes from: {@code
     * [effectId, sourceId]}, off {@code Card.getEffectSource}. An effect card is Forge's stand-in for
     * "until your next turn, whenever …" (Jace, Architect of Thought's +1): its trigger's source is the
     * effect, named {@code "<source> (<id>)'s Effect"} with Forge's own card id in it, and drawn
     * nowhere. The chip is named for the card that made it, read off every
     * command zone and every trigger's host, so a trigger still on the stack after its effect ended
     * keeps its source. A full snapshot each time.
     */
    static JsonArray effectSourcesJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        final List<forge.game.card.Card> hosts = new ArrayList<>();
        for (final forge.game.player.Player p : game.getPlayers()) { hosts.addAll(p.getCardsIn(ZoneType.Command)); }
        for (final SpellAbilityStackInstance si : game.getStack()) { hosts.add(si.getSourceCard()); }
        for (final WrappedAbility w : pendingTriggers(game)) { hosts.add(w.getHostCard()); }
        final Set<Integer> seen = new java.util.HashSet<>();
        for (final forge.game.card.Card c : hosts) {
            final forge.game.card.Card source = c == null || !c.isImmutable() ? null : c.getEffectSource();
            if (source == null || source.getId() == c.getId() || !seen.add(c.getId())) { continue; }
            final JsonArray pair = new JsonArray();
            pair.add(c.getId());
            pair.add(source.getId());
            out.add(pair);
        }
        return out;
    }

    /**
     * Which card made each token on a battlefield: {@code [tokenId, sourceId]}, the host of the ability
     * that created it ({@code Card.getTokenSpawningAbility}, set by {@code TokenEffectBase}) — Kalitas,
     * Traitor of Ghet for the Zombie its replacement makes, a planeswalker for its loyalty ability's
     * token. Never on the view: Forge's {@code CardView} has no property for it. A token whose ability
     * Forge does not keep (a copy, a token made by a game rule) is left out. A full snapshot each time.
     *
     * <p>Null when the battlefields cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray tokenSourcesJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Battlefield)) {
                    final SpellAbility made = c.isToken() ? c.getTokenSpawningAbility() : null;
                    final forge.game.card.Card host = made == null ? null : made.getHostCard();
                    if (host == null || host.getId() == c.getId()) { continue; }
                    final JsonArray pair = new JsonArray();
                    pair.add(c.getId());
                    pair.add(host.getId());
                    out.add(pair);
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] tokenSources: could not read the battlefields (" + e + ")");
            return null;
        }
    }

    /**
     * What an ability left waiting on the card that made it, once it resolved: every delayed
     * trigger Forge holds ({@code TriggerHandler}'s private {@code delayedTriggers} and the
     * {@code playerDefinedDelayedTriggers} still to start — Narset Transcendent's -2, "when you cast
     * your next instant or sorcery spell…", lives there until it fires), and every effect in a command
     * zone that names its source ({@code Card.getEffectSource}, an "until end of turn" effect a
     * permanent created). Neither rides the view: a delayed trigger is on no card and on no stack, and
     * an effect card is drawn nowhere. {@code source} is the host card's id, {@code text} Forge's own
     * description; an emblem is a lasting part of its player, not a wait, and is left out.
     *
     * <p>Null when the trigger lists cannot be read (the game thread moved them under the read): the
     * frame then omits the field and the client keeps what it had.
     */
    static JsonArray waitingEffectsJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            final forge.game.trigger.TriggerHandler handler = game.getTriggerHandler();
            final List<forge.game.trigger.Trigger> triggers = new ArrayList<>(handler.getDelayedTriggers());
            triggers.addAll(handler.getPlayerDefinedDelayedTriggers().values());
            for (final forge.game.trigger.Trigger t : triggers) {
                final forge.game.card.Card host = t.getHostCard();
                final String text = t.toString();
                if (host == null || text.isEmpty()) { continue; }
                out.add(waitingEffect(host, text, "trigger"));
            }
            for (final forge.game.player.Player p : game.getPlayers()) {
                for (final forge.game.card.Card c : p.getCardsIn(ZoneType.Command)) {
                    final forge.game.card.Card source = c.getEffectSource();
                    if (!c.isImmutable() || c.isEmblem() || source == null) { continue; }
                    final List<String> said = new ArrayList<>();
                    for (final forge.game.staticability.StaticAbility st : c.getStaticAbilities()) {
                        final String d = st.toString();
                        if (!d.isEmpty()) { said.add(d); }
                    }
                    for (final forge.game.trigger.Trigger t : c.getTriggers()) {
                        final String d = t.toString();
                        if (!d.isEmpty()) { said.add(d); }
                    }
                    out.add(waitingEffect(source, said.isEmpty() ? c.getName() : String.join(" ", said), "effect"));
                }
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] waitingEffects: could not read the delayed triggers (" + e + ")");
            return null;
        }
    }

    private static JsonObject waitingEffect(final forge.game.card.Card source, final String text, final String kind) {
        final JsonObject o = new JsonObject();
        o.addProperty("source", source.getId());
        o.addProperty("text", text);
        o.addProperty("kind", kind);
        return o;
    }

    /**
     * Every seat told the waiting triggers now, with nothing else changed, whenever a question opens
     * while any wait: a batch is formed on the game thread with no trackable property moving, so no
     * delta would carry it before its first question (the order of the batch, its first target). An
     * empty packet, as {@code emitSyntheticMulliganDelta} sends.
     */
    static void broadcastIfWaiting(final MatchContext match) {
        final Game game = match.liveGame();
        try {
            if (game == null || pendingTriggers(game).isEmpty()) { return; }
        } catch (final RuntimeException e) {
            System.err.println("[bridge] broadcastIfWaiting: could not read the waiting triggers (" + e + ")");
            return;
        }
        for (final SeatGui g : match.seatGuis.values()) {
            final JsonObject f = SeatGui.notify("applyDelta");
            final JsonObject payload = new JsonObject();
            payload.add("packet", packetJson(game, new DeltaPacket(-1L, null, null, 0, null)));
            addStackFacts(game, payload);
            f.add("payload", payload);
            g.frame(f);
        }
    }

    /**
     * The triggers Forge has collected but not yet put on the stack: the batch
     * {@code MagicStack.chooseOrderOfSimultaneousStackEntry} hands the controller
     * ({@code activePlayerSAs}, {@code MagicStack.java:878-909}) while
     * {@code PlayerControllerHuman.orderAndPlaySimultaneousSa} asks each one's targets in
     * turn ({@code :2370-2394}), plus the ones still waiting in
     * {@code simultaneousStackEntryList} for their controller's turn at it, both read through
     * the stack's read-only getters. A trigger already on the stack is not
     * pending. {@code current} marks the one whose target question is open.
     *
     * <p>Null when the lists cannot be read (the game thread moved them under the read):
     * the frame then omits the field and the client keeps what it had.
     */
    static JsonArray pendingTriggersJson(final Game game) {
        final JsonArray out = new JsonArray();
        if (game == null) { return out; }
        try {
            for (final WrappedAbility w : pendingTriggers(game)) {
                final JsonObject o = new JsonObject();
                o.addProperty("id", w.getId());
                o.addProperty("hostCard", w.getHostCard().getId());
                o.addProperty("controller", w.getActivatingPlayer() == null ? w.getHostCard().getController().getId() : w.getActivatingPlayer().getId());
                o.addProperty("key", w.yieldKey());
                final JsonArray by = triggeredByIds(game, w);
                if (!by.isEmpty()) { o.add("triggeredBy", by); }
                if (isTargeting(w)) { o.addProperty("current", true); }
                out.add(o);
            }
            return out;
        } catch (final RuntimeException e) {
            System.err.println("[bridge] pendingTriggers: could not read the waiting triggers (" + e + ")");
            return null;
        }
    }

    static List<WrappedAbility> pendingTriggers(final Game game) {
        final forge.game.zone.MagicStack stack = game.getStack();
        final Set<SpellAbility> onStack = new java.util.HashSet<>();
        for (final SpellAbilityStackInstance si : stack) { onStack.add(si.getSpellAbility()); }
        final Set<SpellAbility> waiting = new java.util.LinkedHashSet<>();
        waiting.addAll(new ArrayList<>(stack.getActivePlayerSAs()));
        waiting.addAll(new ArrayList<>(stack.getSimultaneousStackEntryList()));
        final List<WrappedAbility> out = new ArrayList<>();
        for (final SpellAbility sa : waiting) {
            if (sa instanceof WrappedAbility w && !onStack.contains(sa) && w.getHostCard() != null && w.getTrigger() != null) { out.add(w); }
        }
        return out;
    }

    /** Whether {@code w}'s controller has its target question open right now. */
    private static boolean isTargeting(final WrappedAbility w) {
        final forge.game.player.Player who = w.getActivatingPlayer() == null ? w.getHostCard().getController() : w.getActivatingPlayer();
        if (who == null || !(who.getController() instanceof PlayerControllerHuman human)) { return false; }
        final SpellAbility asked = targetedAbility(human);
        return asked != null && (asked == w || asked == w.getWrappedAbility());
    }

    /** The ability {@code human}'s open target selection is for, unwrapped from its trigger; null for any other input. */
    static SpellAbility targetedAbility(final PlayerControllerHuman human) {
        if (!(human.getInputQueue().getInput() instanceof forge.gamemodes.match.input.InputSelectTargets input)) { return null; }
        return input.getSa() instanceof WrappedAbility w ? w.getWrappedAbility() : input.getSa();
    }

    /** One trigger of one card, whichever instance: identical triggers from the same source share it. */
    static String triggerKey(final SpellAbility sa) {
        return sa.getHostCard().getId() + ":" + sa.getTrigger().getId();
    }

    /** The copies of one spell: every copy one effect makes of it shares this. */
    static String copyKey(final forge.game.card.Card original) {
        return "copy:" + original.getId();
    }

    /**
     * How many more copies of {@code original} will still be asked for targets after the one asked now;
     * 0 when that cannot be told.
     *
     * Storm and every other "copy it N times" ({@code CopySpellAbilityEffect.resolve}) makes all its
     * copies at once and hands them to {@code orderAndPlaySimultaneousSa}, which asks each copy's new
     * targets in turn ({@code SpellAbility.setupNewTargets}) and puts it on the stack as it is answered
     * ({@code MagicStack.add}; a copy goes on the stack when it is made, CR 707.10). The effect is the one
     * resolving ({@code MagicStack.getResolvingAbility}), so the copies still to ask are the effect's own
     * count, less the copies of {@code original} already on the stack, less the one open now. A copy made
     * by anything else (an effect that is not the resolving one) is 0, and asked on its own as before.
     */
    static int copiesStillToTarget(final Game game, final forge.game.card.Card original) {
        final forge.game.zone.MagicStack stack = game.getStack();
        final SpellAbility resolving = stack.getResolvingAbility();
        if (resolving == null) { return 0; }
        SpellAbility effect = resolving instanceof WrappedAbility w ? w.getWrappedAbility() : resolving;
        while (effect != null && effect.getApi() != forge.game.ability.ApiType.CopySpellAbility) { effect = effect.getSubAbility(); }
        if (effect == null) { return 0; }
        final int total = effect.hasParam("Amount") ? forge.game.ability.AbilityUtils.calculateAmount(effect.getHostCard(), effect.getParam("Amount"), effect) : 1;
        int answered = 0;
        for (final SpellAbilityStackInstance si : stack) {
            final forge.game.card.Card host = si.getSpellAbility().getHostCard();
            if (host != null && host.isCopiedSpell() && host.getCopiedPermanent() != null && host.getCopiedPermanent().getId() == original.getId()) { answered += 1; }
        }
        return Math.max(0, total - answered - 1);
    }

    static JsonObject packetJson(final Game game, final DeltaPacket p) {
        final JsonObject o = new JsonObject();
        o.addProperty("seq", p.getSequenceNumber());
        o.addProperty("checksum", p.getChecksum());
        final JsonArray cp = new JsonArray();
        if (p.getChecksumProperties() != null) {
            for (final int i : p.getChecksumProperties()) { cp.add(i); }
        }
        o.add("checksumProperties", cp);
        o.add("newObjects", objectTable(game, p.getNewObjects()));
        o.add("objectDeltas", objectTable(game, p.getObjectDeltas()));
        // Deliberately empty — see the class comment.
        o.add("events", new JsonArray());
        return o;
    }
}
