/*
 * The arithmetic behind the analysis page's tabs, over the cards the server answered
 * (`@hadoku/shared`'s `CubeAnalysis`). Pure, so every number a tab shows is tested without a DOM.
 *
 * ## The cut score
 *
 * Two parts: how strong a card is, and what stands out about it.
 *
 * **Strength** places each card against the rest of the cube on every signal it has, as a
 * percentile from 0 (the cube's weakest) to 1 (its strongest), and takes their mean:
 *
 *   recommender  Cube Cobra's recommended cuts, the first to cut the lowest
 *   elo          Cube Cobra's Elo across every cube
 *   cube elo     its Elo in this cube's own drafts
 *   picked       how often this cube's drafters took it when they saw it
 *   played       how often a drafter who took it put it in the deck
 *   cubes        how many cubes on Cube Cobra hold it
 *
 * The two draft rates are shrunk toward the cube's own rate by how few drafts are behind them
 * ({@link PICK_PRIOR}, {@link PLAY_PRIOR}), so a card seen twice is neither the best nor the worst.
 *
 * **Reasons** are the outliers, each a {@link Reason} that moves the score and is shown beside it:
 *
 *   passed       its pick rate here is well under what its Elo predicts: this cube's drafters pass it
 *   unplayed     drafted but left in the sideboard far more than the cube's cards are
 *   weakest      the weakest of three or more cards in its slot (colour, creature or not, mana value)
 *   crowded      in the weaker half of a slot holding half again what the cube's curve gives it
 *   weak colour  in its colour's weakest tenth while not the cube's: a colour's weak link
 *   fringe       few cubes on Cube Cobra play it, and its Elo is under the cube's middle
 *   recommended  in the first tenth of Cube Cobra's recommended cuts
 *
 * and the other way, reasons to keep:
 *
 *   gem          its pick rate here is well over what its Elo predicts
 *   combo        a piece of the cube's combos
 *   only         the only card in its slot
 *   fixer        makes two or more colours of mana
 *
 * Its keep score is its strength with each reason's weight added, placed again from 0 to 1. The
 * lowest are the cuts to look at first.
 */
import { ANALYSIS_BUCKETS, ANALYSIS_TYPES, type AnalysisBucket, type AnalysisCard, type AnalysisCombo, type AnalysisType, type CubeDraftRecord } from '@hadoku/shared';

/** The fewest times a card was seen in a pack before its pick rate is shown. */
export const MIN_SEEN = 5;
/** The fewest times a card was drafted before its mainboard rate is shown. */
export const MIN_DRAFTED = 3;
/** How many sightings at the cube's own pick rate a card's pick rate is shrunk with. */
export const PICK_PRIOR = 8;
/** How many drafts at the cube's own mainboard rate a card's mainboard rate is shrunk with. */
export const PLAY_PRIOR = 4;

/** How often it was taken when seen, or null with too few seen. */
export function pickRate(draft: CubeDraftRecord | null): number | null {
  if (draft === null) return null;
  const seen = draft.picks + draft.passes;
  return seen < MIN_SEEN ? null : draft.picks / seen;
}

/** How often it was played when drafted, or null with too few drafted. */
export function mainboardRate(draft: CubeDraftRecord | null): number | null {
  if (draft === null) return null;
  const drafted = draft.mainboards + draft.sideboards;
  return drafted < MIN_DRAFTED ? null : draft.mainboards / drafted;
}

/** `hits` of `tries`, pulled toward `prior` as if `weight` more tries had landed at it; null with no tries. */
export function shrunk(hits: number, tries: number, prior: number, weight: number): number | null {
  return tries === 0 ? null : (hits + prior * weight) / (tries + weight);
}

/** The cube-wide rate over every card's record: `hits` of `tries` summed. */
function pooled(records: readonly (CubeDraftRecord | null)[], hits: (d: CubeDraftRecord) => number, tries: (d: CubeDraftRecord) => number): number | null {
  let h = 0;
  let t = 0;
  for (const d of records) {
    if (d === null) continue;
    h += hits(d);
    t += tries(d);
  }
  return t === 0 ? null : h / t;
}

export const SIGNALS = ['recommender', 'elo', 'cubeElo', 'picked', 'played', 'cubes'] as const;
export type Signal = (typeof SIGNALS)[number];

