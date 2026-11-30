/**
 * A room or a draft write never waits on the disk with the event loop held.
 *
 * 2026-11-27 06:07–06:12Z: under another workload's writes, hokon's btrfs root took 7–27 s per
 * `fsyncSync`; prod sat in D state with its CPU idle, every request and heartbeat behind it, and the
 * claws fenced their JVMs (a lost bot game, three matches moved). Here the disk is that slow on
 * purpose: each synchronous write call the stores could make takes {@link STALL_MS}, and the
 * mutation has to return well inside it, with the bytes on disk once the writer says so. "Soon" is the
 * writer's own word (`idle()`), never a wall-clock wait: on a stalled host the off-loop write itself is
 * slow, which is exactly what it is for.
 */

import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { snapshotWriter } from '@hadoku/game-server/persist/snapshot-writer';
import { FileRoomStore } from '@wolffm/rooms-server/store';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDraftRooms } from './draftRooms.ts';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { openLobby } from './lobby.ts';
import { loadPool, type CubePool } from './pool.ts';
import { createSeatPresence, SEAT_RELEASE_MS } from './socket.js';

const STALL_MS = 400;
const SYNC_WRITES = ['fsyncSync', 'writeFileSync', 'writeSync', 'renameSync'] as const;
const BUNDLED_POOL_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');
const ALICE = { id: 'fk:aaaaaaaaaaaaaaaa', name: 'alice', userId: 'uid-alice' };
const BOB = { id: 'fk:bbbbbbbbbbbbbbbb', name: 'bob', userId: 'uid-bob' };

/** Every synchronous `fs` call `body` makes, by name: what would hold the loop on a stalled disk. */
function syncFsCallsDuring(body: () => void): string[] {
	const calls: string[] = [];
	const names = Object.keys(fs).filter((name) => name.endsWith('Sync') && typeof (fs as unknown as Record<string, unknown>)[name] === 'function');
	const real = names.map((name) => [name, (fs as unknown as Record<string, unknown>)[name]] as const);
	for (const [name, original] of real) {
		(fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
			calls.push(name);
			return (original as (...a: unknown[]) => unknown)(...args);
		};
	}
	syncBuiltinESMExports();
	try {
		body();
	} finally {
		for (const [name, original] of real) (fs as unknown as Record<string, unknown>)[name] = original;
		syncBuiltinESMExports();
	}
	return calls;
}

/** Every synchronous write call takes `STALL_MS` while `body` runs: what a saturated btrfs did. */
function withStalledDisk<T>(body: () => T): { value: T; ms: number } {
	const real = SYNC_WRITES.map((name) => [name, fs[name]] as const);
	for (const [name, original] of real) {
		(fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
			const until = Date.now() + STALL_MS;
			while (Date.now() < until) {
				// The disk, not answering: the loop is held exactly as a blocking syscall holds it.
			}
			return (original as (...a: unknown[]) => unknown)(...args);
		};
	}
	syncBuiltinESMExports();
	const started = Date.now();
	try {
		const value = body();
		return { value, ms: Date.now() - started };
	} finally {
		for (const [name, original] of real) (fs as unknown as Record<string, unknown>)[name] = original;
		syncBuiltinESMExports();
	}
}

const dirs: string[] = [];
const tempDir = async (): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-off-loop-'));
	dirs.push(dir);
	return dir;
};
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

