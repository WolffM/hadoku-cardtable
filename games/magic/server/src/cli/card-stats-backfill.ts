/**
 * Backfill the card statistics' records (`history/backfill.ts`) from what a site already keeps:
 *
 * - each person's picks onto every draft record (`history/drafts.jsonl`) that has none, from the
 *   draft's saved state (`drafts/*.json`), marked inexact;
 * - a match card record (`history/matches.jsonl`) for every recorded game (`recordings/`) that has
 *   none, appended, each marked `backfilled`.
 *
 *   npx tsx games/magic/server/src/cli/card-stats-backfill.ts --site prod|ppe [--only drafts|matches] [--write]
 *   npx tsx games/magic/server/src/cli/card-stats-backfill.ts --dir <state dir> [--only drafts|matches] [--write]
 *
 *   … --results <file.jsonl>   the stats store's answers for the games with no public stream
 *
 * A game whose public stream is gone keeps its decks in its action log but not who won. The
 * game-stats store does: `--results` names a file of its `GET /game-stats/api/v1/_games/cardtable/matches/<id>`
 * answers, one per line, and each such game is kept from its header and that answer, `playedUnknown`
 * (`history/backfill.ts`'s `matchCardRecordOfStoredResult`). Its seats' userIds come from the
 * replay index (`recordings/.replay-index.json`). A game whose stream stops before it finished takes
 * its winner from the same file, and keeps the cards its stream saw played.
 *
 * `--only` backfills one record. A server older than the draft record's `taken` reads a rewritten
 * line as unreadable (kept, counted by nothing), so a site still on that build takes `--only matches`:
 * no build before the match card record reads `matches.jsonl` at all.
 *
 * Without `--write` it prints what it would do and writes nothing. With it, the draft record is
 * copied beside itself (`drafts.jsonl.bak-<ms>`) and rewritten whole, refused if the file changed
 * while it was read (a draft just finished: run it again); the match records are appended. Safe to
 * run twice: a record that has its picks, and a match already kept, are left alone.
 * `--site` reads `$CARDTABLE_STATE_ROOT` (default `~/srv-data`), as `cli/tournaments.ts` does.
 */

