/**
 * Writing a file atomically: a temp file beside the target (this process's own, never shared with
 * another write), synced, then renamed over it — a reader, or a restart after a crash mid-write,
 * sees the old file or the new one, never half of either.
 */

import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, open, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface JsonWriteOptions {
	/** One line, no indent: a file only code reads. Default: two-space indent. */
	compact?: boolean;
}

const tempOf = (target: string): string => `${target}.${process.pid}.${randomUUID()}.tmp`;
const jsonOf = (data: unknown, opts: JsonWriteOptions): string => (opts.compact === true ? JSON.stringify(data) : JSON.stringify(data, null, 2));

export async function atomicWriteFile(target: string, text: string): Promise<void> {
	await mkdir(dirname(target), { recursive: true });
	const tmp = tempOf(target);
	const handle = await open(tmp, 'w');
	try {
		await handle.writeFile(text);
		await handle.sync();
	} finally {
		await handle.close();
	}
	await rename(tmp, target);
}

export function atomicWriteJson(target: string, data: unknown, opts: JsonWriteOptions = {}): Promise<void> {
	return atomicWriteFile(target, jsonOf(data, opts));
}

/** {@link atomicWriteJson} for a caller that cannot wait: blocks until the file is in place. */
export function atomicWriteJsonSync(target: string, data: unknown, opts: JsonWriteOptions = {}): void {
	mkdirSync(dirname(target), { recursive: true });
	const tmp = tempOf(target);
	const fd = openSync(tmp, 'w');
	try {
		writeFileSync(fd, jsonOf(data, opts));
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(tmp, target);
}
