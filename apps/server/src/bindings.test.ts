/**
 * Cardtable's own values for the kernel: its embed bundle and the favicon cases the kernel's
 * `http/base-path.test.ts` does not cover (reading versus serving and the cheaper verdicts are the
 * kernel's, and its suite pins them), and its monitoring-api reporter.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkBundle, isEmbedEntry as kernelIsEmbedEntry } from '@hadoku/service-kernel/http';
import { cardtableSink, EMBED_ENTRIES } from './bindings.ts';

const isEmbedEntry = (filePath: string): boolean => kernelIsEmbedEntry(filePath, EMBED_ENTRIES);

const PREFIX = '/cardtable';
let root: string;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'cardtable-base-path-'));
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

describe('checkBundle', () => {
	it('accepts the site-root favicon, which hadoku.me serves for every app', async () => {
		const site = join(root, 'site-favicon');
		mkdirSync(site, { recursive: true });
		writeFileSync(
			join(site, 'index.html'),
			'<link rel="icon" type="image/svg+xml" href="/favicon.svg" /><script src="/cardtable/assets/app.js"></script>',
		);
		expect((await checkBundle(join(site, 'index.html'), PREFIX)).reason).toBe('ok');
	});

	it('still refuses an unprefixed asset beside the favicon, and anything favicon-shaped', async () => {
		const site = join(root, 'site-favicon-stragglers');
		mkdirSync(site, { recursive: true });
		writeFileSync(
			join(site, 'index.html'),
			'<link rel="icon" href="/favicon.svg" /><link rel="icon" href="/favicon.svg.js" /><script src="/assets/index.js"></script>',
		);
		const verdict = await checkBundle(join(site, 'index.html'), PREFIX);
		expect(verdict.reason).toBe('unprefixed');
		expect(verdict.offenders).toEqual(['/favicon.svg.js', '/assets/index.js']);
	});
});

describe('isEmbedEntry: pinned to cardtable\'s own bundle', () => {
	it('isEmbedEntry matches only cardtable-embed.js / cardtable-embed.css under an embed directory', () => {
		expect(isEmbedEntry(join('dist', 'embed', 'cardtable-embed.js'))).toBe(true);
		expect(isEmbedEntry(join('dist', 'embed', 'cardtable-embed.css'))).toBe(true);
		expect(isEmbedEntry(join('dist', 'embed', 'bomberman-embed.js'))).toBe(false);
		expect(isEmbedEntry(join('dist', 'assets', 'cardtable-embed.js'))).toBe(false);
	});
});

type Posted = {
	url: string;
	headers: Record<string, string>;
	body: { level: string; message: string; context: Record<string, unknown> };
};

function fakeFetch(status = 200): { fetch: typeof fetch; posts: Posted[] } {
	const posts: Posted[] = [];
	const f = (async (url: string, init: RequestInit) => {
		posts.push({
			url,
			headers: init.headers as Record<string, string>,
			body: JSON.parse(String(init.body)),
		});
		return new Response(null, { status });
	}) as unknown as typeof fetch;
	return { fetch: f, posts };
}

describe('cardtableSink', () => {
	it('posts one event per caller per window and carries the suppressed count on the next', async () => {
		let t = 0;
		const { fetch, posts } = fakeFetch();
		const sink = cardtableSink({
			baseUrl: 'https://hadoku.me',
			serviceKey: 'k',
			basePrefix: '/cardtable',
			log: () => {},
			fetch,
			now: () => t,
		});
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });
		sink('rate-limited', { userId: '8d0e4a7c-2b19-4f63-b8d5-1e9a6c3b7f02', act: 'room-create' });
		t = 60_000;
		sink('rate-limited', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', act: 'room-create' });

		expect(posts.map((p) => [p.body.context.userId, p.body.context.suppressed])).toEqual([
			['3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', undefined],
			['8d0e4a7c-2b19-4f63-b8d5-1e9a6c3b7f02', undefined],
			['3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01', 2],
		]);
		expect(posts[0].url).toBe('https://hadoku.me/health/api/telemetry');
		expect(posts[0].headers['X-User-Key']).toBe('k');
		expect(posts[0].body).toMatchObject({
			level: 'warn',
			message: 'event=rate-limited',
			context: { service: 'cardtable', site: 'prod', act: 'room-create' },
		});
	});

	it('posts nothing without a service key, and says so once', () => {
		const logged: Record<string, unknown>[] = [];
		const { fetch, posts } = fakeFetch();
		const sink = cardtableSink({
			baseUrl: 'https://hadoku.me',
			serviceKey: '',
			basePrefix: '/cardtable',
			log: (e) => logged.push(e),
			fetch,
		});
		sink('caller-first-seen', { userId: '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e4f1a01' });
		expect(posts).toEqual([]);
		expect(logged).toEqual([{ evt: 'telemetry-disabled', reason: 'CARDTABLE_SERVICE_KEY is not set' }]);
	});

	it('reads the deployment from the base path the wrapper sets', () => {
		const siteFor = (basePrefix: string): unknown => {
			const { fetch, posts } = fakeFetch();
			cardtableSink({ baseUrl: 'https://hadoku.me', serviceKey: 'k', basePrefix, log: () => {}, fetch })('caller-first-seen', {});
			return posts[0]?.body.context.site;
		};
		expect(siteFor('/cardtable')).toBe('prod');
		expect(siteFor('/cardtable/')).toBe('prod');
		expect(siteFor('/cardtable-ppe')).toBe('ppe');
		expect(siteFor('/elsewhere')).toBe('/elsewhere');
	});
});
