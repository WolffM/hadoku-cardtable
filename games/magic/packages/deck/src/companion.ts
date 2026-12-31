/*
 * A deck's companion (CR 702.139): one card outside the game whose condition the starting deck meets.
 *
 * The deck names it (`Deck.companion`) and keeps it in its sideboard, which is where Forge looks for
 * one: `Player.assignCompanion` (forge-game/src/main/java/forge/game/player/Player.java:3245) offers
 * every sideboard card whose `K:Companion` condition the library meets and moves the choice to the
 * command zone. Forge never refuses a deck for it, it only leaves the companion out, so this is the
 * gate: the deck builder and the room's check both ask `companionIssues`.
 *
 * The ten conditions are Forge's own `K:Companion` lines (forge-gui/res/cardsfolder, the `Companion`
 * keyword in forge-game/src/main/java/forge/game/keyword/Companion.java), each read here over the type
 * line, mana cost and rules text a browser has. One difference from Forge, on purpose: Forge checks
 * the library alone, and the Comprehensive Rules count a commander as part of the starting deck
 * (CR 702.139a, 903.5), so a commander here must meet the condition too.
 */

import { isBasicLand, type Deck, type DeckIssue } from "./deck.ts";
import { typeWords } from "./deck-rules.ts";
import type { CardFacts, CommandCard } from "./command.ts";

/** The core types a permanent card can have (CR 110.4). */
const PERMANENT_TYPES = new Set([
  "Artifact",
  "Battle",
  "Creature",
  "Enchantment",
  "Land",
  "Planeswalker",
]);
/** Every core type, for Umori's "shares a card type" (CR 205.2a). */
const CARD_TYPES = new Set([
  ...PERMANENT_TYPES,
  "Instant",
  "Sorcery",
  "Kindred",
  "Tribal",
]);
/** The basic land types, each of which grants a mana ability, an activated ability (CR 305.6). */
const BASIC_LAND_TYPES = new Set([
  "Plains",
  "Island",
  "Swamp",
  "Mountain",
  "Forest",
]);
/** Kaheera's creature types (`Creature.Cat,Creature.Elemental,…`). */
const KAHEERA_TYPES = ["Cat", "Elemental", "Nightmare", "Dinosaur", "Beast"];
/**
 * Keywords that are activated abilities without a colon in their printed line (CR 702: each says
 * "[cost]: …" in its rules). Cycling covers every typed cycling (`Plainscycling`, `Landcycling`).
 */
const ACTIVATED_KEYWORDS =
  /^(equip|fortify|reconfigure|crew|ninjutsu|level up|outlast|scavenge|unearth|embalm|eternalize|encore|transmute|forecast|bloodrush|boast|transfigure|reinforce|craft|station|[a-z]*cycling)\b/i;

function rulesText(text: string | undefined): string {
  return (text ?? "").replace(/\([^)]*\)/g, "");
}

function types(card: CommandCard): string[] {
  return typeWords(card.typeLine).types;
}

function isLand(card: CommandCard): boolean {
  return types(card).includes("Land");
}

function isPermanent(card: CommandCard): boolean {
  return types(card).some((t) => PERMANENT_TYPES.has(t));
}

function manaValue(card: CommandCard): number {
  return card.manaValue ?? 0;
}

/**
 * Whether the card has an activated ability: a rules line with a cost and a colon before any quoted
 * text (a quote grants the ability to something else), a keyword that is one, or a basic land type's
 * mana ability. Forge reads the parsed abilities (`hasAbility Activated`, CardStateProperty.java:116);
 * this reads the printed text.
 */
function hasActivatedAbility(card: CommandCard): boolean {
  if (typeWords(card.typeLine).subtypes.some((s) => BASIC_LAND_TYPES.has(s)))
    return true;
  return rulesText(card.oracleText)
    .split("\n")
    .some((line) => {
      const own = line.split('"')[0]!;
      return (
        own.includes(":") ||
        own.split(/[,;]/).some((k) => ACTIVATED_KEYWORDS.test(k.trim()))
      );
    });
}

/** Changeling: every creature type (CR 702.73a). */
function hasEveryCreatureType(card: CommandCard): boolean {
  return /(^|\n)\s*Changeling\b/.test(rulesText(card.oracleText));
}

