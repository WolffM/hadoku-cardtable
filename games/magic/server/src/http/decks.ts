/**
 * `/api/decks` — the Decks page: every draft the caller finished, as a deck.
 *
 *   GET    /api/decks          → 200 { decks }
 *   GET    /api/decks/drafts?ids=<podId,…>  → 200 { drafts } | 400   (any caller: what a stats row names a drafted deck by)
 *   PATCH  /api/decks/:podId   { name } → 200 { deck } | 400 | 404 | 409
 *   DELETE /api/decks/:podId   → 204 | 404 | 409
 *
 * The operator, 2026-10-19: *"whenever a draft is finished, we can consider
 * the pool a new deck … The draft deck should be eternally linked to the
 * unique draft-pool that it was created from."* So a deck is not a copy: it
 * is the caller's finished seat in a pod — the pod's pool, and the build
 * `PUT /api/drafts/:podId/deck` saved against it, whichever screen saved it.
 * Pods are never deleted (`draftRooms.ts`'s header), so the link holds.
 *
 * Renaming and deleting are allowed only once the pod's tournament has
 * concluded (operator, same day) — its room says `done`, or the room is gone.
 * A delete hides the deck from this list and from Free play's "My decks"; the
 * pod keeps the pool.
 *
 * The caller is `identityFromHeaders`, the same id the draft socket seats
 * them by, so nobody can list or touch another drafter's deck.
 *
 * A deck drafted from a cube carries the cube's own cover (`coverArtId`, the id
 * `CubeArt` draws), which its tile shows when none of its cards has art.
 *
 * ## Yours, or still the draft's (wave 125)
 *
 * The Library sorts a deck by whether it is yours yet (operator, 2026-11-23): a drafted deck is
 * `touched` once renamed, starred, or played outside its tournament, and `inTournament` while its
 * tournament runs (no rename, delete or art rule applies then). `concludedAt` is when the
 * tournament ended: the pod's own `endedAt`, kept since pods record it; for a pod that finished
 * before that (or whose room is gone) the tournament record's `endedAt` (`tournaments.json`, one per
 * pod that played a round); null when neither knows, and then no game counts as "outside" it.
 * "Played outside" is the deck's `lastPlayedAt` (the caller's own document, `users/`) after
 * `concludedAt`. A build saved after the tournament would count too, but the pod keeps no time for
 * a save, so it does not yet.
 *
 * ## A drafted deck on the stats page (wave 132)
 *
 * A stats row reports a drafted deck as `draft:<podId>`, under the name its `.dck` carried (for a game
 * before wave 132, "Cube draft <podId>"). `GET /drafts` names up to 50 pods for any caller: the lobby
 * room's name, else its tournament record's, else the pool's (`cubeMetaOf`); and what it drafted, from
 * the room's plan, else the record's draft. A pod nobody knows is left out.
 */

import express, { type Request, type Response, type Router } from 'express';

import { draftedDeckId, RenameDeckBodySchema, ROOM_ID_RE, type DraftedDecksResponse, type DraftPlan, type MyDeck, type PodView, type TournamentFormat } from '@hadoku/shared';
import { draftSourceOf, type DraftSource } from '../history/drafts.js';
import { formatOf } from '../room/tournaments.js';
import { builtDeckOf, setDeckMeta, stateOf, viewForParticipant, type DraftRoom, type DraftRooms } from '../room/draftRooms.js';
import { bodyErrors, httpCaller } from '@hadoku/game-server/http/request';
import { accountIdOf } from '@hadoku/game-server/edge-auth';
import { isStorableUserId } from '@hadoku/game-server/users/store';
import { jsonLogger } from '@hadoku/service-kernel/log';
import type { MagicUserDoc, MagicUserStore } from '../users/index.js';

export interface DecksDeps {
	/** Null when the server has no draft rooms (no cube pool loaded). */
	draftRooms: DraftRooms | null;
	/** The lobby room a pod belongs to, by the same id — its name and pod (whose `plan` is the room's); undefined once it is gone. */
	room: (roomId: string) => { name: string; game?: { pod: (PodView & { endedAt?: number }) | null } } | undefined;
	/** A cube's cover art id (`CubeSummary.artId`), or null when it has none. */
	cubeCover?: (cubeId: string) => string | null;
	log?: (entry: Record<string, unknown>) => void;
	/** The caller's own document: their stars and last-played stamps. Absent: nothing is starred or played. */
	users?: Pick<MagicUserStore, 'get'>;
	/** Every kept tournament record's id (`<roomId>-<draftStartedAt>`), name and end: a pod's end and name once its room keeps neither. */
	tournaments?: () => Promise<readonly { id: string; name: string; endedAt: number }[]>;
	/** What a tournament's draft dealt each round (`history/drafts.ts`' `roundsOf`), or null when no draft record has it. */
	roundsOf?: (eventId: string) => readonly DraftSource[] | null;
}

