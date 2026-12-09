// @vitest-environment node
/*
 * A comment that says a stop-policy name is in `auto.ts` sends its reader to the wrong file: the
 * policy and its fields are `stop-policy.ts`'s, the facts a decision reads are `prompt-facts.ts`'s,
 * and `auto.ts` imports both. No line of the repo's TypeScript or Java pairs `auto.ts` with a name one
 * of those two files exports, or a field of an interface it exports, unless `auto.ts` declares that
 * name too. The names are read from the three files, so a name that moves moves the rule with it.
 */
// @reads *.ts *.tsx *.java
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const ROOT = join(HERE, '../../../../..');

/** Forge's own source, a submodule, cites nothing of ours; `docs/` is prose about the code, not the code. */
const NOT_SCANNED = new Set(['docs', 'forge', 'node_modules', 'dist']);

/**
 * Stale cites that stay, each as the guard prints it, until the next change to their file. The list
 * only shrinks: a cite here that is gone or true fails as surely as a new one.
 */
const KEPT = [
	// The bridge's: any edit to a bridge file rebuilds the bridge and runs every jar suite.
	'games/magic/server/src/play/bridge/SeatGuiOffers.java:569: noWayToPay',
	// A suite's header, fixed with the next change to that suite.
	'games/magic/server/src/play/visibility.test.ts:753: skipEmptyBlockStop',
];

const read = (name: string): string => readFileSync(join(HERE, name), 'utf8');

/** What `source` exports by name, and the fields of every interface it exports. */
function exported(source: string): Set<string> {
	const names = new Set([...source.matchAll(/^export (?:declare )?(?:const|let|function|type|interface|class|enum) (\w+)/gm)].map((m) => m[1]!));
	for (const [, body] of source.matchAll(/^export interface \w+[^{]*\{\n([\s\S]*?)^\}/gm)) {
		for (const [, field] of body!.matchAll(/^\t(?:readonly )?(\w+)\??:/gm)) names.add(field!);
	}
	return names;
}

/** What `source` declares at its top level, and the fields of every interface it declares. */
function declared(source: string): Set<string> {
	const names = new Set([...source.matchAll(/^(?:export )?(?:declare )?(?:async )?(?:function\*?|const|let|var|type|interface|class|enum)\s+(\w+)/gm)].map((m) => m[1]!));
	for (const [, body] of source.matchAll(/^(?:export )?interface \w+[^{]*\{\n([\s\S]*?)^\}/gm)) {
		for (const [, field] of body!.matchAll(/^\t(?:readonly )?(\w+)\??:/gm)) names.add(field!);
	}
	return names;
}

function* sources(dir: string, top: boolean): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!entry.name.startsWith('.') && !(top && NOT_SCANNED.has(entry.name)) && entry.name !== 'node_modules' && entry.name !== 'dist') yield* sources(join(dir, entry.name), false);
		} else if (/\.(?:java|tsx?)$/.test(entry.name) && join(dir, entry.name) !== SELF) yield join(dir, entry.name);
	}
}

/** `auto.ts` as a file name, with or without its path, and not `auto.testing.ts` or another `*auto.ts`. */
const AUTO = /(?:^|[^\w.-])auto\.ts\b/;
/** A name as a comment quotes it: `name`, `Type.name`, {@code name} or {@link Type#name}. */
const QUOTED = /`([\w$.]+)`|\{@(?:code|link(?:plain)?) ([\w$.#]+)\}/g;

/** The names of `names` that `line` quotes beside `auto.ts`. */
function pairedIn(line: string, names: ReadonlySet<string>): string[] {
	if (!AUTO.test(line)) return [];
	return [...line.matchAll(QUOTED)].flatMap((m) => (m[1] ?? m[2]!).split(/[.#]/).filter((part) => names.has(part)).slice(0, 1));
}

/** Every line under `ROOT` but this suite's own that pairs `auto.ts` with one of `names`, as `path:line: name`. */
function citing(names: ReadonlySet<string>): string[] {
	const found: string[] = [];
	for (const path of sources(ROOT, true)) {
		readFileSync(path, 'utf8')
			.split('\n')
			.forEach((line, i) => {
				for (const name of pairedIn(line, names)) found.push(`${relative(ROOT, path)}:${i + 1}: ${name}`);
			});
	}
	return found.sort();
}

describe('a stop-policy name is cited in its own file', () => {
	const moved = exported(read('stop-policy.ts'));
	for (const name of exported(read('prompt-facts.ts'))) moved.add(name);
	for (const name of declared(read('auto.ts'))) moved.delete(name);

	it('reads the moved names from the files: the policy, its fields and the facts, none of which auto.ts declares', () => {
		for (const name of ['StopPolicy', 'DEFAULT_STOP_POLICY', 'passOwnSpell', 'PromptFacts', 'noWayToPay']) expect(moved, name).toContain(name);
		for (const name of ['judgeStop', 'decidePay', 'onlyAnswer']) expect(moved, name).not.toContain(name);
	});

	it('no line pairs auto.ts with a name stop-policy.ts or prompt-facts.ts holds', () => {
		expect(citing(moved)).toEqual(KEPT);
	});

	it('takes a cite in any of its spellings and leaves auto.ts’s own names', () => {
		const names = new Set(['passOwnSpell', 'StopPolicy']);
		expect(pairedIn("(`auto.ts`'s `passOwnSpell`)", names)).toEqual(['passOwnSpell']);
		expect(pairedIn('`StopPolicy.passOwnSpell` (`games/magic/server/src/play/auto.ts`)', names)).toEqual(['StopPolicy']);
		expect(pairedIn("(auto.ts's {@code passOwnSpell})", names)).toEqual(['passOwnSpell']);
		expect(pairedIn("(auto.ts's {@link StopPolicy#passOwnSpell})", names)).toEqual(['StopPolicy']);
		expect(pairedIn("(`auto.testing.ts`'s `decideStop`, `stop-policy.ts`'s `passOwnSpell`)", names)).toEqual([]);
		expect(pairedIn("(`auto.ts`'s `judgeStop`, reading `policy.passOwnSpell && stackTopMine`)", names)).toEqual([]);
	});
});
