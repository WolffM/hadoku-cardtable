import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { OffLoopRecords, STDERR_TAIL, hashFile, run, sha256Hex, writeFileAtomic, writeFileAtomicSync } from './wire.js';

// Counted, not replaced: every write below still goes to disk. Each temporary file opened is named in
// `temps.opened`, and while `temps.full` is set it is a full disk: a link to /dev/full, where every write fails with ENOSPC.
const fsyncs = vi.hoisted(() => ({ count: 0 }));
const temps = vi.hoisted(() => ({ opened: [] as string[], full: false }));
vi.mock('node:fs', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs')>();
	return {
		...fs,
		fsyncSync: (fd: number) => {
			fsyncs.count += 1;
			fs.fsyncSync(fd);
		},
		openSync: (path: string, flags: string) => {
			temps.opened.push(path);
			if (temps.full) fs.symlinkSync('/dev/full', path);
			return fs.openSync(path, flags);
		},
	};
});

const dirs: string[] = [];
const scratch = (): string => {
	const d = mkdtempSync(join(tmpdir(), 'host-wire-files-'));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	temps.opened = [];
	temps.full = false;
});

describe('hashFile', () => {
	it('is the sha256 of the whole file, read in many chunks', async () => {
		const file = join(scratch(), 'blob');
		const bytes = randomBytes(1 << 20);
		writeFileSync(file, bytes);
		await expect(hashFile(file)).resolves.toBe(sha256Hex(bytes));
	});

	it('rejects for a file that is not there', async () => {
		await expect(hashFile(join(scratch(), 'missing'))).rejects.toThrow(/ENOENT/);
	});
});

describe('run', () => {
	it('resolves when the command exits 0', async () => {
		await expect(run(process.execPath, ['-e', 'process.exit(0)'])).resolves.toBeUndefined();
	});

	it('rejects with only the last part of a long stderr', async () => {
		const noisy = `process.stderr.write('x'.repeat(${STDERR_TAIL * 3}) + 'END'); process.exit(3)`;
		const err = (await run(process.execPath, ['-e', noisy]).catch((e: unknown) => e)) as Error;
		expect(err.message).toMatch(new RegExp(`^${process.execPath} -e: x{${STDERR_TAIL - 3}}END$`));
	});

	it('says the exit code when stderr is empty, and why a command could not start', async () => {
		await expect(run(process.execPath, ['-e', 'process.exit(4)'])).rejects.toThrow(/: exit 4$/);
		await expect(run(join(scratch(), 'no-such-command'), [])).rejects.toThrow(/ENOENT/);
	});
});

describe('writeFileAtomicSync', () => {
	it('replaces the file whole and leaves nothing beside it', () => {
		const dir = scratch();
		const file = join(dir, 'jvm.json');
		writeFileSync(file, 'old');
		writeFileAtomicSync(file, 'new');
		expect(readFileSync(file, 'utf8')).toBe('new');
		expect(readdirSync(dir)).toEqual(['jvm.json']);
	});

	it('flushes the file before the rename, unless it is told the file need not outlive the machine', () => {
		const file = join(scratch(), 'jvm.json');
		fsyncs.count = 0;
		writeFileAtomicSync(file, 'durable');
		expect(fsyncs.count).toBe(1);
		writeFileAtomicSync(file, 'not flushed', { durable: false });
		expect(fsyncs.count).toBe(1);
		expect(readFileSync(file, 'utf8')).toBe('not flushed');
		expect(readdirSync(join(file, '..'))).toEqual(['jvm.json']);
	});

	it('a write that fails (a full disk) leaves the old file as it was, and no temporary file', () => {
		const dir = scratch();
		const file = join(dir, 'jvm.json');
		writeFileSync(file, 'old');
		temps.full = true;
		expect(() => writeFileAtomicSync(file, 'new')).toThrow(/ENOSPC/);
		expect(readFileSync(file, 'utf8')).toBe('old');
		expect(readdirSync(dir)).toEqual(['jvm.json']);
	});

	it('names its temporary file per write, so two writes in one process never share one', () => {
		const file = join(scratch(), 'jvm.json');
		writeFileAtomicSync(file, 'one');
		writeFileAtomicSync(file, 'two');
		expect(temps.opened).toHaveLength(2);
		expect(new Set(temps.opened).size).toBe(2);
		for (const tmp of temps.opened) expect(tmp.startsWith(`${file}.tmp-${process.pid}-`)).toBe(true);
	});
});

