/**
 * ArchiveBot's settings: cardtable's own deployment integration, read here because this IS the
 * deployment rather than in Magic's config. Its readers are this site's `announce.ts` and Magic's
 * `plugins/routes.ts` (the Discord calendar and the recent messages), which read
 * `ctx.state.archivebot`. `config` phase, before `routes` and `warm` read it. Without the secret,
 * none of them sends anything.
 *
 * Only prod holds the secret (`CONFIG.site`): PPE's wrapper hands it the same
 * `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET`, and with it PPE would post every build to #announcements
 * as a release and put its events on the Discord server's calendar.
 */
import { CONFIG } from '@hadoku/game-server/config';
import { jsonLogger } from '@hadoku/service-kernel/log';
import type { SitePlugin } from '@hadoku/game-server/room-site';

export const archivebotPlugin: SitePlugin = {
	name: 'archivebot',
	phase: 'config',
	setup(ctx) {
		const secret = process.env.ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET || '';
		const prod = CONFIG.site === 'prod';
		if (secret !== '' && !prod) jsonLogger('cardtable-release')({ evt: 'archivebot-off', reason: `this instance is ${CONFIG.site}, not prod` });
		ctx.state.archivebot = {
			secret: prod ? secret : '',
			url: process.env.CARDTABLE_ARCHIVEBOT_URL || 'http://127.0.0.1:3004',
		};
	},
};
