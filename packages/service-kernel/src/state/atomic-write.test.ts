import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { atomicWriteFile, atomicWriteFileSync, atomicWriteJson, atomicWriteJsonSync } from './atomic-write.ts';

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'service-kernel-atomic-write-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('atomicWriteJson', () => {
	it('creates the target directory and writes the JSON, with no temp file left behind', async () => {
		const target = join(root, 'nested', 'dir', 'file.json');
		await atomicWriteJson(target, { a: 1 });
		expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ a: 1 });
		expect(readdirSync(join(root, 'nested', 'dir'))).toEqual(['file.json']);
	});

	it('replaces an existing file in place', async () => {
		const target = join(root, 'file.json');
		await atomicWriteJson(target, { a: 1 });
		await atomicWriteJson(target, { a: 2 });
		expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ a: 2 });
		expect(existsSync(`${target}.tmp`)).toBe(false);
	});

	it('indents by two spaces, or writes one line when compact', async () => {
		const target = join(root, 'file.json');
		await atomicWriteJson(target, { a: [1] });
		expect(readFileSync(target, 'utf8')).toBe('{\n  "a": [\n    1\n  ]\n}');
		await atomicWriteJson(target, { a: [1] }, { compact: true });
		expect(readFileSync(target, 'utf8')).toBe('{"a":[1]}');
	});

	it('never writes over the target itself: a crash mid-write leaves the old file whole', async () => {
		const target = join(root, 'file.json');
		await atomicWriteJson(target, { v: 'old' });
		// A second name for the old file: what a reader holding it open, or a crash before the rename, keeps.
		linkSync(target, join(root, 'old.json'));
		await atomicWriteJson(target, { v: 'new' });
		expect(JSON.parse(readFileSync(join(root, 'old.json'), 'utf8'))).toEqual({ v: 'old' });
		expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ v: 'new' });
	});

	it('two writes to one file at once never share a temp file: both land, the last one wins', async () => {
		const target = join(root, 'file.json');
		await Promise.all([atomicWriteJson(target, { n: 1 }), atomicWriteJson(target, { n: 2 })]);
		expect([{ n: 1 }, { n: 2 }]).toContainEqual(JSON.parse(readFileSync(target, 'utf8')));
		expect(readdirSync(root)).toEqual(['file.json']);
	});
});

describe('atomicWriteFile', () => {
	it('writes the text as given', async () => {
		const target = join(root, 'log', 'lines.jsonl');
		await atomicWriteFile(target, '{"a":1}\n{"a":2}\n');
		expect(readFileSync(target, 'utf8')).toBe('{"a":1}\n{"a":2}\n');
	});
});

describe('atomicWriteJsonSync', () => {
	it('writes the JSON before it returns, into a directory it makes, with no temp file left behind', () => {
		const target = join(root, 'nested', 'file.json');
		atomicWriteJsonSync(target, { a: 1 }, { compact: true });
		expect(readFileSync(target, 'utf8')).toBe('{"a":1}');
		expect(readdirSync(join(root, 'nested'))).toEqual(['file.json']);
	});

	it('never writes over the target itself: a crash mid-write leaves the old file whole', () => {
		const target = join(root, 'file.json');
		atomicWriteJsonSync(target, { v: 'old' });
		linkSync(target, join(root, 'old.json'));
		atomicWriteJsonSync(target, { v: 'new' });
		expect(JSON.parse(readFileSync(join(root, 'old.json'), 'utf8'))).toEqual({ v: 'old' });
		expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ v: 'new' });
	});
});

describe('atomicWriteFileSync', () => {
	it('writes the text before it returns, synced or not', () => {
		const target = join(root, 'snapshot.json');
		atomicWriteFileSync(target, 'synced');
		expect(readFileSync(target, 'utf8')).toBe('synced');
		atomicWriteFileSync(target, 'left in the page cache', { durable: false });
		expect(readFileSync(target, 'utf8')).toBe('left in the page cache');
		expect(readdirSync(root)).toEqual(['snapshot.json']);
	});
});

describe('a write that fails', () => {
	it('throws, and leaves no temp file beside the target', async () => {
		// A directory where the file should land: the write succeeds and the rename over it fails.
		const target = join(root, 'taken');
		mkdirSync(target);
		await expect(atomicWriteFile(target, 'text')).rejects.toThrow(/EISDIR/);
		expect(readdirSync(root)).toEqual(['taken']);
		expect(() => atomicWriteJsonSync(target, { a: 1 })).toThrow(/EISDIR/);
		expect(readdirSync(root)).toEqual(['taken']);
	});
});
