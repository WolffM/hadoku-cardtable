/*
 * The arithmetic behind the analysis page's tabs, over the cards the server answered
 * (`@hadoku/shared`'s `CubeAnalysis`). Pure, so every number a tab shows is tested without a DOM.
 *
 * ## The cut score
 *
 * Cube Cobra ranks cards several ways and none of them alone says what to cut. Each card is placed
 * against the rest of the cube on every signal it has, as a percentile from 0 (the cube's weakest
 * on that signal) to 1 (its strongest), and its keep score is the mean of the ones it has:
 *
 *   recommender  Cube Cobra's recommended cuts, the first to cut the lowest
 *   elo          Cube Cobra's Elo across every cube
 *   cube elo     its Elo in this cube's own drafts
 *   picked       how often this cube's drafters took it when they saw it
 *   played       how often a drafter who took it put it in the deck
 *   cubes        how many cubes on Cube Cobra hold it
 *
 * A signal with too few drafts behind it ({@link MIN_SEEN}, {@link MIN_DRAFTED}) is left out
 * rather than read as a zero, and so is one the cube has no data for at all. The lowest scores are
 * the cuts to look at first.
 */
import { ANALYSIS_BUCKETS, ANALYSIS_TYPES, type AnalysisBucket, type AnalysisCard, type AnalysisCombo, type AnalysisType, type CubeDraftRecord } from '@hadoku/shared';

/** The fewest times a card was seen in a pack before its pick rate counts. */
export const MIN_SEEN = 5;
/** The fewest times a card was drafted before its mainboard rate counts. */
export const MIN_DRAFTED = 3;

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

export const SIGNALS = ['recommender', 'elo', 'cubeElo', 'picked', 'played', 'cubes'] as const;
export type Signal = (typeof SIGNALS)[number];

/** Each signal's value for a card, higher being the better card; null where it has none. */
export function signalsOf(card: AnalysisCard): Record<Signal, number | null> {
  return {
    // The first cut is rank 0: the further down the list, the better the card.
    recommender: card.cutRank,
    elo: card.elo,
    cubeElo: card.draft?.elo ?? null,
    picked: pickRate(card.draft),
    played: mainboardRate(card.draft),
    cubes: card.cubeCount,
  };
}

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

export interface ScoredCard {
  /** The card's place in the cube's list: two copies of a card are two entries. */
  index: number;
  card: AnalysisCard;
  /** The mean of its signals' percentiles, or null with none. */
  keep: number | null;
  /** Each signal's percentile in this cube. */
  signals: Record<Signal, number | null>;
  /** How many other cards share its colour, type and mana value. */
  peers: number;
  /** How many of the cube's combos use it. */
  combos: number;
}

const peerKey = (c: AnalysisCard): string => `${c.bucket}|${c.type}|${Math.min(Math.floor(c.cmc), 7)}`;

export function scoreCards(cards: readonly AnalysisCard[], combos: readonly AnalysisCombo[]): ScoredCard[] {
  const raw = cards.map(signalsOf);
  const placed = Object.fromEntries(SIGNALS.map((s) => [s, percentiles(raw.map((r) => r[s]))])) as Record<Signal, (number | null)[]>;
  const peerCount = new Map<string, number>();
  for (const c of cards) peerCount.set(peerKey(c), (peerCount.get(peerKey(c)) ?? 0) + 1);
  const comboCount = new Map<string, number>();
  for (const combo of combos) for (const name of new Set(combo.cards)) comboCount.set(name, (comboCount.get(name) ?? 0) + 1);
  return cards.map((card, index) => {
    const signals = Object.fromEntries(SIGNALS.map((s) => [s, placed[s][index]!])) as Record<Signal, number | null>;
    const present = SIGNALS.flatMap((s) => (signals[s] === null ? [] : [signals[s]]));
    return {
      index,
      card,
      keep: present.length === 0 ? null : present.reduce((a, b) => a + b, 0) / present.length,
      signals,
      peers: peerCount.get(peerKey(card))! - 1,
      combos: comboCount.get(card.name) ?? 0,
    };
  });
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

/** A card that makes two or more colours of mana: a fixer, land or not. */
export const isFixer = (c: AnalysisCard): boolean => c.produces.filter((p) => 'WUBRG'.includes(p)).length >= 2;
export const isNonland = (c: AnalysisCard): boolean => c.type !== 'Land';
