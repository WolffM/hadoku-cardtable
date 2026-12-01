/**
 * A server restart keeps what reveals showed. Against real Forge, scenario `thoughtseize`: seat 0 casts
 * Thoughtseize at seat 1 and takes Elvish Mystic, then the server restarts and the next one adopts the
 * match by replaying its stream (`HostedMatch.resume`). Forge grants seat 0 its look at seat 1's hand
 * and takes it back inside one packet, so what seat 0 saw is only the server's own memory
 * (`visibility.ts`, "What a seat was shown, it keeps"): the adopted match must still show seat 0 the
 * two cards left in that hand, still tell seat 1 that seat 0 saw them, and tell the watcher the same.
 * The restart-turn path keeps it through `inheritKnowledge` (`restart-known.test.ts`); this is the
 * server-restart path.
 */
import { describe, expect, it } from 'vitest';
import { DELTA_TYPE, deltaKey, idsOf, strOf, type ServerFrame } from '@hadoku/forge-wire';
import type { MatchSnapshot } from '@hadoku/shared';

import type { Match } from './match.js';
import { available, deck, finishMulligan, inOwnMain, scenarioText, startScenario, waitUntil } from './scenario.js';
import { foldFrames, type StateFrame } from './visibility.js';

const title = available.ok
	? 'a server restart keeps what a reveal showed, against real Forge'
	: `a server restart keeps what a reveal showed, against real Forge — SKIPPED: ${available.reason}`;

const DECKS: [string, string] = [deck('Kept A', ['40 Mountain']), deck('Kept B', ['40 Mountain'])];

/** Each of `ids` as a snapshot's state shows it: its name, and every player it says may look at it. */
function seen(snapshot: MatchSnapshot | { error: string }, ids: readonly number[]): { name: string | null; look: number[] }[] {
	if ('error' in snapshot) throw new Error(`no snapshot: ${snapshot.error}`);
	const state = foldFrames(
		snapshot.frames
			.map((f) => f as unknown as StateFrame)
			.filter((f) => f.kind === 'notify' && (f.method === 'setGameView' || f.method === 'applyDelta' || f.method === 'openView')),
	);
	return ids.map((id) => {
		const card = state.get(deltaKey(DELTA_TYPE.card, id));
		return { name: strOf(card, 'Name') ?? null, look: idsOf(card, 'PlayerMayLook').sort() };
	});
}

/** What seat 0, seat 1 and the watcher each hold of `ids`. */
function held(match: Match, ids: readonly number[]): Record<'seat0' | 'seat1' | 'watcher', { name: string | null; look: number[] }[]> {
	return { seat0: seen(match.session.snapshot(0), ids), seat1: seen(match.session.snapshot(1), ids), watcher: seen(match.session.watcherSnapshot(), ids) };
}

describe.skipIf(!available.ok)(title, () => {
	it(
		'Thoughtseize, then a restart: seat 0 still sees the two cards left in hand, and seat 1 and the watcher still know it saw them',
		async () => {
			if (!available.ok) return;
			const s = await startScenario(available.config, { seed: 4301, decks: DECKS, scenario: scenarioText('thoughtseize') });
			try {
				await finishMulligan(s);
				await waitUntil(() => { s.answerAsks(); return inOwnMain(s, 0, 1); }, 'seat 0 to hold priority at its own turn-1 main phase', 20_000, s);
				const seize = s.zone(0, 'Hand').find((c) => c.name === 'Thoughtseize')!;
				const alice = s.match.seats[0]?.playerId as number;
				const bob = s.match.seats[1]?.playerId as number;
				const mark = s.sent.length;
				s.select(0, seize.id);
				let targeted = false;
				let answered = false;
				await waitUntil(
					() => {
						s.answerAsks();
						if (!targeted && /target/i.test(s.prompt(0))) {
							targeted = true;
							s.match.session.fromClient(0, { kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: bob }, triggerEvent: null } as never);
						}
						if (s.buttons(0)?.label1 === 'Auto' && s.buttons(0)?.enable1 === true) s.ok(0);
						const ask = s.sent
							.slice(mark)
							.map((x) => x.envelope.frame)
							.find((f) => f.kind === 'ask' && f.method === 'chooseSingleEntityForEffect') as Extract<ServerFrame, { kind: 'ask'; method: 'chooseSingleEntityForEffect' }> | undefined;
						if (!answered && ask !== undefined) {
							answered = true;
							const mystic = s.zone(1, 'Hand').find((c) => c.name === 'Elvish Mystic')!;
							s.match.session.fromClient(0, { kind: 'reply', callId: ask.callId, method: 'chooseSingleEntityForEffect', result: { kind: 'card', id: mystic.id } } as never);
						}
						return answered && s.zone(1, 'Graveyard').length === 1;
					},
					'Thoughtseize to take Elvish Mystic',
					30_000,
					s,
				);
				const kept = s.zone(1, 'Hand').map((c) => c.id);
				const lookOnBob = (id: number): number[] => idsOf(s.state(1).get(deltaKey(DELTA_TYPE.card, id)), 'PlayerMayLook');
				await waitUntil(() => kept.every((id) => lookOnBob(id).includes(alice)), "seat 1's state to name seat 0 on its kept cards", 10_000, s);

				const epoch = s.match.epoch;
				const before = held(s.match, kept);
				expect(before.seat0.map((c) => c.name).sort(), 'seat 0 sees what it was shown').toEqual(['Goblin Guide', 'Mountain']);
				for (const channel of ['seat0', 'seat1', 'watcher'] as const) {
					expect(before[channel].every((c) => c.look.includes(alice)), `${channel} knows seat 0 saw them`).toBe(true);
				}

				const adopted = await s.restart();
				const after = held(adopted, kept);
				console.log(`[adopt-reveals] ${JSON.stringify({ alice, bob, kept, before, after, resumed: s.logs.filter((l) => l.evt === 'match-resumed').length })}`);
				expect(adopted.epoch, 'the same game, adopted').toBe(epoch);
				expect(after.seat0, "seat 0's view of seat 1's hand after the restart").toEqual(before.seat0);
				expect(after.seat1, "seat 1's eye marks after the restart").toEqual(before.seat1);
				expect(after.watcher, "the watcher's after the restart").toEqual(before.watcher);
			} finally {
				await s.stop();
			}
		},
		90_000,
	);
});
