import { describe, expect, it } from 'vitest';
import { keyedQueue, serialQueue } from './serial-queue.ts';

/** A step the test finishes by hand, recording when it starts. */
function gate(log: string[], name: string) {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => (open = resolve));
	const step = async (): Promise<string> => {
		log.push(`start ${name}`);
		await opened;
		log.push(`end ${name}`);
		return name;
	};
	return { step, open };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('serialQueue', () => {
	it('runs one step at a time, in call order, each answering its own caller', async () => {
		const inTurn = serialQueue();
		const log: string[] = [];
		const a = gate(log, 'a');
		const b = gate(log, 'b');
		const first = inTurn(a.step);
		const second = inTurn(b.step);
		await settle();
		expect(log).toEqual(['start a']);
		b.open();
		a.open();
		await expect(first).resolves.toBe('a');
		await expect(second).resolves.toBe('b');
		expect(log).toEqual(['start a', 'end a', 'start b', 'end b']);
	});

	it('goes on after a failed step, whose failure reaches its own caller only', async () => {
		const inTurn = serialQueue();
		const failed = inTurn(() => Promise.reject(new Error('disk full')));
		const next = inTurn(() => Promise.resolve('written'));
		await expect(failed).rejects.toThrow('disk full');
		await expect(next).resolves.toBe('written');
	});
});

describe('keyedQueue', () => {
	it('runs steps for different keys at once, and a step for one key after the earlier one', async () => {
		const inTurn = keyedQueue();
		const log: string[] = [];
		const a1 = gate(log, 'a1');
		const b1 = gate(log, 'b1');
		const a2 = gate(log, 'a2');
		const runs = [inTurn(['a'], a1.step), inTurn(['b'], b1.step), inTurn(['a'], a2.step)];
		await settle();
		expect(log).toEqual(['start a1', 'start b1']);
		a1.open();
		b1.open();
		a2.open();
		await Promise.all(runs);
		expect(log.indexOf('start a2')).toBeGreaterThan(log.indexOf('end a1'));
	});

	it('runs a step with several keys after every earlier step for each of them', async () => {
		const inTurn = keyedQueue();
		const log: string[] = [];
		const a = gate(log, 'a');
		const b = gate(log, 'b');
		const both = gate(log, 'both');
		const runs = [inTurn(['a'], a.step), inTurn(['b'], b.step), inTurn(['a', 'b'], both.step)];
		both.open();
		await settle();
		expect(log).toEqual(['start a', 'start b']);
		a.open();
		await settle();
		expect(log).toEqual(['start a', 'start b', 'end a']);
		b.open();
		await Promise.all(runs);
		expect(log.slice(-3)).toEqual(['end b', 'start both', 'end both']);
	});

	it('goes on after a failed step, whose failure reaches its own caller only', async () => {
		const inTurn = keyedQueue();
		const failed = inTurn(['a'], () => Promise.reject(new Error('disk full')));
		const next = inTurn(['a'], () => Promise.resolve('written'));
		await expect(failed).rejects.toThrow('disk full');
		await expect(next).resolves.toBe('written');
	});

	it('forgets a key once nothing for it is waiting or running', async () => {
		const inTurn = keyedQueue();
		const log: string[] = [];
		const a = gate(log, 'a');
		const run = inTurn(['a', 'b'], a.step);
		expect(inTurn.busyKeys()).toBe(2);
		a.open();
		await run;
		await settle();
		expect(inTurn.busyKeys()).toBe(0);
		await inTurn(['c'], () => Promise.reject(new Error('lost'))).catch(() => undefined);
		await settle();
		expect(inTurn.busyKeys()).toBe(0);
	});
});
