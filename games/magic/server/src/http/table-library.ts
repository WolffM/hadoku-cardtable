/** The table router's catalog: the frozen pools, the deck library, a pool's legal decks, and a deck's verdict (`routes.ts` lists the routes). */
import type { Request, Response, Router } from 'express';
import { FREE_PICK, ROOM_KIND_LABELS, type TableDeckRow, type TableFormatRow } from '@hadoku/shared';
import { refuse } from '@hadoku/game-server/http/room-core';
import { prepareJson, sendPrepared, type PreparedJson } from '@hadoku/game-server/http/prepared';
import { checkSeat, legalLibraryDecks, parseSeatRequest, publicVerdict } from './gate.js';
import { deckLines } from './library.js';
import type { TablesContext } from './table-state.js';

export function attachTableLibrary(tables: Router, { library, context, draftRulesOf }: Pick<TablesContext, 'library' | 'context' | 'draftRulesOf'>): void {
	tables.get('/formats', (_req: Request, res: Response) => {
		res.json({
			formats: [
				// Free pick (`FREE_PICK`): a pool row so every browser can name it, with
				// no sets and no cards of its own — the whole library is its list.
				{
					id: FREE_PICK,
					name: ROOM_KIND_LABELS.free,
					effective: '',
					sets: [],
					banned: [],
					cardCount: 0,
					source: 'free',
					family: 'standard',
				},
				...library.formats.map((f) => ({
					id: f.id,
					name: f.fixture.name,
					effective: f.fixture.effective,
					sets: [...f.fixture.sets],
					banned: [...f.fixture.banned],
					cardCount: f.fixture.cards.length,
					source: f.fixture.source,
					// The era's ruleset family: the UI groups its tabs on
					// THIS, never on a parsed name.
					family: f.family,
				})),
			],
		} satisfies { formats: TableFormatRow[] });
	});

	// The deck library is read once at boot and never changes, so its answer is serialized once too:
	// 1,459 decks with every main and sideboard line cost 12-15 ms of the event loop live matches
	// share, on every request, and Express hashed the whole body again for its ETag.
	let decksAnswer: PreparedJson | null = null;
	tables.get('/decks', (_req: Request, res: Response) => {
		decksAnswer ??= prepareJson(
			{
				decks: library.decks.map((d) => ({
					id: d.id,
					collection: d.collection,
					era: d.era,
					name: d.deck.name,
					// The name's two halves as the library records them, so a screen
					// never splits a label to find who played the deck.
					archetype: d.deck.archetype,
					pilot: d.deck.pilot,
					format: d.deck.format,
					date: d.deck.date,
					provenance: d.deck.provenance,
					citation: d.deck.citation,
					...deckLines(d),
				})),
			} satisfies { decks: TableDeckRow[] },
			'decks',
		);
		sendPrepared(res, decksAnswer);
	});

	// The library and the frozen pools are fixed for the life of the process,
	// so an era's answer is computed once and served from here after that.
	const legalByFormat = new Map<string, string[]>();
	tables.get('/legal/:format', (req: Request, res: Response) => {
		const format = String(req.params.format);
		let ids = legalByFormat.get(format);
		if (ids === undefined) {
			const swept = legalLibraryDecks(format, context(req));
			if ('error' in swept) return refuse(res, 400, swept.error);
			ids = swept.ids;
			legalByFormat.set(format, ids);
		}
		res.json({ format, legal: ids });
	});

	tables.post('/check', (req: Request, res: Response) => {
		const parsed = parseSeatRequest(req.body, 'body');
		if (!parsed.ok) return refuse(res, 400, parsed.error);
		// A drafted deck the request names no rules for is checked by its pod's room ruleset, as its table will check it.
		const { rules } = parsed.value;
		const seat = rules.kind === 'draft' && rules.deck === undefined ? { ...parsed.value, rules: draftRulesOf(rules.draftId) } : parsed.value;
		const verdict = checkSeat(seat, context(req));
		if ('error' in verdict) return refuse(res, 400, verdict.error);
		res.json(publicVerdict(verdict));
	});
}
