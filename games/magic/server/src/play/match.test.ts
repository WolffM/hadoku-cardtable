/**
 * The match, socket-free, driven by a REAL bridge transcript
 * (`fixtures/bridge-two-seats.ndjson`, provenance in `fixtures/transcript.ts`).
 *
 * What is asserted, in the order the brief lists the risks:
 *
 *   1. participants → seats → Forge players, including the ways it can go wrong
 *   2. per-recipient emission: a seat's envelopes, serialised whole, carry none
 *      of the other seat's hidden cards — and the raw stream provably did
 *   3. the cursor: per seat, from 1, by exactly 1, one epoch; the snapshot's
 *      cursor is the latest of any kind
 *   4. asks: answered by callId, aborted on disconnect and on timeout, re-sent
 *      after a snapshot on the next cursor
 */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ClientFrameSchema, deltaKeyOf, safeParseServerFrame, type ClientFrame, type ServerFrame, DELTA_TYPE, cardIdOfState, deltaKey } from '@hadoku/forge-wire';
import {
	selfAnswer,
	MatchSnapshotSchema,
	ServerEnvelopeSchema,
	type MatchSnapshot,
	type RestartState,
	type ServerEnvelope,
} from '@hadoku/shared';

import { STRICT_PAYMENT_POLICY } from './auto.js';
import type { HostEvents, MatchRecord, MatchHost, MatchHostFactory, TurnSnapshot } from '@hadoku/game-server/play/host';
import type { ForgeMatchSpec } from './forge-spec.js';
import type { BridgeCommand, BridgeLine } from './bridge-protocol.js';
import { createMatchRegistry, NEW_GAME_CLOCK_GRACE_MS, type Match, type MatchSpecWithIdentity } from './match.js';
import { MATCH_ENDED_TITLE, PENDING_REVEAL_CHOICE_MS, SAYS_KEPT } from './match/forge-frames.js';
import { ACT_SILENCE_MS, ANSWER_SILENCE_MS, WATCHER_SEAT, frameGist } from './match/forge-session.js';
import { ACTIVITY_WINDOW_MS, CONCEDE_ANSWER_MS, RESTART_ASK_MS } from '@hadoku/game-server/play/match/shell';
import { restoredSpec, type Restored } from './match/registry.js';
import type { SeatIdentity } from '@hadoku/shared';
import {
	FLYING_FILE,
	FLYING_MATCH,
	everyString,
	fixtureFrames,
	identifyingStrings,
	leaked,
	loadTranscript,
	rawStatesOf,
	replayFactory,
	secretsFor,
	type ReplayHost,
} from './fixtures/transcript.js';
import { createProjector, foldFrames, type StateFrame, type WireObj } from './visibility.js';
import { installTelemetry } from '@hadoku/game-server/telemetry';

const ALICE = 'fk:aaaaaaaaaaaaaaaa';
const BOB = 'fk:bbbbbbbbbbbbbbbb';
const CAROL = 'dev:cccccccccccccccc';
const EPHEMERAL = 'eph:socket-123';

const TWO_HUMANS = {
	seats: [
		{ name: 'Seat 1', ai: false, deck: null },
		{ name: 'Seat 2', ai: false, deck: null },
	],
} as const;

interface Harness {
	match: Match;
	host: ReplayHost;
	sent: { seat: number; envelope: ServerEnvelope }[];
	logs: Record<string, unknown>[];
}

/** Every `phaseStopChanged` the match made, in order. */
type StopsTold = { seat: number; phase: string | null }[];

function harness(disconnectGraceMs?: number): Harness & { stops: StopsTold } {
	const { factory, hosts } = replayFactory();
	const sent: Harness['sent'] = [];
	const logs: Record<string, unknown>[] = [];
	const stops: StopsTold = [];
	const registry = createMatchRegistry({
		host: factory,
		log: (e) => logs.push(e),
		overGraceMs: 60_000,
		disconnectGraceMs,
		emit: (_match, seat, envelope) => sent.push({ seat, envelope }),
		phaseStopChanged: (_match, seat, phase) => stops.push({ seat, phase }),
	});
	const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
	return { match, host: hosts[0] as ReplayHost, sent, logs, stops };
}

const TRANSCRIPT = loadTranscript();
/** Everything up to (not including) the probe's ask: the opening, both seats. */
const PROBE_AT = TRANSCRIPT.findIndex((l) => l.t === 'frame' && (l.frame as { kind: string }).kind === 'ask');
const OPENING = TRANSCRIPT.slice(0, PROBE_AT);
const PROBE_ASK = TRANSCRIPT[PROBE_AT] as Extract<BridgeLine, { t: 'frame' }>;
const AFTER_PROBE = TRANSCRIPT.slice(PROBE_AT + 1);

function envelopesFor(h: Harness, seat: number): ServerEnvelope[] {
	return h.sent.filter((s) => s.seat === seat).map((s) => s.envelope);
}

/** The card {@link castOwn} casts; a payment prompt naming it after the cast is the seat's own. */
const OWN_CARD = 67;

/** The seat's own cast of {@link OWN_CARD}: Forge offers its two abilities and the seat's browser picks one. */
function castOwn(h: Harness, seat: number): void {
	const before = envelopesFor(h, seat).length;
	h.host.push({
		t: 'frame',
		seat,
		frame: {
			kind: 'ask',
			callId: `cast-${seat}`,
			method: 'getAbilityToPlay',
			hostCard: { kind: 'card', id: OWN_CARD },
			abilities: [
				{ kind: 'spellAbility', id: 9001 },
				{ kind: 'spellAbility', id: 9002 },
			],
			triggerEvent: null,
		},
	} as never);
	const ask = envelopesFor(h, seat)
		.slice(before)
		.map((e) => e.frame)
		.find((f) => f.kind === 'ask');
	if (ask === undefined || ask.kind !== 'ask') throw new Error('the ability ask never reached the seat');
	expect(h.match.session.fromClient(seat, ClientFrameSchema.parse({ kind: 'reply', callId: ask.callId, method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 9001 } }))).toEqual({ ok: true });
}

function reply(callId: string, result: unknown): ClientFrame {
	return ClientFrameSchema.parse({ kind: 'reply', callId, method: 'showConfirmDialog', result });
}

afterEach(() => {
	vi.useRealTimers();
});

describe('the recorded transcript', () => {
	it('is what the brief asks for: a real ask, two seats, an opening sync each', () => {
		expect(PROBE_AT).toBeGreaterThan(0);
		expect((PROBE_ASK.frame as { method: string }).method).toBe('showConfirmDialog');
		for (const seat of [0, 1]) {
			const methods = TRANSCRIPT.filter((l) => l.t === 'frame' && l.seat === seat).map(
				(l) => (l as { frame: { method: string } }).frame.method,
			);
			expect(methods).toContain('openView');
			expect(methods).toContain('setGameView');
			expect(methods).toContain('applyDelta');
		}
	});

	it('is forge-wire clean: every one of its frames parses as a ServerFrame', () => {
		const frames = TRANSCRIPT.filter((l) => l.t === 'frame');
		expect(frames).toHaveLength(29);
		const bad = frames
			.map((l) => safeParseServerFrame((l as { frame: unknown }).frame))
			.filter((r) => !r.ok);
		expect(bad).toEqual([]);
	});
});

describe('participants → seats → Forge players', () => {
	it('binds the first two durable participants to seats 0 and 1, and a repeat claim is idempotent', () => {
		const { match } = harness();
		expect(match.claim(ALICE)).toEqual({ ok: true, seat: 0, fresh: true });
		expect(match.claim(BOB)).toEqual({ ok: true, seat: 1, fresh: true });
		expect(match.claim(ALICE)).toEqual({ ok: true, seat: 0, fresh: false });
		expect(match.claim(BOB)).toEqual({ ok: true, seat: 1, fresh: false });
	});

	it('refuses a third person rather than seating them anywhere', () => {
		const { match } = harness();
		match.claim(ALICE);
		match.claim(BOB);
		expect(match.claim(CAROL)).toEqual({ ok: false, error: 'match-full' });
	});

	it('refuses an ephemeral identity, which could never reclaim its seat', () => {
		const { match } = harness();
		const outcome = match.claim(EPHEMERAL);
		expect(outcome.ok).toBe(false);
		expect(match.seats.every((s) => s.owner === null)).toBe(true);
	});

	it('never transfers a seat: after its owner disconnects, a newcomer is still refused', () => {
		const { match, host } = harness();
		host.push(...OPENING);
		match.claim(ALICE);
		match.claim(BOB);
		match.seatDisconnected(0);
		expect(match.claim(CAROL)).toEqual({ ok: false, error: 'match-full' });
		expect(match.seatOf(ALICE)).toBe(0);
	});

	it("learns each seat's Forge player from THAT seat's openView, and goes running only when both are known", async () => {
		const { match, host } = harness();
		const running = match.whenRunning(1000);
		const seat0Open = OPENING.findIndex((l) => l.t === 'frame' && l.seat === 0 && (l.frame as { method: string }).method === 'openView');
		const seat1Open = OPENING.findIndex((l) => l.t === 'frame' && l.seat === 1 && (l.frame as { method: string }).method === 'openView');
		const first = Math.min(seat0Open, seat1Open);
		host.push(...OPENING.slice(0, first + 1));
		expect(match.status).toBe('starting');
		host.push(...OPENING.slice(first + 1));
		expect(await running).toEqual({ ok: true });
		expect(match.status).toBe('running');
		expect(match.seats.map((s) => s.playerId)).toEqual([0, 1]);
	});

	it('fails the match, loudly, if a seat is reopened as a different player', () => {
		const { match, host } = harness();
		host.push(...OPENING);
		host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [1] } } });
		expect(match.status).toBe('failed');
		expect(match.failure).toContain('reopened');
		expect(host.stopped).toBe(true);
	});
});

/*
 * Item 4, wave 29 §B: the server half of *"i noticed you're still not
 * pulling in the watchparty selected avatars. why not?"* — a seat's face is its
 * holder's avatar, asked of `deps.seatAvatar` on every `seatIdentities()`,
 * which `socket.ts` sends as its own `forge:seats` event (never folded into
 * `MatchSnapshot`; see that method's own header for why).
 */
describe("item 4: a seat's identity", () => {
	function avatarHarness(faces: Map<string, string>): Harness & { told: SeatIdentity[][] } {
		const { factory, hosts } = replayFactory();
		const sent: Harness['sent'] = [];
		const logs: Record<string, unknown>[] = [];
		const told: SeatIdentity[][] = [];
		const registry = createMatchRegistry({
			host: factory,
			log: (e) => logs.push(e),
			overGraceMs: 60_000,
			emit: (_match, seat, envelope) => sent.push({ seat, envelope }),
			seatsChanged: (_match, seats) => told.push(seats),
			seatAvatar: (_matchId, owner) => faces.get(owner),
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		return { match, host: hosts[0] as ReplayHost, sent, logs, told };
	}

	it("carries the holder's avatarId beside claimed and playerId, absent — not null, not undefined-as-a-key — for a holder with none", () => {
		const { match } = avatarHarness(new Map([[ALICE, 'wanderer']]));
		match.claim(ALICE);
		match.claim(BOB);
		expect(match.session.seatIdentities()).toEqual([
			{ seat: 0, claimed: true, playerId: null, avatarId: 'wanderer' },
			{ seat: 1, claimed: true, playerId: null },
		]);
		// `toEqual` above would pass just as well for `avatarId: undefined`; the
		// key itself has to be checked to catch that regression (D-avatar-field.md
		// §3, "why the key is absent rather than `avatarId: undefined`").
		expect(match.session.seatIdentities()[1]).not.toHaveProperty('avatarId');
		const wire = JSON.stringify(match.session.seatIdentities());
		expect(wire).toContain('"avatarId":"wanderer"');
		expect(wire).not.toContain('"avatarId":null');
	});

	it('has no face for a seat nobody holds yet', () => {
		const { match } = avatarHarness(new Map([[ALICE, 'wanderer']]));
		for (const identity of match.session.seatIdentities()) expect(identity).not.toHaveProperty('avatarId');
	});

	it('holds once Forge has opened the seat, unaffected by it', () => {
		const { match, host } = avatarHarness(new Map([[ALICE, 'wanderer']]));
		match.claim(ALICE);
		host.push(...OPENING);
		// Seat 1's own coin-toss Play/Draw bar is the last thing `OPENING` sent
		// it — genuinely still open, since nothing in this replay presses it —
		// so `waitingOn` correctly carries that, unaffected by the claim.
		// …and the coin toss that bar IS (AE17) rides on both rows, the same object.
		const coinToss = { winner: 1, at: expect.any(Number) as number };
		expect(match.session.seatIdentities()).toEqual([
			{ seat: 0, claimed: true, playerId: 0, avatarId: 'wanderer', coinToss },
			{ seat: 1, claimed: false, playerId: 1, waitingOn: { method: 'confirm', hostCard: null }, holds: true, coinToss },
		]);
	});

	it("falls back to the spec's probe-only avatarId for a match no room started, and the room's face wins over it", () => {
		const { factory } = replayFactory();
		const faces = new Map([[BOB, 'knight']]);
		const registry = createMatchRegistry({ host: factory, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, seatAvatar: (_m, owner) => faces.get(owner) });
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0], avatarId: 'mage' }, { ...TWO_HUMANS.seats[1], avatarId: 'herald' }] } as MatchSpecWithIdentity);
		expect(match.session.seatIdentities().map((s) => s.avatarId)).toEqual([undefined, undefined]);
		match.claim(ALICE);
		match.claim(BOB);
		expect(match.session.seatIdentities().map((s) => s.avatarId)).toEqual(['mage', 'knight']);
	});

	/* Q6 (wave 32): an avatar changed mid-match. */

	it("re-reads the holder's face and tells everyone the whole roster when a seat's avatar changes", () => {
		const faces = new Map([[ALICE, 'sage']]);
		const { match, told, logs } = avatarHarness(faces);
		match.claim(ALICE);
		match.claim(BOB);
		faces.set(BOB, 'herald');
		match.session.seatAvatarChanged(1);
		expect(told).toEqual([
			[
				{ seat: 0, claimed: true, playerId: null, avatarId: 'sage' },
				{ seat: 1, claimed: true, playerId: null, avatarId: 'herald' },
			],
		]);
		expect(logs).toContainEqual({ evt: 'seat-avatar', matchId: match.id, seat: 1, avatarId: 'herald' });
		faces.delete(ALICE);
		match.session.seatAvatarChanged(0);
		expect(told.at(-1)?.[0]).not.toHaveProperty('avatarId');
		match.session.seatAvatarChanged(7);
		expect(told).toHaveLength(2);
	});

	it("carries the holder's picture and cosmetics as `look`, asked each roster, never for a seat nobody holds", () => {
		const { factory } = replayFactory();
		const looks = new Map([[ALICE, { picture: 'https://cdn.discordapp.com/avatars/1/a.png', cosmetics: { overlay: 'overlay.halo' } }]]);
		const registry = createMatchRegistry({
			host: factory,
			log: () => undefined,
			overGraceMs: 60_000,
			emit: () => undefined,
			seatLook: (_matchId, owner) => looks.get(owner),
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		expect(match.session.seatIdentities()[0]).not.toHaveProperty('look');
		match.claim(ALICE);
		match.claim(BOB);
		expect(match.session.seatIdentities()[0]?.look).toEqual(looks.get(ALICE));
		expect(match.session.seatIdentities()[1]).not.toHaveProperty('look');
		looks.delete(ALICE);
		expect(match.session.seatIdentities()[0]).not.toHaveProperty('look');
	});
});

/**
 * The OTHER seat's view of an open ask — `seatIdentities()`'s
 * `waitingOn`, carried on `forge:seats` the same way item 4's `avatarId` is (see
 * that method's own header on why this is not folded into `MatchSnapshot`).
 */
describe("a seat's open ask or payment, for the other seat's banner", () => {
	function waitingHarness(chooser?: 0 | 1): Harness & { told: SeatIdentity[][] } {
		const { factory, hosts } = replayFactory();
		const sent: Harness['sent'] = [];
		const logs: Record<string, unknown>[] = [];
		const told: SeatIdentity[][] = [];
		const registry = createMatchRegistry({
			host: factory,
			log: (e) => logs.push(e),
			overGraceMs: 60_000,
			emit: (_match, seat, envelope) => sent.push({ seat, envelope }),
			seatsChanged: (_match, seats) => told.push(seats),
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], ...(chooser === undefined ? {} : { chooser }) });
		return { match, host: hosts[0] as ReplayHost, sent, logs, told };
	}

	it('is absent for both seats before anything has been sent', () => {
		const h = waitingHarness();
		for (const identity of h.match.session.seatIdentities()) expect(identity).not.toHaveProperty('waitingOn');
	});

	it("appears on the ASKING seat's own entry — never the other seat's — once the ask has stayed open past the grace, and clears the instant it is answered", () => {
		vi.useFakeTimers();
		const h = waitingHarness();
		h.host.push(...OPENING);
		// Seat 1's own coin-toss bar, pressed — same as a real browser's click —
		// so what follows is checked against a seat that has settled past it,
		// not one `OPENING`'s own replay happens to leave sitting on it.
		h.match.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
		vi.advanceTimersByTime(200);
		const before = h.told.length;
		h.host.push(PROBE_ASK);
		expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'showConfirmDialog', hostCard: null } });
		expect(h.match.session.seatIdentities()[1]).not.toHaveProperty('waitingOn');
		// The halt is told at once; the sentence waits out its grace.
		expect(h.told.length, 'the halt is told at once').toBe(before + 1);
		expect(h.told.at(-1)![0]).toMatchObject({ holds: true });
		expect(h.told.at(-1)![0], 'not the sentence yet: the grace').not.toHaveProperty('waitingOn');
		vi.advanceTimersByTime(150);
		expect(h.told.length, 'told once the ask outlived the grace').toBeGreaterThan(before);
		expect(h.told.at(-1)![0]).toMatchObject({ waitingOn: { method: 'showConfirmDialog', hostCard: null } });
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		const toldBefore = h.told.length;
		h.match.session.fromClient(0, reply(callId, true));
		expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
		expect(h.told.length, 'the clear is told at once, no grace').toBe(toldBefore + 1);
		expect(h.told.at(-1)![0]).not.toHaveProperty('waitingOn');
	});

	it('an ask the browser answers inside the grace is never told to the other seat — no flash', () => {
		// The other screen flashed "Waiting for Alice to decide…" twice per land before the grace
		// (CI run 37842845722).
		vi.useFakeTimers();
		const h = waitingHarness();
		h.host.push(...OPENING);
		h.match.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
		vi.advanceTimersByTime(200);
		const before = h.told.length;
		h.host.push(PROBE_ASK);
		vi.advanceTimersByTime(20);
		h.match.session.fromClient(0, reply((PROBE_ASK.frame as { callId: string }).callId, true));
		vi.advanceTimersByTime(500);
		// The chain halted and went on — told, both ways, at once — but no sentence ever reached the other seat.
		expect(h.told.slice(before).map((seats) => seats[0]!.holds === true), 'the halt, then its end').toEqual([true, false]);
		expect(h.told.slice(before).filter((seats) => seats[0]!.waitingOn !== undefined), 'nothing said: the wait never outlived the grace').toEqual([]);
		expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
	});

	describe("the seat's own click's one-ability offer, which its browser answers by itself", () => {
		const offer = (callId: string, hostCard: number) => ({
			t: 'frame' as const,
			seat: 0,
			frame: {
				kind: 'ask' as const,
				callId,
				method: 'getAbilityToPlay' as const,
				hostCard: { kind: 'card' as const, id: hostCard },
				abilities: [{ kind: 'spellAbility' as const, id: 255, label: 'Play land' }],
				triggerEvent: null,
			},
		});
		const click = (h: Harness, card: number) =>
			h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: card }, otherCardViewsToSelect: [], triggerEvent: null }));

		it('is never told to the other seat, however long a loaded browser takes to answer it', () => {
			// On the CI runners: the browser's reply took 154 and 371 ms, past the grace, and bob read
			// "Waiting for Alice to decide…" for a land Alice had already played (e2e/w62-bounce.spec.ts).
			vi.useFakeTimers();
			const h = waitingHarness();
			h.host.push(...OPENING);
			h.match.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
			vi.advanceTimersByTime(200);
			const before = h.told.length;
			click(h, 121);
			h.host.push(offer('land-1', 121));
			expect(h.sent.some((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === 'land-1'), 'the browser is asked').toBe(true);
			vi.advanceTimersByTime(400);
			expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
			expect(h.told.slice(before).some((seats) => seats[0]?.waitingOn !== undefined), 'never told').toBe(false);
		});

		it('nor is a counterspell’s lone stack target — the same rule the browser answers it by', () => {
			// Mana Leak's "Select target spell" is min 0 (`yield.jvm.test.ts` S6), so the server leaves it
			// to the browser; the other seat read "Waiting for Alice to choose cards…" while it did.
			vi.useFakeTimers();
			const h = waitingHarness();
			h.host.push(...OPENING);
			h.match.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
			vi.advanceTimersByTime(200);
			const before = h.told.length;
			h.host.push({
				t: 'frame',
				seat: 0,
				frame: {
					kind: 'ask',
					callId: 'leak-1',
					method: 'getChoices',
					message: 'Select target spell',
					min: 0,
					max: 1,
					choices: [{ key: 'c0', label: 'Memnite', ref: { kind: 'stackItem', id: 7 } }],
					selected: [],
				},
			});
			expect(h.sent.some((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === 'leak-1'), 'the browser is asked').toBe(true);
			vi.advanceTimersByTime(400);
			expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
			expect(h.told.slice(before).some((seats) => seats[0]?.waitingOn !== undefined), 'never told').toBe(false);
		});

		it('under full control the browser answers it all the same: never told', () => {
			vi.useFakeTimers();
			const h = waitingHarness();
			h.host.push(...OPENING);
			h.match.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
			h.match.session.setFullControl(0, true);
			vi.advanceTimersByTime(200);
			const before = h.told.length;
			click(h, 121);
			h.host.push(offer('land-2', 121));
			vi.advanceTimersByTime(400);
			expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
			expect(h.told.slice(before).some((seats) => seats[0]?.waitingOn !== undefined), 'never told').toBe(false);
		});
	});

	it('a wait that appears is told after the grace even while frames keep re-checking it — the grace is a delay, never a debounce (AE16)', () => {
		// An End Turn crawl re-checks on almost every frame; resetting the timer each time told the
		// wait only when the crawl stopped, ~5 s late (CI runners: 451, 5045, 837 ms).
		vi.useFakeTimers();
		const h = waitingHarness();
		h.host.push(...OPENING);
		h.match.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
		vi.advanceTimersByTime(200);
		const before = h.told.length;
		h.host.push(PROBE_ASK);
		const recheck = (h.match.session as unknown as { checkWaitingOn(): void }).checkWaitingOn.bind(h.match.session);
		for (let i = 0; i < 10; i++) {
			vi.advanceTimersByTime(40);
			recheck();
		}
		expect(h.told.length, 'told within the grace of the wait appearing, not after the re-checks stopped').toBeGreaterThan(before);
		expect(h.match.session.seatIdentities()[0]).toHaveProperty('waitingOn');
	});

	it('stays while the asked seat is away — its ask is still open — and clears on its answer', () => {
		const h = waitingHarness();
		h.host.push(...OPENING, PROBE_ASK);
		expect(h.match.session.seatIdentities()[0]).toHaveProperty('waitingOn');
		h.match.seatDisconnected(0);
		expect(h.match.session.seatIdentities()[0]).toHaveProperty('waitingOn');
		h.match.session.fromClient(0, reply((PROBE_ASK.frame as { callId: string }).callId, true));
		expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
	});

	// The rejoin audit, 2026-10-19: the one still at the table read "is choosing…" for a player who was gone.
	it('tells the other seat when a player has left past the grace, and when they are back', () => {
		const h = waitingHarness();
		h.host.push(...OPENING);
		// A seat nobody has left is not away — not before its player ever joined either.
		expect(h.match.session.seatIdentities().map((s) => s.away)).toEqual([undefined, undefined]);
		const before = h.told.length;
		h.match.seatDisconnected(0);
		expect(h.match.session.seatIdentities()[0]?.away).toBe(true);
		expect(h.told.at(-1)?.[0]?.away, 'told at once, to everyone in the match').toBe(true);
		expect(h.told.length).toBeGreaterThan(before);
		h.match.seatConnected(0);
		expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('away');
		expect(h.told.at(-1)?.[0]).not.toHaveProperty('away');
	});

	it('does not re-send the roster when the fact it carries has not moved', () => {
		const h = waitingHarness();
		h.host.push(...OPENING);
		const before = h.told.length;
		// A second identical state frame changes nothing `waitingOn` cares about.
		h.host.push(OPENING[OPENING.length - 1] as BridgeLine);
		expect(h.told.length).toBe(before);
	});

	/**
	 * The isolation half (`e2e/play.spec.ts`'s own check, mirrored server-side):
	 * a card named in the asking seat's OWN hand must never resolve to a name
	 * for the other seat, and a card on the battlefield — public either way —
	 * must. Built by hand rather than from the recorded transcript: the 31-line
	 * fixture never reaches a real battlefield.
	 */
	describe('the host card is resolved against the OTHER seat, never the asker', () => {
		const list = (...ids: number[]) => ({ t: 'list', v: ids.map((v) => ({ t: 'int', v })) });
		const card = (id: number, name: string) => ({ [String(deltaKeyOf(DELTA_TYPE.card, id))]: { _type: DELTA_TYPE.card, _id: id, Name: { t: 'str', v: name } } });
		function gameView(player0Extra: Record<string, unknown>): Record<string, unknown> {
			return {
				[String(deltaKeyOf(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, Players: list(0, 1) },
				[String(deltaKeyOf(DELTA_TYPE.player, 0))]: { _type: DELTA_TYPE.player, _id: 0, Name: { t: 'str', v: 'Seat 1' }, Life: { t: 'int', v: 20 }, ...player0Extra },
				[String(deltaKeyOf(DELTA_TYPE.player, 1))]: { _type: DELTA_TYPE.player, _id: 1, Name: { t: 'str', v: 'Seat 2' }, Life: { t: 'int', v: 20 } },
			};
		}
		function openGame(h: Harness, table: Record<string, unknown>): void {
			h.host.push(
				{ t: 'frame', seat: 1, frame: { kind: 'notify', method: 'setGameView', payload: { gameView: table, sequenceNumber: -1 } } },
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'setGameView', payload: { gameView: table, sequenceNumber: -1 } } },
				{ t: 'frame', seat: 1, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [1] } } },
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [0] } } },
			);
		}
		function askAbout(h: Harness, cardId: number): void {
			h.host.push(
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'deciding', card: { kind: 'card', id: cardId } } },
				{ t: 'frame', seat: 0, frame: { kind: 'ask', callId: 'w60-ask', method: 'showConfirmDialog', message: 'm', title: 't', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: false } },
			);
		}

		it('names a public (battlefield) card to the other seat', () => {
			const h = waitingHarness();
			const table = { ...gameView({ Battlefield: list(500) }), ...card(500, 'Public Permanent') };
			openGame(h, table);
			askAbout(h, 500);
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'showConfirmDialog', hostCard: 'Public Permanent' } });
		});

		it("never names a card the asking seat's own hand holds, even though the asker's own entry is the one carrying the fact", () => {
			const h = waitingHarness();
			const table = { ...gameView({ Hand: list(501) }), ...card(501, 'Secret In Hand') };
			openGame(h, table);
			askAbout(h, 501);
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'showConfirmDialog', hostCard: null } });
		});
	});

	/**
	 * `setSelectables` is never an `OpenAsk` — Thirst for Knowledge's own
	 * discard reaches the wire as exactly this, confirmed against the real jar
	 * (`docs/planning/wave60-evidence/B/waiting.md`), with no card on the
	 * priority prompt that preceded it — the shape every case below reproduces.
	 */
	describe('a selection (setSelectables) counts as waitingOn too — Thirst for Knowledge’s own shape', () => {
		const list = (...ids: number[]) => ({ t: 'list', v: ids.map((v) => ({ t: 'int', v })) });
		const card = (id: number, name: string) => ({ [String(deltaKeyOf(DELTA_TYPE.card, id))]: { _type: DELTA_TYPE.card, _id: id, Name: { t: 'str', v: name } } });
		/** A game whose `Stack` names exactly one item, whose `SourceCard` is `cardId`. */
		function gameViewWithStack(stackCardId: number, stackCardName: string): Record<string, unknown> {
			return {
				[String(deltaKeyOf(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, Players: list(0, 1), Stack: list(900) },
				[String(deltaKeyOf(DELTA_TYPE.player, 0))]: { _type: DELTA_TYPE.player, _id: 0, Name: { t: 'str', v: 'Seat 1' }, Life: { t: 'int', v: 20 } },
				[String(deltaKeyOf(DELTA_TYPE.player, 1))]: { _type: DELTA_TYPE.player, _id: 1, Name: { t: 'str', v: 'Seat 2' }, Life: { t: 'int', v: 20 } },
				[String(deltaKeyOf(DELTA_TYPE.stackItem, 900))]: { _type: DELTA_TYPE.stackItem, _id: 900, SourceCard: { t: 'int', v: stackCardId } },
				...card(stackCardId, stackCardName),
			};
		}
		function openGame(h: Harness, table: Record<string, unknown>): void {
			h.host.push(
				{ t: 'frame', seat: 1, frame: { kind: 'notify', method: 'setGameView', payload: { gameView: table, sequenceNumber: -1 } } },
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'setGameView', payload: { gameView: table, sequenceNumber: -1 } } },
				{ t: 'frame', seat: 1, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [1] } } },
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [0] } } },
				// The priority prompt that precedes the resolve — card: null, exactly as measured.
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Priority: Seat 1\nStack: 1 to Resolve.', card: null } },
			);
		}
		function openSelection(h: Harness, min: number, max: number, cardIds: number[]): void {
			h.host.push({
				t: 'frame',
				seat: 0,
				frame: { kind: 'notify', method: 'setSelectables', cards: cardIds.map((id) => ({ kind: 'card', id })), min, max, players: [] },
			});
		}

		it('min === max === 1 reuses chooseSingleEntityForEffect’s own verb slot', () => {
			const h = waitingHarness();
			openGame(h, gameViewWithStack(81, 'Thirst for Knowledge'));
			openSelection(h, 1, 1, [82]);
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'chooseSingleEntityForEffect', hostCard: 'Thirst for Knowledge' } });
		});

		it('any other min/max reuses getChoices’ own verb slot, and the host card falls back to the stack’s top when the prompt carries none', () => {
			const h = waitingHarness();
			openGame(h, gameViewWithStack(81, 'Thirst for Knowledge'));
			openSelection(h, 2, 2, [82, 83, 84, 85, 86]);
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'getChoices', hostCard: 'Thirst for Knowledge' } });
		});

		// Trailer cut 2 (counterwar.mkv ~30 s): "Waiting for Nightjar to choose cards for Force of Will…"
		// while Nightjar picked Spell Pierce's target. Forge asks a spell's targets while it is cast, before
		// it is on the stack, and the bridge names no source then: the stack's top was someone else's spell.
		it("a spell's target while it is being cast names that spell, and reads as choosing a target", () => {
			const h = waitingHarness();
			openGame(h, { ...gameViewWithStack(81, 'Force of Will'), ...card(87, 'Spell Pierce') });
			h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 87 }, otherCardViewsToSelect: [], triggerEvent: null }));
			h.host.push({
				t: 'frame',
				seat: 0,
				frame: { kind: 'ask', callId: 'pierce-1', method: 'getAbilityToPlay', hostCard: { kind: 'card', id: 87 }, abilities: [{ kind: 'spellAbility', id: 301, label: 'Spell Pierce' }], triggerEvent: null },
			});
			h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'reply', callId: 'pierce-1', method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 301, label: 'Spell Pierce' } }));
			h.host.push({
				t: 'frame',
				seat: 0,
				frame: {
					kind: 'ask',
					callId: 'pierce-2',
					method: 'getChoices',
					message: 'Select target noncreature spell',
					min: 1,
					max: 1,
					choices: [
						{ key: 'c0', label: 'Force of Will', ref: { kind: 'stackItem', id: 900 } },
						{ key: 'c1', label: 'Counterspell', ref: { kind: 'stackItem', id: 901 } },
					],
					selected: [],
				},
			});
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'target', hostCard: 'Spell Pierce' } });
		});

		it('never names the spell being cast while the other seat cannot see it yet', () => {
			const h = waitingHarness();
			const table = gameViewWithStack(81, 'Force of Will');
			const seat0 = String(deltaKeyOf(DELTA_TYPE.player, 0));
			openGame(h, { ...table, [seat0]: { ...(table[seat0] as object), Hand: list(87) }, ...card(87, 'Spell Pierce') });
			h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 87 }, otherCardViewsToSelect: [], triggerEvent: null }));
			h.host.push({
				t: 'frame',
				seat: 0,
				frame: { kind: 'ask', callId: 'pierce-1', method: 'getAbilityToPlay', hostCard: { kind: 'card', id: 87 }, abilities: [{ kind: 'spellAbility', id: 301, label: 'Spell Pierce' }], triggerEvent: null },
			});
			h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'reply', callId: 'pierce-1', method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 301, label: 'Spell Pierce' } }));
			h.host.push({
				t: 'frame',
				seat: 0,
				frame: { kind: 'ask', callId: 'pierce-2', method: 'getChoices', message: 'Select target noncreature spell', min: 1, max: 1, choices: [{ key: 'c0', label: 'Force of Will', ref: { kind: 'stackItem', id: 900 } }, { key: 'c1', label: 'Counterspell', ref: { kind: 'stackItem', id: 901 } }], selected: [] },
			});
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'target', hostCard: null } });
		});

		it("a trigger's target selection reads as choosing a target too", () => {
			const h = waitingHarness();
			openGame(h, gameViewWithStack(81, 'Valakut, the Molten Pinnacle'));
			h.host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Valakut, the Molten Pinnacle - Select any target', card: null } });
			openSelection(h, 1, 1, [82]);
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'target', hostCard: 'Valakut, the Molten Pinnacle' } });
		});

		it('clears the instant clearSelectables arrives, with the ask still open', () => {
			const h = waitingHarness();
			openGame(h, gameViewWithStack(81, 'Thirst for Knowledge'));
			openSelection(h, 2, 2, [82, 83, 84, 85, 86]);
			expect(h.match.session.seatIdentities()[0]).toHaveProperty('waitingOn');
			h.host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'clearSelectables' } });
			expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
		});
	});

	/**
	 * The coin toss (Play/Draw), the opening Keep/Mulligan, and an ORDINARY
	 * priority window all answer through `updateButtons` alone — no
	 * `OpenAsk`, no selection, no payment, and (for an ordinary window with
	 * something castable) often no stored ask either, once this server's own
	 * auto-pass has had a chance to decide it. `SeatState.wireButtonsLive`
	 * (`Match.send`'s own note) is the one fact that already tracks "this
	 * seat's own bar is currently live" correctly through every auto-pass
	 * correction, so it is the catch-all underneath the three specific
	 * branches above. Confirmed against a real two-browser run: without the
	 * two pregame bars counting, the OTHER seat's own pregame pop-up never
	 * appeared while bob was choosing play-or-draw or deciding his mulligan;
	 * without ORDINARY priority also counting, the OTHER seat's small corner
	 * line never appeared once the game was properly under way either — the
	 * fact this whole feature replaced used to read ANY enabled button one,
	 * priority included, off the viewer's OWN bar.
	 */
	describe('an answer bar (coin toss, opening Keep/Mulligan, or ordinary priority) counts too', () => {
		function barFrame(seat: number, label1: string, label2: string, enable1: boolean, enable2: boolean) {
			return {
				t: 'frame' as const,
				seat,
				frame: { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: seat }, label1, label2, enable1, enable2, focus1: enable1 },
			};
		}

		it('the coin toss’s own Play/Draw bar', () => {
			const h = waitingHarness();
			h.host.push(barFrame(0, 'Play', 'Draw', true, true));
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'confirm', hostCard: null } });
		});

		// A series' next game: the previous loser chooses, and nothing was tossed.
		it('shows no coin when the match names who chooses — the previous game’s loser', () => {
			const h = waitingHarness(1);
			h.host.push(barFrame(1, 'Play', 'Draw', true, true));
			for (const identity of h.match.session.seatIdentities()) expect(identity).not.toHaveProperty('coinToss');
			expect(h.match.session.seatIdentities()[1]).toMatchObject({ waitingOn: { method: 'confirm', hostCard: null } });
		});

		// AE17 — the operator, three times: "both players should see the coinflip". Forge tells only the
		// winner; the server tells both, at once (no grace), and withdraws it when the winner answers.
		it('the coin toss is told to BOTH seats the instant the winner’s Play/Draw bar goes live, and withdrawn when that bar changes', () => {
			const h = waitingHarness();
			for (const identity of h.match.session.seatIdentities()) expect(identity).not.toHaveProperty('coinToss');
			const before = h.told.length;
			h.host.push(barFrame(1, 'Play', 'Draw', true, true));
			const ids = h.match.session.seatIdentities();
			expect(ids[0]).toMatchObject({ coinToss: { winner: 1 } });
			expect(ids[1]).toMatchObject({ coinToss: { winner: 1 } });
			expect(typeof (ids[0] as { coinToss?: { at: number } }).coinToss?.at).toBe('number');
			expect(h.told.length, 'told at once — a coin toss is never a flash').toBe(before + 1);
			expect(h.told.at(-1)![0]).toMatchObject({ coinToss: { winner: 1 } });
			// The loser's own bar changing is not the answer.
			h.host.push(barFrame(0, 'OK', 'End Turn', false, false));
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ coinToss: { winner: 1 } });
			// The winner's bar moving on IS the answer: withdrawn, both told.
			const toldBefore = h.told.length;
			h.host.push(barFrame(1, 'Keep', 'Mulligan', true, true));
			for (const identity of h.match.session.seatIdentities()) expect(identity).not.toHaveProperty('coinToss');
			expect(h.told.length).toBe(toldBefore + 1);
		});

		it('the opening hand’s own Keep/Mulligan bar', () => {
			const h = waitingHarness();
			h.host.push(barFrame(0, 'Keep', 'Mulligan', true, true));
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'confirm', hostCard: null } });
		});

		it('an ordinary priority window (a "Priority: …" prompt, OK / End Turn live) counts too — as `priority`, never as a decision', () => {
			// The operator, 2026-10-08 (AE13), after Selesnya Sanctuary bounced itself with no choice to
			// make: "it still shows 'Waiting for Bella to decide…' as if i needed to make a choice there."
			// Holding priority is a wait, not a decision: the client draws it with no verb.
			const h = waitingHarness();
			h.host.push(
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Priority: Seat 1\nTurn: 1 (Seat 1)\nPhase: Main phase, precombat\nStack: Empty', card: null } },
				barFrame(0, 'OK', 'End Turn', true, true),
			);
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'priority', hostCard: null } });
		});

		it('a bar alone with no "Priority:" prompt (the pregame shape) stays `confirm`', () => {
			const h = waitingHarness();
			h.host.push(barFrame(0, 'OK', 'End Turn', true, true));
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'confirm', hostCard: null } });
		});

		it('a disabled bar of any shape carries nothing — Forge has not actually left this seat a live button', () => {
			const h = waitingHarness();
			h.host.push(barFrame(0, 'OK', 'End Turn', false, false));
			expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
		});

		it('a real payment reports `pay`, not the generic bar fallback, even though its own Auto bar is also live', () => {
			const h = waitingHarness();
			h.host.push(
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Pay Mana Cost: {1}', card: null } },
				barFrame(0, 'Auto', 'Cancel', true, true),
			);
			expect(h.match.session.seatIdentities()[0]).toMatchObject({ waitingOn: { method: 'pay', hostCard: null } });
		});

		it('a seat\'s own yield after End Turn ("Yielding until …", only Cancel live) carries nothing — it passed priority and decides nothing', () => {
			// The operator, 2026-10-11, with full control on the other seat: "i see 'Waiting for Hadoku to
			// decide…' but on Hadoku's side, there is nothing since they clicked end turn".
			const h = waitingHarness();
			h.host.push(
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Yielding until end of turn.\nYou may cancel this yield to take an action.', card: null } },
				barFrame(0, 'OK', 'Cancel', false, true),
			);
			expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
		});

		it('clears the instant the seat presses, the same as a real browser click', () => {
			const h = waitingHarness();
			// `fromClient` only acts once the match is running — both seats open.
			h.host.push(
				{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [0] } } },
				{ t: 'frame', seat: 1, frame: { kind: 'notify', method: 'openView', payload: { myPlayers: [1] } } },
			);
			h.host.push(barFrame(0, 'Play', 'Draw', true, true));
			expect(h.match.session.seatIdentities()[0]).toHaveProperty('waitingOn');
			expect(h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }))).toEqual({ ok: true });
			expect(h.match.session.seatIdentities()[0]).not.toHaveProperty('waitingOn');
		});
	});
});

