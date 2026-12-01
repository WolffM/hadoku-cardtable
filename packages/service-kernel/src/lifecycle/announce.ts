/*
 * Prod posts its release's patch notes to a Discord server's #announcements at boot, through
 * ArchiveBot's signed `/api/messages/send` (contract: docs/requests/ARCHIVEBOT_DISCORD_INTEGRATION_REPLY.md).
 *
 * The release is the newest `vX.Y.Z.md` release notes file in the tree. Discord takes at most 6000
 * characters a message, so notes longer than that go out as several messages, in order, cut between
 * sections or bullets (`postMessages`). Every boot sends each of them; ArchiveBot keeps a record per
 * idempotency key (`<service>-release-<version>` for the first, `…-part2` and on for the rest) and
 * answers a key it has as already posted, so a restart posts only a part it lacks.
 *
 * Whoever a bullet credits is named in it as `@name` (docs/RELEASE.md § "Attribution"). The post
 * shows each as ***__name__*** (bold, italic, underlined) and pings nobody: the operator, 2026-11-09,
 * "we should not do discord @ mentions anymore".
 *
 * Under the newest notes stands one credits post, "Credits & attribution": a plain numbered list of
 * everyone the notes have ever credited, most credits first, then a line thanking the people the
 * app's earlier-credits file names, who helped before there were release notes. Each release deletes the previous release's credits post and
 * posts its own after its notes, so the credits are always the newest post.
 *
 * `secret` is the app's webhook secret (empty = skip, never an error); a failed post never blocks
 * boot, and the next boot retries it.
 *
 * `ordering` decides which release files are newest: the kernel does not read a release-notes
 * directory layout itself. The app supplies it (cardtable's adapter injects
 * `packages/devkit/src/release/build-version.ts`'s `newestReleaseFile`/`releaseFilesNewestFirst`, since the
 * kernel cannot import `scripts/`).
 *
 * Imports only; nothing runs at import.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonLog } from '../log/log.ts';
import { archivebotPost, type ArchivebotReply } from './archivebot.ts';

/** Discord's (and ArchiveBot's) per-embed description cap. */
const DESCRIPTION_MAX = 4096;
/** Discord's cap on one message's embeds: their titles and descriptions together. */
const MESSAGE_MAX = 6000;
const COLOR = 0x2f855a;

export interface ReleaseNotes {
	version: string;
	title: string;
	body: string;
}

export interface Embed {
	title?: string;
	description: string;
	url: string;
	color: number;
}

/**
 * How release-notes file names are ordered: the kernel knows no directory layout of its own, so
 * the app supplies this (cardtable's adapter binds `packages/devkit/src/release/build-version.ts`).
 */
export interface ReleaseOrdering {
	/** The newest release file name among `names`, or null when there is none. */
	newest(names: readonly string[]): string | null;
	/** Every release file name among `names`, newest first. */
	newestFirst(names: readonly string[]): string[];
}

/** The newest release notes in `dir`, by `ordering`, or null when there are none. */
export async function latestRelease(dir: string, ordering: ReleaseOrdering): Promise<ReleaseNotes | null> {
	const newest = ordering.newest(await readdir(dir));
	if (newest === null) return null;
	return parseNotes(newest.slice(0, -'.md'.length), await readFile(join(dir, newest), 'utf8'));
}

/** Every release's notes in `dir`, newest first, by `ordering`. */
export async function allReleases(dir: string, ordering: ReleaseOrdering): Promise<ReleaseNotes[]> {
	const names = ordering.newestFirst(await readdir(dir));
	return Promise.all(names.map(async (name) => parseNotes(name.slice(0, -'.md'.length), await readFile(join(dir, name), 'utf8'))));
}

/** The `# ` heading is the title; everything after it is the body. */
export function parseNotes(version: string, text: string): ReleaseNotes {
	const lines = text.split('\n');
	const at = lines.findIndex((line) => line.startsWith('# '));
	if (at === -1) return { version, title: version, body: text.trim() };
	return { version, title: lines[at].slice(2).trim(), body: lines.slice(at + 1).join('\n').trim() };
}

/**
 * The body cut into descriptions of at most 4096 characters: whole `## ` sections packed in order,
 * and a section that alone is too long cut at line breaks. Never truncated.
 */
