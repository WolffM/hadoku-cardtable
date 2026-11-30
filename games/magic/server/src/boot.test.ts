/*
 * A restart gives back every room the way it was left: one server state with every kind of room in
 * flight, booted again by the function `index.ts` boots with (`restoreRooms`), over the same data
 * directories.
 *
 * The 2026-10-23 restarts reset two constructed tournaments mid-round (r-c1eb7fcaa5d7 in round 2,
 * r-228e5e39987e): `releaseLostDrafts` took a tournament for a draft that had not come back. Each
 * step of the boot had its own restart test; none ran the steps together, which is what this does.
 *
 * A live match is handed to the next process by play (`shutdown-matches handed`); what is checked
 * here is that the room still points at it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { standAll } from './room/testing-seats.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Server as SocketIOServer } from 'socket.io';
import { seatOf } from '@wolffm/rooms-protocol';
import { packOf, pick, runBots } from '@hadoku/draft';
import { GAUNTLET_SNAKE, type DraftCard, type GauntletSeatIndex } from '@hadoku/shared';

import { restoreRooms, sweepRooms, type RestoredRooms, type SweptMatch } from './boot.ts';
import { DEFAULT_PLAN, joinDraftRoom, leaveDraftRoom, stateOf } from './room/draftRooms.ts';
import { singlePoolResolver } from './room/draftRooms.testing.ts';
import { act, drawGauntlet, newGauntlet, startBanpick, type GauntletEraPool, type GauntletState } from './room/gauntlet.ts';
import { GAME_DRAWN_AFTER_MS, openLobby, type Lobby } from './room/lobby.ts';
import { UNNAMED } from '@hadoku/game-server/room/constants';
import type { GameHooks } from './room/pods.ts';
import { participantHandle } from '@hadoku/game-server/room/identity';
import { loadPool, type CubePool } from './room/pool.ts';
import { attachDraftSocket, createSeatPresence, SEAT_RELEASE_MS } from './room/socket.js';
import { magicView } from './room/magic-view.js';

/** A throwaway presence tracker — this file never exercises a disconnect grace (`disconnectGraceMs` stays 0 everywhere here), so one instance shared by every `createDraftRooms` call in this file is inert, never a second REAL tracker. */
const testPresence = createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 });

const CUBE_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../games/magic/ui/src/draft/pool.json');

const ALICE = { id: 'fk:1111111111111111', name: 'user-alice', userId: 'uid-user-alice' };
const BOB = { id: 'fk:2222222222222222', name: 'user-bob', userId: 'uid-user-bob' };
const CAROL = { id: 'fk:3333333333333333', name: 'user-carol', userId: 'uid-user-carol' };
const EVERYONE = [ALICE, BOB, CAROL];

const dirs: string[] = [];
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

