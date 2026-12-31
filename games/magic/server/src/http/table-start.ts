/** The gate on play's start route, `POST /api/play/matches` (`routes.ts`'s header has its bodies), mounted ahead of play's own handler. */
import { createHash } from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { seatedDecks, WAITING_ON_SEAT } from '@hadoku/shared';
import { refuse } from '@hadoku/game-server/http/room-core';
import { botSeatAcrossFrom } from '../room/draftRooms.js';
import { draftIdOfPool } from '../room/format-id.js';
import { aiEntrantSeat, isAiEntrant } from '../room/pods.js';
import type { ArtPinSeat } from '../play/art-pins.js';
import { checkSeat, parseStartRequest, publicVerdict, refusalLine, type SeatVerdict } from './gate.js';
import type { TablesMatches } from './routes.js';
import { gameOf, loadedOf, playersOf, TABLE_SEATS, tableAi, tableCubePack, type LoadedPlayer, type TablePlayer, type TablesContext } from './table-state.js';

/**
 * How many matches one person may be playing at once. Counted per room member at the start, over
 * the matches still `starting` or `running` — a conceded or finished one does
 * not count. The server-wide ceiling is `play/host.ts`'s `MAX_CONCURRENT_MATCHES`.
 */
export const MAX_MATCHES_PER_PERSON = 5;