describe('writeFileAtomic', () => {
	it('flushes the file off the event loop before the rename, and leaves nothing beside it', async () => {
		const dir = scratch();
		const file = join(dir, 'artifacts.json');
		writeFileSync(file, 'old');
		const probe = await open(file, 'r');
		const handles = Object.getPrototypeOf(probe) as { sync(): Promise<void> };
		await probe.close();
		const seenAtSync: string[] = [];
		const sync = vi.spyOn(handles, 'sync').mockImplementation(async () => void seenAtSync.push(readFileSync(file, 'utf8')));
		fsyncs.count = 0;
		try {
			await writeFileAtomic(file, 'new');
		} finally {
			sync.mockRestore();
		}
		expect(seenAtSync).toEqual(['old']);
		expect(fsyncs.count).toBe(0);
		expect(readFileSync(file, 'utf8')).toBe('new');
		expect(readdirSync(dir)).toEqual(['artifacts.json']);
	});

	it('skips the flush when told the file need not outlive the machine', async () => {
		const file = join(scratch(), 'jvm.json');
		const probe = await open(file, 'w');
		const handles = Object.getPrototypeOf(probe) as { sync(): Promise<void> };
		await probe.close();
		const sync = vi.spyOn(handles, 'sync');
		try {
			await writeFileAtomic(file, 'not flushed', { durable: false });
			expect(sync).not.toHaveBeenCalled();
		} finally {
			sync.mockRestore();
		}
		expect(readFileSync(file, 'utf8')).toBe('not flushed');
	});

	it('a write that cannot be put in place rejects, and leaves no temporary file', async () => {
		const dir = scratch();
		const file = join(dir, 'artifacts.json');
		mkdirSync(join(file, 'in-the-way'), { recursive: true });
		await expect(writeFileAtomic(file, 'new')).rejects.toThrow(/EISDIR|ENOTEMPTY|EEXIST/);
		expect(readdirSync(dir)).toEqual(['artifacts.json']);
	});
});

describe('OffLoopRecords', () => {
	it('returns at once, and puts each file in place with only its newest text', async () => {
		const dir = scratch();
		const failed: string[] = [];
		const records = new OffLoopRecords((file) => failed.push(file));
		const [a, b] = [join(dir, 'coordinator-heard'), join(dir, 'jvm.json')];
		const probe = await open(join(dir, 'probe'), 'w');
		const handles = Object.getPrototypeOf(probe) as { writeFile(text: string): Promise<void> };
		await probe.close();
		rmSync(join(dir, 'probe'));
		const written = vi.spyOn(handles, 'writeFile');
		try {
			records.write(a, '1');
			records.write(b, 'acked 10');
			records.write(a, '2');
			records.write(a, '3');
			expect(existsSync(a)).toBe(false);
			await records.settled();
			// The first write of `a` was under way; of the two after it, only the newest was written.
			expect(written.mock.calls.map(([text]) => String(text)).sort()).toEqual(['1', '3', 'acked 10']);
		} finally {
			written.mockRestore();
		}
		expect(readFileSync(a, 'utf8')).toBe('3');
		expect(readFileSync(b, 'utf8')).toBe('acked 10');
		// Nothing through the loop's own open.
		expect(temps.opened).toEqual([]);
		expect(readdirSync(dir).sort()).toEqual(['coordinator-heard', 'jvm.json']);
		expect(failed).toEqual([]);
	});

	it('names a write that failed, and the next write of that file tries again', async () => {
		const dir = scratch();
		const failed: string[] = [];
		const records = new OffLoopRecords((file, err) => failed.push(`${file}: ${err.message.split(':')[0]}`));
		const file = join(dir, 'gone', 'exit.json');
		records.write(file, 'lost');
		await records.settled();
		expect(failed).toEqual([`${file}: ENOENT`]);
		mkdirSync(join(dir, 'gone'));
		records.write(file, 'kept');
		await records.settled();
		expect(readFileSync(file, 'utf8')).toBe('kept');
		expect(failed).toHaveLength(1);
	});
});
