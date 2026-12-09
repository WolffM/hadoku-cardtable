/**
 * Who uses what a change touched: the Forge-gated specs and jvm suites (`universe`), each module's
 * importers, and the walk from the declarations a diff touches, by name, through every file that
 * imports or re-exports them (`usersOf`), to the keys rendered where the walk ends (`reachedKeys`).
 */

import { type Decl, type Repo, changedLines, declarations, importsOf, memo, resolveImport } from './graph.ts';
import { type Keys, RADIUS, type Reached, emptyKeys, escape, keyCount, merge, tsxKeys } from './keys.ts';

/** A unit test: `check` runs it, and it imports nothing a Forge test reaches. A jvm suite is not one. */
export const isUnitTest = (f: string): boolean => /\.test\.tsx?$/.test(f) && !/\.jvm\.test\.ts$/.test(f);

export interface Universe {
  /** Every Forge-gated spec, by basename: one that names `forgeTest` (`e2e/play/harness.ts`), the Forge gate, or a stack of its own. */
  specs: string[];
  /** Every jvm suite, repo path. */
  jvm: string[];
}

export function universe(repo: Repo): Universe {
  const specs = repo
    .list('e2e')
    .filter((f) => /^e2e\/[^/]+\.spec\.ts$/.test(f))
    .filter((f) => /forgeTest|forge\.ok|startPlayStack|startScenarioMatch/.test(repo.read(f) ?? ''))
    .map((f) => f.slice('e2e/'.length));
  const jvm = [...repo.list('apps'), ...repo.list('packages'), ...repo.list('games')].filter((f) => f.endsWith('.jvm.test.ts'));
  return { specs, jvm };
}

/** Every TS file under `dirs`, mapped to the files there that import it; unit tests import nothing that matters here, jvm suites do. */
export function importersIn(repo: Repo, ...dirs: string[]): Map<string, string[]> {
  const rev = new Map<string, string[]>();
  for (const f of dirs.flatMap((d) => repo.list(d))) {
    if (!/\.(tsx?)$/.test(f) || isUnitTest(f)) continue;
    for (const dep of importsOf(repo, f)) {
      if (!rev.has(dep)) rev.set(dep, []);
      rev.get(dep)!.push(f);
    }
  }
  return rev;
}

/** `byKey`'s map under `key`, made empty on first use. */
const entry = <K, V>(byKey: Map<K, Map<string, V>>, key: K): Map<string, V> => byKey.get(key) ?? byKey.set(key, new Map()).get(key)!;

/** The names `importer` binds from `file`: imported name (`default` for a default import, `*` for a namespace) to local name. */
export const bindings = (repo: Repo, importer: string, file: string): Map<string, string> => bindingsIn(repo, importer).get(file) ?? new Map();
const bindingsIn = memo((repo, importer): Map<string | null, Map<string, string>> => {
  const byFile = new Map<string | null, Map<string, string>>();
  const src = repo.read(importer) ?? '';
  const re = /(?:^|\n)\s*import\s+(type\s+)?([^'"]*?)\s*from\s*['"]([^'"]+)['"]/g;
  for (const m of src.matchAll(re)) {
    if (m[1]) continue;
    const out = entry(byFile, resolveImport(repo, importer, m[3]));
    const clause = m[2];
    const def = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause);
    if (def) out.set('default', def[1]);
    const ns = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause);
    if (ns) out.set('*', ns[1]);
    const named = /\{([^}]*)\}/.exec(clause);
    for (const part of named ? named[1].split(',') : []) {
      const [orig, local] = part.replace(/^\s*type\s+/, '').split(/\s+as\s+/).map((x) => x.trim());
      if (orig && !/^type\s/.test(part.trim())) out.set(orig, local ?? orig);
    }
  }
  return byFile;
});

