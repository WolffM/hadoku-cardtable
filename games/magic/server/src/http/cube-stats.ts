/**
 * The stats page's Cubes tab (`@hadoku/magic-ui/stats/CubeStats.tsx`):
 *
 * - `GET /api/stats/cubes`: every cube a person has drafted (`CubeStatsEntry[]`), most drafted first.
 * - `GET /api/stats/cubes/:id[?bots=0]`: that cube's card statistics (`CubeStats`), counting
 *   games with Forge's AI in them unless `bots=0` (`stats/cube-stats.ts`).
 *
 * Every member may read any cube's: they are counts over games and drafts, no one's hidden
 * information. Both are folded from the in-memory records on each read; a cube's few hundred
 * cards over a few hundred games is a millisecond.
 */

import type { Request, Response, Router } from 'express';
import { httpCaller } from '@hadoku/game-server/http/request';
import type { CubeStats, CubeStatsEntry, DraftCard } from '@hadoku/shared';

import type { DraftRecord } from '../history/drafts.js';
import type { MatchCardRecord } from '../history/matches.js';
import { cubeStats, draftsOf, gamesOf } from '../stats/cube-stats.js';

export interface CubeStatsDeps {
	drafts: { readonly records: readonly DraftRecord[] };
	matches: { readonly records: readonly MatchCardRecord[] };
	cubes: {
		list(): readonly { id: string; name: string; artId: string | null; importedBy: string | null }[];
		cards(id: string): readonly DraftCard[] | null;
	};
}

/** Every cube id the draft record names, with the name it was last drafted under. */
function draftedCubes(drafts: readonly DraftRecord[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const r of drafts) for (const src of r.rounds) if (src.kind === 'cube') out.set(src.cubeId, src.name);
	return out;
}

export function attachCubeStats(api: Router, deps: CubeStatsDeps): void {
	api.get('/stats/cubes', (req: Request, res: Response) => {
		const caller = httpCaller(req);
		const known = new Map(deps.cubes.list().map((c) => [c.id, c]));
		const drafts = deps.drafts.records;
		const list: CubeStatsEntry[] = [];
		for (const [cubeId, draftedAs] of draftedCubes(drafts)) {
			const people = draftsOf(drafts, cubeId).length;
			if (people === 0) continue;
			const cube = known.get(cubeId);
			list.push({
				cubeId,
				name: cube?.name ?? draftedAs,
				artId: cube?.artId ?? null,
				drafts: people,
				games: gamesOf(deps.matches.records, cubeId, true).length,
				mine: cube !== undefined && cube.importedBy !== null && cube.importedBy === caller,
			});
		}
		list.sort((a, b) => b.drafts - a.drafts || b.games - a.games || a.name.localeCompare(b.name));
		res.json(list);
	});

	api.get('/stats/cubes/:id', (req: Request, res: Response) => {
		const cubeId = String(req.params.id);
		const cube = deps.cubes.list().find((c) => c.id === cubeId);
		const draftedAs = draftedCubes(deps.drafts.records).get(cubeId);
		if (cube === undefined && draftedAs === undefined) {
			res.status(404).json({ error: 'no such cube' });
			return;
		}
		const stats: CubeStats = cubeStats({
			cubeId,
			name: cube?.name ?? draftedAs ?? cubeId,
			cards: deps.cubes.cards(cubeId),
			drafts: deps.drafts.records,
			matches: deps.matches.records,
			bots: req.query.bots !== '0',
		});
		res.json(stats);
	});
}
