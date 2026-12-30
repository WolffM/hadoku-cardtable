/*
 * Regenerate `src/deck-rules.generated.ts` from Forge's card scripts, as carddata's
 * `gen-format-history.ts` does its tables: committed, re-derived when the Forge pin moves (the
 * freshness test, `deck-rules-source.test.ts`, fails until it is), then read as a `git diff`.
 *
 *   node games/magic/packages/deck/src/cli/gen-deck-rules.ts [--res=<forge-gui/res at the pin>]
 *
 * With no `--res`, the repo's own `forge/forge-gui/res`.
 *
 * Every way a card changes how a deck is built, read the way Forge reads it, into one table
 * (`deck-rules.ts` has the shape and the one evaluator over it):
 *
 *   - copies: a basic land, or `K:A deck can have any number of cards named CARDNAME.`, is any
 *     number (`DeckFormat.canHaveAnyNumberOf`); `K:DeckLimit:<n>:…` is n (`canHaveSpecificNumberInDeck`).
 *   - as a commander: each `DeckRule:` line (`forge.deck.DeckRule.parseAll`) active in the command
 *     zone — `Size:AdjustMax$` (`DeckRuleSize`) and `ColorIdentity:Exempt$ | AllowedAdditionalColor$ |
 *     AllowedAdditionalColorType$` (`DeckRuleColorIdentity`) — and a commander that "chooses a color
 *     before the game begins" (`CardRules.getAddsWildCardColor`), which is one more colour for any card.
 *
 * An `Exempt$`/`AllowedAdditionalColorType$` list is parsed here, by `CardRulesPredicates.
 * restrictionList`'s grammar, into plain data. A word `TypeLists.txt` lists is a subtype, marked a
 * creature type or not (Changeling counts for the one and not the other); any other word is a card
 * type or supertype, which a type line carries in the same place. A rule class or a parameter Forge
 * reads and this does not stops the run: a new kind of rule is a change to the evaluator, never one
 * quietly dropped.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CardDeckRules, CardMatch, CommanderRule, StatField, StatOp } from '../deck-rules.ts';

const HERE = import.meta.dirname;
export const DEFAULT_RES_DIR = join(HERE, '..', '..', '..', '..', '..', '..', 'forge', 'forge-gui', 'res');
const OUT = join(HERE, '..', 'deck-rules.generated.ts');

const ANY_NUMBER = 'K:A deck can have any number of cards named CARDNAME.';
const DECK_LIMIT = /^K:DeckLimit:(\d+):/;
/** `CardRules.getAddsWildCardColor`'s own test of the main face's oracle text. */
const WILD_COLOR = ' is your commander, choose a color before the game begins.';
const STAT = /^(power|toughness|cmc)(EQ|NE|GT|LT|GE|LE)(\d+)$/;
const STAT_FIELD: Readonly<Record<string, StatField>> = { power: 'power', toughness: 'toughness', cmc: 'manaValue' };
const TYPE_WORD = /^[A-Z][A-Za-z'-]*$/;

export function hasCardScripts(res: string): boolean {
  return existsSync(join(res, 'cardsfolder')) && existsSync(join(res, 'lists', 'TypeLists.txt'));
}

function scriptsUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...scriptsUnder(path));
    else if (entry.name.endsWith('.txt')) out.push(path);
  }
  return out.sort();
}

/** `TypeLists.txt`: every subtype, by section, each line `Angel:Angels` or `Equipment`. */
interface Subtypes {
  readonly all: ReadonlySet<string>;
  readonly creature: ReadonlySet<string>;
}

function subtypesOf(lists: string): Subtypes {
  const all = new Set<string>();
  const creature = new Set<string>();
  let section = '';
  for (const line of lists.split(/\r?\n/)) {
    if (line.startsWith('[')) section = line.trim();
    else if (line.trim() !== '') {
      const word = line.split(':')[0]!.trim();
      all.add(word);
      if (section === '[CreatureTypes]') creature.add(word);
    }
  }
  return { all, creature };
}