function cubePool(): CubePool {
	const load = loadPool(CUBE_FILE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	return load.pool;
}

/** The checks `http/routes.ts` installs, answered the same way on both sides of the restart. */
const CHECKS: GameHooks = {
	draftComplete: () => true,
	built: () => true,
	seatState: (_podId, memberId) => ({ seatedFor: memberId }),
	holdsSeriesDeck: () => true,
	roundNamesOf: () => ['cube', 'cube', 'cube'],
	hasLegalSeatDeck: () => true,
	currentTournamentDeck: (_roomId, entrant) => ({ deckOf: entrant }),
	seatTournamentDeck: () => undefined,
};

const VERDICT = { ok: true, cards: 1 } as const;

/** The server's own boot, over `roomsDir`/`draftsDir`. */
async function boot(roomsDir: string, draftsDir: string, cube: CubePool): Promise<RestoredRooms> {
	const restored = await restoreRooms({
		lobby: { dir: roomsDir, checkPlan: async () => VERDICT },
		drafts: { ...singlePoolResolver(cube), storeDir: draftsDir, presence: testPresence },
		log: () => undefined,
	});
	restored.lobby.useGameType('constructed-1v1', CHECKS);
	restored.lobby.useGameType('draft', CHECKS);
	return restored;
}

function era(id: string): GauntletEraPool {
	return {
		id,
		family: 'standard',
		title: `standard ${id}`,
		decks: Array.from({ length: 12 }, (_, i) => `${id}-d${i}`),
	};
}

function seeded(seed = 7): () => number {
	let s = seed;
	return () => {
		s = (s * 1103515245 + 12345) % 2 ** 31;
		return s / 2 ** 31;
	};
}

function gauntletInBanpick(players: [string, string]): GauntletState {
	const drawn = drawGauntlet(newGauntlet(), {
		players: [
			{ memberId: players[0], name: players[0] },
			{ memberId: players[1], name: players[1] },
		],
		eras: [era('2022-04-29')],
		now: 1_760_000_000_000,
		options: {},
		random: seeded(),
	});
	if (!drawn.ok) throw new Error(drawn.reason);
	const banpick = startBanpick(drawn.state);
	// One act in: a banpick part played.
	const step = GAUNTLET_SNAKE[0]!;
	const seat = (step.player === 'p1' ? banpick.first : 1 - banpick.first!) as GauntletSeatIndex;
	const open = banpick.decks.filter((_, i) => banpick.marks[i] === null);
	const out = act(banpick, seat, step.act, open[0]!);
	if (!out.ok) throw new Error(out.reason);
	return out.state;
}

function gauntletInChoose(players: [string, string]): GauntletState {
	let s = gauntletInBanpick(players);
	while (s.phase === 'banpick') {
		const step = GAUNTLET_SNAKE[s.stepIndex]!;
		const seat = (step.player === 'p1' ? s.first : 1 - s.first!) as GauntletSeatIndex;
		const out = act(s, seat, step.act, s.decks.filter((_, i) => s.marks[i] === null)[0]!);
		if (!out.ok) throw new Error(out.reason);
		s = out.state;
	}
	expect(s.phase).toBe('choose');
	return s;
}

function created(lobby: Lobby, name: string, options: Omit<Parameters<Lobby['create']>[1], 'name'>): string {
	const made = lobby.create(ALICE, { ...options, name });
	if (!made.ok) throw new Error(`create ${name}: ${made.reason}`);
	for (const m of [BOB, CAROL]) expect(lobby.join(made.room.id, m).ok).toBe(true);
	return made.room.id;
}

/** A draft room ready to deal: everyone ready, the open seats AI, the plan checked. */
function readyDraft(lobby: Lobby, name: string, sit: boolean): string {
	const id = created(lobby, name, { gameType: 'draft', clientMode: 'builtin' });
	if (sit) for (const [i, m] of EVERYONE.entries()) expect(lobby.sitSeat(id, m.id, i)).toMatchObject({ ok: true });
	for (const m of EVERYONE) expect(lobby.setReady(id, m.id, true)).toBe(true);
	(lobby.get(id)?.game!.pod?.seats ?? []).forEach((occupant, seat) => {
		if (occupant === null) expect(lobby.aiSeat(id, ALICE.id, seat, true)).toMatchObject({ ok: true });
	});
	lobby.setPodPlan(id, ALICE.id, DEFAULT_PLAN, VERDICT);
	expect(lobby.startDraft(id, ALICE.id)).toMatchObject({ ok: true });
	return id;
}

function firstTable(lobby: Lobby, roomId: string): string {
	return magicView(lobby.get(roomId))!.tables[0]!.id;
}

/** A Constructed tournament, mid-round: its round dealt and a game live at its first table. */
function tournament(lobby: Lobby, name: string, mode: 'classic' | 'gauntlet' | 'random', seated: 'humans' | 'vs-ai'): string {
	const id = created(lobby, name, {
		gameType: 'constructed-1v1',
		clientMode: 'builtin',
		mode: mode === 'random' ? { mode: 'random', modeOptions: { pool: 'full' } } : { mode, modeOptions: {} },
	});
	expect(
		lobby.setSettings(id, ALICE.id, {
			tournament: true,
			tournamentDecks: mode === 'gauntlet' ? 'per-round' : 'locked',
		}),
	).toMatchObject({ ok: true });
	standAll(lobby, id);
	expect(lobby.sitSeat(id, ALICE.id, 0)).toMatchObject({ ok: true });
	if (seated === 'humans') expect(lobby.sitSeat(id, BOB.id, 1)).toMatchObject({ ok: true });
	else expect(lobby.aiSeat(id, ALICE.id, 1, true)).toMatchObject({ ok: true });
	for (const m of seated === 'humans' ? [ALICE, BOB] : [ALICE]) if (lobby.get(id)!.game!.draftStartedAt === null) lobby.setReady(id, m.id, true);
	// A complete field of legal decks locks itself (ruling 7); otherwise the leader starts it.
	if (lobby.get(id)!.game!.draftStartedAt === null) expect(lobby.startDraft(id, ALICE.id)).toMatchObject({ ok: true });
	expect(lobby.get(id)!.game!.pod?.phase).toBe('rounds');
	const pairing = lobby.get(id)!.game!.pod!.pairings[0]!;
	if (mode === 'gauntlet') {
		const players = pairing.players as [string, string];
		expect(lobby.setGauntlet(id, gauntletInChoose(players), pairing.tableId)).toBe(true);
	}
	expect(lobby.setTableMatch(id, pairing.tableId, `m-${name}`)).toBe(true);
	return id;
}

describe('a restart gives every room in flight back the way it was left', () => {
	it('draft rooms, pods in rounds, tournaments of every mode, Gauntlet tables, a Bo3 between games and a live match', async () => {
		const cube = cubePool();
		const roomsDir = await mkdtemp(join(tmpdir(), 'cardtable-boot-rooms-'));
		const draftsDir = await mkdtemp(join(tmpdir(), 'cardtable-boot-drafts-'));
		dirs.push(roomsDir, draftsDir);
		const before = await boot(roomsDir, draftsDir, cube);
		const { lobby } = before;
		const drafts = before.draftRooms!;
		const rooms: Record<string, string> = {};

		// A draft mid-pick: dealt, Alice seated, one pick made and the bots caught up.
		rooms.draftMidPick = readyDraft(lobby, 'draft-mid-pick', false);
		const pod = drafts.open(rooms.draftMidPick);
		const seat = joinDraftRoom(pod, 'sock-alice', ALICE.id, 'friend').seat;
		if (seat === null) throw new Error('alice was not seated');
		const picked = pick(stateOf(pod), seat, (packOf(stateOf(pod), seat)[0] as DraftCard).cardId);
		if (!picked.ok) throw new Error(picked.reason);
		pod.app.state = runBots(picked.state).state;

		// A draft pod in its rounds: drafted, built, round 1 dealt and a game live.
		rooms.podRounds = readyDraft(lobby, 'pod-rounds', true);
		drafts.open(rooms.podRounds);
		for (const m of EVERYONE) expect(lobby.playPod(rooms.podRounds, m.id)).toMatchObject({ ok: true });
		expect(lobby.get(rooms.podRounds)!.game!.pod!.phase).toBe('rounds');
		const podTable = lobby.get(rooms.podRounds)!.game!.pod!.pairings[0]!.tableId;
		expect(lobby.setTableMatch(rooms.podRounds, podTable, 'm-pod-rounds')).toBe(true);

		// Constructed tournaments mid-round, in every mode, and one against the AI.
		rooms.classicTournament = tournament(lobby, 'classic-tournament', 'classic', 'humans');
		rooms.gauntletTournament = tournament(lobby, 'gauntlet-tournament', 'gauntlet', 'humans');
		rooms.randomTournament = tournament(lobby, 'random-tournament', 'random', 'humans');
		rooms.vsAiTournament = tournament(lobby, 'vs-ai-tournament', 'classic', 'vs-ai');
		// A finished tournament: its result carries its games' lengths, and the standings their median.
		rooms.timedTournament = tournament(lobby, 'timed-tournament', 'classic', 'humans');
		const timedTable = lobby.get(rooms.timedTournament)!.game!.pod!.pairings[0]!.tableId;
		expect(lobby.recordGameResult(rooms.timedTournament, timedTable, { matchId: 'm-timed-tournament', winner: 0 }).ok).toBe(true);
		expect(lobby.setTableMatch(rooms.timedTournament, timedTable, 'm-timed-2')).toBe(true);
		expect(lobby.recordGameResult(rooms.timedTournament, timedTable, { matchId: 'm-timed-2', winner: 0 }).ok).toBe(true);
		expect(lobby.get(rooms.timedTournament)!.game!.pod!.results[0]!.gameMs).toHaveLength(2);
		expect(lobby.get(rooms.timedTournament)!.game!.pod!.standings[0]!.medianGameMs).not.toBeNull();

		// Gauntlet tables in banpick and in choose.
		for (const [key, state] of [
			['gauntletBanpick', gauntletInBanpick([ALICE.id, BOB.id])],
			['gauntletChoose', gauntletInChoose([ALICE.id, BOB.id])],
		] as const) {
			rooms[key] = created(lobby, key, {
				gameType: 'constructed-1v1',
				clientMode: 'builtin',
				mode: { mode: 'gauntlet', modeOptions: {} },
			});
			const table = firstTable(lobby, rooms[key]);
			for (const m of [ALICE, BOB]) expect(lobby.sit(rooms[key], table, m.id)).toBe(true);
			expect(lobby.setGauntlet(rooms[key], state, table)).toBe(true);
		}

		// A Bo3 between games: game 1 played, the Rematch taken, both seats sideboarding.
		rooms.bo3Sideboarding = created(lobby, 'bo3-sideboarding', {
			gameType: 'constructed-1v1',
			clientMode: 'builtin',
		});
		const bo3Table = firstTable(lobby, rooms.bo3Sideboarding);
		for (const m of [ALICE, BOB]) {
			expect(lobby.sit(rooms.bo3Sideboarding, bo3Table, m.id)).toBe(true);
			expect(
				lobby.setPlayerState(rooms.bo3Sideboarding, m.id, {
					deck: `${m.name}'s deck`,
				}),
			).toBe(true);
		}
		expect(lobby.setTableMatch(rooms.bo3Sideboarding, bo3Table, 'm-bo3-game-1')).toBe(true);
		expect(
			lobby.recordGameResult(rooms.bo3Sideboarding, bo3Table, {
				matchId: 'm-bo3-game-1',
				winner: 0,
			}).ok,
		).toBe(true);
		expect(lobby.beginSideboarding(rooms.bo3Sideboarding, bo3Table)).toBe(true);
		expect(magicView(lobby.get(rooms.bo3Sideboarding))!.tables[0]!.series.phase).toBe('sideboarding');

		// A live match, handed over to the next process.
		rooms.liveMatch = created(lobby, 'live-match', {
			gameType: 'constructed-1v1',
			clientMode: 'builtin',
		});
		const liveTable = firstTable(lobby, rooms.liveMatch);
		for (const m of [ALICE, BOB]) expect(lobby.sit(rooms.liveMatch, liveTable, m.id)).toBe(true);
		expect(lobby.setTableMatch(rooms.liveMatch, liveTable, 'm-live')).toBe(true);

		const snapshot = (l: Lobby) =>
			Object.fromEntries(
				Object.entries(rooms).map(([key, id]) => {
					const view = l.get(id);
					return [
						key,
						{
							view,
							gauntlets: (view?.tables ?? []).map((t) => l.gauntlet(id, t.id)),
							players: EVERYONE.map((m) => l.playerState(id, m.id)),
						},
					];
				}),
			);
		const left = snapshot(lobby);
		for (const [key, room] of Object.entries(left)) expect(room.view, key).toBeDefined();

		// Nothing on disk names a person (R12): every room and pod file holds ids, never a name.
		for (const d of [roomsDir, draftsDir]) {
			for (const f of readdirSync(d).filter((x) => x.endsWith('.json'))) {
				const text = readFileSync(join(d, f), 'utf8');
				for (const m of EVERYONE) expect(text, `${f} names ${m.name}`).not.toContain(`"${m.name}"`);
			}
		}
		const after = await boot(roomsDir, draftsDir, cube);
		expect(after.lostDrafts).toEqual([]);
		// A saved room keeps no names (R12): everyone is UNNAMED until their next request names them.
		expect(after.lobby.get(rooms.draftMidPick)!.members.every((m) => m.name === UNNAMED)).toBe(true);
		for (const m of EVERYONE) after.lobby.rename(m);
		// A plan's verdict is not kept: a restored room checks its plan again, in the background (`OpenLobbyOptions.checkPlan`).
		await vi.waitFor(() => {
			const back = snapshot(after.lobby);
			for (const key of Object.keys(rooms)) expect(back[key], key).toEqual(left[key]);
		});
		// The draft is where its pick left it, under a new epoch: a restored draft is a new session for its sockets.
		// The pod file keeps no human seat's name or character: Alice's seat is her handle until she
		// joins again; the bots' personas came back as they were.
		const { epoch: leftEpoch, displayNames: leftNames, avatarIds: leftFaces, ...leftDraft } = stateOf(pod);
		const { epoch: backEpoch, displayNames: backNames, avatarIds: backFaces, ...backDraft } = stateOf(after.draftRooms!.find(rooms.draftMidPick)!);
		expect(backDraft).toEqual(leftDraft);
		expect(backEpoch).not.toBe(leftEpoch);
		expect(backNames).toEqual({ ...leftNames, [seat]: participantHandle(ALICE.id) });
		const { [seat]: _aliceFace, ...botFaces } = leftFaces;
		expect(backFaces).toEqual(botFaces);
	});

	it('a draft room whose draft did not come back is the one room the boot sends back to its lobby', async () => {
		const cube = cubePool();
		const roomsDir = await mkdtemp(join(tmpdir(), 'cardtable-boot-rooms-'));
		const draftsDir = await mkdtemp(join(tmpdir(), 'cardtable-boot-drafts-'));
		dirs.push(roomsDir, draftsDir);
		const { lobby } = await boot(roomsDir, draftsDir, cube);
		const draft = readyDraft(lobby, 'draft-lost', false);
		const kept = tournament(lobby, 'kept', 'classic', 'humans');

		const after = await boot(roomsDir, draftsDir, cube);
		expect(after.lostDrafts).toEqual([draft]);
		expect(after.lobby.get(draft)?.game!.draftStartedAt).toBeNull();
		expect(after.lobby.get(kept)?.game!.pod).toMatchObject({
			phase: 'rounds',
			round: 1,
		});
	});
});

/*
 * The operator, 2026-10-29: "games that are in-progress for >8hrs should be forced into a draw and
 * players sent back to the lobby" — "every game", in any room. The sweep that ages rooms out is the
 * one clock, and a match's age is its own recorded start.
 */
describe('the sweep calls a game a draw once it has run eight hours', () => {
	it('asks every running match older than eight hours for a draw, and no other', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'cardtable-boot-draw-'));
		dirs.push(dir);
		const now = 6_000_000_000_000;
		const lobby = await openLobby({ dir, now: () => now });
		const asked: string[] = [];
		const match = (id: string, status: SweptMatch['status'], age: number): SweptMatch => ({
			id,
			status,
			startedAt: now - age,
			forceDraw: (reason: 'time-limit') => {
				asked.push(`${id}:${reason}`);
				return true;
			},
		});
		const logged: Record<string, unknown>[] = [];
		sweepRooms(lobby, (e) => void logged.push(e), {
			matches: [
				match('m-old', 'running', GAME_DRAWN_AFTER_MS + 1),
				match('m-young', 'running', GAME_DRAWN_AFTER_MS - 1),
				match('m-over', 'over', GAME_DRAWN_AFTER_MS * 2),
				match('m-starting', 'starting', GAME_DRAWN_AFTER_MS * 2),
			],
			now,
		});
		expect(asked).toEqual(['m-old:time-limit']);
		expect(logged).toContainEqual(expect.objectContaining({ event: 'games-drawn', matches: ['m-old'] }));
	});
});

