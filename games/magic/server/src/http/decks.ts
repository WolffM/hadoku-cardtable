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
 * `touched` once renamed, starred, or played outside its tournament, and not `concluded` while its
 * tournament runs (no rename or delete then; its art is its draft's for good, `play/art-pins.ts`). `concludedAt` is when the
 * tournament ended: the pod's own `endedAt`, kept since pods record it; for a pod that finished
 * before that (or whose room is gone) the tournament record's `endedAt` (`tournaments.json`, one per
 * pod that played a round); null when neither knows, and then no game counts as "outside" it.
 * "Played outside" is the deck's `lastPlayedAt` (the caller's own document, `users/`) after
 * `concludedAt`. A build saved after the tournament would count too, but the pod keeps no time for
 * a save, so it does not yet.
 *
 * ## A drafted deck's name
 *
 * The operator, 2026-11-30: *"ideally it's a combination of the player's name, the date and the set
 * name. and then also numbered if they created multiple in the same day."* So a drafted deck nobody
 * renamed is "<drafter> <day> <what it drafted>" (`draftedDeckName`): "Evan Nov 29 Bloomburrow", the
 * day as the stats draw one, the set's or the cube's name (each of a mix's, in round order). The
 * drafter's second deck that day, in draft order, ends "#2". The drafter is their display name now
 * (`people`), never one kept (R12). Every surface reads it from here: the Library, the deck pickers
 * (both `GET /`) and the stats rows (`GET /drafts`).
 *
 * A stats row reports a drafted deck as `draft:<podId>`, which every drafter of the pod shares, so
 * `GET /drafts` names up to 50 pods for any caller: each drafter's deck by their name now, the pod's
 * own part (its day and what it drafted) for a row that cannot say whose it is, and what it drafted
 * as a format. A pod with no draft here is left out.
 */

import express, { type Request, type Response, type Router } from 'express';

import { draftedDeckId, RenameDeckBodySchema, ROOM_ID_RE, type DraftedDecksResponse, type MyDeck, type PodView } from '@hadoku/shared';
import type { DraftRecord, DraftSource } from '../history/drafts.js';
import { roundsOf } from '../history/index.js';
import { podOfDraftId } from '../room/pods.js';
import { formatOf } from '../room/tournaments.js';
import { builtDeckOf, setDeckMeta, stateOf, viewForParticipant, type DraftRoom, type DraftRooms } from '../room/draftRooms.js';
import { bodyErrors, httpCaller } from '@hadoku/game-server/http/request';
import { refuse } from '@hadoku/game-server/http/room-core';
import { accountIdOf, userNameOf } from '@hadoku/game-server/edge-auth';
import { fkOf } from '@hadoku/game-server/erase/index';
import { SCREEN_WAIT_MS, type People } from '@hadoku/game-server/people';
import { isStorableUserId } from '@hadoku/game-server/users/store';
import { jsonLogger } from '@hadoku/service-kernel/log';
import type { MagicUserDoc, MagicUserStore } from '../users/index.js';

export interface DecksDeps {
	/** Null when the server has no draft rooms (no cube pool loaded). */
	draftRooms: DraftRooms | null;
	/** The lobby room a pod belongs to, by the same id — its pod (whose `plan` is the room's); undefined once it is gone. */
	room: (roomId: string) => { game?: { pod: (PodView & { endedAt?: number }) | null } } | undefined;
	/** A cube's cover art id (`CubeSummary.artId`), or null when it has none. */
	cubeCover?: (cubeId: string) => string | null;
	log?: (entry: Record<string, unknown>) => void;
	/** The caller's own document: their stars and last-played stamps. Absent: nothing is starred or played. */
	users?: Pick<MagicUserStore, 'get'>;
	/** Every kept tournament record's id (`<roomId>-<draftStartedAt>`) and end: a pod's end once its room keeps none. */
	tournaments?: () => Promise<readonly { id: string; endedAt: number }[]>;
	/** The draft record of this deal (`history/drafts.ts`): what it dealt and who sat. Absent: none is kept. */
	record?: (draftId: string, startedAt: number) => Pick<DraftRecord, 'rounds' | 'seats'> | undefined;
	/** The userIds of a lobby room's members, those who left it included. Absent: nobody's. */
	usersOf?: (roomId: string) => readonly string[];
	/** Who people are now, by userId: a drafter's name. Absent: nobody is named. */
	people?: Pick<People, 'resolve'>;
	/** The instant a drafted deck's day is read against (`draftDay`). Default: now. */
	now?: () => number;
}

/** The most pods one `GET /drafts` names: a page of stats rows. */
export const DRAFTS_MAX = 50;

/**
 * The day a drafted deck's name carries, as the stats draw a day (`@wolffm/game-stats-ui`'s
 * `formatDay`): "Nov 29", with the year when it is not `now`'s.
 */
export function draftDay(at: number, now: number): string {
	const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
	return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(at);
}

/** What a drafted deck nobody renamed is called: "Evan Nov 29 Bloomburrow", "… #2" for the drafter's second that day; no drafter, the pod's own part. */
export function draftedDeckName(parts: { drafter: string | null; startedAt: number; from: string; nth: number }, now: number): string {
	const name = [parts.drafter, draftDay(parts.startedAt, now), parts.from].filter((part) => part !== null).join(' ');
	return parts.nth > 1 ? `${name} #${parts.nth}` : name;
}

/** The calendar day an instant falls on, here: two drafts the same day share it. */
const dayOf = (at: number): string => {
	const d = new Date(at);
	return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** Which of a drafter's decks drafted on `room`'s day it is, in draft order: 1 for the first. `theirs` is every pod they drafted. */
export function nthOfDay(room: Pick<DraftRoom, 'roomId' | 'createdAt'>, theirs: readonly Pick<DraftRoom, 'roomId' | 'createdAt'>[]): number {
	const day = dayOf(room.createdAt);
	const earlier = theirs.filter((o) => dayOf(o.createdAt) === day && (o.createdAt < room.createdAt || (o.createdAt === room.createdAt && o.roomId < room.roomId)));
	return earlier.length + 1;
}

/** Whether `participant` drafted a deck in this pod: it is finished and they hold a seat in it. */
function draftedIn(room: DraftRoom, participant: string): boolean {
	return room.app.state !== null && stateOf(room).status === 'complete' && viewForParticipant(room, participant).viewer.kind === 'seat';
}

/** Every pod `participant` drafted a deck in, by the rooms' index (deleted decks too: a delete renumbers nothing). */
function draftedBy(draftRooms: DraftRooms, participant: string): DraftRoom[] {
	return draftRooms.naming(new Set([participant])).flatMap((podId) => {
		const room = draftRooms.find(podId);
		return room !== undefined && draftedIn(room, participant) ? [room] : [];
	});
}

/** What a deck's place and name in the Library are read from, beyond the pod: the caller's document, the tournaments' ends, their name now and every pod they drafted. */
interface LibraryFacts {
	doc: MagicUserDoc | null;
	ends: readonly { id: string; endedAt: number }[];
	drafter: string | null;
	theirs: readonly DraftRoom[];
}

const NO_FACTS: LibraryFacts = { doc: null, ends: [], drafter: null, theirs: [] };

/** When this pod's tournament ended, or null: its own `endedAt`, else its tournament record's, the first to end after its deal. */
function concludedAtOf(podId: string, createdAt: number, pod: { endedAt?: number } | null | undefined, ends: LibraryFacts['ends']): number | null {
	if (pod?.endedAt !== undefined) return pod.endedAt;
	const mine = ends.filter((t) => t.id.startsWith(`${podId}-`) && t.endedAt >= createdAt).sort((a, b) => a.endedAt - b.endedAt);
	return mine[0]?.endedAt ?? null;
}

/** What a pod dealt, round by round: its draft record's, else its room's plan, else its own sources (`history/`'s `roundsOf`). */
function dealtOf(room: DraftRoom, deps: DecksDeps, draftRooms: DraftRooms): readonly DraftSource[] {
	const record = deps.record?.(room.roomId, room.createdAt);
	if (record !== undefined) return record.rounds;
	const plan = deps.room(podOfDraftId(room.roomId).roomId)?.game?.pod?.plan ?? null;
	return roundsOf(stateOf(room), plan, (src) => draftRooms.nameOf(src));
}

/** What a pod drafted, by name: its set's or its cube's, or each of a mix's in round order ("Bloomburrow", "Alara Reborn / Shards of Alara"). */
function fromOf(room: DraftRoom, deps: DecksDeps, draftRooms: DraftRooms, rounds = dealtOf(room, deps, draftRooms)): string {
	return [...new Set(rounds.map((r) => (r.kind === 'cube' ? r.name : draftRooms.nameOf({ kind: 'set', code: r.code, style: r.style }))))].join(' / ');
}

/** The caller's deck in this pod, or null: no seat, the draft is not finished, or they deleted it. */
function deckIn(room: DraftRoom, caller: string, deps: DecksDeps, draftRooms: DraftRooms, facts: LibraryFacts = NO_FACTS): MyDeck | null {
	if (!draftedIn(room, caller)) return null;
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
		name: meta?.name ?? draftedDeckName({ drafter: facts.drafter, startedAt: room.createdAt, from: fromOf(room, deps, draftRooms), nth: nthOfDay(room, facts.theirs) }, deps.now?.() ?? Date.now()),
		cube,
		createdAt: room.createdAt,
		pool: view.viewer.pool,
		deck: builtDeckOf(room, caller),
		concluded,
		...(coverArtId === null ? {} : { coverArtId }),
		touched: meta?.name !== undefined || facts.doc?.favourites[deckId] !== undefined || playedOutside,
		concludedAt,
	};
}

export function attachDecks(api: Router, deps: DecksDeps): void {
	const log = deps.log ?? jsonLogger('cardtable-decks');
	const decks = express.Router();
	decks.use(express.json({ limit: '4kb' }));

	/** Each of `userIds`' display name now; one the lookup has no name for is absent. */
	const namesOf = async (userIds: readonly string[]): Promise<Map<string, string>> => {
		const found = userIds.length === 0 || deps.people === undefined ? new Map() : await deps.people.resolve(userIds, { within: SCREEN_WAIT_MS });
		return new Map([...found].flatMap(([userId, person]) => (person?.name == null ? [] : [[userId, person.name] as const])));
	};

	/**
	 * The caller's document, the tournaments' ends, their name now and every pod they drafted. A store
	 * that cannot answer costs the Library its order, never the list: logged, and read as nothing. A
	 * name the lookup cannot give is the one the edge sent.
	 */
	const factsFor = async (req: Request, draftRooms: DraftRooms): Promise<LibraryFacts> => {
		const userId = accountIdOf(req);
		const [doc, ends, names] = await Promise.all([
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
			namesOf(userId === null ? [] : [userId]),
		]);
		const drafter = (userId === null ? undefined : names.get(userId)) ?? userNameOf(req);
		return { doc, ends, drafter, theirs: draftedBy(draftRooms, httpCaller(req)) };
	};

	decks.get('/', (req: Request, res: Response) => {
		const draftRooms = deps.draftRooms;
		if (draftRooms === null) {
			res.json({ decks: [] });
			return;
		}
		const caller = httpCaller(req);
		void factsFor(req, draftRooms).then((facts) => {
			// Only the drafts that name the caller (the rooms' index), never every draft.
			const mine = facts.theirs.flatMap((room) => deckIn(room, caller, deps, draftRooms, facts) ?? []).sort((a, b) => b.createdAt - a.createdAt);
			res.json({ decks: mine });
		});
	});

	/** Any caller's: each pod's drafted decks by their drafters' names now, the pod's own part of the name, and what it drafted. */
	decks.get('/drafts', (req: Request, res: Response) => {
		const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : null;
		if (ids === null || ids.length > DRAFTS_MAX || !ids.every((id) => ROOM_ID_RE.test(id))) return refuse(res, 400, `ids is up to ${DRAFTS_MAX} comma-separated room ids`);
		const draftRooms = deps.draftRooms;
		const now = deps.now?.() ?? Date.now();
		// Each pod's drafters, as userIds: its record's seats and its room's members, kept when that account sat and drafted here.
		const pods = [...new Set(ids)].flatMap((podId) => {
			const room = draftRooms?.find(podId);
			if (draftRooms === null || room === undefined || room.app.state === null || stateOf(room).status !== 'complete') return [];
			const record = deps.record?.(podId, room.createdAt);
			const candidates = new Set([...(record?.seats ?? []).flatMap((seat) => seat.userId ?? []), ...(deps.usersOf?.(podOfDraftId(podId).roomId) ?? [])]);
			const drafters = [...candidates].filter((userId) => draftedIn(room, fkOf(userId)));
			const rounds = dealtOf(room, deps, draftRooms);
			return [{ podId, room, drafters, rounds, from: fromOf(room, deps, draftRooms, rounds) }];
		});
		void namesOf([...new Set(pods.flatMap((p) => p.drafters))]).then((names) => {
			// Every pod a drafter drafted, read once per ask however many of theirs it names.
			const theirs = new Map<string, readonly DraftRoom[]>();
			const podsOf = (participant: string): readonly DraftRoom[] => theirs.get(participant) ?? theirs.set(participant, draftedBy(draftRooms!, participant)).get(participant)!;
			const drafts: DraftedDecksResponse['drafts'] = {};
			for (const { podId, room, drafters, rounds, from } of pods) {
				const decks: Record<string, string> = {};
				for (const userId of drafters) {
					const drafter = names.get(userId);
					if (drafter === undefined) continue;
					const participant = fkOf(userId);
					// Two drafters of one pod who share a name now share one entry: the last one read.
					decks[drafter] = room.app.deckMeta[participant]?.name ?? draftedDeckName({ drafter, startedAt: room.createdAt, from, nth: nthOfDay(room, podsOf(participant)) }, now);
				}
				drafts[podId] = { name: draftedDeckName({ drafter: null, startedAt: room.createdAt, from, nth: 1 }, now), format: formatOf(rounds), decks };
			}
			res.json({ drafts });
		});
	});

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
		if (!body.success) return refuse(res, 400, 'body is { name }, 1 to 60 characters');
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
