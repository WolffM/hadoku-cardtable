/*
 * The frozen pin: cardtable's idempotency key (`cardtable-release-<version>`), its `source` field
 * (`cardtable`) and the secret-skip reason naming `ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET` — plus a
 * few checks against this repo's REAL `docs/releases` content (length caps, no mid-sentence
 * breaks, the pending-notes style rule), which a synthetic fixture cannot stand in for. The
 * generic logic (parseNotes, splitBody, forDiscord, creditsIn, the full announceRelease flow)
 * is proved in `@hadoku/service-kernel`'s own suite now (w93-K2).
 */
import { createHmac } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { allReleases, creditsBody, creditsIn, CREDITS_TITLE, forDiscord, latestRelease, parseNotes, postMessages, releaseMessages, showCredits, splitBody, type Embed } from '@hadoku/service-kernel/lifecycle';
import { announceRelease, EARLIER_CREDITS_FILE, RELEASE_ORDERING } from './announce.ts';

const RELEASES = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/releases');
const SECRET = 'test-secret';

interface Received {
	url: string | undefined;
	signature: string | undefined;
	raw: string;
}

let server: Server | null = null;

afterEach(async () => {
	await new Promise<void>((done) => (server === null ? done() : server.close(() => done())));
	server = null;
});

/** A stand-in ArchiveBot: verifies the signature, answers like `/api/messages/send`. */
async function archivebot(reply: () => [number, unknown]): Promise<{ url: string; received: Received[] }> {
	const received: Received[] = [];
	server = createServer((req, res) => {
		let raw = '';
		req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
		req.on('end', () => {
			const signature = req.headers['x-hadoku-signature'] as string | undefined;
			received.push({ url: req.url, signature, raw });
			const expected = `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;
			const [status, body] = signature !== expected ? [401, { error: 'invalid_signature' }] : req.url === '/api/messages/send' ? reply() : [404, { error: 'not_found' }];
			res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
		});
	});
	await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
	return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, received };
}

const APP = 'https://hadoku.me/cardtable/';

/** One message as ArchiveBot's `validateEmbeds` and Discord take it. */
function expectWithinCaps(embeds: readonly Embed[], name: string): void {
	expect(embeds.length, name).toBeGreaterThanOrEqual(1);
	expect(embeds.length, name).toBeLessThanOrEqual(10);
	for (const e of embeds) expect(e.description.length, name).toBeLessThanOrEqual(4096);
	expect(embeds.reduce((n, e) => n + (e.title?.length ?? 0) + e.description.length, 0), name).toBeLessThanOrEqual(6000);
}

function logs(): { entries: Record<string, unknown>[]; log: (e: Record<string, unknown>) => void } {
	const entries: Record<string, unknown>[] = [];
	return { entries, log: (e) => entries.push(e) };
}

describe('release notes against this repo\'s real docs/releases', () => {
	it('reads the newest notes in the repo, titled by their heading', async () => {
		const notes = await latestRelease(RELEASES, RELEASE_ORDERING);
		expect(notes?.version).toMatch(/^v\d+\.\d+\.\d+$/);
		expect(notes?.title).not.toMatch(/^#/);
		expect(notes?.body).not.toContain(`# ${notes?.title}`);
	});

	it('orders by semver through the real build-version ordering, not by name', async () => {
		const dir = await mkdtemp(resolve(tmpdir(), 'cardtable-releases-'));
		try {
			await writeFile(resolve(dir, 'v0.9.0.md'), '# v0.9.0 — older\n\nold');
			await writeFile(resolve(dir, 'v0.10.0.md'), '# v0.10.0 — newer\n\nnew');
			await writeFile(resolve(dir, 'README.md'), 'not a release');
			expect((await latestRelease(dir, RELEASE_ORDERING))?.title).toBe('v0.10.0 — newer');
		} finally {
			await rm(dir, { recursive: true });
		}
	});

	it('posts every release within Discord\'s caps: 1–10 embeds a message, 4096 an embed, 6000 a message', async () => {
		for (const name of (await readdir(RELEASES)).filter((n) => /^v\d+\.\d+\.\d+\.md$/.test(n))) {
			const notes = parseNotes(name.slice(0, -3), await readFile(resolve(RELEASES, name), 'utf8'));
			for (const message of releaseMessages(notes, APP)) expectWithinCaps(message, name);
		}
	});

	it('posts every release that fits one message exactly as it was posted before there were parts, so no boot edits one', async () => {
		let fits = 0;
		for (const name of (await readdir(RELEASES)).filter((n) => /^v\d+\.\d+\.\d+\.md$/.test(n))) {
			const notes = parseNotes(name.slice(0, -3), await readFile(resolve(RELEASES, name), 'utf8'));
			// The one-message post every release before parts went out as: the body cut at 4096, the title on the first embed.
			const before = splitBody(showCredits(forDiscord(notes.body))).map((description, i) => ({ ...(i === 0 ? { title: notes.title } : {}), description, url: APP, color: 0x2f855a }));
			const size = before.reduce((n, e) => n + (e.title?.length ?? 0) + e.description.length, 0);
			if (size > 6000) {
				// Past Discord's 6000 a message, the one-message post was refused whole: it goes out in parts.
				expect(releaseMessages(notes, APP).length, name).toBeGreaterThan(1);
				continue;
			}
			fits++;
			expect(releaseMessages(notes, APP), name).toEqual([before]);
		}
		expect(fits).toBeGreaterThan(0);
	});

	it('posts v0.86.0 as one message of one embed carrying its whole text', async () => {
		const notes = parseNotes('v0.86.0', await readFile(resolve(RELEASES, 'v0.86.0.md'), 'utf8'));
		const messages = releaseMessages(notes, APP);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toEqual([{ title: 'v0.86.0', description: showCredits(forDiscord(notes.body)), url: APP, color: 0x2f855a }]);
		expect(messages[0]![0]!.description).toContain('(***__the.scrubdaddy__***)');
	});

	it('has no pending note with a bullet bold from end to end — only a big feature bolds its lead (docs/RELEASE.md)', async () => {
		const pending = resolve(RELEASES, 'pending');
		for (const name of (await readdir(pending)).filter((n) => n.endsWith('.md') && n !== 'README.md')) {
			const bullets = forDiscord(await readFile(resolve(pending, name), 'utf8')).split('\n').filter((line) => line.startsWith('- '));
			for (const bullet of bullets) expect(bullet, `${name}: ${bullet}`).not.toMatch(/^- \*\*[^*]+\*\*$/);
		}
	});

	it('posts the credits post, every release and the earlier-credits file counted, within Discord\'s caps', async () => {
		const body = creditsBody(await allReleases(RELEASES, RELEASE_ORDERING), creditsIn(await readFile(resolve(RELEASES, EARLIER_CREDITS_FILE), 'utf8')));
		for (const message of postMessages(CREDITS_TITLE, body ?? '', APP)) expectWithinCaps(message, CREDITS_TITLE);
	});

	it('credits people only as @name: no Discord mention markup in any notes file', async () => {
		for (const name of (await readdir(RELEASES)).filter((n) => n.endsWith('.md'))) {
			expect(await readFile(resolve(RELEASES, name), 'utf8'), name).not.toMatch(/<@!?\d+>/);
		}
	});

	it('posts no line of a release notes file broken mid-sentence', async () => {
		for (const name of (await readdir(RELEASES)).filter((n) => /^v\d+\.\d+\.\d+\.md$/.test(n))) {
			const notes = parseNotes(name.slice(0, -3), await readFile(resolve(RELEASES, name), 'utf8'));
			const lines = forDiscord(notes.body).split('\n');
			lines.forEach((line, i) => {
				const next = lines[i + 1] ?? '';
				if (line.trim() !== '' && next.trim() !== '') expect(next, `${name}: "${line}" then "${next}"`).toMatch(/^\s*(#|[-*+] |\d+\. |>|```)/);
			});
		}
	});
});

describe('announceRelease: cardtable\'s own frozen literals', () => {
	it('posts the release as "cardtable-release-<version>", then its credits as "cardtable-credits-<version>", source "cardtable"', async () => {
		const bot = await archivebot(() => [200, { success: true, messageId: '1' }]);
		const { entries, log } = logs();
		await announceRelease({ releasesDir: RELEASES, secret: SECRET, archivebotUrl: bot.url, appUrl: 'https://hadoku.me/cardtable/', log });
		const notes = (await latestRelease(RELEASES, RELEASE_ORDERING))!;
		const credits = creditsBody(await allReleases(RELEASES, RELEASE_ORDERING), creditsIn(await readFile(resolve(RELEASES, EARLIER_CREDITS_FILE), 'utf8')));
		// A post of n messages: its key for the first, `<key>-part<i>` after it; a log line names its part only when n > 1.
		const post = (key: string, event: string, n: number) =>
			Array.from({ length: n }, (_, i) => ({ key: i === 0 ? key : `${key}-part${i + 1}`, line: { event, outcome: 'posted', version: notes.version, ...(n === 1 ? {} : { part: i + 1, parts: n }) } }));
		const expected = [
			...post(`cardtable-release-${notes.version}`, 'release-announce', releaseMessages(notes, 'https://hadoku.me/cardtable/').length),
			...post(`cardtable-credits-${notes.version}`, 'release-credits', postMessages(CREDITS_TITLE, credits ?? '', 'https://hadoku.me/cardtable/').length),
		];
		const sends = bot.received.filter((r) => r.url === '/api/messages/send').map((r) => JSON.parse(r.raw));
		expect(sends.map((s) => [s.idempotencyKey, s.source])).toEqual(expected.map((e) => [e.key, 'cardtable']));
		expect(entries).toEqual(expected.map((e) => e.line));
	});

	it('skips, naming ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET, without a secret and sends nothing', async () => {
		const bot = await archivebot(() => [200, { success: true }]);
		const { entries, log } = logs();
		await announceRelease({ releasesDir: RELEASES, secret: '', archivebotUrl: bot.url, appUrl: 'https://hadoku.me/cardtable/', log });
		expect(bot.received).toHaveLength(0);
		expect(entries).toEqual([{ event: 'release-announce', outcome: 'skipped', reason: 'no ARCHIVEBOT_CARDTABLE_WEBHOOK_SECRET' }]);
	});

	it('resolves when ArchiveBot is down', async () => {
		const { entries, log } = logs();
		await announceRelease({ releasesDir: RELEASES, secret: SECRET, archivebotUrl: 'http://127.0.0.1:1', appUrl: 'https://hadoku.me/cardtable/', log });
		expect(entries[0]).toMatchObject({ outcome: 'failed' });
		expect(entries[0].error).toBeTruthy();
	});
});
