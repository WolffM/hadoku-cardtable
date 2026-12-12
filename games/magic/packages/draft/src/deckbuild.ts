/*
 * A limited deck built from a drafted pool, the way a player builds one: the deck editor's
 * Auto build, and the AI's deck at a pod table (`games/magic/server/src/room/botDeck.ts`).
 *
 * ## Colours
 *
 * Every one- and two-colour pair is built in full and the best deck wins, scored by what it
 * would actually play: the sum of its spells' worth, less a heavy charge for each card it is short
 * and has to fill with a basic. A pair is chosen for what it plays, not for what was drafted most;
 * only between two that play alike does the deeper one win (`DEPTH_CREDIT`). Then one splash is tried on the winner: a third colour for at most two cards, each with a
 * single pip of it and well worth the risk, and only when the pool holds a land that makes that
 * colour (`SPLASH_*`). Kept when it scores higher than the deck without it.
 *
 * ## Spells: quality, curve, creatures
 *
 * A card's worth is its quality (`cardQuality`: Forge's cube pick order, or its rarity), plus a
 * small credit for removal the order does not rank. The spells are taken greedily, best marginal
 * worth first, where a card's marginal worth also asks the deck so far:
 *
 * - **the curve**: each mana value has a share of the spells (`CURVE`, a 23-spell limited curve,
 *   scaled to the deck); a card at a value still under its share is worth more, one over less, and
 *   more so the further over, up to a cap. Six and up is one bucket, and the most punished one.
 * - **creatures and spells**: about two thirds creatures (`CREATURE_SHARE`). Under that a creature
 *   is worth more; over it, each creature is worth less, and likewise for the other spells.
 *
 * Both are capped below what a missing card costs (`SHORT_CHARGE`): a deck plays its eighth
 * two-drop before it plays a twenty-fifth land.
 *
 * ## Lands
 *
 * How many by the curve the spells came out with: 16 for a low curve, 18 for a high one, 17
 * otherwise (scaled from 40 to the deck's size), and the spells are chosen once more if that moved.
 * Drafted lands that make the deck's colours are played first, at most half the lands; the rest are
 * basics: each colour's share of the lands by the coloured symbols its spells carry, never under
 * `MIN_SOURCES`, less what the drafted lands already make; what is left is split by symbol.
 *
 * Deterministic and pure: the same pool builds the same deck, ties broken by `cardId`.
 */

import type { DraftCard, ManaColor } from '@hadoku/shared';
import { cardQuality, cubeRank } from './ranking.ts';

export const LIMITED_DECK_SIZE = 40;

const COLOURS: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

/** A 23-spell limited curve by mana value, 1 to 6+ (0 counts as 1): 22 named, one free. */
const CURVE: Readonly<Record<number, number>> = { 1: 2, 2: 6, 3: 5, 4: 4, 5: 3, 6: 2 };
const CURVE_SPELLS = 23;
/** Worth added to a card whose mana value is under its share. */
const CURVE_UNDER = 0.6;
/** Worth taken per card over a mana value's share, counting this one; six and up take more. */
const CURVE_OVER = 0.5;
const CURVE_OVER_TOP = 0.9;
/** The most the curve takes from one card. */
const CURVE_OVER_MAX = 1.5;
const CURVE_OVER_MAX_TOP = 2.5;

/** The share of the spells that should be creatures. */
const CREATURE_SHARE = 15 / 23;
/** Worth added to a creature (or other spell) while its side is under its share. */
const ROLE_UNDER = 0.5;
/** Worth taken per card over its side's share, counting this one, and the most it takes. */
const ROLE_OVER = 0.4;
const ROLE_OVER_MAX = 1.2;

/** Worth added to an unranked card that removes a creature, which rarity alone undervalues. */
const REMOVAL_CREDIT = 0.75;
const REMOVAL = /\b(destroy|exile) target\b|deals? (\d+|X) damage to (any target|target creature)|target creature gets -\d|\bfights?\b/i;

/**
 * What a deck is charged per card it is short and fills with a basic instead: more than the curve,
 * the creature share and a splash can ever take from a card (`CURVE_OVER_MAX_TOP + ROLE_OVER_MAX`),
 * so a deck with one more playable card never loses to one with an extra basic.
 */
const SHORT_CHARGE = 4;