describe('per-recipient emission, over whole serialised payloads', () => {
	const h = harness();
	h.host.push(...TRANSCRIPT);
	const raw = [0, 1].map((seat) => rawStatesOf(TRANSCRIPT, seat));

	it.each([0, 1])("seat %i's envelopes carry none of the other seat's hidden cards", (seat) => {
		const { secrets, hiddenCards } = secretsFor(raw[seat] ?? [], seat);
		expect(hiddenCards.size).toBeGreaterThan(40); // a hand and two libraries
		expect(secrets.size).toBeGreaterThan(0);
		const rawText = TRANSCRIPT.filter((l) => l.t === 'frame' && l.seat === seat)
			.map((l) => JSON.stringify(l))
			.join('\n');
		// Not vacuous: Forge's own stream to this seat carries every secret.
		expect(leaked(secrets, rawText).length).toBe(secrets.size);

		const emitted = envelopesFor(h, seat).map((e) => JSON.stringify(e)).join('\n');
		expect(leaked(secrets, emitted)).toEqual([]);
	});

	it('never hands a frame for one seat to the other — every emit names the seat the bridge named', () => {
		// the transcript's own closing window — seat 1's opening
		// Upkeep priority — is auto-passed (Upkeep is not a stop phase), so BOTH
		// halves are withheld (`decidePendingWindow`) rather than forwarded: a
		// window the server answers sends nothing at all, not even its buttons
		// disabled (see that method's own header on why). That is the two bridge
		// frames this harness does NOT re-emit 1:1 — read off the log, never
		// guessed, so a different fixture change cannot hide behind it.
		const withheld = h.logs.filter((l) => l.evt === 'prompt-withheld');
		expect(withheld).toEqual([{ evt: 'prompt-withheld', matchId: h.match.id, seat: 1, kind: 'priority', why: 'auto-pass' }]);
		const expected = TRANSCRIPT.filter((l) => l.t === 'frame').map((l) => (l as { seat: number }).seat);
		// Each bridge frame becomes exactly one emit, to the same seat, except
		// early state frames (re-ordered behind openView, not re-routed) and the
		// withheld pair above.
		const expectedSeats = [...expected].sort();
		expectedSeats.splice(expectedSeats.lastIndexOf(1), 1);
		expectedSeats.splice(expectedSeats.lastIndexOf(1), 1);
		// The watcher channel is a third, DERIVED stream (one per match, off seat
		// 0's state) and not a routing of any bridge frame, so it is set aside here.
		expect(h.sent.filter((s) => s.seat !== WATCHER_SEAT).map((s) => s.seat).sort()).toEqual(expectedSeats);
		for (const seat of [0, 1]) {
			const bridgeMethods = TRANSCRIPT.filter((l) => l.t === 'frame' && l.seat === seat)
				.map((l) => (l as { frame: { method: string } }).frame.method)
				.sort();
			if (seat === 1) {
				bridgeMethods.splice(bridgeMethods.indexOf('showPromptMessage'), 1);
				bridgeMethods.splice(bridgeMethods.indexOf('updateButtons'), 1);
			}
			expect(envelopesFor(h, seat).map((e) => e.frame.method).sort()).toEqual(bridgeMethods);
		}
	});

	it('emits only envelopes a browser accepts', () => {
		for (const { envelope } of h.sent) {
			const parsed = ServerEnvelopeSchema.safeParse(envelope);
			expect(parsed.success ? [] : parsed.error.issues.slice(0, 3)).toEqual([]);
			expect(safeParseServerFrame(envelope.frame).ok).toBe(true);
		}
	});

	it('sends openView before any state frame, so the client knows who it is first', () => {
		for (const seat of [0, 1]) {
			const tierC = envelopesFor(h, seat).filter((e) =>
				['openView', 'setGameView', 'applyDelta'].includes(e.frame.method),
			);
			expect(tierC[0]?.frame.method).toBe('openView');
		}
	});
});

describe("regression: the red jvm.test.ts run ('Flying'), from its captured frames", () => {
	const lines = loadTranscript(FLYING_FILE, FLYING_MATCH);
	const states = rawStatesOf(lines, 1);
	const last = states[states.length - 1] as Map<string, import('./visibility.js').WireObj>;
	const hand = (last.get('268435457')?.Hand as { v: { v: number }[] }).v.map((x) => x.v);
	const library = (last.get('268435457')?.Library as { v: { v: number }[] }).v.map((x) => x.v);

	it('holds the case exactly: a hidden library card whose whole rules text is "Flying", and visible flyers in hand', () => {
		expect(library).toContain(99);
		expect(identifyingStrings(last, 99)).toContain('Flying');
		expect(identifyingStrings(last, 99)).toContain('Bog Imp');
		for (const id of [96, 100]) {
			expect(hand).toContain(id);
			// Visible only as a keyword — which the old `str`-only `allowed` never collected.
			expect(identifyingStrings(last, id)).not.toContain('Flying');
			expect(everyString(last, id)).toContain('Flying');
		}
	});

	it('no longer counts "Flying" as a secret, and still counts the hidden card\'s name', () => {
		const { secrets, hiddenCards } = secretsFor(states, 1);
		expect(hiddenCards.has(99)).toBe(true);
		expect(secrets.has('Flying')).toBe(false);
		expect(secrets.has('Bog Imp')).toBe(true);
	});

	it("puts none of seat 1's secrets in what seat 1 is sent — and the projection hides card 99 whole", () => {
		const h = harness();
		h.host.push(...lines);
		const emitted = envelopesFor(h, 1).map((e) => JSON.stringify(e)).join('\n');
		const raw = lines.filter((l) => l.t === 'frame').map((l) => JSON.stringify(l)).join('\n');
		const { secrets } = secretsFor(states, 1);
		expect(secrets.size).toBeGreaterThan(40);
		expect(leaked(secrets, raw).length).toBe(secrets.size);
		expect(leaked(secrets, emitted)).toEqual([]);
		for (const e of envelopesFor(h, 1)) {
			if (e.frame.method !== 'applyDelta' && e.frame.method !== 'setGameView') continue;
			const table =
				e.frame.method === 'applyDelta'
					? { ...e.frame.payload.packet.newObjects, ...e.frame.payload.packet.objectDeltas }
					: e.frame.payload.gameView;
			for (const obj of Object.values(table) as { _type: number; _id: number }[]) {
				if (obj._type === DELTA_TYPE.cardState) expect(cardIdOfState(obj._id)).not.toBe(99);
			}
		}
	});
});

describe('regression: a spell on the stack (prompts.jvm.test.ts, the Arc Lightning row)', () => {
	// The Tier C stream: at packet 20 (seq 20) Alice's Gemini Engine (card 77) has left her hand
	// for the stack — GameView.Stack names stack item 33, whose SourceCard is 77 — and it reaches
	// the battlefield one packet later. A cast spell is public, so seat 0 is sent its name. The
	// oracle once read shown cards off the player zones only, so a check that landed while a
	// spell sat on the stack called the spell a leak.
	const frames = fixtureFrames();
	const linesUpTo = (n: number): BridgeLine[] => frames.slice(0, n).map((frame) => ({ t: 'frame', seat: 0, frame }) as BridgeLine);
	const emittedUpTo = (n: number): string => {
		const projector = createProjector(0);
		return frames
			.slice(0, n)
			.map((f) => JSON.stringify(projector.project(f)))
			.join('\n');
	};

	it('holds the case: card 77 is on the stack at packet 20 and was in the opponent\'s hand before', () => {
		const states = rawStatesOf(linesUpTo(20), 0);
		const last = states[states.length - 1] as Map<string, WireObj>;
		expect(last.get(deltaKey(DELTA_TYPE.card, 77))?.Zone).toMatchObject({ v: 'Stack' });
		expect(identifyingStrings(last, 77)).toContain('Gemini Engine');
		expect(secretsFor(rawStatesOf(linesUpTo(19), 0), 0).secrets.has('Gemini Engine')).toBe(true);
	});

	it('counts a card on the stack as shown, and the projection that sends its name leaks nothing', () => {
		const { secrets, hiddenCards } = secretsFor(rawStatesOf(linesUpTo(20), 0), 0);
		expect(hiddenCards.has(77)).toBe(false);
		expect(secrets.has('Gemini Engine')).toBe(false);
		expect(leaked(['Gemini Engine'], emittedUpTo(20))).toEqual(['Gemini Engine']);
		expect(secrets.size).toBeGreaterThan(0);
		expect(leaked(secrets, emittedUpTo(20))).toEqual([]);
	});

	it('still keeps the card secret while it is in hand, and the projection does not send it', () => {
		const { secrets } = secretsFor(rawStatesOf(linesUpTo(19), 0), 0);
		expect(secrets.has('Gemini Engine')).toBe(true);
		expect(leaked(secrets, emittedUpTo(19))).toEqual([]);
	});
});

describe("regression: a card in both a precon's main deck and its sideboard (jvm.test.ts, seed 936747)", () => {
	// "Arcane Tempo" lists Beacon Bolt in [Main] AND [Sideboard]. Seat 0 is sent its own
	// sideboard with names, and the library copy's name once read as leaked by it.
	const list = (...ids: number[]) => ({ t: 'list', v: ids.map((v) => ({ t: 'int', v })) });
	const card = (id: number, name: string): [string, WireObj] => [
		deltaKey(DELTA_TYPE.card, id),
		{ _type: DELTA_TYPE.card, _id: id, Name: { t: 'str', v: name } },
	];
	const state = new Map<string, WireObj>([
		[deltaKey(DELTA_TYPE.player, 0), { _type: DELTA_TYPE.player, _id: 0, Library: list(17), Sideboard: list(71) }],
		[deltaKey(DELTA_TYPE.player, 1), { _type: DELTA_TYPE.player, _id: 1, Library: list(200), Sideboard: list(271) }],
		card(17, 'Beacon Bolt'),
		card(71, 'Beacon Bolt'),
		card(200, 'Faerie Duelist'),
		card(271, 'Negate'),
	]);

	it("does not count the viewer's own sideboard as hidden, so its name is no secret", () => {
		const { secrets, hiddenCards } = secretsFor([state], 0);
		expect(hiddenCards.has(71)).toBe(false);
		expect(secrets.has('Beacon Bolt')).toBe(false);
	});

	it("counts the opponent's sideboard as hidden, so its name is a secret", () => {
		const { secrets, hiddenCards } = secretsFor([state], 0);
		expect(hiddenCards.has(271)).toBe(true);
		expect(secrets.has('Negate')).toBe(true);
		expect(secrets.has('Faerie Duelist')).toBe(true);
	});
});

describe("regression: a secret spelled like a wire key (jvm.test.ts, seed 3269333, 'Life // Death')", () => {
	// The hidden split card's face name "Life" is also the PlayerView key `"Life":{"t":"int",…}`.
	const player = JSON.stringify({ _type: DELTA_TYPE.player, _id: 0, Life: { t: 'int', v: 20 } });

	it('does not count an occurrence as an object key as a leak', () => {
		expect(leaked(['Life'], player)).toEqual([]);
		expect(leaked(['Life'], '{"Life" \n : {"t":"int","v":20}}')).toEqual([]);
	});

	it('counts an occurrence as a value — even after the same text appeared as a key', () => {
		expect(leaked(['Life'], JSON.stringify({ Name: { t: 'str', v: 'Life' } }))).toEqual(['Life']);
		expect(leaked(['Life'], `${player}\n${JSON.stringify({ Name: { t: 'str', v: 'Life' } })}`)).toEqual(['Life']);
		expect(leaked(['Life'], JSON.stringify({ Life: ['Life'] }))).toEqual(['Life']);
	});

	it('still does not match a secret embedded in a larger string value', () => {
		expect(leaked(['Life'], JSON.stringify({ Text: 'You gain Life' }))).toEqual([]);
	});
});

describe('the cursor', () => {
	it('is per seat: from 1, by exactly 1, in one epoch', () => {
		const h = harness();
		h.host.push(...TRANSCRIPT);
		for (const seat of [0, 1]) {
			const cursors = envelopesFor(h, seat).map((e) => e.cursor);
			expect(cursors.length).toBeGreaterThan(5);
			expect(cursors.map((c) => c.seq)).toEqual(cursors.map((_, i) => i + 1));
			expect(new Set(cursors.map((c) => c.epoch))).toEqual(new Set([h.match.epoch]));
		}
	});

	it('is a new epoch for a new match process', () => {
		const a = harness();
		const b = harness();
		expect(a.match.epoch).not.toBe(b.match.epoch);
	});

	it("puts the seat's LATEST cursor of any kind on the snapshot, and only state frames in it", () => {
		const h = harness();
		h.host.push(...OPENING);
		for (const seat of [0, 1]) {
			const snap = h.match.session.snapshot(seat);
			expect('frames' in snap).toBe(true);
			if (!('frames' in snap)) continue;
			expect(MatchSnapshotSchema.safeParse(snap).success).toBe(true);
			const last = envelopesFor(h, seat).at(-1);
			expect(snap.cursor).toEqual(last?.cursor);
			// The opening ends with prompts, so the latest frame is NOT a state frame —
			// the case the literal reading of the contract gets wrong.
			expect(['showPromptMessage', 'updateButtons']).toContain(last?.frame.method);
			expect(snap.frames.every((f) => ['openView', 'setGameView', 'applyDelta'].includes(f.method))).toBe(true);
			expect(snap.playerId).toBe(seat);
			expect(snap.seat).toBe(seat);
		}
	});

	it("folds the seat's own history into the state that seat should hold", () => {
		const h = harness();
		h.host.push(...TRANSCRIPT);
		const state = h.match.session.seatState(0);
		if ('error' in state) throw new Error(state.error);
		expect(state.cursor).toEqual(envelopesFor(h, 0).at(-1)?.cursor);
		expect(Object.values(state.objects).filter((o) => o._type === 3)).toHaveLength(1);
		const { secrets } = secretsFor(rawStatesOf(TRANSCRIPT, 0), 0);
		expect(leaked(secrets, JSON.stringify(state))).toEqual([]);
	});

	it("keeps each seat's board folded as its frames arrive: after every line, exactly the fold of every state frame it was sent", () => {
		const h = harness();
		const fromScratch = (seat: number): string =>
			JSON.stringify([...foldFrames(envelopesFor(h, seat).map((e) => e.frame as unknown as StateFrame))]);
		// The transcript resets each seat's board with a `setGameView` three times, between deltas.
		expect(TRANSCRIPT.filter((l) => l.t === 'frame' && l.seat === 1 && (l.frame as { method: string }).method === 'setGameView')).toHaveLength(3);
		for (const [i, line] of TRANSCRIPT.entries()) {
			h.host.push(line);
			for (const s of h.match.seats) expect(JSON.stringify([...s.history.board]), `seat ${s.seat}, line ${i}`).toBe(fromScratch(s.seat));
		}
		// Turn 1 began: each seat's history is its base and the turn so far, not every frame it was sent.
		for (const s of h.match.seats) expect(s.history.frames().map((f) => f.method)).toEqual(['openView', 'setGameView']);
	});

	it('answers "match-starting", not an empty snapshot, before the seat has a player', () => {
		const h = harness();
		expect(h.match.session.snapshot(0)).toEqual({ error: 'match-starting' });
	});
});

describe('asks', () => {
	function opened(): Harness & { callId: string } {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		return { ...h, callId };
	}

	it('forwards the real ask to its seat and to no one else', () => {
		const h = opened();
		const asks = h.sent.filter((s) => s.envelope.frame.kind === 'ask');
		expect(asks.map((a) => a.seat)).toEqual([PROBE_ASK.seat]);
	});

	it("routes the seat's answer to Forge by callId, once", () => {
		const h = opened();
		expect(h.match.session.fromClient(0, reply('s0-999', true))).toEqual({ ok: false, error: 'stale-reply' });
		expect(h.match.session.fromClient(0, reply(h.callId, true))).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: h.callId, result: true }]);
		expect(h.match.session.fromClient(0, reply(h.callId, false))).toEqual({ ok: false, error: 'stale-reply' });
		expect(h.host.commands).toHaveLength(1);
	});

	it("does not let the OTHER seat answer it", () => {
		const h = opened();
		expect(h.match.session.fromClient(1, reply(h.callId, true))).toEqual({ ok: false, error: 'stale-reply' });
		expect(h.host.commands).toEqual([]);
	});

	it("keeps it open however long the seat's last connection stays gone, and nobody answering never closes it (prod m-dd37bda1c441)", () => {
		vi.useFakeTimers();
		const h = opened();
		h.match.seatDisconnected(0);
		vi.advanceTimersByTime(24 * 60 * 60_000);
		expect(h.host.commands).toEqual([]);
		h.match.seatConnected(0);
		const before = h.sent.length;
		h.match.session.resendAfterSnapshot(0);
		expect(h.sent.slice(before).map((x) => x.envelope.frame)).toContainEqual(PROBE_ASK.frame);
		expect(h.match.session.fromClient(0, reply(h.callId, true))).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: h.callId, result: true }]);
	});

	it("passes the browser's own abort through for an ask whose aborted answer is Forge's own default", () => {
		const h = opened();
		const abort = ClientFrameSchema.parse({ kind: 'abort', callId: h.callId, reason: 'unsupported' });
		expect(h.match.session.fromClient(0, abort)).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'abort', seat: 0, callId: h.callId, reason: 'unsupported' }]);
	});

	it("refuses the browser's abort of an ask an abort would answer with a null, and keeps it open", () => {
		const h = harness();
		h.host.push(...OPENING);
		const choose = {
			kind: 'ask',
			callId: 's0-90',
			method: 'getChoices',
			message: 'Choose a card name',
			min: 1,
			max: 1,
			choices: [
				{ key: 'a', label: 'Black Lotus', ref: null },
				{ key: 'b', label: 'Mox Pearl', ref: null },
			],
			selected: [],
		};
		h.host.push({ t: 'frame', seat: 0, frame: choose });
		const abort = ClientFrameSchema.parse({ kind: 'abort', callId: 's0-90', reason: 'cancelled' });
		expect(h.match.session.fromClient(0, abort)).toMatchObject({ ok: false });
		expect(h.host.commands).toEqual([]);
		expect(h.logs.find((l) => l.evt === 'ask-abort-refused')).toMatchObject({ callId: 's0-90', method: 'getChoices' });
		const answer = ClientFrameSchema.parse({ kind: 'reply', callId: 's0-90', method: 'getChoices', result: ['b'] });
		expect(h.match.session.fromClient(0, answer)).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 's0-90', result: ['b'] }]);
	});

	it('re-sends the open ask after a snapshot, on the next cursor', () => {
		const h = opened();
		const snap = h.match.session.snapshot(0);
		if (!('frames' in snap)) throw new Error('expected a snapshot');
		const before = h.sent.length;
		h.match.session.resendAfterSnapshot(0);
		const resent = h.sent.slice(before).map((s) => s.envelope);
		expect(resent.map((e) => e.cursor.seq)).toEqual(resent.map((_, i) => (snap.cursor?.seq ?? 0) + i + 1));
		expect(resent.at(-1)?.frame).toEqual(PROBE_ASK.frame);
	});

	it('forwards an act to Forge for the seat that sent it', () => {
		const h = opened();
		const ok = ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' });
		expect(h.match.session.fromClient(1, ok)).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'act', seat: 1, frame: ok }]);
	});

	it('the rest of the recorded game still flows after the answer', () => {
		const h = opened();
		h.match.session.fromClient(0, reply(h.callId, true));
		const before = h.sent.length;
		h.host.push(...AFTER_PROBE);
		expect(h.sent.length).toBeGreaterThan(before);
	});
});

/** Seat 0's last recorded applyDelta (the turn, the phase, who holds priority; no card), broken by a property outside the 211 if asked. */
function seat0Delta(broken: boolean): BridgeLine {
	const line = AFTER_PROBE.filter((l) => l.t === 'frame' && l.seat === 0 && (l.frame as { method: string }).method === 'applyDelta').at(-1) as Extract<BridgeLine, { t: 'frame' }>;
	const frame = structuredClone(line.frame) as { payload: { packet: { objectDeltas: Record<string, Record<string, unknown>> } } };
	if (broken) frame.payload.packet.objectDeltas[String(deltaKeyOf(DELTA_TYPE.player, 1))]!.NotAProperty = { t: 'int', v: 1 };
	return { t: 'frame', seat: 0, frame };
}

describe('what Forge sends that forge-wire refuses', () => {
	it('is dropped and counted, never forwarded', () => {
		const h = harness();
		h.host.push(...OPENING);
		const before = h.sent.length;
		const prompt = OPENING.find((l) => l.t === 'frame' && (l.frame as { method: string }).method === 'showPromptMessage') as Extract<BridgeLine, { t: 'frame' }>;
		const broken = { ...(prompt.frame as Record<string, unknown>) };
		delete broken.card;
		h.host.push({ t: 'frame', seat: prompt.seat, frame: broken });
		expect(h.sent.length).toBe(before);
		expect(h.match.session.invalidFrames).toBe(1);
		expect(h.logs.some((l) => l.evt === 'frame-invalid')).toBe(true);
	});

	it('a broken state packet is dropped and counted on a seat’s first and every 16th of its method; an unsampled broken packet is forwarded and not counted', () => {
		const h = harness();
		h.host.push(...OPENING);
		// The opening held seat 0's first applyDelta, parsed whole; this is its second.
		const before = h.sent.length;
		h.host.push(seat0Delta(true));
		expect(JSON.stringify(h.sent.slice(before).map((s) => s.envelope.frame))).toContain('NotAProperty');
		for (let n = 3; n <= 16; n++) h.host.push(seat0Delta(false));
		expect(h.match.session.invalidFrames).toBe(0);
		expect(h.logs.some((l) => l.evt === 'frame-invalid')).toBe(false);
		// The 17th: the 16th after the first.
		const at17 = h.sent.length;
		h.host.push(seat0Delta(true));
		expect(h.sent.length).toBe(at17);
		expect(h.match.session.invalidFrames).toBe(1);
		expect(h.logs.find((l) => l.evt === 'frame-invalid')).toMatchObject({ seat: 0, method: 'applyDelta' });
	});

	it('an ask it refuses is shown as a pick of its whole answers, and the pick reaches Forge as the real method\'s answer (prod m-24f69e2e0b7e)', () => {
		const h = harness();
		h.host.push(...OPENING);
		const key = { target: 'entity', ref: null };
		const ask = {
			kind: 'ask',
			callId: 's0-77',
			method: 'assignGenericAmount',
			effectSource: { kind: 'card', id: 8 },
			target: [
				{ key, amount: 2 },
				{ key, amount: 2 },
			],
			amount: 2,
			atLeastOne: false,
			amountLabel: 'mana',
		};
		h.host.push({ t: 'frame', seat: 0, frame: ask });
		expect(h.host.commands).toEqual([]);
		const logged = h.logs.find((l) => l.evt === 'ask-unparsed');
		expect(logged).toMatchObject({ seat: 0, callId: 's0-77', method: 'assignGenericAmount', fallback: true });
		expect(JSON.stringify(logged?.errors)).toContain('ref');
		const shown = h.sent.at(-1)?.envelope.frame as { method: string; callId: string; min: number; max: number; choices: { key: string; label: string }[] };
		expect(shown).toMatchObject({ method: 'getChoices', callId: 's0-77', min: 1, max: 1 });
		expect(shown.choices.map((c) => c.label)).toEqual(['2 target 1', '1 target 1, 1 target 2', '2 target 2']);
		const pick = ClientFrameSchema.parse({ kind: 'reply', callId: 's0-77', method: 'getChoices', result: ['1'] });
		expect(h.match.session.fromClient(0, pick)).toEqual({ ok: true });
		expect(h.host.commands).toEqual([
			{ t: 'reply', seat: 0, callId: 's0-77', result: [{ key, amount: 1 }, { key, amount: 1 }] },
		]);
	});

	it('an ask with no fallback is kept open, never aborted', () => {
		const h = harness();
		h.host.push(...OPENING);
		const before = h.sent.length;
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'ask', callId: 's0-78', method: 'order', title: null } });
		expect(h.sent.length).toBe(before);
		expect(h.host.commands).toEqual([]);
		expect(h.logs.find((l) => l.evt === 'ask-unparsed')).toMatchObject({ callId: 's0-78', fallback: false });
		expect(h.logs.find((l) => l.evt === 'ask-unclassified')).toMatchObject({ seat: 0, method: 'order' });
	});

	it('an unparsed pick with fewer answers than its minimum is answered with all of them, never shown', () => {
		const h = harness();
		h.host.push(...OPENING);
		const before = h.sent.length;
		// A stray field fails the schema; two entities for a minimum of three.
		const optionList = [{ kind: 'card', id: 4 }, { kind: 'card', id: 5 }];
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'ask', callId: 's0-79', method: 'chooseEntitiesForEffect', title: 'Choose three', optionList, min: 3, max: 3, delayedReveal: null, stray: 1 } });
		expect(h.logs.find((l) => l.evt === 'ask-unparsed')).toMatchObject({ callId: 's0-79', fallback: true });
		expect(h.sent.slice(before).filter((x) => x.envelope.frame.kind === 'ask')).toEqual([]);
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 's0-79', result: optionList }]);
		expect(h.logs.find((l) => l.evt === 'ask-unanswerable')).toMatchObject({ seat: 0, method: 'chooseEntitiesForEffect', why: '2 option(s) for a minimum of 3' });
	});

});

describe('the live view of a finished game (`GET …/admin/live`)', () => {
	// The leader's ⋯ rows showed a seat "waiting" for ten minutes after its game ended: the ask Forge
	// had open at the end stays in the seat's asks until the match is let go.
	it('names no seat as waiting once the game is over: no waitingOn, no asks', () => {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		const waiting = h.match.inspect().seats.find((x) => x.seat === PROBE_ASK.seat)!;
		expect(waiting.asks.map((a) => a.method), 'while it plays, the open ask is named').toEqual([(PROBE_ASK.frame as { method: string }).method]);
		expect(waiting.waitingOn).not.toBeNull();
		h.host.push({ t: 'gameover', winner: 'Seat 1', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] });
		expect(h.match.status).toBe('over');
		expect(h.match.inspect().seats.map((s) => ({ seat: s.seat, waitingOn: s.waitingOn, asks: s.asks }))).toEqual([
			{ seat: 0, waitingOn: null, asks: [] },
			{ seat: 1, waitingOn: null, asks: [] },
		]);
	});
});

describe('unstick: an operator re-sends what Forge waits on (a restart left an ask no screen shows)', () => {
	const ask = PROBE_ASK.frame as { callId: string; method: string };
	const askFramesTo = (h: Harness, seat: number, from: number) =>
		h.sent.slice(from).filter((x) => x.seat === seat && x.envelope.frame.kind === 'ask' && (x.envelope.frame as { callId?: string }).callId === ask.callId);
	/** The bridge's own answer to `resend-pending` (`SeatGui.resendPending`): each pending frame again, then the callIds. */
	const bridgeResends = (h: Harness, pending: boolean) => {
		for (const seat of [0, 1]) {
			if (pending && seat === PROBE_ASK.seat) h.host.push(PROBE_ASK);
			h.host.push({ t: 'resent', seat, callIds: pending && seat === PROBE_ASK.seat ? [ask.callId] : [] } as BridgeLine);
		}
	};

	it('an ask Forge holds that this server never forwarded reaches the seat, and is named as Forge’s and not shown', async () => {
		const h = harness();
		h.host.push(...OPENING);
		const from = h.sent.length;
		const done = h.match.unstick();
		expect(h.host.commands.filter((c) => c.t === 'resend-pending')).toEqual([{ t: 'resend-pending', seat: 0 }, { t: 'resend-pending', seat: 1 }]);
		bridgeResends(h, true);
		const seats = await done;
		expect(seats.find((x) => x.seat === PROBE_ASK.seat)).toEqual({ seat: PROBE_ASK.seat, forge: [ask.method], shown: [] });
		expect(askFramesTo(h, PROBE_ASK.seat, from).length, 'the seat is shown it').toBeGreaterThanOrEqual(1);
		expect(h.match.inspect().seats.find((x) => x.seat === PROBE_ASK.seat)?.unshown, 'the live view names what the seat was never shown').toEqual([ask.method]);
	});

	it('an ask the server holds but the screen lost is sent to the seat again', async () => {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		const from = h.sent.length;
		const done = h.match.unstick();
		bridgeResends(h, true);
		const seats = await done;
		expect(seats.find((x) => x.seat === PROBE_ASK.seat)).toEqual({ seat: PROBE_ASK.seat, forge: [ask.method], shown: [ask.method] });
		expect(h.match.inspect().seats.find((x) => x.seat === PROBE_ASK.seat)?.unshown).toEqual([]);
		expect(askFramesTo(h, PROBE_ASK.seat, from).length, 'shown again').toBeGreaterThanOrEqual(1);
	});

	it('an ask this server already answered while Forge still waits on it (m-c6fb6927493e: answered by a handover’s replay) reaches the seat again', async () => {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		// Answered here (the replay's own answer, in the incident), and that answer never took in Forge.
		h.match.session.fromClient(PROBE_ASK.seat, reply(ask.callId, true));
		const from = h.sent.length;
		const done = h.match.unstick();
		bridgeResends(h, true);
		const seats = await done;
		expect(seats.find((x) => x.seat === PROBE_ASK.seat)).toEqual({ seat: PROBE_ASK.seat, forge: [ask.method], shown: [] });
		expect(h.logs.some((l) => l.evt === 'ask-duplicate' && l.callId === ask.callId), 'not dropped as a duplicate').toBe(false);
		expect(askFramesTo(h, PROBE_ASK.seat, from).length, 'the seat is shown it again').toBeGreaterThanOrEqual(1);
	});

	it('outside an unstick, a seen ask is still a duplicate', () => {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		h.match.session.fromClient(PROBE_ASK.seat, reply(ask.callId, true));
		h.host.push(PROBE_ASK);
		expect(h.logs.some((l) => l.evt === 'ask-duplicate' && l.callId === ask.callId)).toBe(true);
	});

	it('a bridge that never answers is reported as unknown, not as nothing pending', async () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		const done = h.match.unstick();
		vi.advanceTimersByTime(5_000);
		expect((await done).map((x) => x.forge)).toEqual([null, null]);
	});
});

describe('a lost ask: an input act that gets nothing back', () => {
	const ok = ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' });
	const resends = (h: Harness) => h.host.commands.filter((c) => c.t === 'resend-pending');

	it('asks the bridge to re-send the seat\'s pending asks after ACT_SILENCE_MS of silence', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.fromClient(0, ok);
		vi.advanceTimersByTime(ACT_SILENCE_MS - 1);
		expect(resends(h)).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(resends(h)).toEqual([{ t: 'resend-pending', seat: 0 }]);
		expect(h.logs.find((l) => l.evt === 'act-unanswered')).toMatchObject({ seat: 0 });
	});

	it('stays quiet once the seat is shown its next window, and is not disarmed by the other seat\'s frames', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.fromClient(0, ok);
		h.match.session.fromClient(1, ok);
		const prompt = OPENING.find((l) => l.t === 'frame' && l.seat === 0 && (l.frame as { method: string }).method === 'showPromptMessage')!;
		h.host.push(prompt);
		vi.advanceTimersByTime(ACT_SILENCE_MS);
		expect(resends(h)).toEqual([{ t: 'resend-pending', seat: 1 }]);
	});

	it('is not disarmed by a state delta alone: a card click applies one before Forge asks which ability (pin 09aeb164)', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.fromClient(0, ok);
		const delta = OPENING.find((l) => l.t === 'frame' && l.seat === 0 && (l.frame as { method: string }).method === 'applyDelta')!;
		h.host.push(delta);
		vi.advanceTimersByTime(ACT_SILENCE_MS);
		expect(resends(h)).toEqual([{ t: 'resend-pending', seat: 0 }]);
	});

	it('is not armed by an act that is not a game input', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'requestResync' }));
		vi.advanceTimersByTime(ACT_SILENCE_MS * 2);
		expect(resends(h)).toEqual([]);
	});

	it('shows a re-sent ask that never arrived, once, and drops the copy of one it already has', () => {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		const asks = () => h.sent.filter((s) => s.envelope.frame.kind === 'ask');
		expect(asks()).toHaveLength(1);
		h.host.push(PROBE_ASK, { t: 'resent', seat: PROBE_ASK.seat, callIds: [(PROBE_ASK.frame as { callId: string }).callId] });
		expect(asks()).toHaveLength(1);
		expect(h.logs.some((l) => l.evt === 'ask-duplicate')).toBe(true);
		expect(h.logs.find((l) => l.evt === 'asks-resent')).toMatchObject({ seat: PROBE_ASK.seat });
		const lost = { ...(PROBE_ASK.frame as Record<string, unknown>), callId: 's0-lost' };
		h.host.push({ t: 'frame', seat: PROBE_ASK.seat, frame: lost });
		expect(asks()).toHaveLength(2);
		expect(h.match.session.fromClient(PROBE_ASK.seat, reply('s0-lost', true))).toEqual({ ok: true });
	});
});

describe('failure', () => {
	it('a fatal line fails the match and releases anyone waiting for it', async () => {
		const h = harness();
		const running = h.match.whenRunning(1000);
		h.host.push({ t: 'fatal', message: 'Forge refused to start the match' });
		expect(await running).toEqual({ ok: false, error: 'Forge refused to start the match' });
		expect(h.match.status).toBe('failed');
	});

	it('a deliberate stop is not a failure, and the exit that follows does not make it one', async () => {
		const h = harness();
		h.host.push(...OPENING);
		h.match.stop();
		expect(h.host.stopped).toBe(true);
		h.host.exit('stopped');
		expect(h.match.status).toBe('stopped');
		expect(h.match.failure).toBeNull();
	});

	it('the JVM exiting mid-match fails it', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.exit('the JVM exited (code 1, signal null)');
		expect(h.match.status).toBe('failed');
	});
});

/* ── Wave 10: crash and reconnect ────────────────────────────────────── */

const KILLED = 'the JVM exited (code null, signal SIGKILL); see /tmp/cardtable-play/m-x/bridge.stderr.txt';

function isEndedNotice(e: ServerEnvelope | undefined): boolean {
	const f = e?.frame as { method?: string; matchEnded?: boolean } | undefined;
	return f?.method === 'showErrorDialog' && f.matchEnded === true;
}