export function splitBody(body: string, max = DESCRIPTION_MAX): string[] {
	const sections = body.split(/\n(?=## )/);
	const pieces = sections.flatMap((section) => (section.length <= max ? [section] : splitLines(section, max)));
	const out: string[] = [];
	for (const piece of pieces) {
		const last = out.length - 1;
		if (last >= 0 && out[last].length + 1 + piece.length <= max) out[last] = `${out[last]}\n${piece}`;
		else out.push(piece);
	}
	return out.map((d) => d.trim()).filter((d) => d !== '');
}

function splitLines(section: string, max: number): string[] {
	const out: string[] = [];
	let current = '';
	for (const line of section.split('\n')) {
		// A single line past the cap is cut where it stands; nothing in a notes file comes close.
		for (let rest = line; ; rest = rest.slice(max)) {
			const chunk = rest.slice(0, max);
			if (current === '') current = chunk;
			else if (current.length + 1 + chunk.length <= max) current = `${current}\n${chunk}`;
			else {
				out.push(current);
				current = chunk;
			}
			if (rest.length <= max) break;
		}
	}
	if (current !== '') out.push(current);
	return out;
}

/** A line that starts its own block in Markdown: a heading, a list item, a quote, a fence. */
const BLOCK_START = /^\s*(#|[-*+] |\d+\. |>|```)/;

/**
 * The body as Discord should get it. Discord breaks the line at every newline it is sent, and a
 * notes file is wrapped at about a hundred columns, so a line that continues the one above is
 * joined to it. Discord also spaces a heading by itself, so a blank line beside one would double
 * the gap: those go. Other blank lines, block starts and anything inside a code fence stay.
 */
export function forDiscord(body: string): string {
	const out: string[] = [];
	let fenced = false;
	for (const line of body.split('\n')) {
		const fence = line.trimStart().startsWith('```');
		const last = out.length - 1;
		if (!fenced && !fence && line.trim() !== '' && last >= 0 && out[last].trim() !== '' && !BLOCK_START.test(line) && !out[last].trimStart().startsWith('#')) {
			out[last] = `${out[last].trimEnd()} ${line.trim()}`;
		} else {
			out.push(line);
		}
		if (fence) fenced = !fenced;
	}
	const heading = (line: string | undefined): boolean => line !== undefined && line.trimStart().startsWith('#');
	return out.filter((line, i) => line.trim() !== '' || !(heading(out[i - 1]) || heading(out[i + 1]))).join('\n');
}

/** A credit in notes text: `@name`, not inside a word, a path or an address; a closing full stop is not part of it. */
const CREDIT = /(?<![\w@/])@([A-Za-z0-9_.-]*[A-Za-z0-9_])/g;

/** Who a text credits: every `@name` in it, each once (case-insensitive), in the order it first names them. */
export function creditsIn(text: string): string[] {
	const names = new Map<string, string>();
	for (const match of text.matchAll(CREDIT)) {
		if (!names.has(match[1]!.toLowerCase())) names.set(match[1]!.toLowerCase(), match[1]!);
	}
	return [...names.values()];
}

/** A credited name as the post shows it: bold, italic and underlined, its own markup characters escaped. */
export function creditMark(name: string): string {
	return `***__${name.replace(/[\\*_~`|]/g, (c) => `\\${c}`)}__***`;
}

/** Notes text with every `@name` credit shown as `creditMark(name)`: nobody is pinged. */
export function showCredits(text: string): string {
	return text.replace(CREDIT, (_, name: string) => creditMark(name));
}

/**
 * A post as the Discord messages it takes, in order, each a list of embeds: the text cut into
 * messages of at most 6000 characters with the title, and each message into embeds of at most 4096,
 * both by `splitBody`, so between whole sections where they fit and otherwise between lines (a
 * bullet is one line by then), never inside one. The title heads the first message only. A text
 * that fits one message comes out exactly as it did when every post was one message.
 */
export function postMessages(title: string, body: string, url: string): Embed[][] {
	return splitBody(body, MESSAGE_MAX - title.length).map((text, m) =>
		splitBody(text).map((description, i) => ({ ...(m === 0 && i === 0 ? { title } : {}), description, url, color: COLOR })),
	);
}

export function releaseMessages(notes: ReleaseNotes, appUrl: string): Embed[][] {
	return postMessages(notes.title, showCredits(forDiscord(notes.body)), appUrl);
}

export interface CreditCount {
	name: string;
	count: number;
}

/**
 * How many things each person is credited with across `releases`: one per line of notes (a
 * bullet) that names them, however often it does. Most credits first, then by name. Two spellings
 * of one name differing only in case are one person, shown as first seen.
 */
export function creditCounts(releases: readonly ReleaseNotes[]): CreditCount[] {
	const counts = new Map<string, CreditCount>();
	for (const notes of releases) {
		for (const line of forDiscord(notes.body).split('\n')) {
			for (const name of creditsIn(line)) {
				const key = name.toLowerCase();
				const entry = counts.get(key) ?? { name, count: 0 };
				entry.count += 1;
				counts.set(key, entry);
			}
		}
	}
	return [...counts.values()].sort((a, b) => b.count - a.count || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export const CREDITS_TITLE = 'Credits & attribution';

/** Names joined the way the operator writes them: `a`, `a and b`, `a, b, and c`. */
function listed(names: readonly string[]): string {
	if (names.length <= 2) return names.join(' and ');
	return `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
}