/** Each value's percentile among the non-null ones, 0 the lowest and 1 the highest; ties share their mean place. */
export function percentiles(values: readonly (number | null)[]): (number | null)[] {
  const present = values.flatMap((v, i) => (v === null ? [] : [{ v, i }])).sort((a, b) => a.v - b.v);
  const out: (number | null)[] = values.map(() => null);
  if (present.length === 0) return out;
  if (present.length === 1) {
    out[present[0]!.i] = 0.5;
    return out;
  }
  for (let start = 0; start < present.length; ) {
    let end = start;
    while (end + 1 < present.length && present[end + 1]!.v === present[start]!.v) end++;
    const place = (start + end) / 2 / (present.length - 1);
    for (let k = start; k <= end; k++) out[present[k]!.i] = place;
    start = end + 1;
  }
  return out;
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Each value's distance from the middle in robust spreads (median and median absolute deviation,
 * so the outliers being looked for do not widen the yardstick); null where missing, or for every
 * value when fewer than {@link MIN_FIT} are present or all are equal.
 */
export function robustZ(values: readonly (number | null)[]): (number | null)[] {
  const present = values.filter((v): v is number => v !== null);
  if (present.length < MIN_FIT) return values.map(() => null);
  const mid = median(present);
  const off = present.map((v) => Math.abs(v - mid));
  // Most of a cube can share one rate (every card played every time), which leaves no median spread:
  // the mean distance, scaled to match it on a normal spread, still finds the few that are not.
  const spread = 1.4826 * median(off) || 1.2533 * (off.reduce((a, b) => a + b, 0) / off.length);
  if (spread === 0) return values.map(() => null);
  return values.map((v) => (v === null ? null : (v - mid) / spread));
}

/** The fewest cards a fit or a spread is drawn from. */
export const MIN_FIT = 12;

/** What is left of each `y` after the straight line through the pairs present, or null where either is missing or too few pairs. */
export function residuals(xs: readonly (number | null)[], ys: readonly (number | null)[]): (number | null)[] {
  const pairs = xs.flatMap((x, i) => (x === null || ys[i] === null ? [] : [[x, ys[i]!] as const]));
  if (pairs.length < MIN_FIT) return xs.map(() => null);
  const mx = pairs.reduce((n, [x]) => n + x, 0) / pairs.length;
  const my = pairs.reduce((n, [, y]) => n + y, 0) / pairs.length;
  const sxx = pairs.reduce((n, [x]) => n + (x - mx) ** 2, 0);
  const slope = sxx === 0 ? 0 : pairs.reduce((n, [x, y]) => n + (x - mx) * (y - my), 0) / sxx;
  return xs.map((x, i) => (x === null || ys[i] === null ? null : ys[i]! - (my + slope * (x - mx))));
}

/** How far out a value has to be, in robust spreads, to be an outlier. */
export const OUTLIER_Z = 1.5;

export const REASONS = ['passed', 'unplayed', 'weakest', 'crowded', 'weakColour', 'fringe', 'recommended', 'gem', 'combo', 'only', 'fixer'] as const;
export type ReasonKey = (typeof REASONS)[number];

/** What stands out about a card: what it is, its words for the table, and how far it moves the score (below zero toward a cut). */
export interface Reason {
  key: ReasonKey;
  label: string;
  weight: number;
}

/** How far each reason moves a strength between 0 and 1. */
export const REASON_WEIGHT: Record<ReasonKey, number> = {
  passed: -0.15,
  unplayed: -0.12,
  weakest: -0.12,
  crowded: -0.08,
  weakColour: -0.1,
  fringe: -0.08,
  recommended: -0.1,
  gem: 0.12,
  combo: 0.1,
  only: 0.08,
  fixer: 0.05,
};

export interface ScoredCard {
  /** The card's place in the cube's list: two copies of a card are two entries. */
  index: number;
  card: AnalysisCard;
  /** Its keep score from 0 (cut first) to 1, or null with no signal at all. */
  keep: number | null;
  /** The mean of its signals' percentiles, before the reasons. */
  strength: number | null;
  /** Each signal's percentile in this cube. */
  signals: Record<Signal, number | null>;
  /** What stands out, the strongest first. */
  reasons: Reason[];
  /** How many other cards share its slot. */
  peers: number;
  /** How many of the cube's combos use it. */
  combos: number;
}

const BUCKET_WORD: Record<AnalysisBucket, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green', M: 'gold', C: 'colourless', L: 'lands' };

