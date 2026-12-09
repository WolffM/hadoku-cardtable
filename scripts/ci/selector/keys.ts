/**
 * What a change puts on screen, and which specs read it: the test ids, `data-*` attributes and classes
 * a component renders or a stylesheet's rules name (`Keys`), what a stylesheet edit can move
 * (`cssChangeKeys`), and which of those keys a spec touches, through the e2e helpers it calls
 * (`scanSpec`, `touched`).
 */

import { type Repo, changedLines, changedSelectors, declarations, gamesIn, importsOf, memo, stripCssComments } from './graph.ts';

/** `s` as a literal inside a RegExp. */
export const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ── what a UI file renders ───────────────────────────────────────────── */

export interface Keys {
  testids: Set<string>;
  /** Template-literal test ids, by their static prefix (`room-seat-`). */
  prefixes: Set<string>;
  attrs: Set<string>;
  classes: Set<string>;
}

export const emptyKeys = (): Keys => ({ testids: new Set(), prefixes: new Set(), attrs: new Set(), classes: new Set() });
export const keyCount = (k: Keys): number => k.testids.size + k.prefixes.size + k.attrs.size + k.classes.size;

export function keysOf(repo: Repo, file: string): Keys {
  const raw = repo.read(file);
  return raw === null ? emptyKeys() : file.endsWith('.css') ? cssKeys(raw) : tsxKeys(raw);
}

