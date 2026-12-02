import { describe, expect, it } from 'vitest';
import { DELTA_TYPE, safeParseServerFrame, type ServerFrame } from '@hadoku/forge-wire';
import type { ServerEnvelope } from '@hadoku/shared';

import { createArtIds } from '../art-ids.js';
import type { BridgeLine } from '../bridge-protocol.js';
import { loadTranscript, rawStatesOf, replayFactory, type ReplayHost } from '../fixtures/transcript.js';
import { createMatchRegistry } from '../match.js';
import { watcherStreamOf } from '../recording/rebuild.js';
import type { StateFrame } from '../visibility.js';
import { WATCHER_SEAT } from './forge-session.js';
import { createWatcherChannel, createWatcherGate, endsTheTable, isWatcherState } from './watcher-channel.js';

type Frame = { method: string; matchEnded?: boolean; n?: number };

const gateOf = () => createWatcherGate((frame: Frame) => frame);
const methods = (frames: readonly Frame[]) => frames.map((f) => (f.n === undefined ? f.method : `${f.method}#${f.n}`));

describe('the watcher gate', () => {
	it('sends openView first, and the state that came before it straight after, in order', () => {
		const gate = gateOf();
		expect(gate({ method: 'setGameView', n: 1 })).toEqual([]);
		expect(gate({ method: 'applyDelta', n: 2 })).toEqual([]);
		expect(methods(gate({ method: 'openView' }))).toEqual(['openView', 'setGameView#1', 'applyDelta#2']);
		expect(methods(gate({ method: 'applyDelta', n: 3 }))).toEqual(['applyDelta#3']);
		expect(methods(gate({ method: 'setGameView', n: 4 }))).toEqual(['setGameView#4']);
	});

	it("passes the game's end and the match-ended notice once each", () => {
		const gate = gateOf();
		gate({ method: 'openView' });
		const ended = { method: 'showErrorDialog', matchEnded: true };
		expect(methods(gate({ method: 'finishGame' }))).toEqual(['finishGame']);
		expect(gate({ method: 'finishGame' })).toEqual([]);
		expect(gate(ended)).toEqual([ended]);
		expect(gate(ended)).toEqual([]);
	});

	it("passes nothing else of the seat's: no input, no other dialog, no end before openView", () => {
		const gate = gateOf();
		expect(gate({ method: 'finishGame' })).toEqual([]);
		gate({ method: 'openView' });
		for (const method of ['showPromptMessage', 'updateButtons', 'setSelectables', 'getChoices', 'message', 'showErrorDialog']) expect(gate({ method }), method).toEqual([]);
	});

	it('carries what it is given, so a rebuild keeps each frame its own time', () => {
		const gate = createWatcherGate((x: { frame: Frame; at: number }) => x.frame);
		gate({ frame: { method: 'setGameView' }, at: 5 });
		expect(gate({ frame: { method: 'openView' }, at: 9 }).map((x) => x.at)).toEqual([9, 5]);
	});

	it('names the state frames a watcher projects and the frames that end the table', () => {
		expect(['setGameView', 'applyDelta', 'openView', 'finishGame'].map((method) => isWatcherState({ method }))).toEqual([true, true, false, false]);
		expect(endsTheTable({ method: 'finishGame' })).toBe(true);
		expect(endsTheTable({ method: 'showErrorDialog', matchEnded: true } as Frame)).toBe(true);
		expect(endsTheTable({ method: 'showErrorDialog' })).toBe(false);
	});
});

/** The transcript's opening, both seats, up to its first ask: no turn has begun, so the first human seat is the one watched. */
const TRANSCRIPT = loadTranscript();
const OPENING = TRANSCRIPT.slice(0, TRANSCRIPT.findIndex((l) => l.t === 'frame' && (l.frame as { kind: string }).kind === 'ask'));
const SPEC = {
	seats: [
		{ name: 'Seat 1', ai: false, deck: null },
		{ name: 'Seat 2', ai: false, deck: null },
	],
};

/** A channel fed the opening as live play feeds it: each seat's frames, its player named by its `openView`. */
function fedChannel() {
	const sent: ServerEnvelope[] = [];
	const seats = SPEC.seats.map((s) => ({ ai: s.ai, playerId: null as number | null }));
	const channel = createWatcherChannel({ matchId: 'm', epoch: 'e', art: createArtIds(null), seats: () => seats, emit: (envelope) => sent.push(envelope) });
	for (const l of OPENING) {
		if (l.t !== 'frame') continue;
		const parsed = safeParseServerFrame(l.frame);
		if (!parsed.ok) continue;
		if (parsed.value.method === 'openView') seats[l.seat]!.playerId = (parsed.value as unknown as Extract<StateFrame, { method: 'openView' }>).payload.myPlayers[0] ?? null;
		channel.tell(l.seat, parsed.value);
	}
	return { channel, sent, seats, watched: 0 };
}

/** A card of the opening nobody at the table can see: a library card. */
function hiddenCard(channel: ReturnType<typeof fedChannel>['channel']): number {
	const board = rawStatesOf(OPENING, 0).at(-1)!;
	const id = [...board.values()].filter((o) => o._type === DELTA_TYPE.card).map((o) => o._id as number).find((card) => channel.projector.visibilityOf(card) === 'hidden');
	if (id === undefined) throw new Error('the transcript has no hidden card');
	return id;
}

