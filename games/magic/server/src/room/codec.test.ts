/**
 * Saved rooms as prod and PPE hold them, read and written through the lobby's own codec (`openLobby`).
 * `fixtures/codec-v1/` holds rooms app version 1 wrote (before 2026-11-13: a testing room is never
 * swept, so both state dirs still hold some); `fixtures/codec-v2/` rooms as the build before this one
 * wrote them (version 2, with copies of the version-1 places beside it that this build neither reads
 * nor writes). Each is copied from the prod and PPE state dirs with every account and participant id
 * replaced by a stable fake, every room name by a placeholder, and the timestamps kept.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileRoomStore, type RoomSnapshot } from '@wolffm/rooms-server/store';
import { MAGIC_ROOM_STORED_KEYS } from '@hadoku/shared';
import { externalGameSpec } from '@hadoku/platform-wire/external-game-spec';
import { registerGameType } from '@hadoku/platform-wire/game-type-spec';
import { EXTERNAL_GAMES } from '@hadoku/game-ui/rooms/external-games-config.ts';

import { openLobby } from './lobby.ts';

const fixturesOf = (version: string) => {
	const dir = join(import.meta.dirname, 'fixtures', `codec-${version}`);
	return readdirSync(dir)
		.filter((f) => f.endsWith('.json'))
		.sort()
		.map((file) => ({ file: `${version}/${file}`, snapshot: JSON.parse(readFileSync(join(dir, file), 'utf8')) as RoomSnapshot }));
};
const v1 = fixturesOf('v1');
const v2 = fixturesOf('v2');

/** Bomberman's room type, built the way the site builds every external game (`externalGameSpec`). */
const bomberman = EXTERNAL_GAMES.find((g) => g.id === 'bomberman')!;
beforeAll(() => registerGameType(externalGameSpec(bomberman, { label: 'Bomberman', seats: { min: 2, max: 10 }, seatRejoinGraceMs: 120_000 })));

const CAROL = { id: 'fk:cccccccccccccccc', name: 'carol', userId: 'uid-carol' };
type Raw = Record<string, unknown> & { game: Record<string, unknown> };

const dirs: string[] = [];
async function storeOf(snapshots: readonly RoomSnapshot[]): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-codec-test-'));
	dirs.push(dir);
	const store = new FileRoomStore(dir);
	for (const s of snapshots) store.saveSync(s);
	return dir;
}
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function restore(snapshots: readonly RoomSnapshot[]) {
	const dir = await storeOf(snapshots);
	const events: Record<string, unknown>[] = [];
	const lobby = await openLobby({ dir, log: (e) => events.push(e), defaultFormat: 'fixed-format', now: () => 1_800_000_000_000 });
	expect(events.filter((e) => e.event === 'room-quarantined')).toEqual([]);
	return { lobby, dir, events };
}

/** `snapshot` restored, a member joined (any change writes the room), and the file this build wrote for it. */
async function rewritten(snapshot: RoomSnapshot) {
	const { lobby, dir } = await restore([snapshot]);
	expect(lobby.join(snapshot.roomId, CAROL).ok).toBe(true);
	await lobby.flushed();
	return { view: lobby.get(snapshot.roomId), written: (await new FileRoomStore(dir).load(snapshot.roomId))! };
}

describe('the fixtures', () => {
	it('hold every game type and mode, a pod, a tournament, a scenario and a bomberman room, in both versions prod holds', () => {
		const apps = v1.map(({ snapshot }) => snapshot.app as Record<string, unknown>);
		expect(v1.every(({ snapshot }) => snapshot.appVersion === 1)).toBe(true);
		expect(new Set(apps.map((a) => `${String(a.gameType)}/${String(a.mode)}`))).toEqual(new Set(['draft/null', 'constructed-1v1/classic', 'constructed-1v1/gauntlet']));
		expect(apps.some((a) => a.pod !== null && a.gameType === 'draft')).toBe(true);
		expect(apps.some((a) => a.pod !== null && a.gameType === 'constructed-1v1')).toBe(true);
		expect(apps.some((a) => typeof a.scenario === 'string')).toBe(true);
		expect(v2.every(({ snapshot }) => snapshot.appVersion === 2 && Array.isArray((snapshot.app as Raw).seats))).toBe(true);
		expect(v2.map(({ snapshot }) => (snapshot.app as Raw).gameType).sort()).toEqual(['bomberman', 'constructed-1v1', 'constructed-1v1', 'constructed-1v1', 'draft']);
	});
});

describe.each([...v1, ...v2])('$file', ({ snapshot }) => {
	it('restores, and the version-2 file this build writes for it restores to the same room', async () => {
		const { view, written } = await rewritten(snapshot);
		expect(view).toBeDefined();
		expect(written.appVersion).toBe(2);
		const again = await restore([written]);
		// A name is never stored (R12): Carol's next request names her again.
		again.lobby.rename(CAROL);
		expect(again.lobby.get(snapshot.roomId)).toEqual(view);
	});

	it('is written with nothing beside the version-2 shape', async () => {
		const { written } = await rewritten(snapshot);
		const app = written.app as Raw;
		expect(Object.keys(app).filter((k) => ['settings', 'tables', 'matches', 'matchId'].includes(k))).toEqual([]);
		expect(Object.keys(app.game)).not.toContain('podSeats');
		expect(Array.isArray(app.seats)).toBe(true);
	});
});

