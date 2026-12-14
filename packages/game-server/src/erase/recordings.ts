/**
 * Account erase in the match recordings (the operator's ruling, 2026-11-05: anonymise the
 * seat). A recording keeps each seat holder's userId on an `end` line (the public stream's
 * `seats`, or a by-seat `users`, which the 90-day action log may carry), and both files carry the seat's name as it was played: the public header's `seats` (an older one's `players`), the action
 * log's `spec.seats`, and Forge's own views, which name each player.
 *
 * So a recording whose end line, in either file, names the person loses that userId, and the name its seat was
 * played under becomes the room's own word for an unnamed member (`UNNAMED`) everywhere in
 * both files. Not blank: the action log's names are Forge's player names when a replay is
 * rebuilt, and Forge is given a name. Each file keeps its mtime, which is what retention ages
 * it by (`retention.ts`).
 *
 * A recording from before seats kept their userId names nobody this can match, and is left to
 * its retention, as the ruling says.
 *
 * An account merge moves the seat to the kept account instead (`recordingsStep`'s `merge`).
 *
 * ## An index, not a scan
 *
 * An end line is the only place a recording names a person by userId, so which recordings an erase
 * or a merge touches is a question about end lines alone. Each file's answer is kept in memory,
 * keyed by its inode, ctime and size: a file is unzipped once when it first appears and again only
 * when it changes (every writer replaces a file by a rename, which is a new inode, and nothing can
 * set a ctime back). An erase lists and stats the directory and unzips only the recordings that
 * name the person.
 *
 * Unzipping the whole archive on every erase costs seconds that grow with every match retention
 * keeps and stretch on a busy host, and the edge gives an erase 8 s before it fails the delete.
 *
 * The index is kept on disk too, beside the recordings ({@link INDEX_FILE}), under the same keys.
 * A restart changes no file, so a boot reads only the recordings that changed while the server was
 * down: a cold index unzips the whole archive, which took 6 to 15 s after a boot on a loaded host,
 * and an erase that arrived meanwhile waited for it past the edge's limit (#341). An erase or a
 * merge drops the files it rewrote from the index and saves it before it answers, so an erased
 * userId never outlives the erase there.
 */

import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { UNNAMED } from '../room/constants.js';
import { recordingChanged } from '../play/recording/changes.js';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX, recordingOf } from '../play/recording/retention.js';
import { eachLine, readLines, writeLines } from '../play/recording/writer.js';
import { renameIds, replaceIds } from './anonymise.js';
import type { EraseStep } from './index.js';

type Line = Record<string, unknown>;

/** Rewrite a recording file whole, keeping the mtime its retention reads. */
async function rewrite(path: string, lines: readonly Line[]): Promise<void> {
	const { atime, mtime } = await stat(path);
	await writeLines(path, lines, { times: { atime, mtime } });
}

/** The seats an end line names `userId` in: its recorded seats' `userId`, or its by-seat `users`. Drops each as it finds it. */
function dropUser(end: Line | undefined, userId: string): number[] {
	if (end === undefined) return [];
	const found: number[] = [];
	if (Array.isArray(end.seats)) {
		for (const s of end.seats as { seat: number; userId?: string }[]) {
			if (s.userId !== userId) continue;
			delete s.userId;
			found.push(s.seat);
		}
	}
	if (Array.isArray(end.users)) {
		const users = end.users as (string | null)[];
		users.forEach((u, seat) => {
			if (u !== userId) return;
			users[seat] = null;
			found.push(seat);
		});
	}
	return found;
}

/** The name each of `seats` was played under, from either file's header. */
function seatNames(header: Line | undefined, seats: readonly number[]): string[] {
	const players = Array.isArray(header?.players) ? (header.players as unknown[]) : [];
	const named = Array.isArray(header?.seats) ? (header.seats as ({ name?: unknown } | null)[]) : [];
	const spec = header?.spec as { seats?: { name?: unknown }[] } | undefined;
	return seats.flatMap((seat) => [players[seat], named[seat]?.name, spec?.seats?.[seat]?.name].filter((n): n is string => typeof n === 'string' && n !== '' && n !== UNNAMED));
}

/** One recording: each of its files' path and parsed lines. */
type Recording = { path: string; lines: Line[] }[];

/** Every string in a value, at any depth, as a key or a value: what `renameIds`/`replaceIds` could match. */
function stringsIn(value: unknown, into: Set<string>): void {
	if (typeof value === 'string') into.add(value);
	else if (Array.isArray(value)) for (const v of value) stringsIn(v, into);
	else if (value !== null && typeof value === 'object') {
		for (const [k, v] of Object.entries(value)) {
			into.add(k);
			stringsIn(v, into);
		}
	}
}

