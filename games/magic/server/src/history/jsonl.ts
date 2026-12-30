/**
 * One append-only record file, `<dir>/<name>.jsonl`, as the draft record (`drafts.ts`) and the
 * match card record (`matches.ts`) both keep theirs.
 *
 * Each record is one line, appended and fsynced before the append resolves. The file is never
 * rewritten, except by an account erase or merge (`reseat`), which reads it again (so a line a
 * backfill appended meanwhile is kept), writes the whole file aside and renames it over the old
 * one. It is read when the store opens; a line this build cannot read is logged as
 * `<what>-record-unreadable`, counts nothing, and is written back as it was by a rewrite.
 *
 * Writes go one at a time, in the order they were asked for.
 */

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';
import { atomicWriteFile, serialQueue } from '@hadoku/service-kernel/state';
import { UNNAMED } from '@hadoku/game-server/room/constants';

type Log = (entry: Record<string, unknown>) => void;

/** A record's seat, as an erase or a merge rewrites it: whose it is, and the name it shows. */
export interface PersonSeat {
	userId: string | null;
	displayName: string;
}

export interface JsonlStore<R> {
	/** Every record on disk, in file order. */
	readonly records: readonly R[];
	append(record: R): Promise<void>;
	/** Every seat naming one of `userIds` loses it, and its name becomes the room's word for an unnamed member. Answers the seats changed. */
	anonymise(userIds: ReadonlySet<string>): Promise<number>;
	/** An account merge: every seat naming a key of `renames` names its value instead. Answers the seats changed. */
	move(renames: ReadonlyMap<string, string>): Promise<number>;
}

export interface JsonlStoreOptions<R, S extends PersonSeat> {
	dir: string;
	file: string;
	/** The record's word in the log: `draft` logs `draft-record-unreadable`. */
	what: string;
	schema: z.ZodType<R>;
	seatsOf(record: R): S[];
	log: Log;
	/** Every record the store now holds, after it opens or a rewrite reads the file again. */
	loaded?(records: readonly R[]): void;
	/** A record just appended. */
	added?(record: R): void;
}

/** Parse the file's lines. A line that is not a record is logged by its line number and handed back as it is, to be kept. */
function readRecords<R>(file: string, what: string, schema: z.ZodType<R>, log: Log): { records: R[]; unreadable: string[] } {
	const records: R[] = [];
	const unreadable: string[] = [];
	if (!existsSync(file)) return { records, unreadable };
	readFileSync(file, 'utf8')
		.split('\n')
		.forEach((line, i) => {
			if (line.trim() === '') return;
			let raw: unknown;
			try {
				raw = JSON.parse(line);
			} catch (err) {
				log({ event: `${what}-record-unreadable`, file, line: i + 1, detail: (err as Error).message });
				unreadable.push(line);
				return;
			}
			const parsed = schema.safeParse(raw);
			if (parsed.success) {
				records.push(parsed.data);
				return;
			}
			log({ event: `${what}-record-unreadable`, file, line: i + 1, detail: parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') });
			unreadable.push(line);
		});
	return { records, unreadable };
}

/** The store over `<dir>/<file>`. Opening it reads the file once, synchronously, so its records are there before anyone asks. */
export function createJsonlStore<R, S extends PersonSeat>(opts: JsonlStoreOptions<R, S>): JsonlStore<R> {
	const file = join(opts.dir, opts.file);
	let records: R[] = [];
	let unreadable: string[] = [];
	const load = (): void => {
		const read = readRecords(file, opts.what, opts.schema, opts.log);
		records = read.records;
		unreadable = read.unreadable;
		opts.loaded?.(records);
	};
	load();
	const serial = serialQueue();

	/**
	 * Rewrite every seat `to(seat)` answers a change for; answers how many seats changed. The file is
	 * read again first, so a line appended by another writer (a backfill) is kept, not dropped.
	 */
	const reseat = (to: (seat: S) => S | null): Promise<number> =>
		serial(async () => {
			load();
			let changed = 0;
			for (const r of records) {
				const seats = opts.seatsOf(r);
				seats.forEach((seat, i) => {
					const next = to(seat);
					if (next === null) return;
					changed++;
					seats[i] = next;
				});
			}
			if (changed > 0) {
				opts.loaded?.(records);
				await atomicWriteFile(file, [...records.map((r) => JSON.stringify(r)), ...unreadable].map((line) => `${line}\n`).join(''));
			}
			return changed;
		});

	return {
		get records() {
			return records;
		},
		append(r) {
			const record = opts.schema.parse(r);
			return serial(async () => {
				await mkdir(opts.dir, { recursive: true });
				const handle = await open(file, 'a');
				try {
					await handle.write(`${JSON.stringify(record)}\n`);
					await handle.sync();
				} finally {
					await handle.close();
				}
				records.push(record);
				opts.added?.(record);
			});
		},
		anonymise(userIds) {
			return reseat((seat) => (seat.userId !== null && userIds.has(seat.userId) ? { ...seat, userId: null, displayName: UNNAMED } : null));
		},
		move(renames) {
			return reseat((seat) => {
				const to = seat.userId === null ? undefined : renames.get(seat.userId);
				return to === undefined ? null : { ...seat, userId: to };
			});
		},
	};
}
