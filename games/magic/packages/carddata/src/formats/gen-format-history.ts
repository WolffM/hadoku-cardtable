/*
 * Generator for `standard-history.generated.ts`, `modern-history.generated.ts`,
 * `legacy-history.generated.ts`, `vintage-history.generated.ts` and
 * `casual-formats.generated.ts`.
 *
 * Standard's rotation history is not a rule you can compute. The model changed
 * four times — block rotation with biennial core sets, block rotation with
 * annual core sets, the 2016 two-block experiment, and the 2023 three-year
 * extension — and each change carries exceptions that a rule misses. So this
 * package does not encode a rule. It transcribes a dated table, and the table
 * comes with a citation per row.
 *
 * The source is Forge's own archived format data:
 *
 *   forge-gui/res/formats/Archived/Standard/<effective-date>.txt   (154 files)
 *   forge-gui/res/formats/Sanctioned/Standard.txt                  (current)
 *
 * Each file is a `[format]` section with `Effective:`, `Sets:` (Forge set
 * codes), and optionally `Banned:`, `Restricted:` and `RestrictedLegendary:`.
 * That is Forge declaring what Standard was on a date, in the same way
 * `set-codes.generated.ts` is Forge declaring which Scryfall set its own codes
 * mean — and it is checkable by anyone with the vendored checkout, which is the
 * entire point (see `dck.ts` for the house style this follows).
 *
 * Modern, Legacy and Vintage do not rotate, but their ban lists, set lists
 * and (Vintage's) restricted lists still change dated file by dated file the
 * same way, from `Archived/Modern/` (103 files), `Archived/Legacy/` (288
 * files) and `Archived/Vintage/` (308 files, from 1993-08-05), so the same
 * transcription applies.
 *
 * `forge/` is gitignored and absent in CI, so the table is transcribed into a
 * committed `.ts` file rather than read at runtime. Regenerate from the package
 * directory with:
 *
 *   node src/formats/gen-format-history.ts --subtype=Standard
 *   node src/formats/gen-format-history.ts --subtype=Modern
 *   node src/formats/gen-format-history.ts --subtype=Legacy
 *   node src/formats/gen-format-history.ts --subtype=Vintage
 *
 * which read the repo's own `forge/` checkout (`DEFAULT_FORMATS_DIR`). A
 * worktree without the submodule passes `--formats=<forge-gui/res/formats>`.
 *
 * `--casual` writes `casual-formats.generated.ts` instead: the deck rules of a
 * casual format Forge ships with a points list (Canadian Highlander:
 * `Singleton:`, `MinDeckSize:`, `MaxPoints:`, `Points:`), its banned list being
 * its `CardPool:` format's plus its own, as Forge's `withCardPool` builds it
 * (GameFormat.java:610). It records the Forge commit it read, and
 * `casual-formats.test.ts` regenerates it in memory and fails on any
 * difference, so a pin bump that changes the points list is caught and
 * regenerated:
 *
 *   node src/formats/gen-format-history.ts --casual
 *
 * A row carries the sets as Scryfall codes only. Forge's own codes are read to
 * translate them and are not kept: `source` names the file to diff against.
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { toScryfallSetCode } from '../set-codes.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FORMATS_DIR = join(HERE, '..', '..', '..', '..', '..', '..', 'forge', 'forge-gui', 'res', 'formats');

interface ParsedFormat {
  readonly name: string;
  readonly effective: string | null;
  readonly forgeSets: readonly string[];
  readonly banned: readonly string[];
  readonly restricted: readonly string[];
  readonly restrictedLegendary: boolean;
  /** `CardPool:` — the format whose sets and banned list this one starts from. */
  readonly cardPool: string | null;
  readonly singleton: boolean;
  readonly minDeckSize: number | null;
  readonly maxPoints: number | null;
  /** `Points:Name=n; …`, split as Forge's `readDeckRules` splits it (GameFormat.java:563). */
  readonly points: Readonly<Record<string, number>>;
}

/** Forge's `FileSection` format: `Key:Value`, one per line, `;`-joined lists. */
export function parseFormatFile(text: string): ParsedFormat {
  const field = (key: string): string | null => {
    const m = new RegExp(`^${key}:(.*)$`, 'm').exec(text);
    return m === null ? null : m[1].trim();
  };
  const list = (key: string, sep: string): readonly string[] => {
    const raw = field(key);
    if (raw === null) return [];
    return raw
      .split(sep)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  };
  return {
    name: field('Name') ?? '',
    effective: field('Effective'),
    forgeSets: list('Sets', ','),
    banned: list('Banned', ';'),
    restricted: list('Restricted', ';'),
    restrictedLegendary: (field('RestrictedLegendary') ?? '').toLowerCase() === 'true',
    cardPool: field('CardPool'),
    singleton: (field('Singleton') ?? '').toLowerCase() === 'true',
    minDeckSize: int(field('MinDeckSize')),
    maxPoints: int(field('MaxPoints')),
    points: pointsOf(list('Points', ';')),
  };
}