/** Cube Cobra's names for a gold card's colours, in the order its list draws them: the pairs, then the three-colour groups. */
const COMBINATIONS: readonly (readonly [string, string])[] = [
  ['WU', 'Azorius'],
  ['UB', 'Dimir'],
  ['BR', 'Rakdos'],
  ['RG', 'Gruul'],
  ['WG', 'Selesnya'],
  ['WB', 'Orzhov'],
  ['UR', 'Izzet'],
  ['BG', 'Golgari'],
  ['WR', 'Boros'],
  ['UG', 'Simic'],
  ['WUB', 'Esper'],
  ['UBR', 'Grixis'],
  ['BRG', 'Jund'],
  ['WRG', 'Naya'],
  ['WUG', 'Bant'],
  ['WBG', 'Abzan'],
  ['WUR', 'Jeskai'],
  ['UBG', 'Sultai'],
  ['WBR', 'Mardu'],
  ['URG', 'Temur'],
];
export const GOLD_GROUPS = [...COMBINATIONS.map(([, name]) => name), 'Four-Color', 'Five-Color', 'Other'];

/** A gold card's group: its colours' name, by its colours or, with fewer than two, its identity's. */
export function goldGroup(card: Pick<AnalysisCard, 'colors' | 'identity'>): string {
  const own = card.colors.length >= 2 ? card.colors : card.identity;
  const key = ANALYSIS_BUCKETS.slice(0, 5).filter((c) => own.includes(c as (typeof own)[number])).join('');
  if (key.length === 4) return 'Four-Color';
  if (key.length === 5) return 'Five-Color';
  return COMBINATIONS.find(([k]) => k === key)?.[1] ?? 'Other';
}

/** A card's colours as a slot reads them: a gold card's own pair or more (a Boros card is not a Simic card's rival), any other its bucket. */
const colourOf = (c: AnalysisCard): string => (c.bucket === 'M' ? goldGroup(c) : c.bucket);

/** A card's slot: its colours, creature or land or other, and mana value up to 6+. */
export function slotOf(c: AnalysisCard): string {
  const family = c.type === 'Land' ? 'land' : c.type === 'Creature' ? 'creature' : 'spell';
  return `${colourOf(c)}|${family}|${family === 'land' ? 0 : Math.min(Math.floor(c.cmc), 6)}`;
}

/** A slot's shape with its colours left out: what the cube's curve says about it. */
const shapeOf = (c: AnalysisCard): string => slotOf(c).slice(slotOf(c).indexOf('|') + 1);

function slotWords(c: AnalysisCard): string {
  if (c.type === 'Land') return 'lands';
  const mv = Math.min(Math.floor(c.cmc), 6);
  const colour = c.bucket === 'M' ? colourOf(c) : BUCKET_WORD[c.bucket];
  return `${colour} ${mv}${mv === 6 ? '+' : ''}-drop ${c.type === 'Creature' ? 'creatures' : 'spells'}`;
}

/** A name as two lists can share it: its front face, in lower case (Spellbook names both faces of a card Cube Cobra names by one). */
export const faceKey = (name: string): string => name.split(' // ')[0]!.trim().toLowerCase();

/** Finds a cube's card by any name it goes by: the whole name or its front face. */
export function cardNamed(cards: readonly AnalysisCard[]): (name: string) => AnalysisCard | undefined {
  const byFace = new Map<string, AnalysisCard>();
  for (const c of cards) if (!byFace.has(faceKey(c.name))) byFace.set(faceKey(c.name), c);
  return (name) => byFace.get(faceKey(name));
}

export const isFixer = (c: AnalysisCard): boolean => c.produces.filter((p) => 'WUBRG'.includes(p)).length >= 2;

