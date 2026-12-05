import type { ParticipantId } from '@wolffm/rooms-protocol';
import { describe, expect, it } from 'vitest';

import { toyAdapter, type ToyFrame } from './fixtures/toy-game/adapter.js';
import { ToyMatch } from './fixtures/toy-game/match.js';
import { toyEngine } from './fixtures/toy-game/rules.js';
import type { MatchSpec } from './match-host.js';
import { createHostedRegistry, EndedBase, type HostedResume } from './match-registry.js';
import { inProcessHost } from './runtimes/in-process.js';

/**
 * The platform's registry over a game that is not Forge: the toy game (`fixtures/toy-game/`) on the
 * in-process runtime, so every match plays out on the calling tick.
 */

const ALICE = 'fk:alice' as ParticipantId;
const BOB = 'fk:bob' as ParticipantId;
const SPEC: MatchSpec = { seats: [{ ai: false, name: 'Alice' }, { ai: false, name: 'Bob' }] };

interface ToyHooks {
	emit(match: ToyMatch, seat: number, frame: ToyFrame): void;
}

function registry(options: { endedKept?: number; maxMatches?: number; extraPlaces?: () => number; handsOver?: boolean } = {}) {
	const sent: { matchId: string; epoch: string; seat: number; frame: ToyFrame }[] = [];
	const logs: Record<string, unknown>[] = [];
	const freed: string[] = [];
	/** What each match was handed, in the order they were made. */
	const given: { id: string; emit(seat: number, frame: ToyFrame): void }[] = [];
	const engine = inProcessHost(toyEngine());
	let made = 0;
	const r = createHostedRegistry<ToyMatch, MatchSpec, EndedBase, HostedResume, ToyHooks, 'emit'>({
		make: (id, spec, hooks, restore) => {
			given.push({ id, emit: hooks.emit });
			const host = (matchId: string, s: MatchSpec, events: Parameters<typeof engine>[2]) => ({ ...engine(matchId, s, events), handOver: () => options.handsOver ?? true });
			return new ToyMatch(id, spec, { log: (e) => logs.push(e), host, restoreSpec: toyAdapter.restoreSpec, ...hooks }, restore);
		},
		hooks: { emit: (m, seat, frame) => sent.push({ matchId: m.id, epoch: m.epoch, seat, frame }) },
		hookNames: ['emit'],
		newId: () => `toy-${++made}`,
		ended: (m) => new EndedBase(m, m.seats.map(({ seat, ai, owner, playerId }) => ({ seat, ai, owner, playerId }))),
		endedKept: options.endedKept ?? 8,
		overGraceMs: 60_000,
		...(options.maxMatches === undefined ? {} : { maxMatches: options.maxMatches }),
		...(options.extraPlaces === undefined ? {} : { extraPlaces: options.extraPlaces }),
		log: (e) => logs.push(e),
		freed: (m) => freed.push(m.id),
	});
	return { r, sent, logs, freed, given };
}