/** The ids a file's last end line names in its `seats` and `users`: what {@link dropUser} and a merge read. */
async function endIdsOf(path: string): Promise<ReadonlySet<string>> {
	// A recording is written by `JSON.stringify`, so an end line holds `"t":"end"` verbatim. Only such
	// lines are kept and parsed, last first, until one is an end line itself (not one carrying an
	// end-shaped value); a line that is not one, or is not JSON at all, is never parsed.
	const candidates: string[] = [];
	await eachLine(path, (line) => {
		if (line.includes('"t":"end"')) candidates.push(line);
	});
	const ids = new Set<string>();
	const end = candidates
		.reverse()
		.map((line) => JSON.parse(line) as Line)
		.find((l) => l.t === 'end');
	if (end === undefined) return ids;
	stringsIn(end.seats, ids);
	stringsIn(end.users, ids);
	return ids;
}

/** The index's file in the recordings directory: neither a recording nor a temp file to retention or the replays. */
export const INDEX_FILE = '.erase-index.json';
const INDEX_VERSION = 1;

/** The index on disk: each file's name, its identity, and the ids its end line names. */
interface SavedIndex {
	v: number;
	files: [name: string, key: string, ids: string[]][];
}

/**
 * Which ids each recording file's end line names, kept by the file's identity (`ino:ctime:size`),
 * in memory and in {@link INDEX_FILE}. A read in flight is shared, and a failed one is forgotten, so
 * the next erase tries the file again and fails as loudly.
 */
