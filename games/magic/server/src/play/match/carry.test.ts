import { describe, expect, it } from 'vitest';
import type { MatchHost } from '@hadoku/game-server/play/match-host';

import { DEFAULT_STOP_POLICY, FULL_CONTROL_POLICY } from '../stop-policy.js';
import type { BridgeCommand } from '../bridge-protocol.js';
import type { ForgeMatchSpec } from '../forge-spec.js';
import { replayFactory } from '../fixtures/transcript.js';
import { createMatchRegistry } from '../match.js';
import { carryOf, takeCarry } from './carry.js';
import type { SeatState } from './seat-state.js';

const TRIGGER = { key: 'k-1', name: 'Some Card', decision: 'ACCEPT' as const };

/** A seat with only what a carry reads and writes. */
const seat = (over: Partial<SeatState> = {}): SeatState => ({ fullControl: false, policy: DEFAULT_STOP_POLICY, autoYield: null, phaseStop: null, triggerDecisions: new Map(), ...over }) as SeatState;

/** Seat 0 with everything set, seat 1 with nothing. */
function setSeats(): { seats: SeatState[] } {
	return {
		seats: [
			seat({ fullControl: true, policy: FULL_CONTROL_POLICY, autoYield: { turn: 3, on: true }, phaseStop: { phase: 'END_OF_TURN', skipTurn: 3 }, triggerDecisions: new Map([[TRIGGER.key, TRIGGER]]) }),
			seat(),
		],
	};
}

const read = ({ seats }: { seats: SeatState[] }) =>
	seats.map((s) => ({ fullControl: s.fullControl, policy: s.policy, autoYield: s.autoYield, phaseStop: s.phaseStop, triggers: [...s.triggerDecisions.values()] }));

/** The carry as it comes back off disk. */
const onDisk = () => JSON.parse(JSON.stringify(carryOf(setSeats()))) as unknown;

describe('a match carry', () => {
	it("holds each seat's full control, policy, auto-yield, stop and trigger answers, and survives being written down", () => {
		expect(carryOf(setSeats())).toEqual({
			v: 1,
			seats: [
				{ fullControl: true, policy: FULL_CONTROL_POLICY, autoYield: { turn: 3, on: true }, phaseStop: { phase: 'END_OF_TURN', skipTurn: 3 }, triggerDecisions: [TRIGGER] },
				{ fullControl: false, policy: DEFAULT_STOP_POLICY, autoYield: null, phaseStop: null, triggerDecisions: [] },
			],
		});
		expect(onDisk()).toEqual(carryOf(setSeats()));
	});

	it('an adopted match, the same engine, takes all of it', () => {
		const to = { seats: [seat(), seat()] };
		takeCarry(to, onDisk(), 'adopt');
		expect(read(to)).toEqual(read(setSeats()));
	});

	it('a game opened on a snapshot takes the settings and the turns they name, and not the trigger answers its new engine never had', () => {
		const to = { seats: [seat(), seat()] };
		takeCarry(to, onDisk(), 'snapshot');
		expect(read(to)).toEqual([{ ...read(setSeats())[0], triggers: [] }, read(setSeats())[1]]);
	});

	it('a game from its first turn takes full control and the policy, and a stop only when it names no turn', () => {
		const to = { seats: [seat(), seat()] };
		takeCarry(to, onDisk(), 'spec');
		expect(read(to)[0]).toEqual({ fullControl: true, policy: FULL_CONTROL_POLICY, autoYield: null, phaseStop: null, triggers: [] });
		const unturned = carryOf({ seats: [seat({ phaseStop: { phase: 'UPKEEP', skipTurn: null } })] });
		takeCarry(to, unturned, 'spec');
		expect(to.seats[0]?.phaseStop).toEqual({ phase: 'UPKEEP', skipTurn: null });
	});

	it('a record from before there was a carry carries nothing', () => {
		for (const none of [undefined, null, 'carry', { v: 2, seats: [] }, { v: 1 }]) {
			const to = { seats: [seat(), seat()] };
			takeCarry(to, none, 'adopt');
			expect(read(to), JSON.stringify(none)).toEqual(read({ seats: [seat(), seat()] }));
		}
	});
});

describe("a Forge match's carry", () => {
	const SPEC: ForgeMatchSpec = { seats: [{ name: 'A', ai: false, deck: null }, { name: 'B', ai: false, deck: null }] };

	it("is written down with every remember, as each seat's settings stand then", () => {
		const { factory } = replayFactory();
		const remembered: unknown[] = [];
		const r = createMatchRegistry({
			host: (id, spec, events) => {
				const inner = factory(id, spec, events);
				return { send: (c: BridgeCommand) => inner.send(c), stop: () => inner.stop(), remember: (state) => remembered.push(state) } satisfies MatchHost<BridgeCommand>;
			},
			log: () => undefined,
			overGraceMs: 60_000,
			emit: () => undefined,
		});
		const match = r.create(SPEC);
		match.seats[0]!.fullControl = true;
		match.claim('fk:aaaaaaaaaaaaaaaa');
		expect(remembered.at(-1)).toMatchObject({ carry: { v: 1, seats: [{ fullControl: true }, { fullControl: false }] } });
	});

	it('a resumed game takes the carry its parked record holds before it starts', () => {
		const { factory } = replayFactory();
		const r = createMatchRegistry({ host: factory, log: () => undefined, overGraceMs: 60_000, emit: () => undefined });
		const match = r.create(SPEC, { owners: [null, null], snapshot: { turn: 3, state: 'turn=3\n' }, carry: carryOf(setSeats()) });
		expect(read(match)).toEqual([{ ...read(setSeats())[0], triggers: [] }, read(setSeats())[1]]);
	});
});
