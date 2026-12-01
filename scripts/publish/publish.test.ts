import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { plan, renameSiblings, repointDeclaration } from './build.ts';
import { PUBLISHED, publishManifest, publishedName, siblingVersion, type Manifest } from './manifest.ts';
import { packPublished, type Exec } from './published.ts';
import { lost } from './shipped.ts';
import { breaks, isBreakingBump } from './surface.ts';

const REPO = join(import.meta.dirname, '..', '..');
const read = (name: string): Manifest => JSON.parse(readFileSync(join(REPO, 'packages', name, 'package.json'), 'utf8')) as Manifest;
const versions = (sibling: string): string => `9.${PUBLISHED.indexOf(sibling.replace('@wolffm/', '') as (typeof PUBLISHED)[number])}.0`;

describe('the published manifest', () => {
	it.each(PUBLISHED.map((name) => [name]))('%s is @wolffm/<name>, public on GitHub Packages, carrying dist and the licence only', (name) => {
		const workspace = read(name);
		const pkg = publishManifest(workspace, versions);
		expect(pkg.name).toBe(`@wolffm/${name}`);
		expect(pkg.private).toBeUndefined();
		expect(pkg.license).toBe('MIT');
		expect(pkg.files).toEqual(['dist', 'LICENSE']);
		expect(existsSync(join(REPO, 'packages', name, 'LICENSE'))).toBe(true);
		expect(pkg.devDependencies).toBeUndefined();
		// The workflow builds from this manifest, after writing it: the build's leave-out list rides along.
		expect(pkg.publishLeaveOut).toEqual(workspace.publishLeaveOut);
		expect(pkg.publishConfig).toEqual({ registry: 'https://npm.pkg.github.com', access: 'public' });
		// Nothing a registry cannot resolve, and every sibling at the exact version this run gave it.
		const deps = { ...pkg.dependencies, ...pkg.peerDependencies };
		expect(Object.values(deps).filter((s) => /^(npm|workspace|file|link):/.test(s))).toEqual([]);
		for (const [dep, spec] of Object.entries(deps)) {
			if (publishedName(dep.replace('@wolffm/', '@hadoku/')) !== null) expect(spec).toBe(versions(dep));
		}
		expect(Object.keys(deps).filter((d) => d.startsWith('@hadoku/'))).toEqual([]);
	});

	it('maps a named source export to its dist pair', () => {
		const pkg = publishManifest(read('service-kernel'), versions);
		expect(pkg.exports['./auth']).toEqual({ types: './dist/auth/index.d.ts', import: './dist/auth/index.js' });
		expect(Object.keys(pkg.exports)).toEqual(Object.keys(read('service-kernel').exports));
		// rooms-server is a peer: the app's own copy serves the kernel, so an app that builds its own
		// (watchparty) installs no second one. Any 0.45 or later: a floor, so the first 0.46 does not leave it out.
		expect(pkg.dependencies?.['@wolffm/rooms-server']).toBeUndefined();
		expect(pkg.peerDependencies?.['@wolffm/rooms-server']).toBe('>=0.45.0');
		expect(pkg.peerDependencies?.['@wolffm/rooms-protocol']).toBe('>=0.45.0');
	});

	it('maps a wildcard export, with and without the extension in the specifier', () => {
		expect(publishManifest(read('game-server'), versions).exports).toEqual({ './*': { types: './dist/*.d.ts', import: './dist/*.js' } });
		expect(publishManifest(read('game-ui'), versions).exports).toEqual({
			// game-ui's own extensionless named exports (wave s3 §G.5) — `.tsx` sources, same dist
			// pair shape as a `.ts` one.
			'./front/Gallery': { types: './dist/front/Gallery.d.ts', import: './dist/front/Gallery.js' },
			'./front/icons': { types: './dist/front/icons.d.ts', import: './dist/front/icons.js' },
			'./front/LobbyShell': { types: './dist/front/LobbyShell.d.ts', import: './dist/front/LobbyShell.js' },
			'./front/PatchNotesCard': { types: './dist/front/PatchNotesCard.d.ts', import: './dist/front/PatchNotesCard.js' },
			'./front/RoomFront': { types: './dist/front/RoomFront.d.ts', import: './dist/front/RoomFront.js' },
			'./seats/SeatChip': { types: './dist/seats/SeatChip.d.ts', import: './dist/seats/SeatChip.js' },
			'./seats/SpectatorRow': { types: './dist/seats/SpectatorRow.d.ts', import: './dist/seats/SpectatorRow.js' },
			'./*.ts': { types: './dist/*.d.ts', import: './dist/*.js' },
			'./*.tsx': { types: './dist/*.d.ts', import: './dist/*.js' },
			'./*.css': './dist/*.css',
		});
	});

	it("maps the extensionless ./front/RoomFront export to its dist pair (wave s3 §G.5, re-cut #3: a .tsx source, not only a .ts one)", () => {
		expect(publishManifest(read('game-ui'), versions).exports['./front/RoomFront']).toEqual({
			types: './dist/front/RoomFront.d.ts',
			import: './dist/front/RoomFront.js',
		});
	});

	it('takes an exact peer as a floor within its major', () => {
		expect(publishManifest(read('game-ui'), versions).peerDependencies).toEqual({ react: '^19.2.8', 'react-dom': '^19.2.8' });
	});

	it('names game-server\'s siblings under their published names', () => {
		const deps = publishManifest(read('game-server'), versions).dependencies!;
		expect(deps['@wolffm/service-kernel']).toBe(versions('@wolffm/service-kernel'));
		expect(deps['@wolffm/platform-wire']).toBe(versions('@wolffm/platform-wire'));
	});

	it('refuses an alias whose key and target disagree, a non-source export, and an unpublished sibling', () => {
		const kernel = read('service-kernel');
		expect(() => publishManifest({ ...kernel, dependencies: { '@wolffm/rooms-server': 'npm:@hadoku/rooms-protocol@1.0.0' } }, versions)).toThrow(/aliases @hadoku\/rooms-protocol/);
		expect(() => publishManifest({ ...kernel, exports: { './auth': './dist/auth/index.js' } }, versions)).toThrow(/not \.\/src\/<path>\.ts/);
		expect(() => publishManifest({ ...kernel, dependencies: { '@hadoku/shared': 'workspace:*' } }, versions)).toThrow(/does not publish/);
		expect(() => publishManifest({ ...kernel, name: '@hadoku/shared' }, versions)).toThrow(/not a package this repo publishes/);
	});

	it('leaves the workspace manifest alone', () => {
		const workspace = read('game-ui');
		publishManifest(workspace, versions);
		expect(workspace.name).toBe('@hadoku/game-ui');
		expect(workspace.private).toBe(true);
	});

	it('is published in the same order the workflow publishes it, a package after its siblings', () => {
		const workflow = readFileSync(join(REPO, '.github', 'workflows', 'publish-kernel.yml'), 'utf8');
		const legs = [...workflow.matchAll(/- \{ package: ([a-z-]+), npmjs: (NPMJS_[A-Z_]+) \}/g)];
		expect(legs.map((m) => m[1])).toEqual([...PUBLISHED]);
		for (const m of legs) expect(m[2]).toBe(`NPMJS_${m[1]!.toUpperCase().replaceAll('-', '_')}`);
		for (const [i, name] of PUBLISHED.entries()) {
			const workspace = read(name);
			for (const [dep, spec] of Object.entries({ ...workspace.dependencies, ...workspace.peerDependencies })) {
				if (spec.startsWith('workspace:')) expect(PUBLISHED.indexOf(dep.replace('@hadoku/', '') as (typeof PUBLISHED)[number]), `${name} → ${dep}`).toBeLessThan(i);
			}
		}
	});
});

