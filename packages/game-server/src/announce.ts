/*
 * Adapter: cardtable's binding of `@hadoku/service-kernel/lifecycle`'s release announce (w93-K2).
 *
 * Prod posts its release's patch notes to the Discord server's #announcements at boot, through
 * ArchiveBot's signed `/api/messages/send` (contract: docs/requests/ARCHIVEBOT_DISCORD_INTEGRATION_REPLY.md).
 * Prod only, by `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET`: PPE's wrapper deliberately does not hold it,
 * and an unset secret is a skip, not an error.
 *
 * The cardtable-specific bits are the service id (`cardtable`, which names the idempotency keys and
 * the `source` field), the ordering of release files, which the kernel cannot read itself — it is
 * `packages/devkit/src/release/build-version.ts`'s `newestReleaseFile`/`releaseFilesNewestFirst`, injected here —
 * and the earlier-credits file, `docs/releases/before-releases.md` (docs/RELEASE.md § "Attribution").
 */
import { join } from 'node:path';
import { newestReleaseFile, releaseFilesNewestFirst } from '../../devkit/src/release/build-version.js';
import {
	announceRelease as kernelAnnounceRelease,
	type AnnounceOptions as KernelAnnounceOptions,
	type ReleaseOrdering,
} from '@hadoku/service-kernel/lifecycle';

const SERVICE = 'cardtable';
const SECRET_ENV_NAME = 'ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET';
/** Releases by semver, through the same ordering the build's version is derived from. */
export const RELEASE_ORDERING: ReleaseOrdering = { newest: newestReleaseFile, newestFirst: releaseFilesNewestFirst };

/** People credited before there were release notes, as `@name`s, in the releases directory. */
export const EARLIER_CREDITS_FILE = 'before-releases.md';

export type AnnounceOptions = Omit<KernelAnnounceOptions, 'service' | 'ordering' | 'secretEnvName' | 'earlierCreditsFile'>;

/** cardtable's release announce: service `cardtable`, `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET`. */
export async function announceRelease(options: AnnounceOptions): Promise<void> {
	return kernelAnnounceRelease({
		...options,
		service: SERVICE,
		ordering: RELEASE_ORDERING,
		secretEnvName: SECRET_ENV_NAME,
		earlierCreditsFile: join(options.releasesDir, EARLIER_CREDITS_FILE),
	});
}
