/**
 * A ruleset as the lines a player reads: what a cube changes from the format's own rules, one rule a
 * line. Empty when it changes nothing, which is how a cube card knows not to draw its rules (i).
 */
import type { DraftFormat, DraftPack, DraftStep, Ruleset } from './ruleset.ts';

/** A list of card names this long or shorter is named in full; a longer one is counted. */
const NAMED_MAX = 8;

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

function names(list: readonly string[] | undefined, what: string): string | null {
  if (list === undefined || list.length === 0) return null;
  return list.length <= NAMED_MAX ? `${what}: ${list.join(', ')}` : `${what}: ${plural(list.length, 'card')}`;
}

function stepText(step: DraftStep): string {
  switch (step.kind) {
    case 'pass':
      return 'pass';
    case 'pick':
      return `pick ${step.n}`;
    case 'burn':
      return `burn ${step.n}`;
    case 'burn-random':
      return `burn ${step.n} at random`;
  }
}

function stepsText(steps: DraftPack['steps']): string {
  return steps === null ? 'pick 1 and pass' : steps.map(stepText).join(', ');
}

/** A format's packs alone, `3 packs of 11` or `3 packs of 10, 11, 11`. */
export function packSizesLine(format: DraftFormat): string {
  const sizes = format.packs.map((p) => p.size);
  return sizes.every((s) => s === sizes[0]) ? `${plural(sizes.length, 'pack')} of ${sizes[0]}` : `${plural(sizes.length, 'pack')} of ${sizes.join(', ')}`;
}

/** A format's packs and how each goes round, `3 packs of 10, 11, 11; pick 1 and pass`, without its title or seats. */
export function packsLine(format: DraftFormat): string {
  const packs = packSizesLine(format);
  const steps = format.packs.map((p) => stepsText(p.steps));
  const how = steps.every((s) => s === steps[0]) ? steps[0]! : steps.map((s, i) => `pack ${i + 1}: ${s}`).join('; ');
  return `${packs}; ${how}`;
}

/** `Bolt Cube: 2-Player Draft, 2 players: 8 packs of 8; pick 1, burn 1, pass, …`. */
export function formatLine(format: DraftFormat): string {
  const [min, max] = format.seats;
  const seats = min === max ? plural(min, 'player') : `${min}–${max} players`;
  return `${format.title}, ${seats}: ${packsLine(format)}`;
}

/** Every line of {@link rulesetLines} but the draft's: the deck and game rules alone (all a deck builder needs of them). */
export function deckAndGameLines(ruleset: Pick<Ruleset, 'deck' | 'game'> | null | undefined): string[] {
  if (ruleset === null || ruleset === undefined) return [];
  const { deck, game } = ruleset;
  const lines: string[] = [];
  if (game.startingLife !== undefined) lines.push(`Starting life ${game.startingLife}`);
  if (game.sharedCommander !== undefined) lines.push(`Shared commander: ${game.sharedCommander}`);
  if (deck.command === 'commander') lines.push('Commander decks');
  if (deck.command === 'commander' && deck.commander !== undefined) lines.push(`Shared commander: ${deck.commander}`);
  if (deck.command === 'oathbreaker') lines.push('Oathbreaker decks');
  // A deck with no command zone sits by default; only a ruleset saved before that default seats none, and says so.
  if (deck.command !== undefined && deck.plainDecks !== true && deck.commander === undefined) lines.push(deck.command === 'oathbreaker' ? 'Every deck needs an oathbreaker' : 'Every deck needs a commander');
  const min = deck.minMain;
  const max = deck.maxMain;
  if (min !== undefined && max !== undefined && max !== null && min === max) lines.push(`Decks of exactly ${min} cards`);
  else {
    if (min !== undefined) lines.push(`Decks of at least ${min} cards`);
    if (max === null) lines.push('No deck size limit');
    else if (max !== undefined) lines.push(`Decks of at most ${max} cards`);
  }
  if (deck.maxSideboard === null) lines.push('No sideboard limit');
  else if (deck.maxSideboard !== undefined) lines.push(deck.maxSideboard === 0 ? 'No sideboard' : `Sideboard of at most ${deck.maxSideboard}`);
  if (deck.maxCopies === null) lines.push('No copy limit');
  else if (deck.maxCopies === 1) lines.push('Singleton');
  else if (deck.maxCopies !== undefined) lines.push(`Up to ${deck.maxCopies} copies of a card`);
  for (const line of [names(deck.banned, 'Banned'), names(deck.restricted, 'Restricted'), names(deck.bannedAsCommander, 'Banned as commander')]) {
    if (line !== null) lines.push(line);
  }
  const pointed = deck.points === undefined ? 0 : Object.keys(deck.points).length;
  if (pointed > 0 || (deck.maxPoints !== undefined && deck.maxPoints !== null)) {
    lines.push(`Points: ${plural(pointed, 'card')}${deck.maxPoints === undefined || deck.maxPoints === null ? '' : `, at most ${deck.maxPoints} a deck`}`);
  }
  return lines;
}

export function rulesetLines(ruleset: Ruleset | null | undefined): string[] {
  if (ruleset === null || ruleset === undefined) return [];
  const { draft } = ruleset;
  const lines = deckAndGameLines(ruleset);
  if (draft.choice !== null) {
    const chosen = draft.formats[draft.choice];
    if (chosen !== undefined) lines.push(`Always drafts ${formatLine(chosen)}`);
  } else {
    for (const format of draft.formats) lines.push(formatLine(format));
  }
  return lines;
}
