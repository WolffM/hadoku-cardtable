/**
 * File and process helpers that both sides of the wire use: the coordinator packs and hashes
 * artifacts, the agent checks and unpacks them, and both keep small state files on disk. Node
 * builtins only, like `wire.ts`: the agent bundles this for node 22.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';

/** How much of a failed command's stderr its error keeps: the end, where the reason is. */
export const STDERR_TAIL = 2000;

/** sha256 hex of a file, streamed: a JDK tarball is too big to hold in a claw's slice. */
export async function hashFile(file: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
	return hash.digest('hex');
}

/** A command, off the event loop, its stdout ignored; rejects with the last `STDERR_TAIL` characters of its stderr. */
export function run(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'ignore', 'pipe'] });
		let stderr = '';
		child.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString()).slice(-STDERR_TAIL)));
		child.on('error', (err) => reject(new Error(`${cmd}: ${err.message}`)));
		child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args[0] ?? ''}: ${stderr.trim() || `exit ${String(code)}`}`))));
	});
}

/** Numbers each write's temporary file, so no two writes from this module share one. */
let tempWrites = 0;
const tempOf = (file: string): string => `${file}.tmp-${process.pid}-${(tempWrites += 1)}`;

/**
 * Write `file` whole or not at all: into a temporary file beside it named for this write,
 * flushed to disk, then renamed over it. `writeFileSync` in place truncates first, so a full disk
 * left a match's `jvm.json` empty and the match un-re-attachable; here a failed write leaves the
 * old file as it was, removes the temporary one, and throws.
 *
 * `durable: false` skips the flush, and is for a record whose every reader dies with the machine:
 * one that names running processes (a JVM's `jvm.json`, its `launch.json`) is read only to take
 * them back, and a process exit, which keeps the page cache, is the only crash it has to survive.
 * The rename is atomic either way. The flush is an `fsyncSync` on the caller's event loop: on a
 * stalled disk it holds everything else that loop does, for nothing such a reader could use. Even
 * unflushed, the create and the rename are journal work that can wait on a commit; a record a busy
 * loop writes often goes through {@link OffLoopRecords}.
 */
export function writeFileAtomicSync(file: string, text: string, opts: { durable?: boolean } = {}): void {
	const tmp = tempOf(file);
	try {
		const fd = openSync(tmp, 'w');
		try {
			writeFileSync(fd, text);
			if (opts.durable !== false) fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(tmp, file);
	} catch (err) {
		rmSync(tmp, { force: true });
		throw err;
	}
}

/**
 * {@link writeFileAtomicSync} off the event loop: the open, the write, the flush and the rename run
 * on libuv's thread pool, and the loop goes on serving while the disk takes its time. On a claw whose
 * disk CI saturates, one small write waits for the ext4 journal commit that carries CI's data,
 * seconds at a time: the flush always, and the create and the rename whenever the journal blocks
 * they touch are in that commit. Flushed unless `durable: false`, as the sync form. Resolves once
 * the file is in place.
 */
export async function writeFileAtomic(file: string, text: string, opts: { durable?: boolean } = {}): Promise<void> {
	const tmp = tempOf(file);
	try {
		const handle = await open(tmp, 'w');
		try {
			await handle.writeFile(text);
			if (opts.durable !== false) await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(tmp, file);
	} catch (err) {
		await rm(tmp, { force: true });
		throw err;
	}
}

/**
 * Small records a busy event loop keeps on disk, written off it ({@link writeFileAtomic}, not
 * flushed): for a record whose every reader dies with the machine, like `durable: false`'s, and that
 * only ever says its newest value (a clock, an offset). `write` returns at once. A file written again
 * before its last write is in place gets only the newest text, and one file's writes land in order.
 * A write that fails goes to `failed`; the next write of that file tries again.
 */
export class OffLoopRecords {
	private readonly newest = new Map<string, string>();
	private readonly writing = new Map<string, Promise<void>>();
	private readonly failed: (file: string, err: Error) => void;

	constructor(failed: (file: string, err: Error) => void) {
		this.failed = failed;
	}

	write(file: string, text: string): void {
		this.newest.set(file, text);
		if (!this.writing.has(file)) this.writing.set(file, this.drain(file));
	}

	/** Every write asked for so far is in place (or has failed): for a graceful stop. */
	async settled(): Promise<void> {
		while (this.writing.size > 0) await Promise.all(this.writing.values());
	}

	private async drain(file: string): Promise<void> {
		for (let text = this.newest.get(file); text !== undefined; text = this.newest.get(file)) {
			this.newest.delete(file);
			try {
				await writeFileAtomic(file, text, { durable: false });
			} catch (err) {
				this.failed(file, err as Error);
			}
		}
		this.writing.delete(file);
	}
}
