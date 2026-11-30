/**
 * A drafter who has made every act of a format's draft owns their seat even before the pod is done,
 * as in an ordinary draft (`finishedSeatOf`): a burn keeps the pool short of `packCount * packSize`,
 * so "finished" is the engine's `seatDone`, not a count.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { packOf, pick, seatDone, stepOf } from '@hadoku/draft';

import { createSeatPresence, SEAT_RELEASE_MS } from './socket.js';
import { createDraftRooms, joinDraftRoom, releaseSeat, stateOf, viewForParticipant, type DraftRoom } from './draftRooms.js';
import { singlePoolResolver } from './draftRooms.testing.ts';
import { loadPool, type CubePool } from './pool.js';

const BUNDLED_POOL_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../games/magic/ui/src/draft/pool.json');
const ALICE = 'fk:aaaaaaaaaaaaaaaa';
const BOB = 'fk:bbbbbbbbbbbbbbbb';

let pool: CubePool;

beforeAll(() => {
	const load = loadPool(BUNDLED_POOL_FIXTURE);
	if (!load.ok) throw new Error(`the bundled cube pool did not load: ${load.detail}`);
	pool = load.pool;
});

/** One act by the step in front of `seat`. */
function act(room: DraftRoom, seat: number): void {
	const state = stateOf(room);
	const card = packOf(state, seat)[0];
	if (card === undefined) throw new Error(`seat ${seat} has no pack`);
	const result = pick(state, seat, card.cardId, { as: stepOf(state, seat)?.kind === 'burn' ? 'burn' : 'pick' });
	if (!result.ok) throw new Error(`seat ${seat}'s act was refused: ${result.reason}`);
	room.app.state = result.state;
}

describe("a format's drafter who is done owns their seat before the pod is", () => {
	it('done with two keeps of four cards, out of their seat, still sees it', () => {
		const { resolver, defaultPlan } = singlePoolResolver(pool);
		const rooms = createDraftRooms({
			resolver,
			defaultPlan,
			storeDir: null,
			presence: createSeatPresence({ seatReleaseMs: SEAT_RELEASE_MS, draftGraceOf: () => 0 }),
		});
		const humans = [
			{ participantId: ALICE, displayName: 'Alice', seat: 0 },
			{ participantId: BOB, displayName: 'Bob', seat: 1 },
		];
		rooms.setPodLookup(() => ({ seats: 2, humans, bots: [], plan: defaultPlan }));
		const steps = [{ kind: 'pick', n: 1 }, { kind: 'burn', n: 1 }, { kind: 'pass' }, { kind: 'pick', n: 1 }, { kind: 'burn', n: 1 }] as const;
		const room = rooms.open('pod-done-early', { formats: [{ title: 'Two', seats: [2, 2], packs: [{ size: 4, steps: [...steps] }] }], choice: null });
		joinDraftRoom(room, 'sock-a', ALICE, 'friend', humans);
		joinDraftRoom(room, 'sock-b', BOB, 'friend', humans);

		// Alice keeps and burns from her own pack, Bob from his; Alice from Bob's, and she is done.
		for (const seat of [0, 0, 1, 1, 0, 0]) act(room, seat);
		const state = stateOf(room);
		expect([state.status, seatDone(state, 0), seatDone(state, 1), state.pools[0]?.length]).toEqual(['drafting', true, false, 2]);

		releaseSeat(room, ALICE, false);
		expect(viewForParticipant(room, ALICE).viewer).toMatchObject({ kind: 'seat', seatId: 0 });
	});
});
