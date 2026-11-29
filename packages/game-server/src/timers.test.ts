import { describe, expect, it, vi } from 'vitest';

import { MAX_TIMER_DELAY_MS, timerDelay } from './timers.js';

describe('timerDelay', () => {
	it('leaves a delay a timer can hold alone', () => {
		expect(timerDelay(0)).toBe(0);
		expect(timerDelay(60_000)).toBe(60_000);
		expect(timerDelay(MAX_TIMER_DELAY_MS)).toBe(MAX_TIMER_DELAY_MS);
	});

	/*
	 * The whole point: `setTimeout` keeps its delay in a 32-bit signed int, so anything longer is
	 * CLAMPED TO 1 ms and fires at once — the opposite of what the caller asked for. Prod warned
	 * `TimeoutOverflowWarning: 7776000000 does not fit into a 32-bit signed integer. Timeout
	 * duration was set to 1.` four or five times per boot.
	 */
	it('caps a delay no timer can hold, instead of letting it fire at once', () => {
		const ninetyDays = 90 * 24 * 60 * 60 * 1000;
		expect(ninetyDays, 'the delay prod warned about').toBeGreaterThan(MAX_TIMER_DELAY_MS);
		expect(timerDelay(ninetyDays)).toBe(MAX_TIMER_DELAY_MS);
	});

	it('never hands a timer a negative or absent delay', () => {
		expect(timerDelay(-1)).toBe(0);
		expect(timerDelay(Number.NaN)).toBe(0);
	});

	it('is a delay a real timer keeps', () => {
		vi.useFakeTimers();
		try {
			const warn = vi.spyOn(process, 'emitWarning');
			let fired = false;
			const t = setTimeout(() => {
				fired = true;
			}, timerDelay(90 * 24 * 60 * 60 * 1000));
			vi.advanceTimersByTime(60_000);
			expect(fired, 'a wipe scheduled far out does not happen a minute later').toBe(false);
			expect(warn).not.toHaveBeenCalled();
			clearTimeout(t);
			warn.mockRestore();
		} finally {
			vi.useRealTimers();
		}
	});
});
