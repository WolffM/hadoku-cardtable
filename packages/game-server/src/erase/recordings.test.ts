/**
 * The recordings erase answers from an index of each file's end line: an erase reads only
 * the files that changed since the last one, and the recordings that name the person.
 */
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reads = vi.hoisted(() => ({ files: [] as string[] }));
vi.mock('../play/recording/writer.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../play/recording/writer.ts')>();
	return {
		...actual,
		eachLine: (path: string, onLine: (line: string) => void) => {
			reads.files.push(path);
			return actual.eachLine(path, onLine);
		},
	};
});

const { personOf, mergedAccountsOf } = await import('./index.ts');
const { INDEX_FILE, recordingsStep } = await import('./recordings.ts');

const gz = (lines: unknown[]): Buffer => gzipSync(Buffer.from(lines.map((l) => JSON.stringify(l)).join('\n') + '\n'));
const match = (dir: string, id: string, users: string[]): string => {
	const path = join(dir, `${id}.public.jsonl.gz`);
	writeFileSync(path, gz([{ t: 'header', players: users.map((u) => `name-${u}`) }, { t: 'end', seats: users.map((userId, seat) => ({ seat, userId })) }]));
	return path;
};

describe('the recordings erase index', () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'erase-index-'));
		reads.files.length = 0;
	});

	it('reads each file once: a warm index unzips nothing for a person no recording names', async () => {
		for (let i = 0; i < 20; i++) match(dir, `m-${String(i).padStart(12, '0')}`, ['uid-bob', 'uid-carol']);
		const step = recordingsStep(dir);
		expect(await step.warm()).toEqual({ files: 20, unzipped: 20 });
		expect(reads.files).toHaveLength(20);
		reads.files.length = 0;
		expect(await step.erase(personOf('uid-nobody'))).toBe(0);
		expect(await step.merge(mergedAccountsOf('uid-nobody', 'uid-kept'))).toBe(0);
		expect(reads.files).toEqual([]);
	});

	it('reads a file again once it changes, by a rewrite in place or a rename over it', async () => {
		const inPlace = match(dir, 'm-000000000001', ['uid-bob']);
		const renamed = match(dir, 'm-000000000002', ['uid-bob']);
		const step = recordingsStep(dir);
		await step.warm();
		reads.files.length = 0;

		match(dir, 'm-000000000001', ['uid-alice', 'uid-bob']);
		const other = match(dir, 'm-000000000099', ['uid-alice']);
		renameSync(other, renamed);
		expect(await step.erase(personOf('uid-alice'))).toBe(2);
		expect(reads.files.sort()).toEqual([inPlace, renamed].sort());
		// The erase's own rewrites are changes too: read again, and naming no one now.
		expect(await step.erase(personOf('uid-alice'))).toBe(0);
	});

	it('forgets a file that has gone, and finds one that has come', async () => {
		const gone = match(dir, 'm-000000000001', ['uid-alice']);
		const step = recordingsStep(dir);
		await step.warm();
		rmSync(gone);
		expect(await step.erase(personOf('uid-alice'))).toBe(0);
		match(dir, 'm-000000000002', ['uid-alice']);
		expect(await step.erase(personOf('uid-alice'))).toBe(1);
	});

	it('finds the end line, not a later line that only carries an end-shaped value', async () => {
		const path = join(dir, 'm-000000000001.public.jsonl.gz');
		writeFileSync(path, gz([{ t: 'header', players: ['Alice'] }, { t: 'end', seats: [{ seat: 0, userId: 'uid-alice' }] }, { t: 'note', inner: { t: 'end', seats: [] } }]));
		expect(await recordingsStep(dir).erase(personOf('uid-alice'))).toBe(1);
	});

	it('a file it cannot read fails the erase, and every erase after it, until the file is readable', async () => {
		const path = join(dir, 'm-000000000001.public.jsonl.gz');
		writeFileSync(path, Buffer.from('not gzip'));
		const step = recordingsStep(dir);
		await expect(step.erase(personOf('uid-alice'))).rejects.toThrow();
		await expect(step.erase(personOf('uid-alice'))).rejects.toThrow();
		match(dir, 'm-000000000001', ['uid-alice']);
		expect(await step.erase(personOf('uid-alice'))).toBe(1);
	});
});