describe('crash: the JVM dies mid-match', () => {
	it('tells BOTH seats, each on its own stream at its next cursor, with a frame a browser accepts', () => {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		const lastSeq = [0, 1].map((seat) => envelopesFor(h, seat).at(-1)?.cursor.seq ?? 0);
		h.host.exit(KILLED);
		expect(h.match.status).toBe('failed');
		for (const seat of [0, 1]) {
			const last = envelopesFor(h, seat).at(-1);
			expect(isEndedNotice(last)).toBe(true);
			expect(last?.cursor).toEqual({ epoch: h.match.epoch, seq: (lastSeq[seat] as number) + 1 });
			expect(ServerEnvelopeSchema.safeParse(last).success).toBe(true);
			// The cause reaches the seat; the server's filesystem does not.
			expect(JSON.stringify(last)).toContain('signal SIGKILL');
			expect(JSON.stringify(last)).not.toContain('/tmp/');
		}
	});

	it('closes the open ask, so a late answer is refused rather than sent to a dead JVM', () => {
		const h = harness();
		h.host.push(...OPENING, PROBE_ASK);
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		h.host.exit(KILLED);
		expect(h.match.session.fromClient(0, reply(callId, true))).toEqual({ ok: false, error: 'match is failed' });
		expect(h.host.commands).toEqual([]);
	});

	it('a seat that resyncs or refreshes afterwards gets the board it had, then the same notice', () => {
		const h = harness();
		h.host.push(...OPENING);
		const before = h.match.session.snapshot(0);
		h.host.exit(KILLED);
		const after = h.match.session.snapshot(0);
		if (!('frames' in before) || !('frames' in after)) throw new Error('expected snapshots');
		expect(after.frames).toEqual(before.frames);
		const mark = h.sent.length;
		h.match.session.resendAfterSnapshot(0);
		expect(isEndedNotice(h.sent.slice(mark).at(-1)?.envelope)).toBe(true);
	});

	it('tells each seat once, however the failure arrives (fatal, then the exit it causes)', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'fatal', message: 'Forge failed while starting the match' });
		h.host.exit(KILLED);
		for (const seat of [0, 1]) expect(envelopesFor(h, seat).filter(isEndedNotice)).toHaveLength(1);
		expect(h.match.failure).toBe('Forge failed while starting the match');
	});

	it('a deliberate stop is not a crash: nobody is sent the notice', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.match.stop();
		h.host.exit('stopped');
		expect(h.sent.some((s) => isEndedNotice(s.envelope))).toBe(false);
	});

	it('a seat that never opened is answered with the failure, not "match-starting"', () => {
		const h = harness();
		h.host.exit(KILLED);
		expect(h.match.session.snapshot(0)).toEqual({ error: KILLED });
	});
});

describe('reconnect: a refresh closes the old socket before the new page joins', () => {
	const GRACE = 30_000;

	function refreshing(): Harness & { callId: string } {
		vi.useFakeTimers();
		const h = harness(GRACE);
		h.host.push(...OPENING, PROBE_ASK);
		return { ...h, callId: (PROBE_ASK.frame as { callId: string }).callId };
	}

	// /health/busy counts a running match only while somebody is at it: the zombie of
	// m-09487f336215 (both seats gone at 01:15/01:19 UTC) held every deploy for hours.
	it('anyoneHere follows the seats: here on connect, still here inside the grace, gone after it', () => {
		const h = refreshing();
		expect(h.match.anyoneHere(), 'nobody has connected yet').toBe(false);
		h.match.seatConnected(0);
		expect(h.match.anyoneHere()).toBe(true);
		h.match.seatDisconnected(0);
		vi.advanceTimersByTime(GRACE - 1);
		expect(h.match.anyoneHere(), 'inside the grace a reload is still somebody').toBe(true);
		vi.advanceTimersByTime(2);
		expect(h.match.anyoneHere(), 'past the grace nobody is here').toBe(false);
		h.match.seatConnected(0);
		expect(h.match.anyoneHere(), 'and back').toBe(true);
	});

	it('returns the same seat to the same board, and re-sends the SAME ask, which it can then answer', () => {
		const h = refreshing();
		const heldBefore = foldFrames(
			envelopesFor(h, 0).filter((e) => e.frame.kind === 'notify' && ['setGameView', 'openView', 'applyDelta'].includes(e.frame.method)).map((e) => e.frame as unknown as StateFrame),
		);
		expect(heldBefore.size).toBeGreaterThan(50);
		h.match.claim(ALICE);
		h.match.seatDisconnected(0);
		vi.advanceTimersByTime(2000);
		// The new page: same participant, so the same seat.
		expect(h.match.claim(ALICE)).toEqual({ ok: true, seat: 0, fresh: false });
		h.match.seatConnected(0);
		const snap = h.match.session.snapshot(0);
		if (!('frames' in snap)) throw new Error('expected a snapshot');
		expect(foldFrames(snap.frames as unknown as StateFrame[])).toEqual(heldBefore);
		expect(snap.cursor?.epoch).toBe(h.match.epoch);
		const mark = h.sent.length;
		h.match.session.resendAfterSnapshot(0);
		const resentAsk = h.sent.slice(mark).find((s) => s.envelope.frame.kind === 'ask');
		expect(resentAsk?.envelope.frame).toEqual(PROBE_ASK.frame);
		expect(h.match.session.fromClient(0, reply(h.callId, true))).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: h.callId, result: true }]);
	});

	it('keeps the open ask past the whole grace too: a seat back after 1.5 min re-sees it and its answer reaches Forge (prod m-dd37bda1c441)', () => {
		const h = refreshing();
		h.match.claim(ALICE);
		h.match.seatDisconnected(0);
		vi.advanceTimersByTime(90_000);
		expect(h.match.anyoneHere()).toBe(false);
		expect(h.host.commands).toEqual([]);
		h.match.seatConnected(0);
		h.match.session.snapshot(0);
		const mark = h.sent.length;
		h.match.session.resendAfterSnapshot(0);
		expect(h.sent.slice(mark).find((s) => s.envelope.frame.kind === 'ask')?.envelope.frame).toEqual(PROBE_ASK.frame);
		expect(h.match.session.fromClient(0, reply(h.callId, true))).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: h.callId, result: true }]);
	});

	it('a second disconnect does not restart the clock', () => {
		const h = refreshing();
		h.match.seatConnected(0);
		h.match.seatDisconnected(0);
		vi.advanceTimersByTime(GRACE - 10);
		h.match.seatDisconnected(0);
		expect(h.match.anyoneHere()).toBe(true);
		vi.advanceTimersByTime(10);
		expect(h.match.anyoneHere()).toBe(false);
		expect(h.host.commands).toEqual([]);
	});
});

/* ── A match that outlives its server (Wave 22 §E) ───────────────────── */

/**
 * A host whose "JVM" survives being let go, as `play/host.ts`'s does. It keeps
 * the lines it delivered and the commands it was sent in ONE ordered stream —
 * which is exactly what `<run>/stream.jsonl` is — and `attach` feeds that stream
 * back before returning, which is the contract `Match.resume` is written
 * against. Nothing here knows what a JVM or a fifo is; that half is
 * `host.test.ts`'s.
 */
interface Survivable {
	stream: ({ t: 'line'; line: BridgeLine } | { t: 'sent'; command: BridgeCommand })[];
	remembered: { epoch: string; owners: (string | null)[]; snapshot: TurnSnapshot | null; clockSeated?: true } | null;
	handedOver: boolean;
	stopped: boolean;
	/** Deliver lines AND record them, the way a real host persists what it reads. */
	push(...lines: BridgeLine[]): void;
	commandsSent(): BridgeCommand[];
}

function survivable(): { factory: MatchHostFactory<BridgeLine, BridgeCommand>; attach: (record: MatchRecord, events: HostEvents<BridgeLine, BridgeCommand>) => MatchHost<BridgeCommand>; state: Survivable } {
	let events: HostEvents<BridgeLine, BridgeCommand> | null = null;
	const state: Survivable = {
		stream: [],
		remembered: null,
		handedOver: false,
		stopped: false,
		push(...lines) {
			for (const line of lines) {
				state.stream.push({ t: 'line', line });
				events?.line(line);
			}
		},
		commandsSent: () => state.stream.flatMap((e) => (e.t === 'sent' ? [e.command] : [])),
	};
	const face = (): MatchHost<BridgeCommand> => ({
		send: (command) => void state.stream.push({ t: 'sent', command }),
		stop: () => void (state.stopped = true),
		remember: (s) => void (state.remembered = { epoch: s.epoch, owners: [...s.owners], snapshot: s.snapshot ?? null, ...(s.clockSeated === true ? { clockSeated: true as const } : {}) }),
		handOver: () => {
			state.handedOver = true;
			return true;
		},
	});
	return {
		state,
		factory: (_id, _spec, e) => {
			events = e;
			return face();
		},
		attach: (_record, e) => {
			events = e;
			// A copy: a replay must not see anything the replay itself causes.
			for (const entry of [...state.stream]) {
				if (entry.t === 'line') e.line(entry.line);
				else e.replayed?.(entry.command);
			}
			return face();
		},
	};
}

function recordFor(match: Match, state: Survivable): MatchRecord {
	return {
		matchId: match.id,
		hostId: 'h-000000000000',
		// The match's OWN start, not "now": production keeps this across a restart (`MatchShell.startedAt`'s
		// own doc), and the new-game clock grace (`match.ts`) reads it to tell a resumed match from a new one.
		startedAt: new Date(match.startedAt).toISOString(),
		epoch: state.remembered?.epoch ?? null,
		owners: state.remembered?.owners ?? [],
		spec: { seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] },
		orphanedAt: new Date().toISOString(),
	};
}

describe('a match restored from its turn-start snapshot', () => {
	const SNAPSHOT = { t: 'snapshot', turn: 3, state: 'turn=3\nactiveplayer=p0\nactivephase=UNTAP\nactivephaseadvance=UPKEEP\np0life=17\n', ms: 2 } as const;

	/** Both seats claimed and opened, a snapshot taken; `restore` then starts the match again on a second host. */
	function restorable(): Harness & { registry: ReturnType<typeof createMatchRegistry>; hosts: ReplayHost[] } {
		const { factory, hosts } = replayFactory();
		const sent: Harness['sent'] = [];
		const logs: Record<string, unknown>[] = [];
		const registry = createMatchRegistry({ host: factory, log: (e) => logs.push(e), overGraceMs: 60_000, emit: (_m, seat, envelope) => sent.push({ seat, envelope }) });
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], chooser: 1, seed: 7 });
		match.claim(ALICE);
		match.claim(BOB);
		const host = hosts[0] as ReplayHost;
		host.push(...OPENING, SNAPSHOT);
		return { match, host, sent, logs, registry, hosts };
	}

	it('keeps the latest snapshot, and writes it into the match record on disk', () => {
		const { factory, attach, state } = survivable();
		const registry = createMatchRegistry({ host: factory, attach, log: () => undefined, overGraceMs: 60_000, emit: () => undefined });
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		match.claim(ALICE);
		state.push(SNAPSHOT);
		expect(match.latestSnapshot).toEqual({ turn: 3, state: SNAPSHOT.state });
		// `onLine`'s `'snapshot'` case feeds `HostedMatch.noteCheckpoint` — the same generic hook
		// `fixtures/toy-game/match.ts`'s `ToyMatch` calls from its own `'checkpoint'` case — so Forge's
		// checkpoint is this match's `latestSnapshot`, not a second, never-set field.
		expect(match.latestCheckpoint).toEqual({ turn: 3, state: SNAPSHOT.state });
		expect(state.remembered).toEqual({ epoch: match.epoch, owners: [ALICE, null], snapshot: { turn: 3, state: SNAPSHOT.state } });
	});

	it('starts again on a new host from the snapshot, with the same id, owners and decks, on a new epoch, and without the coin toss rig', () => {
		const h = restorable();
		const restored = h.registry.restore(h.match.id);
		expect(restored).toMatchObject({ from: 'snapshot', turn: 3 });
		const r = (restored as Restored).match;
		expect(r.id).toBe(h.match.id);
		expect(r.epoch).not.toBe(h.match.epoch);
		expect(r.owners()).toEqual([ALICE, BOB]);
		expect(r.startedAt).toBe(h.match.startedAt);
		expect(h.registry.get(h.match.id)).toBe(r);
		expect(h.hosts).toHaveLength(2);
		const spec = (h.hosts[1] as ReplayHost).spec;
		expect(spec).toEqual({ seats: h.match.spec.seats, seed: 7, scenario: SNAPSHOT.state, skipOpening: true, restore: true });
		expect(spec).toEqual(restoredSpec(h.match.spec as ForgeMatchSpec, { turn: 3, state: SNAPSHOT.state }));
		expect(r.latestSnapshot).toEqual({ turn: 3, state: SNAPSHOT.state });
		// The restored match's `checkpoint` ran through `HostedMatch`'s own constructor, same as the
		// spec it restored: `restore.checkpoint`, not a direct `restoredSpec` call in the registry.
		expect(r.latestCheckpoint).toEqual({ turn: 3, state: SNAPSHOT.state });
		expect((h.hosts[0] as ReplayHost).stopped).toBe(true);
	});

	it('the old match falls silent: nothing its host still says reaches a seat, and its exit tells nobody the match ended', () => {
		const h = restorable();
		const r = (h.registry.restore(h.match.id) as Restored).match;
		const before = h.sent.length;
		h.host.push(...OPENING);
		h.host.exit('the JVM exited (code null, signal SIGKILL)');
		expect(h.sent.length).toBe(before);
		// The restored one speaks on its own epoch.
		(h.hosts[1] as ReplayHost).push(...OPENING);
		const after = h.sent.slice(before);
		expect(after.length).toBeGreaterThan(0);
		expect(after.every((e) => e.envelope.cursor.epoch === r.epoch)).toBe(true);
		expect(r.status).toBe('running');
	});

	it('restores a match whose JVM already died, after its seats were told', () => {
		const h = restorable();
		h.host.exit('the JVM exited (code null, signal SIGKILL)');
		expect(h.match.status).toBe('failed');
		const r = h.registry.restore(h.match.id);
		expect(r?.match.status).toBe('starting');
	});

	it('with no snapshot yet (its JVM died before the first upkeep), starts a fresh game from its own spec: same id, owners and settings, a new epoch', () => {
		const { factory, hosts } = replayFactory();
		const logs: Record<string, unknown>[] = [];
		const registry = createMatchRegistry({ host: factory, log: (e) => logs.push(e), overGraceMs: 60_000, emit: () => undefined });
		const spec: ForgeMatchSpec = { seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], chooser: 1, handSmoothing: true, format: 'cube' };
		const match = registry.create(spec);
		match.claim(ALICE);
		match.claim(BOB);
		(hosts[0] as ReplayHost).exit('the JVM exited (code null, signal SIGKILL)');
		const restored = registry.restore(match.id);
		expect(restored).toMatchObject({ from: 'spec' });
		const r = (restored as Restored).match;
		expect(r.id).toBe(match.id);
		expect(r.epoch).not.toBe(match.epoch);
		expect(r.owners()).toEqual([ALICE, BOB]);
		expect(r.latestSnapshot).toBeNull();
		// No snapshot means no `restore.checkpoint`: `HostedMatch`'s constructor never calls
		// `restoreSpec`, so the host below gets the spec unchanged (its `chooser` included).
		expect(r.latestCheckpoint).toBeNull();
		expect((hosts[1] as ReplayHost).spec).toEqual(spec);
		expect(logs.find((l) => l.evt === 'match-restored')).toMatchObject({ from: 'spec', matchId: match.id });
		expect(registry.restore('m-nonexistent')).toBeNull();
	});
});

describe('a match nobody is at', () => {
	/** Both seats claimed and opened; the departure grace 1 s, the rejoin grace 5 s. */
	function table(opened = true, online: ReadonlySet<string> = new Set()): Harness {
		const { factory, hosts } = replayFactory();
		const logs: Record<string, unknown>[] = [];
		const registry = createMatchRegistry({
			host: factory,
			log: (e) => logs.push(e),
			overGraceMs: 60_000,
			disconnectGraceMs: 1000,
			rejoinGraceMs: 5000,
			ownerOnline: (owner) => online.has(owner),
			emit: () => undefined,
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		match.claim(ALICE);
		match.claim(BOB);
		const host = hosts[0] as ReplayHost;
		if (opened) host.push(...OPENING);
		return { match, host, sent: [], logs };
	}

	it('stops a running match both seats have left, once their departure grace and then the rejoin grace have run out', () => {
		vi.useFakeTimers();
		const h = table();
		h.match.seatConnected(0);
		h.match.seatConnected(1);
		expect(h.match.status).toBe('running');
		h.match.seatDisconnected(0);
		h.match.seatDisconnected(1);
		vi.advanceTimersByTime(1000 + 4999);
		expect(h.match.status, 'still inside the rejoin grace').toBe('running');
		vi.advanceTimersByTime(1);
		expect(h.match.status).toBe('stopped');
		expect(h.host.stopped).toBe(true);
		expect(h.logs.find((l) => l.evt === 'match-not-rejoined')).toMatchObject({ matchId: h.match.id, status: 'running', afterMs: 5000 });
	});

	it('keeps it while a holder is watching another match, and stops it once they are gone from the server too', () => {
		vi.useFakeTimers();
		const online = new Set([ALICE]);
		const h = table(true, online);
		h.match.seatConnected(0);
		h.match.seatConnected(1);
		h.match.seatDisconnected(0);
		h.match.seatDisconnected(1);
		vi.advanceTimersByTime(1000 + 5000 * 4);
		expect(h.match.status, 'alice is watching another table: her own game waits for her').toBe('running');
		online.delete(ALICE);
		vi.advanceTimersByTime(5000);
		expect(h.match.status).toBe('stopped');
	});

	it('keeps it while one seat is still here', () => {
		vi.useFakeTimers();
		const h = table();
		h.match.seatConnected(0);
		h.match.seatConnected(1);
		h.match.seatDisconnected(1);
		vi.advanceTimersByTime(60_000);
		expect(h.match.status).toBe('running');
	});

	it('keeps it when a seat comes back inside the rejoin grace', () => {
		vi.useFakeTimers();
		const h = table();
		h.match.seatConnected(0);
		h.match.seatConnected(1);
		h.match.seatDisconnected(0);
		h.match.seatDisconnected(1);
		vi.advanceTimersByTime(1000 + 4000);
		h.match.seatConnected(1);
		vi.advanceTimersByTime(60_000);
		expect(h.match.status).toBe('running');
	});

	it('stops a match nobody ever joined', () => {
		vi.useFakeTimers();
		const h = table();
		vi.advanceTimersByTime(5000);
		expect(h.match.status).toBe('stopped');
	});

	it("does not count Forge's boot: a match still starting cannot be joined yet, so nothing is armed", () => {
		vi.useFakeTimers();
		const h = table(false);
		vi.advanceTimersByTime(60_000);
		expect(h.match.status).toBe('starting');
		h.host.push(...OPENING);
		expect(h.match.status).toBe('running');
		vi.advanceTimersByTime(5000);
		expect(h.match.status, 'armed once running').toBe('stopped');
	});
});

describe('a match that outlives its server', () => {
	interface Restartable {
		state: Survivable;
		first: Match;
		sent: { seat: number; envelope: ServerEnvelope }[];
		/** The next process: a second registry over the same surviving host. */
		next(rejoinGraceMs?: number): { match: Match | null; sent: { seat: number; envelope: ServerEnvelope }[]; logs: Record<string, unknown>[] };
	}

	/** One match, both seats claimed, opened and mid-ask — then whatever the test does to it. */
	function running(): Restartable {
		const { factory, attach, state } = survivable();
		const sent: Restartable['sent'] = [];
		const registry = createMatchRegistry({
			host: factory,
			attach,
			log: () => undefined,
			overGraceMs: 60_000,
			emit: (_m, seat, envelope) => void sent.push({ seat, envelope }),
		});
		const first = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		first.claim(ALICE);
		first.claim(BOB);
		state.push(...OPENING, PROBE_ASK);
		return {
			state,
			first,
			sent,
			next(rejoinGraceMs?: number) {
				const nextSent: Restartable['sent'] = [];
				const logs: Record<string, unknown>[] = [];
				const nextRegistry = createMatchRegistry({
					host: factory,
					attach,
					log: (e) => void logs.push(e),
					overGraceMs: 60_000,
					...(rejoinGraceMs === undefined ? {} : { rejoinGraceMs }),
					emit: (_m, seat, envelope) => void nextSent.push({ seat, envelope }),
				});
				return { match: nextRegistry.adopt(recordFor(first, state)), sent: nextSent, logs };
			},
		};
	}

	it('writes down the two things a replay cannot reproduce: the epoch, and who owns which seat', () => {
		const r = running();
		expect(r.state.remembered).toEqual({ epoch: r.first.epoch, owners: [ALICE, BOB], snapshot: null });
	});

	it('is handed over without one frame on the wire — a frame now would take a seq the replay cannot', () => {
		const r = running();
		const before = r.sent.length;
		expect(before).toBeGreaterThan(0);
		expect(r.first.handOver()).toBe(true);
		expect(r.state.handedOver).toBe(true);
		expect(r.state.stopped).toBe(false);
		expect(r.sent.length).toBe(before);
	});

	it("comes back wearing each seat holder's avatar as it is now, not as it was when the match started", () => {
		// The operator, 2026-10-17: "i noticed a reconnecting, and then i noticed
		// our avatars reverted". Whatever the record kept from the start, a seat's
		// face is its owner's, answered by whoever holds avatars.
		const { factory, attach, state } = survivable();
		const faces = new Map<string, string>([
			[ALICE, 'sage'],
			[BOB, 'herald'],
		]);
		const deps = { host: factory, attach, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, seatAvatar: (_matchId: string, owner: string) => faces.get(owner) };
		const first = createMatchRegistry(deps).create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		first.claim(ALICE);
		first.claim(BOB);
		state.push(...OPENING);
		first.handOver();
		faces.set(BOB, 'rogue');

		// A record written by a build that copied the start's avatars onto the spec.
		const written = JSON.parse(JSON.stringify(recordFor(first, state))) as MatchRecord;
		for (const seat of written.spec?.seats ?? []) Object.assign(seat, { avatarId: 'stale' });
		const resumed = createMatchRegistry(deps).adopt(written);
		expect(resumed?.session.seatIdentities().map((s) => s.avatarId)).toEqual(['sage', 'rogue']);
	});

	it('replays every state frame parsed whole: a broken packet the live run forwarded unsampled is dropped and counted', () => {
		const r = running();
		r.state.push(seat0Delta(true));
		expect(r.first.session.invalidFrames).toBe(0);
		r.first.handOver();
		const { match, logs } = r.next();
		expect(match?.session.invalidFrames).toBe(1);
		expect(logs.find((l) => l.evt === 'frame-invalid')).toMatchObject({ seat: 0, method: 'applyDelta' });
	});

	it('comes back on the same epoch, at the same seats, with a snapshot identical to the one it had', () => {
		const r = running();
		const before = [r.first.session.snapshot(0), r.first.session.snapshot(1)];
		r.first.handOver();

		const { match } = r.next();
		expect(match).not.toBeNull();
		const resumed = match as Match;
		expect(resumed.id).toBe(r.first.id);
		expect(resumed.epoch).toBe(r.first.epoch);
		expect(resumed.status).toBe('running');
		// Seat 2 coming back as seat 1 would be handed the other player's hand.
		expect(resumed.seatOf(ALICE)).toBe(0);
		expect(resumed.seatOf(BOB)).toBe(1);
		expect([resumed.session.snapshot(0), resumed.session.snapshot(1)]).toEqual(before);
		// And a client that held the old cursor is offered the very same one.
		expect((resumed.session.snapshot(0) as MatchSnapshot).cursor).toEqual({ epoch: r.first.epoch, seq: (before[0] as MatchSnapshot).cursor?.seq });
	});

	it('sends Forge nothing while it replays: every command in the stream was already sent once', () => {
		const r = running();
		// There has to be something in the stream to re-send, or this proves nothing.
		r.first.session.fromClient(PROBE_ASK.seat, reply((PROBE_ASK.frame as { callId: string }).callId, true));
		const already = r.state.commandsSent();
		expect(already.length).toBeGreaterThan(0);
		r.first.handOver();
		r.next();
		expect(r.state.commandsSent()).toEqual(already);
	});

	/**
	 * The sharper half of the same rule. Above, the commands in the stream are
	 * ones the BROWSER caused; here the stream holds a LINE that makes the match
	 * answer by itself (`auto.ts`: a dialog with one button is not a question).
	 * Replaying that line must not press the button a second time — Forge's
	 * `sendAndWait` has already returned from it.
	 */
	it('does not answer for the seat a second time when the line that provoked it is replayed', () => {
		const r = running();
		const auto: BridgeLine = {
			t: 'frame',
			seat: 0,
			frame: {
				kind: 'ask',
				callId: 'w22-one-button',
				method: 'showOptionDialog',
				message: 'Which game should this match continue with?',
				title: 'Next game',
				icon: 'ICO_QUESTION',
				options: ['Play first'],
				defaultOption: 0,
			},
		};
		r.state.push(auto);
		const already = r.state.commandsSent();
		expect(already).toMatchObject([{ t: 'reply', seat: 0, callId: 'w22-one-button', result: 0 }]);

		r.first.handOver();
		const { match } = r.next();
		// One press, not two — and the ask stayed closed, as it was.
		expect(r.state.commandsSent()).toEqual(already);
		expect((match as Match).seats[0]?.asks.has('w22-one-button')).toBe(false);
	});

	it('does not re-open an ask the old server had already answered', () => {
		const r = running();
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		expect(r.first.seats[PROBE_ASK.seat]?.asks.has(callId)).toBe(true);
		expect(r.first.session.fromClient(PROBE_ASK.seat, reply(callId, true))).toEqual({ ok: true });
		r.first.handOver();

		const { match } = r.next();
		expect((match as Match).seats[PROBE_ASK.seat]?.asks.has(callId)).toBe(false);
	});

	it('re-opens an ask that was still parked in Forge, so the seat is asked it again', () => {
		const r = running();
		const callId = (PROBE_ASK.frame as { callId: string }).callId;
		r.first.handOver();
		const { match } = r.next();
		expect((match as Match).seats[PROBE_ASK.seat]?.asks.has(callId)).toBe(true);
	});

	// PPE m-c6fb6927493e, 2026-11-28 07:24Z: the seat clicked a card and Forge asked which ability, an
	// ask the click puts to the seat. The server handed over before the seat answered. The replay
	// re-decided that ask without the click (no command is replayed into the seat's state), answered it
	// as "one ability" into nothing, and dropped every re-send of it as a duplicate: frozen for good.
	it('never answers an ask into a replay: one still open at the handover is asked or answered for real', () => {
		const r = running();
		const probe = (PROBE_ASK.frame as { callId: string }).callId;
		expect(r.first.session.fromClient(PROBE_ASK.seat, reply(probe, true))).toEqual({ ok: true });
		r.first.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 87 }, otherCardViewsToSelect: [], triggerEvent: null }));
		const offer: BridgeLine = {
			t: 'frame',
			seat: 0,
			frame: { kind: 'ask', callId: 'click-1', method: 'getAbilityToPlay', hostCard: { kind: 'card', id: 87 }, abilities: [{ kind: 'spellAbility', id: 301, label: 'Spell Pierce' }], triggerEvent: null },
		};
		r.state.push(offer);
		expect(r.first.seats[0]?.asks.has('click-1'), "the click's own offer is put to the seat").toBe(true);
		const before = r.state.commandsSent().length;

		r.first.handOver();
		const { match } = r.next();
		const answered = r.state
			.commandsSent()
			.slice(before)
			.filter((c) => c.t === 'reply' && c.callId === 'click-1');
		const open = (match as Match).seats[0]?.asks.has('click-1') ?? false;
		// Forge still waits on it: the new server either puts it to the seat or answers it, once.
		expect({ open, answers: answered.length }).toEqual(open ? { open: true, answers: 0 } : { open: false, answers: 1 });

		// And Forge re-sending it (the act-silence net's `resend-pending`) is never what loses it.
		r.state.push(offer);
		expect(((match as Match).seats[0]?.asks.has('click-1') ?? false) || answered.length === 1).toBe(true);
	});

	it('stops a match it took back that nobody rejoins — an orphan nobody wants is still a JVM', () => {
		vi.useFakeTimers();
		const r = running();
		r.first.handOver();
		const { match, logs } = r.next(1000);
		expect((match as Match).status).toBe('running');
		vi.advanceTimersByTime(1000);
		expect((match as Match).status).toBe('stopped');
		expect(logs.find((l) => l.evt === 'match-not-rejoined')).toMatchObject({ matchId: r.first.id });
	});

	it('keeps a match it took back that somebody does rejoin', () => {
		vi.useFakeTimers();
		const r = running();
		r.first.handOver();
		const { match } = r.next(1000);
		(match as Match).seatConnected(0);
		vi.advanceTimersByTime(5000);
		expect((match as Match).status).toBe('running');
	});

	it('tells both seats in words when the match CANNOT be handed over', () => {
		// The replay host has no `handOver`: its Forge dies with the process, which
		// is every host that is not the JVM pool.
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		expect(h.match.handOver()).toBe(false);

		const mark = h.sent.length;
		h.match.serverStopping('The server is restarting for a deploy.');
		const told = h.sent.slice(mark);
		// Both seats, and the watchers once, right after the seat they watch (the same ending).
		expect(told.map((s) => s.seat)).toEqual([0, WATCHER_SEAT, 1]);
		const notices = told.map((s) => s.envelope.frame);
		for (const frame of notices) {
			expect(frame).toMatchObject({
				kind: 'notify',
				method: 'showErrorDialog',
				title: MATCH_ENDED_TITLE,
				message: 'The server is restarting for a deploy.',
				matchEnded: true,
			});
		}
		// And it is kept, so a page that reloads after the restart is told too.
		h.match.session.resendAfterSnapshot(0);
		expect(h.sent.at(-1)?.envelope.frame).toMatchObject({ method: 'showErrorDialog' });
	});

	it("Forge's finishGame is forwarded, kept, and re-sent after a later snapshot (w35 R16)", () => {
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		const mark = h.sent.length;
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'finishGame' } });
		const forwarded = h.sent.slice(mark).map((s) => ({ seat: s.seat, method: s.envelope.frame.method }));
		// Seat 0's copy, and the watchers' (who won is on the table).
		expect(forwarded).toEqual([
			{ seat: 0, method: 'finishGame' },
			{ seat: WATCHER_SEAT, method: 'finishGame' },
		]);
		h.match.session.resendAfterSnapshot(0);
		expect(h.sent.at(-1)?.envelope.frame).toMatchObject({ kind: 'notify', method: 'finishGame' });
		// The other seat never got one, so it is not re-sent to that seat either.
		const before = h.sent.length;
		h.match.session.resendAfterSnapshot(1);
		expect(h.sent.slice(before).map((s) => s.envelope.frame.method)).not.toContain('finishGame');
	});

	it('the game ending tells every seat at once, with who lost, whatever Forge flushes after it', () => {
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		const mark = h.sent.length;
		// A concede during the deal: Forge sends no `finishGame`, and no frame after the line.
		h.host.push({ t: 'gameover', winner: 'Seat 1', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] });
		expect(h.sent.slice(mark).map((s) => ({ seat: s.seat, frame: s.envelope.frame }))).toEqual([
			{ seat: 0, frame: { kind: 'notify', method: 'finishGame', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] } },
			{ seat: WATCHER_SEAT, frame: { kind: 'notify', method: 'finishGame', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] } },
			{ seat: 1, frame: { kind: 'notify', method: 'finishGame', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] } },
		]);
		// Forge's own call, when it does come, is the same news: not told twice.
		const after = h.sent.length;
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'finishGame' } }, { t: 'frame', seat: 1, frame: { kind: 'notify', method: 'finishGame' } });
		expect(h.sent.slice(after).map((s) => s.envelope.frame.method)).not.toContain('finishGame');
		// And a page that reloads, on either seat, is told again.
		for (const seat of [0, 1]) {
			h.match.session.resendAfterSnapshot(seat);
			expect(h.sent.at(-1)).toMatchObject({ seat, envelope: { frame: { kind: 'notify', method: 'finishGame', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] } } });
		}
	});

	// The monkey's timed-out matches (forge.yml runs 42333563074..42336336183): Forge received the
	// concede and logged no error, and no `gameover` ever came, so the match held its place in the
	// server's ceiling until the run ended. A concede always ends the game.
	it('a concede Forge never answers is sent once more, and then the server ends the game itself, the conceder the loser, with a warning in telemetry', () => {
		vi.useFakeTimers();
		const reported: unknown[][] = [];
		installTelemetry((event, context, level) => reported.push([event, context, level]));
		try {
			const h = harness();
			h.match.claim(ALICE);
			h.match.claim(BOB);
			h.host.push(...OPENING);
			expect(h.match.session.fromClient(1, { kind: 'act', method: 'concede' })).toEqual({ ok: true });
			const concedes = (): number => h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'concede').length;
			expect(concedes()).toBe(1);
			vi.advanceTimersByTime(CONCEDE_ANSWER_MS);
			expect(concedes(), 'sent again').toBe(2);
			expect(h.match.status).toBe('running');
			const mark = h.sent.length;
			vi.advanceTimersByTime(CONCEDE_ANSWER_MS);
			expect(h.match.status).toBe('over');
			expect(h.match.outcome()).toMatchObject({ kind: 'won', winner: 0, conceded: true });
			expect(h.sent.slice(mark).map((x) => ({ seat: x.seat, frame: x.envelope.frame }))).toContainEqual({
				seat: 0,
				frame: { kind: 'notify', method: 'finishGame', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] },
			});
			expect(h.logs.map((l) => l.evt)).toEqual(expect.arrayContaining(['concede-unanswered', 'concede-forced']));
			expect(reported).toEqual([['concede-forced', expect.objectContaining({ seat: 1 }), 'warn']]);
		} finally {
			vi.useRealTimers();
			installTelemetry(() => {});
		}
	});

	it("a concede Forge answers needs nothing more: no second concede, and the game is Forge's", () => {
		vi.useFakeTimers();
		try {
			const h = harness();
			h.match.claim(ALICE);
			h.match.claim(BOB);
			h.host.push(...OPENING);
			h.match.session.fromClient(1, { kind: 'act', method: 'concede' });
			h.host.push({ t: 'gameover', winner: 'Seat 1', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] });
			vi.advanceTimersByTime(3 * CONCEDE_ANSWER_MS);
			expect(h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'concede')).toHaveLength(1);
			expect(h.logs.map((l) => l.evt)).not.toContain('concede-unanswered');
		} finally {
			vi.useRealTimers();
		}
	});

	// The operator, 2026-10-29: "games that are in-progress for >8hrs should be forced into a draw".
	it('a game called a draw for its age asks Forge for the draw, and tells every seat why', () => {
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		expect(h.match.forceDraw('time-limit')).toBe(true);
		expect(h.host.commands.at(-1)).toEqual({ t: 'draw' });
		// Asked once: a second sweep before Forge answers sends nothing more.
		expect(h.match.forceDraw('time-limit')).toBe(false);
		expect(h.host.commands.filter((c) => c.t === 'draw')).toHaveLength(1);
		const mark = h.sent.length;
		// Forge's draw: nobody won, and both players drew (`PlayerOutcome.draw()`), as real Forge says it.
		const drew = [
			{ player: 0, reason: 'IntentionalDraw' },
			{ player: 1, reason: 'IntentionalDraw' },
		];
		h.host.push({ t: 'gameover', winner: null, losers: [0, 1], lost: drew });
		const told = { kind: 'notify', method: 'finishGame', losers: [0, 1], lost: drew, endedBy: 'time-limit' };
		expect(h.sent.slice(mark).map((s) => ({ seat: s.seat, frame: s.envelope.frame }))).toEqual([
			{ seat: 0, frame: told },
			{ seat: WATCHER_SEAT, frame: told },
			{ seat: 1, frame: told },
		]);
		expect(h.match.outcome()).toEqual({ kind: 'drawn' });
		// Nothing to draw once the game is over.
		expect(h.match.forceDraw('time-limit')).toBe(false);
	});

	it('a game conceded before the coin toss never shows the toss Forge asks after the end, live or on a reload (#19)', () => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		h.host.push({ t: 'gameover', winner: 'Seat 0', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] });
		const mark = h.sent.length;
		// Forge's game thread was already on its way to the opening toss (early-end, m-ae9553e0b926).
		h.host.push(
			{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: 0 }, label1: 'Play', label2: 'Draw', enable1: true, enable2: true, focus1: true } },
			{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Seat 0, you have won the coin toss.\n\nWould you like to play or draw?', card: null } },
		);
		vi.advanceTimersByTime(1_000);
		expect(h.sent.slice(mark).map((s) => s.envelope.frame.method)).toEqual([]);
		// A reload is told the result, and nothing to answer under it.
		const before = h.sent.length;
		h.match.session.resendAfterSnapshot(0);
		expect(h.sent.slice(before).map((s) => s.envelope.frame.method)).toEqual(['finishGame']);
	});

	it("a registry whose host cannot re-attach adopts nothing rather than pretending to", () => {
		const { factory } = replayFactory();
		const registry = createMatchRegistry({
			host: factory,
			log: () => undefined,
			overGraceMs: 60_000,
			emit: () => undefined,
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		expect(registry.handOver()).toEqual({ handed: [], ending: [match] });
		expect(
			registry.adopt({
				matchId: 'm-000000000000',
				hostId: 'h-000000000000',
				startedAt: new Date().toISOString(),
				epoch: 'm-000000000000:1',
				owners: [],
				spec: { seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] },
			}),
		).toBeNull();
	});
});

/* ── Wave 31 §S: a reload with a selection open, a concede after the end, names ── */

