/*
 * A pod's rounds, on the wire — `RoomView.pod` (wave 72 §P,
 * `docs/planning/wave72-2026-10-17.md`'s "Wire contract"; generalised to a
 * constructed tournament by `docs/planning/tournament-mode-plan.md`).
 *
 * `null` for a plain constructed room; for a `draft` room, or a
 * `constructed-1v1` one with `settings.tournament` on, this is the whole of
 * "what phase is the pod in, and what has it decided so far" — the lobby's 8
 * seats, the round counter, every round's results, the standings, this
 * round's pairings, this round's bye, and (a draft pod only) who has a legal
 * built deck saved.
 *
 * **`results`/`standings` mirror `@hadoku/draft`'s `MatchResult`/
 * `StandingsRow` shapes rather than importing them.** `@hadoku/draft` already
 * depends on `@hadoku/shared` (`games/magic/packages/draft/package.json`), so the
 * dependency can only run this direction — importing back would be a cycle.
 * The shapes are restated here, field for field, the same discipline
 * `room-tables.ts`'s `RoomTableGame`/`RoomTableSeries` already keep for
 * `games/magic/server/src/room/lobby.ts`'s own mirrors of THEM. `games/magic/server/src/room/lobby.ts`
 * (lane P) is the one place that holds both a `MatchResult`/`StandingsRow`
 * from `@hadoku/draft` and a `PodMatchResult`/`PodStandingsRow` for the wire,
 * and it is responsible for the two staying byte-for-byte the same shape.
 *
 * `standings` on the wire adds `rank` (1-based, ties broken exactly as
 * `@hadoku/draft`'s `standings` already orders its array — the position IS
 * the rank) so a pod screen never has to re-sort or re-run the tiebreakers
 * itself to show a leaderboard.
 */

import { z } from 'zod';
import { PersonFaceSchema } from '@hadoku/platform-wire/look';
import { AI_SEAT, CLOSED_SEAT } from '@hadoku/platform-wire/seats';
import { DraftPlanSchema, PoolVerdictSchema } from './pool.ts';

/** A draft room's phases, lobby to done — `draft-pods-plan.md`'s "Pods". */
export const POD_PHASES = ['lobby', 'drafting', 'building', 'rounds', 'done'] as const;
export const PodPhaseSchema = z.enum(POD_PHASES);
export type PodPhase = z.infer<typeof PodPhaseSchema>;

/** How many seats one pod has (ruling 4: up to 8, reused from the 1v1 table's own seat components). */
export const POD_SEATS = 8;

/** The most seats a room grows to: eight pods' worth. Past 8 a room grows a seat at a time, one list. */
export const POD_MAX_SEATS = 64;

/**
 * How a field of `n` drafters splits into pods: the fewest pods of at most 8, their sizes as even as
 * possible (none more than one apart), largest first — so the bots that fill each pod to a table of 8 are
 * spread across the pods (the operator, 2026-11-23: *"14 players should split 7+7. we spread the ai bots
 * out equally"*, superseding 2026-10-31's preference for even pods: 14 → 8 + 6). 13 → 7 + 6, 21 → 7 + 7 + 7.
 */
export function splitPods(n: number): number[] {
  if (n <= 0) return [];
  const pods = Math.ceil(n / POD_SEATS);
  const base = Math.floor(n / pods);
  return Array.from({ length: pods }, (_, i) => base + (i < n % pods ? 1 : 0));
}

/** One pod seat in the lobby phase: who is sitting there, or nobody. */
export const PodMemberSchema = z.strictObject({
  memberId: z.string().min(1),
  name: z.string(),
  /** An AI seat's own character, the watchparty avatar id it drafts as. A member's comes from the room's members. */
  avatarId: z.string().min(1).optional(),
});
export type PodMember = z.infer<typeof PodMemberSchema>;

/** The room's pod seats, in seat order: one pod's 8, then a seat more for each drafter past them. An empty seat is `null`. */
export const PodSeatsSchema = z.array(PodMemberSchema.nullable()).min(POD_SEATS).max(POD_MAX_SEATS);
export type PodSeats = z.infer<typeof PodSeatsSchema>;

