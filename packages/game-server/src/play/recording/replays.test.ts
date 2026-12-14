/**
 * The replays route for a game that is not Magic: three seats and a `game` of the game's own, recorded
 * by the real writer into a real directory, listed and served through the game's own hooks. Magic's
 * route (`games/magic/server/src/http/replays.test.ts`) holds every body Magic serves; this holds
 * what the route does for any other game.
 */
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as edgeMod from '../../edge-auth.ts';
import { httpCall } from '../../http-call.testing.ts';
import { closeListened, listenApp } from '../../listen.testing.ts';
import type { People, Person } from '../../people.ts';
import { tempDirs } from '../../temp-dirs.testing.ts';
import { recordingChanged } from './changes.ts';
import { attachReplays, REPLAY_INDEX_FILE, type ReplayHooks, type ReplaysDeps } from './replays.ts';
import { ACTIONS_SUFFIX, PUBLIC_SUFFIX } from './retention.ts';
import { createMatchRecordingWriter, readLines, writeLines, type RecordedHeader } from './writer.ts';

vi.hoisted(() => {
	process.env.EDGE_AUTH_SECRET = 'test-edge-auth-secret';
	delete process.env.CARDTABLE_INSECURE_NO_EDGE_AUTH;
});

const recordingsDir = tempDirs('game-server-replays-test-');
afterEach(closeListened);

/** A toy game's own part of a header: the board's size and each seat's token. */
interface ToyGame {
	board: number;
	tokens: string[];
	/** What its replay would warm: never in a list row. */
	sprites: string[];
}
const toy = (header: RecordedHeader): ToyGame => header.game as ToyGame;

const TOY_HOOKS: ReplayHooks = {
	served: (header) => ({ game: 'toy', matchId: header.matchId, seats: header.seats.map((s) => s.name), board: toy(header).board, sprites: toy(header).sprites }),
	row: (header) => ({ names: header.seats.map((s) => s.name), tokens: toy(header).tokens }),
	bodyVersion: 7,
};

type Seat = { name: string; ai: boolean };
const PEOPLE: Seat[] = [
	{ name: 'Ari', ai: false },
	{ name: 'Bo', ai: false },
	{ name: 'Cy', ai: false },
];
const WITH_AI: Seat[] = [
	{ name: 'Ari', ai: false },
	{ name: 'Bot', ai: true },
	{ name: 'Cy', ai: false },
];

/** A finished three-seat match, as the recorder leaves it: two frames ten seconds apart, and seat 2's holder kept on the end line. */
async function finished(dir: string, matchId: string, seats: Seat[], startedAt: string): Promise<void> {
	const writer = createMatchRecordingWriter({
		dir,
		matchId,
		actionsHeader: { matchId, roomId: 'r-toy', server: 's', startedAt, spec: { seats }, game: { rules: 'toy-1' } },
		publicHeader: { matchId, roomId: 'r-toy', seats, game: { board: 9, tokens: ['red', 'green', 'blue'], sprites: ['s-1', 's-2'] } satisfies ToyGame, startedAt },
	});
	writer.publicEnv({ at: 1_000, env: { move: 1 } });
	writer.publicEnv({ at: 11_000, env: { move: 2 } });
	await writer.finish({ endedAt: '2026-01-01T00:10:00.000Z', reason: 'game-over' }, { endedAt: '2026-01-01T00:10:00.000Z', winner: 2, seats: [{ seat: 2, claimed: true, playerId: 2, userId: 'uid-cy' }] });
}

async function openApp(dir: string, extra: Partial<ReplaysDeps> = {}): Promise<string> {
	const app = express();
	app.use(edgeMod.edgeProvenance);
	app.use(edgeMod.requireMinTier);
	const api = express.Router();
	attachReplays(api, { dir, isTesting: () => false, ...TOY_HOOKS, ...extra });
	app.use('/api', api);
	return (await listenApp(app)).base;
}

const get = (base: string, path: string) => httpCall(base, 'GET', path).then(({ status, body, headers }) => ({ status, body, cache: headers.get('cache-control') }));
const ids = async (base: string, path: string): Promise<string[]> => ((await get(base, path)).body.replays as { matchId: string }[]).map((r) => r.matchId);

describe("a game's replays, through its own hooks", () => {
	it('lists a three-seat recording with the fields its row hook names, and the route its own', async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		const base = await openApp(dir);
		const { status, body, cache } = await get(base, '/api/replays');
		expect(status).toBe(200);
		expect(cache).toBe('private, max-age=15');
		expect(body).toEqual({
			replays: [{ matchId: 'm-toypeople1', roomId: 'r-toy', names: ['Ari', 'Bo', 'Cy'], tokens: ['red', 'green', 'blue'], startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:10:00.000Z', winner: 2, source: 'stream', pace: { envs: 2, durationMs: 10_000, waitMs: 10_000 } }],
		});
	});

	it('serves the header its served hook makes, kept for good only under its own body version', async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		const base = await openApp(dir);
		const current = await get(base, '/api/replays/m-toypeople1?v=7');
		expect(current.status).toBe(200);
		expect(current.cache).toBe('private, max-age=31536000, immutable');
		expect(current.body).toEqual({
			header: { game: 'toy', matchId: 'm-toypeople1', seats: ['Ari', 'Bo', 'Cy'], board: 9, sprites: ['s-1', 's-2'] },
			envs: [
				{ at: 1_000, env: { move: 1 } },
				{ at: 11_000, env: { move: 2 } },
			],
			presence: [],
			relays: [],
			end: { t: 'end', endedAt: '2026-01-01T00:10:00.000Z', winner: 2, seats: [{ seat: 2, claimed: true, playerId: 2 }] },
		});
		const older = await get(base, '/api/replays/m-toypeople1?v=6');
		expect(older.cache, 'another version revalidates').toBe('private, no-cache');
		expect(older.body).toEqual(current.body);
	});

	it('humans=only reads every seat: one AI seat in three keeps a game off the list', async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		await finished(dir, 'm-toyvsai001', WITH_AI, '2026-01-01T00:00:01.000Z');
		const base = await openApp(dir);
		expect(await ids(base, '/api/replays')).toEqual(['m-toyvsai001', 'm-toypeople1']);
		expect(await ids(base, '/api/replays?humans=only')).toEqual(['m-toypeople1']);
	});

	it('hands the row hook each seat as its holder is named now', async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		const people: People = {
			resolve: async (userIds) => new Map(userIds.filter((id) => id === 'uid-cy').map((id): [string, Person] => [id, { name: 'Cyrus', sprite: null, look: undefined }])),
			peek: () => undefined,
		};
		const base = await openApp(dir, { people });
		expect(((await get(base, '/api/replays')).body.replays as { names: string[] }[])[0]!.names).toEqual(['Ari', 'Bo', 'Cyrus']);
		expect((await get(base, '/api/replays/m-toypeople1/people')).body).toEqual({ people: { 2: { name: 'Cyrus' } } });
	});
});

