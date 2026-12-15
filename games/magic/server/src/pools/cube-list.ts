/**
 * A pasted card list, read into card names: the import a cube takes when it
 * is not on Cube Cobra, or is exported from it as a file.
 *
 * Cube Cobra's CSV export (its first line is a header whose first column is
 * `name`) is read here, by its `name` column, less the rows its `board` or
 * `maybeboard` column puts off the mainboard. Every other shape (one card a
 * line as Forge, Arena, MTGO, Moxfield or Cube Cobra's plaintext write it, or
 * a Forge `.dck`) is `@hadoku/carddata`'s `readCardList`, the reader the deck
 * builder's paste uses too.
 *
 * The mainboard only, in every shape: that is the cube, as it is for a link.
 *
 * Names only. A set code on a line is dropped: which printing a card draws is
 * the catalog's answer, as it is for a Cube Cobra import.
 */

import { readCardList } from '@hadoku/carddata';

/** The most cards one list may hold, copies counted. The largest cubes on Cube Cobra are under 1,500. */
export const CUBE_LIST_MAX_CARDS = 2000;

export type ParsedCubeList = { readonly ok: true; readonly names: readonly string[] } | { readonly ok: false; readonly error: string };

interface Entry {
	readonly count: number;
	readonly name: string;
}

/** One CSV row's cells, quotes honoured (`"Fire // Ice"`, `"Borrowing 100,000 Arrows"`, `""` for a quote). */
function csvCells(row: string): string[] {
	const cells: string[] = [];
	let cell = '';
	let quoted = false;
	for (let i = 0; i < row.length; i++) {
		const ch = row[i]!;
		if (quoted) {
			if (ch !== '"') cell += ch;
			else if (row[i + 1] === '"') {
				cell += '"';
				i++;
			} else quoted = false;
		} else if (ch === '"') quoted = true;
		else if (ch === ',') {
			cells.push(cell);
			cell = '';
		} else cell += ch;
	}
	cells.push(cell);
	return cells.map((c) => c.trim());
}

function csvEntries(lines: readonly string[], header: readonly string[]): Entry[] {
	const board = header.indexOf('board');
	const maybeboard = header.indexOf('maybeboard');
	const entries: Entry[] = [];
	for (const line of lines) {
		const cells = csvCells(line);
		const name = cells[0] ?? '';
		if (name === '') continue;
		if (board !== -1 && (cells[board] ?? '') !== '' && cells[board]!.toLowerCase() !== 'mainboard') continue;
		if (maybeboard !== -1 && cells[maybeboard]?.toLowerCase() === 'true') continue;
		entries.push({ count: 1, name });
	}
	return entries;
}

/** Every card the list names, a line of `3 Forest` three times over. Never throws. */
export function parseCubeList(text: string): ParsedCubeList {
	const lines = text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l !== '');
	const header = csvCells(lines[0] ?? '').map((c) => c.toLowerCase());

	const entries: readonly Entry[] =
		header.length > 1 && header[0] === 'name' ? csvEntries(lines.slice(1), header) : readCardList(text).lines.filter((l) => l.board === 'main' || l.board === 'command');

	const names: string[] = [];
	for (const { count, name } of entries) {
		if (name === '') continue;
		if (names.length + count > CUBE_LIST_MAX_CARDS) return { ok: false, error: `a list holds at most ${String(CUBE_LIST_MAX_CARDS)} cards` };
		for (let i = 0; i < count; i++) names.push(name);
	}
	if (names.length === 0) return { ok: false, error: 'no card names in that list' };
	return { ok: true, names };
}