describe('wave 31 §S: the open selection survives a reload (P10)', () => {
	const CARD_A = { kind: 'card', id: 101 };
	const CARD_B = { kind: 'card', id: 102 };
	const frameLine = (seat: number, frame: Record<string, unknown>): BridgeLine => ({ t: 'frame', seat, frame }) as BridgeLine;

	function opened(): Harness {
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		return h;
	}

	/** The frames seat 0 was sent on the `mark`-th envelope and after, by method. */
	function methodsSince(h: Harness, seat: number, mark: number): string[] {
		return envelopesFor(h, seat)
			.slice(mark)
			.map((e) => (e.frame as { method: string }).method);
	}

	it('re-sends the selection, the marks and the actionable set after a snapshot, to that seat only', () => {
		const h = opened();
		h.host.push(
			frameLine(0, { kind: 'notify', method: 'setSelectables', cards: [CARD_A, CARD_B], min: 1, max: 2 }),
			frameLine(0, { kind: 'notify', method: 'setHighlighted', entities: [CARD_A, { kind: 'player', id: 1 }], on: true }),
			frameLine(0, { kind: 'notify', method: 'setWeaklySelectable', cards: [CARD_A] }),
		);
		const mark = envelopesFor(h, 0).length;
		const otherMark = envelopesFor(h, 1).length;
		h.match.session.snapshot(0);
		h.match.session.resendAfterSnapshot(0);
		const sent = envelopesFor(h, 0).slice(mark).map((e) => e.frame as Record<string, unknown>);
		expect(sent.find((f) => f.method === 'setSelectables')).toEqual({
			kind: 'notify',
			method: 'setSelectables',
			cards: [CARD_A, CARD_B],
			min: 1,
			max: 2,
		});
		expect(sent.find((f) => f.method === 'setHighlighted')).toEqual({
			kind: 'notify',
			method: 'setHighlighted',
			entities: [CARD_A, { kind: 'player', id: 1 }],
			on: true,
		});
		expect(sent.find((f) => f.method === 'setWeaklySelectable')).toMatchObject({ cards: [CARD_A] });
		expect(methodsSince(h, 1, otherMark)).toEqual([]);
	});

	it('folds incremental marks, and forgets all of it when Forge clears the selection', () => {
		const h = opened();
		h.host.push(
			frameLine(0, { kind: 'notify', method: 'setSelectables', cards: [CARD_A, CARD_B], min: 1, max: 2 }),
			frameLine(0, { kind: 'notify', method: 'setHighlighted', entities: [CARD_A, CARD_B], on: true }),
			frameLine(0, { kind: 'notify', method: 'setHighlighted', entities: [CARD_A], on: false }),
		);
		let mark = envelopesFor(h, 0).length;
		h.match.session.resendAfterSnapshot(0);
		const marks = envelopesFor(h, 0)
			.slice(mark)
			.map((e) => e.frame as { method: string; entities?: unknown[] })
			.find((f) => f.method === 'setHighlighted');
		expect(marks?.entities).toEqual([CARD_B]);

		h.host.push(frameLine(0, { kind: 'notify', method: 'clearSelectables' }));
		mark = envelopesFor(h, 0).length;
		h.match.session.resendAfterSnapshot(0);
		expect(methodsSince(h, 0, mark)).not.toContain('setSelectables');
		expect(methodsSince(h, 0, mark)).not.toContain('setHighlighted');
	});

	it('forgets the actionable set on clearWeaklySelectable', () => {
		const h = opened();
		h.host.push(
			frameLine(0, { kind: 'notify', method: 'setWeaklySelectable', cards: [CARD_A] }),
			frameLine(0, { kind: 'notify', method: 'clearWeaklySelectable' }),
		);
		const mark = envelopesFor(h, 0).length;
		h.match.session.resendAfterSnapshot(0);
		expect(methodsSince(h, 0, mark)).not.toContain('setWeaklySelectable');
	});
});

describe('a seat\'s button press is logged', () => {
	it('names the method and the label Forge had on that button', () => {
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: 0 }, label1: 'OK', label2: 'Cancel', enable1: true, enable2: true, focus1: true } } as BridgeLine);
		expect(h.match.session.fromClient(0, { kind: 'act', method: 'selectButtonOk' } as ClientFrame)).toEqual({ ok: true });
		expect(h.logs).toContainEqual(expect.objectContaining({ evt: 'button', seat: 0, method: 'selectButtonOk', label: 'OK' }));
	});
});

describe('wave 31 §S: a concede after the game ended (P18)', () => {
	const concede = { kind: 'act', method: 'concede' } as ClientFrame;

	it('is refused in words of its own, logged, and never reaches Forge', () => {
		const h = harness();
		h.match.claim(ALICE);
		h.match.claim(BOB);
		h.host.push(...OPENING);
		expect(h.match.session.fromClient(0, concede)).toEqual({ ok: true });
		expect(h.host.commands).toHaveLength(1);

		h.host.push({ t: 'gameover', winner: null } as BridgeLine);
		expect(h.match.status).toBe('over');
		const outcome = h.match.session.fromClient(0, concede);
		expect(outcome).toEqual({ ok: false, error: expect.stringContaining('concede-after-game-over') });
		expect(h.host.commands).toHaveLength(1);
		expect(h.logs).toContainEqual(expect.objectContaining({ evt: 'concede-refused', seat: 0, status: 'over' }));
	});
});

describe('wave 31 §S: seat names', () => {
	it('names a seat on forge:seats only when the caller named it', () => {
		const { factory } = replayFactory();
		const registry = createMatchRegistry({
			host: factory,
			log: () => undefined,
			overGraceMs: 60_000,
			emit: () => undefined,
		});
		const spec: MatchSpecWithIdentity = {
			seats: [
				{ name: 'Hadoku', displayName: 'Hadoku', ai: false, deck: null },
				{ name: 'Seat 2', ai: false, deck: null },
			],
		};
		const match = registry.create(spec);
		const [a, b] = match.session.seatIdentities();
		expect(a).toMatchObject({ seat: 0, name: 'Hadoku' });
		expect(b).toBeDefined();
		expect('name' in (b as object)).toBe(false);
	});
});

describe('wave 35 §S, R4: a reveal the fold does not claim is never swallowed', () => {
	/**
	 * A `getChoices` reveal (`min === max === -1`) — the shape ANY reveal
	 * takes, Thoughtseize's "look at hand" step among them. `auto.ts:551-569`
	 * is explicit that this shape "stays on screen" because answering it
	 * "would take the reveal away from the player" — the regression this
	 * block guards is R4's fold doing exactly that for every OTHER reveal in
	 * the game (an opponent's hand shown by a tutor, a library search coming
	 * up empty, Secluded Glen's reveal to the other seat, …), not just
	 * Thoughtseize's own.
	 */
	function revealFrame(callId: string, ids: number[]) {
		return {
			kind: 'ask' as const,
			callId,
			method: 'getChoices' as const,
			message: "Looking at cards in B's hand",
			min: -1,
			max: -1,
			choices: ids.map((id, i) => ({ key: `c${i}`, label: `Card ${id}`, ref: { kind: 'card' as const, id } })),
			selected: [],
		};
	}

	afterEach(() => {
		vi.useRealTimers();
	});

	it('nothing claims it: Forge is answered at once, and the seat sees it at once too — no fold window at all (#39)', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		const frame = revealFrame('x-reveal-1', [900, 901, 902]);
		h.host.push({ t: 'frame', seat: 0, frame });

		// Forge's game thread is parked inside the reveal and will not build
		// whatever comes next until it is answered — so this is immediate.
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-reveal-1', result: [] }]);

		// Unflagged (no `choiceFollows`): nothing is coming, so nothing is held
		// — the seat already sees it, with NO timer advanced at all.
		const shown = h.sent.find((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === 'x-reveal-1');
		expect(shown?.envelope.frame).toEqual(frame);
		// Shown, never asked: the envelope says nothing waits on it.
		expect(shown?.envelope.displayOnly).toBe(true);

		// Nothing is open for the seat, so nothing could answer it: a reply is
		// stale, and Forge — already told — is sent nothing further.
		const reply = ClientFrameSchema.parse({ kind: 'reply', callId: 'x-reveal-1', method: 'getChoices', result: [] });
		expect(h.match.session.fromClient(0, reply)).toEqual({ ok: false, error: 'stale-reply' });
		expect(h.host.commands).toHaveLength(1);
	});

	it("logs a match's own time to ready, and a warm spare's age apart from it", () => {
		const h = harness();
		h.host.push({ t: 'ready', forgePort: 1, bootMs: 3_498_274, startMs: 412, seats: [] });
		expect(h.logs.find((l) => l.evt === 'forge-ready')).toEqual({ evt: 'forge-ready', matchId: h.match.id, startMs: 412, jvmAgeMs: 3_498_274 });
	});

	it("Forge's removal of cards it has no card for is logged by name, never as an empty reveal", () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({
			t: 'ready',
			forgePort: 1,
			bootMs: 1,
			seats: [
				{ seat: 0, ai: false, deck: 'Drafted', removed: ['Etali, Primal Conqueror // Stomp'] },
				{ seat: 1, ai: false, deck: 'Islands', removed: [] },
			],
		});
		h.host.push({
			t: 'frame',
			seat: 0,
			frame: {
				kind: 'ask',
				callId: 'x-removed',
				method: 'getChoices',
				message: 'Removed from your  Deck',
				min: -1,
				max: -1,
				choices: [{ key: 'c0', label: 'Etali, Primal Conqueror // Stomp', ref: null }],
				selected: [],
			},
		});
		vi.advanceTimersByTime(1000);
		expect(h.logs.filter((l) => l.evt === 'deck-cards-removed')).toEqual([
			{ evt: 'deck-cards-removed', error: 'Forge has no card for these and removes them from the deck', matchId: h.match.id, seat: 0, cards: ['Etali, Primal Conqueror // Stomp'] },
		]);
		expect(h.logs.find((l) => l.evt === 'reveal-shown' && l.callId === 'x-removed')).toMatchObject({ cards: [], named: ['Etali, Primal Conqueror // Stomp'] });
	});

	it('a shown reveal is not a wait: the other seat is never told this seat is deciding', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: revealFrame('x-reveal-5', [930]) });
		vi.advanceTimersByTime(5000);
		expect(h.match.session.seatIdentities().find((s) => s.seat === 0)?.waitingOn ?? null).toBeNull();
	});

	it('a disqualifying ask arrives first: the reveal reaches the seat AT ONCE, not after the fold window', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: revealFrame('x-reveal-2', [910]) });
		// An ask that cannot possibly be this reveal's discard choice (not even
		// `getChoices`) arrives right behind it — no need to wait out the timer.
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'ask', callId: 'x-other', method: 'confirm', card: null, question: 'Pay 2 life?', defaultIsYes: true, options: ['Yes', 'No'] } });

		const shown = h.sent.find((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === 'x-reveal-2');
		expect(shown?.envelope.displayOnly).toBe(true);
		const other = h.sent.find((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === 'x-other');
		expect(other).toBeDefined();
		expect(other?.envelope.displayOnly).toBeUndefined();
	});

	it("the seat's next decision says the reveal is over, and the watchers are told the same on the reveal's own frame", () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		const frame = revealFrame('x-reveal-over', [940]);
		h.host.push({ t: 'frame', seat: 0, frame });
		const watcherReveal = h.sent.find((s) => s.seat === WATCHER_SEAT && s.envelope.frame.kind === 'ask');
		expect(watcherReveal?.envelope, 'the watchers were shown it').toMatchObject({ frame, displayOnly: true });
		expect(watcherReveal?.envelope.revealOver).toBeUndefined();
		const before = h.sent.length;

		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'ask', callId: 'x-next', method: 'showConfirmDialog', message: 'Keep going?', title: '', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true } });
		const after = h.sent.slice(before);
		const next = after.find((s) => s.seat === 0 && s.envelope.frame.kind === 'ask');
		expect(next?.envelope, "on the seat's wire, the decision's own envelope carries it").toMatchObject({ revealOver: 'x-reveal-over' });
		expect(next?.envelope.displayOnly).toBeUndefined();
		const toWatchers = after.filter((s) => s.seat === WATCHER_SEAT);
		expect(toWatchers.map((s) => s.envelope), 'the watchers are asked nothing: the reveal again carries the news').toEqual([
			expect.objectContaining({ frame, revealOver: 'x-reveal-over' }),
		]);
		expect(toWatchers[0]?.envelope.displayOnly).toBeUndefined();

		// Said once: the decision after it carries nothing.
		const once = h.sent.length;
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'ask', callId: 'x-later', method: 'showConfirmDialog', message: 'Keep going?', title: '', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true } });
		expect(h.sent.slice(once).filter((s) => s.envelope.revealOver !== undefined)).toEqual([]);
	});

	it('what Forge did after the reveal reaches the seat after it: every frame but an ask waits behind a held (choiceFollows) reveal, in order', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		// Only a flagged reveal is held at all (#39) — an unflagged one is shown
		// at once, so there is nothing for the life notify below to wait behind.
		h.host.push({ t: 'frame', seat: 0, frame: { ...revealFrame('x-reveal-6', [940]), choiceFollows: true } });
		const life = {
			kind: 'notify' as const,
			method: 'applyDelta' as const,
			payload: {
				packet: {
					seq: 1,
					checksum: 0,
					checksumProperties: [],
					newObjects: {},
					objectDeltas: { [String(deltaKeyOf(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, Turn: { t: 'int', v: 7 } } },
					events: [],
				},
			},
		};
		const before = envelopesFor(h, 0).length;
		h.host.push({ t: 'frame', seat: 0, frame: life });
		expect(envelopesFor(h, 0).length, 'held while the reveal is').toBe(before);

		vi.advanceTimersByTime(PENDING_REVEAL_CHOICE_MS);
		const after = envelopesFor(h, 0).slice(before).map((e) => (e.frame.kind === 'ask' ? `reveal ${(e.frame as { callId: string }).callId}` : e.frame.method));
		expect(after, 'the reveal first, then what its resolution did').toEqual(['reveal x-reveal-6', 'applyDelta']);
	});

	it('two reveals back to back: the first is shown too, not dropped for the second', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: revealFrame('x-reveal-3', [920]) });
		h.host.push({ t: 'frame', seat: 0, frame: revealFrame('x-reveal-4', [921]) });
		vi.advanceTimersByTime(1000);

		expect(h.host.commands).toEqual([
			{ t: 'reply', seat: 0, callId: 'x-reveal-3', result: [] },
			{ t: 'reply', seat: 0, callId: 'x-reveal-4', result: [] },
		]);
		for (const callId of ['x-reveal-3', 'x-reveal-4']) {
			expect(h.sent.some((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId)).toBe(true);
		}
	});

	/**
	 * AF403: `PlayBridge.java`'s `revealStaysAtLibraryTop` reads this fact
	 * directly off Forge's LIVE state at the instant it builds the reveal
	 * (never off anything synced to the wire, which — unlike these hand-built
	 * frames — does not arrive on any fixed schedule relative to the reveal:
	 * only one of a match's two seats gets an immediate re-sync right behind
	 * it). `showReveal`/`revealMustForceNotice` just reads the field.
	 */
	function revealFrameWith(callId: string, ids: number[], staysVisible?: boolean) {
		return { ...revealFrame(callId, ids), ...(staysVisible === undefined ? {} : { staysVisible }) };
	}

	it('AF403: Calibrated Blast shape — staysVisible: false is flagged forceNotice', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		// What DigUntilEffect's own move to the bottom means for THIS reveal: Forge found,
		// on the same call that built it, that these cards will not still be the library's
		// visible top once it finishes.
		h.host.push({ t: 'frame', seat: 0, frame: revealFrameWith('x-reveal-7', [82, 83, 84], false) });
		vi.advanceTimersByTime(1000);

		const shown = h.sent.find((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === 'x-reveal-7');
		expect(shown?.envelope.displayOnly, 'still a displayOnly reveal, never an ask anyone answers').toBe(true);
		expect(shown?.envelope.forceNotice, 'staysVisible: false means drawsFaceUp must not be trusted').toBe(true);
	});

	it('Courser of Kruphix shape: staysVisible true (or absent) leaves forceNotice unset', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: revealFrameWith('x-reveal-8', [82], true) });
		h.host.push({ t: 'frame', seat: 0, frame: revealFrame('x-reveal-8b', [921]) }); // no claim at all — a hand reveal, say
		vi.advanceTimersByTime(1000);

		for (const callId of ['x-reveal-8', 'x-reveal-8b']) {
			const shown = h.sent.find((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);
			expect(shown?.envelope.displayOnly).toBe(true);
			expect(shown?.envelope.forceNotice, `${callId}: a card still visible needs no override — adapter.ts already draws it there`).toBeUndefined();
		}
	});

	/** Thoughtseize's discard choice, from the revealed hand: one card. */
	function discardChoice(callId: string, ids: number[]) {
		return { ...revealFrame(callId, ids), message: 'Choose 1 card(s) to discard', min: 1, max: 1 };
	}
	const askSent = (h: ReturnType<typeof harness>, callId: string) =>
		h.sent.filter((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);

	it('a reveal Forge says a choice follows (choiceFollows) waits for that choice, however late it comes, and folds into it', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: { ...revealFrame('x-reveal-9', [940, 941, 942]), choiceFollows: true } });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-reveal-9', result: [] }]);
		// A loaded host: Forge's choice comes 295 ms after its reveal — exactly the gap that
		// missed the old, now-deleted 250 ms fold window (closing run 42354601891).
		vi.advanceTimersByTime(295);
		expect(askSent(h, 'x-reveal-9'), 'the reveal is still held for its choice').toEqual([]);
		h.host.push({ t: 'frame', seat: 0, frame: discardChoice('x-choose-9', [940, 941]) });

		expect(askSent(h, 'x-reveal-9'), 'never shown apart from its choice').toEqual([]);
		expect(
			askSent(h, 'x-choose-9').map((s) => s.envelope.frame.method),
			'the choice reaches the seat once, folded with its reveal, never as a bare getChoices',
		).toEqual(['chooseSingleEntityForEffect']);
		expect(h.logs.some((l) => l.evt === 'reveal-choice-missing')).toBe(false);
	});

	it('a reveal Forge says a choice follows, whose choice never comes, is shown at last and logged', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: { ...revealFrame('x-reveal-10', [950]), choiceFollows: true } });
		vi.advanceTimersByTime(1000);
		expect(askSent(h, 'x-reveal-10')).toEqual([]);
		vi.advanceTimersByTime(10_000);
		expect(askSent(h, 'x-reveal-10')[0]?.envelope.displayOnly).toBe(true);
		expect(h.logs.filter((l) => l.evt === 'reveal-choice-missing')).toEqual([expect.objectContaining({ callId: 'x-reveal-10', seat: 0 })]);
	});

	/**
	 * #39, step 2: a real card (Gift of the Gargantuan, `DigMultipleEffect` —
	 * "look at the top 4, you may take one of each named type") reaches this
	 * exact STRUCTURAL shape (a reveal immediately followed by a `getChoices`
	 * max 1 over a subset, same seat) without `PlayBridge.java`'s
	 * `revealChoiceFollows` ever flagging it — that flag only covers
	 * `DiscardEffect`'s `Reveal…YouChoose` family today. Since only a FLAGGED
	 * reveal is ever held (no more generic 250 ms fold window to still catch
	 * this one by luck), this shape no longer merges into one prompt: the
	 * reveal is shown on its own and the choice that follows is its own,
	 * separate ask. Correct (nothing is lost, the seat answers both), just no
	 * longer folded — documented here rather than silently regressed. Extending
	 * `revealChoiceFollows` to this shape is the follow-up this test exists for.
	 */
	it('step 2 shape (DigMultiple/Gift-of-the-Gargantuan): an unflagged optional-single-after-reveal no longer folds', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: revealFrame('x-reveal-11', [960, 961, 962, 963]) });
		// The very next ask, same seat, same shape the fold used to recognise structurally:
		// a getChoices with max 1 over a subset of the reveal's own choices.
		h.host.push({ t: 'frame', seat: 0, frame: { ...discardChoice('x-choose-11', [960]), message: 'Choose a creature card', min: 0 } });

		const revealShown = askSent(h, 'x-reveal-11');
		expect(revealShown[0]?.envelope.displayOnly, 'the reveal is shown on its own, not swallowed into a merge').toBe(true);
		const choiceShown = askSent(h, 'x-choose-11');
		expect(
			choiceShown.map((s) => s.envelope.frame.method),
			'the choice reaches the seat as its own ordinary getChoices ask, never folded',
		).toEqual(['getChoices']);
	});
});

describe('an ask in which nothing may be chosen is a reveal, whatever its shape', () => {
	/** The one envelope `callId` reached seat 0 in, if any. */
	const shownTo0 = (h: Harness, callId: string) =>
		h.sent.find((s) => s.seat === 0 && s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);

	it('getChoices with max 0: Forge is answered [] at once and the seat is shown it as a notice', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		const frame = {
			kind: 'ask' as const,
			callId: 'x-zero-1',
			method: 'getChoices' as const,
			message: 'Revealed',
			min: 0,
			max: 0,
			choices: [{ key: 'c0', label: 'Card 940', ref: { kind: 'card' as const, id: 940 } }],
			selected: [],
		};
		h.host.push({ t: 'frame', seat: 0, frame });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-zero-1', result: [] }]);
		vi.advanceTimersByTime(1000);
		expect(shownTo0(h, 'x-zero-1')?.envelope).toMatchObject({ frame, displayOnly: true });
		expect(h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'reply', callId: 'x-zero-1', method: 'getChoices', result: [] }))).toEqual({
			ok: false,
			error: 'stale-reply',
		});
	});

	it('chooseEntitiesForEffect with max 0: answered [] at once, shown as the getChoices reveal of every card it names', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({
			t: 'frame',
			seat: 0,
			frame: {
				kind: 'ask',
				callId: 'x-zero-2',
				method: 'chooseEntitiesForEffect',
				title: "Looking at cards in B's library",
				optionList: [{ kind: 'card', id: 950 }],
				min: 0,
				max: 0,
				delayedReveal: { cards: [{ kind: 'card', id: 950 }, { kind: 'card', id: 951 }], zones: ['Library'], owner: { kind: 'player', id: 1 }, messagePrefix: 'Revealed' },
			},
		});
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-zero-2', result: [] }]);
		vi.advanceTimersByTime(1000);
		const shown = shownTo0(h, 'x-zero-2');
		expect(shown?.envelope.displayOnly).toBe(true);
		expect(shown?.envelope.frame).toMatchObject({
			method: 'getChoices',
			message: "Looking at cards in B's library",
			choices: [{ ref: { kind: 'card', id: 950 } }, { ref: { kind: 'card', id: 951 } }],
		});
		expect(safeParseServerFrame(shown?.envelope.frame).ok).toBe(true);
	});
});

describe("a trigger's one ability is not a question: the server plays it", () => {
	/** Forge's `getAbilityToPlay` for `hostCard`, offering `abilities` (their ids). */
	function offer(callId: string, hostCard: number, abilities: number[]) {
		return {
			kind: 'ask' as const,
			callId,
			method: 'getAbilityToPlay' as const,
			hostCard: { kind: 'card' as const, id: hostCard },
			abilities: abilities.map((id) => ({ kind: 'spellAbility' as const, id, label: `ability ${id}` })),
			triggerEvent: null,
		};
	}
	const onWire = (h: Harness, callId: string) =>
		h.sent.some((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);
	const click = (h: Harness, card: number) =>
		h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: card }, otherCardViewsToSelect: [], triggerEvent: null }));

	it('nobody clicked the card: Forge gets the one ability and the offer never reaches the wire', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: offer('t-1', 960, [77]) });
		expect(onWire(h, 't-1')).toBe(false);
		expect(h.host.commands).toContainEqual({ t: 'reply', seat: 0, callId: 't-1', result: { kind: 'spellAbility', id: 77, label: 'ability 77' } });
		expect(h.logs).toContainEqual(expect.objectContaining({ evt: 'ask-auto-answered', callId: 't-1', method: 'getAbilityToPlay' }));
	});

	it("the seat's own click still asks: the offer for the card it clicked reaches the browser", () => {
		const h = harness();
		h.host.push(...OPENING);
		click(h, 961);
		h.host.push({ t: 'frame', seat: 0, frame: offer('t-2', 961, [78]) });
		expect(onWire(h, 't-2')).toBe(true);
		// The click is spent on its own offer: a trigger of that same card afterwards is nobody's click.
		h.host.push({ t: 'frame', seat: 0, frame: offer('t-3', 961, [79]) });
		expect(onWire(h, 't-3')).toBe(false);
	});

	it("a click that picks a card from an open selection is not that card's own offer: its trigger is played", () => {
		// Thopter Foundry sacrificing Sword of the Meek (match m-22c72c4dd6cd): the sacrifice pick is a click on the
		// Sword, and the Sword's own trigger reached the browser, waiting behind the pacer's beats 2.5 s a loop.
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'setSelectables', cards: [{ kind: 'card', id: 964 }], min: 1, max: 1, players: [] } });
		click(h, 964);
		h.host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'clearSelectables' } });
		h.host.push({ t: 'frame', seat: 0, frame: offer('t-7', 964, [85]) });
		expect(onWire(h, 't-7')).toBe(false);
		expect(h.host.commands).toContainEqual({ t: 'reply', seat: 0, callId: 't-7', result: { kind: 'spellAbility', id: 85, label: 'ability 85' } });
	});

	it('two abilities are a real choice: asked', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: offer('t-4', 962, [80, 81]) });
		expect(onWire(h, 't-4')).toBe(true);
	});

	it('full control: played all the same — one ability is no choice in any mode', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.setFullControl(0, true);
		h.host.push({ t: 'frame', seat: 0, frame: offer('t-5', 963, [82]) });
		expect(onWire(h, 't-5')).toBe(false);
		h.host.push({ t: 'frame', seat: 0, frame: offer('t-6', 963, [83, 84]) });
		expect(onWire(h, 't-6')).toBe(true);
	});

	describe('a land card off the battlefield: its one ability is asked unless it plays the land', () => {
		const landOffer = (callId: string, hostCard: number, zone: string, playsLand: boolean) => ({
			...offer(callId, hostCard, [90]),
			abilities: [{ kind: 'spellAbility' as const, id: 90, label: playsLand ? 'Play land' : '{2}, Cycling', ...(playsLand ? { playsLand: true as const } : {}) }],
			hostLand: { zone },
		});

		for (const full of [false, true]) {
			it(`${full ? 'full control' : 'default'}: a cycling land in hand reaches the seat, clicked or not, and its browser does not answer it`, () => {
				const h = harness();
				h.host.push(...OPENING);
				h.match.session.setFullControl(0, full);
				click(h, 964);
				const clicked = landOffer('l-1', 964, 'Hand', false);
				h.host.push({ t: 'frame', seat: 0, frame: clicked });
				expect(onWire(h, 'l-1')).toBe(true);
				expect(selfAnswer(clicked)).toBeNull();
				h.host.push({ t: 'frame', seat: 0, frame: landOffer('l-2', 965, 'Hand', false) });
				expect(onWire(h, 'l-2')).toBe(true);
				expect(h.host.commands.some((c) => c.t === 'reply' && (c.callId === 'l-1' || c.callId === 'l-2'))).toBe(false);
			});
		}

		it('playing the land is still one press, and a battlefield land is still played by the server', () => {
			const h = harness();
			h.host.push(...OPENING);
			click(h, 966);
			const play = landOffer('l-3', 966, 'Hand', true);
			h.host.push({ t: 'frame', seat: 0, frame: play });
			expect(selfAnswer(play)).toMatchObject({ method: 'getAbilityToPlay', reply: { id: 90 } });
			h.host.push({ t: 'frame', seat: 0, frame: landOffer('l-4', 967, 'Battlefield', false) });
			expect(onWire(h, 'l-4')).toBe(false);
		});
	});
});

describe("V7: the whole game's log, not just its last few lines", () => {
	/**
	 * `setFullControl` is the simplest caller of `Match.say` that needs no
	 * transcript to drive: each toggle away from the seat's current value
	 * pushes exactly one `message` line (`match.ts`'s `say`). 31 toggles make
	 * 31 lines — comfortably past both the old cap (8) and the "30+" the brief
	 * asks for — with no fixture and no Forge frame involved.
	 */
	function sayLines(h: Harness, count: number): void {
		for (let i = 0; i < count; i++) h.match.session.setFullControl(0, i % 2 === 0);
	}

	it('keeps more than the old 8-line cap, and a snapshot carries all of it', () => {
		const h = harness();
		h.host.push(...OPENING);
		const LINES = 31;
		sayLines(h, LINES);

		const snap = h.match.session.snapshot(0);
		if (!('frames' in snap)) throw new Error('expected a snapshot');
		const messages = snap.frames.filter((f) => f.method === 'message') as { message?: string }[];
		expect(messages).toHaveLength(LINES);
		expect(messages.map((f) => f.message)).toEqual(
			Array.from({ length: LINES }, (_, i) => (i % 2 === 0 ? 'full control on' : 'full control off')),
		);
	});
});

/**
 * hold-decide-forward, on recorded frame PAIRS rather
 * than a real jar: each case pushes `OPENING` (so both seats have a
 * `playerId` and a clean board), then a `showPromptMessage`/`updateButtons`
 * pair of its own, built from `@hadoku/forge-wire`'s own example shapes so a
 * malformed frame cannot pass `safeParseServerFrame` and be silently dropped.
 *
 * `decidePendingWindow` and `flushPendingWindow` are exercised directly
 * through `onFrame` (`h.host.push`), never called as units — what is asserted
 * is the frames a seat's own socket would receive, the same oracle every other
 * `describe` in this file uses.
 */
