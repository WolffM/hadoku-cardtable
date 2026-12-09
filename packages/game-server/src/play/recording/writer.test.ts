import { gunzipSync, gzipSync } from 'node:zlib';
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { recordingChanged } from './changes.js';
import { createMatchRecordingWriter, earlierEpochs, eachLine, keepEarlierEpoch, readActionsHeader, readLines, readPublicHeader, writeLines } from './writer.js';

let dir: string;

afterEach(() => {
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

function linesOf(path: string): unknown[] {
	const text = gunzipSync(readFileSync(path)).toString('utf8');
	return text
		.split('\n')
		.filter((l) => l !== '')
		.map((l) => JSON.parse(l));
}

describe('createMatchRecordingWriter', () => {
	it('writes a gzipped header, every buffered cmd/env line, and the end line, in order', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const writer = createMatchRecordingWriter({
			dir,
			matchId: 'm-1',
			actionsHeader: { matchId: 'm-1', roomId: 'r-1', server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: { seed: 1 }, game: { pin: 'abc', bridge: 'def' } },
			publicHeader: { matchId: 'm-1', roomId: 'r-1', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null] }, startedAt: '2026-01-01T00:00:00.000Z' },
		});
		writer.actionCmd({ seat: 0, cmd: { t: 'act', seat: 0, frame: { method: 'selectButtonOk' } } });
		writer.actionCmd({ seat: 1, ask: 0, cmd: { t: 'reply', seat: 1, callId: 'c1', result: true } });
		writer.publicEnv({ at: 10, env: { matchId: 'm-1', cursor: { epoch: 'e', seq: 1 }, frame: { kind: 'notify' } } });
		await writer.finish({ endedAt: '2026-01-01T00:10:00.000Z', reason: 'clean' }, { endedAt: '2026-01-01T00:10:00.000Z', winner: 0 });

		const actions = linesOf(join(dir, 'm-1.actions.jsonl.gz'));
		expect(actions).toEqual([
			{ t: 'header', v: 3, matchId: 'm-1', roomId: 'r-1', server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: { seed: 1 }, game: { pin: 'abc', bridge: 'def' } },
			{ t: 'cmd', seat: 0, cmd: { t: 'act', seat: 0, frame: { method: 'selectButtonOk' } } },
			{ t: 'cmd', seat: 1, ask: 0, cmd: { t: 'reply', seat: 1, callId: 'c1', result: true } },
			{ t: 'end', endedAt: '2026-01-01T00:10:00.000Z', reason: 'clean' },
		]);

		const pub = linesOf(join(dir, 'm-1.public.jsonl.gz'));
		expect(pub).toEqual([
			{ t: 'header', v: 3, matchId: 'm-1', roomId: 'r-1', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: { decks: [null, null] }, startedAt: '2026-01-01T00:00:00.000Z' },
			{ t: 'env', at: 10, env: { matchId: 'm-1', cursor: { epoch: 'e', seq: 1 }, frame: { kind: 'notify' } } },
			{ t: 'end', endedAt: '2026-01-01T00:10:00.000Z', winner: 0 },
		]);
	});

	it('writes a header that names its seats and an opaque game blob as v:3, and an end line that names a seat past the second', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const seats = [{ name: 'A', ai: false }, { name: 'B', ai: false }, { name: 'C', ai: true }];
		const writer = createMatchRecordingWriter({
			dir,
			matchId: 'm-v3',
			actionsHeader: { matchId: 'm-v3', roomId: null, server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: {}, game: { pin: null, bridge: 'def' } },
			publicHeader: { matchId: 'm-v3', roomId: null, seats, game: { board: 'hex' }, startedAt: '2026-01-01T00:00:00.000Z' },
		});
		await writer.finish({ endedAt: '2026-01-01T00:01:00.000Z', reason: 'game-over' }, { endedAt: '2026-01-01T00:01:00.000Z', winner: 2 });
		expect(linesOf(join(dir, 'm-v3.public.jsonl.gz'))).toEqual([
			{ t: 'header', v: 3, matchId: 'm-v3', roomId: null, seats, game: { board: 'hex' }, startedAt: '2026-01-01T00:00:00.000Z' },
			{ t: 'end', endedAt: '2026-01-01T00:01:00.000Z', winner: 2 },
		]);
	});

	it("keeps each seat's live ask count on the action log's end line, and only there", async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const writer = createMatchRecordingWriter({
			dir,
			matchId: 'm-asks',
			actionsHeader: { matchId: 'm-asks', roomId: null, server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: {}, game: { pin: null, bridge: 'def' } },
			publicHeader: { matchId: 'm-asks', roomId: null, seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: {}, startedAt: '2026-01-01T00:00:00.000Z' },
		});
		await writer.finish({ endedAt: '2026-01-01T00:01:00.000Z', reason: 'stopped', asks: [3, 1] }, { endedAt: '2026-01-01T00:01:00.000Z', winner: null });
		expect(linesOf(join(dir, 'm-asks.actions.jsonl.gz')).at(-1)).toEqual({ t: 'end', endedAt: '2026-01-01T00:01:00.000Z', reason: 'stopped', asks: [3, 1] });
		expect(linesOf(join(dir, 'm-asks.public.jsonl.gz')).at(-1)).toEqual({ t: 'end', endedAt: '2026-01-01T00:01:00.000Z', winner: null });
	});

	it('writes an empty public stream (header + end only) for a match with no watcher envelopes', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const writer = createMatchRecordingWriter({
			dir,
			matchId: 'm-2',
			actionsHeader: { matchId: 'm-2', roomId: null, server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: {}, game: { pin: null, bridge: 'def' } },
			publicHeader: { matchId: 'm-2', roomId: null, seats: [{ name: 'A', ai: false }, { name: 'B', ai: true }], game: {}, startedAt: '2026-01-01T00:00:00.000Z' },
		});
		await writer.finish({ endedAt: '2026-01-01T00:01:00.000Z', reason: 'stopped' }, { endedAt: '2026-01-01T00:01:00.000Z', winner: null });
		expect(linesOf(join(dir, 'm-2.public.jsonl.gz'))).toHaveLength(2);
	});

	it('logs a write failure instead of throwing, and still resolves', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		// A file where the writer expects a directory it can create a temp file inside.
		const blocked = join(dir, 'blocked');
		writeFileSync(blocked, 'not a directory');
		const errors: Record<string, unknown>[] = [];
		const writer = createMatchRecordingWriter({
			dir: blocked,
			matchId: 'm-3',
			actionsHeader: { matchId: 'm-3', roomId: null, server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: {}, game: { pin: null, bridge: 'def' } },
			publicHeader: { matchId: 'm-3', roomId: null, seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: {}, startedAt: '2026-01-01T00:00:00.000Z' },
			log: (e) => errors.push(e),
		});
		await expect(writer.finish({ endedAt: '2026-01-01T00:01:00.000Z', reason: 'clean' }, { endedAt: '2026-01-01T00:01:00.000Z', winner: null })).resolves.toBeUndefined();
		expect(errors.some((e) => e.evt === 'recording-dir-failed')).toBe(true);
		expect(errors.some((e) => e.evt === 'recording-write-failed')).toBe(true);
		expect(existsSync(join(blocked, 'm-3.actions.jsonl.gz'))).toBe(false);
	});

	it('a line that comes once an earlier epoch is finishing aside is dropped and counted, and the epoch still lands whole', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const logged: Record<string, unknown>[] = [];
		const writer = createMatchRecordingWriter({
			dir,
			matchId: 'm-8',
			actionsHeader: { matchId: 'm-8', roomId: null, server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: {}, game: { pin: null, bridge: 'def' } },
			publicHeader: { matchId: 'm-8', roomId: null, seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: {}, startedAt: '2026-01-01T00:00:00.000Z' },
			log: (e) => logged.push(e),
		});
		writer.actionCmd({ seat: 0, cmd: { n: 1 } });
		const done = writer.finish({ endedAt: '2026-01-01T00:01:00.000Z', reason: 'restored' }, { endedAt: '2026-01-01T00:01:00.000Z', winner: null }, { aside: true });
		// The old copy's last echo, after its finish began (`MatchRegistry.restore` while it is still live).
		writer.actionCmd({ seat: 0, cmd: { n: 2 } });
		await done;
		expect.soft(logged.filter((e) => e.evt === 'recording-write-failed')).toEqual([]);
		expect(existsSync(join(dir, 'm-8-e1.actions.jsonl.gz')), 'the earlier epoch, at -e1').toBe(true);
		expect(linesOf(join(dir, 'm-8-e1.actions.jsonl.gz'))).toMatchObject([{ t: 'header', matchId: 'm-8' }, { t: 'cmd', cmd: { n: 1 } }, { t: 'end', reason: 'restored' }]);
		expect(logged.filter((e) => e.evt === 'recording-late-lines')).toEqual([{ evt: 'recording-late-lines', matchId: 'm-8', which: 'actions', n: 1 }]);
	});

	it('a match restored on a new JVM keeps every earlier epoch beside it: `<id>-e1`, `-e2`, … and the latest under its own id', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const epoch = async (startedAt: string, at: number) => {
			const writer = createMatchRecordingWriter({
				dir,
				matchId: 'm-4',
				actionsHeader: { matchId: 'm-4', roomId: 'r-1', server: '0.0.0', startedAt, spec: {}, game: { pin: null, bridge: 'def' } },
				publicHeader: { matchId: 'm-4', roomId: 'r-1', seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: {}, startedAt },
			});
			writer.publicEnv({ at, env: {} });
			await writer.finish({ endedAt: startedAt, reason: 'stopped' }, { endedAt: startedAt, winner: null });
		};
		await epoch('2026-11-29T20:00:00.000Z', 1);
		await epoch('2026-11-29T20:30:00.000Z', 2);
		await epoch('2026-11-29T20:40:00.000Z', 3);
		const startOf = (path: string) => (linesOf(path)[0] as { startedAt: string }).startedAt;
		expect(startOf(join(dir, 'm-4-e1.public.jsonl.gz'))).toBe('2026-11-29T20:00:00.000Z');
		expect(startOf(join(dir, 'm-4-e2.public.jsonl.gz'))).toBe('2026-11-29T20:30:00.000Z');
		expect(startOf(join(dir, 'm-4.public.jsonl.gz'))).toBe('2026-11-29T20:40:00.000Z');
		expect(startOf(join(dir, 'm-4-e1.actions.jsonl.gz'))).toBe('2026-11-29T20:00:00.000Z');
		expect(startOf(join(dir, 'm-4.actions.jsonl.gz'))).toBe('2026-11-29T20:40:00.000Z');
		expect(earlierEpochs(dir, 'm-4')).toEqual(['m-4-e1', 'm-4-e2']);
		expect(earlierEpochs(dir, 'm-5')).toEqual([]);
	});

	it("answers a match's earlier epochs as they change, from one listing between changes", async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const finish = (aside = false) =>
			createMatchRecordingWriter({
				dir,
				matchId: 'm-6',
				actionsHeader: { matchId: 'm-6', roomId: null, server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: {}, game: { pin: null, bridge: 'def' } },
				publicHeader: { matchId: 'm-6', roomId: null, seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: {}, startedAt: '2026-01-01T00:00:00.000Z' },
			}).finish({ endedAt: '2026-01-01T00:01:00.000Z', reason: 'stopped' }, { endedAt: '2026-01-01T00:01:00.000Z', winner: null }, { aside });
		expect(earlierEpochs(dir, 'm-6')).toEqual([]);
		await finish();
		expect(earlierEpochs(dir, 'm-6')).toEqual([]);
		await finish();
		expect(earlierEpochs(dir, 'm-6'), 'a finish moves the last epoch aside').toEqual(['m-6-e1']);
		await finish(true);
		expect(earlierEpochs(dir, 'm-6'), 'a live epoch finished aside').toEqual(['m-6-e1', 'm-6-e2']);
		keepEarlierEpoch(dir, 'm-6', () => undefined);
		expect(earlierEpochs(dir, 'm-6'), 'a restore of a finished match').toEqual(['m-6-e1', 'm-6-e2', 'm-6-e3']);
		rmSync(join(dir, 'm-6-e2.public.jsonl.gz'));
		expect(earlierEpochs(dir, 'm-6'), 'nobody said: the listing stands').toEqual(['m-6-e1', 'm-6-e2', 'm-6-e3']);
		recordingChanged(dir, 'm-6-e2');
		expect(earlierEpochs(dir, 'm-6'), 'a writer said it changed').toEqual(['m-6-e1', 'm-6-e3']);
	});
});

