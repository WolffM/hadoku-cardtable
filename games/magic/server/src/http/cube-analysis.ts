/*
 * GET /api/cubecobra/analysis/:id[?fresh=1] → `CubeAnalysis` (`@hadoku/shared`)
 *
 *   A Cube Cobra cube's analysis, for the analysis page (`#/analysis/<id>`): its cards with Cube
 *   Cobra's numbers and this cube's own drafts' record, Cube Cobra's recommended cuts, archetypes
 *   and combos (`pools/cubecobra-analysis.ts`). `:id` is the cube's short id or id, or any of its
 *   page links (`parseCubeCobraLink`). Any cube on Cube Cobra, imported here or not: the page is
 *   how a cube is judged before it is imported, too.
 *
 *   Held fifteen minutes per cube; `fresh=1` asks Cube Cobra again (the page's Refresh, after an
 *   edit there). 404 when Cube Cobra has no such cube, 502 when it did not answer.
 *
 * Each ask can be five of Cube Cobra's, so it is limited per caller (`perCallerLimit`) like every
 * costly act. Member-gated like every `/api` route.
 */
import type { Request, Response, Router } from 'express';
import type { RateLimitConfig } from '@wolffm/rooms-server';
import { perCallerLimit } from '@hadoku/game-server/http/request';
import { refuse } from '@hadoku/game-server/http/room-core';
import { jsonLogger } from '@hadoku/service-kernel/log';

import { parseCubeCobraLink } from '../pools/cubecobra.js';
import { createAnalysisCache, type AnalysisCache } from '../pools/cubecobra-analysis.js';

export interface CubeAnalysisDeps {
	cache?: AnalysisCache;
	/** Overrides {@link ANALYSIS_RATE_LIMIT}; `null` is none (the e2e stacks). */
	rateLimit?: RateLimitConfig | null;
	log?: (entry: Record<string, unknown>) => void;
}

/** A dozen cubes opened in a row, then one a minute: someone trimming a cube, not a script walking Cube Cobra. */
export const ANALYSIS_RATE_LIMIT: RateLimitConfig = { capacity: 12, refillAmount: 1, refillIntervalMs: 60_000 };

const ID_MAX = 200;

export function attachCubeAnalysis(api: Router, deps: CubeAnalysisDeps = {}): void {
	const log = deps.log ?? jsonLogger('cardtable-cube-analysis');
	const cache = deps.cache ?? createAnalysisCache({ onPartFailed: (part, error) => log({ evt: 'cube-analysis-part-failed', part, error }) });
	const limit = perCallerLimit(deps.rateLimit === undefined ? ANALYSIS_RATE_LIMIT : deps.rateLimit, 'too many cube analyses; wait a little and try again', {
		act: 'cube-analysis',
		onRefused: () => log({ evt: 'cube-analysis-limited' }),
	});

	api.get('/cubecobra/analysis/:id', async (req: Request, res: Response) => {
		const raw = String(req.params.id ?? '');
		const parsed = raw.length > ID_MAX ? null : parseCubeCobraLink(raw);
		if (parsed === null || !parsed.ok) return refuse(res, 400, 'id is a Cube Cobra cube id or link');
		const fresh = req.query.fresh;
		if (fresh !== undefined && fresh !== '1') return refuse(res, 400, 'fresh is 1, or absent');
		if (!limit(req, res)) return;
		try {
			res.json(await cache.get(parsed.id, { fresh: fresh === '1' }));
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			log({ evt: 'cube-analysis-failed', id: parsed.id, error: message });
			if (/answered 404/.test(message)) return refuse(res, 404, `Cube Cobra has no cube ${JSON.stringify(parsed.id)}`);
			refuse(res, 502, `Cube Cobra did not answer: ${message}`);
		}
	});
}