/** Credit per castable card a pair has, so of two pairs that play alike the deeper one wins. */
const DEPTH_CREDIT = 0.01;

/** A splash: at most this many cards, each charged this much worth for the risk of not casting it. */
const SPLASH_CARDS = 2;
const SPLASH_CHARGE = 1.5;
/** The fewest sources of any colour the deck plays, drafted lands and basics together. */
const MIN_SOURCES = 3;

/** Lands for a 40-card deck by the spells' mean mana value. */
const LANDS_LOW = 16;
const LANDS_MID = 17;
const LANDS_HIGH = 18;
const LOW_CURVE = 2.4;
const HIGH_CURVE = 3.4;

/** A deck built from a pool: the cards it plays and how many of each basic. */
export interface LimitedBuild {
  /** The deck's main colours, one or two, W U B R G order. */
  colours: ManaColor[];
  splash: ManaColor | null;
  /** The non-land cards it plays. */
  spells: DraftCard[];
  /** The drafted lands it plays. */
  lands: DraftCard[];
  basics: Record<ManaColor, number>;
}

export interface BuildOptions {
  /** The deck's size: 40 unless a room's rules say otherwise. */
  size?: number;
  /** A card the deck may not play (a room's banned card). */
  refuse?: (card: DraftCard) => boolean;
}

export function isLandCard(card: DraftCard): boolean {
  return /\bLand\b/.test(card.typeLine);
}

function isBasicCard(card: DraftCard): boolean {
  return /\bBasic\b/.test(card.typeLine) && isLandCard(card);
}

function isCreatureCard(card: DraftCard): boolean {
  return /\bCreature\b/.test(card.typeLine);
}

function isColour(s: string): s is ManaColor {
  return (COLOURS as readonly string[]).includes(s);
}

/**
 * What a cost asks for: one set of colours per coloured symbol, any one of which pays it. A hybrid
 * symbol is a set of two; a Phyrexian symbol (life) and a two-or-colour symbol (`2/W`, generic) ask
 * nothing. A card with no cost at all asks for its own colours.
 */
function costNeeds(card: DraftCard): ManaColor[][] {
  if (card.manaCost.length === 0) return card.colors.map((c) => [c]);
  const needs: ManaColor[][] = [];
  for (const token of card.manaCost) {
    const parts = token.split('/');
    if (parts.includes('P') || parts.some((p) => /^\d+$/.test(p))) continue;
    const colours = parts.filter(isColour);
    if (colours.length > 0) needs.push(colours);
  }
  return needs;
}

function castableIn(card: DraftCard, colours: ReadonlySet<ManaColor>): boolean {
  return costNeeds(card).every((need) => need.some((c) => colours.has(c)));
}

/** Coloured symbols per colour, a hybrid symbol shared between its colours. */
function pipsOf(cards: readonly DraftCard[]): Record<ManaColor, number> {
  const pips: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const card of cards) for (const need of costNeeds(card)) for (const c of need) pips[c] += 1 / need.length;
  return pips;
}

const LAND_TYPE: Readonly<Record<string, ManaColor>> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };

/**
 * The colours a land makes, from its own words: the symbols its mana abilities add, the basic land
 * types it has or fetches, and every colour for one that adds any colour or fetches any basic.
 */
export function landColours(card: DraftCard): Set<ManaColor> {
  const out = new Set<ManaColor>();
  const text = card.oracleText;
  if (/any colou?r|basic land card/i.test(text)) return new Set(COLOURS);
  for (const line of text.split('\n')) {
    if (/\badd\b/i.test(line)) for (const m of line.matchAll(/\{([WUBRG])\}/g)) out.add(m[1] as ManaColor);
    if (/\bsearch\b/i.test(line)) for (const [type, c] of Object.entries(LAND_TYPE)) if (line.includes(type)) out.add(c);
  }
  for (const [type, c] of Object.entries(LAND_TYPE)) if (new RegExp(`\\b${type}\\b`).test(card.typeLine)) out.add(c);
  return out;
}

/** A card's worth on its own: its quality, and removal's credit when the order does not rank it. */
function worthOf(card: DraftCard): number {
  const credit = cubeRank(card.name) === null && REMOVAL.test(card.oracleText) ? REMOVAL_CREDIT : 0;
  return cardQuality(card) + credit;
}

