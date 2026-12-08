// npmjs's newest version of a package, which the publish checks and the published manifest compare a
// build against. npmjs, not GitHub Packages: it is the registry the fleet installs from, and it needs
// no token.
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { join } from 'node:path';

const NPMJS = 'https://registry.npmjs.org';

export type Exec = (file: string, args: readonly string[], options: ExecFileSyncOptionsWithStringEncoding) => string;

const npm = (exec: Exec, ...args: string[]): string => exec('npm', [...args, `--registry=${NPMJS}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** `npm view name ...fields` on npmjs, or null when npmjs has no such package. Any other failure throws. */
function view(exec: Exec, name: string, ...fields: string[]): string | null {
	try {
		return npm(exec, 'view', name, ...fields);
	} catch (err) {
		if (/E404|404 Not Found/.test(String((err as { stderr?: unknown }).stderr ?? ''))) return null;
		throw err;
	}
}

/** npmjs's newest `name`, packed into `into`: its version, the tarball and the paths in it; null when npmjs has none. */
export function packPublished(name: string, into: string, exec: Exec = execFileSync): { version: string; tarball: string; files: string[] } | null {
	const viewed = view(exec, name, 'version');
	if (viewed === null) return null;
	const version = viewed.trim();
	const [packed] = JSON.parse(npm(exec, 'pack', `${name}@${version}`, '--pack-destination', into, '--json')) as { filename: string; files: { path: string }[] }[];
	return { version, tarball: join(into, packed!.filename), files: packed!.files.map((f) => f.path) };
}

/**
 * npmjs's newest `name`: the commit it was packed from (npm stamps `gitHead`; null when it did not)
 * and the range it declared for each dependency and peer, as npmjs serves them (a `@wolffm/*` one
 * as its `npm:@hadoku/<name>@<range>` alias); null when npmjs has none.
 */
export function newestManifest(name: string, exec: Exec = execFileSync): { gitHead: string | null; ranges: Record<string, string> } | null {
	// `name` too: given several fields, npm prints the object of those the version has, but just the
	// value when it has only one (host-wire has no dependencies), and every version has a name.
	const viewed = view(exec, name, 'name', 'gitHead', 'dependencies', 'peerDependencies', '--json');
	if (viewed === null) return null;
	const parsed = JSON.parse(viewed) as string | { gitHead?: string; dependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
	const m = typeof parsed === 'string' ? {} : parsed;
	return { gitHead: m.gitHead ?? null, ranges: { ...m.dependencies, ...m.peerDependencies } };
}

/** Does `next` over `prev` move the digit a caret holds still (the minor pre-1.0, else the major)? */
export function isBreakingBump(prev: string, next: string): boolean {
	const [pM, pm] = prev.split('.').map(Number) as [number, number];
	const [nM, nm] = next.split('.').map(Number) as [number, number];
	if (nM !== pM) return nM > pM;
	return pM === 0 && nm > pm;
}

/** Does the caret range `range` (`^x.y.z`) admit `version`? Anything but a plain caret range does not. */
export function caretHolds(range: string, version: string): boolean {
	const floor = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
	const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
	if (floor === null || v === null) return false;
	const [f, n] = [floor.slice(1).map(Number), v.slice(1).map(Number)];
	const below = f[0]! !== n[0]! ? n[0]! < f[0]! : f[1]! !== n[1]! ? n[1]! < f[1]! : n[2]! < f[2]!;
	return !below && !isBreakingBump(range.slice(1), version);
}
