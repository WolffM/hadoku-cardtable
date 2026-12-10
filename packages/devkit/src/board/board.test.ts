import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
	apply,
	findIn,
	main,
	match,
	newestByKey,
	overlaps,
	parseBoard,
	planExpire,
	planSync,
	riders,
	splitRow,
	type Issue,
} from './board.ts';

const BOARD = `# A board

Prose with a | pipe that is not a table.

## Queue: P and R

| id | what | from | status | size | jar | key | match |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R-ONE | a red | ci | open | S | no | \`app/ci/one-red\` | \`e2e/one.spec.ts\` |

## Elsewhere: another repo owns it

| id | what | owner |
| --- | --- | --- |
| E-1 | someone else's | other#1 |

## Jar queue (W until a player hits one)

| id | what | size | expires | key | match |
| --- | --- | --- | --- | --- | --- |
| J-1 | AI pays wrong | M | 2027-01-08 | — | \`**/ComputerUtilMana.java\` |

## Watch (W): promoted at 3× in 14 days

| id | what | from | expires | key | match |
| --- | --- | --- | --- | --- | --- |
| W-HOVER | hover opens no inspector | run | 2027-01-08 | \`app/forge/hover-missing\` | \`e2e/w69-hidden.spec.ts\` |
| W-HELD | held flake | run | 2027-01-08 | \`app/forge/held-flake\` | \`e2e/held.spec.ts\` |
| W-DISK | claw disk full | ci | 2027-01-08 | \`app/ci/claw-tmp-full\` | \`ENOSPC\` |
| W-OLD | old news | run | 2026-12-01 | — | \`games/x/src/old.ts\` |
| W-PIPE | a \\| b | run | 2027-01-08 | — | — |

## Hygiene (H): rides along only

| id | what | size | expires | key | match |
| --- | --- | --- | --- | --- | --- |
| H-DIR | agent leftovers | S | 2027-01-08 | — | \`apps/agent/src/\` |
| H-GLOB | css fallbacks | S | 2027-01-08 | — | \`games/x/ui/**/*.css\` |
| H-JOB | a job name | S | 2027-01-08 | — | \`forge-e2e\` |

The end.
`;

const issue = (over: Partial<Issue> & { number: number; key: string }): Issue => ({
	state: 'OPEN',
	labels: [],
	createdAt: '2026-12-10T00:00:00Z',
	updatedAt: '2026-12-10T00:00:00Z',
	...over,
	body: over.body ?? `what failed\n\nci-autofix-key: ${over.key}`,
});
const keyed = (...xs: Issue[]) => newestByKey(xs);

describe('parseBoard', () => {
	it('reads each table by its header names under a short section name', () => {
		const b = parseBoard(BOARD);
		expect(b.tables.map((t) => t.section)).toEqual(['Queue', 'Elsewhere', 'Jar queue', 'Watch', 'Hygiene']);
		expect(b.tables[3].columns).toEqual(['id', 'what', 'from', 'expires', 'key', 'match']);
		expect(b.tables[3].rows.map((r) => r.cells[0])).toEqual(['W-HOVER', 'W-HELD', 'W-DISK', 'W-OLD', 'W-PIPE']);
	});

	it('keeps an escaped pipe inside its cell', () => {
		expect(splitRow('| W-PIPE | a \\| b | run |')).toEqual(['W-PIPE', 'a \\| b', 'run']);
	});
});

