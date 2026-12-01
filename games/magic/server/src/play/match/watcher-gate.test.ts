import { describe, expect, it } from 'vitest';

import { createWatcherGate, endsTheTable, isWatcherState } from './watcher-gate.js';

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