let cube: CubePool;
beforeAll(() => {
	const load = loadPool(BUNDLED_POOL_FIXTURE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	cube = load.pool;
});

describe('a room mutation', () => {
	it('makes no synchronous filesystem call, whatever it changes', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Counted', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('not made');
		const id = made.room.id;
		const perMutation: Record<string, string[]> = {
			join: syncFsCallsDuring(() => void lobby.join(id, BOB)),
			ready: syncFsCallsDuring(() => void lobby.setReady(id, BOB.id, true)),
			sit: syncFsCallsDuring(() => void lobby.sitSeat(id, ALICE.id, 0)),
			stand: syncFsCallsDuring(() => void lobby.standSeat(id, ALICE.id)),
			state: syncFsCallsDuring(() => void lobby.setPlayerState(id, BOB.id, { deck: 'mine' })),
			leave: syncFsCallsDuring(() => void lobby.leave(id, BOB.id)),
			create: syncFsCallsDuring(() => void lobby.create(BOB, { name: 'Second', gameType: 'draft', clientMode: 'builtin' })),
		};
		expect(perMutation).toEqual(Object.fromEntries(Object.keys(perMutation).map((k) => [k, []])));
		await lobby.flushed();
	});

	it('is serialized once, with no copy of the room made first', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const made = lobby.create(ALICE, { name: 'Uncopied', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('not made');
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		const clone = vi.spyOn(globalThis, 'structuredClone');
		try {
			expect(lobby.setReady(made.room.id, BOB.id, true)).toBe(true);
			expect(clone).not.toHaveBeenCalled();
		} finally {
			clone.mockRestore();
		}
		await lobby.flushed();
	});

	it('asked to shut down the moment after it, is on disk once the drain resolves', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const made = lobby.create(ALICE, { name: 'Before', gameType: 'constructed-1v1', clientMode: 'builtin' });
		if (!made.ok) throw new Error('not made');
		expect(lobby.join(made.room.id, BOB).ok).toBe(true);
		expect(lobby.setReady(made.room.id, BOB.id, true)).toBe(true);
		// The SIGTERM path: the rooms plugin's drain awaits exactly this, with nothing between.
		await lobby.flushed();
		const file = join(dir, `${Buffer.from(made.room.id, 'utf8').toString('base64url')}.json`);
		const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { members: { participantId: string; app: { ready: boolean } | null }[] };
		expect(saved.members.find((m) => m.participantId === BOB.id)?.app?.ready).toBe(true);
	});

	it('is on disk after the exit path, with no wait at all', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		await lobby.flushed();
		const { value: made } = withStalledDisk(() => lobby.create(ALICE, { name: 'Crashing', gameType: 'constructed-1v1', clientMode: 'builtin' }));
		if (!made.ok) throw new Error('not made');
		withStalledDisk(() => lobby.join(made.room.id, BOB));
		// A crash or `process.exit`: the writer's exit handler, synchronous, before anything async ran.
		snapshotWriter().drainSync();
		const file = join(dir, `${Buffer.from(made.room.id, 'utf8').toString('base64url')}.json`);
		const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { members: { participantId: string }[] };
		expect(saved.members.map((m) => m.participantId)).toEqual([ALICE.id, BOB.id]);
		await lobby.flushed();
	});
});

describe('a write on a stalled disk', () => {
	it('a room made in the lobby returns before its file is on disk, and is there once the writer is idle', async () => {
		const dir = await tempDir();
		const lobby = await openLobby({ dir });
		const { value: made, ms } = withStalledDisk(() => lobby.create(ALICE, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' }));
		if (!made.ok) throw new Error('not made');
		expect(ms).toBeLessThan(STALL_MS / 2);
		await snapshotWriter().idle();
		expect((await new FileRoomStore(dir).load(made.room.id))?.app).toMatchObject({ name: 'Cube night' });
	});

	it('a dealt draft returns before its snapshot is on disk, and a restart finds it once the writer is idle', async () => {
		const dir = await tempDir();
		const presence = createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 });
		const first = createDraftRooms({ presence, ...singlePoolResolver(cube), storeDir: dir });
		const { ms } = withStalledDisk(() => first.open('pod-stall'));
		expect(ms).toBeLessThan(STALL_MS / 2);
		await snapshotWriter().idle();
		expect(createDraftRooms({ presence, ...singlePoolResolver(cube), storeDir: dir }).find('pod-stall')).toBeDefined();
	});
});