/** The classes and `data-*` attributes a stylesheet's selectors name. */
export function cssKeys(css: string): Keys {
  const k = emptyKeys();
  const selectors = stripCssComments(css).replace(/\{[^{}]*\}/g, '{}');
  for (const m of selectors.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) k.classes.add(m[1]);
  for (const m of selectors.matchAll(/\[(data-[\w-]+)/g)) k.attrs.add(m[1]);
  return k;
}

/** data-testid="x", data-testid={'x'}, data-testid={`x-${…}`}, a `testId="x"` prop handed down, and `data-*=`. */
export function tsxKeys(src: string): Keys {
  const k = emptyKeys();
  for (const m of src.matchAll(/(?:data-testid|testId)\s*=\s*\{?\s*(['"`])([^'"`]*)\1/g)) {
    const dollar = m[2].indexOf('${');
    if (dollar < 0 && m[2].length >= 2) k.testids.add(m[2]);
    else if (dollar >= 3) k.prefixes.add(m[2].slice(0, dollar));
  }
  for (const m of src.matchAll(/\b(data-[a-z][\w-]*)\s*=/g)) if (m[1] !== 'data-testid') k.attrs.add(m[1]);
  return k;
}

export function merge(into: Keys, from: Keys): void {
  for (const t of from.testids) into.testids.add(t);
  for (const t of from.prefixes) into.prefixes.add(t);
  for (const t of from.attrs) into.attrs.add(t);
  for (const t of from.classes) into.classes.add(t);
}

export interface Reached {
  /** Rendered by what the diff touched itself. */
  direct: Keys;
  /** Rendered only by what uses it. */
  reached: Keys;
  via: string[];
  typesOnly: boolean;
}

/**
 * What a stylesheet change can move: the classes and attributes of the rules it
 * edits (direct), and the ids rendered within `RADIUS` lines of each component
 * line that uses one of those classes (reached). With no diff, every rule counts.
 */
export const RADIUS = 12;
export function cssChangeKeys(repo: Repo, file: string, patch: string | undefined): Reached {
  const css = repo.read(file) ?? '';
  const direct = patch ? cssKeys(changedSelectors(css, changedLines(patch, css)).map((s) => `${s}{}`).join('\n')) : cssKeys(css);
  const reached = emptyKeys();
  const via: string[] = [];
  if (direct.classes.size === 0) return { direct, reached, via, typesOnly: false };
  const uses = [...direct.classes].map((c) => new RegExp(`['"\`][^'"\`\n]*(?<![\\w-])${escape(c)}(?![\\w-])`));
  // The site, each game's UI and the platform's UI packages: a package's sheet is drawn by its own components.
  for (const f of [...repo.list('apps/ui'), ...gamesIn(repo, 'games').flatMap((g) => repo.list(`games/${g}/ui`)), ...repo.list('packages')]) {
    if (!f.endsWith('.tsx')) continue;
    const lines = (repo.read(f) ?? '').split('\n');
    const hits = lines.flatMap((l, i) => (uses.some((u) => u.test(l)) ? [i] : []));
    if (!hits.length) continue;
    via.push(f);
    for (const i of hits) merge(reached, tsxKeys(lines.slice(Math.max(0, i - RADIUS), i + RADIUS + 1).join('\n')));
  }
  return { direct, reached, via, typesOnly: false };
}

/* ── what a spec touches ──────────────────────────────────────────────── */

/**
 * The parts of the text a spec effectively runs: its own source (by path), then
 * the e2e helper declarations it reaches, transitively (`<file>#<name>`). A
 * helper file imported by nearly every spec (`play/board.ts`) only counts for
 * the functions a spec calls, not for every test id the file happens to mention.
 */
function specParts(repo: Repo, spec: string): string[] {
  const parts = [spec];
  const seen = new Set<string>();
  const todo = [spec];
  while (todo.length) {
    for (const id of namedFrom(repo, todo.pop()!)) {
      if (seen.has(id)) continue;
      seen.add(id);
      parts.push(id);
      todo.push(id);
    }
  }
  return parts;
}

/** A file's top-level declarations, by name: a name declared twice is both its texts. */
const declsByName = memo((repo, file): Map<string, string> => {
  const out = new Map<string, string>();
  for (const d of declarations(repo.read(file) ?? '')) out.set(d.name, (out.has(d.name) ? `${out.get(d.name)}\n` : '') + d.text);
  return out;
});

/** A part's text (`specParts`). */
function partText(repo: Repo, id: string): string {
  const cut = id.lastIndexOf('#');
  return cut < 0 ? (repo.read(id) ?? '') : declsByName(repo, id.slice(0, cut)).get(id.slice(cut + 1))!;
}

/**
 * The declarations a part names, in its own file and then the e2e helpers that
 * file imports: asked once per part, not once per spec reaching it.
 */
const namedFrom = memo((repo, from): string[] => {
  const file = from.includes('#') ? from.slice(0, from.lastIndexOf('#')) : from;
  const words = new Set(partText(repo, from).match(/[A-Za-z_$][\w$]*/g) ?? []);
  return [file, ...importsOf(repo, file).filter((f) => f.startsWith('e2e/'))].flatMap((scope) => [...declsByName(repo, scope).keys()].filter((name) => words.has(name)).map((name) => `${scope}#${name}`));
});

/** What `touched` reads off a spec's text whatever the keys, so a spec is scanned once and not once per key. */
export interface SpecScan {
  /** Its parts' texts, joined by line. */
  text: string;
  /**
   * Each part's maximal runs of word characters and dashes, and the `.name`s a selector can open with
   * (`touched`'s class rule): the text's are theirs, since neither crosses a line.
   */
  parts: { words: Set<string>; classes: Set<string> }[];
  /** A selector's `[data-testid^="live-button"]` names every id it is a prefix of. */
  prefixSelectors: string[];
}

/** A selector's `.name`, never a file name's extension: what may stand before the dot. */
const CLASS_OPEN = `(?<=^|[\\s'"\`>,(+~:])\\.`;

/** Once per part: a helper is part of most specs. */
const partKeys = memo((repo, id): SpecScan['parts'][number] => {
  const text = partText(repo, id);
  return { words: new Set(text.match(/[\w-]+/g)), classes: new Set([...text.matchAll(new RegExp(`${CLASS_OPEN}([\\w-]+)`, 'g'))].map((m) => m[1])) };
});

export function scanSpec(repo: Repo, spec: string): SpecScan {
  const parts = specParts(repo, spec);
  const text = parts.map((id) => partText(repo, id)).join('\n');
  return { text, parts: parts.map((id) => partKeys(repo, id)), prefixSelectors: [...text.matchAll(/data-testid[\^*]=\\?["']([^"'\\]+)/g)].map((m) => m[1]) };
}

/** Each pattern `touched` builds, compiled once: the same key is tried against every spec. */
const patterns = new Map<string, RegExp>();
const pattern = (source: string): RegExp => {
  let re = patterns.get(source);
  if (re === undefined) patterns.set(source, (re = new RegExp(source)));
  return re;
};

/** A key of word characters and dashes only (every class and attribute is): it stands alone exactly where it is one of a part's `words`. */
const WORD = /^[\w-]+$/;

/** Which of `keys` a spec touches, as printable names; empty if none. */
export function touched({ text, parts, prefixSelectors }: SpecScan, keys: Keys): string[] {
  const alone = (key: string): boolean => (WORD.test(key) ? parts.some((p) => p.words.has(key)) : pattern(`(?<![\\w-])${escape(key)}(?![\\w-])`).test(text));
  const hits: string[] = [];
  for (const id of keys.testids) if (alone(id) || prefixSelectors.some((p) => id.startsWith(p))) hits.push(`testid ${id}`);
  for (const p of keys.prefixes) if (text.includes(p)) hits.push(`testid ${p}*`);
  for (const a of keys.attrs) if (alone(a)) hits.push(`attr ${a}`);
  for (const c of keys.classes) if (WORD.test(c) ? parts.some((p) => p.classes.has(c)) : pattern(`${CLASS_OPEN}${escape(c)}(?![\\w-])`).test(text)) hits.push(`class .${c}`);
  return hits;
}