/** `CardRulesPredicates.restrictionBranch`: `Creature.cmcGE7` is the type words before the dot, then `+`-joined stat filters. */
function parseBranch(raw: string, subtypes: Subtypes, where: string): CardMatch {
  const dot = raw.indexOf('.');
  const tokens = (dot < 0 ? [raw] : [raw.slice(0, dot), ...raw.slice(dot + 1).split('+')]).filter((t) => t !== '');
  const types: string[] = [];
  const subs: { name: string; creature: boolean }[] = [];
  const stats: { field: StatField; op: StatOp; value: number }[] = [];
  let permanent = false;
  for (const token of tokens) {
    const stat = STAT.exec(token);
    if (stat !== null) stats.push({ field: STAT_FIELD[stat[1]!]!, op: stat[2] as StatOp, value: Number(stat[3]) });
    else if (token === 'Permanent') permanent = true;
    else if (subtypes.all.has(token)) subs.push({ name: token, creature: subtypes.creature.has(token) });
    else if (TYPE_WORD.test(token)) types.push(token);
    else throw new Error(`${where}: a restriction word this generator cannot read: ${JSON.stringify(token)} in ${JSON.stringify(raw)}`);
  }
  return { types, subtypes: subs, stats, permanent };
}

/** `CardRulesPredicates.restrictionList`: comma-separated branches, any of which matches. */
function parseList(raw: string, subtypes: Subtypes, where: string): readonly CardMatch[] {
  return raw
    .split(',')
    .map((b) => b.trim())
    .filter((b) => b !== '')
    .map((b) => parseBranch(b, subtypes, where));
}

/** `DeckRule.parseParams`: `Key$ Value | Key2$ Value2`. */
function params(rest: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const piece of rest.split('|')) {
    const at = piece.indexOf('$');
    if (at >= 0) out.set(piece.slice(0, at).trim(), piece.slice(at + 1).trim());
  }
  return out;
}

const KNOWN_PARAMS: Readonly<Record<string, ReadonlySet<string>>> = {
  Size: new Set(['AdjustMax', 'ActiveSection', 'Description']),
  ColorIdentity: new Set(['Exempt', 'AllowedAdditionalColor', 'AllowedAdditionalColorType', 'ActiveSection', 'Description']),
};

/** One `DeckRule:` line's value, as a rule, or null when it is not active in the command zone. */
function parseDeckRule(value: string, subtypes: Subtypes, where: string): CommanderRule | null {
  const colon = value.indexOf(':');
  const ruleClass = colon > 0 ? value.slice(0, colon) : value;
  const p = params(colon > 0 ? value.slice(colon + 1) : '');
  const known = KNOWN_PARAMS[ruleClass];
  if (known === undefined) throw new Error(`${where}: a DeckRule class this generator cannot read: ${ruleClass}`);
  for (const key of p.keys()) if (!known.has(key)) throw new Error(`${where}: a ${ruleClass} parameter this generator cannot read: ${key}`);
  const section = p.get('ActiveSection');
  if (section !== undefined && section !== 'Commander') return null;
  if (ruleClass === 'Size') {
    const adjust = p.get('AdjustMax');
    if (adjust === undefined) throw new Error(`${where}: a Size rule with no AdjustMax$`);
    return { kind: 'size', adjustMax: adjust.toLowerCase() === 'unlimited' ? 'unlimited' : Number(adjust) };
  }
  const exempt = p.get('Exempt');
  const count = Number(p.get('AllowedAdditionalColor') ?? '0');
  const forTypes = p.get('AllowedAdditionalColorType');
  return {
    kind: 'identity',
    ...(exempt === undefined ? {} : { exempt: parseList(exempt, subtypes, where) }),
    ...(count > 0 ? { extraColors: { count, ...(forTypes === undefined ? {} : { for: parseList(forTypes, subtypes, where) }) } } : {}),
  };
}

