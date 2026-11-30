/**
 * How a set of cards is put in order and grouped, wherever this app draws one:
 * the draft's picks and the deck builder (its pool's sorts and its deck's
 * piles) read the same groups, so a card sits under the same heading on both.
 *
 * Four orders, one per sort the players choose (`CardSortBar`): by TYPE (the
 * card's one type, `cardTypeOf`), by MANA VALUE (one pile per value up to
 * `MV_CAP`, higher values joining the last, lands after all of them), by
 * COLOUR (the five colours, multicolour, colourless, lands) and by PICK (the
 * order the cards arrived in, a pack's worth to a pile). Within a group, the
 * other keys order the cards, then the name; pick order keeps arrival order.
 *
 * ## A hand-made arrangement (`Layout`)
 *
 * Choosing a sort lays the piles out again from it (`piles: null`). A card
 * dragged anywhere makes the arrangement the player's own (`placeCard`): the
 * piles as they stand, kept as card ids. A card that arrives later goes to its
 * group's pile, before the first card there its sort puts after it, and
 * everything else stays where the player put it (`arrangePiles`).
 */

import { colorSymbolOf, type ColorSymbolId } from '../components/ColorSymbol.tsx';
import type { DraftCard } from '../draft/types.ts';

/** The highest mana-value pile; higher mana values join it. */
export const MV_CAP = 6;
/** A mana value as its pile is headed: the last pile, which holds every higher value, as `6+`. */
export const mvLabel = (mv: number | string): string => (Number(mv) >= MV_CAP ? `${MV_CAP}+` : String(mv));
/** The mana-value piles' span, as a sort's glyph. */
export const MV_SPAN = `0–${MV_CAP}`;

export const isLandFace = (card: DraftCard): boolean => /\bLand\b/.test(card.typeLine);
export const isCreatureFace = (card: DraftCard): boolean => /\bCreature\b/.test(card.typeLine);

/** A card's one type, in the order the sort and the counts draw them. */
export const CARD_TYPES = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land'] as const;
export type CardType = (typeof CARD_TYPES)[number];
const NAMED_TYPES = CARD_TYPES.filter((t) => t !== 'Creature' && t !== 'Land');

/** Land if it is a land, else Creature if it is one, else the first of the rest its type line names; null for none of them. */
export function cardTypeOf(card: DraftCard): CardType | null {
  if (isLandFace(card)) return 'Land';
  if (isCreatureFace(card)) return 'Creature';
  return NAMED_TYPES.find((t) => new RegExp(`\\b${t}\\b`).test(card.typeLine)) ?? null;
}

/** How many of `cards` are each type, in `CARD_TYPES`'s order; a type with none is left out. */
export function typeCounts(cards: readonly DraftCard[]): Array<[CardType, number]> {
  const n = new Map<CardType, number>();
  for (const card of cards) {
    const t = cardTypeOf(card);
    if (t !== null) n.set(t, (n.get(t) ?? 0) + 1);
  }
  return CARD_TYPES.flatMap((t) => (n.has(t) ? [[t, n.get(t)!] as [CardType, number]] : []));
}

export type ColorGroup = ColorSymbolId | 'L';
const COLOR_GROUPS: readonly ColorGroup[] = ['W', 'U', 'B', 'R', 'G', 'M', 'C', 'L'];

/** A colour filter's choices: the five colours, multicolour and colourless. */
export const COLOR_FILTERS: readonly ColorSymbolId[] = ['W', 'U', 'B', 'R', 'G', 'M', 'C'];

/** Whether `card` passes a colour filter: any of its colours chosen, or multicolour or colourless chosen and it is that. None chosen passes every card. */
export function passesColors(card: DraftCard, chosen: ReadonlySet<ColorSymbolId>): boolean {
  if (chosen.size === 0) return true;
  if (card.colors.length === 0) return chosen.has('C');
  if (card.colors.length > 1 && chosen.has('M')) return true;
  return card.colors.some((c) => chosen.has(c));
}

