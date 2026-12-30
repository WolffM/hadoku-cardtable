/*
 * What a card list's filter chips and sorts mean, as plain rules over a card's
 * name, type line, colours and mana value: the deck builder draws them
 * (`games/magic/ui/src/deck/cardOrder.ts`, `DeckEditor`'s chips) and the
 * server's card search answers by them (`server/src/pools/catalog.ts`), so a
 * page the server sends is already in the order and under the filter the
 * screen would put it in, and the next page continues it.
 */

import { colorIdentity, commandZoneAllowance, type CommandCard } from './command.ts';
import type { IdentityAllowance } from './deck-rules.ts';

/** The fields of a card these rules read; `@hadoku/shared`'s `DraftCard` has them all. */
export interface OrderedCard {
  readonly name: string;
  readonly typeLine: string;
  readonly colors: readonly string[];
  readonly manaValue: number;
  /** Read by the command-zone filter alone (`colorIdentity`, a commander's card filters), with its other faces. */
  readonly power?: string | undefined;
  readonly toughness?: string | undefined;
  readonly manaCost?: readonly string[] | undefined;
  readonly oracleText?: string | undefined;
  readonly faces?: readonly { readonly manaCost?: readonly string[] | undefined; readonly colors: readonly string[]; readonly typeLine: string; readonly oracleText?: string | undefined }[] | undefined;
}

/** The highest mana-value pile; higher mana values join it. */
export const MV_CAP = 6;

export const isLandFace = (card: OrderedCard): boolean => /\bLand\b/.test(card.typeLine);
export const isCreatureFace = (card: OrderedCard): boolean => /\bCreature\b/.test(card.typeLine);

/** A card's one type, in the order the sort and the counts draw them. */
export const CARD_TYPES = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land'] as const;
export type CardType = (typeof CARD_TYPES)[number];
const NAMED_TYPES = CARD_TYPES.filter((t) => t !== 'Creature' && t !== 'Land');

/** Land if it is a land, else Creature if it is one, else the first of the rest its type line names; null for none of them. */
export function cardTypeOf(card: OrderedCard): CardType | null {
  if (isLandFace(card)) return 'Land';
  if (isCreatureFace(card)) return 'Creature';
  return NAMED_TYPES.find((t) => new RegExp(`\\b${t}\\b`).test(card.typeLine)) ?? null;
}

/** A colour chip: one of the five, multicolour or colourless. */
export type ColorChip = 'W' | 'U' | 'B' | 'R' | 'G' | 'M' | 'C';
/** The colour chips, in the order the bar draws them. */
export const COLOR_FILTERS: readonly ColorChip[] = ['W', 'U', 'B', 'R', 'G', 'M', 'C'];

/** Whether `card` passes a colour filter: any of its colours chosen, or multicolour or colourless chosen and it is that. None chosen passes every card. */
export function passesColors(card: OrderedCard, chosen: ReadonlySet<ColorChip>): boolean {
  if (chosen.size === 0) return true;
  if (card.colors.length === 0) return chosen.has('C');
  if (card.colors.length > 1 && chosen.has('M')) return true;
  return card.colors.some((c) => chosen.has(c as ColorChip));
}

/** The type chips: a creature, any other spell, a land. */
export type TypeFilter = 'creature' | 'spell' | 'land';
export const TYPE_FILTERS: readonly TypeFilter[] = ['creature', 'spell', 'land'];

/** The chips a card list is narrowed by: colours (none: all), one type and one mana value (null: any). */
export interface CardFilter {
  readonly colors: ReadonlySet<ColorChip>;
  readonly type: TypeFilter | null;
  /** A mana value; `MV_CAP` holds every higher one. */
  readonly mv: number | null;
  /** A command zone: only the cards its deck may play (`commandZoneFilter`). Absent: any card. */
  readonly commandZone?: CommandZoneFilter | undefined;
}

