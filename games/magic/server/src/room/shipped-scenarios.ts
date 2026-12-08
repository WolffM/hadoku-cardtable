/**
 * The scenarios this server ships (`play/scenarios/*.state`, the boards the jvm suites and the e2e
 * play), as the scenario picker room offers them (`room/testing-rooms.ts`): what an admin picks from,
 * and the one place a picked name becomes a board.
 *
 * A name is only ever looked up among the files the directory holds, never joined onto a path, so
 * nothing a client sends can reach a file outside it; and the board is always the file's own text,
 * never text from a request.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ShippedScenario } from '@hadoku/shared';
import { SCENARIOS_DIR } from '../root.ts';

const STATE = '.state';

/** Every shipped scenario's name (its file name without `.state`), sorted. */
async function shippedNames(dir: string): Promise<string[]> {
	return (await readdir(dir)).filter((file) => file.endsWith(STATE)).map((file) => file.slice(0, -STATE.length)).sort();
}

/** A scenario's header comment's first line, or `''` for a file that opens with none. */
function titleOf(text: string): string {
	const first = text.split(/\r?\n/, 1)[0] ?? '';
	return first.startsWith('#') ? first.replace(/^#+\s*/, '').trim() : '';
}

/** Every shipped scenario, by name, each with its header's first line to search by. */
export async function shippedScenarios(dir = SCENARIOS_DIR): Promise<ShippedScenario[]> {
	return Promise.all((await shippedNames(dir)).map(async (name) => ({ name, title: titleOf(await readFile(join(dir, `${name}${STATE}`), 'utf8')) })));
}

/** The board of the shipped scenario called `name`, or null when no shipped file has that name. */
export async function shippedScenarioText(name: string, dir = SCENARIOS_DIR): Promise<string | null> {
	if (!(await shippedNames(dir)).includes(name)) return null;
	return readFile(join(dir, `${name}${STATE}`), 'utf8');
}
