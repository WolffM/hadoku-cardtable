/*
 * Forge's keyword and counter words as the board draws them: whether a card has a keyword, the tags
 * it wears for the ones it was given, and the Mana font's glyphs.
 */

/**
 * A keyword's name: the text before any parameter.
 *
 * A keyword crosses as its own text, with any parameter after a colon
 * (`Affinity:Mountain` in the committed capture), so the token before the colon
 * is the keyword's name. This is a membership test on structured data, not a
 * match against prose.
 */
export function keywordName(keyword: string): string {
  return (keyword.split(':')[0] ?? '').trim().toLowerCase();
}

/** Whether a keyword list carries this keyword (by name, lower case). */
export function hasKeyword(keywords: readonly string[] | undefined, name: string): boolean {
  return keywords?.some((k) => keywordName(k) === name) ?? false;
}

/**
 * The evergreen keywords the board draws as a tag, in this order, when the
 * card was not printed with them (`keywordTags`). Haste is not here: what it
 * changes is summoning sickness, which the board already draws.
 */
const TAGGED_KEYWORDS: readonly string[] = [
  'flying',
  'reach',
  'first strike',
  'double strike',
  'deathtouch',
  'lifelink',
  'trample',
  'menace',
  'vigilance',
  'defender',
  'hexproof',
  'indestructible',
];

/**
 * The Mana font's ability glyph (`symbols/mana.css`'s `ms-ability-*`) each keyword tag is drawn
 * as, by keyword name: every `TAGGED_KEYWORDS` entry and a held card's Flash. A keyword missing
 * here is drawn as its first two letters in the same chip (`keywordGlyph`).
 */
const KEYWORD_GLYPH: Readonly<Record<string, string>> = {
  flying: 'flying',
  reach: 'reach',
  'first strike': 'first-strike',
  'double strike': 'double-strike',
  deathtouch: 'deathtouch',
  lifelink: 'lifelink',
  trample: 'trample',
  menace: 'menace',
  vigilance: 'vigilance',
  defender: 'defender',
  hexproof: 'hexproof',
  indestructible: 'indestructible',
  flash: 'flash',
};

/** The `ms-ability-*` glyph a keyword tag wears, by Forge's word for it; undefined for none. */
export function keywordGlyph(keyword: string): string | undefined {
  return KEYWORD_GLYPH[keywordName(keyword)];
}

/**
 * Every counter glyph the Mana font draws (`symbols/mana.css`'s `ms-counter-*`, without its
 * `-print` and `-uneven` variants). Each is the lower-case name Forge gives that counter type
 * (`CounterEnumType.getName`, a keyword counter's keyword), so a counter's glyph is its own name
 * and this list is only what the font has; `adapter.test.ts` holds it to the stylesheet.
 */
export const COUNTER_GLYPHS: ReadonlySet<string> = new Set([
  'arrow', 'brick', 'charge', 'damage', 'deathtouch', 'devotion', 'doom', 'echo', 'finality', 'flame', 'flood',
  'fungus', 'goad', 'gold', 'ki', 'lore', 'loyalty', 'mining', 'minus', 'muster', 'paw', 'pin', 'plus', 'rad',
  'scream', 'shield', 'skeleton', 'skull', 'slime', 'stun', 'time', 'verse', 'void', 'vortex',
]);

/** The `ms-counter-*` glyph a counter type wears, by Forge's name for it (`+1/+1` is `plus`); undefined for none. */
export function counterGlyph(name: string): string | undefined {
  const glyph = name === '+1/+1' ? 'plus' : name === '-1/-1' ? 'minus' : name.toLowerCase();
  return COUNTER_GLYPHS.has(glyph) ? glyph : undefined;
}

/**
 * The keyword names a card's PRINTED text gives it, among the tagged ones.
 *
 * `OracleText` is the face's printed rules text: Forge sets it once, from the
 * card script's `Oracle:` line (`CardFactory.java:374`, `face.getOracleText()`),
 * and no continuous effect touches it — an aura's flying is in `Keywords` and
 * never here. A printed keyword sits on a keyword line, which is a list of
 * keywords and not a sentence: `Flying, vigilance` against `Enchanted creature
 * gets +1/+1 and has flying.` So a line counts once its reminder text is gone
 * and it does not end in a full stop, and each of its comma-separated items
 * that IS a tagged keyword's name is printed.
 */
function printedKeywordNames(oracleText: string): Set<string> {
  const printed = new Set<string>();
  for (const raw of oracleText.split(/\r?\n/)) {
    const line = raw.replace(/\([^)]*\)/g, '').trim();
    if (line === '' || line.endsWith('.')) continue;
    for (const item of line.split(/[,;]/)) {
      const name = item.trim().toLowerCase();
      if (TAGGED_KEYWORDS.includes(name)) printed.add(name);
    }
  }
  return printed;
}

/**
 * The keyword tags a card wears: each evergreen keyword it has NOW and was not
 * printed with — an aura's, an equipment's, an anthem's. The operator: *"those
 * types of written tabs should only go there if they received the effect from
 * something else."*
 *
 * NOW is Forge's CURRENT `Keywords` — the cached keywords of the face after
 * every continuous effect (`CardView.updateKeywords` runs on each change), so
 * a granted keyword is here the moment it attaches and gone when it leaves.
 * Printed is `printedKeywordNames` over the face's `OracleText`; a keyword the
 * card has printed AND granted is still printed, and wears no tag. Each tag is
 * Forge's own word for the keyword. A parameterised hexproof
 * (`Hexproof:Card.Black:black`, hexproof from) is not hexproof and gets no tag.
 */
export function keywordTags(keywords: readonly string[] | undefined, oracleText: string): string[] {
  const printed = printedKeywordNames(oracleText);
  const byName = new Map<string, string>();
  for (const k of keywords ?? []) {
    const name = keywordName(k);
    if (name === 'hexproof' && k.includes(':')) continue;
    if (!byName.has(name)) byName.set(name, (k.split(':')[0] ?? '').trim());
  }
  return TAGGED_KEYWORDS.flatMap((name) => {
    const word = byName.get(name);
    return word === undefined || printed.has(name) ? [] : [word];
  });
}
