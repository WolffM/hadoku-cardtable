/**
 * `/api/pools/presets` — named custom draft plans, shared with the whole
 * group (`docs/planning/draft-pools-plan.md`'s Rulings 4/9, applied to a
 * preset the same way they apply to an imported cube: anyone saves and
 * anyone drafts from a preset, only the creator deletes — or a caller the edge
 * names `service` or above, who tidies the shared list (the operator, 2026-12-31)).
 *
 *   GET    /api/pools/presets      → 200 DraftPreset[] (newest first)
 *   POST   /api/pools/presets      { name, plan } → 201 DraftPreset | 400
 *   DELETE /api/pools/presets/:id  → 204 | 403 | 404
 *
 * `createPresetStore` is the in-memory index E's `index.ts` builds once at
 * boot (this wave's wiring commit, after this lane lands) and hands to
 * `attachPresetRoutes` — the wire contract is
 * `docs/planning/wave74-2026-10-21.md`'s "Wire contract" section.
 *
 * ## Persistence
 *
 * One file, `data/presets.json` (the brief's own words: "the same data dir
 * as `data/cubes`"), holding every preset — unlike `cubes.ts`'s one file per
 * imported cube, because a preset is a small named `DraftPlan`, not a
 * resolved card list. Written atomically (the kernel's `atomicWriteJson`)
 * so a crash mid-write never leaves a half-written file. The whole list is re-written on every change;
 * fine at the scale a friend group of named presets ever reaches.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express, { type Request, type Response, type Router } from 'express';

import { isAlchemySet } from '@hadoku/carddata';
import { DraftPresetSchema, SavePresetBodySchema, type DraftPlan, type DraftPreset } from '@hadoku/shared';
import { bodyErrors, httpCaller, HttpRefusal, sendRefusal } from '@hadoku/game-server/http/request';
import { refuse } from '@hadoku/game-server/http/room-core';
import { edgeTierOf, rankOf } from '@hadoku/service-kernel/auth';
import { jsonLogger } from '@hadoku/service-kernel/log';
import { atomicWriteJson } from '@hadoku/service-kernel/state';

export interface PresetStore {
	list(): DraftPreset[];
	create(name: string, plan: DraftPlan, by: string): Promise<DraftPreset>;
	/** Throws a {@link HttpRefusal}; never a silent no-op. `anyones` lets `by` delete a preset someone else made. */
	remove(id: string, by: string, opts?: { anyones?: boolean }): Promise<void>;
	/** Account erase: presets created by one of `ids` are credited to `to`. Answers how many, once saved. */
	anonymise(ids: ReadonlySet<string>, to: string): Promise<number>;
	/** Account merge: presets the merged-away account created are the kept account's (`renames`: old id → new). Answers how many, once saved. */
	merge(renames: ReadonlyMap<string, string>): Promise<number>;
}

const log = jsonLogger('cardtable-pools');

/** The raw edge tier from which a caller may delete anyone's preset: service, wife, admin. */
export const PRESET_TIDIER = 'service';

interface PresetsFile {
	presets?: unknown;
}

/** Re-validated against the real schema on every load — the D13-style control at the last point before a stored record is trusted. */
function isDraftPreset(value: unknown): value is DraftPreset {
	return DraftPresetSchema.safeParse(value).success;
}

/** Load `path`, or start empty on any fault (missing file, malformed JSON, a non-array `presets`) — same discipline as `cubes.ts`'s `loadShortlistFile`. */
function loadPresetsFile(path: string): DraftPreset[] {
	let text: string;
	try {
		text = readFileSync(path, 'utf8');
	} catch (err) {
		log({ evt: 'presets-load-failed', path, detail: (err as Error).message });
		return [];
	}
	let raw: PresetsFile;
	try {
		raw = JSON.parse(text) as PresetsFile;
	} catch (err) {
		log({ evt: 'presets-load-failed', path, detail: (err as Error).message });
		return [];
	}
	if (!Array.isArray(raw.presets)) {
		log({ evt: 'presets-load-failed', path, detail: 'expected { presets: [] }' });
		return [];
	}
	const presets: DraftPreset[] = [];
	let rejected = 0;
	for (const candidate of raw.presets) {
		if (isDraftPreset(candidate)) presets.push(candidate);
		else rejected++;
	}
	log({ evt: 'presets-loaded', path, presets: presets.length, rejected });
	return presets;
}

