/*
 * hadoku-cardtable: a seat's Forge GUI.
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

import forge.LobbyPlayer;
import forge.card.MagicColor;
import forge.deck.CardPool;
import forge.game.Game;
import forge.game.GameEntityView;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.ability.effects.ChosenSet;
import forge.game.card.CardFaceView;
import forge.game.card.CardView;
import forge.game.phase.PhaseType;
import forge.game.player.DelayedReveal;
import forge.game.player.IHasIcon;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityView;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.match.input.InputPayMana;
import forge.gamemodes.match.YieldUpdate;
import forge.gamemodes.net.NetworkGuiGame;
import forge.interfaces.IGameController;
import forge.item.PaperCard;
import forge.localinstance.skin.FSkinProp;
import forge.player.AutoYieldStore;
import forge.player.PlayerControllerHuman;
import forge.player.PlayerZoneUpdate;
import forge.toolbox.MouseTriggerEvent;
import forge.trackable.TrackableTypes;
import forge.util.FSerializableFunction;
import forge.util.ITriggerEvent;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The client-side {@code IGuiGame} of one human seat. Stock
 * {@link NetworkGuiGame} applies each delta to this client's tracker (we call
 * {@code super}); every method a browser needs is re-emitted as a forge-wire frame.
 */
final class SeatGui extends SeatGuiOffers {
    SeatGui(final MatchContext match, final int seat) {
        super(match, seat);
    }

    // ------------------------------------------------------- the 15 asks

    @Override
    public boolean showConfirmDialog(final String message, final String title, final String yesButtonText,
                                     final String noButtonText, final boolean defaultYes) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("showConfirmDialog", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        f.addProperty("yesButtonText", BridgeJson.str(yesButtonText));
        f.addProperty("noButtonText", BridgeJson.str(noButtonText));
        f.addProperty("defaultYes", defaultYes);
        final JsonElement r = await(ask, f);
        // An abort answers what RemoteClientGuiGame.showConfirmDialog answers for a
        // null reply: the default (RemoteClientGuiGame.java:436).
        return r == PlayBridge.ABORTED ? defaultYes : r.getAsBoolean();
    }

    @Override
    public int showOptionDialog(final String message, final String title, final FSkinProp icon,
                                final List<String> options, final int defaultOption) {
        final String attackRule = attackRefused(options);
        if (attackRule != null) {
            // InputAttack.onOk's warning (#12053): OK, which leaves the attack window open, and the seat says the rule.
            flashRefusal(attackRule);
            return 0;
        }
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("showOptionDialog", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        if (icon == null) { f.add("icon", JsonNull.INSTANCE); } else { f.addProperty("icon", icon.name()); }
        f.add("options", BridgeJson.strings(options));
        f.addProperty("defaultOption", defaultOption);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? defaultOption : r.getAsInt();
    }

    /**
     * The rule a refused attack breaks, when {@code options} are {@code InputAttack.onOk}'s warning dialog's (OK, Show
     * legal attacks) and this seat's open input is that attack; null for any other dialog.
     */
    private String attackRefused(final List<String> options) {
        final Object input = myInput();
        if (!(input instanceof forge.gamemodes.match.input.InputAttack)) { return null; }
        final forge.util.Localizer loc = forge.util.Localizer.getInstance();
        if (!List.of(loc.getMessage("lblOK"), loc.getMessage("lblShowLegalAttacks")).equals(options)) { return null; }
        final forge.game.combat.Combat combat = ((forge.gamemodes.match.input.InputAttack) input).getCombat();
        return combat == null ? "attack" : CombatRefusal.ofAttack(combat);
    }

    @Override
    public String showInputDialog(final String message, final String title, final FSkinProp icon,
                                  final String initialInput, final List<String> inputOptions, final boolean isNumeric) {
        final String number = numberAfterOther;
        numberAfterOther = null;
        if (number != null && isNumeric) { return number; }
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("showInputDialog", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("title", BridgeJson.str(title));
        if (icon == null) { f.add("icon", JsonNull.INSTANCE); } else { f.addProperty("icon", icon.name()); }
        f.addProperty("initialInput", BridgeJson.str(initialInput));
        f.add("inputOptions", BridgeJson.strings(inputOptions));
        f.addProperty("isNumeric", isNumeric);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED || r.isJsonNull() ? null : r.getAsString();
    }

    @Override
    public boolean confirm(final CardView c, final String question, final boolean defaultIsYes, final List<String> options) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("confirm", f);
        f.add("card", BridgeJson.refOrNull(c));
        f.addProperty("question", BridgeJson.str(question));
        f.addProperty("defaultIsYes", defaultIsYes);
        f.add("options", BridgeJson.strings(options));
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? defaultIsYes : r.getAsBoolean();
    }

    /** A choice list as {@code ChoiceOption}s keyed by position; the labels are rendered here. */
    <T> JsonArray choices(final PlayBridge.PendingAsk ask, final String prefix, final List<T> items,
                          final FSerializableFunction<T, String> display) {
        final JsonArray a = new JsonArray();
        if (items == null) { return a; }
        for (int i = 0; i < items.size(); i++) {
            final T item = items.get(i);
            final String key = prefix + i;
            ask.byKey.put(key, item);
            final JsonObject o = new JsonObject();
            o.addProperty("key", key);
            String label;
            try {
                label = display != null ? display.apply(item) : String.valueOf(item);
            } catch (final RuntimeException ex) {
                label = String.valueOf(item);
            }
            o.addProperty("label", BridgeJson.str(label));
            o.add("ref", BridgeJson.refOrNull(item));
            // The card an ability is of: a trigger's label is its words alone, and the state channel
            // carries no SpellAbilityView, so without it the browser cannot say whose it is.
            if (item instanceof SpellAbilityView sa && sa.getHostCard() != null) {
                o.add("host", BridgeJson.ref("card", sa.getHostCard().getId()));
            }
            a.add(o);
        }
        return a;
    }

    @SuppressWarnings("unchecked")
    <T> List<T> byKeys(final PlayBridge.PendingAsk ask, final JsonElement keys) {
        final List<T> out = new ArrayList<>();
        for (final JsonElement k : keys.getAsJsonArray()) {
            final Object o = ask.byKey.get(k.getAsString());
            if (o == null) {
                throw new IllegalArgumentException("reply names key " + k + " that was not offered");
            }
            out.add((T) o);
        }
        return out;
    }

    /**
     * The first of a modal spell's mode questions, as Forge counts them: how many
     * modes this seat picks in all and whose spell they are, or null for any other
     * list. {@link ModeCounts} recorded the count on the game thread just before
     * Forge asked; the spell's card is the abilities' own host. A spell that may pick
     * a mode again ({@code CanRepeatModes}) says so ({@code repeat}), and one whose modes
     * cost pawprints ({@code Pawprint}: Season of Loss) carries each mode's cost
     * ({@code costs}, in the list's order): its count is then the pawprints to spend,
     * which Forge itself spends that way ({@code PlayerControllerHuman.chooseModeForAbility}
     * offers only the modes the pawprints left still pay for).
     */
    private <T> JsonObject modesOf(final List<T> choices) {
        if (choices == null || choices.isEmpty() || !(choices.get(0) instanceof SpellAbilityView sa)) { return null; }
        final PlayerView me = getCurrentPlayer();
        final int[] count = me == null ? null : match.modesPending.remove(me.getId());
        if (count == null || sa.getHostCard() == null) { return null; }
        final JsonObject o = new JsonObject();
        o.addProperty("min", count[0]);
        o.addProperty("max", count[1]);
        o.add("card", BridgeJson.ref("card", sa.getHostCard().getId()));
        if (count[2] == 1) { o.addProperty("repeat", true); }
        final JsonArray costs = pawprintsOf(choices, sa.getHostCard().getId());
        if (costs != null) { o.add("costs", costs); }
        return o;
    }

    /**
     * Each mode's pawprints, in the order of {@code choices}, read off the spell's own modes
     * ({@code Choices} of the host's abilities, by id); null when any mode has none or is not found.
     */
    private <T> JsonArray pawprintsOf(final List<T> choices, final int hostId) {
        final Game game = liveGame();
        final forge.game.card.Card host = game == null ? null : game.findById(hostId);
        if (host == null) { return null; }
        try {
            final Map<Integer, String> paw = new HashMap<>();
            for (final SpellAbility root : host.getSpellAbilities()) {
                for (final forge.game.spellability.AbilitySub mode : root.getAdditionalAbilityList("Choices")) {
                    if (mode.hasParam("Pawprint")) { paw.put(mode.getId(), mode.getParam("Pawprint")); }
                }
            }
            final JsonArray out = new JsonArray();
            for (final T c : choices) {
                final String n = c instanceof SpellAbilityView v ? paw.get(v.getId()) : null;
                if (n == null) { return null; }
                out.add(Integer.parseInt(n));
            }
            return out;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] modes: could not read the modes' pawprints (" + ex + ")");
            return null;
        }
    }

    @Override
    public <T> List<T> getChoices(final String message, final int min, final int max, final List<T> choices,
                                  final List<T> selected, final FSerializableFunction<T, String> display) {
        final Integer cutoff = PromptFacts.numberCutoff(choices);
        if (cutoff != null) { return numberAsk(message, choices, cutoff); }
        // A short X Forge listed whole (an XMax at or under its cutoff) still carries its mark.
        final boolean numbers = choices != null && !choices.isEmpty() && choices.stream().allMatch(c -> c instanceof Integer);
        return choiceAsk(message, min, max, choices, selected, display, numbers ? affordableX(announcing()) : null);
    }

    /** The number a pick above Forge's own list answers the "Other…" entry's numeric follow-up with; null otherwise. */
    private volatile String numberAfterOther;

