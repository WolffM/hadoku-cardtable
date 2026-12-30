/**
 * What a finished match says about itself, read off what the server already
 * holds: Forge's winner, the concede and mulligan presses `Match` saw, and the
 * state frames a human seat was sent.
 *
 * ## What the frames can and cannot answer
 *
 * The bridge sends `"events": []` on every delta, and Forge's game log reaches
 * the server as worded text for the seats (`match.ts`'s `onGameLog`), not as
 * events, so there is no "spell cast" or "damage dealt" event to count. What there is: every player's and the
 * game's tracked properties, delta by delta. So the per-game counts below are
 * folds over those properties' CHANGES —
 *
 *   - `cardsDrawn`, `landsPlayed`: every rise of Forge's `NumDrawnThisTurn` /
 *     `NumLandThisTurn` (they reset each turn), from turn 1 — the opening hand
 *     and its mulligans are not draws here;
 *   - `lifeLost`, `lifeGained`: every fall and rise of `Life` from turn 1, so
 *     paid life counts as lost, which is what life loss is;
 *   - `spellsCast`, `abilitiesActivated`: distinct stack items by their
 *     `ActivatingPlayer`, split on `Ability`. Triggers are abilities here, and
 *     an item put on the stack and resolved between two flushes is never seen.
 *
 * The counts are kept as the frames arrive ({@link createPlayTally}: one per
 * match, which `Match` hands the watcher source's board after each state frame
 * its history folds), because the history itself is compacted each turn
 * (`play/history.ts`): it keeps the board, not the changes that built it. The
 * end-of-game state is the seat's board, as its history folds.
 *
 * And which cards each player PLAYED: every card of theirs (by `Owner`, so a card a thief took is
 * still its owner's) seen on the stack or the battlefield, tokens left out — so a land played, a
 * spell cast and a creature put into play from a graveyard each count, and a card cast and
 * resolved between two flushes (an instant into the graveyard, unseen on the stack) does not. A
 * face-down card counts under the name it is first seen by, once anyone sees one.
 *
 * Any human seat's frames will do for all of this: players, the stack, the
 * battlefield, graveyards and exile are public, and the projector hides only
 * cards' faces, never a player's counters or the size of a zone.
 */

import { boolOf, cardName, coreTypes, DELTA_TYPE, deltaKey, enumOf, gameOf, idsOf, intOf, tagOf, type PropertyBag } from '@hadoku/forge-wire';

import type { Match } from '../play/match.js';
import type { WireObj } from '../play/visibility.js';

/** How a game ended, from the loser's side. Same partition `LiveBoard.tsx`'s `reasonLost` draws. */
export type EndReason = 'life' | 'poison' | 'decking' | 'concede' | 'other';

export interface SeatEnd {
	life: number;
	poison: number;
	library: number;
	hand: number;
	graveyard: number;
	exile: number;
	permanents: number;
	lands: number;
	creatures: number;
	hasLost: boolean;
}

export interface SeatPlay {
	cardsDrawn: number;
	landsPlayed: number;
	lifeLost: number;
	lifeGained: number;
	spellsCast: number;
	abilitiesActivated: number;
}

export interface SeatFacts {
	seat: number;
	ai: boolean;
	/** Forge's name for the seat — what `Match.winner` names. */
	name: string;
	/** 1 = won; equal placements tie. */
	placement: number;
	/** Absent for the AI seat: its Keep/Mulligan never reaches us. */
	mulligans?: number;
	/** Absent when nobody saw who took turn 1. */
	onPlay?: boolean;
	end: SeatEnd | null;
	play: SeatPlay | null;
	/** The names of the cards the seat's player played (see the module header), each once, in the order first seen. */
	played: string[];
}

export interface MatchFacts {
	matchId: string;
	endedAt: number;
	turns: number | null;
	/** Null for a draw — nobody lost, so nobody lost to anything. */
	endReason: EndReason | null;
	seats: SeatFacts[];
}

