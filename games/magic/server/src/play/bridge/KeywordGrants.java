/*
 * hadoku-cardtable: which card gave each keyword.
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

import forge.game.Game;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;

import com.google.common.eventbus.Subscribe;

/**
 * Which card gave each keyword a battlefield card has from an effect (the operator, 2026-11-28: a
 * keyword's tip said "from an effect" and should name the card). Forge keeps a layer-6 keyword change
 * per {@code (timestamp, static ability id)} ({@code Card.changedCardKeywords},
 * {@code Card.addChangedCardKeywords}): a static's change names its ability, whose host is the source
 * (an aura, an equipment, an anthem), but a one-shot effect's ({@code PumpEffect}, {@code PumpAllEffect},
 * {@code AnimateEffectBase}, {@code ProtectEffect} …) is filed under static id 0 with nothing but its
 * timestamp. Those are made while their spell or ability resolves, so this journal reads each new one
 * as it appears ({@code GameEventCardStatsChanged}, which those effects fire, the resolution's own
 * {@code GameEventSpellResolved}, and every state frame) and files its timestamp under
 * {@code MagicStack.getResolvingAbility()}'s host; one first seen outside a resolution is filed as
 * unknown, so a later resolution never claims it. One journal per game.
 */
final class KeywordGrants {
    private static final java.util.Map<Game, KeywordGrants> BY_GAME = java.util.Collections.synchronizedMap(new java.util.WeakHashMap<>());
    private static final int UNKNOWN = -1;

    private final Game game;
    private final java.util.Map<Long, Integer> sourceOf = new java.util.HashMap<>();

    private KeywordGrants(final Game game) {
        this.game = game;
    }

    /** The game's journal, made and subscribed the first time it is asked for. */
    static KeywordGrants of(final Game game) {
        synchronized (BY_GAME) {
            return BY_GAME.computeIfAbsent(game, g -> {
                final KeywordGrants k = new KeywordGrants(g);
                g.subscribeToEvents(k);
                return k;
            });
        }
    }

    @Subscribe
    public void statsChanged(final forge.game.event.GameEventCardStatsChanged ev) {
        note();
    }

    @Subscribe
    public void resolved(final forge.game.event.GameEventSpellResolved ev) {
        note();
    }

    /** Files every effect keyword change on a battlefield not seen yet under what is resolving now. */
    private synchronized void note() {
        final forge.game.zone.MagicStack stack = game.getStack();
        final SpellAbility resolving = stack.isResolving() ? stack.getResolvingAbility() : null;
        final forge.game.card.Card host = resolving == null ? null : shown(resolving.getHostCard());
        final int source = host == null ? UNKNOWN : host.getId();
        for (final forge.game.card.Card c : game.getCardsIn(ZoneType.Battlefield)) {
            for (final com.google.common.collect.Table.Cell<Long, Long, forge.game.keyword.KeywordsChange> cell : c.getChangedCardKeywords().cellSet()) {
                if (cell.getColumnKey() != 0L) { continue; }
                sourceOf.putIfAbsent(cell.getRowKey(), source);
            }
        }
    }

    /** The card the board draws for {@code host}: an effect card (drawn nowhere) is the card that made it. */
    private static forge.game.card.Card shown(final forge.game.card.Card host) {
        return host != null && host.isImmutable() && host.getEffectSource() != null ? host.getEffectSource() : host;
    }

    /** The card a keyword instance came from, or null when Forge's record does not say. */
    private synchronized Integer sourceOf(final long timestamp, final forge.game.keyword.KeywordInterface kw) {
        final forge.game.staticability.StaticAbility st = kw.getStatic();
        if (st != null) { return st.getHostCard() == null ? null : shown(st.getHostCard()).getId(); }
        final Integer id = sourceOf.get(timestamp);
        return id == null || id == UNKNOWN ? null : id;
    }

    /**
     * {@code [cardId, keyword, sourceId]} for every keyword an effect gave a battlefield card whose
     * source is known, the keyword in Forge's own words ({@code KeywordInterface.getOriginal}). A full
     * snapshot each time; null when the battlefields cannot be read, so the client keeps what it had.
     */
    static JsonArray json(final Game game) {
        if (game == null) { return new JsonArray(); }
        final KeywordGrants grants = of(game);
        grants.note();
        final JsonArray out = new JsonArray();
        for (final forge.game.card.Card c : game.getCardsIn(ZoneType.Battlefield)) {
            for (final com.google.common.collect.Table.Cell<Long, Long, forge.game.keyword.KeywordsChange> cell : c.getChangedCardKeywords().cellSet()) {
                for (final forge.game.keyword.KeywordInterface kw : cell.getValue().getKeywords()) {
                    final Integer source = grants.sourceOf(cell.getRowKey(), kw);
                    if (source == null) { continue; }
                    final JsonArray row = new JsonArray();
                    row.add(c.getId());
                    row.add(kw.getOriginal());
                    row.add(source);
                    out.add(row);
                }
            }
        }
        return out;
    }
}