/**
 * One finished round for one player's match — the wire mirror of
 * `@hadoku/draft`'s `MatchResult`. A bye is its own result (`playerB: null`),
 * counted as a 2-0 win for `playerA`; `gamesA`/`gamesB` are not read for one.
 */
export const PodMatchResultSchema = z.strictObject({
  round: z.number().int().min(1),
  playerA: z.string().min(1),
  playerB: z.string().min(1).nullable(),
  gamesA: z.number().int().min(0),
  gamesB: z.number().int().min(0),
  /** How long each of its games lasted, in ms, when the server timed them: none for a bye or a result from before. */
  gameMs: z.array(z.number().min(0)).optional(),
});
export type PodMatchResult = z.infer<typeof PodMatchResultSchema>;

/** Matches won, lost and drawn. */
export const PodRecordSchema = z.strictObject({ w: z.number().int().min(0), l: z.number().int().min(0), d: z.number().int().min(0) });
export type PodRecord = z.infer<typeof PodRecordSchema>;

/** Every entrant's record after `results`, by id. A bye is a win. */
export function podRecords(results: readonly PodMatchResult[]): Map<string, PodRecord> {
  const out = new Map<string, PodRecord>();
  const add = (id: string, o: keyof PodRecord): void => {
    const r = out.get(id) ?? { w: 0, l: 0, d: 0 };
    out.set(id, { ...r, [o]: r[o] + 1 });
  };
  for (const r of results) {
    const [a, b] = r.playerB === null || r.gamesA > r.gamesB ? (['w', 'l'] as const) : r.gamesA < r.gamesB ? (['l', 'w'] as const) : (['d', 'd'] as const);
    add(r.playerA, a);
    if (r.playerB !== null) add(r.playerB, b);
  }
  return out;
}

/**
 * The standings' ranking keys, in order (`@hadoku/draft`'s `standings`): match points, the three Swiss
 * tiebreakers, the faster median game (the operator, 2026-10-23), then head-to-head among the tied and a
 * draw seeded by the tournament id, so every place is decided (the operator, 2026-10-31).
 */
export const POD_TIEBREAKS = ['matchPoints', 'opponentMatchWinPct', 'gameWinPct', 'opponentGameWinPct', 'medianGameMs', 'headToHead', 'seededDraw'] as const;
export const PodTiebreakSchema = z.enum(POD_TIEBREAKS);
export type PodTiebreak = z.infer<typeof PodTiebreakSchema>;

/**
 * One player's standing — the wire mirror of `@hadoku/draft`'s
 * `RankedStandingsRow`: `rank` is this row's 1-based place in the ranked
 * list the engine already produced, and
 * `decidedBy` the key it fell below the row above on, so a pod screen draws
 * a leaderboard without re-deriving the tiebreak order itself. A record kept
 * from before the fifth key (a past tournament) reads `null` for both.
 */
export const PodStandingsRowSchema = z.strictObject({
  id: z.string().min(1),
  matchPoints: z.number().min(0),
  opponentMatchWinPct: z.number().min(0).max(1),
  gameWinPct: z.number().min(0).max(1),
  opponentGameWinPct: z.number().min(0).max(1),
  medianGameMs: z.number().min(0).nullable().default(null),
  rank: z.number().int().min(1),
  decidedBy: PodTiebreakSchema.nullable().default(null),
  /** The whole record behind `matchPoints`, when the results sent beside the row are fewer (the room's page: `podForPeople`). */
  record: PodRecordSchema.optional(),
});
export type PodStandingsRow = z.infer<typeof PodStandingsRowSchema>;

/**
 * A pod that played a round, kept past its room for the stats popout's
 * Tournaments tab: the server's stored record and `GET /api/tournaments`'s
 * rows are this one shape, so both keep the same records.
 */
/**
 * What a tournament drafted, as the Tournaments page names it (the operator, 2026-11-29): one set dealt
 * all three rounds, as Forge's boosters (`realistic`) or a set's own cube (`set-cube`); one cube; or a
 * custom mix, named by the sets in it.
 */
export const TournamentFormatSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('set'), code: z.string().min(1), style: z.enum(['realistic', 'set-cube']) }),
  z.strictObject({ kind: z.literal('cube'), name: z.string() }),
  z.strictObject({ kind: z.literal('custom'), codes: z.array(z.string().min(1)) }),
]);
export type TournamentFormat = z.infer<typeof TournamentFormatSchema>;