/** An absent int is 0: Forge's `null` in a delta deletes the property, and that is how a counter resets. */
function int(obj: PropertyBag | undefined, prop: string): number {
	return intOf(obj, prop) ?? 0;
}

function counter(obj: WireObj | undefined, name: string): number {
	const v = tagOf(obj, 'Counters');
	if (v === undefined || v.t !== 'multiset' || !Array.isArray(v.v)) return 0;
	const hit = (v.v as [unknown, unknown][]).find(([n]) => n === name);
	return typeof hit?.[1] === 'number' ? hit[1] : 0;
}

function endOf(state: ReadonlyMap<string, WireObj>, playerId: number): SeatEnd {
	const p = state.get(deltaKey(DELTA_TYPE.player, playerId));
	const battlefield = idsOf(p, 'Battlefield');
	// A face whose type is not known counts as neither a land nor a creature.
	const types = battlefield.map((id) => coreTypes(state, id) ?? []);
	return {
		life: int(p, 'Life'),
		poison: counter(p, 'Poison'),
		library: idsOf(p, 'Library').length,
		hand: idsOf(p, 'Hand').length,
		graveyard: idsOf(p, 'Graveyard').length,
		exile: idsOf(p, 'Exile').length,
		permanents: battlefield.length,
		lands: types.filter((t) => t.includes('Land')).length,
		creatures: types.filter((t) => t.includes('Creature')).length,
		hasLost: boolOf(p, 'HasLost'),
	};
}

/** The game's per-player counts, kept as the state frames arrive. See the module header for what each count is. */
export interface PlayTally {
	/** Count what one state frame changed, read off the board it was just folded into. */
	note(board: ReadonlyMap<string, WireObj>): void;
	/** Each player's counts so far, by Forge player id; a player who has done nothing yet is absent. */
	readonly play: ReadonlyMap<number, SeatPlay>;
	/** The player whose turn turn 1 was, once a frame has said. */
	readonly firstPlayer: number | null;
	/** Each player's played cards' names (see the module header), by Forge player id. */
	playedBy(playerId: number): string[];
}

/** Where a card counts as played: cast onto the stack, or put onto the battlefield. */
const PLAYED_ZONES: ReadonlySet<string> = new Set(['Stack', 'Battlefield']);

const emptyPlay = (): SeatPlay => ({ cardsDrawn: 0, landsPlayed: 0, lifeLost: 0, lifeGained: 0, spellsCast: 0, abilitiesActivated: 0 });

/** A running {@link PlayTally}: each tracked property's changes, counted after every frame. */
export function createPlayTally(): PlayTally {
	const play = new Map<number, SeatPlay>();
	const last = new Map<number, { drawn: number; lands: number; life: number }>();
	const stackSeen = new Set<number>();
	/** Every card seen played, by card id: its owner, and its name once one was seen. */
	const played = new Map<number, { owner: number; name: string | null }>();
	let firstPlayer: number | null = null;

	return {
		play,
		get firstPlayer() {
			return firstPlayer;
		},
		playedBy(playerId) {
			const names: string[] = [];
			for (const card of played.values()) if (card.owner === playerId && card.name !== null && !names.includes(card.name)) names.push(card.name);
			return names;
		},
		note(board) {
			const game = gameOf(board);
			const turn = int(game, 'Turn');
			if (turn < 1) return;
			if (firstPlayer === null && tagOf(game, 'PlayerTurn')?.t === 'int') firstPlayer = int(game, 'PlayerTurn');

			for (const o of board.values()) {
				if (o._type === DELTA_TYPE.player) {
					const now = { drawn: int(o, 'NumDrawnThisTurn'), lands: int(o, 'NumLandThisTurn'), life: int(o, 'Life') };
					const seen = last.get(o._id);
					last.set(o._id, now);
					if (seen === undefined) continue;
					const p = play.get(o._id) ?? emptyPlay();
					play.set(o._id, p);
					p.cardsDrawn += rise(seen.drawn, now.drawn);
					p.landsPlayed += rise(seen.lands, now.lands);
					if (now.life < seen.life) p.lifeLost += seen.life - now.life;
					if (now.life > seen.life) p.lifeGained += now.life - seen.life;
				} else if (o._type === DELTA_TYPE.card) {
					const seen = played.get(o._id);
					if (seen !== undefined && seen.name !== null) continue;
					if (seen === undefined) {
						const zone = enumOf(o, 'Zone');
						const owner = intOf(o, 'Owner');
						if (zone === null || !PLAYED_ZONES.has(zone) || owner === null || boolOf(o, 'Token')) continue;
						played.set(o._id, { owner, name: cardName(board, o._id) });
					} else seen.name = cardName(board, o._id);
				} else if (o._type === DELTA_TYPE.stackItem && !stackSeen.has(o._id) && tagOf(o, 'ActivatingPlayer')?.t === 'int') {
					stackSeen.add(o._id);
					const activator = int(o, 'ActivatingPlayer');
					const p = play.get(activator) ?? emptyPlay();
					play.set(activator, p);
					if (boolOf(o, 'Ability')) p.abilitiesActivated += 1;
					else p.spellsCast += 1;
				}
			}
		},
	};
}

