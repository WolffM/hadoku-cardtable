/**
 * Where a game's reports go: the config's game-stats mount when it names one, and otherwise
 * prefs-client's own default, so the store follows a prefs-client bump instead of a pinned mount.
 * And whether they go at all: only prod reports, though PPE holds the same service key.
 */
import { describe, expect, it, vi } from 'vitest';
import type { MatchReport, RecordMatchOptions } from '@wolffm/prefs-client/games';

const calls: RecordMatchOptions[] = [];
vi.mock('@wolffm/prefs-client/games', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolffm/prefs-client/games')>()),
	recordMatch: async (opts: RecordMatchOptions, report: MatchReport) => {
		calls.push(opts);
		return { matchId: report.matchId, duplicate: false, ratings: {} };
	},
}));

const { statsReporterFor } = await import('./reporter.ts');

const REPORT: MatchReport = { matchId: 'm-base-0001', roomId: 'r1', endedAt: 1, attrs: {}, counters: {}, seats: [] };

async function optionsFor(gameStatsBaseUrl: string | undefined): Promise<RecordMatchOptions> {
	calls.length = 0;
	// A whole config always carries the prefs mount too; the reporter must not borrow it.
	const config = { serviceKey: 'k', prefsBaseUrl: 'https://hadoku.me/prefs', gameStatsBaseUrl, site: 'prod' };
	const reporter = statsReporterFor(config, 'TOY_SERVICE_KEY', 'toy', () => {});
	reporter.report(REPORT);
	await reporter.idle();
	expect(calls).toHaveLength(1);
	return calls[0]!;
}

describe('statsReporterFor: the store it reports to', () => {
	it('passes no baseUrl when the config names no game-stats mount, so prefs-client’s default decides', async () => {
		const opts = await optionsFor(undefined);
		expect(opts).toEqual({ gameId: 'toy', serviceKey: 'k' });
		expect('baseUrl' in opts).toBe(false);
	});

	it('passes the config’s game-stats mount when it names one', async () => {
		expect(await optionsFor('http://127.0.0.1:9/stand-in')).toEqual({ gameId: 'toy', serviceKey: 'k', baseUrl: 'http://127.0.0.1:9/stand-in' });
	});
});

describe('statsReporterFor: only prod reports', () => {
	for (const site of ['ppe', '/elsewhere']) {
		it(`sends nothing from ${site}, with the key in hand, and says why once`, async () => {
			calls.length = 0;
			const lines: Record<string, unknown>[] = [];
			const reporter = statsReporterFor({ serviceKey: 'k', gameStatsBaseUrl: undefined, site }, 'TOY_SERVICE_KEY', 'toy', (line) => lines.push(line));
			expect(reporter.enabled).toBe(false);
			reporter.report(REPORT);
			reporter.report({ ...REPORT, matchId: 'm-base-0002' });
			await reporter.idle();
			expect(calls).toEqual([]);
			expect(lines).toEqual([{ evt: 'stats-disabled', reason: `this instance is ${site}, not prod` }]);
		});
	}
});

describe('createConfig: GAME_STATS_BASE_URL', () => {
	it('is unset unless the env names it, and never borrows PREFS_BASE_URL', async () => {
		const { createConfig } = await import('../config.ts');
		const read = (env: Record<string, string>) => createConfig({ envPrefix: 'TOY', env, root: '/tmp' });
		expect(read({ TOY_PREFS_BASE_URL: 'http://p/prefs' }).gameStatsBaseUrl).toBeUndefined();
		expect(read({ TOY_GAME_STATS_BASE_URL: 'http://s/game-stats' }).gameStatsBaseUrl).toBe('http://s/game-stats');
	});
});
