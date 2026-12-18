/*
 * `Name|SET → Scryfall id` — the lookup that stands between Forge's wire and
 * `resolveArtUrl`.
 *
 * ## Why this is a separate step from `./index.ts`
 *
 * `./index.ts` answers "where do this id's bytes live". It cannot answer
 * "which card is this", because Forge never sends an id. A card crosses the
 * play wire as a `Name` plus a `SetCode` in Forge's own set vocabulary — the
 * `ImageKey` spells it `c:Mountain|MRD|1` — so something has to turn that pair
 * into an id first. That is this module, and it is deliberately the only place
 * that knows the shape of that key.
 *
 * The server's art resolver (`games/magic/server/src/play/art-ids.ts`) composes its
 * index here, beside the card catalog: a browser holds no index and looks
 * nothing up by name.
 *
 * ## The fallback, which is the whole point
 *
 * Three answers, in order:
 *
 *   1. the exact printing — `Name|SET`;
 *   2. **any** printing of the same name — the bare `Name` key. Another
 *      printing's art is still that card's art, and a slightly wrong Lightning
 *      Bolt beats a blank rectangle every time;
 *   3. nothing, and the caller draws its text tile.
 *
 * ## Ids, never URLs
 *
 * Nothing in this file builds a URL or names a host. A card's art is a lookup
 * (D15); which host serves it is `resolveArtUrl`'s decision alone, so
 * re-sourcing the art stays a one-line data edit in `art-manifest.json`.
 *
 * ## No Node APIs
 *
 * The committed table is imported as JSON by the caller and handed in; nothing
 * here reads a file.
 */

/**
 * `Name|SET` (set upper-cased) and bare `Name` → Scryfall id.
 *
 * A table of ids, never of URLs.
 */
export type ArtIdIndex = ReadonlyMap<string, string>;

/** Anything that knows a card's name, printing and id. */
export interface ArtIdSource {
  name: string;
  setCode: string;
  scryfallId?: string | undefined;
}

/**
 * The committed `art-ids.json`: a flat map whose keys are already index keys.
 *
 * `version` exists so a format change is detectable rather than silently
 * misread, exactly as `ArtManifestFile` carries one. Nothing switches on it
 * yet; when something does it will be because the shape really changed.
 */
export interface ArtIdTableFile {
  readonly version: number;
  /** Human note in the committed file. Carried so the type matches the file. */
  readonly note?: string;
  readonly ids: Readonly<Record<string, string>>;
  /**
   * `t:<script>` → the cards whose Forge script makes that token, for a token `ids` has no
   * `t:<script>` row for: one nobody printed. Names, never ids, so a token is drawn as its maker is
   * drawn in that match ({@link tokenMakers}).
   */
  readonly makers?: Readonly<Record<string, readonly string[]>>;
}

/** The version `scripts/art/build-art-ids.ts` writes. Version 2: a value may carry {@link BACK_FACE}. */
export const ART_ID_TABLE_VERSION = 2;

/**
 * The marker that makes an art id name a card's BACK face: `<scryfall id>#back`.
 *
 * A transform or modal double-faced card is one Scryfall card with two images,
 * and Forge names whichever face is showing — Delver of Secrets turns into
 * Insectile Aberration, a name that is not a card of its own anywhere. So the
 * back face's art id is its card's id plus this marker: still a lookup, still
 * keyed in `art-manifest.json` like any other id (a `<id>#back` row repoints
 * the back alone), and resolved to Scryfall's back image when no row does.
 */
export const BACK_FACE = '#back';

/** The key an exact printing answers to. */
export function artIdKey(name: string, setCode: string): string {
  return `${name}|${setCode.toUpperCase()}`;
}

/**
 * A card a list names, as one string: `Name|SET` when the list pins a set, else the bare name. What a
 * browser asks the server's art lookup for (`GET /api/cards/art?n=…`), so a library deck's line draws
 * the printing its own `.dck` plays rather than whichever one its name alone finds. A card name never
 * holds a `|`, so {@link parseCardRef} reads it back unambiguously.
 */
export function cardRef(name: string, setCode?: string | null): string {
  return setCode == null || setCode === '' ? name : artIdKey(name, setCode);
}

/** A card as one exact printing: {@link cardRef} and the collector number its line names (`Name|SET|123`); without one, {@link cardRef}. */
export function printingRef(name: string, setCode: string | null | undefined, collectorNumber: string | null | undefined): string {
  const ref = cardRef(name, setCode);
  return ref === name || collectorNumber == null || collectorNumber === '' ? ref : `${ref}|${collectorNumber}`;
}

/** The halves of a {@link cardRef}, and the collector number of a {@link printingRef}. */
export function parseCardRef(ref: string): { name: string; set: string | null; collector: string | null } {
  const [name = '', set = '', collector = ''] = ref.split('|');
  return { name, set: set || null, collector: set === '' ? null : collector || null };
}

/**
 * Build an index from any list of known printings.
 *
 * The exact printing wins; failing that, the first printing of the same name.
 * A double-faced card is also indexed by its front face, since Forge names the
 * face it is showing.
 */