const logLine = (players: readonly (number | null)[], text: string, cards: number[] = []): Extract<BridgeLine, { t: 'log' }> => ({
	t: 'log',
	type: 'STACK_ADD',
	meta: {},
	players: players.map((player) => ({ player: player!, text, cards: cards.map((id) => ({ id, name: `Card ${id}` })) })),
});
const logs = (sent: readonly ServerEnvelope[]) => sent.map((e) => e.frame as ServerFrame & { log?: { n?: number }; logCut?: number; message?: string }).filter((f) => f.method === 'message');
const reveal = (callId: string, ids: number[]) =>
	({ kind: 'ask', callId, method: 'getChoices', message: 'Revealed', min: -1, max: -1, choices: ids.map((id, i) => ({ key: `c${i}`, label: `Card ${id}`, ref: { kind: 'card', id } })), selected: [] }) as ServerFrame;

describe('the watcher channel', () => {
	it('holds a log line until the board shows its card, then sends it', () => {
		const { channel, sent, seats, watched } = fedChannel();
		const card = hiddenCard(channel);
		const players = seats.map((s) => s.playerId);
		expect(channel.log(logLine(players, 'Seen at once'))).toBe(0);
		expect(channel.log(logLine(players, 'Names a hidden card', [card]))).toBe(1);
		expect(logs(sent).map((f) => f.message)).toEqual(['Seen at once']);
		channel.shown(watched, [card]);
		expect(logs(sent).map((f) => f.message)).toEqual(['Seen at once', 'Names a hidden card']);
		expect(logs(sent).map((f) => f.log?.n)).toEqual([0, 1]);
	});

	it('a cut drops the cut lines it holds, tells the watchers to drop the rest, and numbers the next line from the cut', () => {
		const { channel, sent, seats, watched } = fedChannel();
		const card = hiddenCard(channel);
		const players = seats.map((s) => s.playerId);
		channel.log(logLine(players, 'Kept'));
		channel.log(logLine(players, 'Taken back while held', [card]));
		channel.cut(1);
		channel.shown(watched, [card]);
		channel.release();
		expect(logs(sent).map((f) => f.message ?? f.logCut)).toEqual(['Kept', '']);
		expect(logs(sent).at(-1)?.logCut).toBe(1);
		expect(channel.log(logLine(players, 'After the undo'))).toBe(1);
		const kept = channel.snapshot().frames.filter((f) => f.method === 'message').map((f) => (f as { message: string; logCut?: number }).logCut ?? (f as { message: string }).message);
		expect(kept, 'a snapshot carries the cut after the line it keeps').toEqual(['Kept', 1, 'After the undo']);
	});

	it('revealOver closes the open reveal once, on its own frame', () => {
		const { channel, sent, watched } = fedChannel();
		const frame = reveal('x-shown', [1]);
		channel.tell(watched, frame, { displayOnly: true });
		expect(sent.at(-1)).toMatchObject({ frame, displayOnly: true });
		const before = sent.length;
		channel.revealOver('x-other');
		expect(sent.length).toBe(before);
		channel.revealOver('x-shown');
		expect(sent.slice(before)).toEqual([expect.objectContaining({ frame, revealOver: 'x-shown' })]);
		expect(sent.at(-1)?.displayOnly).toBeUndefined();
		channel.revealOver('x-shown');
		expect(sent.length).toBe(before + 1);
		expect(channel.snapshot().frames.some((f) => f.kind === 'ask'), 'a reveal is not kept for a late joiner').toBe(false);
	});

	it('the same input lines give the same frames whether fed live or by the rebuild', () => {
		const { factory, hosts } = replayFactory();
		const live: ServerEnvelope[] = [];
		const registry = createMatchRegistry({ host: factory, log: () => undefined, overGraceMs: 60_000, emit: (_m, seat, envelope) => (seat === WATCHER_SEAT ? live.push(envelope) : undefined) });
		const match = registry.create({ seats: [{ ...SPEC.seats[0]! }, { ...SPEC.seats[1]! }] });
		const host = hosts[0] as ReplayHost;
		host.push(...OPENING);
		const { channel, seats, watched } = fedChannel();
		const card = hiddenCard(channel);
		const players = seats.map((s) => s.playerId);
		const message = (seat: number, text: string): BridgeLine => ({ t: 'frame', seat, frame: { kind: 'notify', method: 'message', message: text, title: '' } });
		const rest: BridgeLine[] = [
			logLine(players, 'Seen at once'),
			logLine(players, 'Names a hidden card', [card]),
			message(0, 'Seat 0 rolls a 4'),
			message(1, 'Seat 1 rolls a 2'),
			{ t: 'frame', seat: watched, frame: reveal('x-reveal', [card]) },
			{ t: 'frame', seat: watched, frame: { kind: 'ask', callId: 'x-next', method: 'showConfirmDialog', message: 'Keep going?', title: '', yesButtonText: 'Yes', noButtonText: 'No', defaultYes: true } },
			logLine(players, 'Taken back'),
			{ t: 'log-truncated', keep: 2 },
			logLine(players, 'After the undo'),
			{ t: 'gameover', winner: 'Seat 1', losers: [players[1]!] },
		];
		host.push(...rest);
		expect(match.status).toBe('over');
		const rebuilt = watcherStreamOf('m', SPEC, [...OPENING, ...rest].map((line, at) => ({ line, at })), createArtIds(null)).map((l) => l.env as ServerEnvelope);
		const bare = (envs: readonly ServerEnvelope[]) => envs.map(({ cursor: _cursor, matchId: _matchId, ...rest }) => rest);
		expect(logs(live).map((f) => f.message ?? f.logCut), 'not vacuous: the live channel carries the log, a message, the cut').toEqual(['Seen at once', 'Seat 0 rolls a 4', 'Names a hidden card', 'Taken back', '', 'After the undo']);
		expect(live.some((e) => e.revealOver === 'x-reveal')).toBe(true);
		expect(live.at(-1)?.frame.method).toBe('finishGame');
		expect(bare(rebuilt)).toEqual(bare(live));
	});
});
