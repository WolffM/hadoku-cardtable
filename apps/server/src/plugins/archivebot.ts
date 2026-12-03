/**
 * ArchiveBot's settings: cardtable's own deployment integration, read here because this IS the
 * deployment rather than in Magic's config. Its readers are this site's `announce.ts` and Magic's
 * `plugins/routes.ts` (the Discord calendar and the recent messages), which read
 * `ctx.state.archivebot`. `config` phase, before `routes` and `warm` read it. With
 * `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET` unset, none of them sends anything.
 */
import type { SitePlugin } from '@hadoku/game-server/room-site';

export const archivebotPlugin: SitePlugin = {
	name: 'archivebot',
	phase: 'config',
	setup(ctx) {
		ctx.state.archivebot = {
			secret: process.env.ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET || '',
			url: process.env.CARDTABLE_ARCHIVEBOT_URL || 'http://127.0.0.1:3004',
		};
	},
};
