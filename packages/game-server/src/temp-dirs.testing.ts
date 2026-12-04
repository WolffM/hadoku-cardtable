import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll } from 'vitest';

/**
 * A test's maker of scratch directories: each call makes a fresh one under the system temp
 * dir, named `<prefix>` plus mkdtemp's six characters. Called at a file's top level or inside a
 * describe, it registers one `afterAll` in that scope that removes every directory it made.
 * Vitest runs after-hooks in reverse order, so a hook the file registers below this call (one
 * that closes the servers using a directory) runs before the directories go.
 */
export function tempDirs(prefix: string): () => Promise<string> {
	const dirs: string[] = [];
	afterAll(async () => {
		for (const dir of dirs) await rm(dir, { recursive: true, force: true });
	});
	return async () => {
		const dir = await mkdtemp(join(tmpdir(), prefix));
		dirs.push(dir);
		return dir;
	};
}