describe('the gzip JSONL pair', () => {
	it('reads a file written whole, as every recording was before streaming, and one written header-last, alike', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const lines = [{ t: 'header', v: 2 }, { t: 'env', at: 1 }, { t: 'end' }];
		const whole = join(dir, 'whole.public.jsonl.gz');
		writeFileSync(whole, gzipSync(Buffer.from(lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8')));
		const streamed = join(dir, 'streamed.public.jsonl.gz');
		const match = createMatchRecordingWriter({
			dir,
			matchId: 'streamed',
			actionsHeader: { matchId: 'streamed', roomId: null, server: '0.0.0', startedAt: 's', spec: {}, game: { pin: null, bridge: 'def' } },
			publicHeader: { matchId: 'streamed', roomId: null, seats: [{ name: 'A', ai: false }, { name: 'B', ai: false }], game: {}, startedAt: 's' },
		});
		match.publicEnv({ at: 1, env: {} });
		await match.finish({ endedAt: 'e', reason: 'stopped' }, { endedAt: 'e', winner: null });
		for (const path of [whole, streamed]) {
			const seen: string[] = [];
			await eachLine(path, (line) => seen.push(line));
			expect(seen.map((l) => (JSON.parse(l) as { t: string }).t), path).toEqual(['header', 'env', 'end']);
			expect(await readLines(path)).toEqual(seen);
			expect(linesOf(path)).toEqual(seen.map((l) => JSON.parse(l)));
		}
	});

	it('writes whole or not at all: a reader holding the old file reads it to the end, and a failure leaves it and no temp file', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const path = join(dir, 'm-7.public.jsonl.gz');
		await writeLines(path, [{ t: 'header', n: 1 }, { t: 'end' }]);
		const reading = openSync(path, 'r');
		await writeLines(path, [{ t: 'header', n: 2 }, { t: 'end' }]);
		const held = readFileSync(reading);
		closeSync(reading);
		expect(JSON.parse(gunzipSync(held).toString('utf8').split('\n')[0]!), 'the file a reader had open, whole').toEqual({ t: 'header', n: 1 });
		expect(linesOf(path)[0]).toEqual({ t: 'header', n: 2 });
		await expect(writeLines(path, [{ t: 'header', n: 3 }, { t: 'env', big: 1n }])).rejects.toThrow();
		expect(linesOf(path)[0], 'a failed write leaves the last one').toEqual({ t: 'header', n: 2 });
		expect(readdirSync(dir)).toEqual(['m-7.public.jsonl.gz']);
	});
});

describe('readPublicHeader', () => {
	const at = { matchId: 'm-1', roomId: 'r-1', startedAt: '2026-01-01T00:00:00.000Z' };

	it('reads a v:3 header as written', () => {
		const seats = [{ name: 'A', ai: false }, { name: 'B', ai: false }, { name: 'C', ai: true }];
		expect(readPublicHeader({ t: 'header', v: 3, ...at, seats, game: { board: 'hex' } })).toEqual({ ...at, seats, game: { board: 'hex' } });
	});

	it('reads a v:2 header: its players and ai are the seats, its decks and art the game', () => {
		const v2 = { t: 'header', v: 2, ...at, players: ['Ari', 'Bo'], ai: [false, true], decks: [['W'], ['U']] };
		const seats = [{ name: 'Ari', ai: false }, { name: 'Bo', ai: true }];
		expect(readPublicHeader({ ...v2, art: ['a1'] })).toEqual({ ...at, seats, game: { decks: [['W'], ['U']], art: ['a1'] } });
		expect(readPublicHeader(v2), 'a header from before the art was named').toEqual({ ...at, seats, game: { decks: [['W'], ['U']] } });
	});

	it('reads nothing else: a v:1 stream drew no hand, and a line that is no header is none', () => {
		expect(readPublicHeader({ t: 'header', v: 1, ...at, players: ['A', 'B'], ai: [false, false], decks: [] })).toBeNull();
		expect(readPublicHeader({ t: 'env', v: 3, ...at })).toBeNull();
		expect(readPublicHeader(null)).toBeNull();
	});
});

describe('readActionsHeader', () => {
	const at = { matchId: 'm-1', roomId: 'r-1', server: '0.0.0', startedAt: '2026-01-01T00:00:00.000Z', spec: { seed: 1 } };

	it('reads the header an action log is written with as v:3, the game its own, and a v:2 one with its pin and bridge as that game', async () => {
		dir = mkdtempSync(join(tmpdir(), 'cardtable-recordings-'));
		const writer = createMatchRecordingWriter({ dir, matchId: 'm-1', actionsHeader: { ...at, game: { pin: 'abc', bridge: 'def' } }, publicHeader: { matchId: 'm-1', roomId: 'r-1', seats: [], game: {}, startedAt: at.startedAt } });
		await writer.finish({ endedAt: '2026-01-01T00:10:00.000Z', reason: 'clean' }, { endedAt: '2026-01-01T00:10:00.000Z', winner: null });
		const written = readActionsHeader(linesOf(join(dir, 'm-1.actions.jsonl.gz'))[0]);
		expect(written).toEqual({ t: 'header', v: 3, ...at, game: { pin: 'abc', bridge: 'def' } });
		expect(readActionsHeader({ t: 'header', v: 2, ...at, pin: 'abc', bridge: 'def' }), 'a v:2 header, as it is on disk').toEqual(written);
		expect(readActionsHeader({ t: 'header', v: 1, ...at, pin: 'abc', bridge: 'def' }), 'a v:1 header: only its cmd lines differ').toEqual(written);
		expect(readActionsHeader({ t: 'cmd', v: 3, ...at })).toBeNull();
		expect(readActionsHeader(null)).toBeNull();
	});
});
