/**
 * A window is read once: the session turns what the seat was last told into `PromptFacts` one time,
 * and every decider that runs on the window, and the window's own kind, decide on that read. Driven
 * by the recorded transcript's opening (`fixtures/bridge-two-seats.ndjson`), as `match.test.ts` is,
 * and reaching the game only through `match.session`.
 */

import { describe, expect, it, vi } from 'vitest';
import { ClientFrameSchema } from '@hadoku/forge-wire';

import { readPromptFacts } from '../auto.js';
import { loadTranscript, replayFactory } from '../fixtures/transcript.js';
import { createMatchRegistry } from '../match.js';

vi.mock('../auto.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../auto.js')>();
	return { ...actual, readPromptFacts: vi.fn(actual.readPromptFacts) };
});

const reads = vi.mocked(readPromptFacts);

const SEAT = 1;
const TRANSCRIPT = loadTranscript();
/** Everything before the transcript's first ask: both seats open, seat 1's coin-toss bar live. */
const OPENING = TRANSCRIPT.slice(
	0,
	TRANSCRIPT.findIndex((l) => l.t === 'frame' && (l.frame as { kind: string }).kind === 'ask'),
);
/** The other seat's upkeep: outside every stop, so the server passes it for the seat. */
const UPKEEP = 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Upkeep step\nStack: Empty';
/** The other seat's main phase: a stop, so the seat is shown it. */
const MAIN = 'Priority: Seat 2\nTurn: 1 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty';

function opened() {
	const { factory, hosts } = replayFactory();
	const logs: Record<string, unknown>[] = [];
	const registry = createMatchRegistry({ host: factory, log: (e) => logs.push(e), overGraceMs: 60_000, emit: () => undefined });
	const match = registry.create({
		seats: [
			{ name: 'Seat 1', ai: false, deck: null },
			{ name: 'Seat 2', ai: false, deck: null },
		],
	});
	const host = hosts[0]!;
	host.push(...OPENING);
	// The opening leaves the coin-toss bar live: closed as the seat's browser would.
	match.session.fromClient(SEAT, ClientFrameSchema.parse({ kind: 'act', method: 'selectButtonOk' }));
	/** One priority window as Forge sends it (its offer, its prompt, its bar); returns how many times the facts were read while it was decided. */
	const priorityWindow = (message: string): number => {
		host.push(
			{ t: 'frame', seat: SEAT, frame: { kind: 'notify', method: 'clearWeaklySelectable' } },
			{ t: 'frame', seat: SEAT, frame: { kind: 'notify', method: 'setWeaklySelectable', cards: [{ kind: 'card', id: 46 }] } },
			{ t: 'frame', seat: SEAT, frame: { kind: 'notify', method: 'showPromptMessage', player: { kind: 'player', id: SEAT }, message, card: null } },
		);
		reads.mockClear();
		host.push({
			t: 'frame',
			seat: SEAT,
			frame: { kind: 'notify', method: 'updateButtons', owner: { kind: 'player', id: SEAT }, label1: 'OK', label2: 'Cancel', enable1: true, enable2: false, focus1: true },
		});
		return reads.mock.calls.length;
	};
	const decisions = (): unknown[] =>
		logs.filter((l) => l.evt === 'prompt-withheld' || l.evt === 'prompt-forwarded').map((l) => ({ kind: l.kind, why: l.why }));
	return { priorityWindow, decisions };
}

describe('a window is read once', () => {
	it('reads the facts once for a window every decider runs on, and the window it shows the seat', () => {
		const m = opened();
		expect(m.priorityWindow(MAIN)).toBe(1);
		expect(m.decisions().at(-1)).toEqual({ kind: 'priority', why: 'kept' });
	});

	it('reads the facts once for a window it passes for the seat', () => {
		const m = opened();
		expect(m.priorityWindow(UPKEEP)).toBe(1);
		expect(m.decisions().at(-1)).toEqual({ kind: 'priority', why: 'auto-pass' });
	});

	it('decides each window on its own read: a passed upkeep, then a main phase shown, then an upkeep passed again', () => {
		const m = opened();
		const before = m.decisions().length;
		m.priorityWindow(UPKEEP);
		m.priorityWindow(MAIN);
		m.priorityWindow(UPKEEP);
		expect(m.decisions().slice(before)).toEqual([
			{ kind: 'priority', why: 'auto-pass' },
			{ kind: 'priority', why: 'kept' },
			{ kind: 'priority', why: 'auto-pass' },
		]);
	});
});
