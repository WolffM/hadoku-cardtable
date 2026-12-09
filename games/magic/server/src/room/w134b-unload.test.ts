/**
 * PF-9's unload: a finished draft nobody is in, that the switch (`setUnloadable`) allows, leaves memory
 * once its file is written; it keeps its file and its index entry, and `find` and `open` read it back.
 * With the switch off (the default), nothing unloads.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runBots } from '@hadoku/draft';

import { snapshotWriter } from '@hadoku/game-server/persist/snapshot-writer';
import { createSeatPresence, SEAT_RELEASE_MS } from './socket.js';
import { builtDeckOf, createDraftRooms, joinDraftRoom, saveBuiltDeck, stateOf, type DraftRoom, type DraftRooms } from './draftRooms.js';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { loadPool, type CubePool } from './pool.js';

const BUNDLED_POOL_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');
const ALICE = 'fk:aaaaaaaaaaaaaaaa';
const BOB = 'fk:bbbbbbbbbbbbbbbb';
const DECK = '[metadata]\nName=Alice\n[Main]\n1 Island\n';

let pool: CubePool;
const dirs: string[] = [];
/** The rooms' clock: a draft read back is held for a minute of it before any unload takes it. */
let clock = 1_700_000_000_000;

beforeAll(() => {
	const load = loadPool(BUNDLED_POOL_FIXTURE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	pool = load.pool;
});

afterEach(async () => {
	// Every pod write still queued or in flight lands first: the writer is the process's one, and a write
	// landing in a directory being removed fails it (ENOTEMPTY) or the write (ENOENT on its rename).
	await snapshotWriter().idle();
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function rooms(persist = true): Promise<DraftRooms> {
	const dir = persist ? await mkdtemp(join(tmpdir(), 'cardtable-w134b-unload-')) : null;
	if (dir !== null) dirs.push(dir);
	return createDraftRooms({
		...singlePoolResolver(pool),
		now: () => clock,
		storeDir: dir,
		writer: snapshotWriter(),
		presence: createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 }),
	});
}

/** A pod of bots drafted to the end, with a build saved in it. */
function finished(r: DraftRooms, id: string): DraftRoom {
	const room = r.open(id);
	room.app.state = runBots(stateOf(room), () => {}).state;
	expect(stateOf(room).status).toBe('complete');
	saveBuiltDeck(room, ALICE, DECK);
	return room;
}

describe('PF-9: unloading a finished draft', () => {
	it('with the switch off, nothing unloads', async () => {
		const r = await rooms();
		finished(r, 'pod-off');
		expect(await r.unloadIdle()).toBe(0);
		expect(r.all().map((room) => room.roomId)).toEqual(['pod-off']);
	});

	it('unloads a finished draft the switch allows, keeps its index, and reads it back on find and open', async () => {
		const r = await rooms();
		const pools = stateOf(finished(r, 'pod-done')).pools;
		finished(r, 'pod-kept');
		r.setUnloadable((id) => id === 'pod-done');

		expect(await r.unloadIdle()).toBe(1);
		expect(r.all().map((room) => room.roomId)).toEqual(['pod-kept']);
		expect(r.naming(new Set([ALICE])).sort()).toEqual(['pod-done', 'pod-kept']);
		expect(r.draftOfBuild(ALICE, DECK)).not.toBeUndefined();

		const back = r.find('pod-done');
		expect(back === undefined ? null : stateOf(back).pools).toEqual(pools);
		expect(back === undefined ? null : builtDeckOf(back, ALICE)).toBe(DECK);
		clock += 60_000;
		expect(await r.unloadIdleOf(['pod-done'])).toBe(1);
		// `open` reads the file back too, never deals the draft again.
		expect(stateOf(r.open('pod-done')).pools).toEqual(pools);
	});

	it('keeps a draft still drafting, one with somebody connected, and one with no file', async () => {
		const r = await rooms();
		r.open('pod-drafting');
		joinDraftRoom(finished(r, 'pod-watched'), 'sock-a', ALICE, 'friend');
		r.setUnloadable(() => true);
		expect(await r.unloadIdle()).toBe(0);

		const memory = await rooms(false);
		finished(memory, 'pod-memory');
		memory.setUnloadable(() => true);
		expect(await memory.unloadIdle()).toBe(0);
	});

	it('an account erase and a merge reach a draft out of memory', async () => {
		const r = await rooms();
		finished(r, 'pod-erased');
		finished(r, 'pod-merged');
		saveBuiltDeck(r.find('pod-merged')!, ALICE, DECK);
		r.setUnloadable(() => true);
		expect(await r.unloadIdle()).toBe(2);

		const move = {
			from: { participantId: ALICE, userId: 'uid-alice', ids: new Set([ALICE, 'uid-alice']) },
			into: { participantId: BOB, userId: 'uid-bob', ids: new Set([BOB, 'uid-bob']) },
			renames: new Map([
				[ALICE, BOB],
				['uid-alice', 'uid-bob'],
			]),
		};
		expect(await r.merge(move, (id) => id === 'pod-erased')).toEqual({ decks: 1, pods: 1 });
		expect(builtDeckOf(r.find('pod-merged')!, BOB)).toBe(DECK);
		// The merge read the other pod back too (it names Alice): out again before the erase, its hold over.
		clock += 60_000;
		expect(await r.unloadIdle()).toBe(2);
		expect(await r.erase(ALICE, new Set([ALICE, 'uid-alice']), 'erased:0a1b2c3d')).toEqual({ decks: 1, pods: 1 });
		expect(builtDeckOf(r.find('pod-erased')!, ALICE)).toBeNull();
	});

	it('keeps a draft written to while the unload waited for the disk', async () => {
		const r = await rooms();
		const room = finished(r, 'pod-raced');
		r.setUnloadable(() => true);
		const unloading = r.unloadIdle();
		saveBuiltDeck(room, ALICE, `${DECK}1 Swamp\n`);
		expect(await unloading).toBe(0);
		expect(r.all().map((x) => x.roomId)).toEqual(['pod-raced']);
	});
});