/** The names `importer` re-exports from `file` (`export { a as b } from`, `export * from`): original name to exported name, `*` for all. */
export const reexports = (repo: Repo, importer: string, file: string): Map<string, string> => reexportsIn(repo, importer).get(file) ?? new Map();
const reexportsIn = memo((repo, importer): Map<string | null, Map<string, string>> => {
  const byFile = new Map<string | null, Map<string, string>>();
  const src = repo.read(importer) ?? '';
  for (const m of src.matchAll(/(?:^|\n)\s*export\s+(type\s+)?(\*|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g)) {
    if (m[1]) continue;
    const out = entry(byFile, resolveImport(repo, importer, m[3]));
    if (m[2] === '*') out.set('*', '*');
    for (const part of m[2] === '*' ? [] : m[2].slice(1, -1).split(',')) {
      const [orig, alias] = part.split(/\s+as\s+/).map((x) => x.trim());
      if (orig && !/^type\s/.test(orig)) out.set(orig, alias ?? orig);
    }
  }
  return byFile;
});

/** A name used as itself, not as part of a longer name or as a property, compiled once per name: a walk tests one name against every line it reaches. */
const mentionOf = new Map<string, RegExp>();
const mention = (name: string): RegExp => mentionOf.get(name) ?? mentionOf.set(name, new RegExp(`(?<![\\w$.])${escape(name)}(?![\\w$])`)).get(name)!;

/** An `import … from '…'` or `export … from '…'` statement, however many lines it spans. */
const STATEMENT_FROM = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"][^'"]+['"];?/g;

/** A step of a use chain: a declaration (null: a file's top-level code), the lines in it that touch or name what led here (null: all of it), and how many imports from the changed file. */
interface Use {
  file: string;
  decl: Decl | null;
  lines: number[] | null;
  depth: number;
}

/** A module's top-level declarations; JSON has none. */
const declsIn = memo((repo, f): Decl[] => (f.endsWith('.json') ? [] : declarations(repo.read(f) ?? '')));

/** A module's top-level code before any declaration, imports aside: a test file's `describe`, an entry's render. */
const topLevel = memo((repo, f): string =>
  (repo.read(f) ?? '').split('\n').slice(0, (declsIn(repo, f)[0]?.start ?? Infinity) - 1).join('\n').replace(STATEMENT_FROM, ''),
);

/**
 * Walks from the top-level declarations a diff of `file` touches to whatever
 * uses them, by name: the declarations naming one in its own file, and in each
 * file importing (or re-exporting) it the declarations naming its binding, and
 * so on. `visit` sees each use once and returns true to end that path there.
 * Edits outside every declaration (the imports) act through the declarations
 * that use them; with no diff, or only such edits, every declaration counts.
 * `interface` and `type` declarations are erased at build and lead nowhere.
 */
function walkUses(repo: Repo, importers: Map<string, string[]>, file: string, patch: string | undefined, visit: (u: Use, start: boolean) => boolean): { typesOnly: boolean } {
  const mentionLines = (d: Decl, name: string): number[] => {
    const re = mention(name);
    return d.text.split('\n').flatMap((l, i) => (re.test(l) ? [d.start + i] : []));
  };
  const own = declsIn(repo, file);
  const lines = patch ? changedLines(patch, repo.read(file) ?? undefined) : [];
  const hit = own.filter((d) => lines.some((l) => l >= d.start && l <= d.end));
  const start: Use[] = !own.length
    ? [{ file, decl: null, lines: null, depth: 0 }]
    : (hit.length && patch ? hit : own).filter((d) => !d.isType).map((d) => ({ file, decl: d, lines: hit.length && patch ? lines.filter((l) => l >= d.start && l <= d.end) : null, depth: 0 }));
  const seen = new Set<string>();
  const todo = [...start];
  while (todo.length) {
    const u = todo.shift()!;
    const id = `${u.file}#${u.decl?.name ?? '*'}#${u.decl?.start ?? 0}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (visit(u, start.includes(u))) continue;
    const name = u.decl?.name;
    if (u.decl) for (const d of declsIn(repo, u.file)) if (d !== u.decl && d.start > 0 && mention(name!).test(d.text)) todo.push({ file: u.file, decl: d, lines: mentionLines(d, name!), depth: u.depth });
    for (const g of importers.get(u.file) ?? []) {
      const b = bindings(repo, g, u.file);
      const local = u.decl === null ? [...b.values()] : [b.get(name!), u.decl.isDefault ? b.get('default') : undefined, b.get('*')].filter((x): x is string => Boolean(x));
      const users = declsIn(repo, g).filter((d) => local.some((x) => mention(x).test(d.text)));
      for (const d of users) todo.push({ file: g, decl: d, lines: local.flatMap((x) => mentionLines(d, x)), depth: u.depth + 1 });
      if (!users.length && local.some((x) => mention(x).test(topLevel(repo, g)))) todo.push({ file: g, decl: null, lines: null, depth: u.depth + 1 });
      const rx = reexports(repo, g, u.file);
      const out = u.decl === null ? [...rx.values()] : [rx.get(name!) ?? (rx.has('*') ? name! : undefined)].filter((x): x is string => Boolean(x));
      for (const x of out) todo.push({ file: g, decl: x === '*' ? null : { name: x, start: 0, end: 0, text: '', isDefault: false, isType: false }, lines: [], depth: u.depth + 1 });
    }
  }
  return { typesOnly: own.length > 0 && start.length === 0 };
}

/**
 * The keys a declaration renders near `lines` (all of them for null): within
 * `RADIUS` lines of each, or else the nearest above and below. A component
 * drawing half the board names, near any one edit, the few ids that edit moves.
 */
export function keysNear(d: Decl, lines: number[] | null): Keys {
  if (lines === null) return tsxKeys(d.text);
  const text = d.text.split('\n');
  const rel = lines.map((l) => l - d.start).filter((r) => r >= 0 && r < text.length);
  const window = (from: number, to: number): Keys => tsxKeys(text.slice(Math.max(0, from), to + 1).join('\n'));
  const k = emptyKeys();
  for (const r of rel) merge(k, window(r - RADIUS, r + RADIUS));
  if (keyCount(k) > 0) return k;
  const keyed = text.flatMap((l, i) => (keyCount(tsxKeys(l)) > 0 ? [i] : []));
  for (const r of rel) {
    const below = keyed.find((i) => i > r);
    const above = keyed.findLast((i) => i < r);
    for (const i of [above, below]) if (i !== undefined) merge(k, window(i, i));
  }
  return k;
}

/**
 * What a change to a TS module puts on screen, followed symbol by symbol
 * (`walkUses`): a declaration the diff touches that renders (names a test id
 * or a `data-*` attribute) gives the keys near the edit (`direct`); one that
 * does not passes the question to what uses it, which gives the keys near where
 * it is named (`reached`), and so on until every path reaches something that
 * renders.
 */
export function reachedKeys(repo: Repo, importers: Map<string, string[]>, file: string, patch: string | undefined): Reached {
  const direct = emptyKeys();
  const reached = emptyKeys();
  const via: string[] = [];
  const { typesOnly } = walkUses(repo, importers, file, patch, (u, start) => {
    if (!u.decl) return false;
    const k = keysNear(u.decl, u.lines);
    if (keyCount(k) === 0) return false;
    merge(start ? direct : reached, k);
    if (!via.includes(u.file)) via.push(u.file);
    return true;
  });
  return { direct, reached, via, typesOnly };
}

/** The files that use what a diff of `file` touched (`walkUses`), each with how many imports away. */
export function usersOf(repo: Repo, importers: Map<string, string[]>, file: string, patch: string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  walkUses(repo, importers, file, patch, (u) => {
    const d = out.get(u.file);
    if (u.file !== file && (d === undefined || u.depth < d)) out.set(u.file, u.depth);
    return false;
  });
  return out;
}
