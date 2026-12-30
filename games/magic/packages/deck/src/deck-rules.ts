/*
 * How a card changes the way a deck is built, and the one place that answers for it.
 *
 * Forge writes these on the card (`deck-rules.generated.ts`, read from its scripts by
 * `cli/gen-deck-rules.ts`): how many copies a deck may play (a basic land, Relentless Rats, Seven
 * Dwarves) and, while the card leads a deck, how big that deck may be (Whtz, the Bibliophile) and
 * which cards it may play outside its colours (Arvad of the Weatherlight, Tolabow, Faceless One).
 * The size check (`format.ts`), the copy check (`format.ts`), the colour-identity check
 * (`command.ts`) and the deck builder's card search (`card-order.ts`) all ask here and know no card
 * by name. A new card that bends a rule is a row in the table; a new kind of rule is a case below.
 *
 * Ported from Forge: `DeckFormat.canHaveAnyNumberOf` / `canHaveSpecificNumberInDeck`
 * (forge-core/src/main/java/forge/deck/DeckFormat.java:590-599), `DeckRuleSize` and its use at
 * DeckFormat.java:304-310, `DeckRuleColorIdentity` and `getCommanderConformanceProblem`'s use of it
 * and of `getAddsWildCardColor` (DeckFormat.java:435-530), and `CardRulesPredicates.restrictionList`
 * for the card filters. One reading is ours: an `AllowedAdditionalColor$` budget's colours are the
 * ones the deck's cards use, as Forge infers a wild colour's, where Forge's deck editor has the
 * player mark them on the commander first; a deck is legal here exactly when some marking would make
 * it legal there.
 */

import type { DeckColor } from './colors.ts';
import { FORGE_DECK_RULES } from './deck-rules.generated.ts';
import { poolNameKeys } from './deck.ts';

export type StatField = 'power' | 'toughness' | 'manaValue';
export type StatOp = 'EQ' | 'NE' | 'GT' | 'LT' | 'GE' | 'LE';

/** One branch of a Forge restriction list (`Creature.powerGE4`, `Basic.Land`, `Permanent.Legendary`): every part must hold. */
export interface CardMatch {
  /** Card types and supertypes the card has every one of: both sit before the dash of a type line. */
  readonly types: readonly string[];
  /** Subtypes, each marked a creature type or not: a Changeling card has every creature type. */
  readonly subtypes: readonly { readonly name: string; readonly creature: boolean }[];
  readonly stats: readonly { readonly field: StatField; readonly op: StatOp; readonly value: number }[];
  /** A permanent card: an artifact, battle, creature, enchantment, land or planeswalker. */
  readonly permanent: boolean;
}

/** A rule the card sets while it leads the deck, in the command zone. */
export type CommanderRule =
  /** `DeckRule:Size:AdjustMax$`: no ceiling, or the ceiling moved by a number. */
  | { readonly kind: 'size'; readonly adjustMax: 'unlimited' | number }
  /**
   * `DeckRule:ColorIdentity`: cards matching `exempt` may be any colour; and up to `count` colours
   * outside the commanders' may be played by the cards `for` matches (absent: any card).
   */
  | {
      readonly kind: 'identity';
      readonly exempt?: readonly CardMatch[];
      readonly extraColors?: { readonly count: number; readonly for?: readonly CardMatch[] };
    };

export interface CardDeckRules {
  /** Copies a deck may play: `null` any number, else that many, counted in the maindeck. Absent: the format's own limit. */
  readonly copies?: number | null;
  readonly commander?: readonly CommanderRule[];
}

/** What a card filter reads of a card: `@hadoku/shared`'s `DraftCard` has every field. */
export interface RuledCard {
  readonly typeLine: string;
  readonly power?: string | undefined;
  readonly toughness?: string | undefined;
  readonly manaValue?: number | undefined;
  readonly oracleText?: string | undefined;
}

const NO_RULES: CardDeckRules = {};

/** A card's deck rules, by its name or its front face's. */
export function deckRulesOf(name: string): CardDeckRules {
  for (const key of poolNameKeys(name)) {
    const found = FORGE_DECK_RULES.get(key);
    if (found !== undefined) return found;
  }
  return NO_RULES;
}

/**
 * How many copies of `name` the deck may play, and what counts them. A card's own number is checked
 * against the maindeck alone, the format's against maindeck and sideboard together — Forge's
 * asymmetry (DeckFormat.java:390-397), whose own comment says why: "Seven Dwarves can have 7 in the
 * deck. More than 7 in deck + sb is ok in Limited".
 */
export function copyLimit(name: string, formatLimit: number): { readonly limit: number; readonly counts: 'main' | 'total' } {
  const copies = deckRulesOf(name).copies;
  if (copies === undefined) return { limit: formatLimit, counts: 'total' };
  if (copies === null) return { limit: Number.POSITIVE_INFINITY, counts: 'total' };
  return { limit: copies, counts: 'main' };
}

