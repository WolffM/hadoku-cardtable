/**
 * `/api/drafts` — a drafter's own pool, and the build they have saved against it.
 *
 * Mounted on the `api` router the same way `/api/rooms`/`/api/sounds` are —
 * after `requireMinTier`, so every caller here is already at the floor, member tier (see
 * `index.ts`'s header).
 *
 *   GET /api/drafts/:podId/mine   → 200 { pool, deck } | 404 — no seat in that pod
 *   GET /api/drafts/:podId/seats/:seat/deck → 200 { pool, deck } | 403 — not watching | 404
 *   PUT /api/drafts/:podId/deck   { dck } → 200 { deck } | 400 { issues } | 404
 *
 * ## Saving is not playing
 *
 * The PUT stores any build made of the caller's own pool plus basics, finished
 * or not: the builder autosaves every move, and a build on its way to forty is
 * work a reload must not lose. So it refuses what can never become a legal
 * deck — a card the caller did not draft, a malformed `.dck` — and nothing
 * else. Deck size is not a save condition. The table is where a build is
 * judged as a deck: `checkSeat` at `POST …/rooms/:id/ready` and at a start
 * refuses one under forty, whatever this route stored.
 *
 * Both routes resolve the caller the same way `http/routes.ts`'s
 * `draftPoolForMember` does: `identityFromHeaders`, never a body field — a
 * drafted pool is the caller's own hidden information, so there is no way to
 * ask for somebody else's by naming them. The one exception is a watcher: someone connected to the pod
 * with no seat in it already sees any seat's pack and picks (`viewForClient`), so `…/seats/:seat/deck`
 * answers them that seat's pool and saved build. A drafter is never answered another seat's.
 *
 * ## Why a seat check happens twice on the PUT path
 *
 * Once here (`viewForParticipant`, for the 404) and once inside `checkSeat`
 * (via `routes.ts`'s `draftPoolForMember`, the lookup every table route uses,
 * for the pool itself). Both read the same `viewForParticipant`, so they can
 * never disagree about WHETHER the caller has a seat — only the second one also
 * returns the pool's cards, which the first one does not need.
 *
 * ## `checkSeat` needs a `GateContext`, and this route has no library
 *
 * `GateContext.library` is read only by the `library` deck-ref arm and the
 * `standard` rules arm (`gate.ts`'s `checkSeat`) — neither of which a draft
 * save ever takes, since the body is always `{ dck }` against `{ kind: 'draft'
 * }`. `EMPTY_LIBRARY` below is never read on this path; it exists only because
 * the type is not optional.
 */

import express, { type Request, type Response, type Router } from 'express';
import { SaveDraftDeckBodySchema } from '@hadoku/shared';

import { builtDeckOf, saveBuiltDeck, seatDeckOf, viewForParticipant, watchesDraft, type DraftRooms } from '../room/draftRooms.js';
import { checkSeat, type GateContext, type WireIssue } from './gate.js';
import type { TablesLibrary } from './library.js';
import { bodyErrors, httpCaller } from '@hadoku/game-server/http/request';
import { draftPoolForMember } from './routes.js';
import { jsonLogger } from '@hadoku/service-kernel/log';

export interface DraftsDeps {
	/** Null when the server has no draft rooms (no cube pool loaded). */
	draftRooms: DraftRooms | null;
	log?: (entry: Record<string, unknown>) => void;
}

/** Never read on this path — see this module's header. */
const EMPTY_LIBRARY: TablesLibrary = {
	formats: [],
	decks: [],
	faults: [],
	format: () => undefined,
	deck: () => undefined,
};

/** What a table refuses and a save does not: an unfinished build is still a build. */
const UNFINISHED: ReadonlySet<WireIssue['kind']> = new Set(['under-minimum-size']);

function noSuchPod(res: Response, podId: string): void {
	res.status(404).json({ error: `no draft ${JSON.stringify(podId)} on this server` });
}

function noSeat(res: Response, podId: string): void {
	res.status(404).json({ error: `you have no seat in draft ${JSON.stringify(podId)}` });
}

