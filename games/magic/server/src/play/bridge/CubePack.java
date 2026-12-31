/*
 * hadoku-cardtable: the pack Booster Tutor opens in a cube draft's match.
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

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import forge.StaticData;
import forge.game.Game;
import forge.item.PaperCard;
import forge.util.MyRandom;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * What "open a sealed Magic booster pack" opens in a match whose decks were drafted from a cube: a
 * pack of that cube, {@code size} of its cards at random, not Forge's random booster of a random
 * edition (operator, 2026-12-30: <i>"in cube, it should open a cube pack, not a random magic pack"</i>).
 * The config's {@code cubePack} ({@code forge-spec.ts}'s {@code cubePack}) names the cube's cards; each
 * open draws from the match's own random ({@link MyRandom#getRandom}, bound on the game thread), so a
 * seeded match opens the same pack. A name Forge has no card for is left out of every pack.
 */
final class CubePack {
    private final List<String> names;
    private final int size;
    private List<PaperCard> cards;

    private CubePack(final List<String> names, final int size) {
        this.names = names;
        this.size = size;
    }

    /** The config's {@code cubePack}, or null when it has none. */
    static CubePack of(final JsonObject root) {
        if (!root.has("cubePack") || root.get("cubePack").isJsonNull()) {
            return null;
        }
        final JsonObject o = root.getAsJsonObject("cubePack");
        final List<String> names = new ArrayList<>();
        for (final JsonElement e : o.getAsJsonArray("cards")) {
            names.add(e.getAsString());
        }
        return new CubePack(names, o.get("size").getAsInt());
    }

    /** Sets {@code game}'s booster source to this cube's packs. */
    void install(final Game game) {
        game.setBoosterSource(this::open);
    }

    private List<PaperCard> open() {
        if (cards == null) {
            final List<PaperCard> found = new ArrayList<>();
            for (final String name : names) {
                final PaperCard card = StaticData.instance().getCommonCards().getCard(name);
                if (card == null) {
                    System.err.println("[bridge] cubePack: Forge has no card named " + name);
                } else {
                    found.add(card);
                }
            }
            cards = found;
        }
        final List<PaperCard> deck = new ArrayList<>(cards);
        Collections.shuffle(deck, MyRandom.getRandom());
        return new ArrayList<>(deck.subList(0, Math.min(size, deck.size())));
    }
}