import { copyFile, readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { atomicWriteFile } from '@hadoku/service-kernel/state';

import { matchCardRecordOfRecording, matchCardRecordOfStoredResult, withBackfilledPicks, type ActionsHeader, type DraftSnapshot, type StoredResult } from '../history/backfill.js';
import { DRAFT_RECORDS_FILE, DraftRecordSchema, type DraftRecord } from '../history/drafts.js';
import { createMatchCardStore, type MatchCardRecord } from '../history/matches.js';

const SITES = { prod: 'cardtable', ppe: 'cardtable-ppe' } as const;

function fail(message: string): never {
	console.error(`card-stats-backfill: ${message}`);
	process.exit(1);
}

const { values } = parseArgs({ options: { site: { type: 'string' }, dir: { type: 'string' }, only: { type: 'string' }, results: { type: 'string' }, write: { type: 'boolean', default: false } } });
if (values.only !== undefined && values.only !== 'drafts' && values.only !== 'matches') fail(`--only is drafts or matches, not ${values.only}`);
const doDrafts = values.only !== 'matches';
const doMatches = values.only !== 'drafts';
const dir = values.dir ?? (values.site === undefined ? fail('say which: --site prod|ppe or --dir <state dir>') : join(process.env.CARDTABLE_STATE_ROOT ?? join(homedir(), 'srv-data'), SITES[values.site as keyof typeof SITES] ?? fail(`--site is prod or ppe, not ${values.site}`)));
if (!existsSync(dir)) fail(`no state dir at ${dir}`);
const write = values.write === true;
const historyDir = join(dir, 'history');

/* ── Drafts ───────────────────────────────────────────────────────── */

const draftsFile = join(historyDir, DRAFT_RECORDS_FILE);
const before = existsSync(draftsFile) ? await stat(draftsFile) : null;
const lines = before === null ? [] : (await readFile(draftsFile, 'utf8')).split('\n').filter((l) => l.trim() !== '');
/** Each line, as a record or as the text it was, so a line this build cannot read is written back unchanged. */
const parsed = lines.map((line): DraftRecord | string => {
	try {
		const r = DraftRecordSchema.safeParse(JSON.parse(line));
		return r.success ? r.data : line;
	} catch {
		return line;
	}
});
const records = parsed.filter((p): p is DraftRecord => typeof p !== 'string');

const snapshotsDir = join(dir, 'drafts');
const snapshots: DraftSnapshot[] = [];
for (const name of existsSync(snapshotsDir) ? await readdir(snapshotsDir) : []) {
	if (!name.endsWith('.json')) continue;
	const snap = JSON.parse(await readFile(join(snapshotsDir, name), 'utf8')) as DraftSnapshot;
	if (snap.app?.state !== undefined) snapshots.push(snap);
}
const drafts = withBackfilledPicks(records, snapshots);
if (doDrafts) console.log(`drafts: ${records.length} records (${lines.length - records.length} unreadable, kept), ${drafts.filled} given picks, ${drafts.missing} with no saved draft to read them from`);

if (doDrafts && write && drafts.filled > 0) {
	let next = 0;
	const out = parsed.map((p) => (typeof p === 'string' ? p : JSON.stringify(drafts.records[next++])));
	const backup = `${draftsFile}.bak-${Date.now()}`;
	await copyFile(draftsFile, backup);
	const now = await stat(draftsFile);
	if (now.size !== before!.size || now.mtimeMs !== before!.mtimeMs) fail('the draft record changed while it was read (a draft just finished): run it again');
	await atomicWriteFile(draftsFile, out.map((l) => `${l}\n`).join(''));
	console.log(`drafts: written, the old file kept at ${backup}`);
}

/* ── Matches ──────────────────────────────────────────────────────── */

const readGz = async (file: string): Promise<unknown[]> =>
	gunzipSync(await readFile(file))
		.toString('utf8')
		.split('\n')
		.filter((l) => l.trim() !== '')
		.map((l) => JSON.parse(l) as unknown);

const store = createMatchCardStore(historyDir, (e) => console.error(JSON.stringify(e)));
const recordingsDir = join(dir, 'recordings');
const skipped = new Map<string, number>();
const kept: MatchCardRecord[] = [];
let already = 0;
const stored = new Map<string, StoredResult>();
if (values.results !== undefined) {
	for (const line of (await readFile(values.results, 'utf8')).split('\n')) {
		if (line.trim() === '') continue;
		const r = JSON.parse(line) as StoredResult;
		stored.set(r.matchId, r);
	}
}
/** Each recorded match's seats' userIds, off the replay index the server keeps beside the recordings. */
async function usersOf(): Promise<Map<string, Map<number, string>>> {
	const file = join(recordingsDir, '.replay-index.json');
	const out = new Map<string, Map<number, string>>();
	if (!existsSync(file)) return out;
	const index = JSON.parse(await readFile(file, 'utf8')) as { rows?: [string, unknown, { users?: { seat: number; userId: string }[] }][] };
	for (const [id, , row] of index.rows ?? []) out.set(id, new Map((row.users ?? []).map((u) => [u.seat, u.userId])));
	return out;
}
const users = stored.size === 0 ? new Map<string, Map<number, string>>() : await usersOf();
for (const name of doMatches && existsSync(recordingsDir) ? (await readdir(recordingsDir)).sort() : []) {
	if (!name.endsWith('.actions.jsonl.gz')) continue;
	const id = name.slice(0, -'.actions.jsonl.gz'.length);
	if (store.has(id)) {
		already++;
		continue;
	}
	const header = (await readGz(join(recordingsDir, name)))[0] as ActionsHeader | undefined;
	if (header?.t !== 'header') {
		skipped.set('no header', (skipped.get('no header') ?? 0) + 1);
		continue;
	}
	const publicFile = join(recordingsDir, `${id}.public.jsonl.gz`);
	const publicLines = existsSync(publicFile) ? ((await readGz(publicFile)) as Parameters<typeof matchCardRecordOfRecording>[1]) : [];
	const result = matchCardRecordOfRecording(header, publicLines, drafts.records, stored.get(id));
	const report = 'skipped' in result && result.skipped === 'no public stream' ? stored.get(id) : undefined;
	if (report !== undefined) {
		const record = matchCardRecordOfStoredResult(header, report, users.get(id) ?? new Map(), drafts.records);
		if (record === null) skipped.set('stats store disagrees on its seats', (skipped.get('stats store disagrees on its seats') ?? 0) + 1);
		else kept.push(record);
	} else if ('skipped' in result) skipped.set(result.skipped, (skipped.get(result.skipped) ?? 0) + 1);
	else kept.push(result.record);
}
if (doMatches) {
	const why = [...skipped].map(([reason, n]) => `${n} ${reason}`).join(', ');
	console.log(`matches: ${kept.length} to keep, ${already} kept already, skipped: ${why === '' ? 'none' : why}`);
	const byPool = new Map<string, number>();
	for (const r of kept) byPool.set(`${r.pool}/${r.cube ?? r.set ?? r.source ?? '?'}`, (byPool.get(`${r.pool}/${r.cube ?? r.set ?? r.source ?? '?'}`) ?? 0) + 1);
	for (const [pool, n] of [...byPool].sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${pool}`);
}
if (doMatches && write) {
	for (const r of kept.sort((a, b) => a.endedAt - b.endedAt)) await store.append(r);
	console.log(`matches: ${kept.length} appended to ${join(historyDir, 'matches.jsonl')}`);
}
if (!write) console.log('dry run: nothing written (--write writes it)');