export const TournamentSchema = z.object({
  /** `<roomId>-<draftStartedAt>`: one per pod, so a room that drafts twice keeps both. */
  id: z.string(),
  name: z.string(),
  /** ms since epoch: the draft's deal, and the last round's end or the close. */
  startedAt: z.number(),
  endedAt: z.number(),
  /** Closed by its owner before its last round finished. */
  closed: z.boolean(),
  rounds: z.number(),
  /**
   * Display names by id. Stored for the AI entrants only; a person is kept by userId (`users`)
   * and named when the record is shown (`GET /api/tournaments` fills every human in). A record
   * from before #27 also kept its people's names, which serve as the fallback.
   */
  names: z.record(z.string(), z.string()),
  /** Stored only, never served: each human entrant's registry userId, so they can be looked up when shown (R12). */
  users: z.record(z.string(), z.string()).optional(),
  /** Every entrant's face: stored for the AI entrants, and resolved from `users` for the humans when served. */
  faces: z.record(z.string(), PersonFaceSchema).optional(),
  standings: z.array(PodStandingsRowSchema),
  results: z.array(PodMatchResultSchema),
  /**
   * Kept but off the Tournaments page and the front page (the operator, 2026-11-29: *"dont delete the data, i
   * just dont want it to show up on the tournaments page"*): a draft pod of fewer than four people, or one the
   * operator hid (`cli/tournaments.ts hide`).
   */
  hidden: z.boolean().optional(),
  /** Served, never kept: read off the draft's own record (`history/drafts.jsonl`) when the page asks. */
  format: TournamentFormatSchema.optional(),
});
export type Tournament = z.infer<typeof TournamentSchema>;

/** `GET /api/tournaments/featured`: the tournament the front page's wildcard opens on, or `null` when none holds the seat. */
export const FeaturedTournamentSchema = z.object({ tournament: TournamentSchema.nullable() });
export type FeaturedTournament = z.infer<typeof FeaturedTournamentSchema>;

/** One of the current round's tables: the two players seated at it. */
export const PodPairingSchema = z.strictObject({
  tableId: z.string().min(1),
  players: z.tuple([z.string().min(1), z.string().min(1)]),
});
export type PodPairing = z.infer<typeof PodPairingSchema>;

/**
 * `RoomView.pod`'s own shape, present (non-`null`) whenever
 * `RoomView.gameType === 'draft'`, OR whenever it is `'constructed-1v1'` with
 * `RoomView.settings.tournament` on (`docs/planning/tournament-mode-plan.md`).
 * A constructed tournament's phases are only ever `lobby` / `rounds` / `done`
 * (it never drafts or builds a deck), so `plan`/`roundNames`/`verdict` — a
 * DRAFT's pool choice and its playability check — read `null`
 * there; every OTHER field (seats, round, standings, pairings, bye,
 * drafters, built) is filled exactly as a draft pod's, because it is the
 * same Swiss engine.
 *
 * An entrant id on the wire (`seats[].memberId`, `drafters`, `built`,
 * `pairings[].players`, `results[].playerA/B`, `standings[].id`) is either a
 * real member id, or one of the two AI sentinels: `'ai'` (`AI_SEAT`, a DRAFT
 * pod's single shared bot, unchanged) or `` `ai:<seat>` `` (a TOURNAMENT
 * pod's own AI entrant, one per AI seat — see `room/lobby.ts`'s
 * `aiEntrantId`). `isPodAi` is the one question "is this id an AI, of
 * either shape" — every reader of an entrant id, server and UI, answers it
 * through that rather than its own `=== 'ai'` or `startsWith('ai:')` check,
 * so a tournament AI entrant never silently reads as a human member.
 */
export const AI_ENTRANT_PREFIX = 'ai:';

/** The platform's seat markers (an AI's seat, a closed one), for the Magic pages that read them through this package. */
export { AI_SEAT, CLOSED_SEAT };

/**
 * Whether `id` is an AI entrant on the wire: a draft pod's single shared bot
 * (`'ai'`) or a tournament pod's own per-seat one (`` `ai:<seat>` ``). Never a
 * real member id — a bare `'ai'` and the `'ai:'` prefix are both reserved
 * (`AI_SEAT`, `room/pods.ts`'s `aiEntrantId`; no `identityFromHeaders` id is
 * ever either shape).
 */