describe('hold-decide-forward', () => {
	const SEAT1_ID = 1;

	function openedHarness(): ReturnType<typeof harness> {
		const h = harness();
		h.host.push(...OPENING);
		return h;
	}

	/**
	 * `OPENING` leaves seat 1's own coin-toss bar open (Play/Draw, both
	 * enabled) — unrelated to what a case pushes next, but it would leave
	 * `wireButtonsLive` true for a reason that has nothing to do with the
	 * case itself. Closed the same way a real client would, before `before`
	 * is captured, so a case that wants a CLEAN slate gets one.
	 */
	function closeDanglingBar(h: Harness, seat: number): void {
		h.match.session.fromClient(seat, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
	}

	function promptFrame(playerId: number, message: string, card: number | null = null) {
		return {
			kind: 'notify' as const,
			method: 'showPromptMessage' as const,
			player: { kind: 'player' as const, id: playerId },
			message,
			card: card === null ? null : { kind: 'card' as const, id: card },
		};
	}

	function buttonsFrame(
		playerId: number,
		opts: { label1?: string; label2?: string; enable1?: boolean; enable2?: boolean; manaLost?: number } = {},
	) {
		return {
			kind: 'notify' as const,
			method: 'updateButtons' as const,
			owner: { kind: 'player' as const, id: playerId },
			label1: opts.label1 ?? 'OK',
			label2: opts.label2 ?? 'Cancel',
			enable1: opts.enable1 ?? true,
			enable2: opts.enable2 ?? false,
			focus1: true,
			...(opts.manaLost === undefined ? {} : { manaLost: opts.manaLost }),
		};
	}

	function methodsSent(h: Harness, seat: number, from: number): string[] {
		return envelopesFor(h, seat)
			.slice(from)
			.map((e) => e.frame.method);
	}

	it('a payment for the seat’s own cast, which Forge auto-pays (DEFAULT_STOP_POLICY is forgeAuto): nothing sent', () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		castOwn(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		const logsBefore = h.logs.length;
		// `InputPayMana`'s order: a disabled Auto bar, the enabled one, then the prompt.
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: false, enable2: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true, enable2: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {U}', OWN_CARD) },
		);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
		const since = h.logs.slice(logsBefore);
		expect(since.filter((l) => l.evt === 'prompt-withheld')).toEqual([
			{ evt: 'prompt-withheld', matchId: h.match.id, seat: SEAT1_ID, kind: 'payment', why: 'auto-pay' },
		]);
		expect(since.some((l) => l.evt === 'prompt-forwarded')).toBe(false);
	});

	it('a second click of the same mana source, whose one ability the server answers from the first, is still the seat’s own payment: auto-paid', () => {
		const SIGNET = 71;
		const PRIORITY_MAIN = 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty';
		const offer = (callId: string) => ({
			kind: 'ask' as const,
			callId,
			method: 'getAbilityToPlay' as const,
			hostCard: { kind: 'card' as const, id: SIGNET },
			abilities: [{ kind: 'spellAbility' as const, id: 9100 }],
			triggerEvent: null,
		});
		const click = (h: Harness) =>
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: SIGNET }, otherCardViewsToSelect: [], triggerEvent: null }));
		const payment = (h: Harness) =>
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true, enable2: true }) },
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {1}', SIGNET) },
			);
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		// The first click: the browser answers the offer its click opened, and the payment is auto-paid.
		click(h);
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: offer('s1-1') });
		expect(h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'reply', callId: 's1-1', method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 9100 } }))).toEqual({ ok: true });
		payment(h);
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, PRIORITY_MAIN) },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn' }) },
		);
		// The second click, in a later priority window: the server answers the same one ability.
		const logsBefore = h.logs.length;
		click(h);
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: offer('s1-2') });
		expect(h.logs.slice(logsBefore)).toContainEqual(
			expect.objectContaining({ evt: 'ask-auto-answered', callId: 's1-2', why: 'forge re-asked its own already-answered getAbilityToPlay' }),
		);
		const before = envelopesFor(h, SEAT1_ID).length;
		payment(h);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
		expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'auto-paid')).toEqual([{ evt: 'auto-paid', matchId: h.match.id, seat: SEAT1_ID, cost: '{1}' }]);
	});

	it('a priority window outside the stop set is auto-passed: nothing sent', () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		const logsBefore = h.logs.length;
		const message = 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty';
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, message) },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
		);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
		expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'prompt-withheld')).toEqual([
			{ evt: 'prompt-withheld', matchId: h.match.id, seat: SEAT1_ID, kind: 'priority', why: 'auto-pass' },
		]);
	});

	/*
	 * A window's offer is part of the window. Forge sends a priority window's `setWeaklySelectable`
	 * before its prompt; forwarded at once, an auto-passed window's offer reached the seat live, and
	 * a click on it was held by Forge for the next input, which turned it away (monkey run
	 * 42337878389: Takenuma clicked at an auto-passed upkeep, refused at the draw step).
	 */
	describe("a window's offer", () => {
		const UPKEEP = 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty';
		const MAIN = 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty';
		const offer = { kind: 'notify', method: 'setWeaklySelectable', cards: [{ kind: 'card', id: 46 }] } as const;
		const clear = { kind: 'notify', method: 'clearWeaklySelectable' } as const;
		const priority = (h: Harness, message: string) =>
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: clear },
				{ t: 'frame', seat: SEAT1_ID, frame: offer },
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, message) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);

		it('never reaches the seat when the server answers the window', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			priority(h, UPKEEP);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['clearWeaklySelectable']);
		});

		it('goes out just ahead of a window the seat is shown', () => {
			const h = openedHarness();
			const before = envelopesFor(h, SEAT1_ID).length;
			priority(h, MAIN);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['clearWeaklySelectable', 'setWeaklySelectable', 'showPromptMessage', 'updateButtons']);
		});

		it("goes out with a payment the seat is shown, between Forge's bar and prompt, with no wait", () => {
			const h = openedHarness();
			h.match.session.setStopPolicy(SEAT1_ID, STRICT_PAYMENT_POLICY);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: clear },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true, enable2: true }) },
				{ t: 'frame', seat: SEAT1_ID, frame: offer },
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {U}', OWN_CARD) },
			);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['clearWeaklySelectable', 'setWeaklySelectable', 'updateButtons', 'showPromptMessage']);
		});

		it('goes out at once when it refreshes a window already shown', () => {
			const h = openedHarness();
			priority(h, MAIN);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: { ...offer, cards: [] } });
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['setWeaklySelectable']);
		});

		/*
		 * ei-end-turn-interrupt (run 43248489753): bob was shown a window, then a wait, and the next
		 * input's offer came with no clear between. Taken for a refresh of the window shown, it went
		 * out before its window was decided; the server passed that window, the clear came 9 ms later,
		 * and bob's click on his Bolt in that gap was refused.
		 */
		it('of the next input never reaches the seat when the server answers its window, though the last window was shown', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: clear },
				{ t: 'frame', seat: SEAT1_ID, input: 4, frame: offer },
				{ t: 'frame', seat: SEAT1_ID, input: 4, frame: promptFrame(1, MAIN) },
				{ t: 'frame', seat: SEAT1_ID, input: 4, frame: buttonsFrame(1) },
			);
			expect(h.logs.filter((l) => l.evt === 'prompt-forwarded').at(-1)).toMatchObject({ why: 'kept', input: 4 });
			h.host.push({ t: 'frame', seat: SEAT1_ID, input: 4, frame: { ...offer, cards: [] } });
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Waiting for Seat 1...') });
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, input: 5, frame: offer },
				{ t: 'frame', seat: SEAT1_ID, input: 5, frame: promptFrame(1, UPKEEP) },
				{ t: 'frame', seat: SEAT1_ID, input: 5, frame: buttonsFrame(1) },
			);
			expect(h.logs.filter((l) => l.evt === 'prompt-withheld').at(-1)).toMatchObject({ why: 'auto-pass', input: 5 });
			expect(methodsSent(h, SEAT1_ID, before)).not.toContain('setWeaklySelectable');
		});

		it('refreshes at once only for the input whose window was shown: an offer of no input after it waits', () => {
			const h = openedHarness();
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: clear },
				{ t: 'frame', seat: SEAT1_ID, input: 4, frame: offer },
				{ t: 'frame', seat: SEAT1_ID, input: 4, frame: promptFrame(1, MAIN) },
				{ t: 'frame', seat: SEAT1_ID, input: 4, frame: buttonsFrame(1) },
			);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push({ t: 'frame', seat: SEAT1_ID, input: 4, frame: { ...offer, cards: [] } });
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['setWeaklySelectable']);
			// Its own frame: the bridge tags each frame it sends, and this one it tagged with none.
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: { ...offer } });
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['setWeaklySelectable']);
		});

		/*
		 * Monkey run 42354564385 (Warlock Class cast at Main 1): Forge asks the cast's
		 * `getAbilityToPlay` a second time between two inputs, and its payment pushes its offer
		 * before its bar (`InputPayMana.showMessage`). The ask's flush, with nothing held, marked the
		 * payment's input shown, so the offer of a payment the server pays went to the seat at once,
		 * and the seat's click on it was taken by the next priority and refused.
		 */
		it('never reaches the seat for a payment the server pays, though an ask came between the inputs', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			castOwn(h, SEAT1_ID);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: clear },
				{
					t: 'frame',
					seat: SEAT1_ID,
					// Forge's own repeat of the ability just chosen (`castOwn`'s 9001): the server answers it.
					frame: { kind: 'ask', callId: 'between-1', method: 'getAbilityToPlay', hostCard: { kind: 'card', id: OWN_CARD }, abilities: [{ kind: 'spellAbility', id: 9001 }], triggerEvent: null },
				},
			);
			const afterAsk = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: offer },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true, enable2: true }) },
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {U}', OWN_CARD) },
			);
			expect(h.logs.some((l) => l.evt === 'ask-auto-answered' && l.callId === 'between-1')).toBe(true);
			expect(h.logs.some((l) => l.evt === 'auto-paid')).toBe(true);
			expect(methodsSent(h, SEAT1_ID, afterAsk)).not.toContain('setWeaklySelectable');
		});

		it('goes out on the flush when no window follows it', () => {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: clear }, { t: 'frame', seat: SEAT1_ID, frame: offer });
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['clearWeaklySelectable']);
			// The prompt-hold flush.
			vi.advanceTimersByTime(2000);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['clearWeaklySelectable', 'setWeaklySelectable']);
		});

		it('is not re-sent on a reload when the server answered its window', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			priority(h, UPKEEP);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.match.session.resendAfterSnapshot(SEAT1_ID);
			expect(methodsSent(h, SEAT1_ID, before)).not.toContain('setWeaklySelectable');
		});
	});

	it('a window the policy leaves to the seat (own main phase): both frames sent, in order', () => {
		const h = openedHarness();
		const before = envelopesFor(h, SEAT1_ID).length;
		const logsBefore = h.logs.length;
		const message = 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty';
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, message) },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
		);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons']);
		expect(envelopesFor(h, SEAT1_ID).at(-1)?.frame).toEqual(buttonsFrame(1));
		expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'prompt-forwarded')).toEqual([
			{ evt: 'prompt-forwarded', matchId: h.match.id, seat: SEAT1_ID, kind: 'priority', why: 'kept', rule: 'stop-phase' },
		]);
	});

	it('buttons arriving before their prompt (the payment order, left to the seat) are forwarded buttons-then-prompt, same as the pair arrived', () => {
		const h = openedHarness();
		// STRICT_PAYMENT_POLICY-shaped: left to the seat regardless of source
		// count, so the pair is forwarded, never auto-paid — the claim under
		// test is the ORDER, not the decision.
		h.match.session.setStopPolicy(SEAT1_ID, STRICT_PAYMENT_POLICY);
		const before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			// `InputPayMana`'s own documented order: Forge's `Auto` buttons
			// arrive before the message that names the cost — the one
			// buttons-first shape `buttonsCouldBeAnswered` holds for.
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {U}') },
		);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['updateButtons', 'showPromptMessage']);
	});

	/**
	 * The browser applies a window whole: the first half of every pair sent is marked
	 * `pairsWithNext`, its partner is the next frame, and nothing else is marked. Without it a
	 * confirm's Yes/No drew for a frame under the previous input's line.
	 */
	it('a window sent to the seat marks its first half pairsWithNext, in either order, and on the resend after a snapshot', () => {
		const h = openedHarness();
		h.match.session.setStopPolicy(SEAT1_ID, STRICT_PAYMENT_POLICY);
		const marks = (from: number) => envelopesFor(h, SEAT1_ID).slice(from).map((e) => [e.frame.method, e.pairsWithNext ?? null]);
		let before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty') },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
		);
		expect(marks(before)).toEqual([
			['showPromptMessage', true],
			['updateButtons', null],
		]);
		before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {U}') },
		);
		expect(marks(before)).toEqual([
			['updateButtons', true],
			['showPromptMessage', null],
		]);
		// A confirm no decider reads (no `confirmAbility`): its Yes/No, parked, goes out with its question.
		before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Yes', label2: 'No', enable2: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Cancel Search?') },
		);
		expect(marks(before)).toEqual([
			['updateButtons', true],
			['showPromptMessage', null],
		]);
		before = envelopesFor(h, SEAT1_ID).length;
		h.match.session.resendAfterSnapshot(SEAT1_ID);
		expect(marks(before).filter(([method]) => method === 'showPromptMessage' || method === 'updateButtons')).toEqual([
			['showPromptMessage', true],
			['updateButtons', null],
		]);
	});

	/**
	 * A scry 1 (`PlayerControllerHuman.willPutCardOnTop`): Forge lets the seat look at its top card
	 * (`tempShowCard`) one packet before it asks Top or Bottom. Sent as each came, the browser drew that
	 * card on its own library for the render between the two (w70-scry-one, run 41604622647).
	 */
	describe('a look at a library card goes out with the question that shows it', () => {
		const lookAt = (cardId: number, players: number[]) => ({
			kind: 'notify' as const,
			method: 'applyDelta' as const,
			payload: {
				packet: {
					seq: 1,
					checksum: 0,
					checksumProperties: [],
					newObjects: {},
					objectDeltas: {
						[deltaKey(DELTA_TYPE.card, cardId)]: {
							_type: DELTA_TYPE.card,
							_id: cardId,
							PlayerMayLook: players.length === 0 ? null : { t: 'list', v: players.map((v) => ({ t: 'int', v })) },
						},
					},
					events: [],
				},
			},
		});
		const marks = (h: Harness, from: number) => envelopesFor(h, SEAT1_ID).slice(from).map((e) => [e.frame.method, e.pairsWithNext ?? null]);
		const libraryTop = (): number => {
			const last = rawStatesOf(OPENING, SEAT1_ID).at(-1)!;
			const top = (last.get(deltaKey(DELTA_TYPE.player, SEAT1_ID))?.Library as { v: { v: number }[] }).v[0]?.v;
			if (top === undefined) throw new Error('seat 1 holds no library in OPENING');
			return top;
		};

		it('holds the look and the bar until the question, then sends all three chained', () => {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const top = libraryTop();
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: lookAt(top, [SEAT1_ID]) },
				{ t: 'frame', seat: SEAT1_ID, input: 8, frame: buttonsFrame(1, { label1: 'Top', label2: 'Bottom', enable2: true }) },
			);
			expect(marks(h, before)).toEqual([]);
			h.host.push({ t: 'frame', seat: SEAT1_ID, input: 8, frame: promptFrame(1, 'Put it on the top or bottom of your library?', top) });
			expect(marks(h, before)).toEqual([
				['applyDelta', true],
				['updateButtons', true],
				['showPromptMessage', null],
			]);
			expect(envelopesFor(h, SEAT1_ID).slice(before).map((e) => e.cursor.seq)).toEqual([1, 2, 3].map((i) => envelopesFor(h, SEAT1_ID)[before - 1]!.cursor.seq + i));
		});

		/**
		 * Forge's await prompt ("Waiting for Bob...", `AbstractGuiGame.updatePromptForAwait`) runs on its own
		 * timer and can land between the look and the question. It belongs to no input, so it is not the
		 * question that shows the card: released on it, the look went out alone and the browser drew the
		 * card on the library (w70-scry-one, runs 44976076432 and 45459187080, both seq 36-40).
		 */
		it('keeps holding through Forge’s await prompt and its dead bar until the input’s own question', () => {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const top = libraryTop();
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: lookAt(top, [SEAT1_ID]) },
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Waiting for Seat 2...') },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { enable1: false, enable2: false }) },
				{ t: 'frame', seat: SEAT1_ID, input: 8, frame: buttonsFrame(1, { label1: 'Top', label2: 'Bottom', enable2: true }) },
			);
			expect(marks(h, before)).toEqual([]);
			h.host.push({ t: 'frame', seat: SEAT1_ID, input: 8, frame: promptFrame(1, 'Put it on the top or bottom of your library?', top) });
			const sent = envelopesFor(h, SEAT1_ID).slice(before);
			expect(sent.at(0)?.frame.method).toBe('applyDelta');
			expect(sent.at(-1)?.frame).toMatchObject({ method: 'showPromptMessage', card: { id: top } });
			expect(sent.slice(0, -1).every((e) => e.pairsWithNext === true)).toBe(true);
			expect(sent.at(-1)?.pairsWithNext).toBeUndefined();
		});

		it('a look nothing asks about goes out on its own after the hold, and a delta with no look is never held', () => {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const top = libraryTop();
			let before = envelopesFor(h, SEAT1_ID).length;
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: lookAt(top, [SEAT1_ID]) });
			vi.advanceTimersByTime(499);
			expect(marks(h, before)).toEqual([]);
			vi.advanceTimersByTime(1);
			expect(marks(h, before)).toEqual([['applyDelta', null]]);
			before = envelopesFor(h, SEAT1_ID).length;
			// Forge ends its grant, and the seat still knows the card: a look it already had holds nothing.
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: lookAt(top, []) });
			expect(marks(h, before)).toEqual([['applyDelta', null]]);
		});

		it('a snapshot sends what is held first, so its cursor covers its history', () => {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: lookAt(libraryTop(), [SEAT1_ID]) });
			const snap = MatchSnapshotSchema.parse(h.match.session.snapshot(SEAT1_ID));
			expect(marks(h, before)).toEqual([['applyDelta', null]]);
			expect(snap.cursor?.seq).toBe(envelopesFor(h, SEAT1_ID).at(-1)!.cursor.seq);
		});
	});

	it('the safety flush: a half with no partner is forwarded, undecided, after the hold window', () => {
		vi.useFakeTimers();
		const h = openedHarness();
		const before = envelopesFor(h, SEAT1_ID).length;
		const logsBefore = h.logs.length;
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty') });
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
		vi.advanceTimersByTime(1999);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage']);
		expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'prompt-forwarded' && l.why === 'unpaired')).toHaveLength(1);
	});

	it('an ask for the seat flushes a parked half at once, rather than waiting out the hold window', () => {
		const h = openedHarness();
		const before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty') },
			{ t: 'frame', seat: SEAT1_ID, frame: { kind: 'ask', callId: 'ask-1', method: 'showConfirmDialog', message: 'Mulligan?', title: 'Mulligan', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true } },
		);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'showConfirmDialog']);
	});

	/**
	 * `InputPayMana.updateMessage`'s own order — buttons, THEN the actionable
	 * set, THEN the message — means a real payment ALWAYS interleaves a
	 * `setWeaklySelectable` between its two prompt halves (measured against a
	 * real jar, as much as 251ms end to end: `auto.jvm.test.ts`'s own
	 * Bitterblossom case). The first version of this fix flushed on ANY other
	 * frame, which threw the buttons half away unpaired, live, on every
	 * payment — the exact shape worse than the bug this file fixes. State
	 * frames and the actionable-set frames must not flush a parked half.
	 */
	it('setWeaklySelectable and a state frame, interleaved between the two halves, do not flush them — the pair still completes', () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		castOwn(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: { kind: 'notify', method: 'setWeaklySelectable', cards: [{ kind: 'card', id: 1 }] } },
		);
		// The offer is held with the parked half, and does not flush it.
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {U}', OWN_CARD) });
		// The pair completed and the single-source payment was auto-paid: the seat saw none of it.
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
	});

	/**
	 * The narrowing a real jar's own 2s stall demanded: a window no decider
	 * could ever read (no `Priority: `/`Pay Mana Cost: ` text, no
	 * `confirmAbility`) is sent at once, never parked waiting for a partner
	 * that was never going to matter either way — `InputAttack`'s own
	 * per-toggle `updateButtons` refresh is exactly this shape, and holding
	 * it for the full {@link PROMPT_HOLD_FLUSH_MS} is what measured as a 2s
	 * lag on a real jar (a click landing on a stale card).
	 */
	it('a lone showPromptMessage with no answerable shape is forwarded at once, no timer', () => {
		vi.useFakeTimers();
		const h = openedHarness();
		const before = envelopesFor(h, SEAT1_ID).length;
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Select creatures to attack (125) or select another attacker to declare blockers for.') });
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage']);
	});

	it('a lone updateButtons with no answerable shape (label1 neither Auto nor Yes/No) is forwarded at once, no timer', () => {
		vi.useFakeTimers();
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) }); // label1: 'OK' (the default)
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['updateButtons']);
	});

	/**
	 * The design check a withheld window's "nothing sent" has to answer: does
	 * it ever leave an ENABLED bar on the seat's screen that a stray click
	 * could still act on? The one real case is priority ping-ponging back to
	 * a seat that never itself acted — the opponent casts something and Forge
	 * re-opens THIS seat's own priority, now auto-passable, with no click
	 * from this seat in between (so `fromClient`'s own `disableStaleButtons`,
	 * which covers every OTHER case in this file, never ran).
	 */
	it('a live bar left over from a forwarded window is corrected (disabled) before the next window is withheld, never left stale-enabled', () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		// A real, forwarded, UNANSWERED stop: own main phase, bar enabled. No
		// act from this seat follows — the opponent's own move is what moves
		// Forge on, not a click from seat 1.
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty') },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
		);
		expect(h.match.seats[SEAT1_ID]?.wireButtonsLive).toBe(true);
		const before = envelopesFor(h, SEAT1_ID).length;
		// Forge re-opens the SAME seat's priority — idle, outside the stop set —
		// without a single click from seat 1 in between.
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty') },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
		);
		// Not nothing: the stale live bar is corrected, once, disabled — and
		// nothing ever reads as a question (no `showPromptMessage`).
		const sent = envelopesFor(h, SEAT1_ID).slice(before);
		expect(sent.map((e) => e.frame.method)).toEqual(['updateButtons']);
		expect(sent[0]?.frame).toMatchObject({ enable1: false, enable2: false });
		expect(h.match.seats[SEAT1_ID]?.wireButtonsLive).toBe(false);
	});

	/**
	 * A real bug this wave's own e2e proof found: a second `showPromptMessage`
	 * arriving before the FIRST one's `updateButtons` ever paired used to
	 * silently overwrite `pendingPrompt` — the first window's text was never
	 * sent, never logged, just gone. Measured against a real jar: Ponder's
	 * own resolution can open its "Do you want to shuffle…" confirm before
	 * the caster's own "Stack: 1 to Resolve" buttons ever arrive, under FULL
	 * CONTROL (where nothing should ever be withheld) — the caster's own
	 * priority stop vanished outright. A held half is now flushed, unpaired,
	 * the moment a second half of the SAME kind would otherwise replace it —
	 * forwarded exactly as it would have gone out before this wave, never
	 * silently discarded.
	 */
	it('a second showPromptMessage arriving before the first ever paired flushes the first, unpaired, rather than discarding it', () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: 1 to Resolve') },
			// The SAME seat's buttons for THIS window never arrive — Forge moves
			// straight to a second, unrelated prompt instead (full control: the
			// first prompt's own buttons would never have been auto-answered
			// away, so it must have genuinely not come yet). "Do you want to
			// shuffle the library?" has no shape any decider reads (no
			// `confirmAbility`, no `Priority: `/`Pay Mana Cost: ` text), so it
			// is sent at once — the narrowed hold (§S's own follow-up) never
			// touches it either.
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Do you want to shuffle the library?') },
		);
		const sent = envelopesFor(h, SEAT1_ID).slice(before);
		// The FIRST prompt text is still there — not overwritten into oblivion —
		// followed by the second, unrelated prompt, sent immediately.
		expect(sent.map((e) => e.frame.method)).toEqual(['showPromptMessage', 'showPromptMessage']);
		expect((sent[0]?.frame as { message?: string }).message).toContain('Stack: 1 to Resolve');
		expect((sent[1]?.frame as { message?: string }).message).toBe('Do you want to shuffle the library?');
	});

	it('a second answerable prompt arriving before the first paired flushes the first as forwarded, then holds the second', () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		const logsBefore = h.logs.length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: 1 to Resolve') },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty') },
		);
		const sent = envelopesFor(h, SEAT1_ID).slice(before);
		expect(sent.map((e) => e.frame.method)).toEqual(['showPromptMessage']);
		expect((sent[0]?.frame as { message?: string }).message).toContain('Stack: 1 to Resolve');
		expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'prompt-forwarded' && l.why === 'unpaired')).toHaveLength(1);
		// The second is the one now waiting for its buttons; they complete it.
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) });
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'showPromptMessage', 'updateButtons']);
	});

	it("a payment's leftover Auto bar never pairs with the priority window after it: that window is still decided", () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		const logsBefore = h.logs.length;
		h.host.push(
			// `InputPayMana`'s refresh after a payment completes: a bar, no prompt.
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: false, enable2: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty') },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }) },
		);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
		expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'prompt-withheld')).toEqual([
			{ evt: 'prompt-withheld', matchId: h.match.id, seat: SEAT1_ID, kind: 'priority', why: 'auto-pass' },
		]);
	});

	it("a confirm's Yes/No bar arriving while a priority prompt is held is never read as that prompt's bar", () => {
		const h = openedHarness();
		closeDanglingBar(h, SEAT1_ID);
		const before = envelopesFor(h, SEAT1_ID).length;
		const actsBefore = h.host.commands.filter((c) => c.t === 'act').length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty') },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Yes', label2: 'No', enable1: true, enable2: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, "Use Mirri's Guile's ability?") },
		);
		// No press reached Forge: an auto-pass here would have answered the confirm Yes.
		expect(h.host.commands.filter((c) => c.t === 'act').length).toBe(actsBefore);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons', 'showPromptMessage']);
		expect(envelopesFor(h, SEAT1_ID).at(-2)?.frame).toMatchObject({ label1: 'Yes', enable1: true });
	});

	it('a newer Auto bar replaces a held one: a payment left to the seat goes out with its latest bar only', () => {
		const h = openedHarness();
		h.match.session.setStopPolicy(SEAT1_ID, STRICT_PAYMENT_POLICY);
		const before = envelopesFor(h, SEAT1_ID).length;
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: false, enable2: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', enable1: true, enable2: true }) },
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Pay Mana Cost: {U}') },
		);
		const sent = envelopesFor(h, SEAT1_ID).slice(before);
		expect(sent.map((e) => e.frame.method)).toEqual(['updateButtons', 'showPromptMessage']);
		expect(sent[0]?.frame).toMatchObject({ label1: 'Auto', enable1: true });
	});

	it("InputAttack's per-click button refreshes are sent the moment they arrive, never held", () => {
		vi.useFakeTimers();
		const h = openedHarness();
		// Both players at the table, as in a real attack: a match nobody is at keeps its own rejoin timer.
		h.match.seatConnected(0);
		h.match.seatConnected(1);
		const before = envelopesFor(h, SEAT1_ID).length;
		const attack = (label2: string) => buttonsFrame(1, { label1: 'OK', label2, enable1: true, enable2: true });
		h.host.push(
			{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Select creatures to attack Seat 1 or select another attacker to declare blockers for.') },
			{ t: 'frame', seat: SEAT1_ID, frame: attack('Alpha Strike') },
		);
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons']);
		// One refresh per toggled attacker, no new prompt with any of them.
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: attack('Call Back') });
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons', 'updateButtons']);
		h.host.push({ t: 'frame', seat: SEAT1_ID, frame: attack('Alpha Strike') });
		expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons', 'updateButtons', 'updateButtons']);
		// The one timer this leaves is the roster's own grace on the wait that appeared (the other
		// seat's "Waiting for …", `checkWaitingOn`) — not a held frame: every frame above was sent at once.
		vi.advanceTimersByTime(150);
		expect(vi.getTimerCount()).toBe(0);
	});

	/*
	 * `turnFrame` is Forge's own Game-object `Turn`, off a delta — never off
	 * this seat's own prompt text, which `auto.ts`'s `TURN_OWNER` reads for a
	 * different fact and only when this seat IS the one prompted.
	 */
	describe('a stop at a phase: held once, at the next occurrence, on either turn', () => {
		function gameFrame(turn: number, phase: string) {
			return {
				kind: 'notify' as const,
				method: 'applyDelta' as const,
				payload: {
					packet: {
						seq: 1,
						checksum: 0,
						checksumProperties: [],
						newObjects: {},
						objectDeltas: {
							[String(deltaKeyOf(DELTA_TYPE.game, 1))]: {
								_type: DELTA_TYPE.game,
								_id: 1,
								Turn: { t: 'int', v: turn },
								Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: phase },
							},
						},
						events: [],
					},
				},
			};
		}
		const actsSent = (h: Harness) => h.host.commands.filter((c) => c.t === 'act').length;
		/** Seat 2's priority window in `phase` on `turn`, whoever's turn it is. */
		function windowAt(h: Harness, turn: number, owner: 'Seat 1' | 'Seat 2', label: string, phase: string) {
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: gameFrame(turn, phase) },
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, `Priority: Seat 2\nTurn: ${turn} (${owner})\nPhase: ${label}\nStack: Empty`) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label2: 'End Turn', enable2: true }) },
			);
		}
		const stopLogs = (h: Harness) => h.logs.filter((l) => typeof l.evt === 'string' && ['stop-set', 'stop-fired', 'stop-cleared'].includes(l.evt));

		it("keeps the seat's own end step the default passes, once, and tells the seat it is spent", () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(5, 'MAIN1') });
			expect(h.match.session.setPhaseStop(SEAT1_ID, 'END_OF_TURN')).toEqual({ ok: true });
			expect(h.match.session.phaseStop(SEAT1_ID)).toBe('END_OF_TURN');

			const acts = actsSent(h);
			windowAt(h, 5, 'Seat 2', 'End step', 'END_OF_TURN');
			expect(actsSent(h), 'kept').toBe(acts);
			expect(h.match.session.phaseStop(SEAT1_ID)).toBeNull();
			// A second window in the same end step — after a spell resolved — is kept as well.
			windowAt(h, 5, 'Seat 2', 'End step', 'END_OF_TURN');
			expect(actsSent(h), 'still held').toBe(acts);
			// The next own end step is the default's again.
			windowAt(h, 7, 'Seat 2', 'End step', 'END_OF_TURN');
			expect(actsSent(h), 'spent: passed').toBe(acts + 1);

			expect(h.stops).toEqual([
				{ seat: SEAT1_ID, phase: 'END_OF_TURN' },
				{ seat: SEAT1_ID, phase: null },
			]);
			expect(stopLogs(h).map((l) => [l.evt, l.phase, l.turn])).toEqual([
				['stop-set', 'END_OF_TURN', 5],
				['stop-fired', 'END_OF_TURN', 5],
			]);
		});

		it("set in the phase itself, it is for that phase's next occurrence — the other seat's turn", () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(5, 'UPKEEP') });
			h.match.session.setPhaseStop(SEAT1_ID, 'UPKEEP');
			const acts = actsSent(h);
			windowAt(h, 5, 'Seat 2', 'Upkeep step', 'UPKEEP');
			expect(actsSent(h), 'this upkeep is passed').toBe(acts + 1);
			windowAt(h, 6, 'Seat 1', 'Upkeep step', 'UPKEEP');
			expect(actsSent(h), "the other seat's upkeep is held").toBe(acts + 1);
			expect(stopLogs(h).map((l) => [l.evt, l.phase, l.myTurn])).toEqual([
				['stop-set', 'UPKEEP', undefined],
				['stop-fired', 'UPKEEP', false],
			]);
		});

		it("the Combat stop on the other seat's turn holds Declare attackers, not Beginning of combat", () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(6, 'MAIN1') });
			h.match.session.setPhaseStop(SEAT1_ID, 'COMBAT');
			const acts = actsSent(h);
			windowAt(h, 6, 'Seat 1', 'Beginning of Combat Step', 'COMBAT_BEGIN');
			expect(actsSent(h), 'no attackers yet: passed').toBe(acts + 1);
			windowAt(h, 6, 'Seat 1', 'Declare Attackers Step', 'COMBAT_DECLARE_ATTACKERS');
			expect(actsSent(h), 'attackers declared: held').toBe(acts + 1);
			expect(h.match.session.phaseStop(SEAT1_ID)).toBeNull();
			expect(stopLogs(h).map((l) => [l.evt, l.phase, l.at, l.myTurn])).toEqual([
				['stop-set', 'COMBAT', undefined, undefined],
				['stop-fired', 'COMBAT', 'COMBAT_DECLARE_ATTACKERS', false],
			]);
		});

		it('the Combat stop on the seat’s own turn holds Beginning of combat', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(5, 'MAIN1') });
			h.match.session.setPhaseStop(SEAT1_ID, 'COMBAT');
			const acts = actsSent(h);
			windowAt(h, 5, 'Seat 2', 'Beginning of Combat Step', 'COMBAT_BEGIN');
			expect(actsSent(h), 'held').toBe(acts);
			expect(stopLogs(h).map((l) => [l.evt, l.at, l.myTurn])).toEqual([
				['stop-set', undefined, undefined],
				['stop-fired', 'COMBAT_BEGIN', true],
			]);
		});

		it('nobody attacks: the Combat stop is spent with that combat, not carried to a later one', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(6, 'MAIN1') });
			h.match.session.setPhaseStop(SEAT1_ID, 'COMBAT');
			const acts = actsSent(h);
			windowAt(h, 6, 'Seat 1', 'Beginning of Combat Step', 'COMBAT_BEGIN');
			// Forge gives no Declare attackers window without attackers; End of combat is the next.
			windowAt(h, 6, 'Seat 1', 'End of Combat Step', 'COMBAT_END');
			expect(actsSent(h), 'both passed').toBe(acts + 2);
			expect(h.match.session.phaseStop(SEAT1_ID)).toBeNull();
			windowAt(h, 7, 'Seat 2', 'Beginning of Combat Step', 'COMBAT_BEGIN');
			expect(actsSent(h), 'its own next combat is the default’s again').toBe(acts + 3);
			expect(h.stops.map((c) => c.phase)).toEqual(['COMBAT', null]);
			expect(stopLogs(h).map((l) => [l.evt, l.why, l.at])).toEqual([
				['stop-set', undefined, undefined],
				['stop-cleared', 'missed', 'COMBAT_END'],
			]);
		});

		it('set during combat, the Combat stop is for the next combat', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(6, 'COMBAT_BEGIN') });
			h.match.session.setPhaseStop(SEAT1_ID, 'COMBAT');
			const acts = actsSent(h);
			// Nobody attacks in this combat, so its Declare Attackers holds nobody for a play.
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: { kind: 'notify', method: 'setWeaklySelectable', cards: [], manaOnly: [], phaseRestricted: [], attackers: 0 } });
			windowAt(h, 6, 'Seat 1', 'Declare Attackers Step', 'COMBAT_DECLARE_ATTACKERS');
			windowAt(h, 6, 'Seat 1', 'End of Combat Step', 'COMBAT_END');
			expect(actsSent(h), 'this combat is passed').toBe(acts + 2);
			expect(h.match.session.phaseStop(SEAT1_ID)).toBe('COMBAT');
			windowAt(h, 7, 'Seat 2', 'Beginning of Combat Step', 'COMBAT_BEGIN');
			expect(actsSent(h), 'the next combat is held').toBe(acts + 2);
		});

		it('cleared before it fires, the phase is passed as ever', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(5, 'MAIN1') });
			h.match.session.setPhaseStop(SEAT1_ID, 'END_OF_TURN');
			h.match.session.setPhaseStop(SEAT1_ID, null);
			const acts = actsSent(h);
			windowAt(h, 5, 'Seat 2', 'End step', 'END_OF_TURN');
			expect(actsSent(h)).toBe(acts + 1);
			expect(stopLogs(h).map((l) => [l.evt, l.phase, l.why])).toEqual([
				['stop-set', 'END_OF_TURN', undefined],
				['stop-cleared', 'END_OF_TURN', 'player'],
			]);
			expect(h.stops.map((c) => c.phase)).toEqual(['END_OF_TURN', null]);
		});

		it("outranks the seat's own Auto Yield, and touches only its own seat", () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: gameFrame(6, 'MAIN1') });
			h.match.session.setAutoYield(SEAT1_ID, true);
			h.match.session.setPhaseStop(SEAT1_ID, 'END_OF_TURN');
			expect(h.match.session.phaseStop(0)).toBeNull();
			const acts = actsSent(h);
			windowAt(h, 6, 'Seat 1', 'End step', 'END_OF_TURN');
			expect(actsSent(h)).toBe(acts);
		});
	});

	describe('the auto-yield override, read ahead of autoPassReason', () => {
		function turnFrame(turn: number) {
			return {
				kind: 'notify' as const,
				method: 'applyDelta' as const,
				payload: {
					packet: {
						seq: 1,
						checksum: 0,
						checksumProperties: [],
						// No `newObjects` entry: OPENING already created the Game object, and
						// a replace there would clear every OTHER fact it carries.
						newObjects: {},
						objectDeltas: { [String(deltaKeyOf(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, Turn: { t: 'int', v: turn } } },
						events: [],
					},
				},
			};
		}
		const actsSent = (h: Harness) => h.host.commands.filter((c) => c.t === 'act').length;
		// Priority is "Seat 2" (this seat's own) while the TURN OWNER is "Seat
		// 1" — not this seat's turn — with one item already on the stack.
		const theirTurnResponseWindow = 'Priority: Seat 2\nTurn: 5 (Seat 1)\nPhase: Main phase, precombat\nStack: 1 card';

		it('passes a priority window on the OTHER seat’s turn, a stack with their spell on it included, and the log names why', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
			expect(h.match.session.setAutoYield(SEAT1_ID, true)).toEqual({ ok: true });
			const before = envelopesFor(h, SEAT1_ID).length;
			const logsBefore = h.logs.length;
			const actsBefore = actsSent(h);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
			expect(actsSent(h)).toBe(actsBefore + 1);
			expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'auto-passed')).toEqual([
				{ evt: 'auto-passed', matchId: h.match.id, seat: SEAT1_ID, phase: 'Main phase, precombat', rule: 'auto-yield', why: 'auto-yield' },
			]);
		});

		/*
		 * thyeggman, 2026-11-29: "When I float mana on an opponent's turn I'm not warned when I'll lose it."
		 * A pass that ends the step with mana the step's end would take is the seat's to make, through the
		 * ask: the yield passes everything else on their turn, never that.
		 */
		it('keeps the other seat’s empty-stack window while mana would be lost, and passes it once nothing would', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
			expect(h.match.session.setAutoYield(SEAT1_ID, true)).toEqual({ ok: true });
			const theirEmptyStack = 'Priority: Seat 2\nTurn: 5 (Seat 1)\nPhase: End step\nStack: Empty';
			const actsBefore = actsSent(h);
			const logsBefore = h.logs.length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirEmptyStack) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label2: 'Undo (1)', enable2: true, manaLost: 1 }) },
			);
			expect(actsSent(h), 'the floating mana holds the pass').toBe(actsBefore);
			expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'auto-passed')).toEqual([]);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirEmptyStack) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label2: 'End Turn', enable2: true }) },
			);
			expect(actsSent(h), 'nothing would be lost: the yield passes').toBe(actsBefore + 1);
		});

		describe('a card click made on a window the server has since passed (#40)', () => {
			// The window passed under the click: turn 5, Main 1, one item on the stack.
			const sameGame = 'Priority: Seat 2\nTurn: 5 (Seat 1)\nPhase: Main phase, precombat\nStack: Empty';
			const offer = (ids: number[]) => ({ kind: 'notify' as const, method: 'setWeaklySelectable' as const, cards: ids.map((id) => ({ kind: 'card' as const, id })) });
			const click = (id: number) => ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id }, otherCardViewsToSelect: [], triggerEvent: null });
			const cardActs = (h: Harness) => h.host.commands.flatMap((c) => (c.t === 'act' && c.frame.method === 'selectCard' ? [c.frame.card.id] : []));
			const stale = (h: Harness) => h.logs.filter((l) => l.evt === 'click-stale').map((l) => l.why);
			/** Seat 1's window passed by the server (auto-yield) while its click on card 40 was on the way. */
			function heldOverAPass(): Harness {
				vi.useFakeTimers();
				const h = openedHarness();
				closeDanglingBar(h, SEAT1_ID);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
				h.match.session.setAutoYield(SEAT1_ID, true);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow) }, { t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) });
				expect(h.logs.filter((l) => l.evt === 'auto-passed')).toHaveLength(1);
				expect(h.match.session.fromClient(SEAT1_ID, click(40))).toEqual({ ok: true });
				expect(cardActs(h), 'held, not handed to whatever input Forge shows next').toEqual([]);
				expect(h.logs.find((l) => l.evt === 'click-held')).toMatchObject({ seat: SEAT1_ID, card: 40 });
				h.match.session.setAutoYield(SEAT1_ID, false);
				h.match.session.setFullControl(SEAT1_ID, true);
				return h;
			}
			const show = (h: Harness, message: string, offered: number[]) =>
				h.host.push(
					{ t: 'frame', seat: SEAT1_ID, frame: offer(offered) },
					{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, message) },
					{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }) },
				);

			it('the very next window: same turn and phase, the passed item gone, the card offered: the click goes to Forge', () => {
				const h = heldOverAPass();
				show(h, sameGame, [40, 41]);
				expect(cardActs(h)).toEqual([40]);
				expect(h.logs.find((l) => l.evt === 'click-released')).toMatchObject({ seat: SEAT1_ID, card: 40, kind: 'priority' });
			});

			it('the card is no longer offered: dropped (not-offered), and a click on the window shown goes straight through', () => {
				const h = heldOverAPass();
				show(h, sameGame, [41]);
				expect(cardActs(h)).toEqual([]);
				expect(stale(h)).toEqual(['not-offered']);
				expect(h.match.session.fromClient(SEAT1_ID, click(41))).toEqual({ ok: true });
				expect(cardActs(h)).toEqual([41]);
			});

			it('the turn moved on: dropped (game-moved)', () => {
				const h = heldOverAPass();
				show(h, 'Priority: Seat 2\nTurn: 6 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty', [40]);
				expect(cardActs(h)).toEqual([]);
				expect(stale(h)).toEqual(['game-moved']);
			});

			it('the stack did not shrink by the passed item: dropped (game-moved)', () => {
				const h = heldOverAPass();
				show(h, 'Priority: Seat 2\nTurn: 5 (Seat 1)\nPhase: Main phase, precombat\nStack: 2 to Resolve.', [40]);
				expect(cardActs(h)).toEqual([]);
				expect(stale(h)).toEqual(['game-moved']);
			});

			it('the next window comes later than ANSWER_SILENCE_MS after the click: dropped (too-late)', () => {
				const h = heldOverAPass();
				vi.advanceTimersByTime(ANSWER_SILENCE_MS + 1);
				show(h, sameGame, [40]);
				expect(cardActs(h)).toEqual([]);
				expect(stale(h)).toEqual(['too-late']);
			});

			it('another window is passed before the seat sees one: dropped (passed-again)', () => {
				const h = heldOverAPass();
				h.match.session.setFullControl(SEAT1_ID, false);
				h.match.session.setAutoYield(SEAT1_ID, true);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow.replace('1 card', 'Empty')) }, { t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) });
				expect(stale(h)).toEqual(['passed-again']);
				expect(cardActs(h)).toEqual([]);
			});

			it('Forge asks the seat a question first: dropped (not-priority)', () => {
				const h = heldOverAPass();
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: { kind: 'ask', callId: 's1-40', method: 'showConfirmDialog', message: 'Pay the kicker?', title: 'Kicker', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true } });
				show(h, sameGame, [40]);
				expect(cardActs(h)).toEqual([]);
				expect(stale(h)).toEqual(['not-priority']);
			});

			it('the next window is not a priority window: dropped (not-priority)', () => {
				const h = heldOverAPass();
				show(h, 'Select a card to discard', [40]);
				expect(cardActs(h)).toEqual([]);
				expect(stale(h)).toEqual(['not-priority']);
			});
		});

		it('pressed while a window is already open: that window is passed at once, not on the next one', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
			// The window is open and LIVE on the seat's own wire before the toggle comes on.
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);
			const before = envelopesFor(h, SEAT1_ID).length;
			expect(methodsSent(h, SEAT1_ID, before - 2)).toEqual(['showPromptMessage', 'updateButtons']);
			const logsBefore = h.logs.length;
			const actsBefore = actsSent(h);
			expect(h.match.session.setAutoYield(SEAT1_ID, true)).toEqual({ ok: true });
			expect(actsSent(h)).toBe(actsBefore + 1);
			expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'auto-passed')).toEqual([
				{ evt: 'auto-passed', matchId: h.match.id, seat: SEAT1_ID, phase: 'Main phase, precombat', rule: 'auto-yield', why: 'auto-yield' },
			]);
			// And the already-live bar is corrected, the same disabled correction a window answered inside `decideWindow` gets.
			const sent = envelopesFor(h, SEAT1_ID).slice(before);
			expect(sent.map((e) => e.frame.method)).toEqual(['updateButtons']);
			expect(sent[0]?.frame).toMatchObject({ enable1: false, enable2: false });
		});

		it('a turn change expires it with nothing run to clear it — the SAME window, one turn later, is kept', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
			h.match.session.setAutoYield(SEAT1_ID, true);
			// The turn moves on before this window arrives — nothing here ran to
			// notice it; `maybeAutoPass`'s own compare is what expires it.
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(6) });
			const before = envelopesFor(h, SEAT1_ID).length;
			const actsBefore = actsSent(h);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow.replace('Turn: 5', 'Turn: 6')) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);
			expect(actsSent(h)).toBe(actsBefore); // not auto-passed: it is kept, and asks
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons']);
		});

		it('Cancel Yield (on: false) is read at once, same turn, with no new window needed', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
			h.match.session.setAutoYield(SEAT1_ID, true);
			h.match.session.setAutoYield(SEAT1_ID, false);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons']);
		});

		it('outranks full control: a window already held over their spell is passed when it is pressed, and so is the next one', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
			h.match.session.setFullControl(SEAT1_ID, true);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);
			const actsBefore = actsSent(h);
			const logsBefore = h.logs.length;
			h.match.session.setAutoYield(SEAT1_ID, true);
			expect(actsSent(h)).toBe(actsBefore + 1);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual([]);
			expect(actsSent(h)).toBe(actsBefore + 2);
			expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'auto-passed').map((l) => l.why)).toEqual(['auto-yield', 'auto-yield']);
		});

		describe('a notice — one live button, nothing to pick — is passed through too (the operator, 2026-11-17)', () => {
			/** Turn 5, its active player `active` (seat 1 is player 1; the other seat is player 0), and its step when given. */
			function activeFrame(turn: number, active: number, phase?: string) {
				const frame = turnFrame(turn);
				const key = String(deltaKeyOf(DELTA_TYPE.game, 1));
				const delta = { ...frame.payload.packet.objectDeltas[key]!, PlayerTurn: { t: 'int', v: active }, ...(phase === undefined ? {} : { Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: phase } }) };
				return { ...frame, payload: { packet: { ...frame.payload.packet, objectDeltas: { [key]: delta } } } };
			}
			// A notice on the other player's turn (a resolving effect's word to the seat): OK live, Cancel dead, nothing to pick.
			const notice = 'Seat 1 looks at the top card of your library.';
			const noticeWindow = (h: Harness, message = notice) =>
				h.host.push(
					{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, message) },
					{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'Cancel', enable1: true, enable2: false }) },
				);
			const okPresses = (h: Harness) => h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'selectButtonOk').length;
			const notices = (h: Harness) => h.logs.filter((l) => l.evt === 'auto-passed' && l.phase === 'notice').map((l) => l.message);

			it('Auto Yield pressed on an open notice presses its OK, and the log names the notice', () => {
				const h = openedHarness();
				closeDanglingBar(h, SEAT1_ID);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: activeFrame(5, 0) });
				const before = envelopesFor(h, SEAT1_ID).length;
				const presses = okPresses(h);
				noticeWindow(h);
				expect(methodsSent(h, SEAT1_ID, before), 'without the yield the window is the seat’s').toEqual(['showPromptMessage', 'updateButtons']);
				expect(okPresses(h)).toBe(presses);
				const logsBefore = h.logs.length;
				h.match.session.setAutoYield(SEAT1_ID, true);
				expect(okPresses(h), 'answered at once').toBe(presses + 1);
				expect(h.logs.slice(logsBefore).filter((l) => l.evt === 'auto-passed')).toEqual([
					{ evt: 'auto-passed', matchId: h.match.id, seat: SEAT1_ID, phase: 'notice', rule: 'auto-yield', why: 'auto-yield', message: notice },
				]);
			});

			it('with the yield already on, a later notice is answered before its live OK reaches the seat', () => {
				const h = openedHarness();
				closeDanglingBar(h, SEAT1_ID);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: activeFrame(5, 0) });
				h.match.session.setAutoYield(SEAT1_ID, true);
				const before = envelopesFor(h, SEAT1_ID).length;
				const presses = okPresses(h);
				noticeWindow(h);
				// A prompt of no window shape goes out as it comes (`holdPromptWindow`); its bar is the decision.
				expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage']);
				expect(okPresses(h)).toBe(presses + 1);
			});

			it('in the order Forge can send them — a notice’s bar BEFORE its prompt — the notice is answered as its prompt lands, and the bar left on the seat is dead', () => {
				// Run 44156821118 (a block window, under the ruling before 2026-11-29): "Waiting for A..." with a dead bar, then the live bar, then its prompt.
				const h = openedHarness();
				closeDanglingBar(h, SEAT1_ID);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: activeFrame(5, 0) });
				h.match.session.setAutoYield(SEAT1_ID, true);
				h.host.push(
					{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(0, 'Waiting for Seat 1...') },
					{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { enable1: false, enable2: false }) },
				);
				const before = envelopesFor(h, SEAT1_ID).length;
				const presses = okPresses(h);
				h.host.push(
					{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'Cancel', enable1: true, enable2: false }) },
					{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, notice) },
				);
				expect(okPresses(h), 'the notice answered for the seat').toBe(presses + 1);
				const bars = envelopesFor(h, SEAT1_ID)
					.slice(before)
					.flatMap((e) => (e.frame.method === 'updateButtons' ? [e.frame.enable1 || e.frame.enable2] : []));
				expect(bars.at(-1), `the last bar the seat holds is dead: ${JSON.stringify(bars)}`).toBe(false);
				expect(notices(h)).toEqual([notice]);
			});

			it('the wait Forge shows after a notice’s OK is not a notice: its prompt comes before its dead bar, beside the notice’s live one', () => {
				// Run 45174848553, reproduced against real Forge on a block window: "Waiting for A..." (no input)
				// arrived while the bar on record was still the window's (input 11, OK live), and the yield pressed OK on it.
				const h = openedHarness();
				closeDanglingBar(h, SEAT1_ID);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: activeFrame(5, 0) });
				h.host.push(
					{ t: 'frame', seat: SEAT1_ID, input: 11, frame: buttonsFrame(1, { label1: 'OK', label2: 'Cancel', enable1: true, enable2: false }) },
					{ t: 'frame', seat: SEAT1_ID, input: 11, frame: promptFrame(1, notice) },
				);
				const presses = okPresses(h);
				h.match.session.setAutoYield(SEAT1_ID, true);
				expect(okPresses(h), 'the notice answered').toBe(presses + 1);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Waiting for Seat 0...') });
				expect(okPresses(h), 'no press on the wait').toBe(presses + 1);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { enable1: false, enable2: false }) });
				expect(okPresses(h)).toBe(presses + 1);
				expect(h.logs.filter((l) => l.evt === 'auto-passed' && l.phase === 'notice').map((l) => l.input)).toEqual([11]);
			});

			it('not a notice, or not theirs to yield: a Yes/No, a pick, the seat’s own turn, and no yield at all are all asked', () => {
				const asked = (setup: (h: Harness) => void, push: (h: Harness) => void, yieldOn = true) => {
					const h = openedHarness();
					closeDanglingBar(h, SEAT1_ID);
					setup(h);
					if (yieldOn) h.match.session.setAutoYield(SEAT1_ID, true);
					const presses = okPresses(h);
					push(h);
					return okPresses(h) === presses;
				};
				const theirs = (h: Harness) => h.host.push({ t: 'frame', seat: SEAT1_ID, frame: activeFrame(5, 0) });
				const yesNo = (h: Harness) =>
					h.host.push(
						{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Do you want to pay {1}?') },
						{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Yes', label2: 'No', enable1: true, enable2: true }) },
					);
				const pick = (h: Harness) =>
					h.host.push(
						{ t: 'frame', seat: SEAT1_ID, frame: { kind: 'notify', method: 'setSelectables', cards: [{ kind: 'card', id: 77 }], min: 0, max: 1 } },
						{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Choose up to one card to return') },
						{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { enable1: true, enable2: false }) },
					);
				expect(asked(theirs, yesNo), 'a Yes/No').toBe(true);
				expect(asked(theirs, pick), 'a pick').toBe(true);
				expect(asked((h) => h.host.push({ t: 'frame', seat: SEAT1_ID, frame: activeFrame(5, 1) }), noticeWindow), 'the seat’s own turn').toBe(true);
				expect(asked(theirs, noticeWindow, false), 'no yield').toBe(true);
			});

			// The operator, 2026-11-29: auto-yield never passes declare blockers. Forge's block window
			// (`InputBlock.showMessage`: OK live, done blocking; Cancel dead) has a notice's shape, and its
			// OK declares no blocks; the step is the projector's phase.
			it('the Declare Blockers window is never a notice: neither a yield already on nor one pressed on it presses its OK', () => {
				const blocks = 'Select another attacker to declare blockers for.';
				for (const when of ['yield on first', 'pressed on the open window'] as const) {
					const h = openedHarness();
					closeDanglingBar(h, SEAT1_ID);
					h.host.push({ t: 'frame', seat: SEAT1_ID, frame: activeFrame(5, 0, 'COMBAT_DECLARE_BLOCKERS') });
					if (when === 'yield on first') h.match.session.setAutoYield(SEAT1_ID, true);
					const before = envelopesFor(h, SEAT1_ID).length;
					const presses = okPresses(h);
					noticeWindow(h, blocks);
					if (when === 'pressed on the open window') h.match.session.setAutoYield(SEAT1_ID, true);
					expect(okPresses(h), `${when}: the blocks are the seat's to declare`).toBe(presses);
					expect(notices(h), when).toEqual([]);
					expect(methodsSent(h, SEAT1_ID, before), `${when}: the window reaches the seat`).toEqual(['showPromptMessage', 'updateButtons']);
				}
			});
		});

		it('under full control, a window on the seat’s own turn is still asked with auto-yield on', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: turnFrame(5) });
			h.match.session.setFullControl(SEAT1_ID, true);
			h.match.session.setAutoYield(SEAT1_ID, true);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, theirTurnResponseWindow.replace('Turn: 5 (Seat 1)', 'Turn: 5 (Seat 2)')) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1) },
			);
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['showPromptMessage', 'updateButtons']);
		});
	});

	describe('a sacrifice with one legal way to make it (Tinker with only a Bauble, an edict with one creature)', () => {
		const ref = (id: number) => ({ kind: 'card' as const, id });
		const set = (ids: number[], n: number) => ({ kind: 'notify' as const, method: 'setSelectables' as const, cards: ids.map(ref), min: n, max: n });
		const prompt = (ids: number[] | null, n: number) => ({
			...promptFrame(1, 'Tinker - Search your library for an artifact card.\nSelect artifact to sacrifice (1 left)'),
			selection: { targets: false, ...(ids === null ? {} : { sacrifice: { cards: ids.map(ref), min: n, max: n } }) },
		});
		const bar = buttonsFrame(1, { label1: 'OK', label2: 'Cancel', enable1: false, enable2: true });
		const pick = (h: Harness, offered: number[], n: number, named: number[] | null = offered) =>
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: set(offered, n) },
				{ t: 'frame', seat: SEAT1_ID, frame: prompt(named, n) },
				{ t: 'frame', seat: SEAT1_ID, frame: bar },
			);
		const selects = (h: Harness) => h.host.commands.flatMap((c) => (c.t === 'act' && c.frame.method === 'selectCard' ? [c.frame] : []));
		const liveBars = (h: Harness, from: number) =>
			envelopesFor(h, SEAT1_ID)
				.slice(from)
				.filter((e) => e.frame.method === 'updateButtons' && (e.frame.enable1 || e.frame.enable2));

		it('the one artifact is sacrificed for the seat: the set, the question and its bar never reach it, and the log says why', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			pick(h, [77], 1);
			expect(selects(h)).toEqual([{ kind: 'act', method: 'selectCard', card: ref(77), otherCardViewsToSelect: [], triggerEvent: null }]);
			const sent = methodsSent(h, SEAT1_ID, before);
			expect(sent).not.toContain('setSelectables');
			expect(sent).not.toContain('showPromptMessage');
			expect(liveBars(h, before), 'no live bar for the answered pick').toEqual([]);
			expect(h.logs).toContainEqual(expect.objectContaining({ evt: 'auto-picked', seat: SEAT1_ID, why: 'the only legal sacrifice', cards: [{ id: 77, name: null }] }));
		});

		it('two to sacrifice of exactly two: both are taken in one pick', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			pick(h, [77, 78], 2);
			expect(selects(h)).toEqual([{ kind: 'act', method: 'selectCard', card: ref(77), otherCardViewsToSelect: [ref(78)], triggerEvent: null }]);
		});

		it('one to sacrifice of two: the seat picks, and sees the set before its question', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			pick(h, [77, 78], 1);
			expect(selects(h)).toEqual([]);
			expect(methodsSent(h, SEAT1_ID, before).filter((m) => m !== 'updateButtons')).toEqual(['setSelectables', 'showPromptMessage']);
		});

		it('a set with a choice in it is never held: it reaches the seat before its question does', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: set([77, 78], 1) });
			expect(methodsSent(h, SEAT1_ID, before)).toEqual(['setSelectables']);
		});

		it('a pick of up to one (improvise with one artifact) is never held and never taken', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: { ...set([77], 1), min: 0, players: [] } },
				{ t: 'frame', seat: SEAT1_ID, frame: { ...promptFrame(1, 'Choose artifacts to tap for Improvise'), selection: { targets: false } } },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'Cancel', enable1: true, enable2: true }) },
			);
			expect(selects(h)).toEqual([]);
			expect(methodsSent(h, SEAT1_ID, before).filter((m) => m !== 'updateButtons')).toEqual(['setSelectables', 'showPromptMessage']);
		});

		it('a one-card pick that is not a sacrifice (a target, a discard) is still asked', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			pick(h, [77], 1, null);
			expect(selects(h)).toEqual([]);
			expect(methodsSent(h, SEAT1_ID, before).filter((m) => m !== 'updateButtons')).toEqual(['setSelectables', 'showPromptMessage']);
		});

		it('a held set whose prompt does not confirm it goes out after all, ahead of its question', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: set([77], 1) },
				{ t: 'frame', seat: SEAT1_ID, frame: prompt(null, 1) },
				{ t: 'frame', seat: SEAT1_ID, frame: bar },
			);
			expect(selects(h)).toEqual([]);
			expect(methodsSent(h, SEAT1_ID, before).filter((m) => m !== 'updateButtons')).toEqual(['setSelectables', 'showPromptMessage']);
			expect(liveBars(h, before)).toHaveLength(1);
		});

		it('full control takes it too: a pick with one answer is not a choice', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.match.session.setFullControl(SEAT1_ID, true);
			pick(h, [77], 1);
			expect(selects(h)).toHaveLength(1);
		});

		it('only the pick\'s own bar is swallowed: the next window\'s bar reaches the seat', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			pick(h, [77], 1);
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: { kind: 'notify', method: 'clearSelectables' } },
				{ t: 'frame', seat: SEAT1_ID, frame: set([77, 78], 1) },
				{ t: 'frame', seat: SEAT1_ID, frame: prompt([77, 78], 1) },
				{ t: 'frame', seat: SEAT1_ID, frame: bar },
			);
			expect(liveBars(h, before)).toHaveLength(1);
		});
	});

	describe('a batch of identical triggers (six Valakut triggers)', () => {
		const VALAKUT = 40;
		const BOB = 0;
		const selectables = { kind: 'notify' as const, method: 'setSelectables' as const, cards: [{ kind: 'card' as const, id: 77 }], min: 1, max: 1 };
		const targetPrompt = (abilityId: number, more: number, players = [BOB]) => ({
			...promptFrame(1, 'Valakut, the Molten Pinnacle - Select any target'),
			card: { kind: 'card' as const, id: VALAKUT },
			targetAbility: { hostCard: { kind: 'card' as const, id: VALAKUT }, abilityId, trigger: `${VALAKUT}:9`, more, players: players.map((id) => ({ kind: 'player' as const, id })) },
		});
		const targetBar = buttonsFrame(1, { enable1: false, enable2: false });
		const ask = (h: Harness, abilityId: number, more: number) =>
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: selectables },
				{ t: 'frame', seat: SEAT1_ID, frame: targetPrompt(abilityId, more) },
				{ t: 'frame', seat: SEAT1_ID, frame: targetBar },
			);
		const dealConfirm = (abilityId: number) => [
			{ t: 'frame' as const, seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Yes', label2: 'No', enable1: true, enable2: true }) },
			{ t: 'frame' as const, seat: SEAT1_ID, frame: { ...promptFrame(1, 'Do you want to deal 3 damage to Bob?'), confirmAbility: { hostCard: { kind: 'card' as const, id: VALAKUT }, abilityId } } },
		];
		const picks = (h: Harness) => h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'selectPlayer').map((c) => (c.t === 'act' ? c.frame : null));
		const oks = (h: Harness) => h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'selectButtonOk').length;

		it('one pick with "same target for all" answers the rest, never reaching the seat; Forge never sees the flag', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			ask(h, 101, 2);
			const shown = envelopesFor(h, SEAT1_ID).length;
			expect(h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: BOB }, triggerEvent: null, sameTarget: true }))).toEqual({ ok: true });
			ask(h, 102, 1);
			ask(h, 103, 0);
			expect(picks(h)).toEqual([0, 1, 2].map(() => ({ kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: BOB }, triggerEvent: null })));
			expect(methodsSent(h, SEAT1_ID, shown).filter((m) => m === 'showPromptMessage'), 'the two answered questions never reached the seat').toEqual([]);
		});

		it('the confirm of a trigger the server already answered is never put to the seat when its own window arrives late (w70-valakut, run 41176951792)', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			ask(h, 101, 0);
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: BOB }, triggerEvent: null }));
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: 1 to Resolve.') },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }) },
			);
			const before = envelopesFor(h, SEAT1_ID).length;
			const okBefore = oks(h);
			// Forge's "Waiting for Bob..." goes out with the confirm already open (the bridge reads the
			// live input, and tags the frame with it), and the confirm's own Yes/No window follows it.
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: { ...promptFrame(1, 'Waiting for Bob...', VALAKUT), confirmAbility: { hostCard: { kind: 'card' as const, id: VALAKUT }, abilityId: 101 } }, input: 9 },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { enable1: false, enable2: false }), input: 9 },
				...dealConfirm(101).map((line) => ({ ...line, input: 9 })),
			);
			expect(oks(h) - okBefore, 'answered Yes once').toBe(1);
			const prompts = envelopesFor(h, SEAT1_ID)
				.slice(before)
				.flatMap((e) => (e.frame.method === 'showPromptMessage' ? [e.frame.message] : []));
			expect(prompts, 'the answered confirm never reaches the seat').toEqual([]);
			expect(
				envelopesFor(h, SEAT1_ID)
					.slice(before)
					.filter((e) => e.frame.method === 'updateButtons' && (e.frame.enable1 || e.frame.enable2)),
				'no live Yes/No for it',
			).toEqual([]);
		});

		it('a target Forge no longer offers is asked again', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			ask(h, 101, 1);
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: BOB }, triggerEvent: null, sameTarget: true }));
			const before = envelopesFor(h, SEAT1_ID).length;
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: selectables },
				{ t: 'frame', seat: SEAT1_ID, frame: targetPrompt(102, 0, []) },
				{ t: 'frame', seat: SEAT1_ID, frame: targetBar },
			);
			expect(picks(h)).toHaveLength(1);
			expect(methodsSent(h, SEAT1_ID, before)).toContain('showPromptMessage');
		});

		it('without the box each question is the seat\'s own', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			ask(h, 101, 1);
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: BOB }, triggerEvent: null }));
			const before = envelopesFor(h, SEAT1_ID).length;
			ask(h, 102, 0);
			expect(picks(h)).toHaveLength(1);
			expect(methodsSent(h, SEAT1_ID, before)).toContain('showPromptMessage');
		});

		it('"Do you want to deal 3 damage" for a target the seat chose is answered Yes, once; an ability it chose nothing for still asks', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			ask(h, 101, 0);
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: BOB }, triggerEvent: null }));
			const before = envelopesFor(h, SEAT1_ID).length;
			const okBefore = oks(h);
			h.host.push(...dealConfirm(101));
			expect(oks(h) - okBefore, 'answered Yes').toBe(1);
			expect(methodsSent(h, SEAT1_ID, before).filter((m) => m === 'showPromptMessage')).toEqual([]);
			expect(h.logs).toContainEqual(expect.objectContaining({ evt: 'auto-confirmed', why: 'the seat chose its target' }));
			h.host.push(...dealConfirm(999));
			expect(oks(h) - okBefore, 'a confirm for an ability it targeted nothing for').toBe(1);
			expect(methodsSent(h, SEAT1_ID, before)).toContain('showPromptMessage');
		});

		it('full control answers it too: the seat already chose that target', () => {
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.match.session.setFullControl(SEAT1_ID, true);
			ask(h, 101, 0);
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectPlayer', player: { kind: 'player', id: BOB }, triggerEvent: null }));
			const okBefore = oks(h);
			h.host.push(...dealConfirm(101));
			expect(oks(h) - okBefore, 'answered Yes').toBe(1);
		});
	});

	describe("an optional trigger's remembered answer", () => {
		const KEY = 'Whenever another creature enters the battlefield, you may gain 1 life.';
		const triggerConfirm = (key = KEY) => ({
			...promptFrame(1, "Use triggered ability of Soul's Attendant?"),
			confirmAbility: { hostCard: { kind: 'card' as const, id: 40 }, abilityId: 7, trigger: { key, name: "Soul's Attendant" } },
		});
		const yieldActs = (h: Harness) => h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'sendYieldUpdate');

		it("is sent to Forge as its own triggerDecision, and listed with the trigger's card", () => {
			const h = openedHarness();
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: triggerConfirm() });
			expect(h.match.session.setTriggerDecision(SEAT1_ID, KEY, 'ACCEPT')).toEqual({ ok: true });
			expect(yieldActs(h)).toEqual([
				{ t: 'act', seat: SEAT1_ID, frame: { kind: 'act', method: 'sendYieldUpdate', update: { update: 'triggerDecision', storageKey: KEY, decision: 'ACCEPT' } } },
			]);
			expect(h.match.session.triggerDecisions(SEAT1_ID)).toEqual([{ key: KEY, name: "Soul's Attendant", decision: 'ACCEPT' }]);
			expect(h.match.session.triggerDecisions(0)).toEqual([]);
		});

		it('ASK clears it — in Forge and in the list — after the confirm is long gone', () => {
			const h = openedHarness();
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: triggerConfirm() });
			h.match.session.setTriggerDecision(SEAT1_ID, KEY, 'DECLINE');
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty') });
			expect(h.match.session.setTriggerDecision(SEAT1_ID, KEY, 'ASK')).toEqual({ ok: true });
			expect(yieldActs(h).map((c) => (c.t === 'act' && c.frame.method === 'sendYieldUpdate' ? c.frame.update : null))).toEqual([
				{ update: 'triggerDecision', storageKey: KEY, decision: 'DECLINE' },
				{ update: 'triggerDecision', storageKey: KEY, decision: 'ASK' },
			]);
			expect(h.match.session.triggerDecisions(SEAT1_ID)).toEqual([]);
		});

		it('a key the seat was never asked about reaches nothing', () => {
			const h = openedHarness();
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: triggerConfirm() });
			expect(h.match.session.setTriggerDecision(SEAT1_ID, 'some other trigger', 'ACCEPT')).toEqual({ ok: false, error: 'not a trigger this seat was asked about' });
			expect(h.match.session.setTriggerDecision(0, KEY, 'ACCEPT')).toMatchObject({ ok: false });
			expect(yieldActs(h)).toEqual([]);
			expect(h.match.session.triggerDecisions(SEAT1_ID)).toEqual([]);
		});
	});

	describe('a window Forge keeps after the seat acted: re-sent, never left dead', () => {
		const PRIORITY = 'Priority: Seat 2\nTurn: 3 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty';
		const bars = (h: Harness, from: number) =>
			envelopesFor(h, SEAT1_ID)
				.slice(from)
				.map((e) => e.frame)
				.filter((f): f is Extract<typeof f, { method: 'updateButtons' }> => f.method === 'updateButtons')
				.map((f) => `${f.label1}:${f.enable1}/${f.label2}:${f.enable2}`);
		const offer = (callId: string) => ({
			kind: 'ask' as const,
			callId,
			method: 'getAbilityToPlay' as const,
			hostCard: { kind: 'card' as const, id: 960 },
			abilities: [80, 81].map((id) => ({ kind: 'spellAbility' as const, id, label: `ability ${id}` })),
			triggerEvent: null,
		});

		/** Seat 1 holds a live priority window (full control, so no stop decides it), clicks a card, and Forge asks which ability. */
		function pickerOpen(): { h: Harness; from: number } {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.match.session.setFullControl(SEAT1_ID, true);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, PRIORITY) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }) },
			);
			const from = envelopesFor(h, SEAT1_ID).length;
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 960 }, otherCardViewsToSelect: [], triggerEvent: null }));
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: offer('s1-22') });
			return { h, from };
		}
		const none = ClientFrameSchema.parse({ kind: 'reply', callId: 's1-22', method: 'getAbilityToPlay', result: null });

		it('a picker answered None, then nothing from Forge: the live window is back ANSWER_SILENCE_MS later, once', () => {
			const { h, from } = pickerOpen();
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false']);
			expect(h.match.session.fromClient(SEAT1_ID, none)).toEqual({ ok: true });
			vi.advanceTimersByTime(ANSWER_SILENCE_MS - 1);
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false']);
			vi.advanceTimersByTime(1);
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false', 'OK:true/End Turn:true']);
			const resent = envelopesFor(h, SEAT1_ID).slice(from).map((e) => e.frame.method);
			expect(resent.slice(-2)).toEqual(['showPromptMessage', 'updateButtons']);
			expect(h.logs.filter((l) => l.evt === 'window-resent')).toEqual([
				{ evt: 'window-resent', matchId: h.match.id, seat: SEAT1_ID, after: 'answer', label1: 'OK', label2: 'End Turn' },
			]);
			vi.advanceTimersByTime(ACT_SILENCE_MS * 2);
			expect(h.logs.filter((l) => l.evt === 'window-resent')).toHaveLength(1);
		});

		it('a picker answered and Forge shows its next window: nothing is re-sent', () => {
			const { h, from } = pickerOpen();
			h.match.session.fromClient(SEAT1_ID, none);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'Undo (1)', enable1: true, enable2: true }) });
			vi.advanceTimersByTime(ACT_SILENCE_MS * 2);
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false', 'OK:true/Undo (1):true']);
			expect(h.logs.filter((l) => l.evt === 'window-resent')).toEqual([]);
		});

		it('an act Forge never answers at all: the live window is back after ACT_SILENCE_MS, beside the lost-ask re-send', () => {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.match.session.setFullControl(SEAT1_ID, true);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, PRIORITY) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }) },
			);
			const from = envelopesFor(h, SEAT1_ID).length;
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 960 }, otherCardViewsToSelect: [], triggerEvent: null }));
			vi.advanceTimersByTime(ACT_SILENCE_MS);
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false', 'OK:true/End Turn:true']);
			expect(h.logs.find((l) => l.evt === 'window-resent')).toMatchObject({ seat: SEAT1_ID, after: 'act' });
			expect(h.host.commands).toContainEqual({ t: 'resend-pending', seat: SEAT1_ID });
		});

		describe('an act names the input it was made on (#40)', () => {
			function shownInput(input: number): { h: Harness; from: number } {
				vi.useFakeTimers();
				const h = openedHarness();
				closeDanglingBar(h, SEAT1_ID);
				h.match.session.setFullControl(SEAT1_ID, true);
				const from = envelopesFor(h, SEAT1_ID).length;
				h.host.push(
					{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, PRIORITY), input },
					{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }), input },
				);
				return { h, from };
			}
			const click = ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 960 }, otherCardViewsToSelect: [], triggerEvent: null });

			it('the window’s envelopes carry the input Forge showed it for', () => {
				const { h, from } = shownInput(7);
				const sent = envelopesFor(h, SEAT1_ID).slice(from);
				expect(sent.map((e) => [e.frame.method, e.input])).toEqual([
					['showPromptMessage', 7],
					['updateButtons', 7],
				]);
			});

			it('the bar the seat’s own act disabled is still that input’s: its envelope carries the input', () => {
				const { h, from } = shownInput(7);
				h.match.session.fromClient(SEAT1_ID, click, 7);
				const bars = envelopesFor(h, SEAT1_ID).slice(from).filter((e) => e.frame.method === 'updateButtons');
				expect(bars.map((e) => [(e.frame as { enable1: boolean }).enable1, e.input])).toEqual([
					[true, 7],
					[false, 7],
				]);
			});

			it('a click and a press go to the bridge with their input; a concede names none', () => {
				const { h } = shownInput(7);
				const before = h.host.commands.length;
				h.match.session.fromClient(SEAT1_ID, click, 7);
				h.host.push({ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }), input: 7 });
				h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }), 7);
				h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'concede' }), 7);
				const acts = h.host.commands.slice(before).filter((c) => c.t === 'act');
				expect(acts.map((c) => (c.t === 'act' ? [c.frame.method, c.input] : null))).toEqual([
					['selectCard', 7],
					['selectButtonOk', 7],
					['concede', undefined],
				]);
			});

			it('an act the bridge dropped as made on a past input: the click says stale, and the bar is back ANSWER_SILENCE_MS later', () => {
				const { h, from } = shownInput(7);
				h.match.session.fromClient(SEAT1_ID, click, 7);
				h.host.push({ t: 'dropped', seat: SEAT1_ID, method: 'selectCard', card: 960, why: 'made on an input Forge has moved past' });
				expect(h.logs.find((l) => l.evt === 'click')).toMatchObject({ seat: SEAT1_ID, card: 960, outcome: 'stale' });
				vi.advanceTimersByTime(ANSWER_SILENCE_MS);
				expect(bars(h, from).slice(-2)).toEqual(['OK:false/End Turn:false', 'OK:true/End Turn:true']);
				expect(h.logs.find((l) => l.evt === 'window-resent')).toMatchObject({ seat: SEAT1_ID, after: 'refused' });
			});
		});

		/** Seat 1 clicks a card under its live priority window, and Forge turns the click away. */
		function refusedClick(): { h: Harness; from: number } {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.match.session.setFullControl(SEAT1_ID, true);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, PRIORITY) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', enable1: true, enable2: true }) },
			);
			const from = envelopesFor(h, SEAT1_ID).length;
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 960 }, otherCardViewsToSelect: [], triggerEvent: null }));
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: { kind: 'notify', method: 'flashIncorrectAction' } });
			return { h, from };
		}
		const ok = ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' });

		it('a click Forge turns away: the live window is back ANSWER_SILENCE_MS later, and OK presses again', () => {
			const { h, from } = refusedClick();
			expect(h.logs.find((l) => l.evt === 'click')).toMatchObject({ seat: SEAT1_ID, card: 960, outcome: 'refused' });
			vi.advanceTimersByTime(ANSWER_SILENCE_MS - 1);
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false']);
			vi.advanceTimersByTime(1);
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false', 'OK:true/End Turn:true']);
			expect(h.logs.filter((l) => l.evt === 'window-resent')).toEqual([
				{ evt: 'window-resent', matchId: h.match.id, seat: SEAT1_ID, after: 'refused', label1: 'OK', label2: 'End Turn' },
			]);
			const sent = h.host.commands.length;
			expect(h.match.session.fromClient(SEAT1_ID, ok)).toEqual({ ok: true });
			expect(h.logs.filter((l) => l.evt === 'press-refused')).toEqual([]);
			expect(h.host.commands.slice(sent), 'the press reaches Forge').toEqual([{ t: 'act', seat: SEAT1_ID, frame: ok }]);
		});

		it('a click Forge turns away, then a window of Forge’s own: nothing is re-sent', () => {
			const { h, from } = refusedClick();
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'Undo (1)', enable1: true, enable2: true }) });
			vi.advanceTimersByTime(ACT_SILENCE_MS * 2);
			expect(bars(h, from)).toEqual(['OK:false/End Turn:false', 'OK:true/Undo (1):true']);
			expect(h.logs.filter((l) => l.evt === 'window-resent')).toEqual([]);
		});
	});

	describe('a payment Forge re-shows by its prompt alone keeps its bar', () => {
		const BALLISTA = 12;
		const LAND = 3;
		const pay = (cost: string) => promptFrame(1, `Walking Ballista - Creature 0 / 0 (X=20)\n\nPay Mana Cost: ${cost}`, BALLISTA);
		const bars = (h: Harness, from: number) =>
			envelopesFor(h, SEAT1_ID)
				.slice(from)
				.map((e) => e.frame)
				.filter((f): f is Extract<typeof f, { method: 'updateButtons' }> => f.method === 'updateButtons')
				.map((f) => `${f.label1}:${f.enable1}/${f.label2}:${f.enable2}`);
		const tap = ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: LAND }, otherCardViewsToSelect: [], triggerEvent: null });
		const cancel = ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonCancel' });
		const mana = {
			kind: 'ask' as const,
			callId: 's1-40',
			method: 'getAbilityToPlay' as const,
			hostCard: { kind: 'card' as const, id: LAND },
			abilities: [{ kind: 'spellAbility' as const, id: 90, label: '{T}: Add {G}.' }],
			triggerEvent: null,
		};

		/** Seat 1 pays a cost Auto cannot (its bar: Auto off, Cancel on), taps a land, and Forge asks which mana ability. */
		function tapped(): { h: Harness; from: number } {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.match.session.setFullControl(SEAT1_ID, true);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', label2: 'Cancel', enable1: false, enable2: true }) },
				{ t: 'frame', seat: SEAT1_ID, frame: pay('{3}{4}') },
			);
			const from = envelopesFor(h, SEAT1_ID).length;
			h.match.session.fromClient(SEAT1_ID, tap);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: mana });
			h.match.session.fromClient(SEAT1_ID, ClientFrameSchema.parse({ kind: 'reply', callId: 's1-40', method: 'getAbilityToPlay', result: mana.abilities[0] }));
			return { h, from };
		}

		it('the next prompt of the same payment, with no bar: Cancel is live again at once, and a press of it reaches Forge', () => {
			const { h, from } = tapped();
			expect(bars(h, from)).toEqual(['Auto:false/Cancel:false']);
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: pay('{3}{3}') });
			expect(bars(h, from)).toEqual(['Auto:false/Cancel:false', 'Auto:false/Cancel:true']);
			expect(h.logs.filter((l) => l.evt === 'bar-kept')).toEqual([{ evt: 'bar-kept', matchId: h.match.id, seat: SEAT1_ID, label1: 'Auto', label2: 'Cancel' }]);
			expect(h.match.session.fromClient(SEAT1_ID, cancel)).toEqual({ ok: true });
			expect(h.host.commands).toContainEqual({ t: 'act', seat: SEAT1_ID, frame: expect.objectContaining({ method: 'selectButtonCancel' }) });
			expect(h.logs.filter((l) => l.evt === 'press-refused')).toEqual([]);
		});

		it('Forge sends the payment a bar of its own: that bar, never the old one', () => {
			const { h, from } = tapped();
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'Auto', label2: 'Cancel', enable1: true, enable2: true }) },
				{ t: 'frame', seat: SEAT1_ID, frame: pay('{3}{3}') },
			);
			expect(bars(h, from)).toEqual(['Auto:false/Cancel:false', 'Auto:true/Cancel:true']);
			expect(h.logs.filter((l) => l.evt === 'bar-kept')).toEqual([]);
		});

		it('the payment is done and Forge shows another input: the old bar stays off', () => {
			const { h, from } = tapped();
			h.host.push({ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Priority: Seat 2\nTurn: 3 (Seat 2)\nPhase: Main phase, precombat\nStack: 1 to Resolve') });
			expect(bars(h, from)).toEqual(['Auto:false/Cancel:false']);
			expect(h.logs.filter((l) => l.evt === 'bar-kept')).toEqual([]);
		});
	});

	describe('a press under the bar the seat’s own act disabled: refused until Forge shows the next window', () => {
		const PRIORITY = 'Priority: Seat 1\nTurn: 3 (Seat 1)\nPhase: Main phase, precombat\nStack: Empty';
		const click = ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: 960 }, otherCardViewsToSelect: [], triggerEvent: null });
		const ok = ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' });
		const cancel = ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonCancel' });
		const presses = (h: Harness) => h.host.commands.filter((c) => c.t === 'act' && (c.frame.method === 'selectButtonOk' || c.frame.method === 'selectButtonCancel'));

		/** Seat 1 holds a live priority bar (full control, so no stop decides it) and clicks a spell in hand. */
		function clicked(bar: { enable1: boolean; enable2: boolean } = { enable1: true, enable2: true }): Harness {
			vi.useFakeTimers();
			const h = openedHarness();
			closeDanglingBar(h, SEAT1_ID);
			h.match.session.setFullControl(SEAT1_ID, true);
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, PRIORITY) },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'End Turn', ...bar }) },
			);
			h.host.commands.length = 0;
			expect(h.match.session.fromClient(SEAT1_ID, click)).toEqual({ ok: true });
			return h;
		}
		/** Forge's answer to the click: the spell's target prompt and its bar. */
		const targetWindow = (h: Harness) =>
			h.host.push(
				{ t: 'frame', seat: SEAT1_ID, frame: promptFrame(1, 'Select targets for Murder') },
				{ t: 'frame', seat: SEAT1_ID, frame: buttonsFrame(1, { label1: 'OK', label2: 'Cancel', enable1: false, enable2: true }) },
			);

		it('a card click, then OK before Forge answers: refused, nothing forwarded', () => {
			const h = clicked();
			expect(h.match.session.fromClient(SEAT1_ID, ok)).toMatchObject({ ok: false, error: expect.stringMatching(/^press-refused/) });
			expect(presses(h)).toEqual([]);
			expect(h.logs.filter((l) => l.evt === 'press-refused')).toEqual([{ evt: 'press-refused', matchId: h.match.id, seat: SEAT1_ID, method: 'selectButtonOk', label: 'OK' }]);
		});

		it('the same OK once the target prompt and its bar arrive: forwarded', () => {
			const h = clicked();
			h.match.session.fromClient(SEAT1_ID, ok);
			targetWindow(h);
			expect(h.match.session.fromClient(SEAT1_ID, ok)).toEqual({ ok: true });
			expect(presses(h).map((c) => c.t === 'act' && c.frame.method)).toEqual(['selectButtonOk']);
		});

		it('Cancel the same way: refused before the target window, forwarded after', () => {
			const h = clicked();
			expect(h.match.session.fromClient(SEAT1_ID, cancel)).toMatchObject({ ok: false });
			expect(presses(h)).toEqual([]);
			targetWindow(h);
			expect(h.match.session.fromClient(SEAT1_ID, cancel)).toEqual({ ok: true });
			expect(presses(h).map((c) => c.t === 'act' && c.frame.method)).toEqual(['selectButtonCancel']);
		});

		it('Forge silent after the click: the re-sent window re-arms the bar, and OK is accepted', () => {
			const h = clicked();
			expect(h.match.session.fromClient(SEAT1_ID, ok)).toMatchObject({ ok: false });
			vi.advanceTimersByTime(ACT_SILENCE_MS);
			expect(h.logs.find((l) => l.evt === 'window-resent')).toMatchObject({ seat: SEAT1_ID, after: 'act' });
			expect(h.match.session.fromClient(SEAT1_ID, ok)).toEqual({ ok: true });
			expect(presses(h).map((c) => c.t === 'act' && c.frame.method)).toEqual(['selectButtonOk']);
		});

		it('a bar already disabled at the click took nothing off the screen: OK is forwarded', () => {
			const h = clicked({ enable1: false, enable2: false });
			expect(h.match.session.fromClient(SEAT1_ID, ok)).toEqual({ ok: true });
			expect(presses(h).map((c) => c.t === 'act' && c.frame.method)).toEqual(['selectButtonOk']);
			expect(h.logs.filter((l) => l.evt === 'press-refused')).toEqual([]);
		});
	});
});

