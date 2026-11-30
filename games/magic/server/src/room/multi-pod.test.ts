/**
 * Multi-pod rooms (wave 84 §w84b): a room of more than 8 splits its drafters
 * into pods of at most 8 (`splitPods`: 13 → 7 + 6), each pod drafts on its own
 * draft id, and then ONE Swiss of at most 3 rounds pairs the whole field into
 * ONE standings (the operator, 2026-10-31: *"everyone is displayed in the same
 * 'bracket' and we only go to 3 matches maximum"*).
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { standAll } from './testing-seats.ts';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { seatOf } from '@wolffm/rooms-protocol';
import { POD_MAX_SEATS, POD_SEATS } from '@hadoku/shared';
import { createDraftRooms, DEFAULT_PLAN, stateOf } from './draftRooms.ts';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { openLobby, type Lobby } from './lobby.ts';
import { splitIntoPods, type GameHooks } from './pods.ts';
import { loadPool } from './pool.ts';
import { roundNamesOf } from './plan.ts';
import { createSeatPresence, SEAT_RELEASE_MS } from './socket.js';

/** A throwaway presence tracker — this file never exercises a disconnect grace (`disconnectGraceMs` stays 0 everywhere here), so one instance shared by every `createDraftRooms` call in this file is inert, never a second REAL tracker. */
const testPresence = createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 });

const CUBE_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});
async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-multipod-'));
	dirs.push(dir);
	return dir;
}

const member = (i: number) => ({ id: `fk:${String(i + 1).padStart(16, '0')}`, name: `user-${i + 1}`, userId: null });

/** Checks that answer every pod complete and every drafter built, and record which draft id each question named. */
function recordingChecks(asked: { built: [string, string][]; seatState: [string, string][] }): GameHooks {
	return {
		draftComplete: () => true,
		built: (podId, memberId) => {
			asked.built.push([podId, memberId]);
			return true;
		},
		seatState: (podId, memberId) => {
			asked.seatState.push([podId, memberId]);
			return { seatedFor: memberId, podId };
		},
		holdsSeriesDeck: () => true,
		roundNamesOf: (plan) => roundNamesOf(plan, (source) => (source.kind === 'cube' ? source.cubeId : source.code)),
		hasLegalSeatDeck: () => false,
		currentTournamentDeck: () => null,
		seatTournamentDeck: () => {},
	};
}

/** Wires `checks` for both of Magic's own game types — this suite's rooms are always `draft`, but the pre-wave-96 single field served both, so this mirrors that. */
function wireChecks(lobby: Lobby, checks: GameHooks): void {
	lobby.useGameType('constructed-1v1', checks);
	lobby.useGameType('draft', checks);
}

const T0 = 1_700_000_000_000;

