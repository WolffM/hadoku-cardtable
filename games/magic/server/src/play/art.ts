/*
 * The cards a match can show — every card of BOTH seats' decks (main and sideboard), the table's
 * commander (`sharedCommander`, which no deck names), plus a test scenario's named cards, deduplicated by name and set — and their art ids, for `@hadoku/shared`'s
 * `forge:art`. Read off the match's own spec: the `.dck` text each seat was started with, and the
 * scenario's `[state]` text, with the tokens those cards make (`token-makers.ts`), after every card, so a deck's
 * own faces warm first. A seat on a random Forge precon (`deck: null`) names nothing here — the
 * bridge picks it inside the JVM — and its cards rely on the client's decode-before-flip guard alone
 * (`games/magic/ui/src/draft/cardImage.ts`'s `artReady`).
 */
import { parseDck } from '@hadoku/carddata/dck';

import type { ArtIds } from './art-ids.js';
import type { ForgeMatchSpec } from './forge-spec.js';

/**
 * A scenario key that lists cards in a zone (`humanhand=`, `aibattlefield=`, …; `scenarios/README.md` has the
 * format), or Forge's own `p0hand=`, `p1library=` as a turn-start snapshot writes them (`GameState.toString`).
 */
const SCENARIO_ZONE = /^(?:human|ai|p\d)(?:hand|battlefield|library|graveyard|exile|sideboard|command)=(.*)$/;

/**
 * Every card name a scenario's `[state]` text places, in order of first mention. Also what
 * `scripts/art/build-art-ids.ts` gives an art row, so a card a scenario plays is drawn with its art.
 * A `T:` entry is Forge's token script (`T:c_a_clue_draw`) and a `t:` one a snapshot's token
 * (`TokenInfo`), not card names, and have no art row. A trailing `+` marks a foil printing.
 */
export function scenarioCardNames(scenario: string): string[] {
	const names = new Set<string>();
	for (const line of scenario.split(/\r?\n/)) {
		const listed = SCENARIO_ZONE.exec(line.trim())?.[1] ?? '';
		for (const entry of listed.split(';')) {
			const name = entry.split('|')[0]!.trim().replace(/\+$/, '');
			if (name !== '' && !/^t:/i.test(name)) names.add(name);
		}
	}
	return [...names];
}

/** A card a match's spec names, and the set it names it by (null: none). */
interface SpecCard {
	name: string;
	set: string | null;
}

export function matchCards(spec: Pick<ForgeMatchSpec, 'seats' | 'scenario' | 'sharedCommander'>): SpecCard[] {
	const cards = new Map<string, SpecCard>();
	const add = (name: string, set: string | null): void => {
		const key = `${name}|${set ?? ''}`;
		if (name !== '' && !cards.has(key)) cards.set(key, { name, set });
	};
	for (const seat of spec.seats) {
		if (seat.deck === null) continue;
		for (const entries of parseDck(seat.deck).sections.values()) {
			for (const { card } of entries) add(card.name, card.set);
		}
	}
	if (spec.sharedCommander !== undefined) add(spec.sharedCommander, null);
	for (const name of scenarioCardNames(spec.scenario ?? '')) add(name, null);
	return [...cards.values()];
}

/** Every art id the match's cards draw — each card's, its back's, then the tokens it makes — for `forge:art`. */
export function artOf(spec: Pick<ForgeMatchSpec, 'seats' | 'scenario' | 'sharedCommander'>, ids: ArtIds): string[] {
	const cards = matchCards(spec);
	return [...new Set([...cards.flatMap((card) => ids.images(card.name, card.set)), ...cards.flatMap((card) => ids.tokens(card.name, card.set))])];
}