    /**
     * Forge's cut-off number list as one list of numbers, past its cutoff: the browser draws it as a
     * slider, which has no place for a free-text second step. A mana X reaches the most X this seat
     * can pay ({@link #affordableX}, sent as {@code affordable}), and every list at least
     * {@link PromptFacts#OPEN_NUMBER_REACH} past its minimum, up to the ability's own {@code XMax}. A number
     * Forge listed is answered as itself; one above it is answered through Forge's own "Other…"
     * path ({@link #showInputDialog} gives Forge the number), so Forge still checks it against
     * the true maximum, which only it knows.
     */
    @SuppressWarnings("unchecked")
    private <T> List<T> numberAsk(final String message, final List<T> choices, final int cutoff) {
        final int min = (Integer) choices.get(0);
        final SpellAbility sa = announcing();
        final Integer affordable = affordableX(sa);
        int top = Math.max(cutoff, Math.max(min + PromptFacts.OPEN_NUMBER_REACH, affordable == null ? min : affordable));
        if (affordable != null) { top = Math.min(top, forge.game.ability.AbilityUtils.getAnnouncementBounds(sa, "X").getMaximum()); }
        final List<Integer> numbers = new ArrayList<>();
        for (int n = min; n <= top; n++) { numbers.add(n); }
        final List<Integer> picked = choiceAsk(message, 0, 1, numbers, null, null, affordable == null ? null : Math.min(affordable, top));
        if (picked == null) { return null; }
        if (picked.isEmpty()) { return new ArrayList<>(); }
        final int n = picked.get(0);
        if (n <= cutoff) { return new ArrayList<>(List.of(choices.get(n - min))); }
        numberAfterOther = String.valueOf(n);
        return new ArrayList<>(List.of(choices.get(choices.size() - 1)));
    }

    /** The ability whose number Forge is announcing for this seat right now ({@code PlayerControllerHuman.getAnnouncing}), or null. */
    private SpellAbility announcing() {
        final PlayerControllerHuman human = liveHuman();
        return human == null ? null : human.getAnnouncing();
    }

    /**
     * The most X this seat can pay for {@code sa}, or null when {@code sa} has no X in its mana cost.
     * Its mana cost is tried at each X by Forge's AI payer ({@code ComputerUtilMana.canPayManaCost}) under an AI controller
     * so nothing prompts, leaving out the sources its other costs use (Kessig Wolf Run's own tap). That is the AI's price,
     * not the player's the offer uses ({@code AvailableActions.affordable}): Ancient Tomb or a painland at low life is left
     * out, as {@code ComputerUtilMana.pricingForAPlayer} is package-private in the fork. The game thread waits meanwhile.
     */
    private Integer affordableX(final SpellAbility sa) {
        if (sa == null || sa.getPayCosts() == null) { return null; }
        final forge.game.cost.CostPartMana mana = sa.getPayCosts().getCostMana();
        if (mana == null || mana.getAmountOfX() == 0) { return null; }
        final forge.game.player.Player payer = sa.getActivatingPlayer();
        if (payer == null) { return null; }
        final int[] most = { 0 };
        payer.runWithController(() -> {
            for (int x = 1; x < PromptFacts.MOST_NUMBERS && forge.ai.ComputerUtilMana.canPayManaCost(sa, payer, x, false); x++) { most[0] = x; }
        }, new forge.ai.PlayerControllerAi(payer.getGame(), payer, payer.getOriginalLobbyPlayer()));
        return most[0];
    }