/**
 * The ring: `prompt-forwarded`/`prompt-withheld` are logged as each window is
 * decided (asserted throughout the describe above); `match-frames` is the
 * whole match's record, logged once when it ends.
 */
describe('telemetry (match-frames)', () => {
	const PRIORITY_MAIN = 'Priority: Seat 1\nTurn: 1 (Seat 1)\nPhase: Main phase, precombat\nStack: Empty';
	const ringOf = (h: Harness) => h.logs.filter((l) => l.evt === 'match-frames') as { matchId: string; frames: Record<string, unknown>[] }[];

	it('logs the ring once, on match end — both decisions, each seat', () => {
		const h = harness();
		h.host.push(...OPENING);
		castOwn(h, 1);
		h.host.push(
			{ t: 'frame', seat: 1, frame: { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: 1 }, label1: 'Auto', label2: 'Cancel', enable1: true, enable2: false, focus1: true } },
			{ t: 'frame', seat: 1, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 1 }, message: 'Pay Mana Cost: {U}', card: { kind: 'card', id: OWN_CARD } } },
			{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: PRIORITY_MAIN, card: null } },
			{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: 0 }, label1: 'OK', label2: 'Cancel', enable1: true, enable2: false, focus1: true } },
		);
		expect(ringOf(h)).toEqual([]);
		h.match.stop();
		const [ring, ...rest] = ringOf(h);
		expect(rest).toEqual([]);
		expect(ring?.matchId).toBe(h.match.id);
		expect(ring?.frames).toEqual([
			expect.objectContaining({ seat: 1, kind: 'payment', decision: 'withheld', why: 'auto-pay', message: 'Pay Mana Cost: {U}' }),
			expect.objectContaining({ seat: 0, kind: 'priority', decision: 'forwarded', why: 'kept', buttons: { label1: 'OK', enable1: true, label2: 'Cancel', enable2: false } }),
		]);
	});

	it('logs nothing when the match never decided a window', () => {
		const h = harness();
		h.match.stop();
		expect(ringOf(h)).toEqual([]);
	});

	it('logs exactly once when a natural game-over is followed by an explicit stop()', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push(
			{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: PRIORITY_MAIN, card: null } },
			{ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: 0 }, label1: 'OK', label2: 'Cancel', enable1: true, enable2: false, focus1: true } },
		);
		h.host.push({ t: 'gameover', winner: '0' });
		expect(ringOf(h)).toHaveLength(1);
		h.match.stop();
		expect(ringOf(h)).toHaveLength(1);
	});
});

