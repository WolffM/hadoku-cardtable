/** Magic's answers to the room's questions (`GameHooks`, `room/pods.ts`), built over the table router's state and registered by `attachTables`. */
import type { PoolSource } from '@hadoku/shared';
import { builtDeckOf, stateOf } from '../room/draftRooms.js';
import { magicView } from '../room/magic-view.js';
import { isAiEntrant, type BotDeckSource, type GameHooks } from '../room/pods.js';
import { playUntilResult, type BotGameOutcome } from '../play/botgames.js';
import { roundNamesOf } from '../room/plan.js';
import { drawRandomDeck } from '../room/random-decks.js';
import { checkSeat, type DeckRules, type SeatVerdict } from './gate.js';
import { EMPTY_SEAT, gameOf, holdsSeriesDeck, playersOf, readDeck, readPlayerState, tableCubePack, type TableDeck, type TablePlayerState, type TablesContext } from './table-state.js';

/**
 * A bot game's whole wall clock, waiting for room in the ceiling included (`GameHooks.playBotGame`): past it the room
 * settles the pairing without its result. A best of 3 is at most three of `BOT_GAME_S`.
 */
export const BOT_GAME_TIMEOUT_MS = 12 * 60_000;
/** A bot game refused for want of room in the ceiling, or whose host went away mid-game, asks again after this. */
export const BOT_GAME_RETRY_MS = 30_000;

