/**
 * The version a build of this tree carries. Nothing commits a version: no land bumps a
 * package.json, and the per-package `version` fields are inert.
 *
 *   node scripts/release/print-build-version.ts    # cardtable's: prints e.g. v0.45.0+1a2b3c4d5
 *
 * `<envPrefix>_VERSION` (cardtable: `CARDTABLE_VERSION`), when set, is used as it stands, so a CI
 * job or a deploy can name the build. Otherwise it is the newest release whose notes are in the
 * tree (`<releases.dir>/vX.Y.Z.md`; cardtable: `docs/releases/`),
 * plus the commit: a released sha builds as that release (release.yml refuses a sha without its
 * notes), and PPE, which runs main past it, says which release it builds on and exactly which
 * commit. The commit is what tells a stale tab from a regression; the release is what a person
 * reads. Cardtable's apps/ui/build-defines.ts embeds it as `__HADOKU_UI_VERSION__`; its
 * apps/server build writes it to `dist/version.txt` for the recordings' `server` field.
 *
 * It reads those two fields from devkit.config.json itself, as plain JSON, so the UI build that
 * imports it never loads the schema (config.ts). The release files' ordering is the kernel's
 * (`lifecycle/release-files.ts`), the one the release announce reads the notes by.
 *
 * Throws when it cannot read the commit: a build that cannot say what it is fails rather than
 * shipping a label that lies. Nothing runs at import.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { newestReleaseFile } from '../../../service-kernel/src/lifecycle/release-files.ts';

/** The two fields a build version needs, from `<repoRoot>/devkit.config.json`. */
export function versionSource(repoRoot: string): { releasesDir: string; versionEnv: string } {
	const file = join(repoRoot, 'devkit.config.json');
	const c = JSON.parse(readFileSync(file, 'utf8')) as { envPrefix?: unknown; releases?: { dir?: unknown } };
	if (typeof c.envPrefix !== 'string' || typeof c.releases?.dir !== 'string') {
		throw new Error(`build-version: ${file} needs "envPrefix" and "releases.dir" (node packages/devkit/src/config.ts check says what else is wrong)`);
	}
	return { releasesDir: join(repoRoot, c.releases.dir), versionEnv: `${c.envPrefix}_VERSION` };
}

export function buildVersion(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string {
	const { releasesDir, versionEnv } = versionSource(repoRoot);
	const named = env[versionEnv]?.trim();
	if (named) return named;
	const release = newestReleaseFile(readdirSync(releasesDir))?.slice(0, -'.md'.length) ?? 'v0.0.0';
	const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short=9', 'HEAD'], { encoding: 'utf8' }).trim();
	return `${release}+${sha}`;
}