describe('match', () => {
	const b = parseBoard(BOARD);
	const ids = (text: string) => match(b, text).map((h) => h.id);

	it('finds a row by its test path, in a path, a stack line or a bare file name', () => {
		expect(ids('/runner/work/e2e/w69-hidden.spec.ts:135:3')).toEqual(['W-HOVER']);
		expect(ids('[chromium] › w69-hidden.spec.ts:135:3 › hover')).toEqual(['W-HOVER']);
		expect(match(b, 'e2e/w69-hidden.spec.ts')[0]).toMatchObject({ id: 'W-HOVER', section: 'Watch', key: 'app/forge/hover-missing', match: 'e2e/w69-hidden.spec.ts' });
	});

	it('finds a row by its key, a glob or an error word', () => {
		expect(match(b, 'filed as app/ci/one-red')[0]).toMatchObject({ id: 'R-ONE', match: 'app/ci/one-red' });
		expect(ids('at forge/forge-ai/src/main/java/forge/ai/ComputerUtilMana.java:1153')).toEqual(['J-1']);
		expect(ids("Error: ENOSPC: no space left on device, write '/tmp/x'")).toEqual(['W-DISK']);
		expect(ids('job forge-e2e (3) failed')).toEqual(['H-JOB']);
	});

	it('does not match inside a longer name', () => {
		expect(ids('e2e/w69-hidden.spec.tsx')).toEqual([]);
		expect(ids('e2e/other/w69-hidden.spec.ts')).toEqual([]);
		expect(ids('xw69-hidden.spec.ts')).toEqual([]);
		expect(ids('cardtable-forge-e2e-evidence')).toEqual([]);
		expect(ids('nothing related')).toEqual([]);
	});

	it('glob stars stay inside one path segment unless doubled', () => {
		expect(findIn('games/x/ui/src/a/b.css', 'games/x/ui/**/*.css')).toBe('games/x/ui/src/a/b.css');
		expect(findIn('e2e/w67-counter-a.spec.ts', 'e2e/w67-counter*.spec.ts')).toBe('e2e/w67-counter-a.spec.ts');
		expect(findIn('e2e/w67-counter/a.spec.ts', 'e2e/w67-counter*.spec.ts')).toBeNull();
	});
});

describe('riders', () => {
	const b = parseBoard(BOARD);
	const ids = (...paths: string[]) => riders(b, paths).map((r) => r.id);

	it('lists parked rows whose files overlap the paths, with the paths that hit', () => {
		expect(riders(b, ['./e2e/w69-hidden.spec.ts:135', 'README.md'])).toEqual([
			{
				id: 'W-HOVER',
				section: 'Watch',
				key: 'app/forge/hover-missing',
				what: 'hover opens no inspector',
				expires: '2027-01-08',
				patterns: ['e2e/w69-hidden.spec.ts'],
				paths: ['./e2e/w69-hidden.spec.ts:135'],
			},
		]);
	});

	it('overlaps by glob, by directory either way, and by a file name', () => {
		expect(ids('apps/agent/src/jvm.ts')).toEqual(['H-DIR']);
		expect(ids('apps/agent')).toEqual(['H-DIR']);
		expect(ids('games/x/ui/src/deep/a.css')).toEqual(['H-GLOB']);
		expect(ids('forge/forge-ai/src/main/java/forge/ai/ComputerUtilMana.java')).toEqual(['J-1']);
		expect(ids('w69-hidden.spec.ts')).toEqual(['W-HOVER']);
	});

	it('leaves out queue rows and patterns that are not paths', () => {
		expect(ids('e2e/one.spec.ts')).toEqual([]);
		expect(ids('forge-e2e')).toEqual([]);
		expect(overlaps('apps/agentx/a.ts', 'apps/agent/src/')).toBe(false);
	});
});

describe('newestByKey', () => {
	it('takes the newest issue with the exact key line, not a key that starts with it', () => {
		const m = keyed(
			issue({ number: 1, key: 'app/forge/hover-missing', state: 'CLOSED', createdAt: '2026-10-01T00:00:00Z' }),
			issue({ number: 9, key: 'app/forge/hover-missing', createdAt: '2026-12-01T00:00:00Z' }),
			issue({ number: 5, key: 'app/forge/hover-missing-2', createdAt: '2026-12-09T00:00:00Z' }),
			issue({ number: 6, key: 'x', body: 'mentions ci-autofix-key: app/forge/hover-missing inline only' }),
		);
		expect(m.get('app/forge/hover-missing')?.number).toBe(9);
		expect(m.get('app/forge/hover-missing-2')?.number).toBe(5);
	});

	it('reads a CRLF body', () => {
		expect(keyed(issue({ number: 2, key: 'k', body: 'a\r\nci-autofix-key: k\r\n' })).get('k')?.number).toBe(2);
	});
});

