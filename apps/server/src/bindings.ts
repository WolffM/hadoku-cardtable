/**
 * The values `index.ts` hands the kernel that are cardtable's own. They sit in a file of their own
 * because `index.ts` boots the server at top level, so no test can import it.
 */
import { monitoringSink, siteOf, type Report, type SinkOptions } from '@hadoku/service-kernel/telemetry';

/**
 * The embed bundle's two fixed-name files (D21): `apps/ui/vite.embed.config.ts`
 * emits them, watchparty imports the `.js`. Every other file in the bundle is
 * content-hashed; these are the only ones whose bytes change under one name.
 */
export const EMBED_ENTRIES = ['cardtable-embed.js', 'cardtable-embed.css'] as const;

/**
 * A card image request (`http/card-art.ts`) is a redirect to the art host, one per card a page
 * draws, so the kernel's capacity sampler counts it on its own as `artRedirects`, never timed nor
 * logged a line each.
 */
export const ART_REDIRECTS = { path: (path: string): boolean => path.startsWith('/api/art/'), field: 'artRedirects' };

/**
 * cardtable's monitoring-api reporter: posts as `cardtable`, names `CARDTABLE_SERVICE_KEY` when it
 * has none, and stamps the deployment its base path names (`/cardtable` is prod, `/cardtable-ppe`
 * is ppe). Prod and PPE both post as `cardtable`.
 */
export function cardtableSink(opts: Omit<SinkOptions, 'service' | 'serviceKeyEnvVar' | 'site'> & { basePrefix: string }): Report {
	const { basePrefix, ...rest } = opts;
	return monitoringSink({ ...rest, service: 'cardtable', serviceKeyEnvVar: 'CARDTABLE_SERVICE_KEY', site: siteOf(basePrefix, 'cardtable') });
}
