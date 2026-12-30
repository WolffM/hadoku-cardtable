/**
 * The draft record: one line per finished or abandoned draft, `<stateDir>/history/drafts.jsonl`
 * (wave 127, the operator: *"we need better data for when games and drafts are completed"*).
 * Before it, nothing kept a finished draft: `podDraftDone` only dealt the room's round 1.
 *
 * A record names what each pack round was drafted from (`rounds`), who sat where and how many
 * cards each seat took, and when the draft was dealt and ended. It is written from the room's
 * own plan, or the draft's `roundSources`, never guessed from the cards: a cube's cards carry
 * whatever printing the list named, so their set codes say nothing about the source.
 *
 * ## The file
 *
 * Append-only, one record a line (`jsonl.ts` keeps it): read when the store opens, into the counts
 * (`countBySource`) and the set of drafts already recorded.
 *
 * Until the history programme's room history lands, this file is the record. Then it becomes a
 * room-history event, and this file is migrated and retired.
 */

import { z } from 'zod';

import type { DraftState } from '@hadoku/draft';
import type { DraftCard, PoolSource } from '@hadoku/shared';
import { createJsonlStore } from './jsonl.js';

export const DRAFT_RECORDS_FILE = 'drafts.jsonl';

const DraftSourceSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('cube'), cubeId: z.string().min(1), name: z.string(), origin: z.enum(['shortlist', 'cubecobra', 'list']) }),
	z.strictObject({ kind: z.literal('set'), code: z.string().min(1), style: z.enum(['realistic', 'set-cube']) }),
]);
export type DraftSource = z.infer<typeof DraftSourceSchema>;

const DraftPickSchema = z.strictObject({
	name: z.string().min(1),
	oracleId: z.string().optional(),
	/** 1-based pack number. */
	round: z.number().int().positive(),
	/** 1-based, within the round. */
	pick: z.number().int().positive(),
	/** How many cards the pack held when it was picked, the picked card among them. */
	packLeft: z.number().int().positive(),
});
export type DraftPick = z.infer<typeof DraftPickSchema>;

const DraftSeatSchema = z.strictObject({
	kind: z.enum(['user', 'bot']),
	userId: z.string().nullable(),
	displayName: z.string(),
	picks: z.number().int().nonnegative(),
	/**
	 * A person's picks, in the order they made them, for the cube's card statistics. Never kept
	 * for a bot (the operator, 2026-12-30: no draft stats by bots). `exact` when read off the
	 * engine's pick log; false when rebuilt from the pool's order, which a card's draft action
	 * (a swap, a pick that took two) can have moved. Absent on a record kept before it existed.
	 */
	taken: z.strictObject({ exact: z.boolean(), cards: z.array(DraftPickSchema) }).optional(),
});
export type DraftSeat = z.infer<typeof DraftSeatSchema>;

export const DraftRecordSchema = z.strictObject({
	v: z.literal(1),
	draftId: z.string().min(1),
	roomId: z.string().min(1),
	pod: z.number().int().nonnegative().nullable(),
	eventId: z.string().nullable(),
	/** One per pack round; a Cube or Set room repeats one source three times. */
	rounds: z.array(DraftSourceSchema),
	seats: z.array(DraftSeatSchema),
	startedAt: z.number(),
	endedAt: z.number(),
	durationMs: z.number(),
	outcome: z.enum(['complete', 'abandoned']),
	backfilled: z.literal(true).optional(),
});
export type DraftRecord = z.infer<typeof DraftRecordSchema>;

export interface SourceCount {
	drafts: number;
}

export interface DraftRecordStore {
	append(r: DraftRecord): Promise<void>;
	/** Every record on disk, in file order. */
	readonly records: readonly DraftRecord[];
	/** `cube:<id>` | `set:<code>` → drafts COMPLETED from it (a round counts its source once per draft). */
	countBySource(): ReadonlyMap<string, SourceCount>;
	/** Every seat naming one of `userIds` loses it, and its name becomes the room's word for an unnamed member. Answers the seats changed. */
	anonymise(userIds: ReadonlySet<string>): Promise<number>;
	/** An account merge: every seat naming a key of `renames` names its value instead. Answers the seats changed. */
	move(renames: ReadonlyMap<string, string>): Promise<number>;
	/** A record for this draft is already kept: for `startedAt`'s deal of it, or for any deal when `startedAt` is absent. */
	has(draftId: string, startedAt?: number): boolean;
	/** The pack rounds the tournament `eventId` dealt (every pod of it dealt the same), or null when no draft of it is kept. */
	roundsOf(eventId: string): readonly DraftSource[] | null;
	/** The record of the draft `draftId` dealt at `startedAt`, or undefined when none is kept. */
	recordOf(draftId: string, startedAt: number): DraftRecord | undefined;
}