function endIndex(dir: string) {
	type Entry = { key: string; ids: Promise<ReadonlySet<string>>; read?: ReadonlySet<string> };
	const byFile = new Map<string, Entry>();
	const indexPath = join(dir, INDEX_FILE);
	let loaded: Promise<void> | null = null;
	let dirty = false;
	let saving: Promise<void> = Promise.resolve();
	let unzipped = 0;

	/** The saved index, once. None, or one this code did not write, is an empty index that the next save replaces. */
	async function load(): Promise<void> {
		let text: string;
		try {
			text = await readFile(indexPath, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
			throw err;
		}
		let saved: Partial<SavedIndex>;
		try {
			saved = JSON.parse(text) as Partial<SavedIndex>;
		} catch (err) {
			if (!(err instanceof SyntaxError)) throw err;
			dirty = true;
			return;
		}
		if (saved.v !== INDEX_VERSION || !Array.isArray(saved.files)) {
			dirty = true;
			return;
		}
		for (const [name, key, ids] of saved.files) {
			const read = new Set(ids);
			byFile.set(name, { key, ids: Promise.resolve(read), read });
		}
	}

	/** Write every settled entry to {@link INDEX_FILE} whole (a temp file renamed over it), if any changed since the last save. */
	function save(): Promise<void> {
		const next = saving.then(async () => {
			if (!dirty) return;
			dirty = false;
			const files: SavedIndex['files'] = [];
			for (const [name, { key, read }] of byFile) if (read !== undefined) files.push([name, key, [...read]]);
			const tmp = `${indexPath}.${String(process.pid)}.${randomUUID()}.tmp`;
			try {
				await writeFile(tmp, JSON.stringify({ v: INDEX_VERSION, files } satisfies SavedIndex));
				await rename(tmp, indexPath);
			} catch (err) {
				dirty = true;
				await rm(tmp, { force: true });
				throw err;
			}
		});
		// The chain outlives a failed save; that failure reaches the caller that asked for it.
		saving = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	/** The ids `name`'s end line names, or null when the file has gone. */
	async function idsOf(name: string): Promise<ReadonlySet<string> | null> {
		const path = join(dir, name);
		let key: string;
		try {
			// Synchronous on purpose: a boot runs this beside the catalog and the library warming in
			// chunks, and an awaited stat per file waited out a turn behind them each, 4.75 s for 1852
			// files that needed no read. The stats themselves take milliseconds.
			const s = statSync(path, { bigint: true });
			key = `${s.ino}:${s.ctimeNs}:${s.size}`;
		} catch (err) {
			// Retention may age a file out between the listing and this stat: it names no one now.
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
			throw err;
		}
		let entry = byFile.get(name);
		if (entry?.key !== key) {
			unzipped++;
			const fresh: Entry = { key, ids: endIdsOf(path) };
			byFile.set(name, fresh);
			entry = fresh;
			// Forget a failed read, so the next erase reads the file again. The failure itself reaches
			// every caller through the `catch` below.
			fresh.ids.then(
				(read) => {
					fresh.read = read;
					dirty = true;
				},
				() => {
					if (byFile.get(name) === fresh) byFile.delete(name);
				},
			);
		}
		return entry.ids.catch((err: NodeJS.ErrnoException) => {
			// Gone between the stat and the read: it names no one now.
			if (err.code === 'ENOENT') return null;
			throw err;
		});
	}

	/** The directory's files, and each recording (by id) whose files name `userId`. Saves the index before it answers. */
	async function naming(userId: string): Promise<{ files: string[]; matchIds: string[] }> {
		loaded ??= load().catch((err: unknown) => {
			loaded = null;
			throw err;
		});
		await loaded;
		let files: string[];
		try {
			files = await readdir(dir);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { files: [], matchIds: [] };
			throw err;
		}
		const recorded = files.filter((f) => recordingOf(f) !== null);
		const listed = new Set(recorded);
		for (const name of byFile.keys()) {
			if (listed.has(name)) continue;
			byFile.delete(name);
			dirty = true;
		}
		const matchIds = new Set<string>();
		// One file at a time: a cold index unzips the whole archive, and the old scan's one open file
		// at a time is what kept that off the server's descriptors and memory.
		for (const name of recorded) {
			if ((await idsOf(name))?.has(userId)) matchIds.add(recordingOf(name)!.id);
		}
		await save();
		return { files, matchIds: [...matchIds] };
	}

	/** Drop `names` (files just rewritten) and save, so the ids they named before are nowhere in the index. */
	async function forget(names: readonly string[]): Promise<void> {
		for (const name of names) if (byFile.delete(name)) dirty = true;
		await save();
	}

	return { naming, forget, size: () => byFile.size, unzipped: () => unzipped };
}

type EndIndex = ReturnType<typeof endIndex>;

/**
 * Visit every recording whose end line names `userId`, parsed; `change` edits it in place and
 * answers whether it did, and a changed recording is written back. Answers how many changed.
 */
async function rewriteRecordings(dir: string, index: EndIndex, userId: string, change: (recording: Recording) => boolean): Promise<number> {
	const { files, matchIds } = await index.naming(userId);
	let changed = 0;
	// Each file rewritten leaves the index before the erase answers: its entry names the ids it named before.
	const rewritten: string[] = [];
	try {
		for (const matchId of matchIds) {
			const recording: Recording = [];
			for (const suffix of [PUBLIC_SUFFIX, ACTIONS_SUFFIX]) {
				if (!files.includes(matchId + suffix)) continue;
				const path = join(dir, matchId + suffix);
				const lines = await readLines(path).catch((err: NodeJS.ErrnoException) => {
					// Retention may age a file out between the listing and this read: it names no one now.
					if (err.code === 'ENOENT') return null;
					throw err;
				});
				if (lines !== null) recording.push({ path, lines: lines.map((l) => JSON.parse(l) as Line) });
			}
			if (!change(recording)) continue;
			try {
				for (const { path, lines } of recording) {
					rewritten.push(basename(path));
					await rewrite(path, lines);
				}
			} finally {
				// Awaited: the replay index saves itself before this settles, and the erase answers after.
				await recordingChanged(dir, matchId);
			}
			changed++;
		}
	} finally {
		if (rewritten.length > 0) await index.forget(rewritten);
	}
	return changed;
}

/** Every end line in a recording: the last of each file. */
const endsOf = (recording: Recording): Line[] =>
	recording.flatMap(({ lines }) => {
		const end = lines.findLast((l) => l.t === 'end');
		return end === undefined ? [] : [end];
	});

/** Does an end line name `userId` in a seat? */
function endNames(end: Line, userId: string): boolean {
	return (Array.isArray(end.seats) && (end.seats as { userId?: string }[]).some((s) => s.userId === userId)) || (Array.isArray(end.users) && (end.users as unknown[]).includes(userId));
}

export interface RecordingsStep extends EraseStep {
	/** Bring the index up to date now, so the first erase after a boot does not. Answers the files indexed and how many of them it unzipped. */
	warm(): Promise<{ files: number; unzipped: number }>;
}

export function recordingsStep(dir: string): RecordingsStep {
	const index = endIndex(dir);
	return {
		async warm() {
			const before = index.unzipped();
			await index.naming('');
			return { files: index.size(), unzipped: index.unzipped() - before };
		},
		what: 'recordings',
		erase: ({ userId }) =>
			rewriteRecordings(dir, index, userId, (recording) => {
				const seats = recording.flatMap(({ lines }) => dropUser(lines.findLast((l) => l.t === 'end'), userId));
				if (seats.length === 0) return false;
				const names = new Set(recording.flatMap(({ lines }) => seatNames(lines.find((l) => l.t === 'header'), seats)));
				for (const { lines } of recording) replaceIds(lines, names, UNNAMED);
				return true;
			}),
		/**
		 * The merged-away account's seats become the kept account's, so its replays draw the kept
		 * account. The names stay as they were played. A match between the two accounts (an end line
		 * naming both) is a conflict the kept account wins: it is left, and the erase sweep plays the
		 * merged-away seat as unnamed, as for anyone erased.
		 */
		merge: ({ from, into }) =>
			rewriteRecordings(dir, index, from.userId, (recording) => {
				const ends = endsOf(recording);
				if (ends.some((end) => endNames(end, into.userId))) return false;
				const only = new Map([[from.userId, into.userId]]);
				return ends.reduce((n, end) => n + renameIds([end.seats, end.users], only), 0) > 0;
			}),
	};
}