export function isPodAi(id: string): boolean {
  return id === AI_SEAT || (id.startsWith(AI_ENTRANT_PREFIX) && /^\d+$/.test(id.slice(AI_ENTRANT_PREFIX.length)));
}

export const PodViewSchema = z.strictObject({
  phase: PodPhaseSchema,
  /** The room's pod seats — filled only in the `lobby` phase; empty (all `null`) once drafting starts. */
  seats: PodSeatsSchema,
  /** 0 until rounds start; 1-based once they have. */
  round: z.number().int().min(0),
  /** `roundsFor(humans)` — fixed once the pod reaches `rounds`. */
  rounds: z.number().int().min(0),
  /** Every round's results so far, byes included. */
  results: z.array(PodMatchResultSchema),
  /** Ranked standings, `rank` 1-based. Empty before round 1 finishes. */
  standings: z.array(PodStandingsRowSchema),
  /** The CURRENT round's pairings. Empty outside `rounds`, or once the round is done and the next has not yet been made. */
  pairings: z.array(PodPairingSchema),
  /**
   * The CURRENT round's bot games still being played: two AI entrants paired together, playing it out in
   * Forge with no table (`games/magic/server/src/play/botgames.ts`). Each leaves this list for `results` when it ends.
   */
  botGames: z.array(z.strictObject({ players: z.tuple([z.string().min(1), z.string().min(1)]) })).optional(),
  /** The CURRENT round's bye, or `null` (an even round, or outside `rounds`). */
  bye: z.string().min(1).nullable(),
  /** Entrants out of the rounds — disqualified by the leader, or gone from the room — whose standings rows stay, marked. */
  dropped: z.array(z.string().min(1)).optional(),
  /**
   * Every human drafting this pod, in pod seat order — the list `built` is a
   * subset of, and the one the server's own gate for starting `rounds` checks.
   * Empty in `lobby`, where `seats` says who is sitting.
   */
  drafters: z.array(z.string().min(1)),
  /**
   * The drafters of each pod, in pod order (`splitPods`): one pod for a room of 8 or fewer, which drafts on
   * the room's own id. In `lobby`, the leader's Split & randomize while it stands, absent before it. Empty for
   * a constructed tournament, which drafts nothing.
   */
  pods: z.array(z.array(z.string().min(1))).optional(),
  /** Drafters whose deck is saved and legal — `building`'s own gate for starting `rounds`. */
  built: z.array(z.string().min(1)),
  /**
   * Past the lobby, every entrant the room's members do not name, by entrant id: each AI entrant's
   * character (`'ai'` or `` `ai:<seat>` ``), and each person locked in when the tournament began who has
   * since left the room, as their account shows them. Who the bracket, the standings and a table draw
   * for it. Empty in `lobby`, where `seats` carry their own.
   */
  personas: z.record(z.string(), z.strictObject({ name: z.string(), avatarId: z.string().min(1) })),
  /**
   * The room's pool choice (wave 73 §A) — the Settled default (Vintage Cube
   * 2025-12 × 3) until the leader picks otherwise, frozen once drafting
   * starts (`PUT /api/rooms/:id/pod/plan` is `lobby`-phase only). `null` for
   * a constructed tournament pod, which drafts no pool at all.
   */
  plan: DraftPlanSchema.nullable(),
  /**
   * Each round's source by its bare name — a cube's or a set's own name, without a set's style — so the
   * room names its plan without waiting on the cube and set lists (`planDisplayName` joins them). `null`
   * with `plan`.
   */
  roundNames: z.tuple([z.string(), z.string(), z.string()]).nullable(),
  /** `plan`'s last playability check, or `null` while one is running or before the first ever ran. */
  verdict: PoolVerdictSchema.nullable(),
});
export type PodView = z.infer<typeof PodViewSchema>;

/** `RoomView.pod`: `null` for a constructed room, a `PodView` for a draft room. */
export const RoomPodSchema = PodViewSchema.nullable();
export type RoomPod = z.infer<typeof RoomPodSchema>;