/** The key `countBySource` counts a source under: a set's two styles are one set. */
export function sourceKeyOf(source: DraftSource): string {
	return source.kind === 'cube' ? `cube:${source.cubeId}` : `set:${source.code}`;
}

/** Where a cube came from, read off its id (`CubeSummarySchema.id`: a shortlist file stem, `cc-<id>` or `list-<random>`). */
export function cubeOrigin(cubeId: string): 'shortlist' | 'cubecobra' | 'list' {
	if (cubeId.startsWith('cc-')) return 'cubecobra';
	if (cubeId.startsWith('list-')) return 'list';
	return 'shortlist';
}

/** A plan's round, as the record keeps it: a cube with its name as the server knows it now, a set by code and style. */
export function draftSourceOf(src: PoolSource, nameOf: (src: PoolSource) => string): DraftSource {
	if (src.kind === 'set') return { kind: 'set', code: src.code, style: src.style };
	return { kind: 'cube', cubeId: src.cubeId, name: nameOf(src), origin: cubeOrigin(src.cubeId) };
}

/**
 * A draft's `roundSources` key (`@hadoku/draft`'s `sourceKey`: `cube:<id>` or `set:<code>:<style>`)
 * as the plan's source it was dealt from. Null for anything else, and for a realistic round, which
 * the deal keys as null.
 */
export function poolSourceOfKey(key: string | null): PoolSource | null {
	if (key === null) return null;
	if (key.startsWith('cube:') && key.length > 'cube:'.length) return { kind: 'cube', cubeId: key.slice('cube:'.length) };
	const set = /^set:(.+):(realistic|set-cube)$/.exec(key);
	return set === null ? null : { kind: 'set', code: set[1]!, style: set[2] as 'realistic' | 'set-cube' };
}

/** A dealt card's round, off its id (`#<round>:<seat>:<i>`, 0-based round), or null for an id that names none. */
function dealtRoundOf(cardId: string): number | null {
	const at = /#(\d+):\d+:\d+$/.exec(cardId);
	return at === null ? null : Number(at[1]);
}

const pickOf = (card: DraftCard, at: { round: number; pick: number; packLeft: number }): DraftPick => ({
	name: card.name,
	...(card.oracleId === undefined ? {} : { oracleId: card.oracleId }),
	...at,
});

/**
 * Seat `seat`'s picks: off the engine's pick log when it holds the whole draft (it starts at
 * round 1's pick 1), else rebuilt from the pool's order — each card's round off its dealt id,
 * its pick its place among that round's cards, its pack that round's size less the picks before.
 */
export function takenOf(state: DraftState, seat: number): NonNullable<DraftSeat['taken']> {
	const log = state.pickLog?.[seat] ?? [];
	if (log.length > 0 && log[0]!.round === 1 && log[0]!.pick === 1) {
		const byId = new Map<string, DraftCard>();
		for (const pool of [...state.pools, ...state.burned]) for (const c of pool) byId.set(c.cardId, c);
		const cards: DraftPick[] = [];
		for (const e of log) {
			const card = byId.get(e.cardId);
			if (card !== undefined) cards.push(pickOf(card, { round: e.round, pick: e.pick, packLeft: e.packLeft }));
		}
		return { exact: true, cards };
	}
	const pool = state.pools[seat] ?? [];
	const perRound = new Map<number, number>();
	const size = (round: number): number => state.roundSizes?.[round] ?? state.packSize;
	let position = 0;
	const cards = pool.map((card) => {
		const round = dealtRoundOf(card.cardId) ?? Math.min(state.packCount - 1, Math.floor(position / state.packSize));
		position++;
		const pick = (perRound.get(round) ?? 0) + 1;
		perRound.set(round, pick);
		return pickOf(card, { round: round + 1, pick, packLeft: Math.max(1, size(round) - (pick - 1)) });
	});
	return { exact: false, cards };
}