/**
 * The credits post's text: a plain numbered list of everyone the notes credit, most first, with
 * their count, then one line thanking the people `earlier` names, who helped before the release
 * notes credited anyone. Plain text throughout (the operator, 2026-11-09: "doesn't need extra
 * heading or making everything bold"). Null when it would name nobody.
 */
export function creditsBody(releases: readonly ReleaseNotes[], earlier: readonly string[]): string | null {
	const counts = creditCounts(releases);
	if (counts.length === 0 && earlier.length === 0) return null;
	const parts: string[] = [];
	if (counts.length > 0) parts.push(counts.map((c, i) => `${i + 1}. ${c.name} — ${c.count}`).join('\n'));
	if (earlier.length > 0) parts.push(`Extra thanks to ${listed(earlier)}, who contributed many things before the release notes started crediting anyone.`);
	return parts.join('\n\n');
}

export interface AnnounceOptions {
	/** This app's id: the idempotency key and `source` field are `<service>-release-<version>` / `service`. */
	service: string;
	ordering: ReleaseOrdering;
	releasesDir: string;
	/** The app's webhook secret; empty = skip. */
	secret: string;
	/** The secret's env var name, used only in the "no secret" skip log line. */
	secretEnvName: string;
	/**
	 * A file whose `@name`s are the people credited before there were release notes, listed after
	 * the counts in the credits post. Absent or missing file: nobody.
	 */
	earlierCreditsFile?: string;
	archivebotUrl: string;
	appUrl: string;
	log: JsonLog;
	fetch?: typeof fetch;
	now?: () => Date;
}

/**
 * One post as its messages, each sent under its own idempotency key: the post's `key` for the
 * first (what a post of one message has always used), `<key>-part<n>` for the n-th after it.
 * `find` (the first message only) lets an edit with no record find the post by its title.
 */
interface Post {
	key: string;
	version: string;
	messages: Embed[][];
	find?: { titlePrefix: string };
}

const partKey = (key: string, i: number): string => (i === 0 ? key : `${key}-part${i + 1}`);

/**
 * A release's notes as a post: its record is kept for good (`retain`), and an edit with no record
 * finds the post by its title's version (`find`), so a release of any age can still be corrected.
 */
function notesPost(service: string, notes: ReleaseNotes, appUrl: string): Post {
	const titlePrefix = notes.title.startsWith(`${notes.version} `) ? `${notes.version} ` : notes.title;
	return { key: `${service}-release-${notes.version}`, version: notes.version, messages: releaseMessages(notes, appUrl), find: { titlePrefix } };
}

const creditsKey = (service: string, version: string): string => `${service}-credits-${version}`;

/** A log line's part: which of how many, and nothing for a post of one message, as before there were parts. */
const partOf = (i: number, n: number): Record<string, number> => (n === 1 ? {} : { part: i + 1, parts: n });
const refused = (res: ArchivebotReply): Record<string, unknown> => ({ status: res.status, reply: res.raw.slice(0, 500) });
const thrown = (err: unknown): Record<string, unknown> => ({ error: err instanceof Error ? err.message : String(err) });

type Event = 'release-announce' | 'release-edit' | 'release-credits';

