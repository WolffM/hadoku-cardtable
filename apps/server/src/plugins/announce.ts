/**
 * The release announcement. Once the server answers, prod posts its release's patch notes to the
 * Discord server's #announcements through ArchiveBot's signed `/api/messages/send` (the kernel's
 * `announceRelease`; contract: docs/requests/ARCHIVEBOT_DISCORD_INTEGRATION_REPLY.md). It is the
 * deployment's, not Magic's, so the site runs it, from the settings `archivebot.ts` reads.
 *
 * Prod only, by `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET`: PPE's wrapper holds no such key, and an
 * unset secret is a skip, not an error. What is cardtable's here is the service id (`cardtable`,
 * which names the idempotency keys and the `source` field), the secret's name, and the
 * earlier-credits file, `docs/releases/before-releases.md` (docs/RELEASE.md § "Attribution").
 */
import { join, resolve } from 'node:path';
import { CONFIG } from '@hadoku/game-server/config';
import { announceRelease as kernelAnnounceRelease, type AnnounceOptions as KernelAnnounceOptions } from '@hadoku/service-kernel/lifecycle';
import { jsonLogger } from '@hadoku/service-kernel/log';
import type { CardtablePlugin } from '@hadoku/magic-server/plugins/state';

const SERVICE = 'cardtable';
const SECRET_ENV_NAME = 'ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET';

/** People credited before there were release notes, as `@name`s, in the releases directory. */
export const EARLIER_CREDITS_FILE = 'before-releases.md';

export type AnnounceOptions = Omit<KernelAnnounceOptions, 'service' | 'secretEnvName' | 'earlierCreditsFile'>;

/** cardtable's release announce: service `cardtable`, `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET`. */
export async function announceRelease(options: AnnounceOptions): Promise<void> {
	return kernelAnnounceRelease({
		...options,
		service: SERVICE,
		secretEnvName: SECRET_ENV_NAME,
		earlierCreditsFile: join(options.releasesDir, EARLIER_CREDITS_FILE),
	});
}

/** `warm` phase: the post never holds the boot back. */
export const announcePlugin: CardtablePlugin = {
	name: 'announce',
	phase: 'warm',
	setup({ state }) {
		void announceRelease({
			releasesDir: resolve(state.repoRoot, 'docs/releases'),
			secret: state.archivebot.secret,
			archivebotUrl: state.archivebot.url,
			appUrl: `https://hadoku.me${CONFIG.basePrefix}/`,
			log: jsonLogger('cardtable-release'),
		});
	},
};