function int(raw: string | null): number | null {
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) throw new Error(`not a whole number: ${JSON.stringify(raw)}`);
  return Number(raw);
}

function pointsOf(entries: readonly string[]): Record<string, number> {
  const points: Record<string, number> = {};
  for (const entry of entries) {
    const split = entry.lastIndexOf('=');
    const n = split === -1 ? null : int(entry.slice(split + 1).trim());
    // Forge prints and skips such an entry; a generated table refuses it instead.
    if (n === null) throw new Error(`Points entry ${JSON.stringify(entry)} is not Name=Points`);
    points[entry.slice(0, split).trim()] = n;
  }
  return points;
}

function quote(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function stringArray(items: readonly string[], indent: string): string {
  if (items.length === 0) return '[]';
  const body = items.map((s) => `${indent}  ${quote(s)},`).join('\n');
  return `[\n${body}\n${indent}]`;
}

function inlineArray(items: readonly string[]): string {
  return `[${items.map(quote).join(', ')}]`;
}

/** A command zone format's deck rules, which Forge keeps in code (DeckFormat.java:78-84), not its format file. */
interface CommandRules {
  readonly command: 'commander' | 'oathbreaker';
  /** The deck with its command zone: Forge's main range plus the command zone's cards. */
  readonly size: number;
  readonly maxSideboard: number;
}

interface CasualSource {
  /** Forge's file, under `Casual/`. */
  readonly file: string;
  readonly constant: string;
  /** Set for a command zone format, whose size and singleton rule are Forge's code's. */
  readonly rules?: CommandRules;
  /** A format Forge does not ship, read from one of ours that cites its own source, its banned list laid over `file`'s pool's. */
  readonly ours?: { readonly name: string; readonly file: string; readonly pool: string };
}

/**
 * The casual formats transcribed: those Forge ships with deck rules a format pool cannot say by sets
 * alone. Commander is 99 and a commander (`Range.is(99)`, DeckFormat.java:78), Oathbreaker 58 and two
 * (`Range.is(58)`, :82), each with a sideboard of up to 10 and one copy of a card. Duel Commander is
 * not Forge's: its lists are `duel-commander.json`'s, from the format's own site, laid over Vintage's
 * banned list (the ante, Conspiracy and offensive cards every sanctioned format bans), the way
 * Canadian Highlander's `CardPool:Vintage` lays its own over it.
 */
const CASUAL_FORMATS: readonly CasualSource[] = [
  { file: 'Canadian Highlander.txt', constant: 'CANADIAN_HIGHLANDER' },
  { file: 'Commander.txt', constant: 'COMMANDER', rules: { command: 'commander', size: 100, maxSideboard: 10 } },
  {
    file: 'Commander.txt',
    constant: 'DUEL_COMMANDER',
    rules: { command: 'commander', size: 100, maxSideboard: 10 },
    ours: { name: 'Duel Commander', file: 'duel-commander.json', pool: 'Vintage' },
  },
  { file: 'Oathbreaker.txt', constant: 'OATHBREAKER', rules: { command: 'oathbreaker', size: 60, maxSideboard: 10 } },
];

/** `duel-commander.json`: a format Forge does not ship, as its own site lists it. */
interface OurFormat {
  readonly source: string;
  readonly updated: string;
  readonly startingLife: number;
  readonly banned: readonly string[];
  readonly bannedAsCommander: readonly string[];
}

/** The Forge commit a formats directory was read from: `<forge>/forge-gui/res/formats` is three below the checkout. */
export function forgeCommitOf(formatsDir: string): string {
  return execFileSync('git', ['-C', join(formatsDir, '..', '..', '..'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

/** True when `formatsDir` holds the casual formats this generator reads: an initialised `forge/`. */
export function hasCasualFormats(formatsDir: string): boolean {
  return CASUAL_FORMATS.every((f) => existsSync(join(formatsDir, 'Casual', f.file)));
}

function commandLines(rules: CommandRules): string[] {
  return [
    `    minMain: ${String(rules.size)},`,
    `    maxMain: ${String(rules.size)},`,
    `    maxSideboard: ${String(rules.maxSideboard)},`,
    '    maxCopies: 1,',
    `    command: ${quote(rules.command)},`,
  ];
}

/** A format of ours (`ours.file`), its banned list laid over `ours.pool`'s Forge list. */
function ourBlock(constant: string, rules: CommandRules, ours: NonNullable<CasualSource['ours']>, byName: ReadonlyMap<string, { parsed: ParsedFormat; source: string }>): string {
  const data = JSON.parse(readFileSync(join(HERE, ours.file), 'utf8')) as OurFormat;
  const base = byName.get(ours.pool);
  if (base === undefined) throw new Error(`${ours.file}: its pool ${ours.pool} names no Forge format`);
  return [
    `/** ${ours.name}, from \`${ours.file}\` (${data.source}, as of ${data.updated}); banned: \`${base.source}\`'s list plus its own. */`,
    `export const ${constant}: CasualFormat = {`,
    `  name: ${quote(ours.name)},`,
    `  source: ${quote(ours.file)},`,
    `  bannedSource: ${quote(base.source)},`,
    `  startingLife: ${String(data.startingLife)},`,
    '  deck: {',
    ...commandLines(rules),
    `    banned: ${stringArray([...base.parsed.banned, ...data.banned], '    ')},`,
    `    bannedAsCommander: ${stringArray(data.bannedAsCommander, '    ')},`,
    '  },',
    '};',
  ].join('\n');
}

/** The text of `casual-formats.generated.ts`, read from `formatsDir` at Forge commit `commit`. */
export function casualFormatsText(formatsDir: string, commit: string): string {
  const byName = new Map<string, { parsed: ParsedFormat; source: string }>();
  for (const folder of ['Sanctioned', 'Casual']) {
    for (const file of readdirSync(join(formatsDir, folder)).filter((f) => f.endsWith('.txt')).sort()) {
      const parsed = parseFormatFile(readFileSync(join(formatsDir, folder, file), 'utf8'));
      byName.set(parsed.name, { parsed, source: `${folder}/${file}` });
    }
  }

  const blocks = CASUAL_FORMATS.map(({ file, constant, rules, ours }) => {
    const source = `Casual/${file}`;
    const own = parseFormatFile(readFileSync(join(formatsDir, source), 'utf8'));
    if (ours !== undefined) return ourBlock(constant, rules!, ours, byName);
    const base = own.cardPool === null ? null : byName.get(own.cardPool);
    if (own.cardPool !== null && base === undefined) throw new Error(`${source}: CardPool:${own.cardPool} names no format`);
    const banned = [...(base?.parsed.banned ?? []), ...own.banned];
    const head = [
      `/** ${own.name}, from \`${source}\`${base === null || base === undefined ? '' : `; banned: \`${base.source}\`'s list plus its own`}${rules === undefined ? '' : `; its size and singleton rule Forge's \`DeckFormat.${own.name}\``}. */`,
      `export const ${constant}: CasualFormat = {`,
      `  name: ${quote(own.name)},`,
      `  source: ${quote(source)},`,
      `  bannedSource: ${base === null || base === undefined ? 'null' : quote(base.source)},`,
      '  deck: {',
    ];
    if (rules !== undefined) {
      return [
        ...head,
        ...commandLines(rules),
        `    banned: ${stringArray(banned, '    ')},`,
        '  },',
        '};',
      ].join('\n');
    }
    if (own.maxPoints === null || Object.keys(own.points).length === 0) throw new Error(`${source}: no MaxPoints:/Points:`);
    if (own.minDeckSize === null) throw new Error(`${source}: no MinDeckSize:`);
    const points = Object.entries(own.points)
      .map(([name, n]) => `      ${quote(name)}: ${String(n)},`)
      .join('\n');
    return [
      ...head,
      `    minMain: ${String(own.minDeckSize)},`,
      ...(own.singleton ? ['    maxCopies: 1,'] : []),
      `    banned: ${stringArray(banned, '    ')},`,
      ...(own.restricted.length === 0 ? [] : [`    restricted: ${stringArray(own.restricted, '    ')},`]),
      `    points: {\n${points}\n    },`,
      `    maxPoints: ${String(own.maxPoints)},`,
      '  },',
      '};',
    ].join('\n');
  });

  return `/*
 * GENERATED FILE — do not edit by hand.
 *
 * Regenerate with:
 *   node src/formats/gen-format-history.ts --casual --formats=<forge-gui/res/formats>
 *
 * Source: Forge's own casual format files at commit ${commit}, the deck
 * rules each declares (\`Singleton:\`, \`MinDeckSize:\`, \`MaxPoints:\`, \`Points:\`) or, for a
 * command zone format, Forge's \`DeckFormat\` keeps in code, and Duel Commander's own lists
 * (\`duel-commander.json\`), in
 * the shape of a ruleset's deck part (\`@hadoku/shared\`'s \`RulesetDeck\`), so a
 * preset is this object and nothing else. \`casual-formats.test.ts\` regenerates
 * it from an initialised \`forge/\` and fails on any difference.
 *
 * Pure data with no imports, so the browser may read it.
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

/** A casual format's deck rules, transcribed from Forge (or, for Duel Commander, the format's own list). */
export interface CasualFormat {
  /** Forge's own name for the format. */
  readonly name: string;
  /** The Forge file the rules were read out of, relative to \`res/formats/\`. */
  readonly source: string;
  /** The file its banned list starts from (its \`CardPool:\`), or null. */
  readonly bannedSource: string | null;
  /** Each seat's starting life, where the format sets it apart from its game type's own. */
  readonly startingLife?: number;
  readonly deck: {
    readonly minMain: number;
    readonly maxMain?: number;
    readonly maxSideboard?: number;
    /** 1 when Forge says \`Singleton:true\`, and for every command zone format. */
    readonly maxCopies?: number;
    readonly banned: readonly string[];
    readonly restricted?: readonly string[];
    readonly points?: Readonly<Record<string, number>>;
    readonly maxPoints?: number;
    /** The deck's command zone, and the game type it is played as (\`@hadoku/shared\`'s \`RulesetDeck.command\`). */
    readonly command?: 'commander' | 'oathbreaker';
    readonly bannedAsCommander?: readonly string[];
  };
}

/** The Forge commit these rules were read at. */
export const CASUAL_FORMATS_FORGE_COMMIT = ${quote(commit)};

${blocks.join('\n\n')}
`;
}

function main(): void {
  const { values: flags } = parseArgs({ options: { formats: { type: 'string' }, subtype: { type: 'string' } }, strict: false });
  const formatsDir = typeof flags.formats === 'string' ? flags.formats : DEFAULT_FORMATS_DIR;
  if (process.argv.includes('--casual')) {
    const out = join(HERE, 'casual-formats.generated.ts');
    writeFileSync(out, casualFormatsText(formatsDir, forgeCommitOf(formatsDir)));
    process.stdout.write(`wrote ${out}\n`);
    return;
  }
  const subtype = typeof flags.subtype === 'string' ? flags.subtype : null;
  if (subtype !== 'Standard' && subtype !== 'Modern' && subtype !== 'Legacy' && subtype !== 'Vintage') {
    throw new Error(`--subtype must be Standard, Modern, Legacy or Vintage, got ${JSON.stringify(subtype)}`);
  }
  const lower = subtype.toLowerCase();
  const upper = subtype.toUpperCase();
  const archivedDir = join(formatsDir, 'Archived', subtype);
  const out = join(HERE, `${lower}-history.generated.ts`);

  // TOP LEVEL ONLY, and this is not incidental. `Archived/Standard/` has a
  // `China/` subdirectory holding 8 more dated files — a regional variant of
  // the format, not Standard. `find -type f` returns 162 there; `-maxdepth 1`
  // returns 154. Mixing the eight in would corrupt the table by whole
  // snapshots, which is the "silently wrong by one set" failure this module is
  // built to refuse. `isFile()` is what keeps them out, so it is asserted here
  // as a count rather than left to the `.txt` suffix happening to exclude a
  // directory name.
  const entries = readdirSync(archivedDir, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.txt'))
    .map((e) => e.name)
    .sort();
  const subdirectories = entries.filter((e) => e.isDirectory()).map((e) => e.name);

  const rows: { parsed: ParsedFormat; source: string; scryfallSets: string[] }[] = [];
  const untranslatable: string[] = [];
  // The filename is the effective date in Forge's data, and on all 154 of
  // Standard's rows the two agree; a disagreement there is a typo, and the
  // table refuses to pick a winner silently. Modern's archive has one file
  // (`2018-02-19.txt`, `Effective:2018-02-12`) where they do not. The
  // invariant the binary search actually needs is monotonic `effective` values
  // in file order, checked below, so for the other families a disagreement that
  // does NOT break that order is recorded, not refused.
  const filenameMismatches: string[] = [];

  for (const file of files) {
    const parsed = parseFormatFile(readFileSync(join(archivedDir, file), 'utf8'));
    const effective = parsed.effective;
    if (effective === null) throw new Error(`${file}: no Effective: line`);
    if (effective !== file.replace(/\.txt$/, '')) {
      if (subtype === 'Standard') throw new Error(`${file}: Effective:${effective} disagrees with the filename`);
      filenameMismatches.push(`${file}: Effective:${effective}`);
    }
    const scryfallSets: string[] = [];
    for (const forgeCode of parsed.forgeSets) {
      const code = toScryfallSetCode(forgeCode);
      if (code === null) {
        untranslatable.push(`${file}: ${forgeCode}`);
        continue;
      }
      scryfallSets.push(code.toUpperCase());
    }
    rows.push({ parsed, source: `Archived/${subtype}/${file}`, scryfallSets });
  }

  if (untranslatable.length > 0) {
    // Refusing beats emitting a table with holes in it: a pool that is
    // silently short one set is the exact failure this module exists to avoid.
    throw new Error(`Forge set codes with no ScryfallCode:\n  ${untranslatable.join('\n  ')}`);
  }

  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1].parsed.effective as string;
    const cur = rows[i].parsed.effective as string;
    if (cur < prev) {
      throw new Error(
        `${rows[i].source}: Effective:${cur} is before the previous row's Effective:${prev} — ` +
          'the table would not be sorted, which the binary search in generic-format.ts requires',
      );
    }
  }

  // The Sanctioned file has no Effective: date — it is "<Subtype> now". Read
  // only to check the newest archived row still describes it.
  const sanctioned = parseFormatFile(readFileSync(join(formatsDir, 'Sanctioned', `${subtype}.txt`), 'utf8'));
  const newest = rows[rows.length - 1];
  const sanctionedMatchesNewest =
    sanctioned.forgeSets.join(',') === newest.parsed.forgeSets.join(',') &&
    sanctioned.banned.join(';') === newest.parsed.banned.join(';');

  // One snapshot per line: a table holds hundreds of snapshots of up to hundreds of sets each.
  const body = rows
    .map(
      ({ parsed: p, source, scryfallSets }) =>
        `  { effective: ${quote(p.effective as string)}, name: ${quote(p.name)}, sets: ${inlineArray(scryfallSets)}, ` +
        `banned: ${inlineArray(p.banned)}, restricted: ${inlineArray(p.restricted)}, ` +
        `restrictedLegendary: ${String(p.restrictedLegendary)}, source: ${quote(source)} },`,
    )
    .join('\n');

  // Standard's table predates the others and keeps its own wording and
  // export names (`STANDARD_HISTORY`, `SANCTIONED_MATCHES_NEWEST`).
  const text =
    subtype === 'Standard'
      ? `/*
 * GENERATED FILE — do not edit by hand.
 *
 * Regenerate with:
 *   node src/formats/gen-format-history.ts --subtype=Standard --formats=<forge-gui/res/formats>
 *
 * Source: Forge's own archived Standard format data, one file per date on
 * which Standard changed. Forge is declaring what Standard WAS on each date;
 * this file is that declaration transcribed, with the source file named on
 * every row so a boundary can be re-checked rather than trusted.
 *
 *   ${rows.length} rows, ${rows[0].parsed.effective} .. ${newest.parsed.effective}
 *   Top-level files only. ${String(subdirectories.length)} subdirector${subdirectories.length === 1 ? 'y was' : 'ies were'} skipped${
   subdirectories.length === 0 ? '' : ` (${subdirectories.join(', ')})`
 }: they hold
 *   regional variants of the format and are not Standard.
 *   Sets are Scryfall codes, translated through Forge's own ScryfallCode table
 *   (\`set-codes.generated.ts\`). ${untranslatable.length} codes failed to translate.
 *   Sanctioned/Standard.txt (Forge's "Standard now") ${
     sanctionedMatchesNewest ? 'MATCHES' : 'DOES NOT MATCH'
   } the newest row,
 *   which is what makes that row the current format rather than a stale one.
 *
 * \`forge/\` is gitignored and absent in CI, so this table is committed rather
 * than read at runtime. That is the same reason \`set-codes.generated.ts\` is
 * committed.
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

/** One dated snapshot of Standard, transcribed from one Forge format file. */
export interface StandardSnapshot {
  /** ISO date this snapshot took effect, inclusive. */
  readonly effective: string;
  /** Forge's own name for the snapshot, e.g. \`Standard (ELD)\`. */
  readonly name: string;
  /** Legal sets as Scryfall codes, upper-cased, in Forge's order. */
  readonly sets: readonly string[];
  /** Banned card names, exactly as Forge writes them. */
  readonly banned: readonly string[];
  /** Restricted card names — the 1995-2003 Type 2 rule, empty since. */
  readonly restricted: readonly string[];
  /** Forge's \`RestrictedLegendary:true\`: one of each legendary per deck. */
  readonly restrictedLegendary: boolean;
  /** The Forge file this row was read out of, relative to \`res/formats/\`. */
  readonly source: string;
}

/** Every dated snapshot, oldest first. Adjacent rows bracket every date. */
export const STANDARD_HISTORY: readonly StandardSnapshot[] = [
${body}
];

/** Whether Forge's undated \`Sanctioned/Standard.txt\` equals the newest row. */
export const SANCTIONED_MATCHES_NEWEST = ${String(sanctionedMatchesNewest)};
`
      : `/*
 * GENERATED FILE — do not edit by hand.
 *
 * Regenerate with:
 *   node src/formats/gen-format-history.ts --subtype=${subtype} --formats=<forge-gui/res/formats>
 *
 * Source: Forge's own archived ${subtype} format data, one file per date on
 * which ${subtype} changed. Forge is declaring what ${subtype} WAS on each
 * date; this file is that declaration transcribed, with the source file named
 * on every row so a boundary can be re-checked rather than trusted. Same
 * transcribe-don't-derive approach as \`standard-history.generated.ts\`
 * (\`gen-format-history.ts\`'s header has the full argument).
 *
 *   ${rows.length} rows, ${rows[0].parsed.effective} .. ${newest.parsed.effective}
 *   Top-level files only. ${String(subdirectories.length)} subdirector${subdirectories.length === 1 ? 'y was' : 'ies were'} skipped${
   subdirectories.length === 0 ? '' : ` (${subdirectories.join(', ')})`
 }.
 *   Sets are Scryfall codes, translated through Forge's own ScryfallCode table
 *   (\`set-codes.generated.ts\`). ${untranslatable.length} codes failed to translate.
 *   ${filenameMismatches.length} row(s) where Effective: disagrees with the filename${
   filenameMismatches.length === 0 ? '' : ` (${filenameMismatches.join('; ')})`
 } — the Effective: value is what is used; checked for monotonic order instead of filename
 *   agreement, since that is the invariant \`formatAt\`'s binary search needs.
 *   Sanctioned/${subtype}.txt (Forge's "${subtype} now") ${
     sanctionedMatchesNewest ? 'MATCHES' : 'DOES NOT MATCH'
   } the newest row,
 *   which is what makes that row the current format rather than a stale one.
 *
 * \`forge/\` is gitignored and absent in CI, so this table is committed rather
 * than read at runtime.
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

/** One dated snapshot of ${subtype}, transcribed from one Forge format file. */
export interface ${subtype}Snapshot {
  /** ISO date this snapshot took effect, inclusive. */
  readonly effective: string;
  /** Forge's own name for the snapshot, e.g. \`${subtype} (M13)\`. */
  readonly name: string;
  /** Legal sets as Scryfall codes, upper-cased, in Forge's order. */
  readonly sets: readonly string[];
  /** Banned card names, exactly as Forge writes them. */
  readonly banned: readonly string[];
  /** Restricted card names. */
  readonly restricted: readonly string[];
  /** Forge's \`RestrictedLegendary:true\`: one of each legendary per deck. */
  readonly restrictedLegendary: boolean;
  /** The Forge file this row was read out of, relative to \`res/formats/\`. */
  readonly source: string;
}

/** Every dated snapshot, oldest first. Adjacent rows bracket every date. */
export const ${upper}_HISTORY: readonly ${subtype}Snapshot[] = [
${body}
];

/** Whether Forge's undated \`Sanctioned/${subtype}.txt\` equals the newest row. */
export const ${upper}_SANCTIONED_MATCHES_NEWEST = ${String(sanctionedMatchesNewest)};
`;

  writeFileSync(out, text);
  process.stdout.write(
    `wrote ${out}\n  ${rows.length} snapshots, ${rows[0].parsed.effective} .. ${newest.parsed.effective}\n` +
      `  sanctioned matches newest: ${String(sanctionedMatchesNewest)}\n`,
  );
}

if (import.meta.main) main();
