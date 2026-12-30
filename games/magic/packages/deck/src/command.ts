/*
 * The command zone's rules: a Commander, Duel Commander or Oathbreaker deck's commander (or pair),
 * or its Oathbreaker and signature spell, and every other card within their colour identity.
 *
 * A port of Forge's own check, as `format.ts` is of its size and copy rules: `DeckFormat.
 * getCommanderConformanceProblem` (forge-core/src/main/java/forge/deck/DeckFormat.java:436-530) and
 * the `CardRules` predicates it asks (forge-core/src/main/java/forge/card/CardRules.java:323-405).
 * Forge itself never refuses a deck here: the bridge turns its legality check off
 * (`PlayBridge.java`, `ENFORCE_DECK_LEGALITY`), so this is the gate. Where Forge reads a card's
 * parsed abilities, this reads its type line and rules text, which the browser has too, so the deck
 * builder and the room's gate give one answer.
 *
 * A commander that lets its deck play cards outside its colours (Arvad of the Weatherlight, Tolabow,
 * Faceless One) is `deck-rules.ts`'s `identityAllowance`, the same one the deck builder's search asks.
 */

import { DECK_COLORS, type DeckColor } from './colors.ts';
import { isBasicLand, poolNameKeys, type Deck, type DeckIssue } from './deck.ts';
import { identityAllowance, typeWords, type IdentityAllowance } from './deck-rules.ts';

/** What a deck's command zone holds: a commander (or a legal pair), or an Oathbreaker and its signature spell. */
export type CommandKind = 'commander' | 'oathbreaker';

/** A card as far as the command zone's rules read it: `@hadoku/shared`'s `DraftCard` has every field. */
export interface CommandCardFace {
  readonly manaCost?: readonly string[] | undefined;
  readonly colors: readonly string[];
  readonly typeLine: string;
  readonly oracleText?: string | undefined;
}

export interface CommandCard extends CommandCardFace {
  readonly name: string;
  readonly power?: string | undefined;
  /** Read by a commander's card filters alone (`deck-rules.ts`: Hadran's `Creature.powerGE4`, Maular's `cmcGE7`). */
  readonly toughness?: string | undefined;
  readonly manaValue?: number | undefined;
  /** Its other faces (a transformed back, a modal back, a split half), each counted in its identity. */
  readonly faces?: readonly CommandCardFace[] | undefined;
}

/** The basic land types and the colour each one's intrinsic mana ability makes (CR 305.6). */
const BASIC_TYPE_COLOR: Readonly<Record<string, DeckColor>> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };

/** Rules text without its reminder text (CR 207.2), which no rule reads. */
function rulesText(text: string): string {
  return text.replace(/\([^)]*\)/g, '');
}

/** The colours of the mana symbols in one `{…}` symbol or a mana cost token (`W`, `W/U`, `G/P`, `2/W`). */
function symbolColors(symbol: string): DeckColor[] {
  return DECK_COLORS.filter((c) => symbol.split('/').includes(c));
}

function faceIdentity(face: CommandCardFace, into: Set<DeckColor>): void {
  for (const c of face.colors) if ((DECK_COLORS as readonly string[]).includes(c)) into.add(c as DeckColor);
  for (const token of face.manaCost ?? []) for (const c of symbolColors(token)) into.add(c);
  for (const [, symbol] of rulesText(face.oracleText ?? '').matchAll(/\{([^}]+)\}/g)) for (const c of symbolColors(symbol!)) into.add(c);
  const subtypes = face.typeLine.split('—')[1] ?? '';
  for (const word of subtypes.split(/\s+/)) {
    const color = BASIC_TYPE_COLOR[word];
    if (color !== undefined) into.add(color);
  }
}

/**
 * A card's colour identity (CR 903.4): the colours of the mana symbols in its mana cost and its rules
 * text, reminder text left out, the colours its colour indicator or a defining ability gives it, and
 * a basic land type's colour (its intrinsic ability, CR 903.4d), over every face.
 */
export function colorIdentity(card: CommandCard): Set<DeckColor> {
  const out = new Set<DeckColor>();
  faceIdentity(card, out);
  for (const face of card.faces ?? []) faceIdentity(face, out);
  return out;
}

/** The keyword lines of a card's rules text, each keyword on its own: `Flying, partner` is two. */
function keywords(card: CommandCard): string[] {
  return rulesText(card.oracleText ?? '')
    .split('\n')
    .flatMap((line) => line.split(/[,;]/))
    .map((k) => k.trim())
    .filter((k) => k !== '');
}

