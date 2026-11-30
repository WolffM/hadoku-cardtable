/**
 * Wave 106 §R — "the AI wears its character" (`e2e/draft.spec.ts:1112`, carried from w105-Q):
 * `freeAiAvatar`'s exclusion pool reads `room.members`' avatarIds, which `people.ts`'s `applyPerson`
 * fills LAZILY, off the join (`plugins/routes.ts`'s `accounts.arrived`, fired-and-forgotten after
 * `join()` returns). A member seated behind an AI, with an AI seat drawn in the window before their
 * own account's look comes back, reads as avatar-less at draw time — so the AI can land on the exact
 * face the member is given moments later, and two faces in the same room end up sharing one.
 *
 * This file forces the exact collision (rather than racing the real async lookup) to isolate the
 * mechanism pods.ts owns: `resolvedAiAvatar`'s self-heal, read on every view rather than fixed at
 * seat time.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import type { PodStandingsRow, PodView } from '@hadoku/shared';

import { openLobby } from './lobby.ts';
import { podForPeople } from './pods.ts';

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});
async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'cardtable-pods-'));
	dirs.push(dir);
	return dir;
}

const alice = { id: 'fk:0000000000000001', name: 'alice', userId: 'u-alice' };

describe('an AI seat drawn before its drafter’s own look resolves', () => {
	it('never shows the AI wearing the face a human in the room now wears', async () => {
		const lobby = await openLobby({ dir: await tempDir(), now: () => 1_700_000_000_000, log: () => undefined });
		const made = lobby.create(alice, { name: 'solo pod', gameType: 'draft', clientMode: 'builtin' });
		if (!made.ok) throw new Error('create failed');
		const id = made.room.id;
		expect(lobby.sitSeat(id, alice.id).ok).toBe(true);
		// Down to the smallest pod: alice's own seat 0, and seat 1 for the AI.
		for (const seat of [2, 3, 4, 5, 6, 7]) expect(lobby.closeSeat(id, alice.id, seat, true).ok, `seat ${seat} closes`).toBe(true);

		// The AI seat is drawn while alice's own avatarId is still unset — exactly the state a fresh
		// join leaves a member in before `people.ts`'s `applyPerson` ever runs.
		expect(lobby.get(id)!.members.find((m) => m.id === alice.id)?.avatarId).toBeUndefined();
		expect(lobby.aiSeat(id, alice.id, 1, true).ok).toBe(true);
		const drawnForAi = lobby.get(id)!.game!.ai.avatarId;

		// The lazy lookup lands moments later and happens to give alice the very face the AI already
		// drew (the collision the race makes possible, forced here to isolate the mechanism).
		expect(lobby.setAvatar(id, alice.id, drawnForAi)).toBe(true);
		expect(lobby.get(id)!.members.find((m) => m.id === alice.id)?.avatarId).toBe(drawnForAi);

		// The AI's shown face must no longer be the one its own drafter now wears.
		expect(lobby.get(id)!.game!.ai.avatarId, 'the AI wears its character, not alice’s').not.toBe(drawnForAi);
		// And the redraw is stable: reading it again gives the same answer, not a fresh roll each time.
		expect(lobby.get(id)!.game!.ai.avatarId).toBe(lobby.get(id)!.game!.ai.avatarId);
	});
});

describe('a pod as the room’s page draws it (`podForPeople`)', () => {
	const row = (id: string, rank: number, matchPoints: number): PodStandingsRow => ({ id, matchPoints, opponentMatchWinPct: 0.33, gameWinPct: 0.33, opponentGameWinPct: 0.33, medianGameMs: null, rank, decidedBy: null });
	const won = (round: number, playerA: string, playerB: string | null): PodView['results'][number] => ({ round, playerA, playerB, gamesA: 2, gamesB: 0 });
	/** One person and five bots, round 2 of 3: round 1 the person beat ai:1, ai:2 beat ai:3, ai:4 had the bye. */
	const pod = (over: Partial<PodView>): PodView => ({
		phase: 'rounds',
		seats: new Array(8).fill(null) as PodView['seats'],
		round: 2,
		rounds: 3,
		results: [won(1, 'p1', 'ai:1'), won(1, 'ai:2', 'ai:3'), won(1, 'ai:4', null)],
		standings: [row('p1', 1, 3), row('ai:2', 2, 3), row('ai:4', 3, 3), row('ai:1', 4, 0), row('ai:3', 5, 0), row('ai:5', 6, 0)],
		pairings: [{ tableId: 't-1', players: ['p1', 'ai:2'] }],
		botGames: [{ players: ['ai:4', 'ai:1'] }],
		bye: 'ai:3',
		drafters: ['p1'],
		built: ['p1'],
		personas: {},
		plan: null,
		roundNames: null,
		verdict: null,
		...over,
	});

	it('in the rounds: no game between two bots, played or being played, no bot’s bye, and no bot who has not met a person', () => {
		const shown = podForPeople(pod({}));
		expect(shown.results).toEqual([won(1, 'p1', 'ai:1')]);
		expect(shown.pairings).toEqual([{ tableId: 't-1', players: ['p1', 'ai:2'] }]);
		expect(shown.botGames).toEqual([]);
		expect(shown.bye).toBeNull();
		// ai:2 is meeting the person now, so it is drawn; the server's order and numbers stand.
		expect(shown.standings.map((s) => [s.id, s.rank, s.matchPoints])).toEqual([
			['p1', 1, 3],
			['ai:2', 2, 3],
			['ai:1', 4, 0],
		]);
		// Each row's record counts every game, the bots' own among them, so it agrees with its points.
		expect(shown.standings.map((s) => [s.id, s.record])).toEqual([
			['p1', { w: 1, l: 0, d: 0 }],
			['ai:2', { w: 1, l: 0, d: 0 }],
			['ai:1', { w: 0, l: 1, d: 0 }],
		]);
	});

	it('once done: the podium and standings are the person and the bots they played, in the server’s order', () => {
		const done = pod({
			phase: 'done',
			round: 3,
			results: [won(1, 'p1', 'ai:1'), won(1, 'ai:2', 'ai:3'), won(2, 'ai:2', 'p1'), won(2, 'ai:4', 'ai:5'), won(3, 'p1', 'ai:4'), won(3, 'ai:3', null)],
			standings: [row('ai:2', 1, 6), row('p1', 2, 6), row('ai:4', 3, 3), row('ai:3', 4, 3), row('ai:1', 5, 0), row('ai:5', 6, 0)],
			pairings: [],
			botGames: [],
			bye: null,
		});
		const shown = podForPeople(done);
		expect(shown.results.every((r) => r.playerA === 'p1' || r.playerB === 'p1')).toBe(true);
		expect(shown.results).toHaveLength(3);
		expect(shown.standings.map((s) => s.id)).toEqual(['ai:2', 'p1', 'ai:4', 'ai:1']);
	});

	it('keeps a person’s bye and a person who has played nobody yet, and leaves the pod it was given whole', () => {
		const given = pod({ results: [won(1, 'p1', null), won(1, 'ai:2', 'ai:3')], standings: [row('p1', 1, 3), row('ai:2', 2, 3), row('p2', 3, 0), row('ai:3', 4, 0)], drafters: ['p1', 'p2'], pairings: [], botGames: undefined, bye: 'p1' });
		const before = structuredClone(given);
		const shown = podForPeople(given);
		expect(shown.results).toEqual([won(1, 'p1', null)]);
		expect(shown.bye).toBe('p1');
		expect(shown.standings.map((s) => s.id)).toEqual(['p1', 'p2']);
		expect(shown.botGames).toBeUndefined();
		expect(given).toEqual(before);
	});
});