function colorGroupOf(card: DraftCard): ColorGroup {
  return isLandFace(card) ? 'L' : colorSymbolOf(card.colors);
}
const colorRank = (card: DraftCard): number => COLOR_GROUPS.indexOf(colorGroupOf(card));
const typeRank = (card: DraftCard): number => {
  const t = cardTypeOf(card);
  return t === null ? CARD_TYPES.length : CARD_TYPES.indexOf(t);
};

export type SortKey = 'type' | 'mv' | 'color' | 'pick';
/** The sorts, in the order the bar offers them. */
export const SORT_KEYS: readonly SortKey[] = ['type', 'mv', 'color', 'pick'];

/** A group's id: a mana value ('0'…'6', the last holding everything higher), a colour group, a type, or a run of picks ('P0', 'P1', …); 'L' is the lands by mana value or colour. */
export type GroupId = string;

/** A pile of picks in pick order: a pack's worth. */
export const PICK_PILE = 15;
/** A card no type of `CARD_TYPES` names. */
const OTHER_TYPE = 'Other';

const MV_GROUPS: readonly GroupId[] = [...Array.from({ length: MV_CAP + 1 }, (_, mv) => String(mv)), 'L'];
const TYPE_GROUPS: readonly GroupId[] = [...CARD_TYPES, OTHER_TYPE];

function groupOf(card: DraftCard, by: SortKey, at: number): GroupId {
  if (by === 'color') return colorGroupOf(card);
  if (by === 'type') return cardTypeOf(card) ?? OTHER_TYPE;
  if (by === 'pick') return `P${Math.floor(at / PICK_PILE)}`;
  return isLandFace(card) ? 'L' : String(Math.min(MV_CAP, card.manaValue));
}

/** Every group `by` can hold, in order; pick order's are as many as `count` cards fill. */
export function groupIds(by: SortKey, count = 0): readonly GroupId[] {
  if (by === 'mv') return MV_GROUPS;
  if (by === 'color') return COLOR_GROUPS;
  if (by === 'type') return TYPE_GROUPS;
  return Array.from({ length: Math.ceil(count / PICK_PILE) }, (_, i) => `P${i}`);
}

const byName = (a: DraftCard, b: DraftCard): number => a.name.localeCompare(b.name);
const byMv = (a: DraftCard, b: DraftCard): number => a.manaValue - b.manaValue;
const byColor = (a: DraftCard, b: DraftCard): number => colorRank(a) - colorRank(b);
const byType = (a: DraftCard, b: DraftCard): number => typeRank(a) - typeRank(b);

const ORDER: Record<SortKey, ReadonlyArray<(a: DraftCard, b: DraftCard) => number>> = {
  mv: [byMv, byColor, byName],
  color: [byColor, byMv, byName],
  type: [byType, byMv, byColor, byName],
  // Arrival order: `sort` is stable, and nothing here tells two cards apart.
  pick: [],
};
/** Inside a group, the keys after the one that made it: a mana-value pile by colour, a colour's or a type's by mana value. */
const WITHIN: Record<SortKey, SortKey> = { mv: 'color', color: 'mv', type: 'mv', pick: 'pick' };

function compare(key: SortKey, a: DraftCard, b: DraftCard): number {
  for (const f of ORDER[key]) {
    const r = f(a, b);
    if (r !== 0) return r;
  }
  return 0;
}

/** `items` in `key`'s order, each read through `face`. */
export function sortCards<T>(items: readonly T[], key: SortKey, face: (item: T) => DraftCard): T[] {
  return [...items].sort((a, b) => compare(key, face(a), face(b)));
}

/**
 * `items` in `by`'s groups, in the groups' order, each sorted by the keys
 * after `by`. Empty groups are left out unless `keepEmpty` (the deck's piles
 * keep every mana value, so a pile has a place to land in).
 */