function bucketOf(card: DraftCard): number {
  return Math.min(6, Math.max(1, Math.round(card.manaValue)));
}

const byId = (a: DraftCard, b: DraftCard): number => (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0);

interface Candidate {
  card: DraftCard;
  worth: number;
  splash: boolean;
}

interface Picked {
  spells: DraftCard[];
  score: number;
  splashed: number;
}

/** The `n` spells a deck plays out of `candidates`, taken greedily by marginal worth (the header). */
function pickSpells(candidates: readonly Candidate[], n: number): Picked {
  const scale = n / CURVE_SPELLS;
  const curveShare = (b: number): number => CURVE[b]! * scale;
  const creatureShare = n * CREATURE_SHARE;
  const atBucket = [0, 0, 0, 0, 0, 0, 0];
  let creatures = 0;
  let others = 0;
  let splashed = 0;
  let score = 0;
  const left = [...candidates];
  const spells: DraftCard[] = [];
  while (spells.length < n && left.length > 0) {
    let best = -1;
    let bestWorth = -Infinity;
    left.forEach((cand, i) => {
      if (cand.splash && splashed >= SPLASH_CARDS) return;
      const b = bucketOf(cand.card);
      const have = atBucket[b]!;
      const over = have + 1 - curveShare(b);
      let worth = cand.worth - (cand.splash ? SPLASH_CHARGE : 0);
      worth += over <= 0 ? CURVE_UNDER : -Math.min(b === 6 ? CURVE_OVER_MAX_TOP : CURVE_OVER_MAX, over * (b === 6 ? CURVE_OVER_TOP : CURVE_OVER));
      const creature = isCreatureCard(cand.card);
      const side = creature ? creatures : others;
      const share = creature ? creatureShare : n - creatureShare;
      const roleOver = side + 1 - share;
      worth += roleOver <= 0 ? ROLE_UNDER : -Math.min(ROLE_OVER_MAX, roleOver * ROLE_OVER);
      if (worth > bestWorth || (worth === bestWorth && best >= 0 && byId(cand.card, left[best]!.card) < 0)) {
        best = i;
        bestWorth = worth;
      }
    });
    if (best < 0) break;
    const [cand] = left.splice(best, 1);
    spells.push(cand!.card);
    score += bestWorth;
    atBucket[bucketOf(cand!.card)]! += 1;
    if (isCreatureCard(cand!.card)) creatures += 1;
    else others += 1;
    if (cand!.splash) splashed += 1;
  }
  return { spells, score: score - (n - spells.length) * SHORT_CHARGE, splashed };
}

/** Lands a deck of `size` plays for spells of this mean mana value. */
function landsFor(spells: readonly DraftCard[], size: number): number {
  const mean = spells.length === 0 ? 0 : spells.reduce((n, c) => n + c.manaValue, 0) / spells.length;
  const forty = mean <= LOW_CURVE ? LANDS_LOW : mean >= HIGH_CURVE ? LANDS_HIGH : LANDS_MID;
  return Math.round((forty * size) / LIMITED_DECK_SIZE);
}

interface Plan {
  colours: ManaColor[];
  splash: ManaColor | null;
  picked: Picked;
  landCount: number;
  /** What the plan is compared by: what it plays, and a little for its depth. */
  score: number;
}

/** The best deck in `colours` (and `splash`, if any), its spell count settled against its land count. */
function planIn(spells: readonly DraftCard[], colours: ManaColor[], splash: ManaColor | null, size: number): Plan {
  const main = new Set(colours);
  const wide = new Set(splash === null ? colours : [...colours, splash]);
  const candidates: Candidate[] = [];
  for (const card of spells) {
    if (castableIn(card, main)) candidates.push({ card, worth: worthOf(card), splash: false });
    else if (splash !== null && castableIn(card, wide)) {
      // A splash card asks for the splash colour once, and only once.
      const asks = costNeeds(card).filter((need) => !need.some((c) => main.has(c))).length;
      if (asks === 1) candidates.push({ card, worth: worthOf(card), splash: true });
    }
  }
  candidates.sort((a, b) => b.worth - a.worth || byId(a.card, b.card));
  let landCount = Math.round((LANDS_MID * size) / LIMITED_DECK_SIZE);
  let picked = pickSpells(candidates, size - landCount);
  const settled = landsFor(picked.spells, size);
  if (settled !== landCount) {
    landCount = settled;
    picked = pickSpells(candidates, size - landCount);
  }
  return { colours, splash, picked, landCount, score: picked.score + candidates.length * DEPTH_CREDIT };
}

