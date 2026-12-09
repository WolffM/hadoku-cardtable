/**
 * Whether a Forge build is configured: a jar that exists and a `res/` that holds `cardsfolder`. The one
 * test `jvmHostConfig`, `streamedEngineConfig` and the e2e harness's `forgeAvailability` make, so a
 * missing Forge reads the same wherever it is found. Each path is the first of its env names that is
 * set (a runtime's own variable, then the pool's); a reason names them all, joined by `/`.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type ForgePresence = { ok: true; jar: string; res: string } | { ok: false; reason: string };

const firstSet = (env: NodeJS.ProcessEnv, names: readonly string[]): string => names.map((name) => env[name]).find((value) => value !== undefined) ?? '';

export function forgePresence(env: NodeJS.ProcessEnv = process.env, jarNames = ['CARDTABLE_FORGE_JAR'], resNames = ['CARDTABLE_FORGE_RES']): ForgePresence {
	const [jar, res] = [firstSet(env, jarNames), firstSet(env, resNames)];
	const [jarName, resName] = [jarNames.join('/'), resNames.join('/')];
	if (jar === '') return { ok: false, reason: `${jarName} is not set` };
	if (!existsSync(jar)) return { ok: false, reason: `${jarName} does not exist: ${jar}` };
	if (res === '') return { ok: false, reason: `${resName} is not set` };
	if (!existsSync(join(res, 'cardsfolder'))) return { ok: false, reason: `${resName} has no cardsfolder: ${res}` };
	return { ok: true, jar, res };
}
