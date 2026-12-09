/*
 * The Match unit harness: one two-seat match on a replay host, built once for every
 * socket-free Match test.
 *
 * `harness()` records what the match emits (`sent`), logs (`logs`) and tells about phase
 * stops (`stops`), and holds a finished game over for a minute (`overGraceMs`) so a case can
 * read it after the end. A case adds or replaces any registry dep it is about; `open: true`
 * plays the transcript's opening, both seats, up to its first ask.
 */

import { expect } from 'vitest';
import { ClientFrameSchema, type ServerFrame } from '@hadoku/forge-wire';
import type { ServerEnvelope } from '@hadoku/shared';

import type { BridgeLine } from './bridge-protocol.js';
import type { ForgeMatchSpec } from './forge-spec.js';
import { loadTranscript, replayFactory, type ReplayHost } from './fixtures/transcript.js';
import { createMatchRegistry, type Match, type MatchRegistry } from './match.js';
import type { RegistryDeps } from './match/registry.js';

/** Every `phaseStopChanged` the match made, in order. */
export type StopsTold = { seat: number; phase: string | null }[];

export interface Harness {
	match: Match;
	host: ReplayHost;
	/** Every host the registry started, the match's first one at 0. */
	hosts: ReplayHost[];
	registry: MatchRegistry;
	sent: { seat: number; envelope: ServerEnvelope }[];
	logs: Record<string, unknown>[];
	stops: StopsTold;
}

/** Two human seats with no decks: the transcript's own table. */
export const TWO_HUMANS = {
	seats: [
		{ name: 'Seat 1', ai: false, deck: null },
		{ name: 'Seat 2', ai: false, deck: null },
	],
} as const;

const TRANSCRIPT = loadTranscript();

/** Where the probe's ask sits: the transcript's first ask. */
export const PROBE_AT = TRANSCRIPT.findIndex((l) => l.t === 'frame' && (l.frame as { kind: string }).kind === 'ask');
/** The probe's ask: the first ask in the transcript, right after {@link OPENING}. */
export const PROBE_ASK = TRANSCRIPT[PROBE_AT] as Extract<BridgeLine, { t: 'frame' }>;
/** The transcript up to (not including) its first ask: the opening, both seats. */
export const OPENING: readonly BridgeLine[] = TRANSCRIPT.slice(0, PROBE_AT);
/** Everything the transcript plays after the probe's ask. */
export const AFTER_PROBE: readonly BridgeLine[] = TRANSCRIPT.slice(PROBE_AT + 1);

export function harness(deps: Partial<RegistryDeps> = {}, { open = false, spec }: { open?: boolean; spec?: ForgeMatchSpec } = {}): Harness {
	const { factory, hosts } = replayFactory();
	const sent: Harness['sent'] = [];
	const logs: Harness['logs'] = [];
	const stops: StopsTold = [];
	const registry = createMatchRegistry({
		host: factory,
		log: (e) => logs.push(e),
		overGraceMs: 60_000,
		emit: (_match, seat, envelope) => sent.push({ seat, envelope }),
		phaseStopChanged: (_match, seat, phase) => stops.push({ seat, phase }),
		...deps,
	});
	const match = registry.create(spec ?? { seats: [{ ...TWO_HUMANS.seats[0] }, { ...TWO_HUMANS.seats[1] }] });
	const host = hosts[0] as ReplayHost;
	if (open) host.push(...OPENING);
	return { match, host, hosts, registry, sent, logs, stops };
}

export function envelopesFor(h: Harness, seat: number): ServerEnvelope[] {
	return h.sent.filter((s) => s.seat === seat).map((s) => s.envelope);
}

export function framesFor(h: Harness, seat: number): ServerFrame[] {
	return envelopesFor(h, seat).map((e) => e.frame);
}

/** One bridge frame line; `input` is the id of the Forge input it was shown for, as `PlayBridge.java`'s `frame` tags it. */
export function push(h: Harness, seat: number, frame: ServerFrame | Record<string, unknown>, input?: number): void {
	pushFrames(h, [seat, frame, input]);
}

/** A frame line as {@link pushFrames} takes it: its seat, the frame, and the input it was shown for, if Forge named one. */
export type FrameArgs = readonly [seat: number, frame: ServerFrame | Record<string, unknown>, input?: number];

/** Several bridge frame lines as one batch (one `host.push`, in order), each written as {@link push} writes it. */
export function pushFrames(h: Pick<Harness, 'host'>, ...frames: FrameArgs[]): void {
	h.host.push(...frames.map(([seat, frame, input]) => ({ t: 'frame', seat, frame, ...(input === undefined ? {} : { input }) }) as never));
}

/** The card {@link castOwn} casts; a payment prompt naming it after the cast is the seat's own. */
export const OWN_CARD = 67;

/** The seat's own cast of {@link OWN_CARD}: Forge offers its two abilities and the seat's browser picks the first. */
export function castOwn(h: Harness, seat: number): void {
	const before = framesFor(h, seat).length;
	push(h, seat, {
		kind: 'ask',
		callId: `cast-${seat}`,
		method: 'getAbilityToPlay',
		hostCard: { kind: 'card', id: OWN_CARD },
		abilities: [
			{ kind: 'spellAbility', id: 9001 },
			{ kind: 'spellAbility', id: 9002 },
		],
		triggerEvent: null,
	});
	const ask = framesFor(h, seat)
		.slice(before)
		.find((f) => f.kind === 'ask' && f.method === 'getAbilityToPlay');
	if (ask === undefined || ask.kind !== 'ask') throw new Error('the ability ask never reached the seat');
	const reply = ClientFrameSchema.parse({ kind: 'reply', callId: ask.callId, method: 'getAbilityToPlay', result: { kind: 'spellAbility', id: 9001 } });
	expect(h.match.session.fromClient(seat, reply)).toEqual({ ok: true });
}
