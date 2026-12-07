/**
 * Writing a file atomically: a temp file beside the target (this process's own, never shared with
 * another write), synced, then renamed over it — a reader, or a restart after a crash mid-write,
 * sees the old file or the new one, never half of either. A write that fails removes its temp file
 * and throws.
 */

import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface WriteOptions {
	/** `false` skips the sync before the rename: for a write that need only survive a process exit, which keeps the page cache. Default: synced. */
	durable?: boolean;
}

export interface JsonWriteOptions extends WriteOptions {
	/** One line, no indent: a file only code reads. Default: two-space indent. */
	compact?: boolean;
}

const tempOf = (target: string): string => `${target}.${process.pid}.${randomUUID()}.tmp`;
const jsonOf = (data: unknown, opts: JsonWriteOptions): string => (opts.compact === true ? JSON.stringify(data) : JSON.stringify(data, null, 2));

export async function atomicWriteFile(target: string, text: string, opts: WriteOptions = {}): Promise<void> {
	await mkdir(dirname(target), { recursive: true });
	const tmp = tempOf(target);
	try {
		const handle = await open(tmp, 'w');
		try {
			await handle.writeFile(text);
			if (opts.durable !== false) await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(tmp, target);
	} catch (err) {
		await rm(tmp, { force: true });
		throw err;
	}
}

export function atomicWriteJson(target: string, data: unknown, opts: JsonWriteOptions = {}): Promise<void> {
	return atomicWriteFile(target, jsonOf(data, opts), opts);
}

/** {@link atomicWriteFile} for a caller that cannot wait: blocks until the file is in place. */
export function atomicWriteFileSync(target: string, text: string, opts: WriteOptions = {}): void {
	mkdirSync(dirname(target), { recursive: true });
	const tmp = tempOf(target);
	try {
		const fd = openSync(tmp, 'w');
		try {
			writeFileSync(fd, text);
			if (opts.durable !== false) fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(tmp, target);
	} catch (err) {
		rmSync(tmp, { force: true });
		throw err;
	}
}

/** {@link atomicWriteJson} for a caller that cannot wait: blocks until the file is in place. */
export function atomicWriteJsonSync(target: string, data: unknown, opts: JsonWriteOptions = {}): void {
	atomicWriteFileSync(target, jsonOf(data, opts), opts);
}
