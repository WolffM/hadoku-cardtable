/**
 * The bridge's source, read as text: the Java under `bridge/` is compiled only where a JVM runs, so
 * what can be held without one is held here. It has one launch mode, it is a directory of
 * top-level classes each in a file of its own name under the notice PoolService.java carries,
 * every javadoc sits on the declaration it describes, each static helper is declared once, it
 * carries what forge-wire models, and a comment anywhere that names a bridge file's member names
 * the file that member is in.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { REQUIRED_METHODS } from '@hadoku/forge-wire';
import { CLIENT_FRAME_EXAMPLES } from '../../../packages/forge-wire/src/examples.ts';

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), 'bridge');

const SOURCES: ReadonlyMap<string, string> = new Map(
	readdirSync(BRIDGE)
		.filter((name) => name.endsWith('.java'))
		.sort()
		.map((name) => [name, readFileSync(join(BRIDGE, name), 'utf8')]),
);

/** The classes that are top-level files of their own, nested in no other bridge file. */
const OWN_FILES = ['ConditionsOn', 'KeywordGrants', 'CostSteps', 'MatchContext', 'SeatController', 'BridgeGui', 'SeatGui', 'BridgeJson', 'BoardFacts', 'PromptFacts', 'SeatGuiFrames', 'SeatGuiOffers'];

/** Where a comment can cite the bridge: the repo's source, never an install or a build. */
const ROOT = join(BRIDGE, '../../../../../..');
const CITING_ROOTS = ['apps', 'e2e', 'games', 'packages', 'scripts'];

function* citingFiles(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!entry.name.startsWith('.') && entry.name !== 'node_modules' && entry.name !== 'dist') yield* citingFiles(join(dir, entry.name));
		} else if (/\.(?:java|[cm]?[jt]sx?|state)$/.test(entry.name)) yield join(dir, entry.name);
	}
}

/**
 * Stale cites that stay, each as the guard prints it. A scenario's comment is left as it is (an
 * edit to a `.state` selects every spec that names it), and the rest are files another change
 * owns. The list only shrinks: a cite here that is gone or true fails as surely as a new one.
 */
const KEPT = [
	'e2e/play/board.ts: refreshActionable is not in PlayBridge.java',
	'e2e/play/board.ts: refreshActionable is not in PlayBridge.java',
	'games/magic/server/src/play/scenarios/land-only-pass.state: refreshActionable is not in PlayBridge.java',
	'games/magic/server/src/play/scenarios/w136a-land-choices.state: withheld is not in PlayBridge.java',
	'games/magic/ui/src/play/live/match.ts: serializeNulls is not in PlayBridge.java',
];

