// npmjs's newest version of a package, which both publish checks compare a build against. npmjs, not
// GitHub Packages: it is the registry the fleet installs from, and it needs no token.
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { join } from 'node:path';

const NPMJS = 'https://registry.npmjs.org';

export type Exec = (file: string, args: readonly string[], options: ExecFileSyncOptionsWithStringEncoding) => string;

/** npmjs's newest `name`, packed into `into`: its version, the tarball and the paths in it; null when npmjs has none. */
export function packPublished(name: string, into: string, exec: Exec = execFileSync): { version: string; tarball: string; files: string[] } | null {
	const npm = (...args: string[]): string => exec('npm', [...args, `--registry=${NPMJS}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	let version: string;
	try {
		version = npm('view', name, 'version').trim();
	} catch (err) {
		if (/E404|404 Not Found/.test(String((err as { stderr?: unknown }).stderr ?? ''))) return null;
		throw err;
	}
	const [packed] = JSON.parse(npm('pack', `${name}@${version}`, '--pack-destination', into, '--json')) as { filename: string; files: { path: string }[] }[];
	return { version, tarball: join(into, packed!.filename), files: packed!.files.map((f) => f.path) };
}