/** A command zone as a filter: its cards' names, which is what a search sends, and what they admit. */
export interface CommandZoneFilter {
  readonly names: readonly string[];
  readonly allowance: IdentityAllowance;
}

/** Between a command zone's names on the wire (`zone=` on a card search): no card's name holds one. */
export const ZONE_SEPARATOR = '|';

/** The filter of a command zone holding `cards`: within their colours, or let out of them by their own rules (`command.ts`). */
export function commandZoneFilter(cards: readonly CommandCard[]): CommandZoneFilter {
  return { names: cards.map((c) => c.name), allowance: commandZoneAllowance(cards) };
}

/** Whether `card` passes every chip of `f`. */
export function passesFilter(card: OrderedCard, f: CardFilter): boolean {
  if (!passesColors(card, f.colors)) return false;
  if (f.type === 'creature' && !isCreatureFace(card)) return false;
  if (f.type === 'spell' && (isCreatureFace(card) || isLandFace(card))) return false;
  if (f.type === 'land' && !isLandFace(card)) return false;
  if (f.mv !== null && Math.min(MV_CAP, card.manaValue) !== f.mv) return false;
  if (f.commandZone !== undefined && !f.commandZone.allowance.couldAdmit(card, colorIdentity(card))) return false;
  return true;
}

/** The colour groups in their order: the five, multicolour, colourless, then lands. */
export type ColorGroup = ColorChip | 'L';
export const COLOR_GROUPS: readonly ColorGroup[] = ['W', 'U', 'B', 'R', 'G', 'M', 'C', 'L'];
const WUBRG = ['W', 'U', 'B', 'R', 'G'];

/** A card's colour group: a land's is `L`, whatever its colours. */
export function colorGroupOf(card: OrderedCard): ColorGroup {
  if (isLandFace(card)) return 'L';
  const colors = new Set(card.colors.filter((c) => WUBRG.includes(c)));
  if (colors.size === 0) return 'C';
  if (colors.size > 1) return 'M';
  return [...colors][0] as ColorChip;
}

export type SortKey = 'type' | 'mv' | 'color' | 'pick';
/** The sorts, in the order the bar offers them. */
export const SORT_KEYS: readonly SortKey[] = ['type', 'mv', 'color', 'pick'];

const colorRank = (card: OrderedCard): number => COLOR_GROUPS.indexOf(colorGroupOf(card));
const typeRank = (card: OrderedCard): number => {
  const t = cardTypeOf(card);
  return t === null ? CARD_TYPES.length : CARD_TYPES.indexOf(t);
};
const byName = (a: OrderedCard, b: OrderedCard): number => a.name.localeCompare(b.name);
const byMv = (a: OrderedCard, b: OrderedCard): number => a.manaValue - b.manaValue;
const byColor = (a: OrderedCard, b: OrderedCard): number => colorRank(a) - colorRank(b);
const byType = (a: OrderedCard, b: OrderedCard): number => typeRank(a) - typeRank(b);

const ORDER: Record<SortKey, ReadonlyArray<(a: OrderedCard, b: OrderedCard) => number>> = {
  mv: [byMv, byColor, byName],
  color: [byColor, byMv, byName],
  type: [byType, byMv, byColor, byName],
  // Arrival order: `sort` is stable, and nothing here tells two cards apart.
  pick: [],
};

/** `a` against `b` in `key`'s order: its keys, then the name; pick order calls every two cards equal. */
export function compareCards(key: SortKey, a: OrderedCard, b: OrderedCard): number {
  for (const f of ORDER[key]) {
    const r = f(a, b);
    if (r !== 0) return r;
  }
  return 0;
}

/** `items` in `key`'s order, each read through `face`. */
export function sortCards<T>(items: readonly T[], key: SortKey, face: (item: T) => OrderedCard): T[] {
  return [...items].sort((a, b) => compareCards(key, face(a), face(b)));
}