const TOP_LEVEL = /^(?:(?:public|final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|record|enum)\s+(\w+)/gm;

describe('the bridge source', () => {
	it('has one launch mode: --host', () => {
		for (const [name, text] of SOURCES) {
			for (const gone of ['hostMode', '"--spare"', 'readConfig(', 'bootServerOrExit']) {
				expect(text.includes(gone), `${name} names ${gone}`).toBe(false);
			}
		}
	});

	it('is one top-level type per file, named for it, under the notice PoolService.java carries', () => {
		const notice = (SOURCES.get('PoolService.java') ?? '').split('\n').slice(2, 16);
		expect(notice).toHaveLength(14);
		for (const name of OWN_FILES) {
			expect(SOURCES.has(`${name}.java`), `${name}.java`).toBe(true);
			for (const [file, text] of SOURCES) expect(text, `${file} nests ${name}`).not.toMatch(new RegExp(`^[ \\t]+(?:\\w+\\s+)*(?:class|interface|record|enum)\\s+${name}\\b`, 'm'));
		}
		for (const [name, text] of SOURCES) {
			const lines = text.split('\n');
			expect(lines[0], name).toBe('/*');
			expect(lines[1], name).toMatch(/^ \* hadoku-cardtable: .+\.$/);
			expect(lines.slice(2, 16), name).toEqual(notice);
			expect([...text.matchAll(TOP_LEVEL)].map((m) => m[1]), name).toEqual([name.replace(/\.java$/, '')]);
		}
	});

	it('seats every javadoc on its declaration, and FAULT names every fault the bridge tests for', () => {
		for (const [name, text] of SOURCES) {
			const lines = text.split('\n');
			const stacked = lines.flatMap((line, i) => (i > 0 && /\*\/\s*$/.test(lines[i - 1]) && /^\s*\/\*\*/.test(line) ? [i + 1] : []));
			expect(stacked, `${name}: a doc ends straight into another`).toEqual([]);
		}
		const all = [...SOURCES.values()].join('\n');
		const kinds = [...new Set([...all.matchAll(/"([\w-]+)"\.equals\((?:PlayBridge\.)?FAULT\)/g)].map((m) => m[1]))];
		expect(kinds.length).toBeGreaterThan(0);
		const doc = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*static final String FAULT\b/.exec(all)?.[1];
		expect(doc, 'FAULT has a javadoc').toBeDefined();
		for (const kind of kinds) expect(doc, kind).toContain(`{@code ${kind}}`);
	});

	it("keeps the bridge's statics once: no static method name in two of PlayBridge, BridgeJson, BoardFacts, PromptFacts and SeatGui's three links, and no pure holder has instance state", () => {
		const DECL = /^ {4}(?:(?:public|private|protected|final|synchronized)\s+)*static\s+(?:(?:final|synchronized)\s+)*(?:<[^>]+>\s+)?[\w.<>[\], ?]+?\s+(\w+)\s*\(/gm;
		const owners = new Map<string, string[]>();
		for (const holder of ['PlayBridge', 'BridgeJson', 'BoardFacts', 'PromptFacts', 'SeatGuiFrames', 'SeatGuiOffers', 'SeatGui']) {
			const text = SOURCES.get(`${holder}.java`);
			expect(text, `${holder}.java`).toBeDefined();
			for (const name of new Set([...(text ?? '').matchAll(DECL)].map((m) => m[1]))) owners.set(name, [...(owners.get(name) ?? []), holder]);
		}
		expect([...owners].filter(([, holders]) => holders.length > 1).map(([name, holders]) => `${name}: ${holders.join(', ')}`)).toEqual([]);
		for (const holder of ['BridgeJson', 'BoardFacts', 'PromptFacts']) {
			const members = (SOURCES.get(`${holder}.java`) ?? '').split('\n').filter((line) => /^ {4}[^ /*@}]/.test(line));
			expect(members.filter((line) => !/\bstatic\b/.test(line) && !/^ {4}record\b/.test(line) && line !== `    private ${holder}() { }`), `${holder} holds state`).toEqual([]);
		}
	});

	it("is cited by the file each member is in: a comment's bridge file declares the member it names, or writes it as a wire key", () => {
		const NOT_A_TYPE = new Set(['return', 'new', 'throw', 'else', 'case', 'yield']);
		const MEMBER = /^[ \t]+(?:@\w+\s+)*(?:(?:public|private|protected|static|final|abstract|synchronized|volatile|default)\s+)*(?:<[^>]*>\s+)?([\w.]+(?:<[^;=(){}]*>)?(?:\[\])*)\s+(\w+)\s*[(=;]/gm;
		const names = new Map(
			[...SOURCES].map(([file, text]) => [
				file.replace(/\.java$/, ''),
				new Set([
					...[...text.matchAll(MEMBER)].filter((m) => !NOT_A_TYPE.has(m[1])).map((m) => m[2]),
					...[...text.matchAll(/\b(?:class|interface|record|enum)\s+(\w+)/g)].map((m) => m[1]),
					...[...text.matchAll(/"(\w+)"/g)].map((m) => m[1]),
				]),
			]),
		);
		const tick = '`';
		const CITE = new RegExp(`${tick}(?:[\\w./-]*/)?(${[...names.keys()].join('|')})\\.java${tick}'s\\s+(?:(?:\\*|//|#)\\s+)?(?:own\\s+)?${tick}([A-Za-z_][\\w.#]*)`, 'g');
		const stale: string[] = [];
		for (const top of CITING_ROOTS) {
			for (const path of citingFiles(join(ROOT, top))) {
				for (const [, file, cited] of readFileSync(path, 'utf8').matchAll(CITE)) {
					const [head, next] = cited.split(/[.#]/);
					const member = head === file && next ? next : head;
					if (!names.get(file)?.has(member)) stale.push(`${relative(ROOT, path)}: ${cited} is not in ${file}.java`);
				}
			}
		}
		expect(stale.sort()).toEqual(KEPT);
	});

	it('carries what forge-wire models: the act switch is its client acts, and every server method is sent', () => {
		const all = [...SOURCES.values()].join('\n');
		const start = all.indexOf('void act(final JsonObject frame');
		const end = all.indexOf('default -> throw new IllegalArgumentException("not an act: "', start);
		expect(start, 'the seat has an act switch').toBeGreaterThan(-1);
		expect(end, 'the act switch refuses what it does not know').toBeGreaterThan(start);
		const arms = [...all.slice(start, end).matchAll(/case "(\w+)" ->/g)].map((m) => m[1]).sort();
		const acts = Object.keys(CLIENT_FRAME_EXAMPLES);
		expect(arms).toEqual([...acts, 'sendYieldUpdate'].sort());
		for (const method of REQUIRED_METHODS.filter((m) => !acts.includes(m))) {
			expect(all.includes(`notify("${method}")`) || all.includes(`open("${method}"`) || all.includes(`"method", "${method}"`), method).toBe(true);
		}
	});
});
