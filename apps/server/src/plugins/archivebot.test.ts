/*
 * Only prod talks to ArchiveBot, though PPE's wrapper hands it the same secret: the settings every
 * ArchiveBot reader takes (the release announce, the Discord calendar, the #general snapshot) carry
 * the secret on prod alone, and without it each of them sends nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { closeListened, listenApp } from '@hadoku/game-server/listen.testing';
import type { SiteState } from '@hadoku/game-server/room-site';

const VARS = ['CARDTABLE_BASE_PREFIX', 'ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET', 'CARDTABLE_ARCHIVEBOT_URL'] as const;
const saved = VARS.map((name) => process.env[name]);

afterEach(async () => {
	VARS.forEach((name, i) => {
		if (saved[i] === undefined) delete process.env[name];
		else process.env[name] = saved[i];
	});
	await closeListened();
});

/** The settings the `config` phase leaves for every reader, on an instance at `prefix` that holds the secret. */
async function settingsAt(prefix: string | undefined, archivebotUrl: string): Promise<SiteState['archivebot']> {
	if (prefix === undefined) delete process.env.CARDTABLE_BASE_PREFIX;
	else process.env.CARDTABLE_BASE_PREFIX = prefix;
	process.env.ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET = 'the-vault-secret';
	process.env.CARDTABLE_ARCHIVEBOT_URL = archivebotUrl;
	// A fresh module graph, so the lazily built CONFIG reads this case's prefix.
	vi.resetModules();
	const { archivebotPlugin } = await import('./archivebot.ts');
	const state = {} as SiteState;
	await archivebotPlugin.setup({ state } as Parameters<typeof archivebotPlugin.setup>[0]);
	return state.archivebot;
}

/** A stand-in ArchiveBot that answers every call and counts them. */
async function archivebot(): Promise<{ url: string; calls: string[] }> {
	const calls: string[] = [];
	const { base } = await listenApp((req, res) => {
		calls.push(req.url ?? '');
		res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true,"messageId":"1"}');
	});
	return { url: base, calls };
}

describe('archivebotPlugin: only prod holds the secret', () => {
	it('keeps the secret on prod, whose wrapper sets no prefix', async () => {
		expect((await settingsAt(undefined, 'http://archivebot.invalid')).secret).toBe('the-vault-secret');
	});

	for (const prefix of ['/cardtable-ppe', '/elsewhere']) {
		it(`withholds it at ${prefix}, so the release announce posts nothing there`, async () => {
			const bot = await archivebot();
			const settings = await settingsAt(prefix, bot.url);
			expect(settings).toEqual({ secret: '', url: bot.url });

			const { announceRelease } = await import('./announce.ts');
			const entries: Record<string, unknown>[] = [];
			await announceRelease({
				releasesDir: new URL('../../../../docs/releases', import.meta.url).pathname,
				secret: settings.secret,
				archivebotUrl: settings.url,
				appUrl: `https://hadoku.me${prefix}/`,
				log: (e) => entries.push(e),
			});
			expect(bot.calls).toEqual([]);
			expect(entries).toEqual([{ event: 'release-announce', outcome: 'skipped', reason: 'no ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET' }]);
		});
	}
});