/*
 * The ONE presence tracker is built in `plugins/rooms.ts` BEFORE
 * `createDraftRooms`, then handed to `plugins/play.ts`'s `attachDraftSocket`
 * too — this is the smallest real slice of that exact sequence (`restoreRooms`
 * then `attachDraftSocket`, the two real functions those plugins call),
 * proving the wiring in production order rather than trusting that passing
 * the same variable twice is enough: a pod's own seat must actually vacate
 * through the shared instance once its grace runs out.
 */
describe('one presence tracker, wired production-order (rooms, then play)', () => {
	afterAll(() => {
		vi.useRealTimers();
	});

	it('draftRooms and attachDraftSocket hold the SAME tracker, and a pod’s own grace vacates its seat through it', async () => {
		vi.useFakeTimers();
		const roomsDir = await mkdtemp(join(tmpdir(), 'cardtable-boot-presence-rooms-'));
		const draftsDir = await mkdtemp(join(tmpdir(), 'cardtable-boot-presence-drafts-'));
		dirs.push(roomsDir, draftsDir);
		const cube = cubePool();

		// `plugins/rooms.ts`'s own sequence: the tracker built BEFORE createDraftRooms,
		// `draftGraceOf` reading `draftRooms` through a closure assigned a few lines down
		// — safe, because the closure is only CALLED once a key goes offline, well after
		// this assignment runs.
		let draftRooms: RestoredRooms['draftRooms'] = null;
		const seatPresence = createSeatPresence({
			seatReleaseMs: SEAT_RELEASE_MS,
			draftGraceOf: (id) => draftRooms?.find(id)?.app.disconnectGraceMs ?? 0,
		});
		const restored = await restoreRooms({
			lobby: { dir: roomsDir },
			drafts: { ...singlePoolResolver(cube), params: { disconnectGraceMs: 50 }, storeDir: draftsDir, presence: seatPresence },
			log: () => undefined,
		});
		draftRooms = restored.draftRooms;
		if (draftRooms === null) throw new Error('drafts did not build — the fixture cube is empty');

		// `plugins/play.ts`'s own sequence: attachDraftSocket takes the SAME instance.
		const http = createServer();
		const io = new SocketIOServer(http, { serveClient: false });
		const handle = attachDraftSocket(io, { rooms: draftRooms, lobby: restored.lobby, minTier: 'friend', presence: seatPresence });
		try {
			await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));

			const room = draftRooms.open('pod-presence-round4');
			joinDraftRoom(room, 'sock-a', ALICE.id, 'friend');
			// Both halves hold the exact same object — not two trackers that happen to agree.
			expect(room.app.presence).toBe(seatPresence);

			const closed = leaveDraftRoom(room, 'sock-a');
			expect(closed.held).toBe(true);
			expect(seatOf(room.seats, ALICE.id)).toBe(0); // still seated, mid-grace

			vi.advanceTimersByTime(60);
			expect(seatOf(room.seats, ALICE.id)).toBeNull(); // the shared tracker's own `left` vacated it
		} finally {
			handle.close();
			io.close();
			const port = (http.address() as AddressInfo | null)?.port;
			if (port !== undefined) await new Promise<void>((done) => http.close(() => done()));
		}
	});
});
