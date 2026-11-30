/*
 * The generic local-probe gating and fail-safe-on-throw plumbing is proved in
 * `@hadoku/service-kernel`'s own suite now (w93-K2). This is cardtable's own: what counts as
 * "destroyable work" (a live match, a drafting pod).
 */
import { describe, expect, it } from 'vitest';
import { busyReport, type BusySources } from './busy.ts';

const src = (over: Partial<BusySources> = {}): BusySources => ({ matches: () => [], drafts: () => [], ...over });
const match = (status: string) => ({ id: 'm1', status, seats: [{}, {}] });

describe('busyReport: destroyable work only', () => {
	it('idle server is idle', () => expect(busyReport(src())).toEqual({ busy: false, count: 0, runs: [] }));
	it('starting and running matches are busy', () => {
		for (const s of ['starting', 'running']) expect(busyReport(src({ matches: () => [match(s)] })).busy).toBe(true);
	});
	it('a running match nobody is at (every seat gone past the grace) is not busy; starting still is', () => {
		const at = (status: string, here: boolean) => ({ ...match(status), anyoneHere: () => here });
		expect(busyReport(src({ matches: () => [at('running', false)] })).busy).toBe(false);
		expect(busyReport(src({ matches: () => [at('running', true)] })).busy).toBe(true);
		expect(busyReport(src({ matches: () => [at('starting', false)] })).busy).toBe(true);
	});
	it('finished matches are not', () => {
		for (const s of ['over', 'failed', 'stopped']) expect(busyReport(src({ matches: () => [match(s)] })).busy).toBe(false);
	});
	it('a drafting pod is busy, a complete one is not', () => {
		expect(busyReport(src({ drafts: () => [{ id: 'd', status: 'drafting', packNumber: 2, pickNumber: 7 }] })).runs[0].label).toBe('pack 2 pick 7');
		expect(busyReport(src({ drafts: () => [{ id: 'd', status: 'complete' }] })).busy).toBe(false);
	});
	it('never carries a display name', () => {
		const r = busyReport(src({ matches: () => [{ ...match('running'), seats: [{ name: 'alice' }, { name: 'bob' }] }] }));
		expect(JSON.stringify(r)).not.toMatch(/alice|bob/);
	});
});
