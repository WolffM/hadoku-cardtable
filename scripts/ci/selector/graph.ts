/**
 * What the selector reads of the repository: its files and main's lands (`Repo`), the import graph
 * (`importsOf`, `resolveImport`, `specImports`), and which lines, rules and top-level declarations a
 * diff touches (`changedLines`, `changedSelectors`, `declarations`, `touchedNames`). Every path is
 * repo-relative, read under a `Repo`'s root.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

import { exportOf, hadokuSubpath } from '../../layers/exports.ts';

/** A declaration longer than this (a class holding a whole module) names no narrower part of the file than the file does. */
const DECL_MAX_LINES = 300;

/** How far back the history signal reads (first-parent commits). */
const HISTORY = 2000;

/**
 * Seconds between two first-parent commits' committer times that part two lands. `land.sh`
 * cherry-picks a wave's commits and commits its hooks' rows within seconds of one another, then
 * holds its lock through the checks before it pushes, so the next land is minutes away. Against
 * GitHub's own record of main's pushes over 2,000 commits, half a minute parts 1,974 of 1,999
 * neighbours as the pushes did: it cuts five pushes in two (a slow hook
 * commit, commits made by hand minutes apart) and joins twenty to the push before (a bot's
 * dependency bump a land then rebased over, two release-note commits a few seconds apart).
 */
const LAND_GAP = 30;

/* ── the repository, read once ────────────────────────────────────────── */

export class Repo {
  readonly root: string;
  private cache = new Map<string, string | null>();

  constructor(root: string) {
    this.root = root;
  }