/** A draft room of `n` humans, every one seated (the room growing a seat at a time past 8), any open seat AI, all ready. */
async function readyRoom(n: number, dir?: string): Promise<{ lobby: Lobby; id: string; humans: string[]; seeds: string[] }> {
	const seeds: string[] = [];
	const lobby = await openLobby({
		dir: dir ?? (await tempDir()),
		now: () => T0,
		log: (e) => {
			if (e.event === 'room-pods-split') seeds.push(e.seed as string);
		},
	});
	const people = Array.from({ length: n }, (_, i) => member(i));
	const made = lobby.create(people[0]!, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
	if (!made.ok) throw new Error('create failed');
	const id = made.room.id;
	for (const m of people.slice(1)) expect(lobby.join(id, m).ok).toBe(true);
	for (const m of people) expect(lobby.sitSeat(id, m.id).ok, `${m.name} sits`).toBe(true);
	expect(lobby.get(id)!.game!.pod!.seats).toHaveLength(Math.max(n, POD_SEATS));
	lobby.get(id)!.game!.pod!.seats.forEach((s, seat) => {
		if (s === null) expect(lobby.aiSeat(id, people[0]!.id, seat, true).ok).toBe(true);
	});
	lobby.setPodPlan(id, people[0]!.id, DEFAULT_PLAN, { ok: true, cards: 1 });
	for (const m of people) expect(lobby.setReady(id, m.id, true)).toBe(true);
	return { lobby, id, humans: people.map((m) => m.id), seeds };
}

/** `readyRoom`, split by its leader past 8, and its draft started (by the leader's Start draft past 8). */
async function startedRoom(n: number, dir?: string): Promise<{ lobby: Lobby; id: string; humans: string[]; pods: string[][] }> {
	const { lobby, id, humans } = await readyRoom(n, dir);
	if (n > POD_SEATS) expect(lobby.splitPod(id, humans[0]!).ok).toBe(true);
	expect(lobby.startDraft(id, humans[0]!).ok).toBe(true);
	return { lobby, id, humans, pods: lobby.get(id)!.game!.pod?.pods ?? [humans] };
}

describe('Joining past 8: every room auto-sits a newcomer, so the ninth person in is a drafter, not a watcher', () => {
	it('grows the room a seat for each newcomer past 8, up to the ceiling', async () => {
		const lobby = await openLobby({ dir: await tempDir(), now: () => T0 });
		const people = Array.from({ length: 12 }, (_, i) => member(i));
		const made = lobby.create(people[0]!, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		for (const m of people.slice(1)) expect(lobby.join(made.room.id, m).ok).toBe(true);
		expect(lobby.get(made.room.id)!.game!.pod!.seats.map((s) => s?.memberId)).toEqual(people.map((m) => m.id));
	});

	it('someone back in after leaving keeps the seat they left in, and is never given a second', async () => {
		const lobby = await openLobby({ dir: await tempDir(), now: () => T0 });
		const people = Array.from({ length: 9 }, (_, i) => member(i));
		const made = lobby.create(people[0]!, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		for (const m of people.slice(1)) expect(lobby.join(made.room.id, m).ok).toBe(true);
		expect(lobby.leave(made.room.id, people[3]!.id).ok).toBe(true);
		expect(lobby.join(made.room.id, people[3]!).ok).toBe(true);
		expect(lobby.get(made.room.id)!.game!.pod!.seats.map((s) => s?.memberId)).toEqual(people.map((m) => m.id));
	});
});

describe('Split & randomize: past 8 drafters, the leader splits the ready room into random pods before the draft', () => {
	it('is refused until every seated drafter is ready, to anyone but the leader, and in a room of 8 or fewer', async () => {
		const small = await readyRoom(8);
		expect(small.lobby.splitPod(small.id, small.humans[0]!)).toEqual({ ok: false, reason: 'one-pod' });

		const { lobby, id, humans } = await readyRoom(9);
		expect(lobby.setReady(id, humans[4]!, false)).toBe(true);
		expect(lobby.splitPod(id, humans[0]!)).toEqual({ ok: false, reason: 'not-ready' });
		expect(lobby.setReady(id, humans[4]!, true)).toBe(true);
		expect(lobby.splitPod(id, humans[1]!)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.get(id)!.game!.pod?.pods).toBeUndefined();
		expect(lobby.splitPod(id, humans[0]!).ok).toBe(true);
	});

	it('splits 9 into 5 + 4 at random, the same pods again from the logged seed', async () => {
		const { lobby, id, humans, seeds } = await readyRoom(9);
		const split = lobby.splitPod(id, humans[0]!);
		if (!split.ok) throw new Error(split.reason);
		expect(seeds).toHaveLength(1);
		const pods = split.room.game!.pod?.pods;
		expect(pods?.map((p) => p.length)).toEqual([5, 4]);
		expect(new Set(pods?.flat())).toEqual(new Set(humans));
		expect(pods).toEqual(splitIntoPods(humans, seeds[0]!));
		expect(splitIntoPods(humans, seeds[0]!)).toEqual(splitIntoPods(humans, seeds[0]!));
		// Random, not seat order: across seeds the first pod is not always the first five seats.
		const firsts = new Set(Array.from({ length: 20 }, (_, i) => splitIntoPods(humans, `seed-${i}`)[0]!.join()));
		expect(firsts.size).toBeGreaterThan(1);
		// A second press while the split stands changes nothing.
		const again = lobby.splitPod(id, humans[0]!);
		expect(again.ok && again.room.game!.pod?.pods).toEqual(pods);
		expect(seeds).toHaveLength(1);
	});

	it('the draft starts only from a split, and only when the leader confirms it, on the split’s own pods', async () => {
		const { lobby, id, humans } = await readyRoom(9);
		expect(lobby.startDraft(id, humans[0]!)).toEqual({ ok: false, reason: 'not-split' });
		const split = lobby.splitPod(id, humans[0]!);
		if (!split.ok) throw new Error(split.reason);
		expect(lobby.startDraft(id, humans[3]!)).toEqual({ ok: false, reason: 'not-leader' });
		expect(lobby.get(id)!.game!.pod?.phase).toBe('lobby');
		expect(lobby.startDraft(id, humans[0]!).ok).toBe(true);
		expect(lobby.get(id)!.game!.pod?.phase).toBe('drafting');
		expect(lobby.get(id)!.game!.pod?.pods).toEqual(split.room.game!.pod?.pods);
	});

	it('once split, every position is locked: nobody unreadies, sits, stands, or changes a seat', async () => {
		const { lobby, id, humans } = await readyRoom(10);
		const split = lobby.splitPod(id, humans[0]!);
		if (!split.ok) throw new Error(split.reason);
		expect(lobby.setReady(id, humans[4]!, false)).toBe(true);
		expect(lobby.get(id)!.members.find((m) => m.id === humans[4])?.ready).toBe(true);
		expect(lobby.standSeat(id, humans[9]!)).toEqual({ ok: false, reason: 'not-lobby' });
		expect(lobby.sitSeat(id, humans[2]!, 10)).toEqual({ ok: false, reason: 'not-lobby' });
		expect(lobby.aiSeat(id, humans[0]!, 10, true)).toEqual({ ok: false, reason: 'not-lobby' });
		expect(lobby.closeSeat(id, humans[0]!, 10, true)).toMatchObject({ ok: false, reason: 'not-lobby' });
		expect(lobby.get(id)!.game!.pod?.pods).toEqual(split.room.game!.pod?.pods);
		expect(lobby.get(id)!.game!.pod?.seats).toEqual(split.room.game!.pod?.seats);
	});

	it('someone leaving the room voids the split, and the leader splits again', async () => {
		const { lobby, id, humans } = await readyRoom(11);
		expect(lobby.splitPod(id, humans[0]!).ok).toBe(true);
		expect(lobby.leave(id, humans[10]!).ok).toBe(true);
		expect(lobby.get(id)!.game!.pod?.pods).toBeUndefined();
		// Their seat is still theirs (as leaving a lobby always was), without a Ready: nothing deals.
		expect(lobby.startDraft(id, humans[0]!)).toEqual({ ok: false, reason: 'not-ready' });
		// Back in and ready again, the leader splits again.
		expect(lobby.join(id, member(10)).ok).toBe(true);
		expect(lobby.setReady(id, humans[10]!, true)).toBe(true);
		const resplit = lobby.splitPod(id, humans[0]!);
		expect(resplit.ok && resplit.room.game!.pod?.pods?.map((p) => p.length)).toEqual([6, 5]);
	});

	it('a room of 8 or fewer needs no split and starts as it always has', async () => {
		const { lobby, id, humans } = await readyRoom(6);
		expect(lobby.startDraft(id, humans[2]!).ok).toBe(true);
		expect(lobby.podDraft(`${id}~1`)).toBeNull();
	});
});

describe('a room of 13 drafts as 7 + 6 and plays one Swiss of 3 rounds into one standings', () => {
	it('drafts the split’s 7 + 6, each pod on its own draft id, the second routed by member', async () => {
		const { lobby, id, humans, pods } = await startedRoom(13);
		const view = lobby.get(id)!;
		expect(view.game!.pod?.phase).toBe('drafting');
		expect(pods.map((p) => p.length)).toEqual([7, 6]);
		expect(new Set(pods.flat())).toEqual(new Set(humans));

		const first = lobby.podDraft(id)!;
		const second = lobby.podDraft(`${id}~1`)!;
		expect(first.humans.map((h) => h.participantId)).toEqual(pods[0]);
		expect(second.humans.map((h) => h.participantId)).toEqual(pods[1]);
		// Each pod drafts a full table of 8: its humans, AI filling the rest.
		expect([first.seats, second.seats]).toEqual([POD_SEATS, POD_SEATS]);
		expect(first.bots).toHaveLength(1);
		expect(second.bots).toHaveLength(2);
		// The room id routes each drafter to their own pod's draft.
		expect(first.podOf?.[pods[0]![0]!]).toBe(id);
		expect(first.podOf?.[pods[1]![0]!]).toBe(`${id}~1`);
	});

	it('a real DraftRooms deals each pod apart, and a pod-2 drafter is found through the room id', async () => {
		const { lobby, id, pods } = await startedRoom(13);
		const [one, two] = [pods[0]![0]!, pods[1]![0]!];
		const load = loadPool(CUBE_FILE);
		if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
		const draftRooms = createDraftRooms({ presence: testPresence, ...singlePoolResolver(load.pool), now: () => 1_700_000_000_000 });
		draftRooms.setPodLookup((podId) => lobby.podDraft(podId));
		const podOne = stateOf(draftRooms.open(id));
		const podTwo = stateOf(draftRooms.open(`${id}~1`));
		expect(podOne.seatCount).toBe(POD_SEATS);
		expect(podTwo.seatCount).toBe(POD_SEATS);
		expect(seatOf(podOne.table, two)).toBeNull();
		expect(seatOf(podTwo.table, two)).not.toBeNull();
		// Every seam that holds only the room id (the deck routes, the drafted-deck check at Ready) asks `findFor`.
		expect(draftRooms.findFor(id, two)?.roomId).toBe(`${id}~1`);
		expect(draftRooms.findFor(id, one)?.roomId).toBe(id);
		expect(draftRooms.routeFor(id, two)).toBe(`${id}~1`);
	});

	it('waits for every pod to finish drafting', async () => {
		const { lobby, id } = await startedRoom(13);
		const done = new Set<string>([id]);
		wireChecks(lobby, { ...recordingChecks({ built: [], seatState: [] }), draftComplete: (podId) => done.has(podId) });
		expect(lobby.get(id)!.game!.pod?.phase).toBe('drafting');
		done.add(`${id}~1`);
		expect(lobby.get(id)!.game!.pod?.phase).toBe('building');
	});

	it('asks each drafter’s own pod whether their deck is built, and seats them with it', async () => {
		const { lobby, id, humans, pods } = await startedRoom(13);
		const asked = { built: [] as [string, string][], seatState: [] as [string, string][] };
		wireChecks(lobby, recordingChecks(asked));
		for (const h of humans) expect(lobby.playPod(id, h).ok).toBe(true);
		const podOf = (h: string) => (pods[0]!.includes(h) ? id : `${id}~1`);
		expect(asked.built.length).toBeGreaterThan(0);
		for (const [podId, h] of asked.built) expect(podId, `built(${h})`).toBe(podOf(h));
		for (const [podId, h] of asked.seatState) expect(podId, `seatState(${h})`).toBe(podOf(h));
	});

	it('pairs the whole field across pods for 3 rounds and ends with one standings of 13', async () => {
		const { lobby, id, humans } = await startedRoom(13);
		wireChecks(lobby, recordingChecks({ built: [], seatState: [] }));
		for (const h of humans) lobby.playPod(id, h);
		let view = lobby.get(id)!;
		expect(view.game!.pod?.phase).toBe('rounds');
		expect(view.game!.pod?.rounds).toBe(3);
		// Round 1 pairs each pod across its own draft table: the 7 as seats 0-4, 1-5, 2-6 with seat 3 left over, the 6 as
		// 0-3, 1-4, 2-5. One pod's leftover and no other: the bye.
		const pods = view.game!.pod!.pods!;
		const [seven, six] = [pods[0]!, pods[1]!];
		expect(view.game!.pod?.pairings.map((p) => p.players)).toEqual([
			[seven[0], seven[4]],
			[seven[1], seven[5]],
			[seven[2], seven[6]],
			[six[0], six[3]],
			[six[1], six[4]],
			[six[2], six[5]],
		]);
		expect(view.game!.pod?.bye).toBe(seven[3]);

		for (let round = 1; round <= 3; round++) {
			view = lobby.get(id)!;
			expect(view.game!.pod?.round).toBe(round);
			for (const p of view.game!.pod!.pairings) {
				lobby.recordGameResult(id, p.tableId, { matchId: `m-${round}-${p.tableId}-1`, winner: 0 });
				lobby.recordGameResult(id, p.tableId, { matchId: `m-${round}-${p.tableId}-2`, winner: 0 });
			}
		}
		const done = lobby.get(id)!;
		expect(done.game!.pod?.phase).toBe('done');
		expect(done.game!.pod?.standings).toHaveLength(13);
		expect(new Set(done.game!.pod?.standings.map((r) => r.id))).toEqual(new Set(humans));
		expect(done.game!.pod?.results.filter((r) => r.playerB === null)).toHaveLength(3);
	});
});

describe('the room grows and shrinks a seat at a time, as one list', () => {
	it('a sit with no seat open adds one seat; standing out of the last one takes it away', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const people = Array.from({ length: 9 }, (_, i) => member(i));
		const made = lobby.create(people[0]!, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		for (const m of people.slice(1)) lobby.join(id, m);
		// Joining seated all nine (the room grew one); the ninth stands to watch, and the room shrinks back.
		expect(lobby.get(id)!.game!.pod!.seats).toHaveLength(9);
		expect(lobby.standSeat(id, people[8]!.id).ok).toBe(true);
		expect(lobby.get(id)!.game!.pod!.seats).toHaveLength(8);
		expect(lobby.sitSeat(id, people[8]!.id).ok).toBe(true);
		expect(lobby.get(id)!.game!.pod!.seats).toHaveLength(9);
		expect(lobby.get(id)!.game!.pod!.seats[8]?.memberId).toBe(people[8]!.id);
		expect(lobby.standSeat(id, people[8]!.id).ok).toBe(true);
		expect(lobby.get(id)!.game!.pod!.seats).toHaveLength(8);
	});

	it('the AI button on the seat past the last grows the room too, and a bad seat past it is refused', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const owner = member(0);
		const made = lobby.create(owner, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		standAll(lobby, id);
		expect(lobby.aiSeat(id, owner.id, 9, true)).toMatchObject({ ok: false, reason: 'bad-seat' });
		for (let seat = 0; seat < 8; seat++) expect(lobby.aiSeat(id, owner.id, seat, true).ok).toBe(true);
		expect(lobby.aiSeat(id, owner.id, 8, true).ok).toBe(true);
		expect(lobby.get(id)!.game!.pod!.seats).toHaveLength(9);
		expect(lobby.aiSeat(id, owner.id, 10, true)).toMatchObject({ ok: false, reason: 'bad-seat' });
	});

	it('stops at 64 seats, eight pods’ worth', async () => {
		const lobby = await openLobby({ dir: await tempDir() });
		const owner = member(0);
		const made = lobby.create(owner, { name: 'Cube night', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		standAll(lobby, id);
		for (let seat = 0; seat < POD_MAX_SEATS; seat++) expect(lobby.aiSeat(id, owner.id, seat, true).ok, `seat ${seat}`).toBe(true);
		expect(lobby.aiSeat(id, owner.id, POD_MAX_SEATS, true)).toMatchObject({ ok: false, reason: 'bad-seat' });
		expect(lobby.sitSeat(id, owner.id)).toEqual({ ok: false, reason: 'pod-full' });
	});

	it('a room of 8 or fewer drafts exactly as before: one pod on the room id', async () => {
		const { lobby, id } = await startedRoom(5);
		expect(lobby.get(id)!.game!.pod?.pods).toEqual([lobby.get(id)!.game!.pod!.drafters]);
		expect(lobby.podDraft(id)?.podOf).toBeUndefined();
		expect(lobby.podDraft(`${id}~1`)).toBeNull();
	});

	it('a restart keeps the pods, and a standing split', async () => {
		const dir = await tempDir();
		const { lobby, id, humans } = await readyRoom(10, dir);
		const split = lobby.splitPod(id, humans[0]!);
		if (!split.ok) throw new Error(split.reason);
		expect((await openLobby({ dir })).get(id)!.game!.pod?.pods).toEqual(split.room.game!.pod?.pods);

		const drafted = await tempDir();
		const started = await startedRoom(10, drafted);
		const again = await openLobby({ dir: drafted });
		expect(again.get(started.id)!.game!.pod?.pods).toEqual(started.pods);
		expect(again.podDraft(`${started.id}~1`)?.humans.map((h) => h.participantId)).toEqual(started.pods[1]);
	});
});
