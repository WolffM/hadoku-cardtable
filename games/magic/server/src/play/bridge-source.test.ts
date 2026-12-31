/**
 * The bridge's source, read as text: the Java under `bridge/` is compiled only where a JVM runs, so
 * what can be held without one is held here. It has one launch mode, it is a directory of
 * top-level classes each in a file of its own name under the notice PoolService.java carries,
 * every javadoc sits on the declaration it describes, each static helper is declared once, it
 * carries what forge-wire models, a comment anywhere that names a bridge file's member names
 * the file that member is in, it reads no private Forge member by reflection, and a line about a match
 * goes out only through that match's `MatchContext`.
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
const OWN_FILES = ['ConditionsOn', 'CubePack', 'KeywordGrants', 'CostSteps', 'MatchContext', 'SeatController', 'BridgeGui', 'SeatGui', 'BridgeJson', 'BoardFacts', 'PromptFacts', 'SeatGuiFrames', 'SeatGuiOffers', 'EffectJournal', 'GameLogForward'];

/**
 * Every type nested in a bridge file, by file, with why it is nested: each is a value or a hook its
 * file's own work makes, too bound to that work to stand as a file of its own. A nested type of any
 * other name is a copy of something until it is named here, with its why.
 */
const NESTED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	'BoardFacts.java': { Printed: "a permanent's printed type line and token flag, read by BoardFacts's own projections" },
	'BridgeGui.java': {
		CombatSync: "the listener that flushes every seat's buffer on a combat event",
		TurnSnapshot: 'the game a turn starts from, which BridgeGui takes and restores',
		Rewound: 'the listener that resyncs every seat after a restore',
		ModeCounts: "the macro system BridgeGui sets by reflection to count a seat's modes",
	},
	'ConditionsOn.java': {
		Recorder: 'the parameter map a check runs against, which remembers the keys ConditionsOn found',
		Check: 'one count a trait compares, built and read by ConditionsOn alone',
		Presence: "one of Forge's how-many-match checks, in ConditionsOn's own parameter names",
	},
	'EffectJournal.java': { Entry: "one resolution's effects, the journal's own row" },
	'GameLogForward.java': {
		Kind: "a game action Forge's log has no entry for, the forwarder's own tag",
		Pending: 'an action waiting for its resolution line, held by the forwarder alone',
	},
	'PlayBridge.java': {
		CutoffWatch: "the stream the boot puts on System.out to stamp a match's cutoff",
		SeatConfig: 'one seat of the match config the boot reads',
		MatchFailed: 'a match ended by its own fatal error, so the other matches go on',
		PendingAsk: "a blocking question waiting on the browser, held by the seat's ask and its reply",
		DieRoll: 'a die roll as the board draws it, made where the seat reports a roll',
		CoinFlip: 'a coin flip as the board draws it, made where the seat reports a flip',
		SeatPlayer: 'the lobby player put in place of every human seat before the first game',
		Booted: "a match's Forge server on its port, what the boot returns",
		MatchRandom: "the match's seeded random, whose state a turn's snapshot carries",
		RiggedCoinToss: "the coin toss's random, every other draw delegated to the real one",
		Impersonation: 'the AI making a play for a human seat, an event the log names',
	},
	'PoolService.java': { LineCounter: "the stream that counts a booster draw's lines instead of printing them" },
	'SeatController.java': { CastCostDecision: "the cost decision for a cast the seat's click already chose, made by its controller" },
	'SeatGuiOffers.java': { Refusal: "Forge's refusal of a combat declaration, read off the offer it refused" },
};

/** A nested type's declaration: an indented `class`, `interface`, `record` or `enum` and its name. */
const NESTED_TYPE = /^[ \t]+(?:\w+\s+)*(?:class|interface|record|enum)\s+(\w+)/gm;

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
 * edit to a `.state` selects every spec that names it), and the rest are in a file another change
 * owns. The list only shrinks: a cite here that is gone or true fails as surely as a new one.
 */