/** `podSeats` is the seats now; a restored room's plan verdict is judged again (`restored`), so it is written null. */
const SET_ASIDE = ['podSeats', 'planVerdict'];

describe.each(v1)('$file', ({ snapshot }) => {
	it("is written with version 1's Magic fields, settings, tables and matches under game, and its podSeats as the seats", async () => {
		const raw = snapshot.app as Record<string, unknown>;
		const { written } = await rewritten(snapshot);
		const app = written.app as Raw;
		const magic = Object.fromEntries(Object.entries(raw).filter(([k]) => (MAGIC_ROOM_STORED_KEYS as readonly string[]).includes(k) && !SET_ASIDE.includes(k)));
		expect(Object.keys(magic).length).toBeGreaterThan(0);
		expect(app.game).toMatchObject(magic);
		expect((app.game.tables as { id: string }[]).map((t) => t.id)).toEqual((raw.tables as { id: string }[]).map((t) => t.id));
		expect(app.game.matches).toEqual(raw.matches);
		// Carol's join may have sat her on an open seat.
		expect((app.seats as (string | null)[]).map((seat) => (seat === CAROL.id ? null : seat))).toEqual(raw.podSeats);
		expect(Object.keys(app).filter((k) => (MAGIC_ROOM_STORED_KEYS as readonly string[]).includes(k))).toEqual([]);
	});
});

describe('a Classic room on Free pick, written while Free play was its switch', () => {
	const { snapshot } = v2.find((f) => f.file === 'v2/classic-free-pick.json')!;

	it('is stored as Classic on the free pool', () => {
		expect((snapshot.app as Raw).game).toMatchObject({ mode: 'classic', modeOptions: {}, format: 'free' });
	});

	it('reads back as a Free play room, on the same pool, and is written as one', async () => {
		const { view, written } = await rewritten(snapshot);
		expect(view!.game).toMatchObject({ mode: 'freeplay', modeOptions: {}, format: 'free' });
		expect((written.app as Raw).game).toMatchObject({ mode: 'freeplay', modeOptions: {}, format: 'free' });
	});
});

describe('a restored room', () => {
	it("carries Magic's fields only under game", async () => {
		const { lobby } = await restore([v1[0]!.snapshot]);
		const view = lobby.get(v1[0]!.snapshot.roomId)!;
		expect(Object.keys(view).filter((key) => key in view.game!)).toEqual([]);
	});

	it("seats a bomberman room through the platform's game seats", async () => {
		const { snapshot } = v2.find((f) => f.file === 'v2/bomberman.json')!;
		const seats = (snapshot.app as Raw).seats as (string | null)[];
		const { lobby } = await restore([snapshot]);
		const [alice, bob] = seats as [string, string];
		const carol = snapshot.members.map((m) => m.participantId).find((id) => !seats.includes(id))!;
		expect(lobby.gameSeatOf(snapshot.roomId, alice)).toBe(0);
		expect(lobby.gameSeatOf(snapshot.roomId, bob)).toBe(1);
		// The member who stood is watching; the AI's seat is nobody's.
		expect(lobby.gameSeatOf(snapshot.roomId, carol)).toBeNull();
		expect(lobby.get(snapshot.roomId)!.seats).toEqual(seats.map((s) => (s === 'ai' ? null : s)));
		// Sitting takes the platform's first open seat.
		expect(lobby.sitSeat(snapshot.roomId, carol).ok).toBe(true);
		expect(lobby.gameSeatOf(snapshot.roomId, carol)).toBe(2);
	});
});

describe('app codec versions it does not read', () => {
	const { snapshot } = v1[0]!;

	it.each([0, 3])('quarantines a room saved under app version %i', async (appVersion) => {
		const events: Record<string, unknown>[] = [];
		const lobby = await openLobby({ dir: await storeOf([{ ...snapshot, appVersion }]), log: (e) => events.push(e) });
		expect(lobby.get(snapshot.roomId)).toBeUndefined();
		expect(events).toContainEqual({ event: 'room-quarantined', roomId: snapshot.roomId, reason: expect.stringContaining('app version is not one this build reads') });
	});

	it('quarantines a version-2 room with no game blob, and one missing a field this build always writes', async () => {
		const { written } = await rewritten(snapshot);
		const { game, ...flat } = written.app as Raw;
		const { plan: _plan, ...noPlan } = game;
		const events: Record<string, unknown>[] = [];
		const lobby = await openLobby({
			dir: await storeOf([
				{ ...written, roomId: 'r-nogame00001', roomKey: 'r-nogame00001', app: flat },
				{ ...written, roomId: 'r-noplan00001', roomKey: 'r-noplan00001', app: { ...flat, game: noPlan } },
			]),
			log: (e) => events.push(e),
		});
		expect(lobby.list()).toEqual([]);
		expect(events).toContainEqual({ event: 'room-quarantined', roomId: 'r-nogame00001', reason: expect.stringContaining('app.game is not an object') });
		expect(events).toContainEqual({ event: 'room-quarantined', roomId: 'r-noplan00001', reason: expect.stringContaining('app.game.plan') });
	});
});
