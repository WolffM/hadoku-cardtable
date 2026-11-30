/**
 * PF-9's index: what a reader that needs every draft knows of one without reading its state. Who each
 * draft names (its seats, the seats its table remembers or holds, its builds' and deck page edits'
 * owners) and the builds saved in it, kept on every write and rebuilt by a restore.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { snapshotWriter } from '@hadoku/game-server/persist/snapshot-writer';
import { createSeatPresence, SEAT_RELEASE_MS } from './socket.js';
import { createDraftRooms, joinDraftRoom, releaseSeat, saveBuiltDeck, setDeckMeta, type DraftRooms } from './draftRooms.js';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { loadPool, type CubePool } from './pool.js';

const BUNDLED_POOL_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');
const ALICE = 'fk:aaaaaaaaaaaaaaaa';
const BOB = 'fk:bbbbbbbbbbbbbbbb';
const CAROL = 'fk:cccccccccccccccc';
const DAVE = 'fk:dddddddddddddddd';

let pool: CubePool;

beforeAll(() => {
	const load = loadPool(BUNDLED_POOL_FIXTURE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	pool = load.pool;
});

function rooms(storeDir: string | null = null): DraftRooms {
	return createDraftRooms({
		...singlePoolResolver(pool),
		params: { reservationTtlMs: 120_000 },
		now: () => 1_700_000_000_000,
		storeDir,
		writer: snapshotWriter(),
		presence: createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 }),
	});
}

const DECK = '[metadata]\nName=Alice\n[Main]\n1 Island\n';

describe("PF-9: the index of every draft's names and builds", () => {
	it('names the drafts a participant sits in, is remembered or held in, or saved a build or a deck page edit in', () => {
		const r = rooms();
		const sat = r.open('pod-sat');
		joinDraftRoom(sat, 'sock-a', ALICE, 'friend');
		const held = r.open('pod-held');
		joinDraftRoom(held, 'sock-b', BOB, 'friend');
		releaseSeat(held, BOB);
		const left = r.open('pod-left');
		joinDraftRoom(left, 'sock-d', DAVE, 'friend');
		// Out of the event: no hold, only the table's memory of the seat.
		releaseSeat(left, DAVE, false);
		const built = r.open('pod-built');
		saveBuiltDeck(built, CAROL, DECK);
		const edited = r.open('pod-edited');
		setDeckMeta(edited, CAROL, { name: 'Mine' });
		r.open('pod-nobody');

		expect(r.naming(new Set([ALICE]))).toEqual(['pod-sat']);
		expect(r.naming(new Set([BOB]))).toEqual(['pod-held']);
		expect(r.naming(new Set([CAROL])).sort()).toEqual(['pod-built', 'pod-edited']);
		expect(r.naming(new Set([ALICE, BOB])).sort()).toEqual(['pod-held', 'pod-sat']);
		expect(r.naming(new Set([DAVE]))).toEqual(['pod-left']);
		expect(r.naming(new Set(['fk:nobody']))).toEqual([]);
	});

	it('finds the draft a build was saved in by its owner and its exact text', () => {
		const r = rooms();
		saveBuiltDeck(r.open('pod-a'), ALICE, DECK);
		saveBuiltDeck(r.open('pod-b'), ALICE, `${DECK}1 Swamp\n`);
		expect(r.draftOfBuild(ALICE, DECK)).toBe('pod-a');
		expect(r.draftOfBuild(ALICE, `${DECK}1 Swamp\n`)).toBe('pod-b');
		expect(r.draftOfBuild(BOB, DECK)).toBeUndefined();
		expect(r.draftOfBuild(ALICE, 'not a build')).toBeUndefined();
	});

	it('forgets a deleted draft', () => {
		const r = rooms();
		saveBuiltDeck(r.open('pod-gone'), ALICE, DECK);
		r.delete('pod-gone');
		expect(r.naming(new Set([ALICE]))).toEqual([]);
		expect(r.draftOfBuild(ALICE, DECK)).toBeUndefined();
	});

	it('follows an erase and a merge: the old id is named nowhere, the new one where it went', async () => {
		const r = rooms();
		const room = r.open('pod-moved');
		joinDraftRoom(room, 'sock-a', ALICE, 'friend');
		saveBuiltDeck(room, ALICE, DECK);
		const move = {
			from: { participantId: ALICE, userId: 'uid-alice', ids: new Set([ALICE, 'uid-alice']) },
			into: { participantId: BOB, userId: 'uid-bob', ids: new Set([BOB, 'uid-bob']) },
			renames: new Map([
				[ALICE, BOB],
				['uid-alice', 'uid-bob'],
			]),
		};
		expect(await r.merge(move, () => false)).toEqual({ decks: 1, pods: 1 });
		expect(r.naming(new Set([ALICE]))).toEqual([]);
		expect(r.naming(new Set([BOB]))).toEqual(['pod-moved']);
		expect(r.draftOfBuild(BOB, DECK)).toBe('pod-moved');

		expect(await r.erase(BOB, new Set([BOB]), 'erased:0a1b2c3d')).toEqual({ decks: 1, pods: 1 });
		expect(r.naming(new Set([BOB]))).toEqual([]);
		expect(r.draftOfBuild(BOB, DECK)).toBeUndefined();
	});

	it('is rebuilt by a restore from the pods on disk', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'cardtable-w134b-index-'));
		try {
			const first = rooms(dir);
			const room = first.open('pod-disk');
			joinDraftRoom(room, 'sock-a', ALICE, 'friend');
			saveBuiltDeck(room, ALICE, DECK);
			await first.flushed();

			const second = rooms(dir);
			expect(second.naming(new Set([ALICE]))).toEqual(['pod-disk']);
			expect(second.draftOfBuild(ALICE, DECK)).toBe('pod-disk');
		} finally {
			// The process's one writer drains before the directory goes, so no write lands in a removed directory.
			await snapshotWriter().idle();
			await rm(dir, { recursive: true, force: true });
		}
	});
});