/** The most pods one `GET /drafts` names: a page of stats rows. */
export const DRAFTS_MAX = 50;

/** What a deck's place in the Library is read from, beyond the pod: the caller's document and the tournaments' ends. */
interface LibraryFacts {
	doc: MagicUserDoc | null;
	ends: readonly { id: string; name: string; endedAt: number }[];
}

const NO_FACTS: LibraryFacts = { doc: null, ends: [] };

/** When this pod's tournament ended, or null: its own `endedAt`, else its tournament record's, the first to end after its deal. */
function concludedAtOf(podId: string, createdAt: number, pod: { endedAt?: number } | null | undefined, ends: LibraryFacts['ends']): number | null {
	if (pod?.endedAt !== undefined) return pod.endedAt;
	const mine = ends.filter((t) => t.id.startsWith(`${podId}-`) && t.endedAt >= createdAt).sort((a, b) => a.endedAt - b.endedAt);
	return mine[0]?.endedAt ?? null;
}

/** The caller's deck in this pod, or null: no seat, the draft is not finished, or they deleted it. */
function deckIn(room: DraftRoom, caller: string, deps: DecksDeps, draftRooms: DraftRooms, facts: LibraryFacts = NO_FACTS): MyDeck | null {
	if (room.app.state === null || stateOf(room).status !== 'complete') return null;
	const view = viewForParticipant(room, caller);
	if (view.viewer.kind !== 'seat') return null;
	const meta = room.app.deckMeta[caller];
	if (meta?.deleted === true) return null;
	const lobbyRoom = deps.room(room.roomId);
	const cube = draftRooms.cubeMetaOf(room).name;
	// Round 1's source, as `cubeMetaOf` names it.
	const source = lobbyRoom?.game?.pod?.plan?.rounds[0];
	const coverArtId = source?.kind === 'cube' ? (deps.cubeCover?.(source.cubeId) ?? null) : null;
	const concluded = lobbyRoom === undefined || lobbyRoom.game?.pod?.phase === 'done';
	const concludedAt = concluded ? concludedAtOf(room.roomId, room.createdAt, lobbyRoom?.game?.pod, facts.ends) : null;
	const deckId = draftedDeckId(room.roomId);
	const lastPlayedAt = facts.doc?.decks[deckId]?.lastPlayedAt;
	const playedOutside = concludedAt !== null && lastPlayedAt !== undefined && lastPlayedAt > concludedAt;
	return {
		id: room.roomId,
		name: meta?.name ?? lobbyRoom?.name ?? cube,
		cube,
		createdAt: room.createdAt,
		pool: view.viewer.pool,
		deck: builtDeckOf(room, caller),
		concluded,
		...(coverArtId === null ? {} : { coverArtId }),
		touched: meta?.name !== undefined || facts.doc?.favourites[deckId] !== undefined || playedOutside,
		inTournament: !concluded,
		concludedAt,
	};
}