/** A condition every card in the starting deck must meet alone. */
interface EachCard {
  readonly each: (card: CommandCard) => boolean;
}

/** A condition on the starting deck as a whole: the cards that break it, or `true` for a whole-deck break. */
interface WholeDeck {
  readonly whole: (
    cards: readonly CommandCard[],
    size: number,
    minSize: number,
  ) => readonly string[] | true;
}

type Condition = EachCard | WholeDeck;

/** Nonland cards that share a name with another nonland card: Lutri's (`Special:UniqueNames`). */
function repeatedNames(cards: readonly CommandCard[]): string[] {
  const seen = new Map<string, number>();
  for (const c of cards)
    if (!isLand(c)) seen.set(c.name, (seen.get(c.name) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([name]) => name);
}

/**
 * No card with two of the same symbol in its mana cost: Jegantha's (`Special:UniqueManaSymbols`,
 * `Player.allCardsUniqueManaSymbols`, Player.java:3221). A split card's halves count together, as the
 * catalog writes them as one cost and as Forge reads them; a generic number is one symbol.
 */
function repeatsASymbol(card: CommandCard): boolean {
  const cost = card.manaCost ?? [];
  return new Set(cost).size !== cost.length;
}

/** The companions' conditions, by the condition sentence each one prints after `Companion —`. */
const CONDITIONS: ReadonlyArray<readonly [RegExp, Condition]> = [
  // Lurrus of the Dream-Den: `Permanent.cmcLE2,Instant,Sorcery`.
  [
    /^Each permanent card in your starting deck has mana value 2 or less\.?$/i,
    { each: (c) => !isPermanent(c) || manaValue(c) <= 2 },
  ],
  // Gyruda, Doom of Depths: `Card.cmcM20`.
  [
    /^Your starting deck contains only cards with even mana values?\.?$/i,
    { each: (c) => manaValue(c) % 2 === 0 },
  ],
  // Obosh, the Preypiercer: `Card.cmcM21,Land`.
  [
    /^Your starting deck contains only cards with odd mana values? and land cards\.?$/i,
    { each: (c) => isLand(c) || manaValue(c) % 2 === 1 },
  ],
  // Keruga, the Macrosage: `Card.cmcGE3,Land`.
  [
    /^Your starting deck contains only cards with mana value 3 or greater and land cards\.?$/i,
    { each: (c) => isLand(c) || manaValue(c) >= 3 },
  ],
  // Kaheera, the Orphanguard: `Creature.Cat,…,Card.nonCreature`.
  [
    /^Each creature card in your starting deck is a Cat, Elemental, Nightmare, Dinosaur, or Beast card\.?$/i,
    {
      each: (c) =>
        !types(c).includes("Creature") ||
        hasEveryCreatureType(c) ||
        typeWords(c.typeLine).subtypes.some((s) => KAHEERA_TYPES.includes(s)),
    },
  ],
  // Zirda, the Dawnwaker: `Permanent.hasAbility Activated,Instant,Sorcery`.
  [
    /^Each permanent card in your starting deck has an activated ability\.?$/i,
    { each: (c) => !isPermanent(c) || hasActivatedAbility(c) },
  ],
  // Jegantha, the Wellspring: `Special:UniqueManaSymbols`.
  [
    /^No card in your starting deck has more than one of the same mana symbol in its mana cost\.?$/i,
    { each: (c) => !repeatsASymbol(c) },
  ],
  // Lutri, the Spellchaser: `Special:UniqueNames`.
  [
    /^Each nonland card in your starting deck has a different name\.?$/i,
    { whole: (cards) => repeatedNames(cards) },
  ],
  // Yorion, Sky Nomad: `Special:DeckSizePlus20`.
  [
    /^Your starting deck contains at least twenty cards more than the minimum deck size\.?$/i,
    { whole: (_, size, min) => (size >= min + 20 ? [] : true) },
  ],
  // Umori, the Collector: `Special:SharesCardType`.
  [
    /^Each nonland card in your starting deck shares a card type\.?$/i,
    {
      whole: (cards) => {
        const nonland = cards.filter((c) => !isLand(c));
        const shared = nonland.reduce<Set<string> | null>((acc, c) => {
          const own = new Set(types(c).filter((t) => CARD_TYPES.has(t)));
          return acc === null
            ? own
            : new Set([...acc].filter((t) => own.has(t)));
        }, null);
        return shared === null || shared.size > 0 ? [] : true;
      },
    },
  ],
];

/** The condition sentence a card prints after `Companion —`, or null for a card without the keyword. */
export function companionCondition(
  card: Pick<CommandCard, "oracleText">,
): string | null {
  for (const line of (card.oracleText ?? "").split("\n")) {
    const found = /^\s*Companion\s*[—-]\s*(.+?)\s*$/.exec(rulesText(line));
    if (found !== null) return found[1]!;
  }
  return null;
}

/** Whether the card is a companion: it has the keyword (CR 702.139). */
export function isCompanion(card: Pick<CommandCard, "oracleText">): boolean {
  return companionCondition(card) !== null;
}

function conditionOf(card: CommandCard): Condition | null {
  const sentence = companionCondition(card);
  if (sentence === null) return null;
  return CONDITIONS.find(([pattern]) => pattern.test(sentence))?.[1] ?? null;
}

function issue(
  kind: DeckIssue["kind"],
  message: string,
  cardName: string | null = null,
): DeckIssue {
  return { kind, message, card: null, cardName, count: null, limit: null };
}

/** A basic land the table supplies: a land with mana value 0 and its type's mana ability, whether or not the facts know it. */
function basicFacts(name: string): CommandCard {
  const type =
    {
      Plains: "Plains",
      Island: "Island",
      Swamp: "Swamp",
      Mountain: "Mountain",
      Forest: "Forest",
    }[name] ?? "";
  return {
    name,
    colors: [],
    typeLine: `Basic Land — ${type}`.trim(),
    oracleText: "",
    manaCost: [],
    manaValue: 0,
  };
}

/**
 * Every way the deck's companion fails: empty means legal, or no companion. The starting deck is the
 * maindeck, its basics and its command zone (a commander is in it, CR 903.5); the companion is a
 * sideboard card and outside it. `minSize` is the format's deck floor, counted as `deckSize` counts,
 * which Yorion's condition reads. A card the facts do not know is a card nothing can judge, and is
 * passed over, as the commander's colour check passes it.
 */
export function companionIssues(
  deck: Deck,
  facts: CardFacts,
  minSize: number,
): DeckIssue[] {
  const name = deck.companion;
  if (name === undefined) return [];
  if (!deck.sideboard.some((e) => e.card.name === name))
    return [
      issue(
        "illegal-companion",
        `${name} is the companion but is not in the sideboard`,
        name,
      ),
    ];
  const companion = facts(name);
  if (companion === undefined)
    return [
      issue(
        "illegal-companion",
        `${name} is not a card this table knows`,
        name,
      ),
    ];
  if (!isCompanion(companion))
    return [issue("illegal-companion", `${name} is not a companion`, name)];
  const condition = conditionOf(companion);
  if (condition === null)
    return [
      issue(
        "illegal-companion",
        `${name}'s condition is not one this table can check`,
        name,
      ),
    ];

  const starting: CommandCard[] = [];
  let size = 0;
  for (const entry of [...deck.main, ...deck.basics, ...(deck.command ?? [])]) {
    size += entry.count;
    const card =
      facts(entry.card.name) ??
      (isBasicLand(entry.card) ? basicFacts(entry.card.name) : undefined);
    if (card !== undefined)
      for (let i = 0; i < entry.count; i += 1) starting.push(card);
  }

  const breaking =
    "each" in condition
      ? [
          ...new Set(
            starting.filter((c) => !condition.each(c)).map((c) => c.name),
          ),
        ]
      : condition.whole(starting, size, minSize);
  if (breaking === true)
    return [
      issue(
        "breaks-companion",
        `the deck does not meet ${name}'s condition`,
        null,
      ),
    ];
  return breaking.map((card) =>
    issue("breaks-companion", `${card} breaks ${name}'s condition`, card),
  );
}
