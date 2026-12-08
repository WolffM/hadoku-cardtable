// Does this green commit carry anything to publish?
//
//   node scripts/publish/decide.ts
//
// CI only (.github/workflows/publish-kernel.yml's `decide`), in a checkout of the commit CI passed.
// The workflow runs when CI finishes green on main (the fleet CI standard: publish from green CI),
// and `workflow_run` has no path filter, so this is the filter: a run publishes when, for any
// package, something under packages/<name>/, scripts/publish/ or the workflow itself changed since
// the commit npmjs's newest version of it was packed from (its `gitHead`).
//
// A package.json change that only moves `@wolffm/*` versions is not a reason. That is what a
// dependency bump commits, and with its `paths` filter this workflow republished all seven packages
// on 18 of cardtable's 20 bump commits in a week, each publish bumping every consumer, whose own
// publishes bumped cardtable back. The manifest keeps the newest's floors while the code is unchanged
// (manifest.ts), so such a bump has nothing to ship.
//
// Writes `publish=true|false` to $GITHUB_OUTPUT and prints why.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

import { PUBLISHED } from './manifest.ts';
import { newestManifest } from './published.ts';

/** Paths outside packages/<name>/ whose change republishes every package. */
const EVERY_PACKAGE = ['scripts/publish/', '.github/workflows/publish-kernel.yml'];

/** Is `file` one whose change can change what `name` publishes? */
export function relevant(name: string, file: string): boolean {
	return file.startsWith(`packages/${name}/`) || EVERY_PACKAGE.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));
}

/** A `@wolffm/*` dependency line as a bump writes it: `"@wolffm/x": "npm:@hadoku/x@1.2.3",`. */
const BUMP_LINE = /^\s*"@wolffm\/[^"]+": "npm:@hadoku\/[^"@]+@[^"]+",?\s*$/;

/** Does a `git diff --unified=0` of a package.json change nothing but `@wolffm/*` dependency versions? */
export function versionsOnly(diff: string): boolean {
	const changed = diff.split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l));
	return changed.length > 0 && changed.every((l) => BUMP_LINE.test(l.slice(1)));
}

/**
 * The files that make `name` publish, of those changed since its newest's commit. `diffOf` gives a
 * file's `git diff --unified=0`, read only for the package's own package.json.
 */
export function reasons(name: string, changed: readonly string[], diffOf: (file: string) => string): string[] {
	const own = `packages/${name}/package.json`;
	return changed.filter((f) => relevant(name, f) && !(f === own && versionsOnly(diffOf(f))));
}

const git = (...args: string[]): { status: number | null; stdout: string; stderr: string } =>
	spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Why `name` publishes from HEAD, or [] when it has nothing new. Anything that cannot be read publishes. */
function why(name: string): string[] {
	const newest = newestManifest(`@hadoku/${name}`);
	if (newest === null) return ['npmjs has no version of it yet'];
	if (newest.gitHead === null) return ["npmjs's newest names no commit"];
	const commit = newest.gitHead;
	if (git('cat-file', '-e', `${commit}^{commit}`).status !== 0) {
		const fetched = git('fetch', '--no-tags', '--depth=1', 'origin', commit);
		if (fetched.status !== 0) return [`its newest's commit ${commit} cannot be fetched: ${fetched.stderr.trim()}`];
	}
	const names = git('diff', '--name-only', commit, 'HEAD');
	if (names.status !== 0) return [`git diff against ${commit} failed: ${names.stderr.trim()}`];
	const changed = names.stdout.split('\n').filter(Boolean);
	return reasons(name, changed, (file) => git('diff', '--unified=0', commit, 'HEAD', '--', file).stdout).map((f) => `${f} changed since ${commit.slice(0, 9)}`);
}

if (import.meta.main) {
	let publish = false;
	for (const name of PUBLISHED) {
		const r = why(name);
		console.log(r.length === 0 ? `${name}: nothing new since npmjs's newest` : `${name}: ${r.slice(0, 5).join('; ')}${r.length > 5 ? `; and ${r.length - 5} more` : ''}`);
		publish ||= r.length > 0;
	}
	console.log(publish ? 'publish: yes' : 'publish: no, nothing any package ships changed');
	if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `publish=${publish}\n`);
}
