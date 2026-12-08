// Turns one platform package's workspace manifest into the one the registry gets:
//
//   node scripts/publish/manifest.ts packages/<name>
//
// CI only (.github/workflows/publish-kernel.yml), in the runner's checkout, never committed back,
// the same contract as the version, which is CI's too.
//
// In the workspace a package is @hadoku/<name>, exports src/ (Node strips the types inside
// cardtable's own server; Vite serves the UI's), takes @wolffm/* through npmjs aliases because
// cardtable installs without a GitHub token, and takes its platform siblings as `workspace:*`.
// On GitHub Packages it is @wolffm/<name> like every fleet package, exports the dist/ that
// `build.ts` made, and names every `@wolffm/*` dependency, a sibling or another fleet package, as a
// caret range (`rangeFor`). A sibling's version is the one this run gives it (they publish
// together, in PUBLISHED's order). A sibling this run staged is not on GitHub Packages yet (the
// workflow publishes there only after npmjs), so its version comes from the run itself:
// `$PUBLISH_VERSIONS/<name>`, which the sibling's leg wrote; any other sibling, from the registry.
// hadoku-actions/publish-npmjs renames it back to @hadoku/* for npmjs and turns its @wolffm/*
// dependencies into aliases again.
//
// A floor moves only when the code may need more (the fleet CI standard, 2026-12-08). While the
// package's own files are the ones npmjs's newest was built from (its `gitHead`), that newest's
// range stands, so a dependency bump or a sibling's republish leaves the manifest as it was and
// publish-gate can read it as equal. Exact pins did the opposite: every run moved them, so every
// consumer bumped for every kernel package, and a consumer that also depends on a sibling got a
// second copy of it.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

import { caretHolds, newestManifest } from './published.ts';

/**
 * Every package this repo publishes, a package after everything it depends on: each run publishes
 * them in this order, so a sibling's version is on the registry before a dependent asks for it.
 * The workflow's matrix lists the same names in the same order (a test holds the two together).
 */
export const PUBLISHED = ['platform-wire', 'host-wire', 'room-ask', 'service-kernel', 'ui-shell', 'game-server', 'game-ui'] as const;

type Deps = Record<string, string>;
type Target = string | { types: string; import: string };
export interface Manifest {
	name: string;
	private?: boolean;
	exports: Record<string, Target>;
	dependencies?: Deps;
	peerDependencies?: Deps;
	devDependencies?: Deps;
	[field: string]: unknown;
}

/** The published name of a workspace package this repo publishes, or null for any other. */
export function publishedName(workspaceName: string): string | null {
	const m = /^@hadoku\/(.+)$/.exec(workspaceName);
	return m !== null && (PUBLISHED as readonly string[]).includes(m[1]!) ? `@wolffm/${m[1]}` : null;
}

/** `./src/<p>.ts` → its dist pair. A wildcard source maps to a wildcard pair. */
function distPair(stem: string): { types: string; import: string } {
	return { types: `./dist/${stem}.d.ts`, import: `./dist/${stem}.js` };
}

/**
 * The published exports. Three workspace shapes:
 *   `"./x": "./src/x.ts"`  → `"./x": { types, import }` from dist;
 *   `"./*": "./src/*.ts"`  → the same, as a pattern (`@wolffm/game-server/room/lobby`);
 *   `"./*": "./src/*"`     → the specifier carries its extension (`@wolffm/game-ui/http.ts`), so
 *                            `./*.ts` and `./*.tsx` map to dist's JavaScript and `./*.css` to the
 *                            copied stylesheet: the same specifier works in and out of the workspace.
 */