/** The requests one post's messages go out as, through ArchiveBot, each outcome logged under `event`. */
function poster(options: AnnounceOptions) {
	const { log, service } = options;
	const now = (): Date => (options.now ?? (() => new Date()))();
	const request = (path: string, post: Post, i: number): Promise<ArchivebotReply> =>
		archivebotPost(
			options,
			path,
			JSON.stringify({
				idempotencyKey: partKey(post.key, i),
				timestamp: now().getTime(),
				source: service,
				retain: true,
				...(i === 0 && post.find ? { find: post.find } : {}),
				embeds: post.messages[i],
			}),
		);

	/**
	 * Send every message in order; ArchiveBot posts the ones it has no record of and answers the
	 * rest as deduped. Stops at the first failure, so the posted messages are always the first
	 * ones and the next boot carries on from there. Null on a failure, else how many it posted.
	 */
	async function send(event: Event, post: Post): Promise<{ posted: number; had: number } | null> {
		const n = post.messages.length;
		let posted = 0;
		for (let i = 0; i < n; i++) {
			const at = { event, version: post.version, ...partOf(i, n) };
			try {
				const res = await request('/api/messages/send', post, i);
				if (!res.ok) {
					log({ ...at, outcome: 'failed', ...refused(res) });
					return null;
				}
				const deduped = res.answer.deduped === true;
				if (!deduped) posted += 1;
				log({ ...at, outcome: deduped ? 'already-posted' : 'posted' });
			} catch (err) {
				log({ ...at, outcome: 'failed', ...thrown(err) });
				return null;
			}
		}
		return { posted, had: n - posted };
	}

	/**
	 * Re-send every message as an edit, which ArchiveBot makes only when the shown text differs and
	 * which never posts; then delete the messages past the last, left by a longer text. A message
	 * with no post stops it, since those after it have none either: the first is the post never
	 * made (nothing to say), a later one is logged as `missing`, never posted here, where it would
	 * land under newer posts.
	 */
	async function edit(event: Event, post: Post): Promise<void> {
		const n = post.messages.length;
		for (let i = 0; i < n; i++) {
			const at = { event, version: post.version, ...partOf(i, n) };
			try {
				const res = await request('/api/messages/edit', post, i);
				if (res.status === 404) {
					if (i > 0) log({ ...at, outcome: 'missing' });
					return;
				}
				if (!res.ok) log({ ...at, outcome: 'failed', ...refused(res) });
				else if (res.answer.edited === true) log({ ...at, outcome: 'edited' });
			} catch (err) {
				log({ ...at, outcome: 'failed', ...thrown(err) });
			}
		}
		await remove(event, post.key, post.version, n);
	}

	/** Delete a post's messages from the `from`-th on, until one has no record (404, the usual answer). */
	async function remove(event: Event, key: string, version: string, from = 0): Promise<void> {
		for (let i = from; ; i++) {
			const at = { event, version, ...(i === 0 ? {} : { part: i + 1 }) };
			try {
				const res = await archivebotPost(options, '/api/messages/delete', JSON.stringify({ idempotencyKey: partKey(key, i), timestamp: now().getTime(), source: service }));
				if (res.status === 404) return;
				log({ ...at, outcome: res.ok ? 'deleted' : 'failed', ...(res.ok ? {} : refused(res)) });
				if (!res.ok) return;
			} catch (err) {
				log({ ...at, outcome: 'failed', ...thrown(err) });
				return;
			}
		}
	}

	return { send, edit, remove };
}

async function readEarlierCredits(file: string | undefined): Promise<string[]> {
	if (file === undefined) return [];
	try {
		return creditsIn(await readFile(file, 'utf8'));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw err;
	}
}

/**
 * At boot, in this order: delete every message of every older release's credits post (404, none on
 * record, is the usual answer); post the current release's notes, each message ArchiveBot has no
 * record of; re-send every release's notes as edits, so a corrected notes file (a credit added, a
 * typo) changes its post, and a shorter one drops the messages it no longer needs; then post the
 * current release's credits, or edit them when already posted. When this boot posted a message of
 * notes whose credits may already stand (some of the notes were posted before), the credits are
 * deleted and posted again, so they stay under the last message. Resolves on every outcome; each is
 * logged, never thrown.
 */
export async function announceRelease(options: AnnounceOptions): Promise<void> {
	const { log, service, ordering } = options;
	if (options.secret === '') {
		log({ event: 'release-announce', outcome: 'skipped', reason: `no ${options.secretEnvName}` });
		return;
	}
	let releases: ReleaseNotes[];
	try {
		releases = await allReleases(options.releasesDir, ordering);
	} catch (err) {
		log({ event: 'release-announce', outcome: 'failed', ...thrown(err) });
		return;
	}
	const notes = releases[0];
	if (notes === undefined) {
		log({ event: 'release-announce', outcome: 'skipped', reason: `no release notes in ${options.releasesDir}` });
		return;
	}
	const post = poster(options);

	for (const older of releases.slice(1)) await post.remove('release-credits', creditsKey(service, older.version), older.version);

	const sent = await post.send('release-announce', notesPost(service, notes, options.appUrl));
	if (sent === null) return;

	for (const release of releases) await post.edit('release-edit', notesPost(service, release, options.appUrl));

	let body: string | null;
	try {
		body = creditsBody(releases, await readEarlierCredits(options.earlierCreditsFile));
	} catch (err) {
		log({ event: 'release-credits', outcome: 'failed', version: notes.version, ...thrown(err) });
		return;
	}
	if (body === null) return;
	const credits: Post = { key: creditsKey(service, notes.version), version: notes.version, messages: postMessages(CREDITS_TITLE, body, options.appUrl) };
	if (sent.posted > 0 && sent.had > 0) await post.remove('release-credits', credits.key, notes.version);
	const creditsSent = await post.send('release-credits', credits);
	if (creditsSent !== null && creditsSent.had > 0) await post.edit('release-credits', credits);
}
