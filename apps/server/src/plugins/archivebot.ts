/**
 * ArchiveBot's settings: cardtable's own deployment integration, read here because this IS the
 * deployment (the `site` layer, which may read anything) rather than in Magic's config. Its readers
 * are this site's `announce.ts` and Magic's `plugins/routes.ts` (the Discord calendar), which the
 * `magic` layer may not import from `apps/server`, so it reads `ctx.state.archivebot`. `config`
 * phase, before `routes` and `warm` read it.
 *
 * `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET` is prod-only (PPE's wrapper holds no such key), which is
 * what keeps the release-notes post a prod-only one; unset, the boot announcement is skipped.
 */
import type { CardtablePlugin } from '@hadoku/magic-server/plugins/state';

export const archivebotPlugin: CardtablePlugin = {
	name: 'archivebot',
	phase: 'config',
	setup(ctx) {
		ctx.state.archivebot = {
			secret: process.env.ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET || '',
			url: process.env.CARDTABLE_ARCHIVEBOT_URL || 'http://127.0.0.1:3004',
		};
	},
};