export function publishedExports(name: string, exports: Record<string, Target>): Record<string, Target> {
	const out: Record<string, Target> = {};
	for (const [sub, target] of Object.entries(exports)) {
		if (typeof target !== 'string') throw new Error(`${name}: export ${sub} is not a source path`);
		// `.tsx` too, not only `.ts` (wave s3 §G.5: game-ui's extensionless `./front/RoomFront` and
		// its siblings are React components) — `build.ts` compiles either extension to the same
		// `dist/<stem>.js` + `.d.ts` pair, so one dist shape serves both.
		const ts = /^\.\/src\/(.+)\.tsx?$/.exec(target);
		if (ts !== null) {
			out[sub] = distPair(ts[1]!);
			continue;
		}
		if (sub === './*' && target === './src/*') {
			out['./*.ts'] = distPair('*');
			out['./*.tsx'] = distPair('*');
			out['./*.css'] = './dist/*.css';
			continue;
		}
		throw new Error(`${name}: export ${sub} is not ./src/<path>.ts`);
	}
	return out;
}

/** What npmjs's newest version of a package declared, and whether the package's code is still what it was built from. */
export interface Newest {
	/** By dependency name, as npmjs serves them: a `@wolffm/*` one is `npm:@hadoku/<name>@<range>`. */
	ranges: Deps;
	/** Nothing under the package's directory but its package.json changed since the newest's gitHead. */
	sameCode: boolean;
}

/**
 * The range a `@wolffm/*` dependency the code was built against at `version` is published with:
 * npmjs's newest's range while the code is unchanged and that range still admits `version`, else
 * `^version`. The package.json is left out of "unchanged" on purpose: a bump rewrites only its
 * dependency versions, and a sibling is `workspace:*` there, so neither says the code needs more.
 */
export function rangeFor(dep: string, version: string, newest: Newest | undefined): string {
	const before = newest?.sameCode === true ? newest.ranges[dep]?.replace(/^npm:@hadoku\/[^@]+@/, '') : undefined;
	return before !== undefined && caretHolds(before, version) ? before : `^${version}`;
}

/**
 * @param versionOf the version this run published a sibling at (`@wolffm/<name>` → `x.y.z`)
 * @param newest npmjs's newest version of this package (none: every floor is this run's version)
 */
export function publishManifest(src: Manifest, versionOf: (published: string) => string, newest?: Newest): Manifest {
	const name = publishedName(src.name);
	if (name === null) throw new Error(`${src.name} is not a package this repo publishes`);
	const pkg: Manifest = structuredClone(src);
	pkg.name = name;
	delete pkg.private;
	// A consumer installs none of them, and a workspace: one names a package no registry has.
	delete pkg.devDependencies;
	pkg.exports = publishedExports(name, src.exports);
	pkg.files = ['dist', 'LICENSE'];

	for (const field of ['dependencies', 'peerDependencies'] as const) {
		const deps = pkg[field];
		if (deps === undefined) continue;
		const out: Deps = {};
		for (const [dep, spec] of Object.entries(deps)) {
			// A sibling: under its published name, a caret on the version this run gave it.
			if (spec.startsWith('workspace:')) {
				const sibling = publishedName(dep);
				if (sibling === null) throw new Error(`${name}: ${field} ${dep} is a workspace package this repo does not publish`);
				out[sibling] = rangeFor(sibling, versionOf(sibling), newest);
				continue;
			}
			// `npm:@hadoku/<x>@<v>` → a caret on `<v>` under the @wolffm name the key already has, so
			// a consumer on a newer patch of the same minor shares one copy. A range stays as written.
			const m = /^npm:@hadoku\/([^@]+)@(.+)$/.exec(spec);
			if (m !== null) {
				if (`@wolffm/${m[1]}` !== dep) throw new Error(`${name}: ${dep} aliases @hadoku/${m[1]}`);
				out[dep] = /^\d/.test(m[2]!) ? rangeFor(dep, m[2]!, newest) : m[2]!;
				continue;
			}
			// An exact peer (`react: 19.2.8`, the workspace's own pin) as a floor within its major:
			// a consumer on any 19.x satisfies it, rather than every app pinning our patch.
			out[dep] = field === 'peerDependencies' && /^\d+\.\d+\.\d+$/.test(spec) ? `^${spec}` : spec;
		}
		pkg[field] = out;
	}

	pkg.repository = {
		type: 'git',
		url: 'https://github.com/WolffM/hadoku-cardtable.git',
		directory: `packages/${basename(name)}`,
	};
	pkg.publishConfig = { registry: 'https://npm.pkg.github.com', access: 'public' };
	return pkg;
}