describe('a sibling’s version', () => {
	it('is the one this run staged when its leg wrote it, else the registry’s, and a staged file that is not a version fails', () => {
		const dir = mkdtempSync(join(tmpdir(), 'publish-versions-'));
		try {
			writeFileSync(join(dir, 'platform-wire'), '0.1.68\n');
			const registry = (p: string) => (p === '@wolffm/host-wire' ? '0.1.40' : 'unexpected');
			expect(siblingVersion(dir, '@wolffm/platform-wire', registry)).toBe('0.1.68');
			expect(siblingVersion(dir, '@wolffm/host-wire', registry)).toBe('0.1.40');
			expect(siblingVersion(undefined, '@wolffm/host-wire', registry)).toBe('0.1.40');
			writeFileSync(join(dir, 'room-ask'), 'oops');
			expect(() => siblingVersion(dir, '@wolffm/room-ask', registry)).toThrow(/not a version/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('the published build', () => {
	const dirs: string[] = [];
	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});
	function tree(files: Record<string, string>): string {
		const root = mkdtempSync(join(tmpdir(), 'publish-plan-'));
		dirs.push(root);
		for (const [file, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, 'src', file)), { recursive: true });
			writeFileSync(join(root, 'src', file), text);
		}
		return join(root, 'src');
	}

	it('leaves out tests, fixtures, a file that leaves the package and everything that imports one', () => {
		const p = plan(
			tree({
				'a.ts': "import { b } from './b.js';\nimport './look.css';",
				'b.ts': "export const b = 1;",
				'look.css': '.x {}',
				'a.test.ts': "import { a } from './a.ts';",
				'help.testing.ts': '',
				'uses-vitest.ts': "import { it } from 'vitest';",
				'fixtures/toy.ts': '',
				'escapes.ts': "import x from '../../../hosting.json' with { type: 'json' };",
				'via.tsx': "import { y } from './escapes.ts';",
				'via2.ts': "export * from './via.js';",
			}),
		);
		expect(p.keep).toEqual(['a.ts', 'b.ts']);
		expect(p.assets).toEqual(['look.css']);
		expect(Object.fromEntries(p.dropped.map((d) => [d.file, d.why]))).toEqual({
			'a.test.ts': 'test or test support',
			'escapes.ts': 'imports ../../../hosting.json, outside the package',
			'fixtures/toy.ts': 'test or test support',
			'help.testing.ts': 'test or test support',
			'uses-vitest.ts': 'imports a test library',
			'via.tsx': 'imports escapes.ts, which is left out',
			'via2.ts': 'imports via.tsx, which is left out',
		});
	});

	it('leaves out what the package lists in publishLeaveOut, a directory or one file, and its importers', () => {
		const p = plan(
			tree({
				'kernel.ts': "export const k = 1;",
				'hosting/fleet.ts': "export const hosts = ['node-a'];",
				'hosting/deep/rules.ts': '',
				'one.ts': '',
				'uses-hosting.ts': "import { hosts } from './hosting/fleet.js';",
				'hostingless.ts': '',
			}),
			['hosting/', 'one.ts'],
		);
		expect(p.keep).toEqual(['hostingless.ts', 'kernel.ts']);
		expect(Object.fromEntries(p.dropped.map((d) => [d.file, d.why]))).toEqual({
			'hosting/deep/rules.ts': 'under publishLeaveOut hosting/',
			'hosting/fleet.ts': 'under publishLeaveOut hosting/',
			'one.ts': 'under publishLeaveOut one.ts',
			'uses-hosting.ts': 'imports hosting/fleet.ts, which is left out',
		});
	});

	it('points a declaration\'s relative .ts/.tsx specifiers at .js, and nothing else', () => {
		const text = "export * from './a.ts';\nimport type { B } from \"../b.tsx\";\nexport type C = import('./c.ts').C;\nimport x from 'pkg/x.ts';";
		expect(repointDeclaration(text)).toBe("export * from './a.js';\nimport type { B } from \"../b.js\";\nexport type C = import('./c.js').C;\nimport x from 'pkg/x.ts';");
	});

	it('renames a published sibling\'s import and leaves every other @hadoku name', () => {
		const text = "import { a } from '@hadoku/platform-wire/look';\nconst m = import(\"@hadoku/game-ui/http.ts\");\nimport '@hadoku/shared';\n// @hadoku/platform-wire in a comment";
		expect(renameSiblings(text)).toBe("import { a } from '@wolffm/platform-wire/look';\nconst m = import(\"@wolffm/game-ui/http.ts\");\nimport '@hadoku/shared';\n// @hadoku/platform-wire in a comment");
	});
});

describe('what a package ships', () => {
	// A source the build leaves out for any reason but being a test is a decision, so publishLeaveOut
	// names it. @hadoku/game-ui 0.1.104 lost six modules to one relative import into another
	// package's src/, and only a printed line said so.
	it.each(PUBLISHED.map((name) => [name]))('%s leaves out no source it does not name in publishLeaveOut', (name) => {
		const leaveOut = (read(name).publishLeaveOut as string[] | undefined) ?? [];
		const silent = plan(join(REPO, 'packages', name, 'src'), leaveOut).dropped.filter((d) => !/test|publishLeaveOut/.test(d.why));
		expect(silent).toEqual([]);
	});

	// hadoku-actions' publish-npmjs refuses a tarball that names a fleet host (its prepare.mjs, the
	// same pattern), and the refusal only shows in the publish run: game-server sat at 0.1.136 on
	// npmjs for two source comments. Name the role (the production host, a node) instead.
	it.each(PUBLISHED.map((name) => [name]))('%s ships no fleet host name', (name) => {
		const src = join(REPO, 'packages', name, 'src');
		const leaveOut = (read(name).publishLeaveOut as string[] | undefined) ?? [];
		const hits = plan(src, leaveOut).keep.flatMap((file) =>
			readFileSync(join(src, file), 'utf8')
				.split('\n')
				.flatMap((line, i) => (/\bhokon\b|\bclaw-?\d+\b|\.ts\.net\b/i.test(line) ? [`${file}:${i + 1}`] : [])),
		);
		expect(hits).toEqual([]);
	});

	it('loses a path the newest version shipped, unless publishRemoved names it or its directory', () => {
		const before = ['dist/app/GameAppShell.js', 'dist/app/GameAppShell.d.ts', 'dist/room/whoami.js', 'dist/http.js'];
		expect(lost(before, ['dist/http.js', 'dist/new.js'])).toEqual(['dist/app/GameAppShell.d.ts', 'dist/app/GameAppShell.js', 'dist/room/whoami.js']);
		expect(lost(before, ['dist/http.js'], ['app/', 'room/whoami.js'])).toEqual([]);
		expect(lost(before, ['dist/http.js'], ['app/GameAppShell.js'])).toEqual(['dist/app/GameAppShell.d.ts', 'dist/room/whoami.js']);
		expect(lost(before, before)).toEqual([]);
	});
});

describe('the published package', () => {
	/** An `npm` that answers `view` with `view` (a string, or an error to throw) and `pack` with one packed tarball. */
	const npm = (view: string | Error) => {
		const calls: string[][] = [];
		const exec: Exec = (file, args) => {
			calls.push([file, ...args]);
			if (args[0] === 'view') {
				if (view instanceof Error) throw view;
				return `${view}\n`;
			}
			return JSON.stringify([{ filename: 'hadoku-x-0.1.7.tgz', files: [{ path: 'package.json' }, { path: 'dist/index.js' }] }]);
		};
		return { calls, exec };
	};
	const failed = (stderr: string): Error => Object.assign(new Error('Command failed: npm view'), { stderr });

	it("is npmjs's newest version, packed where it was asked: the tarball and every path in it", () => {
		const { calls, exec } = npm('0.1.7');
		expect(packPublished('@hadoku/x', '/tmp/into', exec)).toEqual({ version: '0.1.7', tarball: '/tmp/into/hadoku-x-0.1.7.tgz', files: ['package.json', 'dist/index.js'] });
		expect(calls).toEqual([
			['npm', 'view', '@hadoku/x', 'version', '--registry=https://registry.npmjs.org'],
			['npm', 'pack', '@hadoku/x@0.1.7', '--pack-destination', '/tmp/into', '--json', '--registry=https://registry.npmjs.org'],
		]);
	});

	it('is null for a package npmjs has never had, and packs nothing', () => {
		const { calls, exec } = npm(failed('npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@hadoku%2fx'));
		expect(packPublished('@hadoku/x', '/tmp/into', exec)).toBeNull();
		expect(calls).toHaveLength(1);
	});

	it('throws any other failure: a registry that cannot be read is no proof there is nothing to keep', () => {
		const { exec } = npm(failed('npm error code ETIMEDOUT'));
		expect(() => packPublished('@hadoku/x', '/tmp/into', exec)).toThrow('Command failed: npm view');
	});
});

// Each case builds three TypeScript programs over the DOM lib: seconds, not milliseconds, on a busy host.
describe('what a consumer compiled against', { timeout: 60_000 }, () => {
	// @hadoku/service-kernel 0.1.137 made EraseStep.merge required as a patch, and
	// hadoku-watchparty failed its typecheck and crash-looped (cardtable#100).
	const root = mkdtempSync(join(tmpdir(), 'surface-test-'));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const unpacked = (name: string, dts: string): string => {
		const dir = join(root, name);
		mkdirSync(join(dir, 'dist'), { recursive: true });
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@hadoku/x', version: '0.1.1', exports: { './erase': { types: './dist/erase.d.ts', import: './dist/erase.js' } } }));
		writeFileSync(join(dir, 'dist', 'erase.d.ts'), dts);
		writeFileSync(join(dir, 'dist', 'erase.js'), '');
		return dir;
	};
	const before = unpacked(
		'before',
		'export interface EraseStep { what: string; erase(id: string): number }\nexport declare function register(step: EraseStep): void;\nexport declare function count(): number;\nexport declare const gone: number;\nexport interface Box<T> { value: T }\nexport declare class Lobby { #private; private store; protected seats: number; constructor(n: number); open(): void }\n',
	);

	it('names a type that gained a required member, a narrowed function, a removed export and a changed protected member', () => {
		const after = unpacked(
			'narrowed',
			'export interface EraseStep { what: string; erase(id: string): number; merge(from: string): number }\nexport declare function register(step: EraseStep): void;\nexport declare function count(scope: string): number;\nexport interface Box<T> { value: T }\nexport declare class Lobby { #private; private store; protected seats: string; constructor(n: number); open(): void }\n',
		);
		// register's own text is unchanged, so it is not named: EraseStep, the type it takes, carries the break.
		expect(breaks(before, after, root).map((b) => b.name).sort()).toEqual(['EraseStep', 'Lobby', 'count', 'gone']);
	});

	it('passes what only adds (an optional member, an optional parameter, a new export) and what is private', () => {
		const after = unpacked(
			'added',
			'export interface EraseStep { what: string; erase(id: string): number; merge?(from: string): number }\nexport declare function register(step: EraseStep): void;\nexport declare function count(scope?: string): number;\nexport declare const gone: number;\nexport declare const added: string;\nexport interface Box<T> { value: T; label?: string }\nexport declare class Lobby { #private; private store; private other; protected seats: number; constructor(n: number); open(): void; close(): void }\n',
		);
		expect(breaks(before, after, root)).toEqual([]);
	});

	it('lets a break through only on the digit a caret holds still', () => {
		expect(isBreakingBump('0.1.136', '0.1.137')).toBe(false);
		expect(isBreakingBump('0.1.136', '0.2.0')).toBe(true);
		expect(isBreakingBump('1.4.2', '1.5.0')).toBe(false);
		expect(isBreakingBump('1.4.2', '2.0.0')).toBe(true);
	});
});