export function artIdIndex(cards: Iterable<ArtIdSource>): ArtIdIndex {
  const index = new Map<string, string>();
  for (const c of cards) {
    if (c.scryfallId === undefined || c.scryfallId === '') continue;
    const names = [c.name];
    const front = c.name.split(' // ')[0];
    if (front !== undefined && front !== c.name) names.push(front);
    for (const name of names) {
      const exact = artIdKey(name, c.setCode);
      if (!index.has(exact)) index.set(exact, c.scryfallId);
      if (!index.has(name)) index.set(name, c.scryfallId);
    }
  }
  return index;
}

/**
 * Read a committed table straight into an index.
 *
 * Its keys are already index keys — that is the format's one job, and it is why
 * loading it needs no logic that could disagree with `artIdIndex`. Values that
 * are not strings are dropped rather than trusted: this is committed JSON, so
 * its declared type is a claim about what we meant to write.
 */
export function artIdIndexFromTable(table: ArtIdTableFile): ArtIdIndex {
  const index = new Map<string, string>();
  for (const [key, id] of Object.entries(table.ids)) {
    if (typeof id === 'string' && id.length > 0) index.set(key, id);
  }
  return index;
}

/**
 * Merge indexes, **earlier wins**.
 *
 * Same precedence as `artIdIndex`'s own first-write-wins, so composing two
 * tables behaves like concatenating the lists they came from. Callers put the
 * more specific table first: the drafted pool before the general table, because
 * the pool is the printing that cube was actually built from.
 */
export function mergeArtIdIndexes(...indexes: readonly ArtIdIndex[]): ArtIdIndex {
  const merged = new Map<string, string>();
  for (const index of indexes) {
    for (const [key, id] of index) {
      if (!merged.has(key)) merged.set(key, id);
    }
  }
  return merged;
}

/** The exact printing, else any printing of the same name, else `undefined`. */
export function scryfallIdFor(index: ArtIdIndex, name: string, setCode: string): string | undefined {
  return index.get(artIdKey(name, setCode)) ?? index.get(name);
}

const backFaceIndexes = new WeakMap<ArtIdIndex, Map<string, string[]>>();

/**
 * The faces that draw `scryfallId`'s back image (`<id>#back`): a transformed or modal double-faced
 * card's other faces, by the table alone — for a card known only by its name (a library deck's
 * line), which carries nothing else to find them by. Empty for a one-image card, and for an id that
 * is itself a back.
 */
export function backFaceNames(index: ArtIdIndex, scryfallId: string | undefined): string[] {
  if (scryfallId === undefined || scryfallId.endsWith(BACK_FACE)) return [];
  let byFront = backFaceIndexes.get(index);
  if (byFront === undefined) {
    byFront = new Map();
    for (const [key, id] of index) {
      // A bare name only: `Name|SET` rows name the same faces again.
      if (!id.endsWith(BACK_FACE) || key.includes('|')) continue;
      const front = id.slice(0, -BACK_FACE.length);
      const names = byFront.get(front) ?? [];
      if (!names.includes(key)) names.push(key);
      byFront.set(front, names);
    }
    backFaceIndexes.set(index, byFront);
  }
  return byFront.get(scryfallId) ?? [];
}

/** A token's `ImageKey`: `t:<script>`, then its edition's set code (`t:c_3_3_a_phyrexian_wurm_deathtouch|2XM|29|1`). */
const TOKEN_IMAGE_KEY = /^t:([a-z0-9_]+)(?:\|([A-Za-z0-9]+))?/;

/**
 * A token's art by the tokenscript its `ImageKey` names (`t:c_3_3_a_phyrexian_wurm_deathtouch|2XM|29|1`):
 * the exact printing under `t:<script>|<SET>`, else any printing of that token under `t:<script>`.
 * A token's NAME cannot pick its art — Forge calls Wurmcoil Engine's deathtouch and lifelink Wurms
 * and a green toxic one all "Phyrexian Wurm Token" — so this is tried before any name row.
 * Undefined for anything that is not a token's image key, or a script the table has no row for.
 */
export function tokenArtId(index: ArtIdIndex, imageKey: string | null | undefined): string | undefined {
  const m = TOKEN_IMAGE_KEY.exec(imageKey ?? '');
  if (m === null) return undefined;
  return m[2] === undefined ? index.get(`t:${m[1]}`) : scryfallIdFor(index, `t:${m[1]}`, m[2]);
}

/**
 * The cards that make each token the table has no picture of, by the token's key (`t:<script>`,
 * {@link tokenKeyOf}): a token with no printing of its own is drawn with the art of the card that
 * made it. Committed JSON, so an entry that is not a list of names is dropped rather than trusted.
 */
export function tokenMakers(table: ArtIdTableFile): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const [key, names] of Object.entries(table.makers ?? {})) {
    if (!Array.isArray(names)) continue;
    const makers = names.filter((name): name is string => typeof name === 'string' && name.length > 0);
    if (makers.length > 0) out.set(key, makers);
  }
  return out;
}

/** The `t:<script>` a token's `ImageKey` names (`t:b_2_2_zombie|2XM|29|1` → `t:b_2_2_zombie`): what a token pin is keyed by. Undefined for anything else. */
export function tokenKeyOf(imageKey: string | null | undefined): string | undefined {
  const m = TOKEN_IMAGE_KEY.exec(imageKey ?? '');
  return m === null ? undefined : `t:${m[1]}`;
}