export function tableHooks(ctx: TablesContext): GameHooks {
	const { deps, rooms, library, log, random, contextFor, draftRulesOf, draftedBotDeck, randomPoolOf, rulesOf, tableDeckOfLibrary, pickLibraryBotDeckId } = ctx;

	/**
	 * A seated drafter's saved build, already checked against their own pool
	 * (`draftPoolForMember`, the same per-person resolution every other
	 * drafted-pool check uses): the draft store's build and the gate's draft
	 * check together. `null` for no saved deck, or one that fails
	 * the check — `GameHooks.built`/`.seatState` both read it the same way.
	 * Checked by the pod's room ruleset (`draftRulesOf`), as its table will be.
	 */
	function builtDeckVerdict(podId: string, memberId: string): { text: string; verdict: SeatVerdict; rules: DeckRules } | null {
		const draftRooms = deps.draftRooms;
		if (draftRooms === null) return null;
		const room = draftRooms.find(podId);
		if (room === undefined) return null;
		const dck = builtDeckOf(room, memberId);
		if (dck === null) return null;
		const rules = draftRulesOf(podId);
		const verdict = checkSeat({ deck: { dck }, rules }, contextFor(memberId));
		if ('error' in verdict || !verdict.legal) return null;
		return { text: verdict.text, verdict, rules };
	}

	/** `GameHooks.currentTournamentDeck`'s own doc: this entrant's deck right now, for a lock's snapshot or a bot game's deal. */
	function currentTournamentDeck(roomId: string, entrant: string): TableDeck | null {
		const room = magicView(rooms.get(roomId));
		if (room === undefined) return null;
		const pool = randomPoolOf(room);
		// All Random: one fresh deal per entrant (human or AI), never a held one —
		// the lock is the FIRST time this entrant ever gets a deck.
		if (pool !== null) {
			const drawn = drawRandomDeck(random, pool, library);
			return drawn === null ? null : tableDeckOfLibrary(drawn.deckId, { kind: 'standard', format: drawn.era }, entrant);
		}
		// Classic. A historical replay room's entrant replays the deck the
		// real event's player played: the driver's assignment wins over every
		// draw, checked in its owner's context by `tableDeckOfLibrary` exactly
		// as a drawn one is, so an assignment naming a deck illegal in the
		// room's era is refused by the same gate rather than slipping through.
		const assigned = room.aiDeckAssignments?.[entrant];
		if (assigned !== undefined) {
			return tableDeckOfLibrary(assigned, rulesOf(gameOf(room).format), entrant);
		}
		// An AI entrant is dealt the same way `startFromRoom`'s vs-bot
		// fallback deals one; a human's is whatever they already loaded (the
		// lock's own `hasLegalSeatDeck` gate already required it to be legal).
		if (isAiEntrant(entrant)) {
			const id = pickLibraryBotDeckId(gameOf(room).format, entrant);
			return id === null ? null : tableDeckOfLibrary(id, rulesOf(gameOf(room).format), entrant);
		}
		return readPlayerState(rooms.playerState(roomId, entrant))?.deck ?? null;
	}

	/** A bot game's side's `.dck` text, from where the room says it comes (`BotDeckSource`); null when there is none. */
	function botGameDeck(roomId: string, entrant: string, source: BotDeckSource): string | null {
		if (source.kind === 'drafted') return draftedBotDeck(source.draftId, source.seat);
		return (source.kind === 'locked' ? readDeck(source.deck) : currentTournamentDeck(roomId, entrant))?.text ?? null;
	}

	// ONE object for every Magic room: a draft pod and a constructed tournament share every one of these questions (`usesPod` is the one question for both).
	const magicHooks: GameHooks = {
		holdsSeriesDeck,
		// `nameOf` is this file's own say in ONE source's bare name, independent
		// of any `DraftRoom` — a room still in its lobby has not built one yet
		// (`draftRooms.ts`'s `nameOf`).
		roundNamesOf(plan) {
			const nameOf = (source: PoolSource): string => deps.draftRooms?.nameOf(source) ?? (source.kind === 'cube' ? source.cubeId : source.code);
			return roundNamesOf(plan, nameOf);
		},
		draftComplete(podId) {
			const room = deps.draftRooms?.find(podId);
			return room !== undefined && stateOf(room).status === 'complete';
		},
		built(podId, memberId) {
			return builtDeckVerdict(podId, memberId) !== null;
		},
		handOverDraft(podId, from, to) {
			deps.draftRooms?.handOver(podId, from, to);
		},
		seatState(podId, memberId) {
			const built = builtDeckVerdict(podId, memberId);
			if (built === null) return null;
			const { text, verdict, rules } = built;
			const { text: _text, ...verdictWithoutText } = verdict;
			const state: TablePlayerState = {
				v: 1,
				deck: { choice: { deck: { dck: text }, rules }, verdict: verdictWithoutText, text },
				seriesDeck: null,
			};
			return state;
		},
		hasLegalSeatDeck(roomId, memberId) {
			const room = magicView(rooms.get(roomId));
			if (room === undefined) return false;
			const deck = readPlayerState(rooms.playerState(roomId, memberId))?.deck;
			return deck !== null && deck !== undefined && deck.verdict.legal;
		},
		currentTournamentDeck,
		pilotOf: (deckId) => library.deck(deckId)?.deck.pilot,
		seatTournamentDeck(roomId, tableId, entrant, deck) {
			const room = magicView(rooms.get(roomId));
			const table = room?.tables.find((t) => t.id === tableId);
			if (room === undefined || table === undefined) return;
			const locked = deck === null ? null : readDeck(deck);
			// An AI entrant never holds its own seat (`#newPodTable`'s own doc): its
			// deck rides its human partner's `aiDeck`, exactly as a vs-bot table
			// already works. `per-round` clears it so the table's OWN start (the
			// vs-bot fallback, or a kept/drafted deck) deals it fresh, same as a
			// non-tournament vs-bot table already does.
			if (isAiEntrant(entrant)) {
				const humanId = playersOf(rooms, room, tableId)[0]?.member.id;
				if (humanId === undefined) return;
				const state = readPlayerState(rooms.playerState(roomId, humanId)) ?? EMPTY_SEAT;
				if (locked === null) {
					const { aiDeck: _drop, ...rest } = state;
					rooms.setPlayerState(roomId, humanId, rest);
				} else {
					rooms.setPlayerState(roomId, humanId, { ...state, aiDeck: locked.text });
				}
				return;
			}
			// A human entrant: `locked` replays the snapshot verbatim; `per-round`
			// clears the hold so Classic's `PUT …/deck` is required again and All
			// Random's own ready-time deal (`dealRandom`) sees no held deck to keep.
			// Their AI partner's deck is the AI branch's alone: a pairing seats its
			// AI first when the AI's seat sorts first, and this must not wipe it.
			const partner = readPlayerState(rooms.playerState(roomId, entrant))?.aiDeck;
			const ai = partner === undefined ? {} : { aiDeck: partner };
			rooms.setPlayerState(roomId, entrant, locked === null ? { v: 1, deck: null, seriesDeck: null, ...ai } : { v: 1, deck: locked, seriesDeck: null, ...ai });
		},
		// Two AI entrants paired together play it out on play's registry, which exists only after this runs
		// (`deps.matches`), so each game asks for it when it plays. A full server, or a host that went away
		// mid-game, is asked again until the game's clock runs out (`playUntilResult`); anything else
		// without a result is the room's to settle.
		// Absent when `deps.matches` is undefined: `GameHooks.playBotGame`'s own doc, two AI entrants
		// paired together settle at once instead.
		...(deps.matches === undefined
			? {}
			: {
					async playBotGame(ask) {
						const decks = ask.players.map((entrant, i) => botGameDeck(ask.roomId, entrant, ask.decks[i]!));
						if (decks[0] === null || decks[1] === null) {
							log({ evt: 'bot-game-no-deck', room: ask.roomId, round: ask.round, players: ask.players, missing: ask.players.filter((_, i) => decks[i] === null) });
							return null;
						}
						const pair: [string, string] = [decks[0], decks[1]];
						const drafted = ask.decks.find((d) => d.kind === 'drafted');
						const cubePack = tableCubePack(deps, rooms, drafted?.kind === 'drafted' ? drafted.draftId : null);
						const outcome = await playUntilResult(
							(remainingMs): Promise<BotGameOutcome> => {
								const registry = deps.matches?.() ?? null;
								if (registry === null) return Promise.resolve({ ok: false, why: 'capacity', error: 'play is not attached yet' });
								if (registry.botGame === undefined) return Promise.resolve({ ok: false, why: 'failed', error: 'this registry plays no bot game' });
								return registry.botGame({ names: ask.names, decks: pair, bestOf: ask.bestOf, ...(cubePack === null ? {} : { cubePack }) }, remainingMs);
							},
							{ timeoutMs: BOT_GAME_TIMEOUT_MS, retryMs: BOT_GAME_RETRY_MS },
						);
						if (outcome.ok) return { wins: outcome.wins, gameMs: outcome.gameMs };
						log({ evt: 'bot-game-no-result', room: ask.roomId, round: ask.round, players: ask.players, why: outcome.why, error: outcome.error });
						return null;
					},
				}),
	};
	return magicHooks;
}