export function scoreCards(cards: readonly AnalysisCard[], combos: readonly AnalysisCombo[]): ScoredCard[] {
  const records = cards.map((c) => c.draft);
  const cubePick = pooled(records, (d) => d.picks, (d) => d.picks + d.passes);
  const cubePlay = pooled(records, (d) => d.mainboards, (d) => d.mainboards + d.sideboards);
  const picked = records.map((d) => (d === null || cubePick === null ? null : shrunk(d.picks, d.picks + d.passes, cubePick, PICK_PRIOR)));
  const played = records.map((d) => (d === null || cubePlay === null ? null : shrunk(d.mainboards, d.mainboards + d.sideboards, cubePlay, PLAY_PRIOR)));
  const raw: Record<Signal, (number | null)[]> = {
    // The first cut is rank 0: the further down the list, the better the card.
    recommender: cards.map((c) => c.cutRank),
    elo: cards.map((c) => c.elo),
    cubeElo: cards.map((c) => c.draft?.elo ?? null),
    picked,
    played,
    cubes: cards.map((c) => c.cubeCount),
  };
  const placed = Object.fromEntries(SIGNALS.map((s) => [s, percentiles(raw[s])])) as Record<Signal, (number | null)[]>;
  const strength = cards.map((_, i) => mean(SIGNALS.map((s) => placed[s][i]!)));

  // The outliers against expectation: a pick rate against what the card's Elo predicts, and a mainboard rate against the cube's.
  const passedZ = robustZ(residuals(raw.elo, picked));
  const playedZ = robustZ(played);

  // Each colour's weak links: strength placed among the colour's own cards.
  const inColour = new Array<number | null>(cards.length).fill(null);
  for (const b of ANALYSIS_BUCKETS) {
    const idx = cards.flatMap((c, i) => (c.bucket === b ? [i] : []));
    if (idx.length < 8) continue;
    percentiles(idx.map((i) => strength[i]!)).forEach((p, k) => (inColour[idx[k]!] = p));
  }
  const cubeWide = percentiles(strength);

  // Slots: who shares one, how strong each is among them, and how full each is against the cube's curve.
  const slots = new Map<string, number[]>();
  cards.forEach((c, i) => slots.set(slotOf(c), [...(slots.get(slotOf(c)) ?? []), i]));
  const shapeCount = new Map<string, number>();
  const colourCount = new Map<string, number>();
  for (const c of cards) {
    shapeCount.set(shapeOf(c), (shapeCount.get(shapeOf(c)) ?? 0) + 1);
    colourCount.set(colourOf(c), (colourCount.get(colourOf(c)) ?? 0) + 1);
  }

  const eloMid = median(cards.flatMap((c) => (c.elo === null ? [] : [c.elo])).concat(cards.every((c) => c.elo === null) ? [0] : []));
  const cubesLow = cards.flatMap((c) => (c.cubeCount === null ? [] : [c.cubeCount])).sort((a, b) => a - b);
  const cubesTenth = cubesLow.length < MIN_FIT ? null : cubesLow[Math.floor(cubesLow.length / 10)]!;
  const cutRanks = cards.flatMap((c) => (c.cutRank === null ? [] : [c.cutRank]));
  const recommendedBelow = cutRanks.length === 0 ? null : Math.ceil(cutRanks.length / 10);

  const comboCount = new Map<string, number>();
  for (const combo of combos) for (const key of new Set(combo.cards.map(faceKey))) comboCount.set(key, (comboCount.get(key) ?? 0) + 1);

  const scored = cards.map((card, index): Omit<ScoredCard, 'keep'> => {
    const reasons: Reason[] = [];
    const add = (key: ReasonKey, label: string) => reasons.push({ key, label, weight: REASON_WEIGHT[key] });
    const pz = passedZ[index]!;
    if (pz !== null && pz <= -OUTLIER_Z) add('passed', 'Passed here');
    if (pz !== null && pz >= OUTLIER_Z) add('gem', 'Taken over its Elo');
    const mz = playedZ[index]!;
    if (mz !== null && mz <= -OUTLIER_Z) add('unplayed', 'Drafted, not played');

    const slot = slots.get(slotOf(card))!;
    const mine = strength[index]!;
    if (card.type !== 'Land' && slot.length >= 3 && mine !== null) {
      const below = slot.filter((i) => i !== index && strength[i] !== null && strength[i]! < mine).length;
      const ranked = slot.filter((i) => strength[i] !== null).length;
      const expected = (colourCount.get(colourOf(card))! * shapeCount.get(shapeOf(card))!) / cards.length;
      // The weakest of a slot says it already; crowded is for the rest of a full slot's weaker half.
      if (below === 0) add('weakest', `Weakest of ${slot.length} ${slotWords(card)}`);
      else if (slot.length >= expected * 1.5 && below < ranked / 2) add('crowded', `Crowded: ${slot.length} ${slotWords(card)}`);
    }
    if (card.type !== 'Land' && slot.length === 1) add('only', `Only ${slotWords(card).replace(/s$/, '')}`);

    const ic = inColour[index]!;
    const cw = cubeWide[index]!;
    if (ic !== null && cw !== null && ic <= 0.1 && cw > 0.1) add('weakColour', `Weak for ${BUCKET_WORD[card.bucket]}`);
    if (cubesTenth !== null && card.cubeCount !== null && card.cubeCount <= cubesTenth && card.elo !== null && card.elo < eloMid) add('fringe', 'Few cubes play it');
    if (recommendedBelow !== null && card.cutRank !== null && card.cutRank < recommendedBelow) add('recommended', `Cube Cobra cut #${card.cutRank + 1}`);

    const inCombos = comboCount.get(faceKey(card.name)) ?? 0;
    if (inCombos > 0) add('combo', inCombos === 1 ? 'In a combo' : `In ${inCombos} combos`);
    if (isFixer(card)) add('fixer', 'Fixer');

    reasons.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
    const signals = Object.fromEntries(SIGNALS.map((s) => [s, placed[s][index]!])) as Record<Signal, number | null>;
    return { index, card, strength: mine, signals, reasons, peers: slot.length - 1, combos: inCombos };
  });
  const adjusted = percentiles(scored.map((s) => (s.strength === null ? null : s.strength + s.reasons.reduce((n, r) => n + r.weight, 0))));
  return scored.map((s, i) => ({ ...s, keep: adjusted[i]! }));
}