function hasKeyword(card: CommandCard, keyword: string): boolean {
  return keywords(card).some((k) => k.toLowerCase() === keyword.toLowerCase());
}

/** `Partner with Pir, Imaginative Rascal`: the one it names. */
function partnerWith(card: CommandCard): string | null {
  for (const line of rulesText(card.oracleText ?? '').split('\n')) {
    const named = /^Partner with (.+?)\s*$/i.exec(line.trim());
    if (named !== null) return named[1]!;
  }
  return null;
}

/** `Partner—Survivors`, `Friends forever`: a kind of partner that pairs only with its own kind. */
function partnerType(card: CommandCard): string | null {
  for (const k of keywords(card)) {
    const typed = /^Partner\s*[—-]\s*(.+)$/i.exec(k);
    if (typed !== null) return typed[1]!.toLowerCase();
    if (k.toLowerCase() === 'friends forever') return 'friends forever';
  }
  return null;
}

/** `CardRules.canBeBackground` (CardRules.java:385). */
function isBackground(card: CommandCard): boolean {
  return typeWords(card.typeLine).subtypes.includes('Background');
}

/** `CardRules.isDoctor`: exactly the two subtypes Time Lord and Doctor ("Time Lord" is one subtype of two words). */
function isDoctor(card: CommandCard): boolean {
  return typeWords(card.typeLine).subtypes.join(' ') === 'Time Lord Doctor';
}

function saysCommander(card: CommandCard): boolean {
  return (card.oracleText ?? '').includes('can be your commander');
}

/** `CardRules.canBeCommander` (CardRules.java:323): a legendary creature or vehicle, a Spacecraft with power, a Background, or a card that says so. */
export function canBeCommander(card: CommandCard): boolean {
  if (saysCommander(card) || isBackground(card)) return true;
  const { types, subtypes } = typeWords(card.typeLine);
  if (!types.includes('Legendary')) return false;
  return canBeCreature(card) || subtypes.includes('Vehicle') || (subtypes.includes('Spacecraft') && card.power !== undefined);
}

/**
 * `CardRules.canBeCreature`: a creature, or a card a defining ability makes one off the battlefield
 * (Grist, the Hunger Tide: "As long as Grist isn't on the battlefield, it's a 1/1 Insect creature").
 */
function canBeCreature(card: CommandCard): boolean {
  return typeWords(card.typeLine).types.includes('Creature') || /isn't on the battlefield, it's an? [^.]*\bcreature\b/.test(card.oracleText ?? '');
}

/** `CardRules.canBeOathbreaker` (CardRules.java:398): a planeswalker, or a card that says it can be your commander. */
export function canBeOathbreaker(card: CommandCard): boolean {
  return saysCommander(card) || typeWords(card.typeLine).types.includes('Planeswalker');
}

/** `CardRules.canBeSignatureSpell`: an instant or a sorcery. */
function canBeSignatureSpell(card: CommandCard): boolean {
  const { types } = typeWords(card.typeLine);
  return types.includes('Instant') || types.includes('Sorcery');
}

/** `CardRules.canBePartnerCommanders` (CardRules.java:339), outside Commander Draft. */
export function canPartner(a: CommandCard, b: CommandCard): boolean {
  if (hasKeyword(a, 'Partner') && hasKeyword(b, 'Partner')) return true;
  if (partnerWith(a) === b.name && partnerWith(b) === a.name) return true;
  const type = partnerType(a);
  if (type !== null && type === partnerType(b)) return true;
  if ((hasKeyword(a, 'Choose a Background') && isBackground(b)) || (hasKeyword(b, 'Choose a Background') && isBackground(a))) return true;
  return (isDoctor(a) && hasKeyword(b, "Doctor's companion")) || (hasKeyword(a, "Doctor's companion") && isDoctor(b));
}

/** Whether `card` may lead beside a second commander of some kind (`canPartner`'s abilities, either side of each). */
function takesPartner(card: CommandCard): boolean {
  return (
    hasKeyword(card, 'Partner') ||
    partnerWith(card) !== null ||
    partnerType(card) !== null ||
    hasKeyword(card, 'Choose a Background') ||
    isBackground(card) ||
    isDoctor(card) ||
    hasKeyword(card, "Doctor's companion")
  );
}

/**
 * Whether a command zone holding `cards` (their faces, in order) can take no more: what narrows a
 * deck's cards to their colours. An Oathbreaker's colours are its signature spell's bound too, so
 * one is enough; a commander waits for its partner while it has a partner ability.
 */