/** Every one- and two-colour pair, W U B R G order. */
function colourSets(): ManaColor[][] {
  const sets: ManaColor[][] = COLOURS.map((c) => [c]);
  COLOURS.forEach((a, i) => COLOURS.slice(i + 1).forEach((b) => sets.push([a, b])));
  return sets;
}

/** Spread `total` over the colours by `weight`, largest remainder, ties in W U B R G order. */
function apportion(total: number, weight: Record<ManaColor, number>): Record<ManaColor, number> {
  const out: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const sum = COLOURS.reduce((n, c) => n + weight[c], 0);
  if (total <= 0 || sum <= 0) return out;
  let given = 0;
  const rest = COLOURS.map((c) => {
    const exact = (total * weight[c]) / sum;
    out[c] = Math.floor(exact);
    given += out[c];
    return { c, frac: exact - out[c] };
  }).sort((a, b) => b.frac - a.frac);
  for (let i = 0; given < total; i += 1, given += 1) out[rest[i % rest.length]!.c] += 1;
  return out;
}

/** The deck `pool` builds (the header). A pool too thin for the deck fills it with basics. */
export function buildLimitedDeck(pool: readonly DraftCard[], options: BuildOptions = {}): LimitedBuild {
  const size = options.size ?? LIMITED_DECK_SIZE;
  const playable = pool.filter((card) => !isBasicCard(card) && options.refuse?.(card) !== true);
  const spells = playable.filter((card) => !isLandCard(card));
  const drafted = playable.filter(isLandCard);

  let best: Plan | null = null;
  for (const colours of colourSets()) {
    const plan = planIn(spells, colours, null, size);
    if (best === null || plan.score > best.score) best = plan;
  }
  const plan0 = best!;
  // One splash on the winner, of a colour some drafted land makes.
  for (const splash of COLOURS) {
    if (plan0.colours.includes(splash) || !drafted.some((land) => landColours(land).has(splash))) continue;
    const plan = planIn(spells, plan0.colours, splash, size);
    if (plan.picked.splashed > 0 && plan.picked.score > best!.picked.score) best = plan;
  }
  const { colours, picked, landCount } = best!;
  const splash = best!.splash !== null && picked.splashed > 0 ? best!.splash : null;
  const wanted = new Set(splash === null ? colours : [...colours, splash]);

  // Drafted lands that make the deck's colours, those making more of them first, at most half.
  const lands = drafted
    .map((card) => ({ card, makes: [...landColours(card)].filter((c) => wanted.has(c)).length }))
    .filter((l) => l.makes > 0)
    .sort((a, b) => b.makes - a.makes || worthOf(b.card) - worthOf(a.card) || byId(a.card, b.card))
    .slice(0, Math.floor(landCount / 2))
    .map((l) => l.card);

  const fill = size - picked.spells.length - lands.length;
  const pips = pipsOf(picked.spells);
  for (const c of COLOURS) if (!wanted.has(c)) pips[c] = 0;
  if (COLOURS.every((c) => pips[c] === 0)) for (const c of colours) pips[c] = 1;
  // The sources each colour should have: its share of the lands by its symbols, never under the
  // floor. Each colour's basics make up what the drafted lands do not; what is left goes by symbol.
  const sources = apportion(landCount, pips);
  const made: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const land of lands) for (const c of landColours(land)) made[c] += 1;
  const short: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const c of COLOURS) if (pips[c] > 0) short[c] = Math.max(0, Math.max(sources[c], MIN_SOURCES) - made[c]);
  const owed = COLOURS.reduce((n, c) => n + short[c], 0);
  let basics: Record<ManaColor, number>;
  if (owed >= fill) basics = apportion(fill, short);
  else {
    const rest = apportion(fill - owed, pips);
    basics = { W: 0, U: 0, B: 0, R: 0, G: 0 };
    for (const c of COLOURS) basics[c] = short[c] + rest[c];
  }
  return { colours, splash, spells: picked.spells, lands, basics };
}