/**
 * The version a sibling has in this run: the one its own leg staged (`<dir>/<name>`), else the
 * registry's newest (a sibling this run left alone).
 */
export function siblingVersion(stagedDir: string | undefined, published: string, registry: (published: string) => string): string {
	if (stagedDir !== undefined && stagedDir !== '') {
		const file = join(stagedDir, basename(published));
		if (existsSync(file)) {
			const v = readFileSync(file, 'utf8').trim();
			if (!/^\d+\.\d+\.\d+/.test(v)) throw new Error(`${file}: '${v}' is not a version`);
			return v;
		}
	}
	return registry(published);
}

/**
 * Is everything under `dir` but its package.json what it was at `commit`? The runner's checkout is
 * one commit deep, so the commit is fetched first. A commit that cannot be fetched or compared reads
 * as changed: every floor then moves to this run's versions, which is never wrong, only a publish
 * the gate cannot skip.
 */
function sameCodeSince(commit: string, dir: string): boolean {
	const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	if (git('cat-file', '-e', `${commit}^{commit}`).status !== 0) {
		const fetched = git('fetch', '--no-tags', '--depth=1', 'origin', commit);
		if (fetched.status !== 0) {
			console.log(`::warning::${dir}: could not fetch npmjs's newest's commit ${commit}, so every floor moves to this run's versions: ${fetched.stderr.trim()}`);
			return false;
		}
	}
	const diff = git('diff', '--quiet', commit, 'HEAD', '--', dir, `:(exclude)${dir}/package.json`);
	if (diff.status === 0 || diff.status === 1) return diff.status === 0;
	console.log(`::warning::${dir}: git diff against ${commit} failed, so every floor moves to this run's versions: ${diff.stderr.trim()}`);
	return false;
}

/** The newest version the registry has of `published`. A sibling this run has not published yet fails. */
function registryVersion(published: string): string {
	try {
		return execFileSync('npm', ['view', published, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
	} catch (err) {
		throw new Error(`${published} is not on the registry yet; publish it first (PUBLISHED's order)`, { cause: err });
	}
}

if (import.meta.main) {
	const dir = process.argv[2];
	if (dir === undefined) {
		console.error('usage: node scripts/publish/manifest.ts packages/<name>');
		process.exit(2);
	}
	const file = join(resolve(dir), 'package.json');
	const last = newestManifest(`@hadoku/${basename(resolve(dir))}`);
	const newest = last === null ? undefined : { ranges: last.ranges, sameCode: last.gitHead !== null && sameCodeSince(last.gitHead, relative(process.cwd(), resolve(dir))) };
	const pkg = publishManifest(JSON.parse(readFileSync(file, 'utf8')) as Manifest, (sibling) => siblingVersion(process.env.PUBLISH_VERSIONS, sibling, registryVersion), newest);
	writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
	const fleet = Object.entries({ ...pkg.dependencies, ...pkg.peerDependencies }).filter(([d]) => d.startsWith('@wolffm/'));
	const since = newest === undefined ? 'npmjs has no newest' : newest.sameCode ? `code unchanged since ${last!.gitHead}` : 'code changed since npmjs\'s newest';
	console.log(`${basename(dir)}: manifest is ${pkg.name}, ${Object.keys(pkg.exports).length} exports from dist/; ${since}${fleet.length > 0 ? `; ${fleet.map(([d, r]) => `${d}@${r}`).join(' ')}` : ''}`);
}