const KEPT = [
	'games/magic/server/src/play/scenarios/land-only-pass.state: refreshActionable is not in PlayBridge.java',
	'games/magic/server/src/play/scenarios/w136a-land-choices.state: withheld is not in PlayBridge.java',
];

/** A reflective read of a member Forge does not make public: the bridge calls the fork's accessor instead, and a member with none gets one in the fork. */
const REFLECTS = /\b(?:setAccessible|getDeclaredField|getDeclaredMethod)\(/;


/**
 * The first argument of the call whose `(` `rest` follows, or null when the call takes one argument.
 * A call that runs past its line ends its first argument there.
 */
function firstArgument(rest: string): string | null {
	let depth = 0;
	for (let i = 0; i < rest.length; i++) {
		const c = rest[i];
		if (c === '(') depth += 1;
		else if (c === ')' && depth-- === 0) return null;
		else if (c === ',' && depth === 0) return rest.slice(0, i).trim();
	}
	return rest.trim();
}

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

	it('nests only the types it names, each with why: a nested type of any other name reds', () => {
		const found = Object.fromEntries(
			[...SOURCES].flatMap(([file, text]) => {
				const names = [...text.matchAll(NESTED_TYPE)].map((m) => m[1]).sort();
				return names.length > 0 ? [[file, names]] : [];
			}),
		);
		const named = Object.fromEntries(Object.entries(NESTED).map(([file, types]) => [file, Object.keys(types).sort()]));
		expect(found).toEqual(named);
		for (const [file, types] of Object.entries(NESTED)) for (const [name, why] of Object.entries(types)) expect(why.length, `${file} ${name} says why`).toBeGreaterThan(20);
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

	it('reads no private Forge member by reflection: a new site reds, named by its file and line', () => {
		const sites = [...SOURCES].flatMap(([name, text]) =>
			text
				.split('\n')
				.filter((line) => REFLECTS.test(line))
				.map((line) => `${name}: ${line.trim()}`),
		);
		expect(sites.sort()).toEqual([]);
	});

	it("speaks for a match only through MatchContext.emit, which is silent after the match's stop: a line given a match's id anywhere else reds, named by its file and line", () => {
		// What else may name the line's owner: the host's own id, and `PlayBridge.fatal`'s `match`, a
		// String the JVM halts after.
		const sites = [...SOURCES].flatMap(([name, text]) =>
			name === 'MatchContext.java'
				? []
				: text.split('\n').flatMap((line, i) =>
						[...line.matchAll(/(?:\bPlayBridge\.|(?<![\w.]))emit\(/g)]
							.filter((m) => !/\bvoid\s+$/.test(line.slice(0, m.index)))
							.map((m) => firstArgument(line.slice(m.index + m[0].length)))
							.filter((first) => first !== null && first !== 'processId' && first !== 'match')
							.map(() => `${name}:${i + 1}: ${line.trim()}`),
					),
		);
		expect(sites).toEqual([]);
	});

	it('names what a permanent cannot take now only on the ask a click at priority opened: a trigger’s ask, asked with no input open, names nothing withheld', () => {
		const text = SOURCES.get('SeatGui.java') ?? '';
		const start = text.indexOf('private void withheld(');
		expect(start, 'SeatGui.java reads what an offer withheld').toBeGreaterThan(-1);
		const body = text.slice(start, text.indexOf('\n    }\n', start));
		const gate = body.indexOf('if (!(myInput() instanceof forge.gamemodes.match.input.InputPassPriority)) { return; }');
		const reads = [...body.matchAll(/PromptFacts\.withheldOf\(/g)].map((m) => m.index);
		expect(gate, 'it returns unless the seat’s open input is its priority window').toBeGreaterThan(-1);
		expect(reads.length, 'a planeswalker’s loyalty abilities and a mana source’s other abilities').toBe(2);
		expect(reads.every((at) => at > gate), 'and reads neither before that').toBe(true);
		expect([...SOURCES].filter(([, source]) => source.includes('"withheld"')).map(([name]) => name), 'no other bridge file sends the field').toEqual(['SeatGui.java']);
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