/** A per-turn counter's growth: a fall is a reset to 0 and then the new value's worth of growth. */
function rise(before: number, after: number): number {
	return after >= before ? after - before : after;
}

function reasonLost(end: SeatEnd): EndReason {
	if (end.life <= 0) return 'life';
	if (end.poison >= 10) return 'poison';
	if (end.library === 0) return 'decking';
	return 'other';
}

/**
 * The facts of a finished game, or null when it did not finish or no seat can
 * be placed — both decided by `play/match.ts`'s `gameOutcome`, the one
 * classification the table's series reads too.
 */
export function matchFacts(match: Match): MatchFacts | null {
	const outcome = match.outcome();
	if (outcome === null || outcome.kind === 'unplaced' || match.endedAt === null) return null;
	const reader = match.seats.find((s) => !s.ai && s.history.length > 0);
	const state = reader?.history.board ?? new Map<string, WireObj>();
	const players = idsOf(gameOf(state), 'Players');
	const known = new Set(match.seats.map((s) => s.playerId).filter((id): id is number => id !== null));
	const playerOf = (seat: number): number | null => {
		const own = match.seats[seat]?.playerId ?? null;
		if (own !== null) return own;
		const left = players.filter((id) => !known.has(id));
		return left.length === 1 ? left[0]! : null;
	};
	const { play, firstPlayer } = match.session.tally;

	const ends = match.seats.map((s) => {
		const pid = playerOf(s.seat);
		return pid === null || !state.has(deltaKey(DELTA_TYPE.player, pid)) ? null : endOf(state, pid);
	});

	const placements = match.seats.map((s) => (outcome.kind === 'won' && s.seat !== outcome.winner ? 2 : 1));
	const loserEnd = outcome.kind === 'won' ? ends[outcome.winner === 0 ? 1 : 0] : null;
	const endReason: EndReason | null =
		outcome.kind !== 'won' ? null : outcome.conceded ? 'concede' : loserEnd === null || loserEnd === undefined ? 'other' : reasonLost(loserEnd);

	const game = gameOf(state);
	return {
		matchId: match.id,
		endedAt: match.endedAt,
		turns: game === undefined ? null : int(game, 'Turn'),
		endReason,
		seats: match.seats.map((s) => {
			const pid = playerOf(s.seat);
			return {
				seat: s.seat,
				ai: s.ai,
				name: match.spec.seats[s.seat]?.name ?? `Seat ${s.seat + 1}`,
				placement: placements[s.seat]!,
				...(s.ai ? {} : { mulligans: s.mulligans }),
				...(firstPlayer === null || pid === null ? {} : { onPlay: pid === firstPlayer }),
				end: ends[s.seat] ?? null,
				play: pid === null ? null : (play.get(pid) ?? emptyPlay()),
				played: pid === null ? [] : match.session.tally.playedBy(pid),
			};
		}),
	};
}
