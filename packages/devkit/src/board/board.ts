/**
 * The waves board (a markdown file of `## ` sections, each holding one table) as data, and the
 * commands ci-autofix and the tracker run against it.
 *
 *   board.ts [--root <repo>] [--board <file>] match --text "<test path | job | error line>"
 *   board.ts [--root <repo>] [--board <file>] riders <path> [<path>…]
 *   board.ts [--root <repo>] [--board <file>] sync   [--write] [--today YYYY-MM-DD]
 *   board.ts [--root <repo>] [--board <file>] expire [--write] [--today YYYY-MM-DD]
 *
 * The board is the config's `board` field (devkit.config.json, a path relative to the repo).
 * `match` and `riders` are read-only and print JSON; they run from any checkout with nothing but
 * Node 24 (no zod, no node_modules), so this file imports node built-ins only and reads the
 * config as plain JSON. `sync` and `expire` print every change and write only with `--write`.
 *
 * Tables are read by their header names, so any board with these columns works:
 *   id, what     every table
 *   key          the row's ci-autofix key (`<repo>/<workflow-stem-or-job>/<slug>`), the join to
 *                GitHub issues: the newest issue whose body has the exact line `ci-autofix-key: <key>`
 *   match        the test paths, job names or source paths a CI red or a fix would name, in
 *                backticks; `*` and `**` globs allowed
 *   expires      a parked row's last day (YYYY-MM-DD); a table with this column is parked work
 * The queue is the table under the first heading that starts with "Queue".
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export interface Row {
	/** Index into the board's lines. */
	line: number;
	cells: string[];
}

export interface Table {
	/** The heading's text up to its first `(` or `:`, e.g. "Watch". */
	section: string;
	columns: string[];
	/** The separator line's index; rows follow it. */
	separator: number;
	rows: Row[];
}

export interface Board {
	lines: string[];
	tables: Table[];
}

const SEPARATOR = /^\|(\s*:?-{3,}:?\s*\|)+\s*$/;
const DAY_MS = 86_400_000;
/** How long a parked row lives untouched (the board's own rule). */
export const PARK_DAYS = 30;
export const KEY_LINE = 'ci-autofix-key: ';
export const HELD_LABELS = ['ci-autofix:held', 'ci-autofix:weekly'];
/** The line every comment ci-autofix writes ends with (hadoku_site issue-file/lib.sh). */
export const SIGNATURE = '— ci-autofix';

/** The cells of a `| a | b |` line; an escaped `\|` stays inside its cell. */
export function splitRow(line: string): string[] {
	const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	const cells: string[] = [];
	let cur = '';
	for (let i = 0; i < body.length; i++) {
		if (body[i] === '\\' && body[i + 1] === '|') {
			cur += '\\|';
			i++;
		} else if (body[i] === '|') {
			cells.push(cur.trim());
			cur = '';
		} else cur += body[i];
	}
	cells.push(cur.trim());
	return cells;
}

export const renderRow = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;