describe('a restart reads only the recordings that changed while the server was down (#346)', () => {
	/** A boot of the route on `dir`, and what its index said when it was built. */
	async function boot(dir: string, extra: Partial<ReplaysDeps> = {}): Promise<{ base: string; built: { recordings: number; read: number } }> {
		const logged: Record<string, unknown>[] = [];
		const base = await openApp(dir, { log: (entry) => void logged.push(entry), ...extra });
		// Every route awaits the boot index, which logs once it is built and saved.
		expect((await get(base, '/api/replays/stored?ids=m-00000000')).status).toBe(200);
		const built = logged.find((e) => e.evt === 'replay-index-built') as { recordings: number; read: number };
		return { base, built };
	}
	const list = async (base: string): Promise<unknown> => (await get(base, '/api/replays?limit=100')).body.replays;

	it('reads nothing a second time: the list after a restart is the list before it', async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		await finished(dir, 'm-toyvsai001', WITH_AI, '2026-01-01T00:00:01.000Z');
		const first = await boot(dir);
		expect(first.built).toMatchObject({ recordings: 2, read: 2 });
		const second = await boot(dir);
		expect(second.built).toMatchObject({ recordings: 2, read: 0 });
		expect(await list(second.base)).toEqual(await list(first.base));
	});

	it('reads again a recording rewritten while it was down, and drops one removed', async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		await finished(dir, 'm-toyvsai001', WITH_AI, '2026-01-01T00:00:01.000Z');
		await boot(dir);
		const path = join(dir, `m-toypeople1${PUBLIC_SUFFIX}`);
		const lines = (await readLines(path)).map((l) => JSON.parse(l) as Record<string, unknown>);
		lines[lines.length - 1] = { ...lines[lines.length - 1], winner: 0 };
		await writeLines(path, lines);
		await rm(join(dir, `m-toyvsai001${PUBLIC_SUFFIX}`));
		await rm(join(dir, `m-toyvsai001${ACTIONS_SUFFIX}`));
		const after = await boot(dir);
		expect(after.built).toMatchObject({ recordings: 1, read: 1 });
		expect(await list(after.base)).toMatchObject([{ matchId: 'm-toypeople1', winner: 0 }]);
	});

	it("decides at boot whether it can rebuild a recording only its action log names: a deploy's new Forge changes the answer, not the file", async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		await rm(join(dir, `m-toypeople1${PUBLIC_SUFFIX}`));
		// `/stored` answers from the row's source alone: the toy game's row hook draws no row without a stream's `game`.
		const stored = async (base: string): Promise<unknown> => (await get(base, '/api/replays/stored?ids=m-toypeople1')).body.stored;
		const rebuild = async (): Promise<null> => null;
		const before = await boot(dir, { canRebuild: () => false, rebuild });
		expect(await stored(before.base), 'a recording this server cannot play is not offered').toEqual([]);
		const after = await boot(dir, { canRebuild: () => true, rebuild });
		expect(after.built).toMatchObject({ recordings: 1, read: 0 });
		expect(await stored(after.base)).toEqual(['m-toypeople1']);
	});

	it('reads the whole directory again over a saved index it cannot read, and saves a good one', async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		await boot(dir);
		await writeFile(join(dir, REPLAY_INDEX_FILE), '{"v":1,"rows":[');
		expect((await boot(dir)).built).toMatchObject({ recordings: 1, read: 1 });
		expect((await boot(dir)).built).toMatchObject({ recordings: 1, read: 0 });
	});

	it("keeps an erased userId out of the saved index once the erase's notice settles", async () => {
		const dir = await recordingsDir();
		await finished(dir, 'm-toypeople1', PEOPLE, '2026-01-01T00:00:00.000Z');
		await boot(dir);
		expect(await readFile(join(dir, REPLAY_INDEX_FILE), 'utf8')).toContain('uid-cy');
		// As `erase/recordings.ts` rewrites it: the seat's userId gone from the end line, then the notice awaited.
		const path = join(dir, `m-toypeople1${PUBLIC_SUFFIX}`);
		const lines = (await readLines(path)).map((l) => JSON.parse(l) as Record<string, unknown>);
		lines[lines.length - 1] = { ...lines[lines.length - 1], seats: [{ seat: 2, claimed: true, playerId: 2 }] };
		await writeLines(path, lines);
		await recordingChanged(dir, 'm-toypeople1');
		expect(await readFile(join(dir, REPLAY_INDEX_FILE), 'utf8')).not.toContain('uid-cy');
	});
});