    private <T> List<T> choiceAsk(final String message, final int min, final int max, final List<T> choices,
                                  final List<T> selected, final FSerializableFunction<T, String> display, final Integer affordable) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("getChoices", f);
        f.addProperty("message", BridgeJson.str(message));
        f.addProperty("min", min);
        f.addProperty("max", max);
        if (affordable != null) { f.addProperty("affordable", affordable); }
        if (min == -1 && max == -1) {
            final Boolean staysVisible = revealStaysAtLibraryTop(choices);
            if (staysVisible != null) { f.addProperty("staysVisible", staysVisible); }
            if (revealChoiceFollows(choices)) { f.addProperty("choiceFollows", true); }
        }
        final boolean named = choices != null && !choices.isEmpty() && choices.get(0) instanceof CardFaceView;
        if (named) {
            // A card-name ask (`chooseSingleCardFace`): every face Forge's predicate let
            // through, tens of thousands of them. Each name is its own key, listed once.
            final JsonArray names = new JsonArray();
            for (final T item : choices) {
                final String name = ((CardFaceView) item).getName();
                if (ask.byKey.putIfAbsent(name, item) == null) { names.add(name); }
            }
            f.add("choices", new JsonArray());
            f.add("names", names);
            if (facesAreCards()) {
                final JsonArray faces = new JsonArray();
                for (final JsonElement name : names) {
                    final JsonObject face = new JsonObject();
                    face.add("name", name);
                    faces.add(face);
                }
                f.add("faces", faces);
            }
        } else {
            f.add("choices", choices(ask, "c", choices, display));
            final JsonArray colors = PromptFacts.producing(message) ? PromptFacts.colorsOf(choices) : null;
            if (colors != null) {
                f.add("colors", colors);
                final JsonObject marks = pickedManaMarks != null ? pickedManaMarks : marksOfClicked();
                pickedManaMarks = null;
                if (marks != null) { f.add("manaMarks", marks); }
            }
            final JsonObject modes = modesOf(choices);
            if (modes != null) { f.add("modes", modes); }
            final JsonObject eachType = eachTypeOf(choices);
            if (eachType != null) { f.add("eachType", eachType); }
        }
        final JsonArray sel = new JsonArray();
        if (selected != null && choices != null) {
            for (final T s : selected) {
                final int i = choices.indexOf(s);
                if (i >= 0) { sel.add(named ? ((CardFaceView) s).getName() : "c" + i); }
            }
        }
        f.add("selected", sel);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? null : byKeys(ask, r);
    }

    @Override
    public <T> OrderResult<T> order(final String title, final String top, final int remainingObjectsMin,
                                    final int remainingObjectsMax, final List<T> sourceChoices, final List<T> destChoices,
                                    final CardView referenceCard, final boolean sideboardingMode, final boolean showRememberCheckbox) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("order", f);
        f.addProperty("title", BridgeJson.str(title));
        f.addProperty("top", BridgeJson.str(top));
        f.addProperty("remainingObjectsMin", remainingObjectsMin);
        f.addProperty("remainingObjectsMax", remainingObjectsMax);
        f.add("sourceChoices", choices(ask, "s", sourceChoices, null));
        f.add("destChoices", choices(ask, "d", destChoices, null));
        f.add("referenceCard", BridgeJson.refOrNull(referenceCard));
        f.addProperty("sideboardingMode", sideboardingMode);
        f.addProperty("showRememberCheckbox", showRememberCheckbox);
        // Forge passes the abilities on one side only: the first ask in the source, a re-order in the destination.
        final JsonArray ai = destChoices == null || destChoices.isEmpty() ? aiOrder("s", sourceChoices) : sourceChoices == null || sourceChoices.isEmpty() ? aiOrder("d", destChoices) : null;
        if (ai != null) { f.add("aiOrder", ai); }
        final JsonObject destination = orderDestination(title, top);
        if (destination != null) { f.add("destination", destination); }
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final JsonObject o = r.getAsJsonObject();
        final List<T> ordered = byKeys(ask, o.get("ordered"));
        return new OrderResult<>(ordered, o.get("rememberDecision").getAsBoolean());
    }

    /**
     * The order Forge's AI would stack this seat's simultaneous abilities in ({@code AiController.orderPlaySa}),
     * as the ask's keys with the first resolving first; null when {@code items} are not the pile
     * {@code MagicStack} is ordering right now ({@code getActivePlayerSAs}: a replacement effect order, a
     * library order) or the AI cannot order them.
     *
     * <p>The AI plays its list from the front, so its last item resolves first; the human's answer is
     * played from the end ({@code PlayerControllerHuman.orderAndPlaySimultaneousSa}), so its first item
     * does. Hence the reversal. The game thread waits in the ask meanwhile.
     */
    private <T> JsonArray aiOrder(final String prefix, final List<T> items) {
        if (items == null || items.size() < 2) { return null; }
        final Game game = liveGame();
        if (game == null) { return null; }
        final Map<Integer, SpellAbility> pile = new HashMap<>();
        for (final SpellAbility sa : game.getStack().getActivePlayerSAs()) { pile.put(sa.getId(), sa); }
        final List<SpellAbility> abilities = new ArrayList<>();
        for (final T item : items) {
            if (!(item instanceof SpellAbilityView view)) { return null; }
            final SpellAbility sa = pile.get(view.getId());
            if (sa == null || abilities.contains(sa)) { return null; }
            abilities.add(sa);
        }
        final SpellAbility first = abilities.get(0);
        final forge.game.player.Player seat = first.getActivatingPlayer() != null ? first.getActivatingPlayer() : first.getHostCard().getController();
        try {
            final List<SpellAbility> ordered = new forge.ai.AiController(seat, game).orderPlaySa(new ArrayList<>(abilities));
            if (ordered.size() != abilities.size()) { return null; }
            final JsonArray out = new JsonArray();
            for (int i = ordered.size() - 1; i >= 0; i--) {
                final int at = abilities.indexOf(ordered.get(i));
                if (at < 0) { return null; }
                out.add(prefix + at);
            }
            return out;
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] aiOrder: the AI could not order " + abilities + " (" + ex + ")");
            return null;
        }
    }

    /**
     * Whether a card-name ask's faces are cards to pick from rather than a name to say: Forge's
     * {@code MakeCardEffect} is asking (Booster Tutor's pack, a spellbook, a {@code Choices$} list), whose
     * faces are the cards themselves, a pack and not a catalogue. A {@code ChooseCardNameEffect} names a
     * card, out of a list or out of every card. Read off the game thread parked in the ask, as
     * {@link #eachTypeOf} reads its repeat.
     */
    private static boolean facesAreCards() {
        for (final StackTraceElement frame : PromptFacts.askingStack("getChoices")) {
            if (forge.game.ability.effects.MakeCardEffect.class.getName().equals(frame.getClassName())) { return true; }
        }
        return false;
    }

    /**
     * Where an order's cards go ({@code OrderDestinationSchema}): the zone, its end, and which way
     * the answer's first card lies from the others once there. Null when the items are not cards
     * moving into a library or a graveyard.
     *
     * <p>Forge's caption does not say it. {@code PlayerControllerHuman.orderMoveToZoneList} labels a
     * library order "Closest to top" or "Closest to bottom" from {@code orderedMoveToTopOfLibrary},
     * which reads only {@code LibraryPosition}/{@code RevealedLibraryPosition} — Tezzeret's +1 (a
     * {@code Dig} whose rest go to {@code LibraryPosition2}, -1 by default) is labelled "Closest to
     * top" and goes to the bottom. What that caption does say is how Forge reads the answer: it
     * reverses it exactly when the caption is "Closest to top", then moves the cards one by one to
     * where the effect puts them. Each card moved goes next to the one before it, on the far side
     * from the rest of the zone, so the card moved FIRST ends next to the rest of the library: the
     * lowest of them on top, the highest of them at the bottom.
     *
     * <p>This seat is a network client: the question arrives here off the wire, while the server's
     * game thread that asked it is parked in {@code RemoteClientGuiGame}'s send-and-wait inside
     * the asking method of {@code PlayerControllerHuman}. That thread's stack says which question
     * this is ({@link PromptFacts#askingStack}); for a library order the end is read off the ability doing
     * the moving ({@link #libraryEndIsTop}).
     */
    private JsonObject orderDestination(final String title, final String top) {
        final forge.util.Localizer l = forge.util.Localizer.getInstance();
        final StackTraceElement[] frames = PromptFacts.askingStack();
        String asker = null;
        for (final StackTraceElement frame : frames) {
            if (PlayerControllerHuman.class.getName().equals(frame.getClassName())) { asker = frame.getMethodName(); break; }
        }
        if (asker == null) {
            System.err.println("[bridge] orderDestination: no game thread parked in an order (" + title + " / " + top + ")");
            return null;
        }
        final boolean libraryTop = l.getMessage("lblTopOfLibrary").equals(top);
        switch (asker) {
            case "tuckCardsViaMulligan":
                // Under the library one after another (LondonMulligan.keep: moveToLibrary(c, -1)).
                return PromptFacts.destination("library", false, true);
            case "arrangeForScry":
                if (l.getMessage("lblCardsToPutOnTheBottom").equals(top)) { return PromptFacts.destination("library", false, true); }
                return libraryTop ? PromptFacts.destination("library", true, true) : null;
            case "arrangeForSurveil":
                if (l.getMessage("lblCardsToPutInTheGraveyard").equals(top)) { return PromptFacts.destination("graveyard", true, false); }
                return libraryTop ? PromptFacts.destination("library", true, true) : null;
            case "orderMoveToZoneList":
                if (l.getMessage("lblChooseOrderCardsPutIntoGraveyard").equals(title)) { return PromptFacts.destination("graveyard", true, false); }
                if (!l.getMessage("lblChooseOrderCardsPutIntoLibrary").equals(title)) { return null; }
                final boolean reversed = l.getMessage("lblClosestToTop").equals(top);
                final boolean onTop = libraryEndIsTop(frames, reversed);
                // The first card moved is the answer's last when reversed: next to the library,
                // so the lowest on top, the highest at the bottom.
                return PromptFacts.destination("library", onTop, reversed == onTop);
            default:
                return null;
        }
    }

    /**
     * The rules a set chosen at once must meet ({@code ChooseEntitiesForEffectSchema}'s {@code rules}),
     * read from the ability's own parameters and checked with the same {@code Card} tests
     * {@code ChosenSet.meets} uses, so the seat can grey a card that would break one before Forge
     * refuses the set:
     * <ul>
     * <li>{@code DifferentNames}, {@code DifferentCMC}, {@code DifferentPower}, {@code ShareLandType} (and
     *     their {@code With…} spellings): the pairs of offered cards that may not be chosen together
     *     ({@code clash});</li>
     * <li>{@code WithTotalCMC}, {@code WithTotalPower}: each card's amount and the most the set may total;</li>
     * <li>{@code WithTotalCardTypes}: each card's card types and how many the set needs among them;</li>
     * <li>one card for each of a list of kinds ({@code ChosenSet.named}): the offered cards that fit
     *     each slot and its kind's name, whether the slots must be filled ({@code fill}), and whether
     *     each kind must be a different card ({@code distinct}) or one card may answer several;</li>
     * <li>{@code Exactly}: none, or exactly {@code max}.</li>
     * </ul>
     * Null when there are none, or when an offered card is not a card this seat may see.
     */
    private JsonArray searchRules(final SpellAbility sa, final List<? extends GameEntityView> offered, final int max) {
        final Game game = liveGame();
        final forge.game.player.Player mine = game == null ? null : liveSelf(game);
        if (mine == null) { return null; }
        final List<forge.game.card.Card> cards = new ArrayList<>();
        for (final GameEntityView v : offered) {
            if (!(v instanceof CardView cv) || !cv.canBeShownTo(mine.getView())) { return null; }
            final forge.game.card.Card c = game.findById(cv.getId());
            if (c == null) { return null; }
            cards.add(c);
        }
        final JsonArray rules = new JsonArray();
        PromptFacts.clashRule(rules, ChosenSet.differentNames(sa), "differentNames", cards, (a, b) -> a.sharesNameWith(b));
        PromptFacts.clashRule(rules, sa.hasParam("DifferentCMC"), "differentManaValues", cards, (a, b) -> a.sharesCMCWith(b));
        PromptFacts.clashRule(rules, ChosenSet.differentPowers(sa), "differentPowers", cards, (a, b) -> a.getNetPower() == b.getNetPower());
        PromptFacts.clashRule(rules, sa.hasParam("ShareLandType"), "shareLandType", cards, (a, b) -> !a.sharesLandTypeWith(b));
        PromptFacts.totalRule(rules, sa, "WithTotalCMC", "totalManaValue", cards, forge.game.card.Card::getCMC);
        PromptFacts.totalRule(rules, sa, "WithTotalPower", "totalPower", cards, forge.game.card.Card::getNetPower);
        if (sa.hasParam("WithTotalCardTypes")) {
            final JsonObject o = new JsonObject();
            o.addProperty("kind", "cardTypes");
            o.addProperty("atLeast", AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam("WithTotalCardTypes"), sa));
            final JsonObject values = new JsonObject();
            for (final forge.game.card.Card c : cards) {
                final JsonArray types = new JsonArray();
                for (final forge.card.CardType.CoreType t : c.getType().getCoreTypes()) { types.add(t.name()); }
                values.add(String.valueOf(c.getId()), types);
            }
            o.add("values", values);
            rules.add(o);
        }
        if (ChosenSet.slotted(sa)) {
            final JsonObject o = new JsonObject();
            o.addProperty("kind", "slots");
            final JsonArray slots = new JsonArray();
            final JsonArray kinds = new JsonArray();
            for (final ChosenSet.Slot slot : ChosenSet.named(sa, cards)) {
                final JsonArray ids = new JsonArray();
                for (final forge.game.card.Card c : slot.fits()) { ids.add(c.getId()); }
                slots.add(ids);
                kinds.add(slot.kind());
            }
            o.add("slots", slots);
            o.add("kinds", kinds);
            o.addProperty("fill", ChosenSet.mustFill(sa));
            o.addProperty("distinct", ChosenSet.distinct(sa));
            rules.add(o);
        }
        if (sa.hasParam("Exactly")) {
            final JsonObject o = new JsonObject();
            o.addProperty("kind", "exactly");
            o.addProperty("count", max);
            rules.add(o);
        }
        return rules.isEmpty() ? null : rules;
    }

    /**
     * Where a {@code Dig}'s cards go ({@code ChooseEntitiesForEffectSchema}'s {@code dig}): the zone
     * the chosen ones go to and the zone the rest go to, read off the resolving {@code Dig} with the
     * defaults {@code DigEffect.resolve} gives them ({@code DigEffect.java:120-125}: the hand and the
     * bottom of the library), and its own text ({@link PromptFacts#digText}). Null when the question is not a
     * {@code Dig}'s, or the cards it looked at are not sent with it ({@code delayedReveal}, which the
     * server shows as one group).
     */
    private JsonObject digZones(final DelayedReveal looked) {
        if (looked == null) { return null; }
        boolean digging = false;
        for (final StackTraceElement frame : PromptFacts.askingStack("chooseEntitiesForEffect")) {
            if (forge.game.ability.effects.DigEffect.class.getName().equals(frame.getClassName())) { digging = true; break; }
        }
        final Game game = liveGame();
        if (!digging || game == null || !game.getStack().isResolving() || game.getStack().isEmpty()) { return null; }
        SpellAbility sa = game.getStack().peek().getSpellAbility();
        while (sa != null && sa.getApi() != forge.game.ability.ApiType.Dig) { sa = sa.getSubAbility(); }
        if (sa == null) { return null; }
        final PlayerView me = getCurrentPlayer();
        final PlayerView owner = looked.getOwner();
        final JsonObject whose = owner != null && me != null && owner.getId() != me.getId() ? BridgeJson.ref("player", owner.getId()) : null;
        final JsonObject chosen = PromptFacts.digZone(sa.getParamOrDefault("DestinationZone", "Hand"), sa.getParamOrDefault("LibraryPosition", "-1"), whose);
        final JsonObject rest = PromptFacts.digZone(sa.getParamOrDefault("DestinationZone2", "Library"), sa.getParamOrDefault("LibraryPosition2", "-1"), whose);
        if (chosen == null || rest == null) { return null; }
        final JsonObject o = new JsonObject();
        o.add("chosen", chosen);
        o.add("rest", rest);
        final String text = PromptFacts.digText(sa);
        if (text != null) { o.addProperty("text", text); }
        return o;
    }

    /**
     * A {@code RepeatEach} over card types whose every turn is one optional {@code ChooseCard}
     * ({@code RepeatEachEffect.java:132}, Atraxa, Grand Unifier's "for each card type, you may put a
     * card of that type … into your hand"): Forge asks this seat a card type ({@code chooseSomeType}),
     * then a card of it, once per type. The first type question carries the whole of it
     * ({@code GetChoicesSchema}'s {@code eachType}), so the server asks it as one sheet: every card any
     * turn could offer with the types (of {@code choices}, the types left) it could be picked for —
     * the {@code ChooseCard}'s own {@code Choices} without its {@code ChosenType}, the test
     * {@code CardStateProperty} makes of it — where the picked cards go (the first {@code ChangeZone}
     * after the repeat), and where the rest go (a later one from the zone the cards are picked in;
     * else they stay there). Null for any other question, and for a {@code ChooseCard} that picks
     * more than one card, must pick, or is another player's to make.
     */
    private JsonObject eachTypeOf(final List<?> choices) {
        if (choices == null || choices.isEmpty() || !choices.stream().allMatch(c -> c instanceof String)) { return null; }
        boolean repeating = false;
        for (final StackTraceElement frame : PromptFacts.askingStack("getChoices")) {
            if (forge.game.ability.effects.RepeatEachEffect.class.getName().equals(frame.getClassName())) { repeating = true; break; }
        }
        final Game game = liveGame();
        if (!repeating || game == null || !game.getStack().isResolving() || game.getStack().isEmpty()) { return null; }
        SpellAbility sa = game.getStack().peek().getSpellAbility();
        while (sa != null && !(sa.getApi() == forge.game.ability.ApiType.RepeatEach && sa.hasParam("RepeatTypesFrom"))) { sa = sa.getSubAbility(); }
        if (sa == null || sa.hasParam("ChooseOrder") && !"True".equals(sa.getParam("ChooseOrder"))) { return null; }
        final SpellAbility choose = sa.getAdditionalAbility("RepeatSubAbility");
        if (choose == null || choose.getApi() != forge.game.ability.ApiType.ChooseCard || choose.getSubAbility() != null
                || !PromptFacts.EACH_TYPE_PARAMS.containsAll(choose.getMapParams().keySet()) || !choose.hasParam("Choices")) { return null; }
        final forge.game.player.Player picker = sa.getActivatingPlayer();
        final PlayerView me = getCurrentPlayer();
        if (picker == null || me == null || picker.getId() != me.getId()) { return null; }
        final forge.game.card.Card host = sa.getHostCard();
        final String choices0 = choose.getParam("Choices");
        final int dot = choices0.indexOf('.');
        String valid = choices0;
        if (dot >= 0) {
            final List<String> props = new ArrayList<>(java.util.Arrays.asList(choices0.substring(dot + 1).split("\\+")));
            if (!props.remove("ChosenType")) { return null; }
            valid = props.isEmpty() ? choices0.substring(0, dot) : choices0.substring(0, dot + 1) + String.join("+", props);
        } else { return null; }
        final List<ZoneType> zones = ZoneType.listValueOf(choose.getParamOrDefault("ChoiceZone", "Battlefield"));
        final forge.game.card.CardCollectionView pool = forge.game.card.CardLists.getValidCards(game.getCardsIn(zones), valid, picker, host, choose);
        final JsonArray cards = new JsonArray();
        final java.util.Set<Integer> owners = new java.util.HashSet<>();
        for (final forge.game.card.Card c : pool) {
            final JsonArray types = new JsonArray();
            for (final Object t : choices) { if (c.getType().hasStringType((String) t)) { types.add((String) t); } }
            if (types.isEmpty()) { continue; }
            final JsonObject one = new JsonObject();
            one.add("card", BridgeJson.ref("card", c.getId()));
            one.addProperty("name", c.getName());
            one.add("types", types);
            cards.add(one);
            owners.add(c.getOwner().getId());
        }
        if (cards.isEmpty() || zones.size() != 1) { return null; }
        final JsonObject whose = owners.size() == 1 && owners.iterator().next() != me.getId() ? BridgeJson.ref("player", owners.iterator().next()) : null;
        final String from = zones.get(0).name();
        SpellAbility chosenMove = null;
        SpellAbility restMove = null;
        for (SpellAbility next = sa.getSubAbility(); next != null; next = next.getSubAbility()) {
            final forge.game.ability.ApiType api = next.getApi();
            if (api != forge.game.ability.ApiType.ChangeZone && api != forge.game.ability.ApiType.ChangeZoneAll) { continue; }
            if (chosenMove == null) { chosenMove = next; }
            else if (restMove == null && from.equalsIgnoreCase(next.getParamOrDefault("Origin", ""))) { restMove = next; }
        }
        if (chosenMove == null || !chosenMove.hasParam("Destination")) { return null; }
        final JsonObject chosen = PromptFacts.digZone(chosenMove.getParam("Destination"), chosenMove.getParamOrDefault("LibraryPosition", "0"), whose);
        final JsonObject rest = restMove == null
                ? PromptFacts.digZone(from, "0", whose)
                : PromptFacts.digZone(restMove.getParamOrDefault("Destination", from), restMove.getParamOrDefault("LibraryPosition", "0"), whose);
        if (chosen == null || rest == null) { return null; }
        final JsonObject o = new JsonObject();
        o.add("cards", cards);
        o.add("chosen", chosen);
        o.add("rest", rest);
        final String text = PromptFacts.digText(sa);
        if (text != null) { o.addProperty("text", text); }
        return o;
    }

    /**
     * Whether the cards being ordered go on top of the library: read off the ability moving them,
     * the effect on this thread's stack matched to the resolving item's ability or one of its
     * sub-abilities, and that effect's own position parameter with its own default — the same
     * expressions the effects pass to {@code GameAction.moveTo} ({@code DigEffect.java:124-125},
     * {@code ChangeZoneEffect}'s and {@code ChangeZoneAllEffect}'s {@code LibraryPosition} with 0,
     * {@code DigUntilEffect}'s {@code RevealedLibraryPosition}, {@code RearrangeTopOfLibraryEffect}'s
     * 0). A {@code Dig} orders its rest for {@code LibraryPosition2}, and its chosen cards (through
     * {@code GameActionUtil.orderCardsByTheirOwners}) for {@code LibraryPosition}. When no such
     * ability is found, Forge's own reading stands: it reverses exactly when it takes the cards to
     * go on top.
     */
    private boolean libraryEndIsTop(final StackTraceElement[] frames, final boolean reversed) {
        Class<?> effect = null;
        boolean byOwners = false;
        for (final StackTraceElement frame : frames) {
            if (forge.game.GameActionUtil.class.getName().equals(frame.getClassName()) && "orderCardsByTheirOwners".equals(frame.getMethodName())) { byOwners = true; }
            final Class<?> c = PromptFacts.loaded(frame.getClassName());
            if (c != null && forge.game.ability.SpellAbilityEffect.class.isAssignableFrom(c)) { effect = c; break; }
        }
        final Game game = liveGame();
        if (effect == null || game == null || !game.getStack().isResolving() || game.getStack().isEmpty()) { return reversed; }
        SpellAbility sa = game.getStack().peek().getSpellAbility();
        while (sa != null && (sa.getApi() == null || sa.getApi().getSpellEffect().getClass() != effect)) { sa = sa.getSubAbility(); }
        if (sa == null) { return reversed; }
        final String param;
        final int otherwise;
        switch (sa.getApi()) {
            case RearrangeTopOfLibrary: return true;
            case Dig: param = byOwners ? "LibraryPosition" : "LibraryPosition2"; otherwise = -1; break;
            case DigUntil: param = "RevealedLibraryPosition"; otherwise = 0; break;
            default: param = "LibraryPosition"; otherwise = 0; break;
        }
        final int position = sa.hasParam(param)
                ? forge.game.ability.AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam(param), sa) : otherwise;
        return position >= 0;
    }

    /**
     * Whether a plain reveal ({@code min == max == -1}, {@code AbstractGuiGame.reveal}'s own
     * shape) will leave every one of its library cards at that library's visible top once the
     * resolving ability finishes — read directly off Forge's LIVE state, never off anything
     * synced to the wire yet. A wire-timing read of "has the move already reached this
     * seat's queue" cannot tell a card moving to the bottom (Calibrated Blast's {@code
     * DigUntil}, {@code RevealedLibraryPosition$ -1}) from one Forge simply has not re-synced to
     * THIS seat yet — only one of this match's two seats gets an immediate re-sync (whichever
     * the next ask, the reflexive trigger's target selection, addresses), so a wire-timing read
     * is seat-dependent and exactly as flaky as that schedule.
     *
     * <p>Deliberately narrow, unlike {@link #libraryEndIsTop}'s thread-stack walk (built for
     * {@code order}'s caption, where a GUESSED default is harmless): this reads only the
     * SpellAbility actually resolving right now ({@code game.getStack().peek()}, and its own
     * sub-abilities — never a thread-stack scan, which can land on an unrelated
     * {@code SpellAbilityEffect} elsewhere on the same thread's call chain and answer for the
     * wrong ability entirely. A first version of this method reused that thread-stack walk and
     * answered Dark Confidant's and Sorin, Grim Nemesis's own reveals wrongly.
     *
     * <p>Also deliberately narrower than Calibrated Blast's own {@code DigUntil} might suggest:
     * a second version trusted ANY {@code Dig}'s {@code LibraryPosition2} the way {@link
     * #libraryEndIsTop} does for {@code order}'s caption, and that is what actually reddened
     * Dark Confidant — its own script is {@code DB$ Dig | ... | ChangeNum$ All | DestinationZone$
     * Hand}: EVERY dug card leaves the library for the hand, so there is no "rest" for {@code
     * LibraryPosition2} to place at all, and guessing the bottom for it was simply wrong. This
     * version trusts {@code Dig} not at all (the zone that keeps a REST and the zone that moves
     * everything out share the API but not this shape, and telling them apart for all of Dig's
     * params is a bigger survey than this fix), and trusts {@code DigUntil} only once its own
     * {@code RevealedDestination} says the revealed cards are staying in a library at all —
     * Calibrated Blast's own shape, {@code RevealedDestination$ Library | RevealedLibraryPosition$
     * -1}, and nothing broader.
     *
     * <p>Null whenever the top of the stack is not resolving, is not {@code DigUntil} staying in
     * a library (or {@code RearrangeTopOfLibrary}, which by definition always does), or none of
     * {@code choices} is a card currently in a library at all (a hand reveal, Secluded Glen, Fact
     * or Fiction's initial five, Dark Confidant, Sorin's +1, any {@code Dig}) — all of those have
     * no claim this fact is confident enough to make, and the client's own {@code drawsFaceUp}
     * already reads them correctly unaided.
     */
    private Boolean revealStaysAtLibraryTop(final List<?> choices) {
        final Game game = liveGame();
        if (game == null || choices == null || choices.isEmpty() || game.getStack().isEmpty() || !game.getStack().isResolving()) { return null; }
        boolean anyInLibrary = false;
        for (final Object o : choices) {
            if (!(o instanceof CardView cv)) { continue; }
            final forge.game.card.Card c = game.findById(cv.getId());
            if (c != null && c.getZone() != null && c.getZone().is(ZoneType.Library)) { anyInLibrary = true; break; }
        }
        if (!anyInLibrary) { return null; }
        final List<SpellAbility> parts = PromptFacts.resolvingParts(game.getStack().peek().getSpellAbility());
        for (final SpellAbility sa : parts) {
            final forge.game.ability.ApiType api = sa.getApi();
            if (api == forge.game.ability.ApiType.RearrangeTopOfLibrary) { return true; }
            if (api == forge.game.ability.ApiType.DigUntil
                    && sa.hasParam("RevealedDestination") && ZoneType.Library == ZoneType.smartValueOf(sa.getParam("RevealedDestination"))) {
                final int position = sa.hasParam("RevealedLibraryPosition")
                        ? forge.game.ability.AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam("RevealedLibraryPosition"), sa) : 0;
                return position >= 0;
            }
        }
        return PromptFacts.looksThenMoves(parts) ? Boolean.FALSE : null;
    }

    /**
     * Whether this reveal is the front half of a discard this seat chooses: Forge's {@code DiscardEffect}
     * in a {@code Reveal…YouChoose}/{@code Look…YouChoose} mode (Thoughtseize, Duress) reveals the hand
     * and then, with the same resolving ability, asks its activator to choose from the valid cards
     * (DiscardEffect.java, the {@code YouChoose} branch). True only when that ask will come: this seat
     * activated it, the revealed cards are in a hand that can be discarded from, and some card in it is
     * valid for {@code DiscardValid}. The server holds the reveal for that choice instead of timing it.
     */
    private boolean revealChoiceFollows(final List<?> choices) {
        final Game game = liveGame();
        if (game == null || choices == null || choices.isEmpty() || game.getStack().isEmpty() || !game.getStack().isResolving()) { return false; }
        final forge.game.player.Player me = liveSelf(game);
        if (me == null) { return false; }
        forge.game.player.Player owner = null;
        for (final Object o : choices) {
            if (!(o instanceof CardView cv)) { return false; }
            final forge.game.card.Card c = game.findById(cv.getId());
            if (c == null || c.getZone() == null || !c.getZone().is(ZoneType.Hand)) { return false; }
            if (owner == null) { owner = c.getZone().getPlayer(); }
            else if (owner != c.getZone().getPlayer()) { return false; }
        }
        if (owner == null) { return false; }
        for (SpellAbility sa = game.getStack().peek().getSpellAbility(); sa != null; sa = sa.getSubAbility()) {
            if (sa.getApi() != ApiType.Discard) { continue; }
            final String mode = sa.getParamOrDefault("Mode", "");
            if (!(mode.startsWith("Reveal") || mode.startsWith("Look")) || !mode.endsWith("YouChoose")) { continue; }
            if (sa.getActivatingPlayer() != me || !owner.canDiscardBy(sa, true)) { return false; }
            final forge.game.card.Card source = sa.getHostCard();
            final int numCards = sa.hasParam("NumCards") ? AbilityUtils.calculateAmount(source, sa.getParam("NumCards"), sa) : 1;
            final forge.game.card.CardCollection valid = forge.game.card.CardLists.getValidCards(
                    owner.getCardsIn(ZoneType.Hand), sa.getParamOrDefault("DiscardValid", "Card"), source.getController(), source, sa);
            return numCards > 0 && !valid.isEmpty();
        }
        return false;
    }

    @Override
    public List<PaperCard> sideboard(final CardPool sideboard, final CardPool main, final String message) {
        final JsonObject o = PlayBridge.line("unsupported");
        o.addProperty("seat", seat);
        o.addProperty("method", "sideboard");
        emit(o);
        return null;
    }

    /**
     * The companions {@code Player.assignCompanion} offers this seat, read off the live game by
     * Forge's own rules there (Player.java:3105-3163), in its order. Empty when the game cannot be
     * read.
     */
    private List<forge.game.card.Card> companionsOffered() {
        final Game game = liveGame();
        final forge.game.player.Player mine = liveSelf(game);
        final List<forge.game.card.Card> out = new ArrayList<>();
        if (mine == null) { return out; }
        boolean uniqueNames = true;
        final Set<String> names = new java.util.HashSet<>();
        final Set<forge.card.CardType.CoreType> types = java.util.EnumSet.allOf(forge.card.CardType.CoreType.class);
        for (final forge.game.card.Card c : forge.game.card.CardLists.getNotType(mine.getCardsIn(ZoneType.Library), "Land")) {
            if (uniqueNames && !names.add(c.getName())) { uniqueNames = false; }
            types.retainAll(c.getPaperCard().getRules().getType().getCoreTypes());
        }
        final int deckSize = mine.getCardsIn(ZoneType.Library).size();
        final int minSize = game.getMatch().getRules().getGameType().getDeckFormat().getMainRange().getMinimum();
        for (final forge.game.card.Card c : mine.getCardsIn(ZoneType.Sideboard)) {
            for (final forge.game.keyword.KeywordInterface inst : c.getKeywords(forge.game.keyword.Keyword.COMPANION)) {
                if (!(inst instanceof forge.game.keyword.Companion k)) { continue; }
                final boolean legal = !k.hasSpecialRestriction()
                        ? mine.deckMatchesDeckRestriction(c, k.getDeckRestriction())
                        : switch (k.getSpecialRules()) {
                            case "UniqueNames" -> uniqueNames;
                            case "UniqueManaSymbols" -> mine.allCardsUniqueManaSymbols();
                            case "DeckSizePlus20" -> deckSize >= minSize + 20;
                            case "SharesCardType" -> !types.isEmpty();
                            default -> false;
                        };
                if (legal) { out.add(c); }
            }
        }
        return out;
    }

    /**
     * The companion question, answered by the deck: a companion is chosen while the deck is built
     * (the deck editor's command zone, saved as the {@code .dck}'s {@code companion=} line, which the
     * server's gate checks), never at the table. So the seat is not asked. Forge offers every legal
     * companion in the sideboard; the answer is the one the deck names, or none when it names none or
     * Forge does not count the one it names as legal. None is safe: Forge's {@code assignCompanion}
     * takes no companion then (Player.java:3312). The reply is the engine's own card view, which
     * Forge's server matches by id ({@code TrackableObject.equals}).
     */
    private GameEntityView deckCompanion() {
        final String dck = match.seats.get(seat).deck();
        final String named = dck == null ? null : PlayBridge.companionOf(dck);
        if (named == null) { return null; }
        for (final forge.game.card.Card c : companionsOffered()) {
            if (c.getName().equalsIgnoreCase(named)) { return c.getView(); }
        }
        System.err.println("[bridge] companion: seat " + seat + "'s deck names " + named + ", which Forge does not offer");
        return null;
    }

    @Override
    public GameEntityView chooseSingleEntityForEffect(final String title, final List<? extends GameEntityView> optionList,
                                                     final DelayedReveal delayedReveal, final boolean isOptional) {
        if (PromptFacts.isCompanionChoice(title)) { return deckCompanion(); }
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("chooseSingleEntityForEffect", f);
        offer(ask, optionList);
        f.addProperty("title", BridgeJson.str(title));
        f.add("optionList", BridgeJson.refs(optionList));
        f.add("delayedReveal", BridgeJson.delayedReveal(delayedReveal));
        f.addProperty("isOptional", isOptional);
        final JsonElement r = await(ask, f);
        return r == PlayBridge.ABORTED ? null : (GameEntityView) lookup(ask, r);
    }

    @Override
    public List<GameEntityView> chooseEntitiesForEffect(final String title, final List<? extends GameEntityView> optionList,
                                                        final int min, final int max, final DelayedReveal delayedReveal) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("chooseEntitiesForEffect", f);
        offer(ask, optionList);
        f.addProperty("title", BridgeJson.str(title));
        f.add("optionList", BridgeJson.refs(optionList));
        f.addProperty("min", min);
        f.addProperty("max", max);
        f.add("delayedReveal", BridgeJson.delayedReveal(delayedReveal));
        final JsonObject dig = digZones(delayedReveal);
        if (dig != null) { f.add("dig", dig); }
        final SpellAbility search = searching;
        final JsonArray rules = search == null ? null : BoardFacts.orNull("searchRules", () -> searchRules(search, optionList, max));
        if (rules != null) { f.add("rules", rules); }
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final List<GameEntityView> out = new ArrayList<>();
        for (final JsonElement e : r.getAsJsonArray()) { out.add((GameEntityView) lookup(ask, e)); }
        return out;
    }

    @Override
    public List<CardView> manipulateCardList(final String title, final Iterable<CardView> cards,
                                             final Iterable<CardView> manipulable, final ZoneType secondPile) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("manipulateCardList", f);
        offer(ask, cards);
        f.addProperty("title", BridgeJson.str(title));
        f.add("cards", BridgeJson.refs(cards));
        f.add("manipulable", BridgeJson.refs(manipulable));
        // Forge's two piles: the library's top and a second one (the library's bottom for a scry, the
        // graveyard for a surveil), answered as the top pile, the cards left alone, then the second pile.
        // Neither is reached while UI_SELECT_FROM_CARD_DISPLAYS is false (local-jvm.ts), so the wire keeps its flags.
        f.addProperty("toTop", true);
        f.addProperty("toBottom", secondPile != null);
        f.addProperty("toAnywhere", false);
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final List<CardView> out = new ArrayList<>();
        for (final JsonElement e : r.getAsJsonArray()) { out.add((CardView) lookup(ask, e)); }
        return out;
    }

    @Override
    public SpellAbilityView getAbilityToPlay(final CardView hostCard, final List<SpellAbilityView> abilities,
                                             final ITriggerEvent triggerEvent) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("getAbilityToPlay", f);
        offer(ask, abilities);
        f.add("hostCard", BridgeJson.ref("card", hostCard.getId()));
        final JsonArray offered = BridgeJson.labelledAbilities(abilities);
        faceAbilities(hostCard, offered);
        landFacts(hostCard, abilities, f, offered);
        manaFacts(abilities, offered);
        spellCosts(abilities, offered);
        f.add("abilities", offered);
        withheld(hostCard, abilities, f);
        f.add("triggerEvent", JsonNull.INSTANCE);
        pickedManaMarks = null;
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        pickedManaMarks = PromptFacts.marksOfPick(offered, r);
        return (SpellAbilityView) lookup(ask, r);
    }

    /**
     * The abilities of a permanent Forge left off this offer, as {@code withheld}, each with its label
     * and {@code at}, its place among the abilities the picker lists for that card. Never an answer:
     * the reply is read off {@code abilities} alone. Left out when nothing is withheld.
     * <p>
     * A fact about a click, so only the ask a click at priority opened carries it: the one asked while
     * this seat's open input is its priority window. Forge asks the same question with no input open
     * for every trigger it puts on the stack, the trigger its one option, and for a card an effect
     * plays. Nobody clicked for those, and a planeswalker's own trigger is answered like any other.
     * <ul>
     * <li>A planeswalker: the loyalty abilities it cannot pay or may not activate now (Karn
     * Liberated's −3 at 1 loyalty): every ability shows every time, only the payable ones clickable.</li>
     * <li>A land or another mana source: its non-mana abilities Forge cannot
     * take now (Raging Ravine's animation with two lands out), among its abilities on the
     * battlefield. A click that offered its mana alone was answered with no question and tapped it;
     * withheld, the click is a question, so the seat sees every choice the source has, the ones it
     * cannot take greyed. Never inside a payment, which offers mana abilities only.</li>
     * </ul>
     */
    private void withheld(final CardView hostCard, final List<SpellAbilityView> abilities, final JsonObject f) {
        final Game game = liveGame();
        if (game == null) { return; }
        try {
            if (!(myInput() instanceof forge.gamemodes.match.input.InputPassPriority)) { return; }
            final forge.game.card.Card host = game.findById(hostCard.getId());
            if (host == null || !host.isInPlay()) { return; }
            final java.util.Set<Integer> offered = new java.util.HashSet<>();
            for (final SpellAbilityView v : abilities) { offered.add(v.getId()); }
            final JsonArray out = host.isPlaneswalker() ? PromptFacts.withheldOf(host, offered, SpellAbility::isPwAbility, sa -> true)
                : PromptFacts.isManaSource(host) ? PromptFacts.withheldOf(host, offered, PromptFacts::onBattlefield, sa -> !sa.isManaAbility())
                : new JsonArray();
            if (!out.isEmpty()) { f.add("withheld", out); }
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] withheld: could not read the card's abilities (" + ex + ")");
        }
    }

    /**
     * Names each offered ability's face ({@code face}) when they come from more than one: an
     * adventure (Bonecrusher Giant or Stomp), a modal double-faced card (Shatterskull Smashing or
     * its land), a split card (Fire or Ice), a Room's two locked doors. Forge offers these as one {@code getAbilityToPlay}
     * whose labels do not say which face is which, so the seat could not draw the faces to pick
     * from, both arts side by side. Read off each of the card's abilities, by id, from its own face;
     * left out when any offered ability is on none of them, or all are on one face.
     */
    private void faceAbilities(final CardView hostCard, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        try {
            final forge.game.card.Card host = game.findById(hostCard.getId());
            if (host == null) { return; }
            final Map<Integer, String> faceOf = new HashMap<>();
            // An ability's own face: a split card's halves are on its combined face too.
            for (final forge.card.CardStateName name : host.getStates()) {
                for (final SpellAbility sa : host.getState(name).getSpellAbilities()) {
                    final forge.game.card.CardState own = sa.getCardState();
                    if (own != null) { faceOf.putIfAbsent(sa.getId(), own.getName()); }
                }
            }
            // A Room's unlock abilities are on no face's list: the card keeps one per door
            // (`Card.getUnlockAbility`), and it is that door's face.
            if (host.isRoom()) {
                for (final forge.card.CardStateName door : new forge.card.CardStateName[] { forge.card.CardStateName.LeftSplit, forge.card.CardStateName.RightSplit }) {
                    if (host.hasState(door)) { faceOf.putIfAbsent(host.getUnlockAbility(door).getId(), host.getState(door).getName()); }
                }
            }
            final List<String> faces = new ArrayList<>();
            for (final JsonElement e : offered) {
                final String face = faceOf.get(e.getAsJsonObject().get("id").getAsInt());
                if (face == null) { return; }
                faces.add(face);
            }
            if (new java.util.HashSet<>(faces).size() < 2) { return; }
            for (int i = 0; i < offered.size(); i++) { offered.get(i).getAsJsonObject().addProperty("face", faces.get(i)); }
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] faceAbilities: could not read the card's faces (" + ex + ")");
        }
    }

    /**
     * What the offer says about a LAND card, which its labels cannot: {@code hostLand} with the
     * zone the card is in, when the clicked card is a land by its current types, and
     * {@code playsLand} on the ability that plays it ({@link SpellAbility#isLandAbility()}).
     * {@code @hadoku/shared}'s {@code selfAnswer} reads them: one offer from a land off the
     * battlefield that does not play it (Cycling once the land drop is used) is a question, so
     * a click cannot cycle a land the seat meant to play.
     *
     * The ability is read through {@code PlayerControllerHuman.spellViewCache}, the map Forge
     * just built for this very offer: a land played by a may-play effect is a fresh copy whose id
     * is on none of the card's own abilities. Left out entirely when any of it cannot be read.
     */
    private void landFacts(final CardView hostCard, final List<SpellAbilityView> abilities, final JsonObject f, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        try {
            final forge.game.card.Card host = game.findById(hostCard.getId());
            if (host == null || !host.isLand() || host.getZone() == null) { return; }
            final Map<SpellAbilityView, SpellAbility> cache = offerCache(game, abilities);
            if (cache == null) { return; }
            for (int i = 0; i < abilities.size(); i++) {
                final SpellAbility sa = cache.get(abilities.get(i));
                if (sa == null) { return; }
                if (sa.isLandAbility()) { offered.get(i).getAsJsonObject().addProperty("playsLand", true); }
            }
            final JsonObject land = new JsonObject();
            land.addProperty("zone", host.getZone().getZoneType().name());
            f.add("hostLand", land);
        } catch (final RuntimeException ex) {
            System.err.println("[bridge] landFacts: could not read the offer (" + ex + ")");
        }
    }

    /** The map Forge built for this very offer ({@code PlayerControllerHuman.spellViewCache}) from views to its abilities, or null. */
    private Map<SpellAbilityView, SpellAbility> offerCache(final Game game, final List<SpellAbilityView> abilities) {
        for (final forge.game.player.Player p : game.getPlayers()) {
            if (!(p.getController() instanceof PlayerControllerHuman human)) { continue; }
            final Map<SpellAbilityView, SpellAbility> own = human.getSpellViewCache();
            if (own != null && own.keySet().containsAll(abilities)) { return own; }
        }
        return null;
    }

    /**
     * What each offered MANA ability makes and what it costs ({@code mana}), read off Forge's own
     * ability, so the seat's ring draws every result of a mana source at the click, at the cursor.
     * Forge asks in two steps (this offer, then the colour inside the ability); the ring answers
     * both from one pick, so it must know the colours before Forge asks for them.
     *
     * <ul>
     * <li>{@code makes}: the fixed result, colour letters ({@code "WU"} for a bounce land);
     *     {@code choose}: the colours one is chosen from ({@code "WUBRG"} for any colour);
     *     {@code reflects}: the colours come from other lands, and Forge asks for them next.</li>
     * <li>{@code amount}: how many of it now (an {@code Amount$ X} counts what it counts).</li>
     * <li>{@code combination}: the amount is split among {@code choose} ({@code assignGenericAmount}):
     *     a filter land's pair, Cascading Cataracts' five.</li>
     * <li>{@code cost}: mana paid first, in Forge's notation; {@code life}; {@code counter}, the
     *     counter type removed; {@code sacrifice} ({@code self}, or the type sacrificed);
     *     {@code tapType}, the type of permanent tapped.</li>
     * <li>{@code damage}: what the source deals its controller for the tap, from its own
     *     sub-ability or its tap trigger ({@code Defined$ You}).</li>
     * <li>{@code spendOnly}: the mana has a spending rule ({@code creature} or {@code other}).</li>
     * </ul>
     * Left off an ability it cannot read: the ring then draws that ability by its label.
     */
    private void manaFacts(final List<SpellAbilityView> abilities, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        final Map<SpellAbilityView, SpellAbility> cache = offerCache(game, abilities);
        if (cache == null) { return; }
        final List<SpellAbility> sas = new ArrayList<>();
        for (final SpellAbilityView v : abilities) { sas.add(cache.get(v)); }
        manaFactsOf(sas, offered);
    }

    /**
     * What each offered SPELL costs to cast that way ({@code cost}), in Forge's own notation
     * ({@code Cost.toSimpleString}). Forge's label for a spell is its description alone
     * ({@code SpellAbility.toUnsuppressedString}): an activated ability's label starts with its
     * cost, a spell's never does, so the ways to cast one card read alike. Baleful Mastery's two
     * would both read "If the {1}{B} cost was paid, an opponent draws a card. Exile target creature
     * or planeswalker.", the {3}{B} cast saying its cost nowhere. Abilities that are not spells
     * carry their cost in the label already and get nothing here.
     */
    private void spellCosts(final List<SpellAbilityView> abilities, final JsonArray offered) {
        final Game game = liveGame();
        if (game == null) { return; }
        final Map<SpellAbilityView, SpellAbility> cache = offerCache(game, abilities);
        if (cache == null) { return; }
        for (int i = 0; i < abilities.size(); i++) {
            final SpellAbility sa = cache.get(abilities.get(i));
            if (sa == null || !sa.isSpell() || sa.getPayCosts() == null) { continue; }
            final String cost = sa.getPayCosts().toSimpleString();
            if (!cost.isEmpty()) { offered.get(i).getAsJsonObject().addProperty("cost", cost); }
        }
    }

    @Override
    public Map<CardView, Integer> assignCombatDamage(final CardView attacker, final List<CardView> blockers,
                                                     final int damage, final GameEntityView defender,
                                                     final boolean overrideOrder, final boolean maySkip) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("assignCombatDamage", f);
        offer(ask, blockers);
        offer(ask, Collections.singletonList(attacker));
        f.add("attacker", BridgeJson.ref("card", attacker.getId()));
        f.add("blockers", BridgeJson.refs(blockers));
        f.addProperty("damage", damage);
        f.add("defender", BridgeJson.refOrNull(defender));
        f.addProperty("overrideOrder", overrideOrder);
        f.addProperty("maySkip", maySkip);
        combatFacts(f, attacker, blockers, defender);
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final Map<CardView, Integer> out = new LinkedHashMap<>();
        for (final JsonElement e : r.getAsJsonArray()) {
            final JsonObject o = e.getAsJsonObject();
            out.put((CardView) lookup(ask, o.get("target")), o.get("amount").getAsInt());
        }
        return out;
    }

    /**
     * Forge's own combat facts for a damage assignment, read off the views exactly as its
     * dialog reads them (`VAssignCombatDamage`'s constructor and `getDamageToKill`): the damage
     * that kills each blocker (`LethalDamage`; a planeswalker's loyalty, a battle's defense,
     * 1 when the attacker has deathtouch), whether damage may go past them to the defender
     * (trample, with a defender), and whether the attacker may divide as it chooses.
     */
    private void combatFacts(final JsonObject f, final CardView attacker, final List<CardView> blockers,
                             final GameEntityView defender) {
        final CardView.CardStateView a = attacker.getCurrentState();
        final boolean deathtouch = a.hasDeathtouch();
        final JsonArray lethal = new JsonArray();
        for (final CardView b : blockers) {
            final CardView.CardStateView s = b.getCurrentState();
            int kill = Math.max(0, b.getLethalDamage());
            if (s.getType().isPlaneswalker()) { kill = Integer.parseInt(s.getLoyalty()); }
            else if (s.getType().isBattle()) { kill = Integer.parseInt(s.getDefense()); }
            else if (deathtouch) { kill = Math.min(kill, 1); }
            lethal.add(kill);
        }
        f.add("lethal", lethal);
        f.addProperty("trample", defender != null && a.hasTrample());
        f.addProperty("divide", a.hasDivideDamage());
    }

    @Override
    public Map<Object, Integer> assignGenericAmount(final CardView effectSource, final Map<Object, Integer> target,
                                                    final int amount, final boolean atLeastOne, final String amountLabel) {
        final JsonObject f = new JsonObject();
        final PlayBridge.PendingAsk ask = open("assignGenericAmount", f);
        f.add("effectSource", BridgeJson.ref("card", effectSource.getId()));
        final JsonArray entries = new JsonArray();
        for (final Map.Entry<Object, Integer> e : target.entrySet()) {
            final JsonObject entry = new JsonObject();
            final JsonObject key = new JsonObject();
            final Object k = e.getKey();
            // A mana combination (PlayerControllerHuman.specifyManaCombo) keys the map by
            // MagicColor.Color, not by the Byte IGuiGame's doc still names.
            if (k instanceof MagicColor.Color c) {
                key.addProperty("target", "manaColor");
                key.addProperty("color", c.getColorMask());
                ask.byKey.put("manaColor:" + c.getColorMask(), k);
            } else {
                key.addProperty("target", "entity");
                key.add("ref", BridgeJson.refOf(k));
                ask.byKey.put(refKey(k), k);
            }
            entry.add("key", key);
            entry.addProperty("amount", e.getValue() == null ? 0 : e.getValue());
            entries.add(entry);
        }
        f.add("target", entries);
        f.addProperty("amount", amount);
        f.addProperty("atLeastOne", atLeastOne);
        f.addProperty("amountLabel", BridgeJson.str(amountLabel));
        final JsonElement r = await(ask, f);
        if (r == PlayBridge.ABORTED) { return null; }
        final Map<Object, Integer> out = new LinkedHashMap<>();
        for (final JsonElement e : r.getAsJsonArray()) {
            final JsonObject o = e.getAsJsonObject();
            final JsonObject key = o.getAsJsonObject("key");
            final Object k = "manaColor".equals(key.get("target").getAsString())
                    ? ask.byKey.get("manaColor:" + key.get("color").getAsByte())
                    : lookup(ask, key.get("ref"));
            out.put(k, o.get("amount").getAsInt());
        }
        return out;
    }

    // ------------------------------------ the rest: nothing a browser draws

    @Override protected void updateCurrentPlayer(final PlayerView player) { }
    @Override public boolean isUiSetToSkipPhase(final PlayerView playerTurn, final PhaseType phase) { return false; }
    @Override public void showCombat() { }
    @Override public void alertUser() { }
    @Override public void updatePhase(final boolean saveState) { }
    @Override public void updateTurn(final PlayerView player) { }
    @Override public void updatePlayerControl() { }
    @Override public void showManaPool(final PlayerView player) { }
    @Override public void hideManaPool(final PlayerView player) { }
    @Override public void updateStack() { }
    @Override public void updateZones(final Iterable<PlayerZoneUpdate> zonesToUpdate) { }
    @Override public void updateCards(final Iterable<CardView> cards) { }
    @Override public void updateManaPool(final Iterable<PlayerView> manaPoolUpdate) { }
    @Override public void updateLives(final Iterable<PlayerView> livesUpdate) { }
    @Override public void updateShards(final Iterable<PlayerView> shardsUpdate) { }
    @Override public void setPanelSelection(final CardView hostCard) { }
    @Override public void setCard(final CardView card) { }
    @Override public void setPlayerAvatar(final LobbyPlayer player, final IHasIcon ihi) { }

    /**
     * Forge's Cancel on this seat's open mana payment, and on nothing else: the server's
     * auto-cancel of a cost Forge says cannot be paid ({@code match.ts}'s
     * {@code maybeCancelUnpayable}). A plain {@code selectButtonCancel} lands on whatever input
     * is open by the time it arrives, and a payment Auto was already paying ends before then,
     * so the press became the next priority window's End Turn (Brainstorm
     * paid, then alice yielded the turn). Pressed on the payment itself, read now: not one that
     * is paid, finished, or being paid by Auto.
     */
    void cancelPayment() {
        final Object open = myInput();
        if (!(open instanceof InputPayMana pay)) {
            System.err.println("[bridge] cancel-payment: seat " + seat + " has no open payment (" + open + "), nothing pressed");
            return;
        }
        final boolean paid = pay.isPaid() || pay.getManaCost().isPaid();
        if (paid || pay.isActivatingManaAbility()) {
            System.err.println("[bridge] cancel-payment: seat " + seat + "'s payment is " + (paid ? "paid" : "being paid by Auto") + ", nothing pressed");
            return;
        }
        pay.selectButtonCancel();
    }

    /**
     * Cancel on the bar Forge shows while this seat yields ("Yielding until end of turn"): the
     * yield ends now, as Forge's own {@code InputLockUI.selectButtonCancel} ends it
     * ({@code YieldController.clearActiveYieldAndDispatch}). That bar stands with no input of
     * the seat's waiting, and Forge's ActGate holds a press until one does, up to five seconds
     * apiece: re-armed at every phase, the presses queued, and every later act of the seat,
     * a concede among them, waited behind them. Returns whether it
     * ended a yield; anything else, or a yield that did not end, goes to Forge as it came.
     */
    private boolean cancelYield() {
        final PlayerControllerHuman human = liveHuman();
        if (human == null) { return false; }
        final Input open = human.getInputQueue().getInput();
        // The bar can stand over a priority window the yield is passing (the seat composes it on each
        // notice, AbstractGuiGame.updatePromptForAwait): Cancel there is the bar's too, never End Turn again.
        if (open != null && !(open instanceof InputLockUI) && !(open instanceof forge.gamemodes.match.input.InputPassPriority)) { return false; }
        final forge.gamemodes.match.YieldController yields = human.getYieldController();
        if (!yields.isYieldActive()) { return false; }
        yields.clearActiveYieldAndDispatch();
        if (yields.isYieldActive()) { return false; }
        System.err.println("[bridge] seat " + seat + ": Cancel ended its yield");
        return true;
    }

    /**
     * Takes back this seat's last action ({@code PlayerControllerHuman.rewindLastAction}), if its history is still
     * at {@code version}: what the opponent allowed. The game thread restores the previous checkpoint, then
     * {@link Rewound} resyncs every seat. Answers {@code {"t":"rewind","seat":n,"ok":bool}}.
     *
     * <p>{@code deeper}: one more step of an undo already allowed, past a checkpoint the seat was never shown (the
     * server passed that priority for it), so the history it is at is whatever the last step left, not a version
     * the opponent saw.
     */
    void rewind(final long version, final boolean deeper) {
        final Game game = liveGame();
        final PlayerControllerHuman human = match.humanOf(liveSelf(game));
        final boolean ok = human != null && (deeper || game.getUndoManager().version() == version) && human.rewindLastAction();
        if (!ok && match.seatControllers.get(seat) instanceof SeatController mineNow) { mineNow.refreshUndoState(); }
        final JsonObject o = PlayBridge.line("rewind");
        o.addProperty("seat", seat);
        o.addProperty("ok", ok);
        o.addProperty("version", version);
        if (deeper) { o.addProperty("deeper", true); }
        emit(o);
    }

    // ------------------------------------------------ acts, browser → Forge

    /** An act made on input {@code input} (0: the act names none, and is judged as Forge judges it): see {@link MatchContext#actInputs}. */
    private void madeOn(final int input, final String method, final int id) {
        if (input > 0) { match.actInputs(seat).add(new Object[] { method, id, input }); }
    }

    /**
     * Run an act from Node on this seat's own {@code ui} thread, after every update the seat was sent
     * before it, so the act finds the cards it names and reads the seat's view as the seat applies it.
     *
     * <p>An act names cards by id, and {@link #card}/{@link #player} look them up in the client's
     * tracker; Forge's client then encodes the act against the same tracker ({@code FGameClient.trySend}).
     * Read from the thread that reads stdin, those reads raced the seat's thread: {@link #applyDelta} sends Node a
     * frame before Forge's client applies it, and the client registers a frame's new objects only in that
     * apply ({@code NetworkGuiGame.createObjectOnly}), so an act naming a card Node had just been shown
     * found {@code no card} and was rejected; and the tracker is a plain hash table
     * ({@code Tracker.objLookups}) the seat's thread writes while it applies. The stock client never had
     * either: its clicks come from the thread that applies its updates.
     *
     * <p>Acts stay in the order Node sent them (one executor). A concede goes at once: it names nothing,
     * and must reach Forge while the seat's thread is parked on an ask ({@link #await}). A failed act
     * says so as {@code rejected}.
     */
    void actOnUi(final JsonObject frame, final int input, final String raw) {
        if ("concede".equals(frame.get("method").getAsString())) {
            act(frame, input);
            return;
        }
        ui.execute(() -> {
            try {
                act(frame, input);
            } catch (final RuntimeException e) {
                PlayBridge.rejected(match, raw, e);
            }
        });
    }

    private void act(final JsonObject frame, final int input) {
        final IGameController c = getGameController();
        if (c == null) {
            throw new IllegalStateException("seat " + seat + " has no game controller yet");
        }
        final String method = frame.get("method").getAsString();
        switch (method) {
            case "selectButtonOk" -> {
                madeOn(input, method, -1);
                c.selectButtonOk();
            }
            case "selectButtonCancel" -> {
                // End Turn is Forge's own button 2 at a priority window. The exemption is
                // set BEFORE the click is sent, and setPhaseDelayOff now writes it directly
                // into the live YieldController (see its own comment) instead of racing the
                // click over the network, so this ordering is real rather than assumed.
                if (lastEnable2 && END_TURN_LABEL.equals(lastLabel2)) { setPhaseDelayOff(true); }
                if (cancelYield()) {
                    redrawWaitAfterYield();
                    return;
                }
                // A wait's bar, whose one live button is the yield's Cancel, composed while an earlier press was on its
                // way and pressed after that press ended the yield. Sent on, Forge's ActGate would hold it for the
                // seat's next input and answer that priority window as End Turn, yielding again.
                if (waitBar) {
                    PlayBridge.dropped(match, seat, method, -1, "its yield had already ended");
                    redrawWaitAfterYield();
                    return;
                }
                madeOn(input, method, -1);
                c.selectButtonCancel();
            }
            case "concede" -> c.concede();
            case "useMana" -> c.useMana(frame.get("color").getAsByte());
            case "selectPlayer" -> {
                final PlayerView who = player(frame.get("player"));
                madeOn(input, method, who.getId());
                c.selectPlayer(who, trigger(frame.get("triggerEvent")));
            }
            case "selectCard" -> {
                final CardView picked = card(frame.get("card"));
                clickedCard = picked.getId();
                // A click sent to answer a selection: for that selection only (MatchContext#selectionClicks).
                if (frame.has("forSelection") && frame.get("forSelection").getAsBoolean()) {
                    final Object selection = shownSelection;
                    if (selection == null) {
                        PlayBridge.dropped(match, seat, "selectCard", picked.getId(), "its selection had already closed");
                        return;
                    }
                    match.selectionClicks(seat).add(new Object[] { picked.getId(), selection });
                }
                final List<CardView> others = new ArrayList<>();
                for (final JsonElement e : frame.getAsJsonArray("otherCardViewsToSelect")) { others.add(card(e)); }
                madeOn(input, method, picked.getId());
                c.selectCard(picked, others, trigger(frame.get("triggerEvent")));
            }
            case "sendYieldUpdate" -> setTriggerDecision(frame.getAsJsonObject("update"));
            default -> throw new IllegalArgumentException("not an act: " + method);
        }
    }

    /**
     * A remembered answer to an optional trigger, or {@code ASK} to forget it. Only the
     * {@code triggerDecision} arm of {@code YieldUpdate} is taken from a browser.
     *
     * <p>Written straight into the server's live {@code YieldController} for the same
     * reason {@link #setPhaseDelayOff} is: the seat's {@code NetGameController} would
     * send it as its own network message, dispatched on a fresh thread, racing the Yes
     * the browser presses right after it. The server's controller for a remote seat
     * keeps decisions in its per-game cache, and {@code YieldController.apply} is the
     * path Forge's own {@code sendYieldUpdate} takes into it
     * ({@code YieldController.java:379-380}), read back by {@code getTriggerDecision}
     * ({@code :274-281}) when {@code confirmTrigger} next asks.
     */
    void setTriggerDecision(final JsonObject update) {
        if (!"triggerDecision".equals(update.get("update").getAsString())) {
            throw new IllegalArgumentException("only a triggerDecision is taken from a seat: " + update);
        }
        final PlayerControllerHuman human = liveHuman();
        if (human == null) {
            throw new IllegalStateException("seat " + seat + " has no live PlayerControllerHuman");
        }
        human.getYieldController().apply(new YieldUpdate.TriggerDecision(
            update.get("storageKey").getAsString(),
            AutoYieldStore.TriggerDecision.valueOf(update.get("decision").getAsString())));
    }

    CardView card(final JsonElement ref) {
        final int id = ref.getAsJsonObject().get("id").getAsInt();
        final CardView cv = getGameView().getTracker().getObj(TrackableTypes.CardViewType, id);
        if (cv == null) { throw new IllegalArgumentException("no card " + id + " in seat " + seat + "'s view"); }
        return cv;
    }

    PlayerView player(final JsonElement ref) {
        final int id = ref.getAsJsonObject().get("id").getAsInt();
        final PlayerView pv = getGameView().getTracker().getObj(TrackableTypes.PlayerViewType, id);
        if (pv == null) { throw new IllegalArgumentException("no player " + id + " in seat " + seat + "'s view"); }
        return pv;
    }

    static ITriggerEvent trigger(final JsonElement e) {
        if (e == null || e.isJsonNull()) { return null; }
        final JsonObject o = e.getAsJsonObject();
        return new MouseTriggerEvent(o.get("button").getAsInt(), o.get("x").getAsInt(), o.get("y").getAsInt());
    }
}