export function commandZoneSettled(kind: CommandKind, cards: readonly CommandCard[]): boolean {
  if (cards.length === 0) return false;
  if (kind === 'oathbreaker') return cards.some(canBeOathbreaker);
  return cards.length >= 2 || !takesPartner(cards[0]!);
}

/** What the rules know of each card the deck names; a name it cannot answer is a card the gate cannot judge. */
export type CardFacts = (name: string) => CommandCard | undefined;

function issue(kind: DeckIssue['kind'], message: string, cardName: string | null = null, count: number | null = null, limit: number | null = null): DeckIssue {
  return { kind, message, card: null, cardName, count, limit };
}

/**
 * Every way the deck's command zone fails its format, and every card outside its identity: empty
 * means legal. `bannedAsCommander` is a format's list of cards a deck may play but not lead (Duel
 * Commander's). The command zone's size and the deck's are `formatIssues`'s.
 */
export function commandIssues(deck: Deck, kind: CommandKind, facts: CardFacts, bannedAsCommander: ReadonlySet<string> = new Set()): DeckIssue[] {
  const banned = new Set([...bannedAsCommander].flatMap(poolNameKeys));
  const named = (deck.command ?? []).flatMap((e) => Array.from({ length: e.count }, () => e.card.name));
  const cards: CommandCard[] = [];
  const out: DeckIssue[] = [];
  for (const name of named) {
    const card = facts(name);
    if (card === undefined) out.push(issue('illegal-commander', `${name} is not a card this table knows`, name));
    else cards.push(card);
  }
  if (out.length > 0) return out;

  let identity = new Set<DeckColor>();
  if (kind === 'oathbreaker') {
    const oathbreaker = cards.find(canBeOathbreaker);
    const spell = cards.find((c) => c !== oathbreaker && canBeSignatureSpell(c));
    if (oathbreaker === undefined) return [issue('no-commander', 'the command zone has no Oathbreaker, a planeswalker')];
    if (spell === undefined) return [issue('no-signature-spell', `${oathbreaker.name} has no signature spell, an instant or sorcery, beside it`, oathbreaker.name)];
    if (cards.length > 2) return [issue('too-many-commanders', `the command zone holds ${cards.length} cards, an Oathbreaker and its signature spell are 2`, null, cards.length, 2)];
    identity = colorIdentity(oathbreaker);
    const off = [...colorIdentity(spell)].filter((c) => !identity.has(c));
    if (off.length > 0) out.push(issue('outside-identity', `${spell.name} is outside ${oathbreaker.name}'s colours`, spell.name));
  } else {
    if (cards.length === 0) return [issue('no-commander', 'the command zone has no commander')];
    if (cards.length > 2) return [issue('too-many-commanders', `the command zone holds ${cards.length} commanders, at most 2`, null, cards.length, 2)];
    for (const card of cards) {
      if (!canBeCommander(card)) out.push(issue('illegal-commander', `${card.name} cannot be a commander`, card.name));
      else if (poolNameKeys(card.name).some((k) => banned.has(k))) out.push(issue('banned-as-commander', `${card.name} may be played but not be the commander`, card.name));
      for (const c of colorIdentity(card)) identity.add(c);
    }
    if (cards.length === 2 && !canPartner(cards[0]!, cards[1]!)) out.push(issue('illegal-partners', `${cards[0]!.name} and ${cards[1]!.name} cannot lead together`));
    if (out.length > 0) return out;
  }

  // DeckFormat.java:487-526: the maindeck and the sideboard within the identity, or let out of it by
  // the command zone's own rules; a colourless commander's deck may play one kind of basic land.
  const allowance = identityAllowance(named, identity);
  const basics = new Set<string>();
  for (const entry of [...deck.main, ...deck.basics, ...deck.sideboard]) {
    const name = entry.card.name;
    if (identity.size === 0 && isBasicLand(entry.card)) {
      basics.add(name);
      if (basics.size < 2) continue;
    }
    const card = facts(name);
    if (card === undefined) continue;
    if (!allowance.admits(card, colorIdentity(card)) && !out.some((i) => i.cardName === name)) out.push(issue('outside-identity', `${name} is outside the commander's colours`, name));
  }
  return out;
}

/**
 * What a command zone holding `cards` lets a deck add, card by card: within their colours, or let out
 * of them by their own rules. The deck builder's search narrows by it, in the browser and on the server.
 */
export function commandZoneAllowance(cards: readonly CommandCard[]): IdentityAllowance {
  const identity = new Set(cards.flatMap((c) => [...colorIdentity(c)]));
  return identityAllowance(cards.map((c) => c.name), identity);
}