export interface CreatePresetStoreOpts {
	/** The full path to the one shared file, e.g. `join(CONFIG.dataDir, 'presets.json')`. */
	path: string;
}

/** A plan drafting an Alchemy set (the operator, 2026-11-01: no Alchemy in Cardtable). */
const draftsAlchemy = (plan: DraftPlan): boolean => plan.rounds.some((src) => src.kind === 'set' && isAlchemySet({ code: src.code }));

export function createPresetStore(opts: CreatePresetStoreOpts): PresetStore {
	const { path } = opts;
	const presets = loadPresetsFile(path);

	const persist = (): Promise<void> => atomicWriteJson(path, { presets });

	return {
		list(): DraftPreset[] {
			return presets.filter((p) => !draftsAlchemy(p.plan)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		},

		async create(name: string, plan: DraftPlan, by: string): Promise<DraftPreset> {
			if (draftsAlchemy(plan)) throw new Error('Alchemy sets are not in Cardtable');
			const preset: DraftPreset = {
				id: randomUUID(),
				name,
				plan,
				createdBy: by,
				createdAt: new Date().toISOString(),
			};
			presets.push(preset);
			await persist();
			return preset;
		},

		async remove(id: string, by: string, opts: { anyones?: boolean } = {}): Promise<void> {
			const index = presets.findIndex((p) => p.id === id);
			if (index === -1) throw new HttpRefusal(404, `no preset ${JSON.stringify(id)}`);
			const preset = presets[index];
			if (preset === undefined || (preset.createdBy !== by && opts.anyones !== true)) {
				throw new HttpRefusal(403, 'only the creator may delete this preset');
			}
			presets.splice(index, 1);
			await persist();
		},

		async anonymise(ids: ReadonlySet<string>, to: string): Promise<number> {
			const theirs = presets.filter((p) => ids.has(p.createdBy));
			for (const p of theirs) p.createdBy = to;
			if (theirs.length > 0) await persist();
			return theirs.length;
		},

		async merge(renames: ReadonlyMap<string, string>): Promise<number> {
			// A preset is the creator's own record: nothing in it can name the kept account too, so nothing conflicts.
			let moved = 0;
			for (const p of presets) {
				const to = renames.get(p.createdBy);
				if (to === undefined) continue;
				p.createdBy = to;
				moved++;
			}
			if (moved > 0) await persist();
			return moved;
		},
	};
}

export interface AttachPresetRoutesDeps {
	store: PresetStore;
	log?: (entry: Record<string, unknown>) => void;
}

/**
 * Mounted by E's `index.ts` on the `api` router, the way `cubes.ts`'s
 * `attachCubeRoutes` is — this is the function name the wave file's "Wire
 * contract" names for E's wiring commit.
 */
export function attachPresetRoutes(api: Router, deps: AttachPresetRoutesDeps): void {
	const { store } = deps;
	const warn = deps.log ?? log;
	const presets = express.Router();
	presets.use(express.json({ limit: '8kb' }));

	presets.get('/', (_req: Request, res: Response) => {
		res.json(store.list());
	});

	presets.post('/', (req: Request, res: Response) => {
		const parsed = SavePresetBodySchema.safeParse(req.body);
		if (!parsed.success) return refuse(res, 400, 'body is { name: 1-60 chars, plan: DraftPlan }');
		const caller = httpCaller(req);
		store
			.create(parsed.data.name, parsed.data.plan, caller)
			.then((preset) => res.status(201).json(preset))
			.catch((err: unknown) => {
				warn({ evt: 'preset-create-failed', detail: (err as Error).message });
				res.status(400).json({ error: (err as Error).message });
			});
	});

	presets.delete('/:id', (req: Request, res: Response) => {
		const id = String(req.params.id);
		const caller = httpCaller(req);
		const tier = edgeTierOf(req);
		const anyones = rankOf(tier) >= rankOf(PRESET_TIDIER);
		store
			.remove(id, caller, { anyones })
			.then(() => {
				if (anyones) warn({ evt: 'preset-deleted', id, by: caller, tier });
				res.status(204).end();
			})
			.catch((err: unknown) => {
				if (sendRefusal(res, err)) return;
				warn({ evt: 'preset-delete-failed', id, detail: (err as Error).message });
				res.status(400).json({ error: (err as Error).message });
			});
	});

	api.use('/pools/presets', presets);
	api.use('/pools/presets', bodyErrors());
}
