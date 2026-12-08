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
 */

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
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

/**
 * Which ids each recording file's end line names, kept by the file's identity (`ino:ctime:size`).
 * A read in flight is shared, and a failed one is forgotten, so the next erase tries the file again
 * and fails as loudly.
 */
function endIndex(dir: string) {
	const byFile = new Map<string, { key: string; ids: Promise<ReadonlySet<string>> }>();

	/** The ids `name`'s end line names, or null when the file has gone. */
	async function idsOf(name: string): Promise<ReadonlySet<string> | null> {
		const path = join(dir, name);
		let key: string;
		try {
			const s = await stat(path, { bigint: true });
			key = `${s.ino}:${s.ctimeNs}:${s.size}`;
		} catch (err) {
			// Retention may age a file out between the listing and this stat: it names no one now.
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
			throw err;
		}
		let entry = byFile.get(name);
		if (entry?.key !== key) {
			const ids = endIdsOf(path);
			const fresh = { key, ids };
			byFile.set(name, fresh);
			entry = fresh;
			// Forget a failed read, so the next erase reads the file again. The failure itself reaches
			// every caller through the `catch` below.
			ids.then(undefined, () => {
				if (byFile.get(name) === fresh) byFile.delete(name);
			});
		}
		return entry.ids.catch((err: NodeJS.ErrnoException) => {
			// Gone between the stat and the read: it names no one now.
			if (err.code === 'ENOENT') return null;
			throw err;
		});
	}

	/** The directory's files, and each recording (by id) whose files name `userId`. */
	async function naming(userId: string): Promise<{ files: string[]; matchIds: string[] }> {
		let files: string[];
		try {
			files = await readdir(dir);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { files: [], matchIds: [] };
			throw err;
		}
		const recorded = files.filter((f) => recordingOf(f) !== null);
		const listed = new Set(recorded);
		for (const name of byFile.keys()) if (!listed.has(name)) byFile.delete(name);
		const matchIds = new Set<string>();
		// One file at a time: a cold index unzips the whole archive, and the old scan's one open file
		// at a time is what kept that off the server's descriptors and memory.
		for (const name of recorded) {
			if ((await idsOf(name))?.has(userId)) matchIds.add(recordingOf(name)!.id);
		}
		return { files, matchIds: [...matchIds] };
	}

	return { naming, size: () => byFile.size };
}

type EndIndex = ReturnType<typeof endIndex>;

/**
 * Visit every recording whose end line names `userId`, parsed; `change` edits it in place and
 * answers whether it did, and a changed recording is written back. Answers how many changed.
 */
async function rewriteRecordings(dir: string, index: EndIndex, userId: string, change: (recording: Recording) => boolean): Promise<number> {
	const { files, matchIds } = await index.naming(userId);
	let changed = 0;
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
			for (const { path, lines } of recording) await rewrite(path, lines);
		} finally {
			recordingChanged(dir, matchId);
		}
		changed++;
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
	/** Read every recording's end line into the index now, so the first erase after a boot does not. Answers the files indexed. */
	warm(): Promise<number>;
}

export function recordingsStep(dir: string): RecordingsStep {
	const index = endIndex(dir);
	return {
		async warm() {
			await index.naming('');
			return index.size();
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