describe('planSync', () => {
	const b = parseBoard(BOARD);
	const today = '2026-12-10';

	it('promotes a parked row whose issue is open and dispatched; a held or weekly one stays', () => {
		const changes = planSync(
			b,
			keyed(
				issue({ number: 313, key: 'app/forge/hover-missing' }),
				issue({ number: 340, key: 'app/forge/held-flake', labels: ['ci-autofix:held'], updatedAt: '2026-12-09T00:00:00Z' }),
				issue({ number: 341, key: 'app/ci/claw-tmp-full', labels: ['ci-autofix:weekly'], updatedAt: '2026-12-09T00:00:00Z' }),
				issue({ number: 7, key: 'app/ci/one-red' }),
			),
			today,
		);
		expect(changes).toEqual([
			{ kind: 'promote', id: 'W-HOVER', from: 'Watch', issue: 313 },
			{ kind: 'expire', id: 'W-OLD', from: 'Watch', expires: '2026-12-01' },
		]);
	});

	it('promotes an older open issue only on a comment ci-autofix signed after the row was parked', () => {
		const old = issue({ number: 116, key: 'app/forge/hover-missing', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-12-10T09:00:00Z' });
		const asked: number[] = [];
		const signed = (at?: string) => (n: number) => (asked.push(n), at);
		expect(planSync(b, keyed(old), today, signed(undefined)).filter((c) => c.id === 'W-HOVER')).toEqual([
			{ kind: 'renew', id: 'W-HOVER', from: 'Watch', issue: 116, expires: '2027-01-09', was: '2027-01-08' },
		]);
		expect(planSync(b, keyed(old), today, signed('2026-12-05T00:00:00Z')).filter((c) => c.id === 'W-HOVER')[0].kind).toBe('renew');
		expect(planSync(b, keyed(old), today, signed('2026-12-10T08:00:00Z')).filter((c) => c.id === 'W-HOVER')).toEqual([
			{ kind: 'promote', id: 'W-HOVER', from: 'Watch', issue: 116 },
		]);
		expect(asked).toEqual([116, 116, 116]);
	});

	it('leaves an open issue untouched since the row was parked, without asking for its comments', () => {
		const quiet = issue({ number: 65, key: 'app/forge/hover-missing', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-12-09T00:00:00Z' });
		expect(planSync(b, keyed(quiet), today, () => { throw new Error('asked'); }).map((c) => c.id)).toEqual(['W-OLD']);
	});

	it('removes a row whose issue closed after it was parked, with the commit or the reason', () => {
		const closed = (n: number, key: string, stateReason: string, extra: Partial<Issue> = {}) =>
			issue({ number: n, key, state: 'CLOSED', stateReason, closedAt: '2026-12-10T00:00:00Z', ...extra });
		expect(
			planSync(
				b,
				keyed(
					closed(313, 'app/forge/hover-missing', 'COMPLETED', { commit: 'abc1234' }),
					closed(340, 'app/forge/held-flake', 'NOT_PLANNED', { reason: 'not reproduced in 20 runs' }),
					closed(7, 'app/ci/one-red', 'COMPLETED'),
				),
				today,
			).filter((c) => c.kind !== 'expire'),
		).toEqual([
			{ kind: 'done', id: 'R-ONE', from: 'Queue', issue: 7, commit: undefined },
			{ kind: 'done', id: 'W-HOVER', from: 'Watch', issue: 313, commit: 'abc1234' },
			{ kind: 'not-planned', id: 'W-HELD', from: 'Watch', issue: 340, reason: 'not reproduced in 20 runs' },
		]);
	});

	it('leaves a row whose issue closed before the row was parked (a later sighting the issue does not cover)', () => {
		const old = issue({ number: 127, key: 'app/forge/hover-missing', state: 'CLOSED', stateReason: 'NOT_PLANNED', closedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
		expect(planSync(b, keyed(old), today).map((c) => c.id)).toEqual(['W-OLD']);
	});

	it('renews a row whose issue was sighted since it was parked, and spares it from expiry', () => {
		const held = issue({ number: 340, key: 'app/forge/held-flake', labels: ['ci-autofix:held'], updatedAt: '2026-12-20T08:00:00Z' });
		expect(planSync(b, keyed(held), '2027-01-09').filter((c) => c.id === 'W-HELD')).toEqual([
			{ kind: 'renew', id: 'W-HELD', from: 'Watch', issue: 340, expires: '2027-01-19', was: '2027-01-08' },
		]);
	});

	it('expires every parked row past its day with no sighting, and nothing in the queue', () => {
		expect(planExpire(b, '2027-01-09').map((c) => c.id)).toEqual(['J-1', 'W-HOVER', 'W-HELD', 'W-DISK', 'W-OLD', 'W-PIPE', 'H-DIR', 'H-GLOB', 'H-JOB']);
		expect(planExpire(b, '2027-01-08').map((c) => c.id)).toEqual(['W-OLD']);
	});
});

describe('apply', () => {
	const b = parseBoard(BOARD);

	it('moves a promoted row to the end of the queue, by column name', () => {
		const out = apply(b, [{ kind: 'promote', id: 'W-HOVER', from: 'Watch', issue: 313 }], '2026-12-10');
		const q = parseBoard(out).tables[0];
		expect(q.rows.map((r) => r.cells)).toEqual([
			['R-ONE', 'a red', 'ci', 'open', 'S', 'no', '`app/ci/one-red`', '`e2e/one.spec.ts`'],
			['W-HOVER', 'hover opens no inspector', 'run', 'R since 2026-12-10: #313 dispatched by ci-autofix', '', '', '`app/forge/hover-missing`', '`e2e/w69-hidden.spec.ts`'],
		]);
		expect(out).not.toMatch(/\| W-HOVER \| hover opens no inspector \| run \| 2027-01-08/);
	});

	it('names the section as `from` when the source table has none', () => {
		const q = parseBoard(apply(b, [{ kind: 'promote', id: 'J-1', from: 'Jar queue', issue: 4 }], '2026-12-10')).tables[0];
		expect(q.rows[1].cells.slice(0, 5)).toEqual(['J-1', 'AI pays wrong', 'Jar queue', 'R since 2026-12-10: #4 dispatched by ci-autofix', 'M']);
	});

	it('removes rows, rewrites a renewal, and leaves every other line as it was', () => {
		const out = apply(
			b,
			[
				{ kind: 'expire', id: 'W-OLD', from: 'Watch', expires: '2026-12-01' },
				{ kind: 'done', id: 'H-JOB', from: 'Hygiene', issue: 3 },
				{ kind: 'renew', id: 'W-PIPE', from: 'Watch', issue: 2, expires: '2027-01-19', was: '2027-01-08' },
			],
			'2026-12-10',
		);
		expect(out).toBe(
			BOARD.replace(/^\| W-OLD .*\n/m, '')
				.replace(/^\| H-JOB .*\n/m, '')
				.replace('| W-PIPE | a \\| b | run | 2027-01-08 |', '| W-PIPE | a \\| b | run | 2027-01-19 |'),
		);
	});
});

describe('main', () => {
	let dir = '';
	afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

	const setup = (config: object = { repo: 'o/r', board: 'b.md' }) => {
		dir = mkdtempSync(join(tmpdir(), 'board-'));
		writeFileSync(join(dir, 'devkit.config.json'), JSON.stringify(config));
		writeFileSync(join(dir, 'b.md'), BOARD);
		return join(dir, 'b.md');
	};

	it('reads the board the config names, from any working directory', () => {
		setup();
		const out: string[] = [];
		expect(main(['--root', dir, 'match', '--text', 'w69-hidden.spec.ts'], '/nowhere', (s) => out.push(s))).toBe(0);
		expect(JSON.parse(out[0]).map((h: { id: string }) => h.id)).toEqual(['W-HOVER']);
	});

	it('prints expiries and writes them only with --write', () => {
		const file = setup({ repo: 'o/r' });
		const out: string[] = [];
		main(['--root', dir, '--board', file, 'expire', '--today', '2026-12-10'], '/nowhere', (s) => out.push(s));
		expect(out).toEqual(['remove W-OLD (Watch): expired 2026-12-01 with no sighting', 'board: 1 change(s), not written (pass --write)']);
		expect(readFileSync(file, 'utf8')).toBe(BOARD);
		main(['--root', dir, '--board', file, 'expire', '--today', '2026-12-10', '--write'], '/nowhere', () => {});
		expect(readFileSync(file, 'utf8')).not.toContain('W-OLD');
	});

	it('refuses a root whose config names no board', () => {
		setup({});
		expect(() => main(['--root', dir, 'match', '--text', 'x'], '/nowhere')).toThrow(/no "board" field/);
	});
});

describe('the module', () => {
	it('imports node built-ins only, so it runs from a bare checkout with no node_modules', () => {
		const src = readFileSync(new URL('./board.ts', import.meta.url), 'utf8');
		const specifiers = [...src.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
		expect(specifiers.length).toBeGreaterThan(0);
		expect(specifiers.filter((s) => !s.startsWith('node:'))).toEqual([]);
	});
});