describe('frameGist (the probe-mode frame trace)', () => {
	it('names a frame by method, kind, message, bar and card — and survives a null card', () => {
		expect(frameGist({ kind: 'notify', method: 'showPromptMessage', message: 'Priority: Main 1', card: null })).toEqual({
			method: 'showPromptMessage',
			kind: 'notify',
			message: 'Priority: Main 1',
		});
		expect(frameGist({ kind: 'act', method: 'selectCard', card: { id: 42 } })).toEqual({ method: 'selectCard', kind: 'act', card: 42 });
		expect(frameGist({ kind: 'notify', method: 'updateButtons', label1: 'OK', enable1: true, label2: 'End Turn', enable2: false })).toMatchObject({
			bar: ['OK', true, 'End Turn', false],
		});
		expect(frameGist(null)).toEqual({ method: undefined, kind: undefined });
	});

	it('names the turn and phase a state frame tells its seat, and nothing for a frame that tells neither', () => {
		const game = (props: Record<string, unknown>) => ({ '805306369': { _type: DELTA_TYPE.game, _id: 1, ...props } });
		const turn = { t: 'int', v: 1 };
		const phase = { t: 'enum', c: 'forge.game.phase.PhaseType', v: 'MAIN1' };
		expect(frameGist({ kind: 'notify', method: 'applyDelta', payload: { packet: { newObjects: {}, objectDeltas: game({ Turn: turn, Phase: phase }) } } })).toEqual({
			method: 'applyDelta',
			kind: 'notify',
			turn: 1,
			phase: 'MAIN1',
		});
		expect(frameGist({ kind: 'notify', method: 'setGameView', payload: { gameView: game({ Turn: turn }) } })).toMatchObject({ turn: 1 });
		expect(frameGist({ kind: 'notify', method: 'applyDelta', payload: { packet: { newObjects: {}, objectDeltas: { '1': { _type: DELTA_TYPE.player, _id: 0, Life: { t: 'int', v: 19 } } } } } })).toEqual({
			method: 'applyDelta',
			kind: 'notify',
		});
	});
});

describe('a card-name ask', () => {
	const DECK = '[metadata]\nName=Guides\n[Main]\n4 Goblin Guide|ZEN\n56 Mountain|ZEN\n';

	function named(format: string | undefined) {
		const { factory, hosts } = replayFactory();
		const sent: Harness['sent'] = [];
		const logs: Record<string, unknown>[] = [];
		const registry = createMatchRegistry({
			host: factory,
			log: (e) => logs.push(e),
			overGraceMs: 60_000,
			emit: (_match, seat, envelope) => sent.push({ seat, envelope }),
			formatNames: (id) => (id === 'legacy-2005' ? new Set(['Grizzly Bears', 'Llanowar Elves']) : null),
		});
		const match = registry.create({
			seats: [
				{ name: 'Seat 1', ai: false, deck: null },
				{ name: 'Seat 2', ai: false, deck: DECK },
			],
			...(format === undefined ? {} : { format }),
		});
		const h: Harness = { match, host: hosts[0] as ReplayHost, sent, logs };
		h.host.push(...OPENING);
		h.host.push({
			t: 'frame',
			seat: 0,
			frame: {
				kind: 'ask',
				callId: 'x-name-1',
				method: 'getChoices',
				message: 'Choose a nonland card name.',
				min: 1,
				max: 1,
				choices: [],
				selected: [],
				names: ['Ach! Hans, Run!', 'Goblin Guide', 'Grizzly Bears', 'Llanowar Elves'],
			},
		});
		const shown = h.sent.find((s) => s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === 'x-name-1');
		return { h, names: (shown?.envelope.frame as { names?: string[] } | undefined)?.names };
	}

	const answer = (name: string) => ClientFrameSchema.parse({ kind: 'reply', callId: 'x-name-1', method: 'getChoices', result: [name] });

	it('offers the names the format allows and a deck plays, never one outside both', () => {
		const { h, names } = named('legacy-2005');
		expect(names).toEqual(['Goblin Guide', 'Grizzly Bears', 'Llanowar Elves']);
		expect(h.logs.find((l) => l.evt === 'name-ask')).toMatchObject({ format: 'legacy-2005', offered: 4, shown: 3 });
		expect(h.match.session.fromClient(0, answer('Ach! Hans, Run!'))).toEqual({ ok: false, error: 'reply names a card that was not offered' });
		expect(h.host.commands).toEqual([]);
	});

	it('the chosen name reaches Forge as its own key', () => {
		const { h } = named('legacy-2005');
		expect(h.match.session.fromClient(0, answer('Grizzly Bears'))).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-name-1', result: ['Grizzly Bears'] }]);
	});

	it('a match with no format offers Forge’s whole list', () => {
		expect(named(undefined).names).toEqual(['Ach! Hans, Run!', 'Goblin Guide', 'Grizzly Bears', 'Llanowar Elves']);
		expect(named('free').names).toHaveLength(4);
	});
});

describe('a scry is one prompt', () => {
	const cards = (ids: number[], prefix: string) => ids.map((id, i) => ({ key: `${prefix}${i}`, label: `Card (${id})`, ref: { kind: 'card' as const, id } }));
	/** Forge's first question (`arrangeForScry`'s `many`) and its second (the top's order). */
	const bottomAsk = (callId: string, ids: number[], top = 'Cards to put on the bottom') => ({
		kind: 'ask' as const,
		callId,
		method: 'order' as const,
		title: 'Select cards to be put on the bottom of your library',
		top,
		remainingObjectsMin: -1,
		remainingObjectsMax: -1,
		sourceChoices: cards(ids, 'b'),
		destChoices: [],
		referenceCard: null,
		sideboardingMode: false,
		showRememberCheckbox: false,
	});
	const topAsk = (callId: string, ids: number[]) => ({
		...bottomAsk(callId, ids),
		title: 'Arrange cards to be put on top of your library',
		top: 'Top of Library',
		remainingObjectsMin: 0,
		remainingObjectsMax: 0,
		sourceChoices: cards(ids, 't'),
	});
	const shown = (h: Harness, callId: string) =>
		h.sent.filter((s) => s.seat === 0 && s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);
	const orderReply = (callId: string, result: { ordered: string[]; rememberDecision: boolean; rest?: string[] }) =>
		ClientFrameSchema.parse({ kind: 'reply', callId, method: 'order', result });

	it('the seat sees the cards left as a group going back on top; Forge gets the bottom, then the top in the order the same reply gave, never asked again', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: bottomAsk('x-scry-1', [700, 701, 702, 703]) });
		expect(shown(h, 'x-scry-1')[0]?.envelope.frame).toMatchObject({ method: 'order', rest: { zone: 'library', end: 'top', first: 'top' }, top: 'Cards to put on the bottom' });

		expect(h.match.session.fromClient(0, orderReply('x-scry-1', { ordered: ['b1'], rememberDecision: false, rest: ['b2', 'b0', 'b3'] }))).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-scry-1', result: { ordered: ['b1'], rememberDecision: false } }]);

		h.host.push({ t: 'frame', seat: 0, frame: topAsk('x-scry-2', [700, 702, 703]) });
		expect(shown(h, 'x-scry-2')).toEqual([]);
		expect(h.host.commands[1]).toEqual({ t: 'reply', seat: 0, callId: 'x-scry-2', result: { ordered: ['t1', 't0', 't2'], rememberDecision: false } });
	});

	it("a reply that did not order the top takes Forge's own order; one card left on top expects no second question", () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: bottomAsk('x-scry-3', [710, 711, 712]) });
		h.match.session.fromClient(0, orderReply('x-scry-3', { ordered: [], rememberDecision: false }));
		h.host.push({ t: 'frame', seat: 0, frame: topAsk('x-scry-4', [710, 711, 712]) });
		expect(h.host.commands[1]).toEqual({ t: 'reply', seat: 0, callId: 'x-scry-4', result: { ordered: ['t0', 't1', 't2'], rememberDecision: false } });

		h.host.push({ t: 'frame', seat: 0, frame: bottomAsk('x-scry-5', [720, 721]) });
		h.match.session.fromClient(0, orderReply('x-scry-5', { ordered: ['b0'], rememberDecision: false, rest: ['b1'] }));
		// Nothing is waiting: the next order is a question of its own and reaches the seat.
		h.host.push({ t: 'frame', seat: 0, frame: topAsk('x-other', [721, 730]) });
		expect(shown(h, 'x-other')).toHaveLength(1);
	});

	it('a surveil is the same prompt with the graveyard for the bottom; any other `many` of cards is left alone', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: bottomAsk('x-surveil', [740, 741], 'Cards to put in the graveyard') });
		expect(shown(h, 'x-surveil')[0]?.envelope.frame).toMatchObject({ rest: { zone: 'library', end: 'top', first: 'top' }, top: 'Cards to put in the graveyard' });
		h.host.push({ t: 'frame', seat: 0, frame: bottomAsk('x-exile', [750, 751], 'Cards to exile') });
		expect(shown(h, 'x-exile')[0]?.envelope.frame).not.toHaveProperty('rest');
	});
});

describe('the order cards go into exile is never a question', () => {
	/** `orderMoveToZoneList`'s exile ask as the bridge sends it. */
	const exileAsk = (callId: string, names: string[]) => ({
		kind: 'ask' as const,
		callId,
		method: 'order' as const,
		title: 'Choose order of cards to put into the exile zone',
		top: 'Put first',
		remainingObjectsMin: 0,
		remainingObjectsMax: 0,
		sourceChoices: names.map((name, i) => ({ key: `s${i}`, label: `${name} (${140 + i})`, ref: { kind: 'card' as const, id: 140 + i } })),
		destChoices: [],
		referenceCard: null,
		sideboardingMode: false,
		showRememberCheckbox: false,
	});
	const shown = (h: Harness, callId: string) =>
		h.sent.filter((s) => s.seat === 0 && s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);

	// 2026-10-22: *"'Choose order of cards to put into the exile zone' this never needs to happen."*
	it("three different cards: Forge's own order, logged, never shown — in full control too", () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: exileAsk('x-exile-1', ['Lightning Bolt', 'Island', 'Grizzly Bears']) });
		expect(shown(h, 'x-exile-1')).toEqual([]);
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-exile-1', result: { ordered: ['s0', 's1', 's2'], rememberDecision: false } }]);
		expect(h.logs.find((l) => l.evt === 'ask-auto-answered' && l.callId === 'x-exile-1')).toMatchObject({ method: 'order', why: 'exile has no order' });

		h.match.session.setFullControl(0, true);
		h.host.push({ t: 'frame', seat: 0, frame: exileAsk('x-exile-2', ['Opt', 'Ponder']) });
		expect(shown(h, 'x-exile-2'), 'full control does not bring it back').toEqual([]);
	});
});

describe('cards entering the battlefield together, every one the same card, are not a question', () => {
	/** `orderMoveToZoneList`'s battlefield ask as the bridge sends it (Splendid Reclamation returning six Mountains). */
	const entryAsk = (callId: string, names: string[], title = 'Choose order of cards to put onto the battlefield') => ({
		kind: 'ask' as const,
		callId,
		method: 'order' as const,
		title,
		top: 'Put first',
		remainingObjectsMin: 0,
		remainingObjectsMax: 0,
		sourceChoices: names.map((name, i) => ({ key: `s${i}`, label: `${name} (${128 + i})`, ref: { kind: 'card' as const, id: 128 + i } })),
		destChoices: [],
		referenceCard: null,
		sideboardingMode: false,
		showRememberCheckbox: false,
	});
	const shown = (h: Harness, callId: string) =>
		h.sent.filter((s) => s.seat === 0 && s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);
	const MOUNTAINS = Array.from({ length: 6 }, () => 'Mountain');

	it("six Mountains: Forge's own order, logged, never shown", () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: entryAsk('x-entry-1', MOUNTAINS) });
		expect(shown(h, 'x-entry-1')).toEqual([]);
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-entry-1', result: { ordered: ['s0', 's1', 's2', 's3', 's4', 's5'], rememberDecision: false } }]);
		expect(h.logs.find((l) => l.evt === 'ask-auto-answered' && l.callId === 'x-entry-1')).toMatchObject({ method: 'order', why: 'every card the same' });
	});

	it('two different cards and a library order of the same card are still asked', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: entryAsk('x-entry-2', ['Mountain', 'Forest', 'Mountain']) });
		h.host.push({ t: 'frame', seat: 0, frame: entryAsk('x-library', ['Island', 'Island'], 'Choose order of cards to put into the library') });
		for (const callId of ['x-entry-2', 'x-library']) expect(shown(h, callId), callId).toHaveLength(1);
		expect(h.host.commands.filter((c) => c.t === 'reply')).toEqual([]);
	});

	it('full control answers it all the same: every order of identical cards is one order', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.setFullControl(0, true);
		h.host.push({ t: 'frame', seat: 0, frame: entryAsk('x-entry-3', MOUNTAINS) });
		expect(shown(h, 'x-entry-3')).toEqual([]);
		expect(h.host.commands.filter((c) => c.t === 'reply')).toHaveLength(1);
	});
});

describe("a modal spell's modes are one prompt", () => {
	const MODES = ['Counter target spell.', "Return target permanent to its owner's hand.", 'Tap all creatures your opponents control.', 'Draw a card.'];
	const message = 'Alice activated Cryptic Command - Choose a mode';
	/** Forge's mode question over `labels`, `modes` set on the first one the way the bridge sets it. */
	const modeAsk = (callId: string, labels: string[], o: { min?: number; modes?: { min: number; max: number } } = {}) => ({
		kind: 'ask' as const,
		callId,
		method: 'getChoices' as const,
		message,
		min: o.min ?? 1,
		max: 1,
		choices: labels.map((label, i) => ({ key: `c${i}`, label, ref: { kind: 'spellAbility' as const, id: 741 + MODES.indexOf(label) } })),
		selected: [],
		...(o.modes === undefined ? {} : { modes: { ...o.modes, card: { kind: 'card' as const, id: 17 } } }),
	});
	const shown = (h: Harness, callId: string) =>
		h.sent.filter((s) => s.seat === 0 && s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);
	const reply = (callId: string, result: string[]) => ClientFrameSchema.parse({ kind: 'reply', callId, method: 'getChoices', result });

	it('"choose two" is one question picking two; Forge gets the first, then the second from the same reply, never asked again', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: modeAsk('x-mode-1', MODES, { modes: { min: 2, max: 2 } }) });
		expect(shown(h, 'x-mode-1')[0]?.envelope.frame).toMatchObject({ method: 'getChoices', min: 2, max: 2, modes: { min: 2, max: 2, card: { id: 17 } } });

		expect(h.match.session.fromClient(0, reply('x-mode-1', ['c0', 'c3']))).toEqual({ ok: true });
		expect(h.host.commands).toEqual([{ t: 'reply', seat: 0, callId: 'x-mode-1', result: ['c0'] }]);

		h.host.push({ t: 'frame', seat: 0, frame: modeAsk('x-mode-2', MODES.slice(1)) });
		expect(shown(h, 'x-mode-2')).toEqual([]);
		expect(h.host.commands[1]).toEqual({ t: 'reply', seat: 0, callId: 'x-mode-2', result: ['c2'] });
	});

	it('"choose one or more": fewer picks than the most allowed stop Forge at its optional question', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: modeAsk('x-mode-3', MODES, { modes: { min: 1, max: 4 } }) });
		expect(shown(h, 'x-mode-3')[0]?.envelope.frame).toMatchObject({ min: 1, max: 4 });
		h.match.session.fromClient(0, reply('x-mode-3', ['c1']));
		h.host.push({ t: 'frame', seat: 0, frame: modeAsk('x-mode-4', [MODES[0]!, MODES[2]!, MODES[3]!], { min: 0 }) });
		expect(shown(h, 'x-mode-4')).toEqual([]);
		expect(h.host.commands[1]).toEqual({ t: 'reply', seat: 0, callId: 'x-mode-4', result: [] });
	});

	it('a later question without the mode next in line reaches the seat; a one-mode spell is left alone', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: modeAsk('x-mode-5', MODES, { modes: { min: 2, max: 2 } }) });
		h.match.session.fromClient(0, reply('x-mode-5', ['c0', 'c3']));
		h.host.push({ t: 'frame', seat: 0, frame: modeAsk('x-mode-6', [MODES[1]!, MODES[2]!]) });
		expect(shown(h, 'x-mode-6')).toHaveLength(1);

		h.host.push({ t: 'frame', seat: 0, frame: modeAsk('x-mode-7', MODES) });
		expect(shown(h, 'x-mode-7')[0]?.envelope.frame).toMatchObject({ min: 1, max: 1 });
	});
});

describe('a per-type pick is one prompt', () => {
	const card = (id: number) => ({ kind: 'card' as const, id });
	/** Forge's type question over `types`; the first carries the bridge's `eachType`, as `./each-type.test.ts` builds it. */
	const typeAsk = (callId: string, types: string[], first = false) => ({
		kind: 'ask' as const,
		callId,
		method: 'getChoices' as const,
		message: 'Choose a card type',
		min: 1,
		max: 1,
		choices: types.map((label, i) => ({ key: `c${i}`, label, ref: null })),
		selected: [],
		...(first && {
			eachType: {
				cards: [
					{ card: card(1), name: 'Ornithopter', types: ['Artifact', 'Creature'] },
					{ card: card(2), name: 'Sol Ring', types: ['Artifact'] },
					{ card: card(4), name: 'Forest', types: ['Land'] },
				],
				chosen: { zone: 'hand' as const },
				rest: { zone: 'library' as const, end: 'bottom' as const, first: 'top' as const },
			},
		}),
	});
	const cardAsk = (callId: string, ids: number[]) => ({
		kind: 'ask' as const,
		callId,
		method: 'chooseSingleEntityForEffect' as const,
		title: 'Choose a card ',
		optionList: ids.map(card),
		delayedReveal: null,
		isOptional: true,
	});
	const shown = (h: Harness, callId: string) =>
		h.sent.filter((s) => s.seat === 0 && s.envelope.frame.kind === 'ask' && (s.envelope.frame as { callId: string }).callId === callId);

	it("the sheet's one reply answers Forge's later type and card questions, never shown; the next ask it does not answer is", () => {
		const h = harness();
		h.host.push(...OPENING);
		h.host.push({ t: 'frame', seat: 0, frame: typeAsk('x-type-1', ['Artifact', 'Creature', 'Land'], true) });
		expect(shown(h, 'x-type-1')[0]?.envelope.frame).toMatchObject({ method: 'order', destination: { zone: 'hand' } });
		const reply = ClientFrameSchema.parse({ kind: 'reply', callId: 'x-type-1', method: 'order', result: { ordered: ['t1', 't2'], rememberDecision: false } });
		expect(h.match.session.fromClient(0, reply)).toEqual({ ok: true });

		const later = [cardAsk('x-type-2', [1, 2]), typeAsk('x-type-3', ['Creature', 'Land']), cardAsk('x-type-4', [1]), cardAsk('x-type-5', [4])];
		for (const frame of later) h.host.push({ t: 'frame', seat: 0, frame });
		for (const frame of later) expect(shown(h, frame.callId), frame.callId).toEqual([]);
		expect(h.host.commands.filter((c) => c.t === 'reply').map((c) => (c as { result: unknown }).result)).toEqual([['c0'], card(2), ['c0'], card(1), null]);

		h.host.push({ t: 'frame', seat: 0, frame: cardAsk('x-type-6', [4]) });
		expect(shown(h, 'x-type-6')).toHaveLength(1);
	});
});

/**
 * The two records that answer "X wasn't clickable" from the match log: what Forge offered at each
 * window the seat was shown (`offered`, only when it changed), and what came of each card click
 * (`click`, ended by the act watch's own events).
 */
describe('telemetry (offered, click)', () => {
	const PRIORITY_MAIN = 'Priority: Seat 1\nTurn: 1 (Seat 1)\nPhase: Main phase, precombat\nStack: Empty';
	const frameLine = (seat: number, frame: Record<string, unknown>): BridgeLine => ({ t: 'frame', seat, frame }) as BridgeLine;
	const priorityWindow = (cards: number[]): BridgeLine[] => [
		frameLine(0, { kind: 'notify', method: 'setWeaklySelectable', cards: cards.map((id) => ({ kind: 'card', id })) }),
		frameLine(0, { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: PRIORITY_MAIN, card: null }),
		frameLine(0, { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: 0 }, label1: 'OK', label2: 'End Turn', enable1: true, enable2: true, focus1: true }),
	];
	const offered = (h: Harness) => h.logs.filter((l) => l.evt === 'offered');
	const clicks = (h: Harness) => h.logs.filter((l) => l.evt === 'click');
	const click = (card: number) => ClientFrameSchema.parse({ kind: 'act', method: 'selectCard', card: { kind: 'card', id: card }, otherCardViewsToSelect: [], triggerEvent: null });

	it('logs the offered cards of a forwarded priority window, sorted, and again only when the set changes', () => {
		const h = harness();
		h.host.push(...OPENING);
		const before = offered(h).length;
		h.host.push(...priorityWindow([7, 3]));
		expect(offered(h).slice(before)).toEqual([{ evt: 'offered', matchId: h.match.id, seat: 0, kind: 'priority', cards: [3, 7] }]);
		h.host.push(...priorityWindow([3, 7]));
		expect(offered(h).slice(before)).toHaveLength(1);
		h.host.push(...priorityWindow([3]));
		expect(offered(h).slice(before).map((l) => l.cards)).toEqual([[3, 7], [3]]);
	});

	it('a click Forge answers is logged with the frame that answered it and how long it took', () => {
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.fromClient(0, click(42));
		expect(clicks(h)).toEqual([]);
		h.host.push(frameLine(1, { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 1 }, message: PRIORITY_MAIN, card: null }));
		expect(clicks(h)).toEqual([]);
		h.host.push(frameLine(0, { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Pay Mana Cost: {2}', card: null }));
		expect(clicks(h)).toEqual([expect.objectContaining({ seat: 0, card: 42, outcome: 'answered', by: 'showPromptMessage', ms: expect.any(Number) })]);
	});

	it('a click nothing answers is logged when the act watch runs out, and one followed by another act as `next-act`', () => {
		vi.useFakeTimers();
		const h = harness();
		h.host.push(...OPENING);
		h.match.session.fromClient(0, click(42));
		h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
		expect(clicks(h)).toEqual([expect.objectContaining({ card: 42, outcome: 'next-act' })]);
		h.match.session.fromClient(0, click(43));
		vi.advanceTimersByTime(ACT_SILENCE_MS);
		expect(clicks(h)).toEqual([expect.objectContaining({ card: 42, outcome: 'next-act' }), expect.objectContaining({ card: 43, outcome: 'silence', ms: ACT_SILENCE_MS })]);
		vi.useRealTimers();
	});
});

/*
 * 2026-10-12: the watcher channel (`docs/requests/WATCHPARTY_SEATS_AND_SPECTATORS.md`).
 * One projection for everyone with no seat, emitted on `WATCHER_SEAT`, built
 * from the first human seat's stream with `createProjector(EVERY_PLAYER)`
 * (2026-10-28: the watchers see every hand).
 */
describe('the watcher channel: one projection as every player, on WATCHER_SEAT', () => {
	const h = harness();
	h.host.push(...TRANSCRIPT);
	const watched = envelopesFor(h, WATCHER_SEAT);

	it('exists, opens with openView, and runs its own cursor from 1 by exactly 1', () => {
		expect(watched.length).toBeGreaterThan(5);
		expect(watched[0]?.frame.method).toBe('openView');
		expect(watched.map((e) => e.cursor.seq)).toEqual(watched.map((_, i) => i + 1));
		expect(new Set(watched.map((e) => e.cursor.epoch))).toEqual(new Set([h.match.epoch]));
	});

	it("carries both seats' hands, and no card neither player may see, in its serialised payloads", () => {
		const [of0, of1] = [0, 1].map((seat) => secretsFor(rawStatesOf(TRANSCRIPT, seat), seat).secrets) as [Set<string>, Set<string>];
		// Hidden from both players: a library card. Hidden from one: the other's hand.
		const nobodys = new Set([...of0].filter((x) => of1.has(x)));
		const oneHand = new Set([...of0].filter((x) => !of1.has(x)));
		expect(nobodys.size).toBeGreaterThan(0);
		expect(oneHand.size).toBeGreaterThan(0);
		const emitted = watched.map((e) => JSON.stringify(e)).join('\n');
		expect(leaked(nobodys, emitted)).toEqual([]);
		expect(leaked(oneHand, emitted).length, "seat 1's hand, which seat 0 may not see, is the watchers'").toBeGreaterThan(0);
		// Not vacuous: Forge's raw stream names the library cards.
		expect(leaked(nobodys, TRANSCRIPT.map((l) => JSON.stringify(l)).join('\n')).length).toBe(nobodys.size);
	});

	it('is state and endings only: never an ask, a prompt, a bar or a selection', () => {
		const kinds = new Set(watched.map((e) => e.frame.kind));
		expect(kinds.has('ask')).toBe(false);
		const methods = new Set<string>(watched.map((e) => e.frame.method));
		for (const m of ['showPromptMessage', 'updateButtons', 'setSelectables', 'setHighlighted', 'setWeaklySelectable']) expect(methods.has(m), m).toBe(false);
		for (const { envelope } of h.sent.filter((s) => s.seat === WATCHER_SEAT)) {
			expect(ServerEnvelopeSchema.safeParse(envelope).success).toBe(true);
			expect(safeParseServerFrame(envelope.frame).ok).toBe(true);
		}
	});

	it('snapshots as the first human seat, with the channel so far and its cursor', () => {
		const snapshot = h.match.session.watcherSnapshot() as MatchSnapshot;
		expect(MatchSnapshotSchema.safeParse(snapshot).success).toBe(true);
		expect(snapshot.seat).toBe(0);
		expect(snapshot.playerId).toBe(h.match.seats[0]?.playerId);
		expect(snapshot.frames[0]?.method).toBe('openView');
		// The same board, whichever order its objects came in (`games/magic/ui/src/play/live/compacted-snapshot.test.ts` reads it with the page's own fold).
		const fold = (frames: readonly unknown[]): string => JSON.stringify([...foldFrames(frames as StateFrame[])].sort(([a], [b]) => Number(a) - Number(b)));
		expect(fold(snapshot.frames)).toBe(fold(watched.map((e) => e.frame)));
		expect(snapshot.cursor).toEqual({ epoch: h.match.epoch, seq: watched.length });
	});

	it('leaves both seats’ channels exactly as they were', () => {
		for (const seat of [0, 1]) {
			const bridgeMethods = TRANSCRIPT.filter((l) => l.t === 'frame' && l.seat === seat).map((l) => (l as { frame: { method: string } }).frame.method);
			expect(envelopesFor(h, seat).length).toBeGreaterThanOrEqual(bridgeMethods.length - 2);
		}
	});

	it('is told the ending exactly once, at its next cursor, with the same frame the seats get', () => {
		const h2 = harness();
		h2.host.push(...OPENING);
		const before = envelopesFor(h2, WATCHER_SEAT).length;
		h2.host.exit(KILLED);
		const ended = envelopesFor(h2, WATCHER_SEAT).filter(isEndedNotice);
		expect(ended).toHaveLength(1);
		expect(ended[0]?.cursor).toEqual({ epoch: h2.match.epoch, seq: before + 1 });
		expect(JSON.stringify(ended[0])).toContain('signal SIGKILL');
	});
});

/**
 * Where the game stands, as the table card draws it (`table-game.ts`): off the watcher's projector,
 * by table seat, and told to the room (`liveChanged`) when the turn, its seat or a life total moves.
 */
describe('live', () => {
	it('is null until the game runs, then the turn, whose it is, each seat’s life and hand — and the room is told', () => {
		const { factory, hosts } = replayFactory();
		let told = 0;
		const registry = createMatchRegistry({
			host: factory,
			log: () => undefined,
			overGraceMs: 60_000,
			emit: () => undefined,
			liveChanged: () => {
				told += 1;
			},
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		expect(match.live()).toBeNull();
		// The opening deals no turn yet: Forge's first Turn delta comes after it.
		(hosts[0] as ReplayHost).push(...OPENING);
		expect(match.live()).toBeNull();
		(hosts[0] as ReplayHost).push(...AFTER_PROBE);
		const live = match.live();
		expect(match.status).toBe('running');
		expect(live).not.toBeNull();
		expect(live!.turn).toBeGreaterThanOrEqual(1);
		expect([0, 1, null]).toContain(live!.active);
		expect(live!.life).toEqual([20, 20]);
		for (const hand of live!.hand) expect(hand).toBeGreaterThan(0);
		expect(told).toBeGreaterThan(0);
		// The same state again tells nobody.
		const before = told;
		(hosts[0] as ReplayHost).push(...AFTER_PROBE.filter((l) => l.t === 'frame' && (l.frame as { method?: string }).method === 'applyDelta').slice(-1));
		expect(told).toBe(before);
	});
});

/** A testing room's AI gives the game up (`play/ai-concedes.ts`): the turn it reads, and the end it makes. */
describe('the AI seat gives the game up', () => {
	function vsAi() {
		const { factory, hosts } = replayFactory();
		const logs: Record<string, unknown>[] = [];
		const sent: Harness['sent'] = [];
		const registry = createMatchRegistry({ host: factory, log: (e) => logs.push(e), overGraceMs: 60_000, emit: (_match, seat, envelope) => sent.push({ seat, envelope }) });
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1], ai: true }] });
		match.claim(ALICE);
		const host = hosts[0] as ReplayHost;
		// The bridge sends an AI seat nothing: it never opens a view, so it has no player id of its own.
		host.push(...TRANSCRIPT.filter((l) => !(l.t === 'frame' && l.seat === 1)));
		const human = match.seats[0]!.playerId!;
		const ai = match.session.aiPlayerId()!;
		const game = String(deltaKeyOf(DELTA_TYPE.game, 1));
		let seq = 990;
		const turnTo = (turn: number, player: number): void => {
			const objectDeltas = { [game]: { _type: DELTA_TYPE.game, _id: 1, Turn: { t: 'int', v: turn }, PlayerTurn: { t: 'int', v: player } } };
			host.push({ t: 'frame', seat: 0, frame: { kind: 'notify', method: 'applyDelta', payload: { packet: { seq: seq++, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas, events: [] } } } } as BridgeLine);
		};
		return { match, host, logs, sent, human, ai, turnTo };
	}

	it('the AI is the one player no seat opened a view as; a game of two humans has none', () => {
		const t = vsAi();
		expect(t.match.status).toBe('running');
		expect(t.match.seats[1]!.playerId).toBeNull();
		expect(t.ai).not.toBe(t.human);
		const h = harness();
		h.host.push(...TRANSCRIPT);
		expect(h.match.session.aiPlayerId()).toBeNull();
		expect(h.match.session.aiTurn()).toBeNull();
		expect(h.match.concedeAi()).toBe(false);
	});

	it('counts the AI’s own turns, on the play or on the draw, and is null on the human’s', () => {
		const t = vsAi();
		t.turnTo(1, t.ai);
		expect(t.match.session.aiTurn(), 'on the play: turn 1 is its first').toBe(1);
		t.turnTo(2, t.human);
		expect(t.match.session.aiTurn()).toBeNull();
		t.turnTo(3, t.ai);
		expect(t.match.session.aiTurn(), 'on the play: turn 3 is its second').toBe(2);
		t.turnTo(2, t.ai);
		expect(t.match.session.aiTurn(), 'on the draw: turn 2 is its first').toBe(1);
		t.turnTo(4, t.ai);
		expect(t.match.session.aiTurn(), 'on the draw: turn 4 is its second').toBe(2);
	});

	it('ends the game at once as a concede does: the human wins, their board is told the AI lost by conceding, and Forge is sent no act', () => {
		const t = vsAi();
		t.turnTo(4, t.ai);
		const mark = t.sent.length;
		const commands = t.host.commands.length;
		expect(t.match.concedeAi()).toBe(true);
		expect(t.match.status).toBe('over');
		expect(t.match.outcome()).toEqual({ kind: 'won', winner: 0, conceded: true });
		expect(t.sent.slice(mark).map((x) => ({ seat: x.seat, frame: x.envelope.frame }))).toContainEqual({
			seat: 0,
			frame: { kind: 'notify', method: 'finishGame', losers: [t.ai], lost: [{ player: t.ai, reason: 'Conceded' }] },
		});
		expect(t.host.commands.slice(commands).filter((c) => c.t === 'act')).toEqual([]);
		expect(t.logs.find((l) => l.evt === 'ai-conceded')).toMatchObject({ matchId: t.match.id, seat: 1, turn: 4 });
		expect(t.match.session.aiTurn(), 'no game runs').toBeNull();
		expect(t.match.concedeAi(), 'a game that is over has nothing to give up').toBe(false);
	});

	it('not after the human has conceded: that game is theirs to lose', () => {
		const t = vsAi();
		expect(t.match.session.fromClient(0, { kind: 'act', method: 'concede' })).toEqual({ ok: true });
		expect(t.match.concedeAi()).toBe(false);
		expect(t.match.concededBy).toBe(0);
	});
});

