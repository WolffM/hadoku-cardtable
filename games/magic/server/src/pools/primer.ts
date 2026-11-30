/**
 * A Cube Cobra cube's primer, read for the two rules a primer states in plain words: "starting life
 * total is N" and "minimum deck size is N" (case-insensitive, digits only). What it reads is a
 * suggestion the importer confirms on the import's confirm step; the primer itself is never stored.
 */

import { CUBE_PRIMER_MAX_CHARS, CubePrimerSchema, type CubePrimer } from '@hadoku/shared';

const STARTING_LIFE_RE = /starting life total is (\d+)\b/i;
const MIN_DECK_RE = /minimum deck size is (\d+)\b/i;

/** The cube's primer tabs' text, joined, or `null` when it has none. */
export function primerText(primerTabs: unknown): string | null {
	if (!Array.isArray(primerTabs)) return null;
	const text = primerTabs
		.map((tab) => (typeof tab === 'object' && tab !== null ? (tab as Record<string, unknown>).content : undefined))
		.filter((content): content is string => typeof content === 'string' && content.trim() !== '')
		.join('\n\n');
	return text === '' ? null : text;
}

/** The primer's text and what it suggests; a number out of a rule's range suggests nothing. */
export function readPrimer(text: string): CubePrimer {
	const life = STARTING_LIFE_RE.exec(text)?.[1];
	const minMain = MIN_DECK_RE.exec(text)?.[1];
	const read = { text: text.slice(0, CUBE_PRIMER_MAX_CHARS), startingLife: life === undefined ? undefined : Number(life), minMain: minMain === undefined ? undefined : Number(minMain) };
	const field = (key: 'startingLife' | 'minMain'): object => (read[key] !== undefined && CubePrimerSchema.shape[key].safeParse(read[key]).success ? { [key]: read[key] } : {});
	return { text: read.text, ...field('startingLife'), ...field('minMain') };
}