/** Each seat of a draft as the record keeps it: bot or person, their userId when `userIdOf` knows it, their name, the cards they took (a person's picks, never a bot's). */
export function draftSeatsOf(state: DraftState, userIdOf: (participantId: string) => string | null): DraftSeat[] {
	const byReservation = new Map(Object.entries(state.table.reservations).map(([seat, r]) => [Number(seat), r.participantId]));
	const byRemembered = new Map(Object.entries(state.table.remembered).map(([pid, seat]) => [seat, pid]));
	const seats: DraftSeat[] = [];
	for (let seat = 0; seat < state.seatCount; seat++) {
		const occupant = state.table.seats[seat]?.occupant ?? null;
		const picks = state.pools[seat]?.length ?? 0;
		const displayName = state.displayNames[seat] ?? `Seat ${seat + 1}`;
		if (occupant?.kind === 'bot') {
			seats.push({ kind: 'bot', userId: null, displayName, picks });
			continue;
		}
		// A person who stepped away keeps their seat by reservation, then by the table's memory of it.
		const participantId = occupant?.participantId ?? byReservation.get(seat) ?? byRemembered.get(seat) ?? null;
		seats.push({ kind: 'user', userId: participantId === null ? null : userIdOf(participantId), displayName, picks, taken: takenOf(state, seat) });
	}
	return seats;
}

export interface DraftRecordInput {
	state: DraftState;
	roomId: string;
	pod: number | null;
	eventId: string | null;
	rounds: DraftSource[];
	userIdOf: (participantId: string) => string | null;
	startedAt: number;
	endedAt: number;
	outcome: DraftRecord['outcome'];
}

export function draftRecordOf(input: DraftRecordInput): DraftRecord {
	return {
		v: 1,
		draftId: input.state.draftId,
		roomId: input.roomId,
		pod: input.pod,
		eventId: input.eventId,
		rounds: input.rounds,
		seats: draftSeatsOf(input.state, input.userIdOf),
		startedAt: input.startedAt,
		endedAt: input.endedAt,
		durationMs: input.endedAt - input.startedAt,
		outcome: input.outcome,
	};
}

type Log = (entry: Record<string, unknown>) => void;

const dealKey = (draftId: string, startedAt: number): string => `${draftId}\0${startedAt}`;

/**
 * The store over `<dir>/drafts.jsonl` (`jsonl.ts`). Opening it reads the file once, synchronously,
 * so the counts are there before anyone asks.
 */
export function createDraftRecordStore(dir: string, log: Log): DraftRecordStore {
	const deals = new Set<string>();
	const drafts = new Set<string>();
	/** Appends asked for and not yet written: `has` answers for them already, so a draft reported twice is kept once. */
	const pending = new Set<string>();
	let counts: Map<string, SourceCount> | null = null;
	const known = (r: DraftRecord): void => {
		deals.add(dealKey(r.draftId, r.startedAt));
		drafts.add(r.draftId);
		counts = null;
	};
	const file = createJsonlStore<DraftRecord, DraftSeat>({
		dir,
		file: DRAFT_RECORDS_FILE,
		what: 'draft',
		schema: DraftRecordSchema,
		seatsOf: (r) => r.seats,
		log,
		loaded(records) {
			deals.clear();
			drafts.clear();
			for (const r of records) known(r);
			counts = null;
		},
		added: known,
	});

	const tally = (): Map<string, SourceCount> => {
		const out = new Map<string, SourceCount>();
		for (const r of file.records) {
			if (r.outcome !== 'complete') continue;
			for (const key of new Set(r.rounds.map(sourceKeyOf))) out.set(key, { drafts: (out.get(key)?.drafts ?? 0) + 1 });
		}
		return out;
	};

	return {
		append(r) {
			const key = dealKey(r.draftId, r.startedAt);
			pending.add(key);
			return file.append(r).finally(() => pending.delete(key));
		},
		get records() {
			return file.records;
		},
		countBySource() {
			counts ??= tally();
			return counts;
		},
		anonymise: (userIds) => file.anonymise(userIds),
		move: (renames) => file.move(renames),
		roundsOf(eventId) {
			return file.records.find((r) => r.eventId === eventId)?.rounds ?? null;
		},
		recordOf(draftId, startedAt) {
			return file.records.find((r) => r.draftId === draftId && r.startedAt === startedAt);
		},
		has(draftId, startedAt) {
			if (startedAt !== undefined) return deals.has(dealKey(draftId, startedAt)) || pending.has(dealKey(draftId, startedAt));
			return drafts.has(draftId) || [...pending].some((key) => key.startsWith(`${draftId}\0`));
		},
	};
}