export function attachDecks(api: Router, deps: DecksDeps): void {
	const log = deps.log ?? jsonLogger('cardtable-decks');
	const decks = express.Router();
	decks.use(express.json({ limit: '4kb' }));

	/** The caller's document and the tournaments' ends. A store that cannot answer costs the Library its order, never the list: logged, and read as nothing. */
	const factsFor = async (req: Request): Promise<LibraryFacts> => {
		const userId = accountIdOf(req);
		const [doc, ends] = await Promise.all([
			userId === null || !isStorableUserId(userId) || deps.users === undefined
				? null
				: deps.users.get(userId).catch((err: unknown) => {
						log({ evt: 'decks-doc-unreadable', error: (err as Error).message });
						return null;
					}),
			(deps.tournaments?.() ?? Promise.resolve([])).catch((err: unknown) => {
				log({ evt: 'decks-tournaments-unreadable', error: (err as Error).message });
				return [];
			}),
		]);
		return { doc, ends };
	};

	decks.get('/', (req: Request, res: Response) => {
		const draftRooms = deps.draftRooms;
		if (draftRooms === null) {
			res.json({ decks: [] });
			return;
		}
		const caller = httpCaller(req);
		void factsFor(req).then((facts) => {
			// Only the drafts that name the caller (the rooms' index), never every draft.
			const mine = draftRooms
				.naming(new Set([caller]))
				.flatMap((podId) => {
					const room = draftRooms.find(podId);
					return (room === undefined ? null : deckIn(room, caller, deps, draftRooms, facts)) ?? [];
				})
				.sort((a, b) => b.createdAt - a.createdAt);
			res.json({ decks: mine });
		});
	});

	/** Any caller's: a name and a format for each pod whose drafted deck a stats row shows. */
	decks.get('/drafts', (req: Request, res: Response) => {
		const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : null;
		if (ids === null || ids.length > DRAFTS_MAX || !ids.every((id) => ROOM_ID_RE.test(id))) {
			res.status(400).json({ error: `ids is up to ${DRAFTS_MAX} comma-separated room ids` });
			return;
		}
		void (deps.tournaments?.() ?? Promise.resolve([]))
			.catch((err: unknown) => {
				log({ evt: 'decks-tournaments-unreadable', error: (err as Error).message });
				return [];
			})
			.then((records) => {
				const drafts: DraftedDecksResponse['drafts'] = {};
				for (const podId of new Set(ids)) {
					// A room that drafted twice keeps a record per draft: the latest names it.
					const record = records.filter((t) => t.id.startsWith(`${podId}-`)).sort((a, b) => b.endedAt - a.endedAt)[0];
					const lobbyRoom = deps.room(podId);
					const pool = deps.draftRooms?.find(podId);
					const name = lobbyRoom?.name ?? record?.name ?? (pool === undefined ? undefined : deps.draftRooms!.cubeMetaOf(pool).name);
					if (name === undefined) continue;
					drafts[podId] = { name, format: formatOfPod(lobbyRoom?.game?.pod?.plan, record?.id) };
				}
				res.json({ drafts });
			});
	});

	/** What a pod drafted: its room's plan while the lobby has it, else its tournament's draft record. */
	const formatOfPod = (plan: DraftPlan | null | undefined, eventId: string | undefined): TournamentFormat | null => {
		const draftRooms = deps.draftRooms;
		if (plan !== undefined && plan !== null && draftRooms !== null) return formatOf(plan.rounds.map((src) => draftSourceOf(src, (s) => draftRooms.nameOf(s))));
		return eventId === undefined ? null : formatOf(deps.roundsOf?.(eventId) ?? []);
	};

	/** The caller's concluded deck in this pod, or the refusal already sent. */
	const concludedDeck = (req: Request, res: Response): { room: DraftRoom; caller: string; deck: MyDeck } | null => {
		const podId = String(req.params.podId);
		const room = deps.draftRooms?.find(podId);
		const caller = httpCaller(req);
		const deck = room === undefined || deps.draftRooms === null ? null : deckIn(room, caller, deps, deps.draftRooms);
		if (room === undefined || deck === null) {
			res.status(404).json({ error: `you have no deck from ${JSON.stringify(podId)}` });
			return null;
		}
		if (!deck.concluded) {
			res.status(409).json({ error: 'the tournament this deck is from is still being played' });
			return null;
		}
		return { room, caller, deck };
	};

	decks.patch('/:podId', (req: Request, res: Response) => {
		const body = RenameDeckBodySchema.safeParse(req.body);
		if (!body.success) {
			res.status(400).json({ error: 'body is { name }, 1 to 60 characters' });
			return;
		}
		const found = concludedDeck(req, res);
		if (found === null) return;
		setDeckMeta(found.room, found.caller, { name: body.data.name });
		log({ evt: 'deck-renamed', podId: found.room.roomId });
		res.json({ deck: { ...found.deck, name: body.data.name, touched: true } });
	});

	decks.delete('/:podId', (req: Request, res: Response) => {
		const found = concludedDeck(req, res);
		if (found === null) return;
		setDeckMeta(found.room, found.caller, { deleted: true });
		log({ evt: 'deck-deleted', podId: found.room.roomId });
		res.status(204).end();
	});

	api.use('/decks', decks);
	api.use('/decks', bodyErrors());
}