function commanderRules(commandZone: readonly string[]): CommanderRule[] {
  return commandZone.flatMap((name) => deckRulesOf(name).commander ?? []);
}

/** The deck's size ceiling under the cards in its command zone: `base` (null, none) moved by their size rules. */
export function maxDeckSize(commandZone: readonly string[], base: number | null): number | null {
  let max = base;
  for (const rule of commanderRules(commandZone)) {
    if (rule.kind !== 'size') continue;
    if (rule.adjustMax === 'unlimited') max = null;
    else if (max !== null) max += rule.adjustMax;
  }
  return max;
}

/** The front face's types: `Legendary Creature — Elf` is `['Legendary', 'Creature']` and `['Elf']`. */
export function typeWords(typeLine: string): { types: string[]; subtypes: string[] } {
  const front = typeLine.split('//')[0]!;
  const [types = '', subtypes = ''] = front.split('—');
  return { types: types.trim().split(/\s+/).filter((w) => w !== ''), subtypes: subtypes.trim().split(/\s+/).filter((w) => w !== '') };
}

const PERMANENT_TYPES = ['Artifact', 'Battle', 'Creature', 'Enchantment', 'Land', 'Planeswalker'];

/** `CardFace.parsePT`: a `*` is 0 (`1+*` is 1); no printed number is no number, which no filter matches. */
function statOf(card: RuledCard, field: StatField): number | null {
  if (field === 'manaValue') return card.manaValue ?? null;
  const raw = field === 'power' ? card.power : card.toughness;
  if (raw === undefined) return null;
  const value = Number.parseInt(raw.replace(/\+\*|-\*|\*\+/g, '').replace(/\*/g, '0'), 10);
  return Number.isNaN(value) ? null : value;
}

function compare(op: StatOp, a: number, b: number): boolean {
  switch (op) {
    case 'EQ':
      return a === b;
    case 'NE':
      return a !== b;
    case 'GT':
      return a > b;
    case 'LT':
      return a < b;
    case 'GE':
      return a >= b;
    case 'LE':
      return a <= b;
  }
}

function hasChangeling(card: RuledCard): boolean {
  return (card.oracleText ?? '').split('\n').some((line) => line.replace(/\([^)]*\)/g, '').trim().toLowerCase() === 'changeling');
}

function matchesBranch(m: CardMatch, card: RuledCard): boolean {
  const { types, subtypes } = typeWords(card.typeLine);
  if (m.permanent && !PERMANENT_TYPES.some((t) => types.includes(t))) return false;
  if (!m.types.every((t) => types.includes(t))) return false;
  if (!m.subtypes.every((s) => subtypes.includes(s.name) || (s.creature && hasChangeling(card)))) return false;
  return m.stats.every((s) => {
    const value = statOf(card, s.field);
    return value !== null && compare(s.op, value, s.value);
  });
}

/** Whether `card` matches any branch of a restriction list. */
export function matchesAny(list: readonly CardMatch[], card: RuledCard): boolean {
  return list.some((m) => matchesBranch(m, card));
}

/**
 * What a command zone lets its deck play outside the commanders' colours. `admits` judges one card
 * of a deck and spends the extra colours it uses, so one call per card, in the deck's order, judges
 * the deck (Forge's own loop); `couldAdmit` asks of a card alone, for a search, and spends nothing.
 */
export interface IdentityAllowance {
  admits(card: RuledCard, cardIdentity: ReadonlySet<DeckColor>): boolean;
  couldAdmit(card: RuledCard, cardIdentity: ReadonlySet<DeckColor>): boolean;
}

export function identityAllowance(commandZone: readonly string[], identity: ReadonlySet<DeckColor>): IdentityAllowance {
  const rules = commanderRules(commandZone).flatMap((r) => (r.kind === 'identity' ? [r] : []));
  const budgets = rules.flatMap((r) => (r.extraColors === undefined ? [] : [{ ...r.extraColors, spent: new Set<DeckColor>() }]));
  const exempt = (card: RuledCard): boolean => rules.some((r) => r.exempt !== undefined && matchesAny(r.exempt, card));
  const missing = (cardIdentity: ReadonlySet<DeckColor>): DeckColor[] => [...cardIdentity].filter((c) => !identity.has(c));
  const fits = (b: (typeof budgets)[number], card: RuledCard, off: readonly DeckColor[], spent: ReadonlySet<DeckColor>): boolean =>
    (b.for === undefined || matchesAny(b.for, card)) && new Set([...spent, ...off]).size <= b.count;
  return {
    admits(card, cardIdentity) {
      const off = missing(cardIdentity);
      if (off.length === 0 || exempt(card)) return true;
      const budget = budgets.find((b) => fits(b, card, off, b.spent));
      if (budget === undefined) return false;
      for (const c of off) budget.spent.add(c);
      return true;
    },
    couldAdmit(card, cardIdentity) {
      const off = missing(cardIdentity);
      return off.length === 0 || exempt(card) || budgets.some((b) => fits(b, card, off, new Set()));
    },
  };
}
