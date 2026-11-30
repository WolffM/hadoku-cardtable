/**
 * Cardtable's own base-path bindings (its page name, its embed bundle) and the favicon cases the
 * kernel's `http/base-path.test.ts` does not cover. Reading versus serving and the cheaper
 * verdicts are the kernel's, and its suite pins them.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkBundle, isEmbedEntry as kernelIsEmbedEntry } from '@hadoku/service-kernel/http';
import { diagnosticPage, EMBED_ENTRIES } from './base-path.js';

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

describe('diagnosticPage and isEmbedEntry: pinned to cardtable\'s own name and bundle', () => {
	it('titles and headlines the page "Cardtable", byte-identical, never the kernel\'s generic wording', () => {
		const verdict = { ok: false, reason: 'missing' as const, offenders: [], detail: 'detail text' };
		const page = diagnosticPage(verdict, PREFIX);
		expect(page).toContain('<title>Cardtable — not serving</title>');
		expect(page).toContain('<h1>Cardtable is running, but its bundle would not load</h1>');
		expect(page).toContain('Served by the cardtable loopback server');
	});

	it('isEmbedEntry matches only cardtable-embed.js / cardtable-embed.css under an embed directory', () => {
		expect(isEmbedEntry(join('dist', 'embed', 'cardtable-embed.js'))).toBe(true);
		expect(isEmbedEntry(join('dist', 'embed', 'cardtable-embed.css'))).toBe(true);
		expect(isEmbedEntry(join('dist', 'embed', 'bomberman-embed.js'))).toBe(false);
		expect(isEmbedEntry(join('dist', 'assets', 'cardtable-embed.js'))).toBe(false);
	});
});