/** What the front page's featured pick reads (`featured.ts`): the seconds in which the table changed. */
describe('activity', () => {
	it('counts each second the table changed once, and forgets what is older than the window', () => {
		const { factory, hosts } = replayFactory();
		let now = 1_000_000;
		const registry = createMatchRegistry({ host: factory, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, now: () => now });
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
		const host = hosts[0] as ReplayHost;
		expect(match.activity()).toEqual({ lastAt: null, recent: 0 });
		// The whole opening arrives in one second: many frames, one second of activity.
		host.push(...OPENING);
		expect(match.activity()).toEqual({ lastAt: 1_000_000, recent: 1 });
		now += 5_000;
		host.push(...AFTER_PROBE);
		expect(match.activity()).toEqual({ lastAt: 1_005_000, recent: 2 });
		// The opening's second leaves the window; the later one is still in it.
		now = 1_000_000 + ACTIVITY_WINDOW_MS + 1_000;
		expect(match.activity()).toEqual({ lastAt: 1_005_000, recent: 1 });
		now += 10_000;
		expect(match.activity()).toEqual({ lastAt: null, recent: 0 });
	});
});

describe('the chess clock (MatchSpec.clockMs)', () => {
	function clocked(clockMs: [number, number], now?: () => number, clockStart?: 'ready' | 'seated'): Harness & { told: SeatIdentity[][] } {
		const { factory, hosts } = replayFactory();
		const sent: Harness['sent'] = [];
		const logs: Record<string, unknown>[] = [];
		const told: SeatIdentity[][] = [];
		const registry = createMatchRegistry({
			host: factory,
			log: (e) => logs.push(e),
			overGraceMs: 60_000,
			emit: (_match, seat, envelope) => sent.push({ seat, envelope }),
			seatsChanged: (_match, seats) => told.push(seats),
			// The replay host answers no press: seat 1's coin-toss press would otherwise have its
			// window re-sent after `ACT_SILENCE_MS`, live again, and its clock running.
			actSilenceMs: 10 * 60_000,
			...(now ? { now } : {}),
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], clockMs, ...(clockStart === undefined ? {} : { clockStart }) });
		return { match, host: hosts[0] as ReplayHost, sent, logs, told };
	}

	/** The opening, seat 1's coin-toss bar pressed, then seat 0 parked on a question of its own. */
	function waitingOnSeat0(h: Harness): void {
		h.host.push(...OPENING);
		h.match.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
		h.host.push(PROBE_ASK);
	}

	it('is absent from the roster in a game without one', () => {
		const h = harness();
		for (const identity of h.match.session.seatIdentities()) expect(identity).not.toHaveProperty('clock');
		expect(h.match.clockLeft()).toBeNull();
	});

	it("runs only the seat the game is waiting on, and tells both screens on the roster when it starts and stops", () => {
		vi.useFakeTimers();
		const h = clocked([60_000, 60_000]);
		// Past the new-game grace (its own describe below): this test is about waitedOn, not the grace.
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		waitingOnSeat0(h);
		const [mine, theirs] = h.match.session.seatIdentities();
		expect(mine!.clock?.running).toBe(true);
		expect(theirs!.clock).toEqual({ ms: 60_000, running: false });
		expect(h.told.at(-1)![0]!.clock?.running, 'the start was told').toBe(true);
		vi.advanceTimersByTime(10_000);
		expect(h.match.clockLeft()![1], "seat 1 is not charged for seat 0's question").toBe(60_000);
		expect(h.match.clockLeft()![0]).toBeLessThanOrEqual(50_000);
		h.match.session.fromClient(0, reply((PROBE_ASK.frame as { callId: string }).callId, true));
		const answered = h.match.clockLeft()![0];
		expect(h.told.at(-1)![0]!.clock?.running, 'the stop was told').toBe(false);
		vi.advanceTimersByTime(30_000);
		expect(h.match.clockLeft()![0], 'nothing is charged once it answered').toBe(answered);
	});

	it('flags at zero: the server concedes for the seat, logs it, and the win is a timeout', () => {
		vi.useFakeTimers();
		const h = clocked([20_000, 60_000]);
		// Past the new-game grace: this test is about flagging, not the grace.
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		waitingOnSeat0(h);
		vi.advanceTimersByTime(19_000);
		expect(h.host.commands.some((c) => c.t === 'act' && c.frame.method === 'concede')).toBe(false);
		vi.advanceTimersByTime(2_000);
		expect(h.logs.find((l) => l.evt === 'clock-flag')).toMatchObject({ seat: 0 });
		expect(h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'concede')).toEqual([{ t: 'act', seat: 0, frame: { kind: 'act', method: 'concede' } }]);
		h.host.push({ t: 'gameover', winner: 'Seat 2', losers: [0], lost: [{ player: 0, reason: 'Conceded' }] } as BridgeLine);
		expect(h.match.outcome()).toEqual({ kind: 'won', winner: 1, conceded: true, timedOut: true });
		expect(h.match.clockLeft()).toEqual([0, 60_000]);
	});

	it('flags at zero even when its timer fires a millisecond before the wall clock reaches zero', () => {
		vi.useFakeTimers();
		const h = clocked([20_000, 60_000]);
		// Past the new-game grace: this test is about the timer/wall-clock race, not the grace.
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		waitingOnSeat0(h);
		// Node's timers run on the event loop's own clock, truncated to the millisecond, and `now()` reads
		// `Date.now()`: a timer armed for the 20 000 ms left can fire when the wall clock has moved 19 999.
		vi.setSystemTime(Date.now() - 1);
		vi.advanceTimersByTime(20_000);
		expect(h.match.clockLeft()![0], 'the timer fired with a millisecond still on the clock').toBe(1);
		vi.advanceTimersByTime(5_000);
		expect(h.logs.find((l) => l.evt === 'clock-flag'), 'the seat still flags').toMatchObject({ seat: 0 });
	});

	it('flags at zero when the wall clock reaches zero between the timer reading it and the clock settling', () => {
		vi.useFakeTimers();
		// The timer fires a millisecond early, so its first read sees 1 ms left; the very next read, a
		// moment later in the same callback, sees none. Nothing in between is allowed to lose the flag.
		let fireAt = Number.POSITIVE_INFINITY;
		let early = true;
		const now = (): number => {
			const t = Date.now();
			if (t !== fireAt || !early) return t;
			early = false;
			return t - 1;
		};
		const h = clocked([20_000, 60_000], now);
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		waitingOnSeat0(h);
		expect(h.match.session.seatIdentities()[0]!.clock?.running).toBe(true);
		fireAt = Date.now() + 20_000;
		vi.advanceTimersByTime(25_000);
		expect(early, 'the timer read the clock a millisecond early').toBe(false);
		expect(h.logs.find((l) => l.evt === 'clock-flag'), 'the seat still flags').toMatchObject({ seat: 0 });
		expect(h.host.commands.filter((c) => c.t === 'act' && c.frame.method === 'concede')).toHaveLength(1);
	});

	it("keeps running for a seat that disconnected: being away answers nothing", () => {
		vi.useFakeTimers();
		const h = clocked([60_000, 60_000]);
		// Past the new-game grace: this test is about disconnection, not the grace.
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		h.match.claim(ALICE);
		h.match.claim(BOB);
		waitingOnSeat0(h);
		h.match.seatConnected(0);
		h.match.seatDisconnected(0);
		vi.advanceTimersByTime(45_000);
		expect(h.match.clockLeft()![0]).toBeLessThanOrEqual(15_000);
	});

	it('comes back after a restart with the time its record kept, and runs on from there', () => {
		vi.useFakeTimers();
		const { factory, attach, state } = survivable();
		const deps = { host: factory, attach, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, actSilenceMs: 10 * 60_000 };
		const first = createMatchRegistry(deps).create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], clockMs: [60_000, 60_000] });
		// Past the new-game grace: this test is about handing a match over and taking it back, not the grace.
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		first.claim(ALICE);
		first.claim(BOB);
		state.push(...OPENING);
		first.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
		state.push(PROBE_ASK);
		vi.advanceTimersByTime(5_000);
		expect(first.handOver()).toBe(true);
		const kept = first.clockLeft()!;
		expect(kept[0]).toBeLessThanOrEqual(55_000);
		// The server is down for a minute: that is nobody's time.
		vi.advanceTimersByTime(60_000);
		const next = createMatchRegistry(deps).adopt({ ...recordFor(first, state), clockMs: kept })!;
		expect(next.clockLeft()).toEqual(kept);
		expect(next.session.seatIdentities()[0]!.clock?.running, 'still waiting on seat 0').toBe(true);
		vi.advanceTimersByTime(2_000);
		expect(next.clockLeft()![0]).toBe(kept[0] - 2_000);
	});

	it('time the leader adds keeps a seat about to flag in the game, and both screens are told it', () => {
		vi.useFakeTimers();
		const h = clocked([20_000, 60_000]);
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		waitingOnSeat0(h);
		vi.advanceTimersByTime(15_000);
		const toldBefore = h.told.length;
		expect(h.match.addClockTime(0, 180_000)).toBe(true);
		expect(h.told.length, 'the roster was told the new time').toBe(toldBefore + 1);
		expect(h.told.at(-1)![0]!.clock).toEqual({ ms: 185_000, running: true });
		vi.advanceTimersByTime(10_000);
		expect(h.logs.some((l) => l.evt === 'clock-flag'), 'the old flag timer no longer fires').toBe(false);
		expect(h.match.clockLeft()![0]).toBe(175_000);
		expect(h.logs.find((l) => l.evt === 'clock-changed')).toMatchObject({ left: [185_000, 60_000], paused: false });
		vi.advanceTimersByTime(176_000);
		expect(h.logs.find((l) => l.evt === 'clock-flag'), 'it flags when the added time runs out').toMatchObject({ seat: 0 });
	});

	it('a paused clock charges nobody and flags nobody, reads paused on the roster, and runs on when resumed', () => {
		vi.useFakeTimers();
		const h = clocked([20_000, 60_000]);
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		waitingOnSeat0(h);
		vi.advanceTimersByTime(5_000);
		expect(h.match.pauseClock(true)).toBe(true);
		expect(h.told.at(-1)!.map((s) => s.clock)).toEqual([
			{ ms: 15_000, running: false, paused: true },
			{ ms: 60_000, running: false, paused: true },
		]);
		vi.advanceTimersByTime(60_000);
		expect(h.logs.some((l) => l.evt === 'clock-flag')).toBe(false);
		expect(h.match.clockLeft()).toEqual([15_000, 60_000]);
		expect(h.match.inspect().seats[0]!.clock).toEqual({ ms: 15_000, running: false, paused: true });
		expect(h.match.pauseClock(false)).toBe(true);
		expect(h.told.at(-1)![0]!.clock, 'still waiting on seat 0, so its clock runs again').toEqual({ ms: 15_000, running: true });
		vi.advanceTimersByTime(16_000);
		expect(h.logs.find((l) => l.evt === 'clock-flag')).toMatchObject({ seat: 0 });
	});

	it('a paused clock stays paused through a restore (a failover, a Restart turn), with the time it had', () => {
		vi.useFakeTimers();
		const { factory, hosts } = replayFactory();
		const registry = createMatchRegistry({ host: factory, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, actSilenceMs: 10 * 60_000 });
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], clockMs: [60_000, 60_000] });
		(hosts[0] as ReplayHost).push(...OPENING);
		expect(match.addClockTime(1, 30_000)).toBe(true);
		expect(match.pauseClock(true)).toBe(true);
		const r = (registry.restore(match.id) as Restored).match;
		expect(r.clockPaused).toBe(true);
		expect(r.clockLeft()).toEqual([60_000, 90_000]);
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS + 30_000);
		expect(r.clockLeft()).toEqual([60_000, 90_000]);
	});

	it('a game with no clock, or one that is over, has none to change', () => {
		const h = harness();
		expect(h.match.addClockTime(0, 180_000)).toBe(false);
		expect(h.match.pauseClock(true)).toBe(false);
		const over = clocked([60_000, 60_000]);
		waitingOnSeat0(over);
		over.host.push({ t: 'gameover', winner: 'Seat 2', losers: [0], lost: [{ player: 0, reason: 'Conceded' }] } as BridgeLine);
		expect(over.match.addClockTime(0, 180_000)).toBe(false);
		expect(over.match.pauseClock(true)).toBe(false);
	});

	it('comes back after a restart still paused, when its record says so', () => {
		vi.useFakeTimers();
		const { factory, attach, state } = survivable();
		const deps = { host: factory, attach, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, actSilenceMs: 10 * 60_000 };
		const first = createMatchRegistry(deps).create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], clockMs: [60_000, 60_000] });
		vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
		first.claim(ALICE);
		first.claim(BOB);
		state.push(...OPENING);
		first.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
		state.push(PROBE_ASK);
		expect(first.handOver()).toBe(true);
		const next = createMatchRegistry(deps).adopt({ ...recordFor(first, state), clockMs: [55_000, 60_000], clockPaused: true })!;
		expect(next.clockPaused).toBe(true);
		expect(next.session.seatIdentities()[0]!.clock, 'waited on, and still not running').toEqual({ ms: 55_000, running: false, paused: true });
		vi.advanceTimersByTime(10_000);
		expect(next.clockLeft()).toEqual([55_000, 60_000]);
	});

	it("an ordinary concede is not a timeout", () => {
		const h = clocked([60_000, 60_000]);
		waitingOnSeat0(h);
		h.match.session.fromClient(0, ClientFrameSchema.parse({ kind: 'act', method: 'concede' }));
		h.host.push({ t: 'gameover', winner: 'Seat 2', losers: [0], lost: [{ player: 0, reason: 'Conceded' }] } as BridgeLine);
		expect(h.match.outcome()).toEqual({ kind: 'won', winner: 1, conceded: true });
	});

	/**
	 * The operator, of the flash into the next game of a series: *"the clock
	 * gives a 1-minute grace before it starts running."* A new game's clock does not run at all
	 * for its first {@link NEW_GAME_CLOCK_GRACE_MS}, whatever Forge is waiting on — mutation-tested
	 * by deleting `Match.syncClock`'s override (`match.ts`): every case below then fails, because
	 * the first seat asked starts the clock at once.
	 */
	describe('the new-game clock grace', () => {
		it("does not run a seat the game is waiting on, inside the grace", () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000]);
			waitingOnSeat0(h);
			const [mine] = h.match.session.seatIdentities();
			expect(mine!.clock).toEqual({ ms: 60_000, running: false, grace: true });
			vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS - 1_000);
			expect(h.match.clockLeft()).toEqual([60_000, 60_000]);
			expect(h.match.session.seatIdentities()[0]!.clock?.running, 'still not running, 1s short of the grace').toBe(false);
			expect(h.match.session.seatIdentities()[0]!.clock?.grace, 'still inside the grace, 1s short of its end').toBe(true);
		});

		it("rides the roster's clock as `grace: true` for as long as the grace holds, and is absent (not `false`) once it ends", () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000]);
			waitingOnSeat0(h);
			// Nobody has come to the game: both seats are graced.
			expect(h.match.session.seatIdentities().map((s) => s.clock?.grace)).toEqual([true, true]);
			vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
			expect(h.match.session.seatIdentities().map((s) => s.clock?.grace), 'absent, not `grace: false`, the same shape every other momentary flag here uses').toEqual([undefined, undefined]);
		});

		it("ends for a seat when its player arrives at the game: its clock runs inside the grace, the seat that has not shown up keeps its own", () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000]);
			waitingOnSeat0(h);
			expect(h.match.session.seatIdentities()[0]!.clock, 'seat 0 has not come yet').toEqual({ ms: 60_000, running: false, grace: true });
			// Seat 0's player opens the game: they are at it now.
			h.match.seatConnected(0);
			expect(h.match.session.seatIdentities()[0]!.clock, 'waited on, inside the minute: its clock runs').toMatchObject({ running: true });
			expect(h.match.session.seatIdentities()[1]!.clock, 'seat 1 has not come').toMatchObject({ running: false, grace: true });
			expect(h.match.session.seatIdentities()[0]!.clock).not.toHaveProperty('grace');
			vi.advanceTimersByTime(5_000);
			expect(h.match.clockLeft()![0]).toBeLessThanOrEqual(55_000);
			expect(h.match.clockLeft()![1]).toBe(60_000);
		});

		it('starts the seat the game is waiting on the instant the grace ends', () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000]);
			waitingOnSeat0(h);
			vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS);
			expect(h.match.session.seatIdentities()[0]!.clock?.running, 'the grace ended; the real waitedOn state takes over').toBe(true);
			vi.advanceTimersByTime(5_000);
			expect(h.match.clockLeft()![0]).toBeLessThanOrEqual(55_000);
		});

		it('a game that ends inside the grace never charged either clock', () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000]);
			waitingOnSeat0(h);
			vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS - 1_000);
			h.host.push({ t: 'gameover', winner: 'Seat 1', losers: [1], lost: [{ player: 1, reason: 'Conceded' }] } as BridgeLine);
			expect(h.match.clockLeft()).toEqual([60_000, 60_000]);
		});

		it('a RESTORED game (a JVM take-back) keeps its original startedAt and is not re-graced', () => {
			vi.useFakeTimers();
			const { factory, attach, state } = survivable();
			const deps = { host: factory, attach, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, actSilenceMs: 10 * 60_000 };
			const first = createMatchRegistry(deps).create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], clockMs: [60_000, 60_000] });
			first.claim(ALICE);
			first.claim(BOB);
			// Well past the grace before the server goes down, so the taken-back match's `startedAt` is old.
			vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS + 10_000);
			state.push(...OPENING);
			first.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
			state.push(PROBE_ASK);
			expect(first.handOver()).toBe(true);
			const kept = first.clockLeft()!;
			vi.advanceTimersByTime(60_000);
			const next = createMatchRegistry(deps).adopt({ ...recordFor(first, state), clockMs: kept })!;
			// Taken back past the grace: the clock runs at once, as the pre-existing restart test expects.
			expect(next.session.seatIdentities()[0]!.clock?.running).toBe(true);
			vi.advanceTimersByTime(2_000);
			expect(next.clockLeft()![0]).toBe(kept[0] - 2_000);
		});
	});

	/**
	 * The operator, 2026-11-28: *"either theres a grace period and it starts immediately once your
	 * match is ready, or theres no grace period and the clock doesn't start until both players have
	 * entered their table."* `clockStart: 'seated'` is the second: no clock runs, either seat's, until
	 * every seat's player has been at the game; from then on absence stops nothing.
	 */
	describe("the clock that starts when both players are at the table (clockStart: 'seated')", () => {
		it('runs neither seat while nobody has come, however long past the new-game grace, and reads held on both', () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000], undefined, 'seated');
			waitingOnSeat0(h);
			vi.advanceTimersByTime(10 * NEW_GAME_CLOCK_GRACE_MS);
			expect(h.match.clockLeft()).toEqual([60_000, 60_000]);
			expect(h.match.session.seatIdentities().map((s) => s.clock)).toEqual([
				{ ms: 60_000, running: false, grace: true },
				{ ms: 60_000, running: false, grace: true },
			]);
		});

		it('holds the seat that came while the other has not, and starts the instant a late player arrives', () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000], undefined, 'seated');
			waitingOnSeat0(h);
			h.match.seatConnected(0);
			vi.advanceTimersByTime(5 * NEW_GAME_CLOCK_GRACE_MS);
			expect(h.match.clockLeft(), 'seat 0 is here and waited on, but seat 1 has not come').toEqual([60_000, 60_000]);
			expect(h.match.session.seatIdentities()[0]!.clock).toEqual({ ms: 60_000, running: false, grace: true });
			const toldBefore = h.told.length;
			h.match.seatConnected(1);
			expect(h.told.length, 'both screens are told the clock started').toBeGreaterThan(toldBefore);
			expect(h.told.at(-1)!.map((s) => s.clock)).toEqual([
				{ ms: 60_000, running: true },
				{ ms: 60_000, running: false },
			]);
			vi.advanceTimersByTime(5_000);
			expect(h.match.clockLeft()).toEqual([55_000, 60_000]);
		});

		it('keeps running through a reload and through a long absence once both have been at the table', () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000], undefined, 'seated');
			waitingOnSeat0(h);
			h.match.seatConnected(0);
			h.match.seatConnected(1);
			h.match.seatDisconnected(0);
			vi.advanceTimersByTime(2_000);
			h.match.seatConnected(0);
			expect(h.match.session.seatIdentities()[0]!.clock, 'a reload holds nothing').toEqual({ ms: 58_000, running: true });
			h.match.seatDisconnected(0);
			vi.advanceTimersByTime(20_000);
			expect(h.match.clockLeft()![0], 'being away answers nothing').toBe(38_000);
		});

		it('waits only for the human when the other seat is the AI', () => {
			vi.useFakeTimers();
			const { factory, hosts } = replayFactory();
			const registry = createMatchRegistry({ host: factory, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, actSilenceMs: 10 * 60_000 });
			const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1], ai: true }], clockMs: [60_000, 60_000], clockStart: 'seated' });
			(hosts[0] as ReplayHost).push(...OPENING, PROBE_ASK);
			vi.advanceTimersByTime(2 * NEW_GAME_CLOCK_GRACE_MS);
			expect(match.clockLeft()![0]).toBe(60_000);
			match.seatConnected(0);
			vi.advanceTimersByTime(3_000);
			expect(match.clockLeft()![0]).toBe(57_000);
		});

		it('stays started through a Restart turn, though a player who has stepped away is not at the new game', () => {
			vi.useFakeTimers();
			const { factory, hosts } = replayFactory();
			const registry = createMatchRegistry({ host: factory, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, actSilenceMs: 10 * 60_000 });
			const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], clockMs: [60_000, 60_000], clockStart: 'seated' });
			(hosts[0] as ReplayHost).push(...OPENING);
			match.seatConnected(0);
			match.seatConnected(1);
			match.seatDisconnected(0);
			const r = (registry.restore(match.id) as Restored).match;
			(hosts[1] as ReplayHost).push(...OPENING);
			r.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
			(hosts[1] as ReplayHost).push(PROBE_ASK);
			expect(r.session.seatIdentities()[0]!.clock).toEqual({ ms: 60_000, running: true });
		});

		it('remembers it started, so a server restart takes the match back with the clock running', () => {
			vi.useFakeTimers();
			const { factory, attach, state } = survivable();
			const deps = { host: factory, attach, log: () => undefined, overGraceMs: 60_000, emit: () => undefined, actSilenceMs: 10 * 60_000 };
			const spec = { seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }], clockMs: [60_000, 60_000] as [number, number], clockStart: 'seated' as const };
			const first = createMatchRegistry(deps).create(spec);
			first.claim(ALICE);
			first.claim(BOB);
			first.seatConnected(0);
			first.seatConnected(1);
			state.push(...OPENING);
			first.session.fromClient(1, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
			state.push(PROBE_ASK);
			expect(first.handOver()).toBe(true);
			expect(state.remembered?.clockSeated, 'the record says both were at the table').toBe(true);
			const next = createMatchRegistry(deps).adopt({ ...recordFor(first, state), spec, clockMs: [55_000, 60_000], clockSeated: true })!;
			expect(next.session.seatIdentities()[0]!.clock).toEqual({ ms: 55_000, running: true });
		});
	});

	describe("the clock that starts when the match is ready (clockStart: 'ready')", () => {
		it('is the new-game grace: a seat nobody came to starts when the grace ends', () => {
			vi.useFakeTimers();
			const h = clocked([60_000, 60_000], undefined, 'ready');
			waitingOnSeat0(h);
			vi.advanceTimersByTime(NEW_GAME_CLOCK_GRACE_MS - 1_000);
			expect(h.match.clockLeft()).toEqual([60_000, 60_000]);
			vi.advanceTimersByTime(6_000);
			expect(h.match.clockLeft()![0]).toBe(55_000);
		});
	});
});

describe('take back: restart turn and undo', () => {
	/** Both seats claimed and opened, this turn's snapshot taken; every `restartChanged` kept. */
	function table(opts: { ai?: boolean; lossy?: string[]; snapshotTurn?: (turn: number) => number } = {}) {
		const { factory, hosts } = replayFactory();
		const logs: Record<string, unknown>[] = [];
		const told: RestartState[] = [];
		const registry = createMatchRegistry({
			host: factory,
			log: (e) => logs.push(e),
			overGraceMs: 60_000,
			emit: () => undefined,
			restartChanged: (_m, state) => told.push(state),
		});
		const match = registry.create({ seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1], ai: opts.ai ?? false }] });
		match.claim(ALICE);
		if (opts.ai !== true) match.claim(BOB);
		const host = hosts[0] as ReplayHost;
		host.push(...TRANSCRIPT);
		// The transcript's turn is seat 1's; against the AI (always seat 1) it is made seat 0's.
		if (opts.ai === true) {
			const game = String(((DELTA_TYPE.game << 28) | 1) >>> 0);
			const player = match.seats[0]!.playerId;
			host.push({
				t: 'frame',
				seat: 0,
				frame: { kind: 'notify', method: 'applyDelta', payload: { packet: { seq: 990, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: { [game]: { _type: DELTA_TYPE.game, _id: 1, PlayerTurn: { t: 'int', v: player } } }, events: [] } } },
			} as BridgeLine);
		}
		const turn = match.restartState().turn;
		const active = match.session.activeSeat()?.seat;
		if (active === undefined) throw new Error('the opening names no active human seat');
		host.push({
			t: 'snapshot',
			turn: opts.snapshotTurn?.(turn) ?? turn,
			state: `turn=${turn}\nactivephase=UNTAP\nactivephaseadvance=UPKEEP\n`,
			ms: 1,
			...(opts.lossy === undefined ? {} : { lossy: opts.lossy }),
		});
		return { match, registry, hosts, logs, told, turn, active, other: active === 0 ? 1 : 0 };
	}

	it('the turn\'s snapshot makes it restorable, and the table is told', () => {
		const t = table();
		expect(t.match.status).toBe('running');
		expect(t.turn).toBeGreaterThan(0);
		const state = { matchId: t.match.id, turn: t.turn, ask: null, declined: false, restorable: true, undoable: [] };
		expect(t.match.restartState()).toEqual(state);
		expect(t.told.at(-1)).toEqual(state);
	});

	it('only the seat whose turn it is may ask', () => {
		const t = table();
		const told = t.told.length;
		expect(t.match.restartAct(t.other, 'ask')).toEqual({ ok: false, error: 'not-your-turn' });
		expect(t.told).toHaveLength(told);
	});

	it('an ask is told to the table; a second ask and the asker\'s own answer are refused', () => {
		const t = table();
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: true });
		expect(t.told.at(-1)).toMatchObject({ turn: t.turn, ask: { from: t.active }, declined: false });
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: false, error: 'already-asked' });
		expect(t.match.restartAct(t.active, 'allow')).toEqual({ ok: false, error: 'no-ask' });
		expect(t.registry.get(t.match.id)).toBe(t.match);
	});

	it('allowed, the match starts again from this turn\'s snapshot, under the same id', () => {
		const t = table();
		t.match.restartAct(t.active, 'ask');
		expect(t.match.restartAct(t.other, 'allow')).toEqual({ ok: true });
		const r = t.registry.get(t.match.id);
		expect(r).not.toBe(t.match);
		expect(r?.owners()).toEqual(t.match.owners());
		expect((t.hosts[1] as ReplayHost).spec).toMatchObject({ scenario: t.match.latestSnapshot?.state, skipOpening: true, restore: true });
		expect(t.logs.find((l) => l.evt === 'restart-turn')).toMatchObject({ seat: t.active, turn: t.turn, allowedBy: 'opponent' });
		expect(t.logs.find((l) => l.evt === 'match-restored')).toMatchObject({ from: 'snapshot', turn: t.turn });
	});

	it('declined, nothing restarts and no second ask is taken this turn', () => {
		const t = table();
		t.match.restartAct(t.active, 'ask');
		expect(t.match.restartAct(t.other, 'decline')).toEqual({ ok: true });
		expect(t.told.at(-1)).toMatchObject({ ask: null, declined: true });
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: false, error: 'declined-this-turn' });
		expect(t.registry.get(t.match.id)).toBe(t.match);
	});

	it('unanswered, the ask counts as declined', () => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		const t = table();
		t.match.restartAct(t.active, 'ask');
		vi.advanceTimersByTime(RESTART_ASK_MS);
		expect(t.match.restartState()).toMatchObject({ ask: null, declined: true });
		expect(t.logs.find((l) => l.evt === 'restart-answered')).toMatchObject({ allow: false, why: 'timeout' });
	});

	it('the asker may take it back, and ask again', () => {
		const t = table();
		t.match.restartAct(t.active, 'ask');
		expect(t.match.restartAct(t.other, 'cancel')).toEqual({ ok: false, error: 'no-ask' });
		expect(t.match.restartAct(t.active, 'cancel')).toEqual({ ok: true });
		expect(t.match.restartState()).toMatchObject({ ask: null, declined: false });
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: true });
	});

	it('a turn whose snapshot cannot hold the whole game cannot be restarted', () => {
		const t = table({ lossy: ['emblem'] });
		expect(t.match.restartState().restorable).toBe(false);
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: false, error: 'not-restorable' });
		expect(t.logs.find((l) => l.evt === 'snapshot-lossy')).toMatchObject({ turn: t.turn, kinds: ['emblem'] });
	});

	it('nor a turn the match holds no snapshot of', () => {
		const t = table({ snapshotTurn: (turn) => turn - 1 });
		expect(t.match.restartState().restorable).toBe(false);
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: false, error: 'not-restorable' });
	});

	it('against the AI, the ask is the restart', () => {
		const t = table({ ai: true });
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: true });
		expect(t.registry.get(t.match.id)).not.toBe(t.match);
		expect(t.logs.find((l) => l.evt === 'restart-turn')).toMatchObject({ allowedBy: 'ai' });
	});
	/** The seat's game says it can take an action back, at history `version`: the bridge's `undo` line. */
	function canUndo(t: ReturnType<typeof table>, seat: number, version: number, can = true): void {
		(t.hosts[0] as ReplayHost).push({ t: 'undo', seat, can, version });
	}
	const rewinds = (t: ReturnType<typeof table>) => (t.hosts[0] as ReplayHost).commands.filter((c) => c.t === 'rewind');

	it('undo: a seat with an action to take back is told to the table, and only that seat may ask', () => {
		const t = table();
		expect(t.match.restartAct(t.other, 'ask', 'undo')).toEqual({ ok: false, error: 'nothing-to-undo' });
		canUndo(t, t.other, 4);
		expect(t.told.at(-1)).toMatchObject({ undoable: [t.other] });
		expect(t.match.restartAct(t.active, 'ask', 'undo')).toEqual({ ok: false, error: 'nothing-to-undo' });
		expect(t.match.restartAct(t.other, 'ask', 'undo')).toEqual({ ok: true });
		expect(t.told.at(-1)).toMatchObject({ ask: { from: t.other, kind: 'undo' } });
		expect(t.logs.find((l) => l.evt === 'undo-asked')).toMatchObject({ seat: t.other, version: 4, ai: false });
		expect(rewinds(t)).toEqual([]);
	});

	it('undo allowed: the bridge rewinds the asker at the history it asked about', () => {
		const t = table();
		canUndo(t, t.other, 4);
		t.match.restartAct(t.other, 'ask', 'undo');
		expect(t.match.restartAct(t.other, 'allow')).toEqual({ ok: false, error: 'no-ask' });
		expect(t.match.restartAct(t.active, 'allow')).toEqual({ ok: true });
		expect(rewinds(t)).toEqual([{ t: 'rewind', seat: t.other, version: 4 }]);
		expect(t.logs.find((l) => l.evt === 'undo-answered')).toMatchObject({ seat: t.active, allow: true, why: 'player' });
		expect(t.logs.find((l) => l.evt === 'undo')).toMatchObject({ seat: t.other, version: 4, allowedBy: 'opponent' });
		expect(t.registry.get(t.match.id), 'an undo is no restart').toBe(t.match);
	});

	it('undo declined greys it until the history moves', () => {
		const t = table();
		canUndo(t, t.other, 4);
		t.match.restartAct(t.other, 'ask', 'undo');
		expect(t.match.restartAct(t.active, 'decline')).toEqual({ ok: true });
		expect(rewinds(t)).toEqual([]);
		expect(t.match.restartState()).toMatchObject({ ask: null, undoable: [] });
		expect(t.match.restartAct(t.other, 'ask', 'undo')).toEqual({ ok: false, error: 'nothing-to-undo' });
		canUndo(t, t.other, 5);
		expect(t.match.restartState().undoable).toEqual([t.other]);
	});

	it('an undo ask lapses when the asker acts or a barrier falls', () => {
		const t = table();
		canUndo(t, t.other, 4);
		t.match.restartAct(t.other, 'ask', 'undo');
		canUndo(t, t.other, 4, false);
		expect(t.match.restartState().ask).toBeNull();
		expect(t.logs.find((l) => l.evt === 'undo-cancelled')).toMatchObject({ seat: t.other, why: 'history-moved' });
		expect(t.match.restartAct(t.active, 'allow')).toEqual({ ok: false, error: 'no-ask' });
		expect(rewinds(t)).toEqual([]);
	});

	it('an unanswered undo ask counts as declined', () => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		const t = table();
		canUndo(t, t.other, 4);
		t.match.restartAct(t.other, 'ask', 'undo');
		vi.advanceTimersByTime(RESTART_ASK_MS);
		expect(t.match.restartState()).toMatchObject({ ask: null, undoable: [] });
		expect(t.logs.find((l) => l.evt === 'undo-answered')).toMatchObject({ allow: false, why: 'timeout' });
		expect(rewinds(t)).toEqual([]);
	});

	it('one take-back ask at a time, of either kind', () => {
		const t = table();
		canUndo(t, t.active, 2);
		expect(t.match.restartAct(t.active, 'ask', 'undo')).toEqual({ ok: true });
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: false, error: 'already-asked' });
		expect(t.match.restartAct(t.active, 'cancel')).toEqual({ ok: true });
		expect(t.logs.find((l) => l.evt === 'undo-cancelled')).toMatchObject({ seat: t.active });
		expect(t.match.restartAct(t.active, 'ask')).toEqual({ ok: true });
		expect(t.match.restartAct(t.active, 'ask', 'undo')).toEqual({ ok: false, error: 'already-asked' });
	});

	it('against the AI, the undo ask is the rewind', () => {
		const t = table({ ai: true });
		canUndo(t, t.active, 9);
		expect(t.match.restartAct(t.active, 'ask', 'undo')).toEqual({ ok: true });
		expect(rewinds(t)).toEqual([{ t: 'rewind', seat: t.active, version: 9 }]);
		expect(t.logs.find((l) => l.evt === 'undo')).toMatchObject({ allowedBy: 'ai' });
	});

	it('a seat that rejoins is sent its log in the snapshot, one envelope, not a frame per line', () => {
		const h = harness();
		h.host.push(...OPENING);
		const line = (text: string): BridgeLine => ({ t: 'log', type: 'STACK_ADD', meta: {}, players: [0, 1].map((i) => ({ player: h.match.seats[i]!.playerId!, text, cards: [] })) });
		for (let i = 0; i < 30; i += 1) h.host.push(line(`line ${i}`));
		const snapshot = h.match.session.snapshot(0);
		if ('error' in snapshot) throw new Error(snapshot.error);
		const said = (frames: readonly ServerFrame[]): string[] => frames.filter((f) => f.method === 'message' && (f as { log?: unknown }).log !== undefined).map((f) => (f as { message: string }).message);
		expect(said(snapshot.frames)).toEqual(Array.from({ length: 30 }, (_, i) => `line ${i}`));
		const before = h.sent.length;
		h.match.session.resendAfterSnapshot(0);
		expect(said(h.sent.slice(before).map((s) => s.envelope.frame))).toEqual([]);
	});

	it('a watcher who joins late is sent at most as many log lines as a seat keeps, the newest', () => {
		const t = table();
		const host = t.hosts[0] as ReplayHost;
		const line = (text: string): BridgeLine => ({ t: 'log', type: 'STACK_ADD', meta: {}, players: [0, 1].map((i) => ({ player: t.match.seats[i]!.playerId!, text, cards: [] })) });
		for (let i = 0; i < SAYS_KEPT + 50; i += 1) host.push(line(`line ${i}`));
		const watched = t.match.session.watcherSnapshot();
		if ('error' in watched) throw new Error(watched.error);
		const lines = watched.frames.filter((f) => f.method === 'message').map((f) => (f as { message: string }).message);
		expect(lines).toHaveLength(SAYS_KEPT);
		expect(lines.at(0)).toBe('line 50');
		expect(lines.at(-1)).toBe(`line ${SAYS_KEPT + 49}`);
		expect(watched.frames.some((f) => f.method === 'openView')).toBe(true);
	});

	it('an undo takes back the log lines it cut, on every screen and from what a resync re-sends', () => {
		const t = table();
		const host = t.hosts[0] as ReplayHost;
		const line = (text: string): BridgeLine => ({ t: 'log', type: 'STACK_ADD', meta: {}, players: [0, 1].map((i) => ({ player: t.match.seats[i]!.playerId!, text, cards: [] })) });
		host.push(line('one'), line('two'), line('three'));
		host.push({ t: 'log-truncated', keep: 1 });
		const says = (t.match as unknown as { session: { seats: { says: { message: string; logCut?: number }[] }[] } }).session.seats[0]!.says;
		expect(says.map((f) => f.message).filter((m) => ['one', 'two', 'three'].includes(m))).toEqual(['one']);
		host.push(line('four'));
		expect(says.filter((f) => ['one', 'four'].includes(f.message)).map((f) => (f as { log?: { n?: number } }).log?.n)).toEqual([0, 1]);
	});
});
