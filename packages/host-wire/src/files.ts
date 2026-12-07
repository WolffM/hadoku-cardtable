/**
 * File and process helpers that both sides of the wire use: the coordinator packs and hashes
 * artifacts, the agent checks and unpacks them, and both keep small state files on disk. Node
 * builtins only, like `wire.ts`: the agent bundles this for node 22.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';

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
 * stalled disk it holds everything else that loop does, for nothing such a reader could use.
 */
export function writeFileAtomicSync(file: string, text: string, opts: { durable?: boolean } = {}): void {
	const tmp = `${file}.tmp-${process.pid}-${(tempWrites += 1)}`;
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