describe('the recordings erase index on disk', () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'erase-index-saved-'));
		reads.files.length = 0;
	});
	const saved = (): string => readFileSync(join(dir, INDEX_FILE), 'utf8');

	it('a restart unzips nothing: a new step answers from the index the last one saved (#341)', async () => {
		for (let i = 0; i < 20; i++) match(dir, `m-${String(i).padStart(12, '0')}`, ['uid-bob', 'uid-carol']);
		match(dir, 'm-000000000099', ['uid-alice', 'uid-bob']);
		expect(await recordingsStep(dir).warm()).toEqual({ files: 21, unzipped: 21 });
		reads.files.length = 0;

		const restarted = recordingsStep(dir);
		expect(await restarted.warm()).toEqual({ files: 21, unzipped: 0 });
		expect(reads.files).toEqual([]);
		// The index finds the one recording naming her without unzipping anything.
		expect(await restarted.erase(personOf('uid-alice'))).toBe(1);
		expect(reads.files).toEqual([]);
	});

	it('a restart unzips the files that changed, came or went while it was down, and only those', async () => {
		match(dir, 'm-000000000001', ['uid-bob']);
		const gone = match(dir, 'm-000000000002', ['uid-bob']);
		match(dir, 'm-000000000003', ['uid-bob']);
		await recordingsStep(dir).warm();
		reads.files.length = 0;

		const changed = match(dir, 'm-000000000001', ['uid-alice']);
		rmSync(gone);
		const came = match(dir, 'm-000000000004', ['uid-alice']);
		const restarted = recordingsStep(dir);
		expect(await restarted.warm()).toEqual({ files: 3, unzipped: 2 });
		expect(reads.files.sort()).toEqual([changed, came].sort());
		expect(await restarted.erase(personOf('uid-alice'))).toBe(2);
	});

	it('an erased userId is gone from the saved index when the erase answers, and so is a merged-away one', async () => {
		match(dir, 'm-000000000001', ['uid-alice', 'uid-bob']);
		match(dir, 'm-000000000002', ['uid-dave', 'uid-bob']);
		const step = recordingsStep(dir);
		await step.warm();
		expect(saved()).toContain('uid-alice');
		expect(saved()).toContain('uid-dave');

		expect(await step.erase(personOf('uid-alice'))).toBe(1);
		expect(saved()).not.toContain('uid-alice');
		expect(await step.merge(mergedAccountsOf('uid-dave', 'uid-erin'))).toBe(1);
		expect(saved()).not.toContain('uid-dave');
		// The next erase reads the rewritten files again, and the index names who they name now.
		await step.warm();
		expect(saved()).toContain('uid-erin');
		expect(saved()).toContain('uid-bob');
	});

	it('an up-to-date index answers in a few turns of the event loop, not one per file, so a busy boot cannot stretch it', async () => {
		const files = 1000;
		for (let i = 0; i < files; i++) match(dir, `m-${String(i).padStart(12, '0')}`, ['uid-bob']);
		await recordingsStep(dir).warm();
		// A boot's other warm-ups run in chunks of sync work between turns: each turn the index waits is one more chunk ahead of it.
		let turns = 0;
		let stop = false;
		const competitor = (): void => {
			if (stop) return;
			turns++;
			const from = performance.now();
			while (performance.now() - from < 1);
			setImmediate(competitor);
		};
		setImmediate(competitor);
		expect(await recordingsStep(dir).warm()).toEqual({ files, unzipped: 0 });
		stop = true;
		// Its few reads (the saved index, the listing) take a turn or so each; a turn per file is thousands.
		expect(turns).toBeLessThan(files / 10);
	});

	it('a saved index it cannot parse is an empty one: the archive is read again and the file replaced', async () => {
		match(dir, 'm-000000000001', ['uid-alice']);
		writeFileSync(join(dir, INDEX_FILE), '{"v":1,"files":[');
		const step = recordingsStep(dir);
		expect(await step.warm()).toEqual({ files: 1, unzipped: 1 });
		expect(JSON.parse(saved())).toMatchObject({ v: 1 });
		writeFileSync(join(dir, INDEX_FILE), JSON.stringify({ v: 0, files: [['m-000000000001.public.jsonl.gz', 'stale', ['uid-nobody']]] }));
		expect(await recordingsStep(dir).warm()).toEqual({ files: 1, unzipped: 1 });
		expect(saved()).not.toContain('uid-nobody');
	});
});