const sectionName = (heading: string): string => heading.replace(/^#+\s*/, '').split(/[(:]/)[0].trim();

export function parseBoard(text: string): Board {
	const lines = text.split('\n');
	const tables: Table[] = [];
	let section = '';
	for (let i = 0; i < lines.length; i++) {
		if (/^#{1,6}\s/.test(lines[i])) section = sectionName(lines[i]);
		if (!lines[i].startsWith('|') || !SEPARATOR.test(lines[i + 1] ?? '')) continue;
		const table: Table = { section, columns: splitRow(lines[i]).map((c) => c.toLowerCase()), separator: i + 1, rows: [] };
		let j = i + 2;
		for (; j < lines.length && lines[j].startsWith('|'); j++) table.rows.push({ line: j, cells: splitRow(lines[j]) });
		tables.push(table);
		i = j - 1;
	}
	return { lines, tables };
}

export const cell = (t: Table, r: Row, column: string): string => {
	const at = t.columns.indexOf(column);
	return at === -1 ? '' : (r.cells[at] ?? '');
};

const EMPTY = new Set(['', '—', '-', '–']);

/** A key cell's key, without backticks; empty when the row has none. */
export function keyOf(t: Table, r: Row): string {
	const k = cell(t, r, 'key').replace(/`/g, '').trim();
	return EMPTY.has(k) ? '' : k;
}

/** A match cell's patterns: the backticked items, else the comma- or space-separated words. */
export function patternsOf(t: Table, r: Row): string[] {
	const raw = cell(t, r, 'match').replace(/\\\|/g, '|');
	if (EMPTY.has(raw.trim())) return [];
	const ticked = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
	return (ticked.length ? ticked : raw.split(/[\s,]+/)).filter((p) => p && !EMPTY.has(p));
}

const escape = (s: string): string => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');

/** A glob as a regex source: `**` any run, `*` and `?` within one path segment. */
export function globSource(glob: string): string {
	let out = '';
	for (let i = 0; i < glob.length; i++) {
		if (glob[i] === '*' && glob[i + 1] === '*') {
			out += '.*';
			i++;
		} else if (glob[i] === '*') out += '[^/\\s]*';
		else if (glob[i] === '?') out += '[^/\\s]';
		else out += escape(glob[i]);
	}
	return out;
}

/** Where `pattern` occurs in `text` as a whole name (not inside a longer word or file name), or null. */
export function findIn(text: string, pattern: string): string | null {
	const tail = /[\w]$/.test(pattern) ? '(?![\\w-])' : '';
	const whole = new RegExp(`(?<![\\w.-])${globSource(pattern)}${tail}`).exec(text);
	if (whole) return whole[0];
	// A path pattern also covers a text that names only its file (a Playwright title, a stack line).
	const base = pattern.includes('/') ? pattern.slice(pattern.lastIndexOf('/') + 1) : '';
	if (!base.includes('.')) return null;
	const bare = new RegExp(`(?<![\\w./-])${globSource(base)}(?![\\w-])`).exec(text);
	return bare ? bare[0] : null;
}

const cleanPath = (p: string): string => p.trim().replace(/^\.\//, '').replace(/:\d+(:\d+)?$/, '');

/** Whether a changed or named path and a row's pattern are about the same files. */
export function overlaps(path: string, pattern: string): boolean {
	const p = cleanPath(path);
	const q = cleanPath(pattern);
	if (!p || !q) return false;
	const looksLikePath = (s: string) => s.includes('/') || /\.\w+$/.test(s);
	if (!looksLikePath(q)) return false;
	if (new RegExp(`^${globSource(q)}$`).test(p)) return true;
	const dir = (s: string) => (s.endsWith('/') ? s : `${s}/`);
	if (!/[*?]/.test(q) && (p.startsWith(dir(q)) || q.startsWith(dir(p)))) return true;
	// A bare file name, or a path given from deeper in the tree, matches by its tail.
	return !/[*?]/.test(q) && (p.endsWith(`/${q}`) || q.endsWith(`/${p}`));
}

export interface MatchHit {
	id: string;
	section: string;
	key: string;
	/** The pattern (or the key) that the text named. */
	match: string;
	what: string;
	patterns: string[];
}

/** The rows of every table with a `match` or `key` column that `text` names. */
export function match(board: Board, text: string): MatchHit[] {
	const hits: MatchHit[] = [];
	for (const t of board.tables) {
		if (!t.columns.includes('match') && !t.columns.includes('key')) continue;
		for (const r of t.rows) {
			const key = keyOf(t, r);
			const patterns = patternsOf(t, r);
			const by = key && text.includes(key) ? key : patterns.find((p) => findIn(text, p) !== null);
			if (by) hits.push({ id: cell(t, r, 'id'), section: t.section, key, match: by, what: cell(t, r, 'what'), patterns });
		}
	}
	return hits;
}

export interface Rider {
	id: string;
	section: string;
	key: string;
	what: string;
	expires: string;
	patterns: string[];
	/** The given paths this row's patterns overlap. */
	paths: string[];
}

/** The parked rows (tables with an `expires` column) whose patterns overlap any of `paths`. */
export function riders(board: Board, paths: readonly string[]): Rider[] {
	const out: Rider[] = [];
	for (const t of board.tables) {
		if (!t.columns.includes('expires') || !t.columns.includes('match')) continue;
		for (const r of t.rows) {
			const patterns = patternsOf(t, r);
			const hit = paths.filter((p) => patterns.some((q) => overlaps(p, q)));
			if (hit.length)
				out.push({ id: cell(t, r, 'id'), section: t.section, key: keyOf(t, r), what: cell(t, r, 'what'), expires: cell(t, r, 'expires'), patterns, paths: hit });
		}
	}
	return out;
}

/** What sync knows of a key: the newest issue whose body has its exact key line. */
export interface Issue {
	number: number;
	state: 'OPEN' | 'CLOSED';
	stateReason?: string | null;
	labels: string[];
	createdAt: string;
	closedAt?: string | null;
	updatedAt: string;
	body: string;
	/** For a closed-as-completed issue: the commit that closed it, if the issue names one. */
	commit?: string;
	/** For a closed-not-planned issue: the closing comment's first line. */
	reason?: string;
}

export type Change =
	| { kind: 'promote'; id: string; from: string; issue: number }
	| { kind: 'done'; id: string; from: string; issue: number; commit?: string }
	| { kind: 'not-planned'; id: string; from: string; issue: number; reason?: string }
	| { kind: 'renew'; id: string; from: string; issue: number; expires: string; was: string }
	| { kind: 'expire'; id: string; from: string; expires: string };

export function describeChange(c: Change): string {
	switch (c.kind) {
		case 'promote':
			return `promote ${c.id} (${c.from}) -> Queue as R: ci-autofix acted on #${c.issue} since the row was parked, and it is not held or weekly`;
		case 'done':
			return `remove ${c.id} (${c.from}): #${c.issue} closed as completed${c.commit ? ` by ${c.commit}` : ' (no commit named)'}`;
		case 'not-planned':
			return `remove ${c.id} (${c.from}): #${c.issue} closed not planned${c.reason ? `: ${c.reason}` : ''}`;
		case 'renew':
			return `renew ${c.id} (${c.from}): #${c.issue} was sighted, expires ${c.was} -> ${c.expires}`;
		case 'expire':
			return `remove ${c.id} (${c.from}): expired ${c.expires} with no sighting`;
	}
}

const day = (iso: string): string => iso.slice(0, 10);
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);

const queueOf = (board: Board): Table | undefined => board.tables.find((t) => /^queue/i.test(t.section));

/** The newest issue carrying each key's exact line, from a list of issues. */
export function newestByKey(issues: readonly Issue[]): Map<string, Issue> {
	const out = new Map<string, Issue>();
	for (const i of issues)
		for (const line of i.body.split('\n')) {
			const l = line.replace(/\r$/, '').trim();
			if (!l.startsWith(KEY_LINE)) continue;
			const key = l.slice(KEY_LINE.length).trim();
			const had = out.get(key);
			if (!had || had.createdAt < i.createdAt) out.set(key, i);
		}
	return out;
}

/**
 * Every change the issues ask of the board, then every expiry. A parked row was last touched
 * PARK_DAYS before its `expires`; an issue closed before that is older news than the row and
 * changes nothing, and activity on the issue since then is a sighting that renews the row.
 *
 * An open issue promotes its row only when ci-autofix acted on it after the row was parked (it
 * filed the issue then, or signed a comment then: a sighting it dispatched) and it is not held or
 * weekly. Being open alone is not a dispatch: a person's issue, or one the tracker keyed while
 * parking the row, stays open and parked. `signedAt(n)` is the time of #n's last signed comment;
 * it is asked only for an issue that could promote.
 */
export function planSync(
	board: Board,
	byKey: ReadonlyMap<string, Issue>,
	today: string,
	signedAt: (issue: number) => string | undefined = () => undefined,
): Change[] {
	const changes: Change[] = [];
	const queue = queueOf(board);
	for (const t of board.tables) {
		for (const r of t.rows) {
			const id = cell(t, r, 'id');
			const key = keyOf(t, r);
			const expires = cell(t, r, 'expires');
			const parkedOn = isDay(expires) ? addDays(expires, -PARK_DAYS) : '';
			const issue = key ? byKey.get(key) : undefined;
			let decided = false;
			if (issue) {
				const from = t.section;
				if (issue.state === 'OPEN') {
					const free = !issue.labels.some((l) => HELD_LABELS.includes(l));
					const since = (at: string | undefined) => at !== undefined && day(at) > parkedOn;
					if (t !== queue && queue && parkedOn && free && since(issue.updatedAt) && (since(issue.createdAt) || since(signedAt(issue.number)))) {
						changes.push({ kind: 'promote', id, from, issue: issue.number });
						decided = true;
					}
				} else if (!parkedOn || day(issue.closedAt ?? issue.updatedAt) >= parkedOn) {
					changes.push(
						issue.stateReason === 'NOT_PLANNED'
							? { kind: 'not-planned', id, from, issue: issue.number, reason: issue.reason }
							: { kind: 'done', id, from, issue: issue.number, commit: issue.commit },
					);
					decided = true;
				}
				if (!decided && parkedOn && day(issue.updatedAt) > parkedOn) {
					const renewed = addDays(day(issue.updatedAt), PARK_DAYS);
					if (renewed > expires) {
						changes.push({ kind: 'renew', id, from, issue: issue.number, expires: renewed, was: expires });
						decided = true;
					}
				}
			}
			if (!decided && isDay(expires) && expires < today) changes.push({ kind: 'expire', id, from: t.section, expires });
		}
	}
	return changes;
}

/** Only the expiries: what `expire` does without reading any issue. */
export const planExpire = (board: Board, today: string): Change[] => planSync(board, new Map(), today);

/** The board's text with `changes` applied: rows removed, promoted rows appended to the queue, renewals rewritten. */
export function apply(board: Board, changes: readonly Change[], today: string): string {
	const lines = [...board.lines];
	const byId = new Map<string, { t: Table; r: Row }>();
	for (const t of board.tables) for (const r of t.rows) byId.set(cell(t, r, 'id'), { t, r });
	const drop = new Set<number>();
	const queue = queueOf(board);
	const promoted: string[] = [];
	for (const c of changes) {
		const at = byId.get(c.id);
		if (!at) continue;
		const { t, r } = at;
		if (c.kind === 'renew') {
			const cells = [...r.cells];
			cells[t.columns.indexOf('expires')] = c.expires;
			lines[r.line] = renderRow(cells);
			continue;
		}
		drop.add(r.line);
		if (c.kind !== 'promote' || !queue) continue;
		promoted.push(
			renderRow(
				queue.columns.map((col) => {
					if (col === 'status') return `R since ${today}: #${c.issue} dispatched by ci-autofix`;
					if (col === 'from' && !t.columns.includes('from')) return t.section;
					return cell(t, r, col);
				}),
			),
		);
	}
	if (queue && promoted.length) {
		const after = queue.rows.length ? queue.rows[queue.rows.length - 1].line : queue.separator;
		lines[after] = [lines[after], ...promoted].join('\n');
	}
	return lines.filter((_, i) => !drop.has(i)).join('\n');
}

/** Every issue in `repo` (open and closed) from one listing, filtered locally: the search index lags a new issue. */
export function fetchIssues(repo: string): Issue[] {
	const raw = execFileSync(
		'gh',
		['issue', 'list', '-R', repo, '--state', 'all', '--limit', '5000', '--json', 'number,state,stateReason,labels,body,createdAt,closedAt,updatedAt'],
		{ encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
	);
	return (JSON.parse(raw) as (Omit<Issue, 'labels'> & { labels: { name: string }[] })[]).map((i) => ({ ...i, labels: i.labels.map((l) => l.name) }));
}

const SHA = /\b[0-9a-f]{7,40}\b/;

/** When ci-autofix last signed a comment on #n, or undefined. */
export function lastSigned(repo: string, n: number): string | undefined {
	const raw = execFileSync('gh', ['issue', 'view', String(n), '-R', repo, '--json', 'comments'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const signed = (JSON.parse(raw) as { comments: { body: string; createdAt: string }[] }).comments.filter((c) => c.body.trimEnd().endsWith(SIGNATURE));
	return signed[signed.length - 1]?.createdAt;
}

/** The commit that closed `n` (its close event's commit, else a sha in the last comment), and the last comment's first line. */
export function closingNote(repo: string, n: number): { commit?: string; reason?: string } {
	const gh = (args: string[]) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const events = JSON.parse(gh(['api', `repos/${repo}/issues/${n}/events`, '--paginate', '--slurp'])) as { event: string; commit_id: string | null }[][];
	const closed = events.flat().filter((e) => e.event === 'closed');
	const fromEvent = closed[closed.length - 1]?.commit_id ?? undefined;
	const comments = (JSON.parse(gh(['issue', 'view', String(n), '-R', repo, '--json', 'comments'])) as { comments: { body: string }[] }).comments;
	const last = comments[comments.length - 1]?.body ?? '';
	return {
		commit: fromEvent ? fromEvent.slice(0, 9) : SHA.exec(last)?.[0],
		reason: last.split('\n').find((l) => l.trim())?.trim().slice(0, 160),
	};
}

/** The repo root and the board path, from `--root`, `$DEVKIT_ROOT` or `fallbackRoot`, and the config's `board` field (or `--board`). */
export function locate(argv: string[], fallbackRoot: string): { root: string; board: string; repo: string } {
	const take = (flag: string): string | undefined => {
		const at = argv.indexOf(flag);
		return at === -1 ? undefined : argv.splice(at, 2)[1];
	};
	const root = resolve(take('--root') ?? process.env.DEVKIT_ROOT ?? fallbackRoot);
	const file = join(root, 'devkit.config.json');
	const config = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { board?: string; repo?: string }) : {};
	const named = take('--board') ?? config.board;
	if (!named) throw new Error(`board: ${file} has no "board" field and no --board was given`);
	return { root, board: isAbsolute(named) ? named : resolve(root, named), repo: config.repo ?? '' };
}

const USAGE = 'usage: board.ts [--root <repo>] [--board <file>] match --text "<text>" | riders <path>… | sync [--write] [--today YYYY-MM-DD] | expire [--write] [--today YYYY-MM-DD]';

/** Runs one command; returns the exit code. `fallbackRoot` is the repo the entry point sits in. */
export function main(argv: string[], fallbackRoot: string, out: (s: string) => void = console.log): number {
	const args = [...argv];
	const { board: file, repo } = locate(args, fallbackRoot);
	const board = parseBoard(readFileSync(file, 'utf8'));
	const [cmd, ...rest] = args;
	if (cmd === 'match') {
		const at = rest.indexOf('--text');
		if (at === -1 || rest[at + 1] === undefined) throw new Error(USAGE);
		out(JSON.stringify(match(board, rest[at + 1]), null, 2));
		return 0;
	}
	if (cmd === 'riders') {
		if (!rest.length) throw new Error(USAGE);
		out(JSON.stringify(riders(board, rest), null, 2));
		return 0;
	}
	if (cmd === 'sync' || cmd === 'expire') {
		const write = rest.includes('--write');
		const todayAt = rest.indexOf('--today');
		const today = todayAt === -1 ? new Date().toISOString().slice(0, 10) : rest[todayAt + 1];
		if (!isDay(today ?? '')) throw new Error(USAGE);
		let changes: Change[];
		if (cmd === 'expire') changes = planExpire(board, today);
		else {
			if (!repo) throw new Error('board: devkit.config.json names no "repo" to read issues from');
			changes = planSync(board, newestByKey(fetchIssues(repo)), today, (n) => lastSigned(repo, n));
			for (const c of changes)
				if (c.kind === 'done' || c.kind === 'not-planned') {
					const note = closingNote(repo, c.issue);
					if (c.kind === 'done') c.commit = note.commit;
					else c.reason = note.reason;
				}
		}
		for (const c of changes) out(describeChange(c));
		if (!changes.length) out(`board: ${cmd}: nothing to change (${today})`);
		else if (write) {
			writeFileSync(file, apply(board, changes, today));
			out(`board: wrote ${changes.length} change(s) to ${file}`);
		} else out(`board: ${changes.length} change(s), not written (pass --write)`);
		return 0;
	}
	throw new Error(USAGE);
}

if (import.meta.main) {
	try {
		process.exit(main(process.argv.slice(2), process.cwd()));
	} catch (err) {
		console.error((err as Error).message);
		process.exit(2);
	}
}
