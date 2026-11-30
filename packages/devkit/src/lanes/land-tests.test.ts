import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, 'land-tests.sh');
const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A scratch repo holding `files` (path → content), committed, as a land's worktree is. */
function repo(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), 'land-tests-'));
	dirs.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
	git('init', '-q');
	git('add', '.');
	git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fixture');
	return root;
}

/** The command land-tests.sh picks for `changed`, run in `root`. */
function pick(root: string, changed: string[], env: NodeJS.ProcessEnv = {}, runAll?: string): string {
	const r = spawnSync('bash', [SCRIPT, ...(runAll === undefined ? [] : [runAll])], {
		cwd: root,
		input: changed.join('\n'),
		env: { ...process.env, DK_TESTS_WHOLE: '', DK_TESTS_RELATED_ONLY: '', ...env },
		encoding: 'utf8',
	});
	expect(r.stderr).toBe('');
	expect(r.status).toBe(0);
	return r.stdout.trim();
}

/** The test files a `vitest related` command names, sorted. */
const named = (command: string): string[] => {
	const m = /^pnpm exec vitest related --run --passWithNoTests (.*)$/.exec(command);
	if (m === null) throw new Error(`not a related run: ${command}`);
	return m[1]!.split(' ').sort();
};

const tree = {
	'src/a.ts': 'export const a = 1;\n',
	'src/a.test.ts': "import { a } from './a.ts';\n",
	'src/style.css': '.x {}\n',
	'src/style.test.ts': "readFileSync('style.css');\n",
	'src/reader.test.ts': '// @reads docs/data/\n',
	'docs/data/table.md': '# t\n',
	'docs/notes.md': '# notes\n',
	'scripts/layers/ratchet.test.ts': '// counts every file\n',
	'scripts/motion/ratchet.test.ts': '// counts every file\n',
	'tools/size.ratchet.test.ts': '// counts every file\n',
	'src/not-a-ratchet.test.ts': '// an ordinary suite\n',
};
const RATCHETS = ['scripts/layers/ratchet.test.ts', 'scripts/motion/ratchet.test.ts', 'tools/size.ratchet.test.ts'];

describe('land-tests.sh', () => {
	// A ratchet counts the whole tree from disk, so `related` never reaches it from the file that moved
	// its count: a land that ran related suites only went green and turned main red (the motion ratchet,
	// a bare requestAnimationFrame in a .tsx).
	it('runs every ratchet beside the suites a source change reaches', () => {
		expect(named(pick(repo(tree), ['src/a.ts']))).toEqual(['src/a.ts', ...RATCHETS].sort());
	});

	it('runs every ratchet when no source file changed', () => {
		expect(named(pick(repo(tree), ['docs/notes.md']))).toEqual([...RATCHETS].sort());
	});

	it('names a ratchet that changed once', () => {
		expect(named(pick(repo(tree), ['scripts/motion/ratchet.test.ts']))).toEqual([...RATCHETS].sort());
	});

	it('runs no unit suite in a tree that has no ratchet and a change no suite reads', () => {
		const { 'scripts/layers/ratchet.test.ts': _l, 'scripts/motion/ratchet.test.ts': _m, 'tools/size.ratchet.test.ts': _s, ...rest } = tree;
		expect(pick(repo(rest), ['docs/notes.md'])).toBe("echo 'land: no source file changed — no unit suite to run'");
	});

	it('still reaches a suite by its @reads line and by a non-code file it names', () => {
		expect(named(pick(repo(tree), ['docs/data/table.md']))).toEqual(['src/reader.test.ts', ...RATCHETS].sort());
		expect(named(pick(repo(tree), ['src/style.css']))).toEqual(['src/style.css', 'src/style.test.ts', ...RATCHETS].sort());
	});

	it('runs every suite for a whole path, a run-all line or a deleted module', () => {
		const root = repo({ ...tree, 'run-all.txt': '# config\n^vitest\\.config\\.ts$\n' });
		expect(pick(root, ['src/a.ts', 'packages/x/y.ts'], { DK_TESTS_WHOLE: '(^packages/)' })).toBe('pnpm run test');
		expect(pick(root, ['vitest.config.ts'], {}, 'run-all.txt')).toBe('pnpm run test');
		expect(pick(root, ['src/gone.ts'])).toBe('pnpm run test');
	});

	it('keeps a related-only path out of the whole run', () => {
		expect(named(pick(repo(tree), ['src/a.ts'], { DK_TESTS_WHOLE: '(^src/)', DK_TESTS_RELATED_ONLY: '(^src/a\\.ts$)' }))).toEqual(['src/a.ts', ...RATCHETS].sort());
	});
});