  read(path: string): string | null {
    if (!this.cache.has(path)) {
      const abs = join(this.root, path);
      this.cache.set(path, existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, 'utf8') : null);
    }
    return this.cache.get(path) ?? null;
  }

  /** Every file under `dir` (repo-relative), recursively, skipping node_modules and dot dirs. */
  list(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string): void => {
      const abs = join(this.root, d);
      if (!existsSync(abs)) return;
      for (const e of readdirSync(abs, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'dist') continue;
        const p = d ? `${d}/${e.name}` : e.name;
        if (e.isDirectory()) walk(p);
        else out.push(p);
      }
    };
    walk(dir);
    return out.sort();
  }

  /** The revision history is read from; a replay of an old range reads it at that range's head. */
  protected rev = 'HEAD';
  private landCache: Land[] | null = null;

  /** `git` in this checkout, or null where there is none (a tree without `.git`, an unknown sha). */
  protected git(args: string[]): string | null {
    try {
      return execFileSync('git', ['-C', this.root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  }

  /**
   * Main's lands, newest first: first-parent history cut wherever two commits'
   * committer times are `LAND_GAP` apart. A shallow clone has one commit of
   * history and so, honestly, no lands. Each commit names its files as they are
   * called today: a moved file keeps the lands it had under its old path.
   */
  lands(): Land[] {
    if (this.landCache) return this.landCache;
    const log = this.git(['log', '--first-parent', '-M', '--name-status', '--format=%x00%H %ct', '-n', String(HISTORY), this.rev]);
    const { lands, pathAt } = landsFromLog(log ?? '');
    this.landCache = lands;
    this.pathAt = pathAt;
    return lands;
  }
  private pathAt = new Map<string, string>();

  /** The declarations or rules commit `sha` edited in `file` (named as today), by name (`touchedNames`). */
  touchedAt(sha: string, file: string): string[] {
    this.lands();
    const then = this.pathAt.get(`${sha}:${file}`) ?? file;
    const show = this.git(['show', '--format=', '-U0', '--no-renames', sha, '--', then]);
    const src = this.git(['show', `${sha}:${then}`]);
    const at = show?.indexOf('\n@@') ?? -1;
    return src === null || at < 0 ? [] : touchedNames(file, src, show!.slice(at + 1));
  }
}

/**
 * `git log --first-parent -M --name-status --format=%x00%H %ct`, newest first, as lands: each commit's
 * files under the names they carry today, following every rename back, and (`pathAt`, keyed
 * `<sha>:<today's name>`) the name a file had in a commit where that differs.
 */
export function landsFromLog(log: string): { lands: Land[]; pathAt: Map<string, string> } {
  const lands: Land[] = [];
  const pathAt = new Map<string, string>();
  /** An older name to the name it has today. */
  const today = new Map<string, string>();
  const now = (p: string): string => today.get(p) ?? p;
  let cur: Land = { commits: [] };
  let newer = Infinity;
  for (const chunk of log.split('\0').slice(1)) {
    const [head, ...lines] = chunk.split('\n').filter(Boolean);
    const sha = head.slice(0, 40);
    const time = Number(head.slice(41));
    const files: string[] = [];
    const renames: [string, string][] = [];
    for (const line of lines) {
      const [status, a, b] = line.split('\t');
      // In this commit the file is `b` for a rename (or copy), else `a`.
      const there = /^[RC]/.test(status) ? b : a;
      const name = now(there);
      files.push(name);
      if (name !== there) pathAt.set(`${sha}:${name}`, there);
      if (status.startsWith('R')) renames.push([a, name]);
    }
    // Older commits call the file by its name before this one.
    for (const [from, to] of renames) today.set(from, to);
    if (newer - time >= LAND_GAP && cur.commits.length) {
      lands.push(cur);
      cur = { commits: [] };
    }
    cur.commits.push({ sha, files });
    newer = time;
  }
  if (cur.commits.length) lands.push(cur);
  return { lands, pathAt };
}

export interface Land {
  commits: { sha: string; files: string[] }[];
}

/** The top-level declarations (TS) or rule selectors (CSS) a diff of `src` touches. */
export function touchedNames(file: string, src: string, patch: string): string[] {
  const lines = changedLines(patch, src);
  if (file.endsWith('.css')) return [...new Set(changedSelectors(src, lines).map((s) => s.replace(/\s+/g, ' ')))];
  if (!/\.tsx?$/.test(file)) return [];
  const decls = declarations(src).filter((d) => d.end - d.start < DECL_MAX_LINES);
  return [...new Set(decls.filter((d) => lines.some((l) => l >= d.start && l <= d.end)).map((d) => d.name))];
}

/* ── imports ──────────────────────────────────────────────────────────── */

const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

/**
 * `derive(repo, key)`, once per repo and key: a repo is read once, so what is parsed from it is parsed
 * once. A select asks the same question of a file for every spec, change and use that reaches it, and
 * asking afresh each time was most of a replay's time.
 */
export function memo<T>(derive: (repo: Repo, key: string) => T): (repo: Repo, key: string) => T {
  const byRepo = new WeakMap<Repo, Map<string, T>>();
  return (repo, key) => {
    let known = byRepo.get(repo);
    if (known === undefined) byRepo.set(repo, (known = new Map()));
    if (!known.has(key)) known.set(key, derive(repo, key));
    return known.get(key)!;
  };
}

/** The repo paths `file` imports: by relative specifier, or a workspace package by its name (npm modules are not followed). */
export const importsOf = memo((repo, file): string[] =>
  [...(repo.read(file) ?? '').matchAll(IMPORT)].flatMap((m) => resolveImport(repo, file, m[1] ?? m[2] ?? m[3]) || []),
);

/** The games under `dir` (`games`). */
export const gamesIn = memo((repo, dir): string[] => [...new Set(repo.list(dir).map((f) => f.slice(dir.length + 1).split('/')[0]))]);

/**
 * Where workspace package `@hadoku/<name>` lives: `packages/<name>`, a game's `games/<game>/packages/<name>`,
 * or a game's server or UI, `games/<game>/{server,ui}`, whose directory is not its name (`@hadoku/magic-server`,
 * `@hadoku/magic-ui`).
 */
const packageDir = memo((repo, name): string | null => {
  const games = gamesIn(repo, 'games');
  return (
    ['packages', ...games.map((g) => `games/${g}/packages`)].map((d) => `${d}/${name}`).find((d) => repo.read(`${d}/package.json`) !== null) ??
    games
      .flatMap((g) => [`games/${g}/server`, `games/${g}/ui`])
      .find((d) => {
        const manifest = repo.read(`${d}/package.json`);
        return manifest !== null && (JSON.parse(manifest) as { name?: string }).name === `@hadoku/${name}`;
      }) ??
    null
  );
});

/** The repo path a specifier in `from` names (`./x.js` may be `x.ts`; `@hadoku/deck/library` is what that package exports as `./library`), or null. */
export function resolveImport(repo: Repo, from: string, spec: string): string | null {
  const pkg = hadokuSubpath(spec);
  if (pkg) {
    const dir = packageDir(repo, pkg.pkg);
    const manifest = dir === null ? null : repo.read(`${dir}/package.json`);
    const exported = manifest === null ? undefined : exportOf((JSON.parse(manifest) as { exports?: Record<string, string> }).exports, pkg.key);
    return exported === undefined ? null : normalize(join(dir!, exported));
  }
  if (!spec.startsWith('.')) return null;
  const base = normalize(join(dirname(from), spec));
  const stem = base.replace(/\.(js|ts|tsx|jsx)$/, '');
  return [base, `${stem}.ts`, `${stem}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((c) => repo.read(c) !== null) ?? null;
}

/**
 * Each module under apps/, packages/ or games/ a Forge spec imports, at any depth,
 * through e2e helpers and the modules themselves: module → spec → the first
 * file the spec imported on the way (the helper that leads there, or the
 * module itself).
 */
export function specImports(repo: Repo, specs: string[]): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const s of specs) {
    const from = `e2e/${s}`;
    const via = new Map<string, string>([[from, from]]);
    const queue = [from];
    for (let f = queue.shift(); f !== undefined; f = queue.shift()) {
      for (const dep of importsOf(repo, f)) {
        if (via.has(dep)) continue;
        via.set(dep, f === from ? dep : via.get(f)!);
        queue.push(dep);
      }
    }
    for (const [m, first] of via) {
      if (!/^(apps|packages|games)\//.test(m)) continue;
      if (!out.has(m)) out.set(m, new Map());
      out.get(m)!.set(s, first);
    }
  }
  return out;
}

/* ── what a diff touches ──────────────────────────────────────────────── */

export const stripCssComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));

interface Hunk {
  /** The new-side line the hunk claims to start at. */
  start: number;
  /** Its new-side text: context and added lines, in order. */
  block: string[];
  /** Offsets into `block` of the lines it touches: added lines, and where a deletion sat. */
  touched: number[];
}

function hunks(patch: string): Hunk[] {
  const out: Hunk[] = [];
  let h: Hunk | null = null;
  for (const line of patch.split('\n')) {
    const head = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (head) out.push((h = { start: Number(head[1]), block: [], touched: [] }));
    else if (!h || line.startsWith('\\')) continue;
    else if (line.startsWith('-')) h.touched.push(h.block.length);
    else {
      if (line.startsWith('+')) h.touched.push(h.block.length);
      h.block.push(line.slice(1));
    }
  }
  return out;
}

/** The 1-based line in `lines` where `block` occurs nearest to `near`, or null. */
function find(lines: string[], block: string[], near: number): number | null {
  if (block.length === 0) return null;
  let best: number | null = null;
  for (let i = 0; i + block.length <= lines.length; i++) {
    if (!block.every((b, j) => lines[i + j] === b)) continue;
    if (best === null || Math.abs(i + 1 - near) < Math.abs(best - near)) best = i + 1;
  }
  return best;
}

/**
 * New-side line numbers a unified diff touches: added lines, and where a deletion sat.
 *
 * With `src`, each hunk is read where its text sits in `src` rather than where
 * the diff says: a diff is only exact against its own post-image, and the file
 * the selector reads may be a later one (a fixture replayed on today's tree, an
 * edit above it since). A hunk whose text is gone keeps the diff's numbers.
 */
export function changedLines(patch: string, src?: string): number[] {
  const lines = src?.split('\n');
  const out = new Set<number>();
  for (const h of hunks(patch)) {
    for (const at of anchor(h, lines).values()) out.add(at);
  }
  return [...out];
}

/** Too little text to find by itself: a run of added lines shorter than this is placed by its neighbours. */
const ANCHOR_MIN = 16;

/**
 * Where each of a hunk's touched offsets sits in `lines`: the whole hunk where
 * its text still is; else each run of added lines where that run still is (the
 * context around it may have been edited since), and a touch no run places
 * moved with the nearest run that was placed; else where the diff says.
 */
function anchor(h: Hunk, lines: string[] | undefined): Map<number, number> {
  const out = new Map<number, number>();
  const place = (delta: number): void => h.touched.forEach((t) => out.set(t, h.start + t + delta));
  if (!lines || h.block.every((b, j) => lines[h.start - 1 + j] === b)) return (place(0), out);
  const whole = find(lines, h.block, h.start);
  if (whole !== null) return (place(whole - h.start), out);
  const deltas: { at: number; delta: number }[] = [];
  const added = new Set(h.touched.filter((t) => t < h.block.length));
  for (let i = 0; i < h.block.length; ) {
    if (!added.has(i)) {
      i++;
      continue;
    }
    let j = i;
    while (added.has(j)) j++;
    const run = h.block.slice(i, j);
    const found = run.join('').trim().length >= ANCHOR_MIN ? find(lines, run, h.start + i) : null;
    if (found !== null) deltas.push({ at: i, delta: found - (h.start + i) });
    i = j;
  }
  if (!deltas.length) return (place(0), out);
  for (const t of h.touched) {
    const near = deltas.reduce((a, b) => (Math.abs(b.at - t) < Math.abs(a.at - t) ? b : a));
    out.set(t, h.start + t + near.delta);
  }
  return out;
}

/** The selector of every rule in a stylesheet whose body holds one of `lines`. */
export function changedSelectors(css: string, lines: number[]): string[] {
  const src = stripCssComments(css);
  const out: string[] = [];
  const open: { selector: string; start: number }[] = [];
  let line = 1;
  let since = '';
  let sinceLine = 1;
  for (const ch of src) {
    if (ch === '{') {
      open.push({ selector: since.trim(), start: sinceLine });
      since = '';
    } else if (ch === '}') {
      const r = open.pop();
      if (r && lines.some((l) => l >= r.start && l <= line)) out.push(r.selector);
      since = '';
    } else if (ch === ';') since = '';
    else {
      if (!since.trim() && ch.trim()) sinceLine = line;
      since += ch;
    }
    if (ch === '\n') line++;
  }
  return out;
}

export interface Decl {
  name: string;
  /** 1-based, inclusive. */
  start: number;
  end: number;
  text: string;
  isDefault: boolean;
  /** An `interface` or `type`: erased at build, so it changes nothing a browser runs. */
  isType: boolean;
}

const DECL = /^(?:export\s+)?(default\s+)?(?:declare\s+)?(?:async\s+)?(function\*?|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;

/** A module's top-level declarations, each running to the line before the next one. */
export function declarations(src: string): Decl[] {
  const lines = src.split('\n');
  const out: Decl[] = [];
  lines.forEach((line, i) => {
    const m = DECL.exec(line);
    if (!m) return;
    if (out.length) out[out.length - 1].end = i;
    out.push({ name: m[3], start: i + 1, end: lines.length, text: '', isDefault: Boolean(m[1]), isType: m[2] === 'interface' || m[2] === 'type' });
  });
  for (const d of out) d.text = lines.slice(d.start - 1, d.end).join('\n');
  return out;
}