describe('the hosted registry, over the toy game', () => {
	it('creates a match under a new id and starts it: it is held, active, and speaks to its seats', () => {
		const { r, sent } = registry();
		const m = r.create(SPEC);
		expect(m.id).toBe('toy-1');
		expect(r.get(m.id)).toBe(m);
		expect(r.find(m.id)).toBe(m);
		expect(m.status).toBe('running');
		expect(r.active()).toEqual([m]);
		m.act({ t: 'score', seat: 0 });
		expect(sent.map(({ matchId, seat }) => ({ matchId, seat }))).toEqual([
			{ matchId: m.id, seat: 0 },
			{ matchId: m.id, seat: 1 },
		]);
	});

	it('lets go of a match that ended: gone from get, kept by find as its ended record', () => {
		const { r, logs, freed } = registry();
		const m = r.create(SPEC);
		m.claim(ALICE);
		m.claim(BOB);
		m.stop();
		expect(r.get(m.id)).toBeUndefined();
		expect(r.active()).toEqual([]);
		const ended = r.find(m.id);
		expect(ended).toBeInstanceOf(EndedBase);
		expect(ended).toMatchObject({ id: m.id, status: 'stopped', failure: null });
		expect((ended as EndedBase).seatOf(BOB)).toBe(1);
		expect((ended as EndedBase).live()).toBeNull();
		expect(freed).toEqual([m.id]);
		expect(logs.find((l) => l.evt === 'match-freed')).toEqual({ evt: 'match-freed', matchId: m.id, status: 'stopped' });
	});

	it('keeps only the newest endedKept records', () => {
		const { r } = registry({ endedKept: 2 });
		const ids = [1, 2, 3].map(() => {
			const m = r.create(SPEC);
			m.stop();
			return m.id;
		});
		expect(r.find(ids[0]!)).toBeUndefined();
		expect(r.find(ids[1]!)).toMatchObject({ status: 'stopped' });
		expect(r.find(ids[2]!)).toMatchObject({ status: 'stopped' });
	});

	it('is full at its ceiling, counting what else holds a place; a finished match holds none', () => {
		let extra = 0;
		const { r } = registry({ maxMatches: 2, extraPlaces: () => extra });
		const first = r.create(SPEC);
		expect(r.full()).toBeNull();
		extra = 1;
		expect(r.full()).toBe(2);
		extra = 0;
		r.create(SPEC);
		expect(r.full()).toBe(2);
		first.act({ t: 'concede', seat: 0 });
		expect(first.status).toBe('over');
		expect(r.full()).toBeNull();
	});

	it('restores a match from its checkpoint: the same id, owners and start, a new epoch, and the old one stopped', () => {
		const { r, logs } = registry();
		const old = r.create(SPEC);
		old.claim(ALICE);
		old.claim(BOB);
		old.seatConnected(0);
		old.act({ t: 'score', seat: 0 });
		old.act({ t: 'score', seat: 1 });
		const restored = r.restore(old.id);
		expect(restored).toMatchObject({ from: 'snapshot', turn: null });
		const next = restored!.match;
		expect(next).not.toBe(old);
		expect(r.get(old.id)).toBe(next);
		expect(next.id).toBe(old.id);
		expect(next.epoch).not.toBe(old.epoch);
		expect(next.owners()).toEqual([ALICE, BOB]);
		expect(next.startedAt).toBe(old.startedAt);
		expect(next.latestCheckpoint).toEqual({ score: [1, 1] });
		expect(next.seats.map((s) => s.here)).toEqual([true, false]);
		expect(old.status).toBe('stopped');
		expect(logs.find((l) => l.evt === 'match-restored')).toMatchObject({ matchId: old.id, from: 'snapshot', fromEpoch: old.epoch, epoch: next.epoch });
		// The game goes on from 1–1: two more points for seat 0 are the game.
		next.act({ t: 'score', seat: 0 });
		next.act({ t: 'score', seat: 0 });
		expect(next.status).toBe('over');
		expect(next.winners).toEqual([0]);
		expect(r.restore('toy-none')).toBeNull();
	});

	it('restores a match with no checkpoint yet as a fresh game from its spec', () => {
		const { r } = registry();
		const old = r.create(SPEC);
		const restored = r.restore(old.id);
		expect(restored).toMatchObject({ from: 'spec', turn: null });
		expect(restored!.match.latestCheckpoint).toBeNull();
	});

	it("a restored match's old self says nothing: its hooks reach out only while the registry holds it, and its ending lets go of nothing", () => {
		const { r, sent, freed, given } = registry();
		const old = r.create(SPEC);
		old.act({ t: 'score', seat: 0 });
		const next = r.restore(old.id)!.match;
		const [oldGiven, nextGiven] = given;
		expect(oldGiven.id).toBe(old.id);
		expect(nextGiven.id).toBe(old.id);
		sent.length = 0;
		oldGiven.emit(0, { kind: 'notify', text: 'from the old engine' });
		expect(sent).toEqual([]);
		nextGiven.emit(0, { kind: 'notify', text: 'from the new engine' });
		expect(sent).toEqual([{ matchId: next.id, epoch: next.epoch, seat: 0, frame: { kind: 'notify', text: 'from the new engine' } }]);
		expect(freed).toEqual([]);
		expect(r.get(old.id)).toBe(next);
	});

	it('hands over every match that holds an engine, and names the ones whose host cannot outlive the server', () => {
		const handing = registry();
		const a = handing.r.create(SPEC);
		const b = handing.r.create(SPEC);
		handing.r.create(SPEC).stop();
		expect(handing.r.handOver()).toEqual({ handed: [a, b], ending: [] });
		expect(handing.logs.filter((l) => l.evt === 'match-handed-over').map((l) => l.matchId)).toEqual([a.id, b.id]);

		const stopping = registry({ handsOver: false });
		const c = stopping.r.create(SPEC);
		expect(stopping.r.handOver()).toEqual({ handed: [], ending: [c] });
	});

	it('stops every match it holds', () => {
		const { r } = registry();
		const a = r.create(SPEC);
		const b = r.create(SPEC);
		r.stopAll();
		expect([a.status, b.status]).toEqual(['stopped', 'stopped']);
		expect(r.active()).toEqual([]);
	});
});