/** A script's main face (the lines before `ALTERNATE`), as its deck rules, or null when it has none. */
function rulesOf(lines: readonly string[], subtypes: Subtypes, where: string): { name: string; rules: CardDeckRules } | null {
  let name: string | null = null;
  let copies: number | null | undefined;
  const commander: CommanderRule[] = [];
  for (const line of lines) {
    if (line === 'ALTERNATE') break;
    if (line.startsWith('Name:') && name === null) name = line.slice('Name:'.length).trim();
    else if (line.startsWith('Types:') && /\bBasic\b/.test(line) && /\bLand\b/.test(line)) copies = null;
    else if (line === ANY_NUMBER) copies = null;
    else if (DECK_LIMIT.test(line)) copies = Number(DECK_LIMIT.exec(line)![1]);
    else if (line.startsWith('DeckRule:')) {
      const rule = parseDeckRule(line.slice('DeckRule:'.length).trim(), subtypes, where);
      if (rule !== null) commander.push(rule);
    } else if (line.startsWith('Oracle:') && line.includes(WILD_COLOR)) commander.push({ kind: 'identity', extraColors: { count: 1 } });
  }
  if (name === null || (copies === undefined && commander.length === 0)) return null;
  return { name, rules: { ...(copies === undefined ? {} : { copies }), ...(commander.length === 0 ? {} : { commander }) } };
}

/** Every card's deck rules under a Forge `res` directory, by name. */
export function deckRulesFrom(res: string): Map<string, CardDeckRules> {
  const subtypes = subtypesOf(readFileSync(join(res, 'lists', 'TypeLists.txt'), 'utf8'));
  const table = new Map<string, CardDeckRules>();
  for (const path of scriptsUnder(join(res, 'cardsfolder'))) {
    const lines = readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim());
    const found = rulesOf(lines, subtypes, path);
    if (found === null) continue;
    if (table.has(found.name)) throw new Error(`two scripts name ${found.name}`);
    table.set(found.name, found.rules);
  }
  return table;
}

/** The generated file's whole text, from a Forge `res` directory. */
export function deckRulesText(res: string): string {
  const table = deckRulesFrom(res);
  if (table.size === 0) throw new Error(`No deck rules found under ${res}`);
  const rows = [...table.keys()].sort().map((k) => `  [${JSON.stringify(k)}, ${JSON.stringify(table.get(k))}],`);
  return `/*
 * GENERATED FILE — do not edit by hand. Regenerate with:
 *   node games/magic/packages/deck/src/cli/gen-deck-rules.ts [--res=<forge-gui/res at the pin>]
 *
 * Source: Forge's card scripts (copies: a basic land, "any number of cards named", DeckLimit; as a
 * commander: DeckRule lines and "choose a color before the game begins"). ${table.size} cards.
 * \`deck-rules.ts\` is the one place that reads it.
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

import type { CardDeckRules } from './deck-rules.ts';

/** Each card that changes how a deck is built, by its main face's name, to what it changes. */
export const FORGE_DECK_RULES: ReadonlyMap<string, CardDeckRules> = new Map<string, CardDeckRules>([
${rows.join('\n')}
]);
`;
}

function main(): void {
  const arg = process.argv.slice(2).find((a) => a.startsWith('--res='));
  const res = arg === undefined ? DEFAULT_RES_DIR : arg.slice('--res='.length);
  if (!hasCardScripts(res)) {
    process.stderr.write(`no cardsfolder/ and lists/TypeLists.txt under ${res}: pass --res=<forge-gui/res at the pin>\n`);
    process.exitCode = 2;
    return;
  }
  writeFileSync(OUT, deckRulesText(res));
  process.stdout.write(`wrote ${OUT}\n`);
}

if (import.meta.main) main();