export function attachTableStart(api: Router, ctx: TablesContext): void {
	const { deps, rooms, log, gauntlets, contextFor, context, tableFor, resolveTable, wrongGameType, liveMatchId, unknownPool, tablePoolOf, dealsDecks, dealRandom, seatOnBoard, seatRulesOf, gameRulesOf, clockOf, poolName, pickBotDeckText, draftedBotDeck, draftedDeckOf } = ctx;

	const gate = express.Router();
	gate.use(express.json({ limit: '256kb' }));

	/**
	 * Rooms whose start is in flight, each with the asks that arrived while it was.
	 * Both browsers ask once both players are ready, so a second ask during the
	 * seconds Forge takes to come up is the normal case, not a conflict: it waits
	 * and is answered what the first one is — the same match, or the same refusal.
	 * One JVM per room either way.
	 */
	const starting = new Map<string, ((status: number, payload: unknown) => void)[]>();

	/**
	 * Bind the two players to the two seats their decks are in, before play's
	 * 201 goes out and so before any browser can join. `Match.claim` otherwise
	 * hands out the first free seat to whoever arrives first (`play/match.ts`
	 * `claim`), which would deal a player the other player's deck. Returns the
	 * reason it could not, having stopped the match, or null.
	 */
	function seatPlayers(registry: TablesMatches, matchId: string, players: TablePlayer[]): string | null {
		const match = registry.get(matchId);
		if (match === undefined) return `match ${matchId} was gone before its seats could be bound`;
		for (const [seat, player] of players.entries()) {
			const claim = match.claim(player.member.id);
			if (!claim.ok) {
				match.stop();
				return `${player.member.name} could not be seated: ${claim.error}`;
			}
			if (claim.seat !== seat) {
				match.stop();
				return `${player.member.name} was seated at ${claim.seat}, not ${seat}: their deck is in the other seat`;
			}
		}
		return null;
	}

	/** `{ room }`: the product's start. Both players' own decks, assembled here. */
	async function startFromRoom(req: Request, res: Response, next: NextFunction, body: Record<string, unknown>): Promise<void> {
		for (const key of Object.keys(body)) {
			if (key !== 'room' && key !== 'bot' && key !== 'table' && key !== 'rematch') return refuse(res, 400, `body: unknown field ${key}`);
		}
		if (body.bot !== undefined && body.bot !== true) return refuse(res, 400, 'body.bot is true or absent');
		if (body.rematch !== undefined && body.rematch !== true) return refuse(res, 400, 'body.rematch is true or absent');
		const vsBot = body.bot === true;
		// Pressed on a finished game's Rematch: the bot keeps its deck, even into a new series.
		const rematch = body.rematch === true;
		const roomId = body.room;
		if (typeof roomId !== 'string' || roomId.trim() === '') return refuse(res, 400, 'body.room is a room id');
		const found = tableFor(req, res, roomId);
		if (found === null) return;
		const { room, me } = found;
		if (wrongGameType(room, res)) return;
		const table = resolveTable(res, room, body.table);
		if (table === null) return;
		// Idempotent: whichever player asks second is answered the match the
		// first one started, not a second JVM.
		const live = liveMatchId(room, table);
		if (live !== null) {
			res.status(200).json({ matchId: live });
			return;
		}
		// A pod's series is its round: once it is over, the next game is the pod's
		// next round, never another series at the same table.
		if (gameOf(room).pod !== null && table.series.phase === 'done') return refuse(res, 409, 'this series is over — the standings are in the room');
		const gauntletRefusal = gauntlets.startRefusal(room, table.id);
		if (gauntletRefusal !== null) return refuse(res, 409, gauntletRefusal);
		// Keyed by table, not room: two different tables of the same room start
		// independently.
		const startKey = `${room.id}:${table.id}`;
		const joiners = starting.get(startKey);
		if (joiners !== undefined) {
			joiners.push((status, payload) => res.status(status).json(payload));
			return;
		}
		let players = playersOf(rooms, room, table.id);
		// A board-state room is entered straight into its game: its
		// caller is seated and, holding no deck, dealt a legal library one —
		// the board replaces the hand and battlefield it would have dealt. Entering
		// may already have seated them (`room/lobby.ts`'s `#autoSeat`), deckless.
		if (vsBot && gameOf(room).scenario !== undefined && gameOf(room).pod === null && players.every((p) => p.member.id === me) && (players[0]?.state.deck ?? null) === null) {
			const refusal = seatOnBoard(room, table.id, me);
			if (refusal !== null) return refuse(res, 409, refusal);
			players = playersOf(rooms, room, table.id);
		}
		if (vsBot) {
			// One person against Forge's AI, from a room. The gate is on SEATS, not
			// members: a crowded room mounts the table for everyone at once, so a bot
			// game is for one seated human, the caller, while the rest of the room
			// watches. With two seated they play each other, and a bot start would
			// take the table out from under the second one.
			if (players.length !== 1 || players[0]!.member.id !== me) return refuse(res, 409, 'a bot game is for a table with one seated player');
			const deal = dealRandom(room, table.id, players, true, rematch);
			if (!deal.ok) return refuse(res, 409, deal.error);
			players = deal.players;
			if (players[0]!.state.deck === null) return refuse(res, 409, 'load a deck first');
		} else {
			/*
			 * The three ways a table of two is simply NOT READY YET. Both pages start the game by
			 * themselves when their player reaches it (`screens/pod/client.ts`'s `useTableStart`), so
			 * the first of the two to arrive always meets one of these — nobody did anything wrong and
			 * there is nothing to retry; it self-corrects when the other seat finishes. `reason` says
			 * so in a word, so the client does not have to read the sentence: a `'waiting'` is the
			 * benign half of a start, every other refusal is shown. Without it, a red error and a dead
			 * Try again would stand in front of the player who got there first.
			 */
			if (players.length < TABLE_SEATS) {
				res.status(409).json({ error: 'both players have to load a deck first', reason: WAITING_ON_SEAT });
				return;
			}
			const unloaded = players.find((p) => p.state.deck === null);
			if (unloaded !== undefined) {
				res.status(409).json({ error: `${unloaded.member.name} has not loaded a deck`, reason: WAITING_ON_SEAT });
				return;
			}
			const waiting = players.find((p) => !p.ready);
			if (waiting !== undefined) {
				res.status(409).json({ error: `${waiting.member.name} is not ready yet`, reason: WAITING_ON_SEAT });
				return;
			}
		}
		// Every seat that plays holds a deck from here on; the two gates above are
		// what make this a statement and not a hope.
		const loaded = loadedOf(players);
		if (loaded.length !== players.length) return refuse(res, 409, 'a seated player has not loaded a deck');
		// BOTH decks against the ROOM's pool, which is what makes the pool a
		// property of the table: one rule, applied to both seats, independent of who
		// pressed the button. The stored verdict is not the authority here — it was
		// taken when its own deck was loaded, and the room can have moved since.
		//
		// A guard, not a verdict: the sentence names the PLAYER and the pool and
		// never the card, which would report somebody else's deck (or, for a drafted
		// pool, what they drafted) to whoever pressed the button.
		//
		// **Each deck in ITS OWN OWNER's context** (`contextFor(player.member.id)`,
		// not `context(req)`): the gate's draft arm is per caller (`gate.ts`), so in
		// the requester's context the OTHER player's drafted deck would be measured
		// against the requester's 45.
		if (unknownPool(room, res)) return;
		const pool = tablePoolOf(room, players);
		for (const player of loaded) {
			const verdict = checkSeat(
				{ deck: { dck: player.deck.text }, rules: seatRulesOf(room, pool, { dck: player.deck.text }) },
				contextFor(player.member.id),
			);
			if ('error' in verdict) return refuse(res, 409, `this room's table cannot be checked: ${verdict.error}`);
			if (!verdict.legal) {
				log({ evt: 'room-start-refused', room: room.id, issues: verdict.issues.length });
				res.status(422).json({ error: `${player.member.name}'s deck is not legal in ${poolName(pool)}` });
				return;
			}
		}
		// A new series by the ledger: `seating` or `done` (a Rematch that converts
		// a Bo1 leaves it `sideboarding`, the same series). Only a new series
		// registers each seat's deck (`seriesDeck`) — the deck a seat goes back to
		// once the series is over — never a sideboarded load; and only a new series
		// draws the bot a deck.
		const newSeries = table.series.phase === 'seating' || table.series.phase === 'done';
		// The bot's deck (`aiDeck`): the one its series already plays, the one a
		// Rematch plays again, or the one a dealt table dealt it. Any other start
		// of a new series — after Back to room, say — draws a random one of the
		// decks the room's pool offers a player (`pickBotDeckText`: the era's own
		// library, or the whole library on Free pick; in a command zone's room the
		// owner's own command decks, since no library deck has a commander),
		// checked by the same gate as the player's. A drafted pool offers no
		// library deck, so there the bot plays what a bot at that draft took
		// (`botDeck.ts`).
		let botDeck: string | null = null;
		const held = players[0]!.state.aiDeck;
		// A Classic tournament pairing holds the deck its lock dealt that AI entrant
		// (`seatTournamentDeck`); its first game is a new series and still plays it.
		// A drafted pool's pairing deals its bot below, from that bot's own picks.
		const lockedForPairing = draftIdOfPool(pool) === null && rooms.tournamentPairingOf(room.id, table.id) != null;
		// A picked deck (`PUT …/ai-deck`) is kept by every series: it is the player's choice, not a draw.
		const pick = players[0]!.state.aiDeckPicked;
		const botKept = vsBot && held !== undefined && (dealsDecks(room) || lockedForPairing || pick !== undefined || !newSeries || rematch);
		if (vsBot) {
			const owner = loaded[0]!.member.id;
			const draftId = draftIdOfPool(pool);
			if (botKept) {
				botDeck = held;
			} else if (draftId !== null) {
				// A pod round's bot plays its own drafted pool; any other drafted table, the bot that drafted across from its human.
				const paired = rooms.tournamentPairingOf(room.id, table.id)?.entrants[1];
				const draftRoom = deps.draftRooms?.find(draftId);
				const across = draftRoom === undefined ? null : botSeatAcrossFrom(draftRoom, owner);
				botDeck = paired !== undefined && isAiEntrant(paired) ? draftedBotDeck(draftId, aiEntrantSeat(paired)) : across === null ? null : draftedBotDeck(draftId, across);
				if (botDeck === null) return refuse(res, 409, 'no bot drafted in this pod, so the AI has nothing to play');
			} else {
				// The store is keyed by the edge's user id, not the room member's: `usersOf` is the one place the two meet.
				const userId = rooms.usersOf(room.id).find((u) => u.memberId === owner)?.userId ?? null;
				const picked = await pickBotDeckText(room, pool, owner, userId, loaded[0]!.deck.text);
				// The draw can read the owner's own decks from the store, and a second ask may
				// arrive while it waits: it joins the first, exactly as it would have above.
				const joined = starting.get(startKey);
				if (joined !== undefined) {
					joined.push((status, payload) => res.status(status).json(payload));
					return;
				}
				if (picked === null) {
					return refuse(res, 409, !seatedDecks(room.settings.ruleset).command
						? `no deck in the library is legal in ${poolName(pool)}, so the bot has nothing to play`
						: `no Commander deck of yours is legal in ${poolName(pool)}, so the AI has nothing to play`);
				}
				botDeck = picked;
			}
		}
		// A picked AI deck is checked again as the start plays it: the room's rules can have moved
		// since it was picked, by the rule the seat's own deck is checked by.
		if (vsBot && pick !== undefined && botDeck !== null) {
			const verdict = checkSeat({ deck: { dck: botDeck }, rules: seatRulesOf(room, pool, { dck: botDeck }) }, contextFor(loaded[0]!.member.id));
			if ('error' in verdict) return refuse(res, 409, `this room's table cannot be checked: ${verdict.error}`);
			if (!verdict.legal) return refuse(res, 422, `the AI's deck "${pick.name}" is not legal in ${poolName(pool)}`);
		}
		const game = gameRulesOf(room);
		if ('error' in game) return refuse(res, 409, game.error);
		const registry = deps.matches?.() ?? null;
		if (registry === null) return refuse(res, 503, 'this server cannot seat a room at a match (no match registry)');
		const playing = registry.active().filter((m) => m.status === 'starting' || m.status === 'running');
		const full = players.find((p) => playing.filter((m) => m.seatOf(p.member.id) !== null).length >= MAX_MATCHES_PER_PERSON);
		if (full !== undefined) return refuse(res, 409, `${full.member.name} is already playing ${MAX_MATCHES_PER_PERSON} matches`);

		const waiting: ((status: number, payload: unknown) => void)[] = [];
		starting.set(startKey, waiting);
		let settled = false;
		/** Answer every ask that joined this start, and let the table start again. */
		const settle = (status: number, payload: unknown): void => {
			if (settled) return;
			settled = true;
			starting.delete(startKey);
			for (const join of waiting) join(status, payload);
		};
		// Play answers through `res.json`, below. A response that ends any other way
		// still frees the table. A caller who goes away mid-start (a reload) does NOT:
		// Forge is still coming up, and the reloaded page's ask joins it rather than
		// launching a second JVM.
		res.on('finish', () => settle(res.statusCode, { error: 'the match could not be started' }));

		// The next game of a series is asked play-or-draw by the LOSER of the
		// previous one, a Gauntlet's Bo3 included. The first game of a series leaves
		// `chooser` unset, so Forge's own coin toss runs (`ForgeMatchSpec.chooser`) —
		// and a `done` series' `games` still holds its LAST game until
		// `setTableMatch` replaces it, so `newSeries` is what keeps a new series'
		// opening game from being rigged to the PREVIOUS series' loser.
		const previousWinner = newSeries ? null : (table.series.games.at(-1)?.winner ?? null);
		const chooser: 0 | 1 | undefined = previousWinner === 0 ? 1 : previousWinner === 1 ? 0 : undefined;

		// Play's 201 binds the seats before it goes out (`seatPlayers`).
		const answer = res.json.bind(res);
		res.json = ((payload: unknown) => {
			res.json = answer;
			const matchId = (payload as { matchId?: unknown }).matchId;
			if (res.statusCode === 201 && typeof matchId === 'string') {
				const refused = seatPlayers(registry, matchId, players);
				if (refused !== null) {
					log({ evt: 'room-seating-failed', room: room.id, table: table.id, matchId, error: refused });
					settle(500, { error: refused });
					res.status(500);
					return answer({ error: refused });
				}
				// The start spends both Readys (`setTableMatch`). The decks stay held: they are what a Rematch plays.
				rooms.setTableMatch(room.id, table.id, matchId);
				for (const p of players) {
					rooms.setPlayerState(room.id, p.member.id, {
						...p.state,
						seriesDeck: newSeries || p.state.seriesDeck === null ? p.state.deck : p.state.seriesDeck,
						...(botDeck === null ? {} : { aiDeck: botDeck }),
					});
				}
				log({
					evt: 'room-match-started',
					room: room.id,
					table: table.id,
					matchId,
					decks: loaded.map((p) => p.deck.verdict.deckName),
					// Which exact 75 each seat played, without the list: a name does
					// not tell a sideboarded deck from the one it came from.
					deckTexts: loaded.map((p) => createHash('sha256').update(p.deck.text).digest('hex').slice(0, 12)),
					// The bot's deck the same way, and whether it was kept or drawn for this game.
					...(botDeck === null ? {} : { opponent: 'ai', botDeck: createHash('sha256').update(botDeck).digest('hex').slice(0, 12), botDeckFrom: botKept ? 'kept' : 'drawn' }),
					...(chooser === undefined ? {} : { chooser }),
				});
				settle(200, { matchId });
				return answer(payload);
			}
			settle(res.statusCode, payload);
			return answer(payload);
		}) as typeof res.json;

		// A board-state testing room's own scenario (`RoomRecord.scenario`): never from
		// this request's body, only from the room, which only `room/testing-rooms.ts`
		// sets it on, or the scenario picker's pick of a shipped file (`Lobby.pickScenario`). Marked trusted on `res.locals` (never JSON, so no client can
		// forge it) for `play/socket.ts`'s probe gate.
		const scenario = gameOf(room).scenario;
		if (scenario !== undefined) res.locals.trustedScenario = true;
		// Everyone this start seats can read its place in the queue for a JVM (`GET /api/play/queue`).
		res.locals.startedFor = players.map((p) => p.member.id);
		// Who each seat is, for its player's art pins, resolved while the JVM boots (`play/art-pins.ts`,
		// started by `play/socket.ts`). Server-side only: `res.locals` is never JSON, so no client can
		// send pins of its own, nor lift a tournament's lock.
		res.locals.artPinSeats = artPinSeatsOf(room.id, pool, vsBot ? [loaded[0]!, null] : loaded, vsBot ? botDeck : null);
		// What Booster Tutor opens: a pack of the cube the decks were drafted from (`play/cube-pack.ts`), server-side like the pins.
		const cubePack = tableCubePack(deps, rooms, draftIdOfPool(pool));
		if (cubePack !== null) res.locals.cubePack = cubePack;

		// Play's own body. Each deck is the text its own player's rule checked. No
		// avatars: a seat's face is read from this room for as long as the match
		// runs (`seatAvatar`), so the match never holds a copy that could go stale.
		req.body = {
			opponent: vsBot ? 'ai' : 'human',
			decks: vsBot ? [loaded[0]!.deck.text, botDeck!] : loaded.map((p) => p.deck.text),
			// Seat names: the same order, each the member's display name, so Forge's own prompts and the board
			// say who is who. Against the AI, seat 1 is Forge's AI playing as this table's character (`tableAi`: a
			// tournament round's own AI entrant, else `room.ai`, a face from the avatar list); `names` stays a pair
			// (play refuses anything else).
			names: vsBot ? [loaded[0]!.member.name, tableAi(rooms, room, table.id)?.name] : loaded.map((p) => p.member.name),
			// The pool a card-name ask is narrowed to (`play/names.ts`) — a pod's
			// own drafted pool for a draft room, never `room.format` unmodified.
			format: pool,
			handSmoothing: room.settings.handSmoothing,
			...game,
			...clockOf(room),
			...(chooser === undefined ? {} : { chooser }),
			...(scenario === undefined ? {} : { scenario }),
		};
		next();
	}

	/**
	 * Each seat as its art pins are resolved: its player's account, its deck, and whether that deck is
	 * a drafted one: such a deck keeps its drafted art, during its tournament and after. `null` is the AI.
	 */
	function artPinSeatsOf(roomId: string, pool: string, seated: readonly (LoadedPlayer | null)[], aiDeck: string | null): ArtPinSeat[] {
		const users = new Map(rooms.usersOf(roomId).map((u) => [u.memberId, u.userId]));
		return seated.map((p) => {
			if (p === null) return { userId: null, deck: aiDeck, locked: false };
			return { userId: users.get(p.member.id) ?? null, deck: p.deck.text, locked: draftedDeckOf(pool, p.member.id, p.deck.text) !== undefined };
		});
	}

	gate.post('/matches', (req: Request, res: Response, next: NextFunction) => {
		const body = (req.body ?? {}) as Record<string, unknown>;

		if (typeof body === 'object' && body !== null && !Array.isArray(body) && 'room' in body) {
			void startFromRoom(req, res, next, body).catch(next);
			return;
		}

		if (typeof body !== 'object' || Array.isArray(body) || !('seats' in body)) {
			const decks = (body as { decks?: unknown }).decks;
			if (Array.isArray(decks) && decks.some((d) => d !== null)) {
				log({ evt: 'unchecked-deck-refused' });
				res.status(422).json({
					error: 'a deck must be checked before a match starts: send { seats: [{ deck, rules }, { deck, rules }] }',
				});
				return;
			}
			next();
			return;
		}

		const parsed = parseStartRequest(body);
		if (!parsed.ok) return refuse(res, 400, parsed.error);
		// Refused: one person choosing both people's decks.
		// Against the AI the second deck is nobody else's, so that arm stays.
		if (parsed.value.opponent === 'human') {
			log({ evt: 'two-deck-start-refused' });
			res.status(422).json({
				error:
					'a match against a person starts from a room: each player loads their own deck and readies up, ' +
					'then POST { room: <roomId> }',
			});
			return;
		}
		const ctx = context(req);
		const verdicts: SeatVerdict[] = [];
		for (const [i, seat] of parsed.value.seats.entries()) {
			const verdict = checkSeat(seat, ctx);
			if ('error' in verdict) {
				res.status(400).json({ error: `seat ${i + 1}: ${verdict.error}`, seat: i });
				return;
			}
			verdicts.push(verdict);
		}

		const illegal = verdicts.findIndex((v) => !v.legal);
		if (illegal !== -1) {
			const error = refusalLine(illegal, verdicts[illegal] as SeatVerdict);
			log({ evt: 'illegal-deck-refused', seat: illegal, issues: verdicts[illegal]?.issues.length });
			res.status(422).json({ error, seats: verdicts.map(publicVerdict) });
			return;
		}

		// Play's own body. `decks` is the checked text, byte for byte.
		req.body = { opponent: parsed.value.opponent, decks: verdicts.map((v) => v.text) };
		log({ evt: 'decks-checked', decks: verdicts.map((v) => v.deckName), rules: verdicts.map((v) => v.rulesName) });
		next();
	});

	api.use('/play', gate);
}