/** Lowest keep score first; a card with none goes last, then by name. */
export function byKeep(a: ScoredCard, b: ScoredCard): number {
  if (a.keep !== b.keep) {
    if (a.keep === null) return 1;
    if (b.keep === null) return -1;
    return a.keep - b.keep;
  }
  return a.card.name.localeCompare(b.card.name);
}

/**
 * The cuts that take the cube down to `target` cards while keeping every colour's share: each
 * bucket gives up its share of the cuts (largest remainders rounding), its lowest keep scores first.
 * Answers the cut entries' indexes; none when the cube is already at or under the target.
 */
export function trimPlan(scored: readonly ScoredCard[], target: number): Set<number> {
  const over = scored.length - Math.max(0, Math.floor(target));
  if (over <= 0) return new Set();
  const groups = new Map<AnalysisBucket, ScoredCard[]>();
  for (const s of scored) groups.set(s.card.bucket, [...(groups.get(s.card.bucket) ?? []), s]);
  const shares = [...groups].map(([bucket, group]) => {
    const exact = (group.length * over) / scored.length;
    return { bucket, group, cuts: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let left = over - shares.reduce((n, s) => n + s.cuts, 0);
  for (const s of [...shares].sort((a, b) => b.rest - a.rest || b.group.length - a.group.length)) {
    if (left === 0) break;
    s.cuts++;
    left--;
  }
  return new Set(shares.flatMap((s) => [...s.group].sort(byKeep).slice(0, s.cuts).map((c) => c.index)));
}

/** The nonland mana values a curve is drawn over, the last one "7+". */
export const CURVE = [0, 1, 2, 3, 4, 5, 6, 7] as const;
export const curveSlot = (cmc: number): number => Math.min(Math.floor(cmc), 7);

/** How many cards fall in each row and column, by the two keys given. */
export function matrix<R extends string | number, C extends string | number>(cards: readonly AnalysisCard[], row: (c: AnalysisCard) => R, col: (c: AnalysisCard) => C): Map<R, Map<C, AnalysisCard[]>> {
  const out = new Map<R, Map<C, AnalysisCard[]>>();
  for (const card of cards) {
    const r = row(card);
    const cells = out.get(r) ?? new Map<C, AnalysisCard[]>();
    const c = col(card);
    cells.set(c, [...(cells.get(c) ?? []), card]);
    out.set(r, cells);
  }
  return out;
}

/** The cards of each bucket, in {@link ANALYSIS_BUCKETS} order, every bucket present. */
export function byBucket(cards: readonly AnalysisCard[]): [AnalysisBucket, AnalysisCard[]][] {
  return ANALYSIS_BUCKETS.map((b) => [b, cards.filter((c) => c.bucket === b)]);
}

/** The cards of each type, in {@link ANALYSIS_TYPES} order, the empty ones left out. */
export function byType(cards: readonly AnalysisCard[]): [AnalysisType, AnalysisCard[]][] {
  return ANALYSIS_TYPES.flatMap((t): [AnalysisType, AnalysisCard[]][] => {
    const of = cards.filter((c) => c.type === t);
    return of.length === 0 ? [] : [[t, of]];
  });
}

/** How many of a pack's cards are expected to be one of these: `count` of `size` cards, `packSize` to a pack. */
export function asfan(count: number, size: number, packSize: number): number {
  return size === 0 ? 0 : (count * packSize) / size;
}

/** The mean of the values present, or null with none. */
export function mean(values: readonly (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0 ? null : present.reduce((a, b) => a + b, 0) / present.length;
}

/** Each label's cards, most first, then by label. `labels` reads a card's labels; one label counts a card once. */
export function tally(cards: readonly AnalysisCard[], labels: (c: AnalysisCard) => readonly string[]): [string, AnalysisCard[]][] {
  const out = new Map<string, AnalysisCard[]>();
  for (const card of cards) for (const label of new Set(labels(card))) out.set(label, [...(out.get(label) ?? []), card]);
  return [...out].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

export const isNonland = (c: AnalysisCard): boolean => c.type !== 'Land';