/** `{ dck: string }`, and nothing else. The PUT body is never `{ library }` — this route has no catalogue to look one up in. */
export function attachDrafts(api: Router, deps: DraftsDeps): void {
	const log = deps.log ?? jsonLogger('cardtable-drafts');

	const drafts = express.Router();
	// A tighter limit than the `api` router's own 1mb: `.dck` text is checked
	// against MAX_DCK_BYTES by the body's schema, so nothing legitimate needs more.
	drafts.use(express.json({ limit: '256kb' }));

	drafts.get('/:podId/mine', (req: Request, res: Response) => {
		const draftRooms = deps.draftRooms;
		const podId = String(req.params.podId);
		if (draftRooms === null) return noSuchPod(res, podId);
		const caller = httpCaller(req);
		// A room of several pods: the caller's own pod's draft (`DraftRooms.findFor`).
		const room = draftRooms.findFor(podId, caller);
		if (room === undefined) return noSuchPod(res, podId);

		const view = viewForParticipant(room, caller);
		if (view.viewer.kind !== 'seat') return noSeat(res, podId);

		res.json({ pool: view.viewer.pool, deck: builtDeckOf(room, caller) });
	});

	drafts.get('/:podId/seats/:seat/deck', (req: Request, res: Response) => {
		const draftRooms = deps.draftRooms;
		const podId = String(req.params.podId);
		if (draftRooms === null) return noSuchPod(res, podId);
		const caller = httpCaller(req);
		const room = draftRooms.findFor(podId, caller);
		if (room === undefined) return noSuchPod(res, podId);
		if (!watchesDraft(room, caller)) {
			res.status(403).json({ error: `you are not watching draft ${JSON.stringify(podId)}` });
			return;
		}
		const raw = String(req.params.seat);
		const seat = /^\d+$/.test(raw) ? seatDeckOf(room, Number(raw)) : null;
		if (seat === null) {
			res.status(404).json({ error: `no seat ${JSON.stringify(raw)} in draft ${JSON.stringify(podId)}` });
			return;
		}
		res.json(seat);
	});

	drafts.put('/:podId/deck', (req: Request, res: Response) => {
		const draftRooms = deps.draftRooms;
		const podId = String(req.params.podId);
		if (draftRooms === null) return noSuchPod(res, podId);
		const caller = httpCaller(req);
		// A room of several pods: the caller's own pod's draft (`DraftRooms.findFor`).
		const room = draftRooms.findFor(podId, caller);
		if (room === undefined) return noSuchPod(res, podId);

		const view = viewForParticipant(room, caller);
		if (view.viewer.kind !== 'seat') return noSeat(res, podId);

		const body = SaveDraftDeckBodySchema.safeParse(req.body);
		if (!body.success) {
			res.status(400).json({ issues: [body.error.issues[0]?.message ?? 'body is { dck }'] });
			return;
		}

		// The gate's own draft rule, minus what only a finished deck must meet
		// (this module's header): a save refuses a card from outside the pool
		// and a malformed file, never a build that is merely short.
		const ctx: GateContext = { library: EMPTY_LIBRARY, draftPool: draftPoolForMember(caller, draftRooms) };
		const verdict = checkSeat({ deck: { dck: body.data.dck }, rules: { kind: 'draft', draftId: podId } }, ctx);
		if ('error' in verdict) {
			res.status(400).json({ issues: [verdict.error] });
			return;
		}
		const refused = verdict.issues.filter((issue) => !UNFINISHED.has(issue.kind));
		if (refused.length > 0) {
			res.status(400).json({ issues: refused.map((issue) => issue.message) });
			return;
		}

		saveBuiltDeck(room, caller, verdict.text);
		log({ evt: 'deck-saved', podId, bytes: verdict.text.length });
		res.json({ deck: verdict.text });
	});

	api.use('/drafts', drafts);

	api.use('/drafts', bodyErrors((name) => log({ evt: 'drafts-error', name })));
}