export function groupCards<T>(items: readonly T[], by: SortKey, face: (item: T) => DraftCard, keepEmpty = false): Array<[GroupId, T[]]> {
  const groups = new Map<GroupId, T[]>(groupIds(by, items.length).map((id) => [id, []]));
  items.forEach((item, at) => groups.get(groupOf(face(item), by, at))!.push(item));
  for (const [id, cards] of groups) groups.set(id, sortCards(cards, WITHIN[by], face));
  return [...groups].filter(([, cards]) => keepEmpty || cards.length > 0);
}

/** A pool's arrangement: the sort it was laid out by, and the piles as the player left them (card ids), or null for the sort's own. */
export interface Layout {
  sort: SortKey;
  piles: ReadonlyArray<readonly [GroupId, readonly string[]]> | null;
}

/** What a build stored before arrangements were kept opens on: the mana-value piles, which were all there was. */
export const DEFAULT_LAYOUT: Layout = { sort: 'mv', piles: null };

/** The piles `layout` draws `cards` in: its own, with every card it does not hold yet at its sorted place (see the header). */
export function arrangePiles(cards: readonly DraftCard[], layout: Layout): Array<[GroupId, DraftCard[]]> {
  if (layout.piles === null) return groupCards(cards, layout.sort, (c) => c);
  const byId = new Map(cards.map((c) => [c.cardId, c]));
  const placed = new Set<string>();
  const piles: Array<[GroupId, DraftCard[]]> = layout.piles.map(([id, ids]) => [
    id,
    ids.flatMap((cardId) => {
      const card = byId.get(cardId);
      if (card === undefined || placed.has(cardId)) return [];
      placed.add(cardId);
      return [card];
    }),
  ]);
  const order = groupIds(layout.sort, cards.length);
  cards.forEach((card, at) => {
    if (placed.has(card.cardId)) return;
    const id = groupOf(card, layout.sort, at);
    let pile = piles.find(([g]) => g === id);
    if (pile === undefined) {
      pile = [id, []];
      // Before the first pile its sort puts after it; a pile the player's own drags made keeps its place.
      const rank = order.indexOf(id);
      const next = piles.findIndex(([g]) => order.indexOf(g) > rank);
      piles.splice(next === -1 ? piles.length : next, 0, pile);
    }
    const within = WITHIN[layout.sort];
    const before = pile[1].findIndex((c) => compare(within, card, c) < 0);
    pile[1].splice(before === -1 ? pile[1].length : before, 0, card);
  });
  return piles.filter(([, pile]) => pile.length > 0);
}

/** `layout` with `cardId` moved into pile `to`, before the card `before` (null: at its end): the player's own arrangement from here on. */
export function placeCard(cards: readonly DraftCard[], layout: Layout, cardId: string, to: GroupId, before: string | null): Layout {
  const piles = arrangePiles(cards, layout).map(([id, pile]): [GroupId, string[]] => [id, pile.map((c) => c.cardId).filter((c) => c !== cardId)]);
  const pile = piles.find(([id]) => id === to);
  if (pile === undefined) return layout;
  const at = before === null ? -1 : pile[1].indexOf(before);
  pile[1].splice(at === -1 ? pile[1].length : at, 0, cardId);
  return { sort: layout.sort, piles: piles.filter(([, ids]) => ids.length > 0) };
}

/** A layout read back from storage; anything else, an old build's absence included, is `DEFAULT_LAYOUT`. */
export function layoutFrom(value: unknown): Layout {
  if (typeof value !== 'object' || value === null) return DEFAULT_LAYOUT;
  const { sort, piles } = value as { sort?: unknown; piles?: unknown };
  if (!SORT_KEYS.includes(sort as SortKey)) return DEFAULT_LAYOUT;
  if (piles === null) return { sort: sort as SortKey, piles: null };
  const ok =
    Array.isArray(piles) &&
    piles.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && Array.isArray(p[1]) && (p[1] as unknown[]).every((id) => typeof id === 'string'));
  return ok ? { sort: sort as SortKey, piles: piles as Layout['piles'] } : { sort: sort as SortKey, piles: null };
}
